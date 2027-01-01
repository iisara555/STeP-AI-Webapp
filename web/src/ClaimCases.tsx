import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CLAIM_CODES,
  CLAIM_MONEY,
  CLAIM_TOPICS,
  CLAIM_USES,
  BV_REASON_ID,
  claimCode,
  claimDeadline,
  claimFacts,
  claimGroupLabel,
  claimLoose,
  claimPaid,
  claimProgress,
  claimRows,
  claimStep,
  claimWarnings,
  finishClaim,
  placeSource,
  shownTitle,
  sourceKindLabel,
  startClaim,
  withClaim,
  type ClaimInfo,
  type ClaimListItem,
  type ClaimPacket,
  type ClaimRow,
  type ClaimTopic,
} from '../../packages/harness-core/src/claim-rules.ts';
import {
  formatSatang,
  type PacketDocumentKind,
  type PacketListItem,
  type PacketSource,
  type ReviewedReceipt,
} from '../../harness/desktop/src/receipt-packet.ts';
import { suggestPacketKind } from '../../harness/desktop/src/afp-evidence.ts';
import { BV_TEMPLATE, bvReasonProblem } from '../../harness/desktop/src/bv-travel-reason.ts';
import { explainError } from '../../harness/desktop/src/messages.ts';
import { thaiDate } from '../../harness/desktop/src/receipt-compliance.ts';
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Ellipsis,
  MessageSquare,
  Paperclip,
  Pencil,
  Timer,
} from './icons.tsx';
import { Modal, Meta, Skeleton } from './components.tsx';
import { ApiError, saveBlob, type Host } from './host.ts';
import { pdfPreview } from './pdf-preview.ts';
import { PACKET_READ_BUSY, readPacketSource, type PacketReading } from './packet-reading.ts';
import { ClaimAsk } from './ClaimAsk.tsx';
import { ClaimDrafts, type DraftFields } from './ClaimDrafts.tsx';
import './receipt-card.css';
import './claim-cases.css';

/** A receipt checked on the other tab, on its way into a claim. */
export type CheckedReceipt = { review: ReviewedReceipt; documentId: string; name: string };
type Listed = PacketListItem & { claim?: ClaimListItem };
type Update = (packet: ClaimPacket) => ClaimPacket;

const OPEN_KEY = 'step.claimCase';
const FILE_ACCEPT = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';
const codeOf = (error: unknown) =>
  error instanceof ApiError ? error.code : error instanceof Error ? error.message : '';
const remembered = () => {
  try {
    return sessionStorage.getItem(OPEN_KEY) ?? '';
  } catch {
    return '';
  }
};
const remember = (id: string) => {
  try {
    if (id) sessionStorage.setItem(OPEN_KEY, id);
    else sessionStorage.removeItem(OPEN_KEY);
  } catch {
    // Storage can be unavailable; the claim still opens from the list.
  }
};
/** A case made before this page has no answers yet: start from what its fields already say. */
const ready: Update = (packet) => (packet.claim ? packet : { ...packet, claim: startClaim(packet) });
const setKinds = (packet: ClaimPacket, sourceId: string, kind: PacketDocumentKind): ClaimPacket => ({
  ...packet,
  documents: packet.documents.map((doc) =>
    doc.id === sourceId
      ? { ...doc, pages: doc.pages.map((page) => ({ ...page, kind, checked: false })) }
      : doc,
  ),
});

/** เรื่องเบิก: start a claim, confirm three things, attach what is missing, then what to do outside the app. */
export function ClaimCases({
  active,
  host,
  aiName,
  incoming,
  onTaken,
  onCheckReceipt,
}: {
  active: boolean;
  host: Host;
  aiName: string;
  incoming?: CheckedReceipt;
  /** The checked receipt is in a claim now. */
  onTaken: () => void;
  /** Opens the receipt check with its file picker; called inside the tap. */
  onCheckReceipt: () => void;
}) {
  const [list, setList] = useState<Listed[] | null>(null),
    [packet, setPacketState] = useState<ClaimPacket | null>(null),
    [working, setWorking] = useState(0),
    [error, setError] = useState(''),
    [note, setNote] = useState(''),
    /** Reopens the three questions of a claim that already went past them. */
    [editing, setEditing] = useState(false),
    [sheet, setSheet] = useState<'' | 'codes' | 'details' | 'drafts' | 'ask'>(''),
    [rowId, setRowId] = useState(''),
    [viewing, setViewing] = useState<PacketSource | null>(null),
    /** What reading a file found when that is not what its row asks for. */
    [doubts, setDoubts] = useState<Record<string, string>>({}),
    [readingIds, setReadingIds] = useState<string[]>([]),
    /** Files the OCR could not take now (full queue or timeout): they say so and can be read again. */
    [busyReads, setBusyReads] = useState<string[]>([]);
  const saved = useRef<ClaimPacket | null>(null),
    chain = useRef<Promise<unknown>>(Promise.resolve()),
    waiting = useRef(0),
    fileInput = useRef<HTMLInputElement>(null),
    /** The row the open file picker is for; empty lets the page sort the files. */
    target = useRef(''),
    top = useRef<HTMLDivElement>(null),
    taken = useRef('');
  const busy = working > 0;

  const show = (next: ClaimPacket | null) => {
    saved.current = next;
    setPacketState(next && ready(next));
  };
  const refreshList = useCallback(async () => {
    setList(await host.call<Listed[]>('receiptPacketList'));
  }, [host]);

  /** Runs one change after another, so each starts from the revision the last one left. */
  const act = useCallback((job: () => Promise<unknown>) => {
    waiting.current++;
    setWorking(waiting.current);
    setError('');
    const run = chain.current.then(job).catch(async (failure: unknown) => {
      setError(explainError(failure));
      const id = saved.current?.id;
      if (!id) return;
      // Show what is really stored, so a failed change never looks done.
      const fresh = await host.call<ClaimPacket>('receiptPacketGet', { id }).catch(() => null);
      if (fresh && saved.current?.id === id) show(fresh);
    });
    chain.current = run.finally(() => {
      waiting.current--;
      setWorking(waiting.current);
    });
    return chain.current;
  }, []);
  const save = async (next: ClaimPacket) => {
    const stored = await host.call<ClaimPacket>('receiptPacketSave', { packet: next });
    if (saved.current?.id !== stored.id) return stored;
    saved.current = stored;
    // Later taps are already on screen and still on their way; the last save shows them all.
    if (waiting.current <= 1) setPacketState(stored);
    return stored;
  };
  /** Shows a change at once and stores it. */
  const change = (update: Update) => {
    const id = saved.current?.id;
    setPacketState((current) => current && update(current));
    return act(async () => {
      if (saved.current && saved.current.id === id) await save(update(ready(saved.current)));
    });
  };
  const answer = (part: Partial<ClaimInfo>) => void change((current) => withClaim(current, part));

  const open = (next: ClaimPacket | null) => {
    show(next);
    remember(next?.id ?? '');
    setEditing(false);
    setRowId('');
    setSheet('');
    setDoubts({});
    setBusyReads([]);
    setNote('');
    requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'nearest' }));
  };
  const openCase = (id: string) =>
    act(async () => open(await host.call<ClaimPacket>('receiptPacketGet', { id })));
  const back = () => {
    open(null);
    void act(refreshList);
  };
  const start = (mode: ClaimPacket['mode']) =>
    act(async () => {
      const made = await host.call<ClaimPacket>('receiptPacketCreate');
      open(await host.call<ClaimPacket>('receiptPacketSave', { packet: ready({ ...made, mode }) }));
    });
  /** Puts the checked receipt in a claim: a new one, or one already started. */
  const take = (receipt: CheckedReceipt, id?: string) => {
    taken.current = receipt.review.sourceToken;
    return act(async () => {
      const into = id
        ? await host.call<ClaimPacket>('receiptPacketGet', { id })
        : await host.call<ClaimPacket>('receiptPacketCreate');
      try {
        const added = await host.call<{ packet: ClaimPacket }>('receiptPacketAddReview', {
          id: into.id,
          revision: into.revision,
          documentId: receipt.documentId,
          review: receipt.review,
        });
        const answers = startClaim(added.packet);
        const next = withClaim(added.packet, { ...answers, finished: false });
        open(await host.call<ClaimPacket>('receiptPacketSave', { packet: next }));
        onTaken();
      } catch (failure) {
        if (!id) await host.call('receiptPacketDelete', { id: into.id }).catch(() => {});
        throw failure;
      }
    });
  };

  useEffect(() => {
    if (!active || list) return;
    void act(async () => {
      const items = await host.call<Listed[]>('receiptPacketList');
      const last = remembered();
      if (!incoming && last && items.some((item) => item.id === last))
        open(await host.call<ClaimPacket>('receiptPacketGet', { id: last }));
      setList(items);
    });
  }, [active, list]);
  // A receipt that arrives goes straight into a new claim, unless one already started may want it.
  useEffect(() => {
    if (!active || !list || !incoming || taken.current === incoming.review.sourceToken) return;
    if (list.length) {
      if (saved.current) back();
    } else void take(incoming);
  }, [active, list, incoming]);

  const step = packet && (editing ? 'confirm' : claimStep(packet));
  const claim = packet?.claim;
  const code = claim && claimCode(claim.code);
  const rows = useMemo(() => (packet ? claimRows(packet) : []), [packet]);
  const row = rows.find((item) => item.id === rowId);

  /** Opens the file picker inside the tap: iPhone ignores one opened after waiting for anything. */
  const pick = (id = '') => {
    target.current = id;
    fileInput.current?.click();
  };
  const attach = (files: File[]) => {
    const into = target.current;
    const id = saved.current?.id;
    let fresh: PacketSource[] = [];
    void act(async () => {
      const current = saved.current;
      if (!current || current.id !== id) return;
      const picked = await Promise.all(
        files.map(async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })),
      );
      const before = new Set(current.documents.map((doc) => doc.id));
      let next = ready(current);
      let again: string[] = [];
      try {
        const result = await host.call<{ packet: ClaimPacket; skipped: string[] }>('receiptPacketAdd', {
          id: current.id,
          revision: current.revision,
          files: picked,
        });
        next = ready(result.packet);
        again = result.skipped;
      } catch (failure) {
        if (codeOf(failure) !== 'PACKET_DUPLICATE_SOURCE' || !into) throw failure;
        again = files.map((file) => file.name);
      }
      saved.current = next;
      fresh = next.documents.filter((doc) => !before.has(doc.id));
      // One scan can hold several papers: a file already in the claim answers this row too.
      const known = into
        ? next.documents.filter((doc) => before.has(doc.id) && again.includes(doc.name))
        : [];
      for (const doc of [...fresh, ...known]) {
        const kind = suggestPacketKind(doc.name);
        const place =
          into || (kind && claimRows(next).find((item) => !item.done && item.kinds.includes(kind))?.id);
        if (place) next = placeSource(kind && !into ? setKinds(next, doc.id, kind) : next, doc.id, place);
      }
      await save(next);
    }).then(() => read(fresh));
  };
  /** Reads each new file: it sorts the ones no row has yet, and speaks up when a file looks like something else. */
  const read = async (sources: PacketSource[]) => {
    const id = saved.current?.id;
    if (!id || !sources.length) return;
    setReadingIds((ids) => [...ids, ...sources.map((doc) => doc.id)]);
    setBusyReads((ids) => ids.filter((item) => !sources.some((doc) => doc.id === item)));
    for (const doc of sources) {
      // A file behind other people's in the OCR queue is asked for again until it is read.
      const found = await readPacketSource(
        () => host.call<PacketReading>('receiptPacketRead', { id, sourceId: doc.id }),
        { stillWanted: () => saved.current?.id === id },
      );
      setReadingIds((ids) => ids.filter((item) => item !== doc.id));
      if (found?.reason === 'busy' && saved.current?.id === id) setBusyReads((ids) => [...ids, doc.id]);
      const kind = found?.kind;
      if (!kind || saved.current?.id !== id) continue;
      const now = ready(saved.current);
      const holder = claimRows(now).find((item) => item.sources.some((source) => source.id === doc.id));
      if (!holder) {
        if (claimRows(now).some((item) => item.kinds.includes(kind)))
          void change((current) => {
            const place = claimRows(current).find((item) => item.kinds.includes(kind));
            const named = setKinds(current, doc.id, kind);
            return place ? placeSource(named, doc.id, place.id) : named;
          });
      } else if (holder.kinds.length && !holder.kinds.includes(kind)) {
        setDoubts((all) => ({ ...all, [doc.id]: sourceKindLabel(kind) }));
      } else if (holder.kinds.includes(kind) && holder.kind !== kind) {
        void change((current) => setKinds(current, doc.id, kind));
      }
    }
  };
  const removeSource = (sourceId: string) =>
    act(async () => {
      const current = saved.current!;
      const next = await host.call<ClaimPacket>('receiptPacketRemoveSource', {
        id: current.id,
        revision: current.revision,
        sourceId,
      });
      const answers = ready(next);
      const files = Object.fromEntries(
        Object.entries(answers.claim!.files).map(([key, ids]) => [key, ids.filter((id) => id !== sourceId)]),
      );
      saved.current = next;
      await save(withClaim(answers, { files, finished: false }));
    });
  const download = (format = 'packet-pdf') =>
    act(async () => {
      const current = saved.current!;
      await host.call('receiptPacketExport', { id: current.id, revision: current.revision, format });
      setNote('ดาวน์โหลดแล้ว');
    });
  const storeDrafts = async (draft: DraftFields) => {
    const checked = { voucher: draft.voucher.checked, disbursement: draft.disbursement.checked };
    const content = await save({
      ...ready(saved.current!),
      ...draft,
      voucher: { ...draft.voucher, checked: false },
      disbursement: { ...draft.disbursement, checked: false },
    });
    // A tick binds to the words already stored, never to words that arrive with it.
    if (!checked.voucher && !checked.disbursement) return content;
    return save({
      ...content,
      voucher: { ...content.voucher, checked: checked.voucher },
      disbursement: { ...content.disbursement, checked: checked.disbursement },
    });
  };

  const bar = (children: ReactNode) => <div className="receipt-actionbar">{children}</div>;

  return (
    <div className="claims" ref={top}>
      <input
        ref={fileInput}
        type="file"
        hidden
        multiple
        accept={FILE_ACCEPT}
        aria-label="เลือกไฟล์แนบเรื่องเบิก"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (files.length) attach(files);
        }}
      />
      {error && (
        <p className="claim-error" role="alert">
          {error}
        </p>
      )}
      {!packet || !claim ? (
        !list ? (
          error ? (
            <button
              className="text-button"
              onClick={() => void act(async () => setList(await host.call('receiptPacketList')))}
            >
              ลองอีกครั้ง
            </button>
          ) : (
            <Skeleton label="กำลังเปิดเรื่องเบิก" lines={4} />
          )
        ) : (
          <StartStep
            list={list}
            busy={busy}
            incoming={incoming && taken.current !== incoming.review.sourceToken ? incoming : undefined}
            onTake={(id) => incoming && void take(incoming, id)}
            onPaid={onCheckReceipt}
            onByHand={() => void start('paid')}
            onUnpaid={() => void start('awaiting-payment')}
            onOpen={(id) => void openCase(id)}
          />
        )
      ) : (
        <>
          <button className="text-button claim-back" onClick={editing ? () => setEditing(false) : back}>
            <ChevronLeft size={16} />
            {editing ? 'กลับไปดูเอกสาร' : 'เรื่องทั้งหมด'}
          </button>
          {step === 'confirm' && (
            <>
              <ConfirmStep
                packet={packet}
                onAnswer={answer}
                onPickCode={() => setSheet('codes')}
                onDetails={() => setSheet('details')}
              />
              {bar(
                <button
                  className="primary"
                  disabled={!code || !claim.money || Boolean(code.asksUse && !claim.use)}
                  onClick={() => {
                    setEditing(false);
                    answer({ confirmed: true });
                    top.current?.scrollIntoView({ block: 'nearest' });
                  }}
                >
                  <Check size={16} />
                  ดูเอกสารที่ต้องใช้
                </button>,
              )}
            </>
          )}
          {step === 'papers' && code && (
            <>
              <PapersStep
                packet={packet}
                rows={rows}
                doubts={doubts}
                readingIds={readingIds}
                busyReads={busyReads}
                onReadAgain={(sourceId) => {
                  const doc = packet.documents.find((item) => item.id === sourceId);
                  if (doc) void read([doc]);
                }}
                busy={busy}
                onAttach={pick}
                onRow={setRowId}
                onDetails={() => setSheet('details')}
                onDate={() => setEditing(true)}
                onPlace={(sourceId, id) =>
                  void change((current) =>
                    id ? placeSource(current, sourceId, id) : setKinds(current, sourceId, 'supporting'),
                  )
                }
              />
              <AskLink onClick={() => setSheet('ask')} />
              {code.group !== 'C' &&
                bar(
                  claimProgress(packet).missing.length ? (
                    <button className="primary" disabled={busy} onClick={() => pick()}>
                      <Paperclip size={16} />
                      แนบเอกสารที่ขาด
                    </button>
                  ) : (
                    <button
                      className="primary"
                      disabled={busy || claimLoose(packet).length > 0}
                      onClick={() => void change((current) => finishClaim(current, true))}
                    >
                      <Check size={16} />
                      เทียบต้นฉบับแล้ว เอกสารครบ
                    </button>
                  ),
                )}
            </>
          )}
          {step === 'done' && (
            <>
              <DoneStep
                packet={packet}
                rows={rows}
                onPapers={() => void change((current) => finishClaim(current, false))}
                onDetails={() => setSheet('details')}
              />
              <AskLink onClick={() => setSheet('ask')} />
              {bar(
                <>
                  {packet.mode === 'awaiting-payment' && (
                    <button disabled={busy} onClick={() => void change(claimPaid)}>
                      จ่ายเงินแล้ว ทำเรื่องต่อ
                    </button>
                  )}
                  <button className="primary" disabled={busy} onClick={() => void download()}>
                    <Download size={16} />
                    ดาวน์โหลด PDF รวม
                  </button>
                  <p className="receipt-disclaimer">{note || 'จัดเอกสารให้ครบ ไม่ใช่การอนุมัติเบิกจ่าย'}</p>
                </>,
              )}
            </>
          )}
          {sheet === 'codes' && (
            <CodePicker
              current={claim.code}
              onClose={() => setSheet('')}
              onPick={(next) => {
                setSheet('');
                answer({ code: next });
              }}
            />
          )}
          {sheet === 'details' && (
            <DetailsSheet
              packet={packet}
              busy={busy}
              onClose={() => setSheet('')}
              onSave={(fields) => {
                setSheet('');
                void change((current) => ({ ...current, ...fields }));
              }}
              onAnswers={
                step === 'confirm'
                  ? undefined
                  : () => {
                      setSheet('');
                      setEditing(true);
                    }
              }
              onDrafts={() => setSheet('drafts')}
              onDownload={
                packet.documents.length
                  ? () => {
                      setSheet('');
                      void download();
                    }
                  : undefined
              }
              onDelete={() =>
                void act(async () => {
                  await host.call('receiptPacketDelete', { id: packet.id });
                  open(null);
                  await refreshList();
                })
              }
            />
          )}
          {sheet === 'drafts' && (
            <ClaimDrafts
              packet={packet}
              onClose={(draft) => {
                setSheet('');
                if (draft) void act(() => storeDrafts(draft));
              }}
              onStore={async (draft, then) => {
                let result: ClaimPacket | null = null;
                await act(async () => {
                  result = await storeDrafts(draft);
                  if (then === 'import') {
                    result = await host.call<ClaimPacket>('receiptPacketImportDisbursement', {
                      id: result.id,
                      revision: result.revision,
                    });
                    show(result);
                  } else if (then)
                    await host.call('receiptPacketExport', {
                      id: result.id,
                      revision: result.revision,
                      format: then,
                    });
                });
                return result;
              }}
            />
          )}
          {sheet === 'ask' && (
            <ClaimAsk host={host} packet={packet} aiName={aiName} onClose={() => setSheet('')} />
          )}
          {row && (
            <RowSheet
              packet={packet}
              row={row}
              doubts={doubts}
              busy={busy}
              onClose={() => setRowId('')}
              onAttach={() => pick(row.id)}
              onView={setViewing}
              onRemove={(id) => void removeSource(id)}
              onUse={(id) => void change((current) => placeSource(current, id, row.id))}
              onPages={(id, pages) =>
                void change((current) => ({
                  ...current,
                  documents: current.documents.map((doc) =>
                    doc.id === id
                      ? {
                          ...doc,
                          pages: doc.pages.map((page) => ({
                            ...page,
                            included: pages.includes(page.number),
                          })),
                        }
                      : doc,
                  ),
                }))
              }
              onSkip={(skip) => {
                setRowId('');
                void change((current) => {
                  const skipped = (current.claim?.skipped ?? []).filter((id) => id !== row.id);
                  return withClaim(current, {
                    skipped: skip ? [...skipped, row.id] : skipped,
                    finished: false,
                  });
                });
              }}
              onReason={(purpose) => {
                setRowId('');
                void change((current) => ({ ...current, purpose }));
              }}
              onDraft={() => {
                setRowId('');
                setSheet('drafts');
              }}
            />
          )}
          {viewing && (
            <SourceView host={host} packetId={packet.id} source={viewing} onClose={() => setViewing(null)} />
          )}
        </>
      )}
    </div>
  );
}

function AskLink({ onClick }: { onClick: () => void }) {
  return (
    <button className="text-button claim-ask" onClick={onClick}>
      <MessageSquare size={16} />
      ถามเรื่องนี้กับ AI
    </button>
  );
}

const Mark = ({ state, children }: { state: 'ok' | 'look' | 'todo' | 'none'; children?: ReactNode }) => (
  <span className="receipt-mark" aria-hidden="true">
    {children ?? (state === 'ok' ? <Check size={14} strokeWidth={3} /> : state === 'look' ? '!' : '')}
  </span>
);

function listChip(item: Listed) {
  const claim = item.claim;
  if (!claim || claim.step === 'confirm') return { tone: 'look', text: 'ยังตอบไม่ครบ' };
  if (claim.step === 'done') return { tone: 'ok', text: 'ครบแล้ว' };
  if (claim.late) return { tone: 'late', text: 'เลยกำหนด' };
  return claim.missing
    ? { tone: 'look', text: `ขาด ${claim.missing}` }
    : { tone: 'look', text: 'รอตรวจเทียบ' };
}

function StartStep({
  list,
  busy,
  incoming,
  onTake,
  onPaid,
  onByHand,
  onUnpaid,
  onOpen,
}: {
  list: Listed[];
  busy: boolean;
  incoming?: CheckedReceipt;
  onTake: (id?: string) => void;
  onPaid: () => void;
  onByHand: () => void;
  onUnpaid: () => void;
  onOpen: (id: string) => void;
}) {
  return (
    <>
      <h2>{incoming ? `ใส่ใบเสร็จ “${incoming.name}” ในเรื่องไหน` : 'เริ่มเรื่องเบิก'}</h2>
      {incoming ? (
        <StartCard
          main
          icon={<Paperclip size={22} />}
          title="เริ่มเรื่องใหม่"
          text="ใช้ยอดและวันที่จากใบเสร็จที่ตรวจแล้ว"
          disabled={busy}
          onClick={() => onTake()}
        />
      ) : (
        <>
          <StartCard
            main
            icon={<Camera size={22} />}
            title="จ่ายแล้ว มีใบเสร็จ"
            text="ถ่ายรูป ระบบอ่านยอด วันที่ และเสนอหมวดให้"
            disabled={busy}
            onClick={onPaid}
          />
          <StartCard
            icon={<Timer size={22} />}
            title="ยังไม่ได้จ่าย"
            text="ดูว่าต้องขออนุมัติอะไรก่อนจ่าย"
            disabled={busy}
            onClick={onUnpaid}
          />
          <button className="text-button claim-by-hand" disabled={busy} onClick={onByHand}>
            จ่ายแล้ว แต่ขอกรอกเอง ไม่ให้ AI อ่าน
          </button>
        </>
      )}
      {list.length > 0 && (
        <section aria-label="เรื่องที่ทำไว้">
          <h3>{incoming ? 'หรือใส่ในเรื่องที่ทำไว้' : 'เรื่องที่ทำไว้'}</h3>
          <ul className="receipt-card receipt-rows">
            {list.map((item) => {
              const chip = listChip(item);
              const done = item.claim?.step === 'done';
              return (
                <li key={item.id} className={done ? 'ok' : 'todo'}>
                  <button
                    className="receipt-row"
                    disabled={busy}
                    onClick={() => (incoming ? onTake(item.id) : onOpen(item.id))}
                  >
                    <Mark state={done ? 'ok' : 'todo'} />
                    <span className="receipt-row-text">
                      <strong>{shownTitle(item.title)}</strong>
                      <Meta
                        items={[
                          item.claim?.code && claimGroupLabel(claimCode(item.claim.code)!),
                          item.claim?.total && `${item.claim.total} บาท`,
                        ]}
                      />
                    </span>
                    <span className={`receipt-chip ${chip.tone}`}>{chip.text}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

function StartCard({
  main,
  icon,
  title,
  text,
  disabled,
  onClick,
}: {
  main?: boolean;
  icon: ReactNode;
  title: string;
  text: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button className={main ? 'claim-start main' : 'claim-start'} disabled={disabled} onClick={onClick}>
      {icon}
      <span className="receipt-row-text">
        <strong>{title}</strong>
        <span>{text}</span>
      </span>
      <ChevronRight size={18} />
    </button>
  );
}

function CaseHead({
  packet,
  line,
  chip,
  onDetails,
}: {
  packet: ClaimPacket;
  line: string | string[];
  chip?: { tone: string; text: string };
  onDetails: () => void;
}) {
  return (
    <header>
      <div>
        <h2>{shownTitle(packet.title)}</h2>
        {typeof line === 'string' ? <span>{line}</span> : <Meta items={line} />}
      </div>
      <div className="claim-head-end">
        {chip && <span className={`receipt-chip ${chip.tone}`}>{chip.text}</span>}
        <button
          className="icon-button"
          aria-label="จัดการเรื่องนี้"
          title="จัดการเรื่องนี้"
          onClick={onDetails}
        >
          <Ellipsis size={18} />
        </button>
      </div>
    </header>
  );
}
const money = (packet: ClaimPacket) => {
  const total = claimFacts(packet).total;
  return total === null ? '' : `${formatSatang(total)} บาท`;
};
const caseLine = (packet: ClaimPacket) => {
  const claim = packet.claim!;
  const code = claimCode(claim.code)!;
  return [
    claimGroupLabel(code),
    claim.money && claim.money !== 'unsure' ? CLAIM_MONEY[packet.mode][claim.money] : '',
    money(packet),
  ].filter(Boolean);
};

function Chips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Record<T, string>;
  value: string;
  onChange: (value: T) => void;
}) {
  return (
    <div className="claim-chips" role="group" aria-label={label}>
      {(Object.entries(options) as [T, string][]).map(([id, text]) => (
        <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}>
          {text}
        </button>
      ))}
    </div>
  );
}

function ConfirmStep({
  packet,
  onAnswer,
  onPickCode,
  onDetails,
}: {
  packet: ClaimPacket;
  onAnswer: (part: Partial<ClaimInfo>) => void;
  onPickCode: () => void;
  onDetails: () => void;
}) {
  const claim = packet.claim!;
  const code = claimCode(claim.code);
  const facts = claimFacts(packet);
  // What a checked receipt already says is shown, not asked again.
  const askReceipt = packet.mode === 'paid' && (!facts.checked || !facts.date || facts.total === null);
  const warnings = claimWarnings(packet);
  return (
    <section className="receipt-card claim-confirm">
      <CaseHead
        packet={packet}
        line={
          packet.mode === 'awaiting-payment'
            ? 'ยังไม่ได้จ่ายเงิน'
            : (() => {
                const parts = [facts.seller, facts.date && thaiDate(facts.date), money(packet)].filter(
                  (part): part is string => Boolean(part),
                );
                return parts.length ? parts : 'จ่ายเงินแล้ว';
              })()
        }
        onDetails={onDetails}
      />
      {askReceipt && (
        <div>
          <h3>ในใบเสร็จเขียนว่า</h3>
          <ReceiptFields claim={claim} asksSeller={!facts.checked} onAnswer={onAnswer} />
        </div>
      )}
      <div>
        <h3>เบิกค่าอะไร</h3>
        <button type="button" className="claim-code" onClick={onPickCode}>
          <span className="receipt-row-text">
            <strong>{code ? code.name : 'เลือกค่าใช้จ่าย'}</strong>
            {code && (
              <span>
                {claimGroupLabel(code)}
                {!claim.confirmed && facts.checked > 0 && ' เสนอจากรายการในใบเสร็จ'}
              </span>
            )}
          </span>
          <span className="claim-change">{code ? 'เปลี่ยน' : 'เลือก'}</span>
        </button>
        {code?.rule && <p className="claim-hint">{code.rule}</p>}
        {warnings.map((text) => (
          <p className="claim-hint warn" key={text}>
            {text}
          </p>
        ))}
      </div>
      {code?.asksUse && (
        <div>
          <h3>ใช้ในงานแบบไหน</h3>
          <Chips
            label="ใช้ในงานแบบไหน"
            options={CLAIM_USES}
            value={claim.use}
            onChange={(use) => onAnswer({ use })}
          />
        </div>
      )}
      <div>
        <h3>ใช้เงินจากไหน</h3>
        <Chips
          label="ใช้เงินจากไหน"
          options={CLAIM_MONEY[packet.mode]}
          value={claim.money}
          onChange={(value) => onAnswer({ money: value })}
        />
        {claim.money === 'unsure' && (
          <p className="claim-hint">
            {packet.mode === 'paid'
              ? 'ถ้ายืมเงินมา หรือขอสำรองจ่ายไว้ ต้องแนบชุดที่อนุมัติเดิมด้วย'
              : 'ถ้าขอยืมเงิน ต้องมีสัญญายืมเงิน FM-AF-001 เพิ่ม'}
          </p>
        )}
      </div>
    </section>
  );
}

/** Seller, date and total by hand; each is stored when the person leaves the field. */
function ReceiptFields({
  claim,
  asksSeller,
  onAnswer,
}: {
  claim: ClaimInfo;
  asksSeller: boolean;
  onAnswer: (part: Partial<ClaimInfo>) => void;
}) {
  const [draft, setDraft] = useState(claim.receipt);
  const field = (key: keyof ClaimInfo['receipt'], label: string, placeholder: string, limit: number) => (
    <label>
      {label}
      <input
        value={draft[key]}
        placeholder={placeholder}
        maxLength={limit}
        inputMode={key === 'total' ? 'decimal' : undefined}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
        onBlur={() => draft[key] !== claim.receipt[key] && onAnswer({ receipt: draft })}
      />
    </label>
  );
  return (
    <div className="claim-fields">
      {asksSeller && field('seller', 'ร้านหรือผู้รับเงิน', 'เช่น ร้านป้ายตัวอย่าง', 200)}
      {field('date', 'วันที่', 'เช่น 24 ธ.ค. 2569', 80)}
      {field('total', 'ยอดเงิน (บาท)', 'เช่น 1,970', 40)}
    </div>
  );
}

function DeadlineBand({ packet, onDate }: { packet: ClaimPacket; onDate: () => void }) {
  const deadline = claimDeadline(packet);
  if (!deadline) return null;
  if (deadline.state === 'ask-date')
    return (
      <button className="claim-band" onClick={onDate}>
        <Timer size={20} />
        <span>
          <strong>ใส่วันที่ในใบเสร็จ เพื่อดูกำหนดส่งรายงาน</strong>
          <span>ต้องส่งรายงานขอความเห็นชอบใน {deadline.days} วันทำการ</span>
        </span>
        <ChevronRight size={18} />
      </button>
    );
  const due = thaiDate(deadline.due!);
  return (
    <div className={deadline.state === 'late' ? 'claim-band late' : 'claim-band'} role="note">
      <Timer size={20} />
      <span>
        <strong>
          {deadline.state === 'late'
            ? `รายงานขอความเห็นชอบ เลยกำหนด ${due} แล้ว`
            : `รายงานขอความเห็นชอบ ภายใน ${due}`}
        </strong>
        <span>
          {deadline.state === 'late'
            ? 'ทำใน STeP MIS ทันที แล้วแจ้งการเงิน (ยังไม่หักวันหยุดราชการ)'
            : `${deadline.state === 'today' ? 'วันนี้วันสุดท้าย' : `เหลือ ${deadline.left} วันทำการ`} ทำใน STeP MIS`}
        </span>
      </span>
    </div>
  );
}

function PapersStep({
  packet,
  rows,
  doubts,
  readingIds,
  busyReads,
  onReadAgain,
  busy,
  onAttach,
  onRow,
  onDetails,
  onDate,
  onPlace,
}: {
  packet: ClaimPacket;
  rows: ClaimRow[];
  doubts: Record<string, string>;
  readingIds: string[];
  busyReads: string[];
  onReadAgain: (sourceId: string) => void;
  busy: boolean;
  onAttach: (rowId: string) => void;
  onRow: (rowId: string) => void;
  onDetails: () => void;
  onDate: () => void;
  onPlace: (sourceId: string, rowId: string) => void;
}) {
  const progress = claimProgress(packet);
  const code = claimCode(packet.claim!.code)!;
  const loose = claimLoose(packet);
  const warnings = claimWarnings(packet);
  const report = rows.find((item) => item.id === 'report');
  if (code.group === 'C')
    return (
      <>
        <section className="receipt-card">
          <CaseHead packet={packet} line={caseLine(packet)} onDetails={onDetails} />
        </section>
        {warnings.map((text) => (
          <p className="claim-hint warn" key={text}>
            {text}
          </p>
        ))}
        <Outside
          steps={[
            ['ติดต่องานพัสดุ AFP', 'procurement@step.cmu.ac.th'],
            ['เตรียมเอกสารให้ครบก่อนส่ง', 'ลง Logbook ให้งานพัสดุ'],
            [
              'เผื่อเวลาหลังเอกสารครบ',
              'ไม่เกิน 100,000 บาท 10 วันทำการ ไม่เกิน 500,000 บาท 14 วันทำการ เกินนั้นอย่างน้อย 45 วันทำการ',
            ],
          ]}
        />
      </>
    );
  return (
    <>
      {report && !report.done && !report.skipped && <DeadlineBand packet={packet} onDate={onDate} />}
      {packet.mode === 'awaiting-payment' && (
        <div className="claim-band" role="note">
          <Timer size={20} />
          <span>
            <strong>รออนุมัติก่อน แล้วค่อยจ่ายเงิน</strong>
            <span>{leadTime(packet)}</span>
          </span>
        </div>
      )}
      {warnings.map((text) => (
        <p className="claim-hint warn" key={text}>
          {text}
        </p>
      ))}
      <section className="receipt-card">
        <CaseHead
          packet={packet}
          line={caseLine(packet)}
          chip={{
            tone: progress.missing.length ? 'look' : 'ok',
            text: `มีแล้ว ${progress.have} จาก ${progress.need}`,
          }}
          onDetails={onDetails}
        />
        <ul className="receipt-rows">
          {loose.map((doc) => (
            <li key={doc.id} className="look">
              <div className="receipt-row">
                <Mark state="look" />
                <span className="receipt-row-text">
                  <strong>{doc.name}</strong>
                  <span>
                    {readingIds.includes(doc.id)
                      ? 'กำลังอ่านไฟล์'
                      : busyReads.includes(doc.id)
                        ? PACKET_READ_BUSY
                        : 'ไฟล์นี้คือเอกสารอะไร'}
                  </span>
                </span>
                {busyReads.includes(doc.id) && !readingIds.includes(doc.id) && (
                  <button className="text-button" disabled={busy} onClick={() => onReadAgain(doc.id)}>
                    อ่านใหม่
                  </button>
                )}
                <select
                  aria-label={`${doc.name} คือเอกสารอะไร`}
                  value=""
                  disabled={busy}
                  onChange={(event) => onPlace(doc.id, event.target.value === '-' ? '' : event.target.value)}
                >
                  <option value="" disabled>
                    เลือก
                  </option>
                  {rows
                    .filter((item) => item.id !== BV_REASON_ID)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  <option value="-">เอกสารประกอบอื่น</option>
                </select>
              </div>
            </li>
          ))}
          {rows.map((item) => {
            const doubt = item.sources.map((doc) => doubts[doc.id]).find(Boolean);
            const state = item.skipped ? 'none' : doubt ? 'look' : item.done ? 'ok' : 'todo';
            return (
              <li key={item.id} className={state}>
                <div className="receipt-row claim-row">
                  <button className="claim-row-open" onClick={() => onRow(item.id)}>
                    <Mark state={state} />
                    <span className="receipt-row-text">
                      <strong>{item.label}</strong>
                      <span>{rowText(packet, item, doubt)}</span>
                    </span>
                    {(item.done || item.skipped) && <ChevronRight size={16} />}
                  </button>
                  {!item.done && !item.skipped && (
                    <button
                      className="claim-attach"
                      disabled={busy}
                      aria-label={`${item.id === BV_REASON_ID ? 'เขียน' : 'แนบ'} ${item.label}`}
                      onClick={() => (item.id === BV_REASON_ID ? onRow(item.id) : onAttach(item.id))}
                    >
                      {item.id === BV_REASON_ID ? <Pencil size={14} /> : <Paperclip size={14} />}
                      {item.id === BV_REASON_ID ? 'เขียน' : 'แนบ'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
function rowText(packet: ClaimPacket, row: ClaimRow, doubt?: string) {
  if (row.skipped) return 'ไม่ต้องใช้ในเรื่องนี้';
  if (doubt) return `ไฟล์นี้ดูเหมือน “${doubt}” เปิดดูอีกครั้ง`;
  if (row.id === BV_REASON_ID) return row.done ? packet.purpose : row.why;
  if (!row.sources.length) return row.optional ? `แนบถ้ามี ${row.why}` : row.why;
  if (row.id === 'receipt') {
    const checked = row.sources.filter((doc) => doc.reviewedReceipt);
    if (row.sources.length === 1)
      return checked.length
        ? `${checked[0].reviewedReceipt!.values.recipient || row.sources[0].name} ตรวจแล้ว`
        : row.sources[0].name;
  }
  return row.sources.length === 1 ? row.sources[0].name : `${row.sources.length} ไฟล์`;
}
/** AFP's own working days, counted once the papers are complete. */
const leadTime = (packet: ClaimPacket) =>
  packet.claim!.money === 'loan'
    ? 'ขอยืมเงินใช้ 6 วันทำการ นับเมื่อเอกสารครบ'
    : packet.claim!.money === 'reserve'
      ? 'ขอสำรองจ่ายใช้ 3 วันทำการ นับเมื่อเอกสารครบ'
      : 'ขอยืมเงิน 6 วันทำการ สำรองจ่าย 3 วันทำการ นับเมื่อเอกสารครบ';

function Outside({ steps }: { steps: [string, string][] }) {
  return (
    <section aria-label="ทำต่อนอกแอป">
      <h3>ทำต่อนอกแอป</h3>
      <ol className="receipt-card receipt-rows claim-outside">
        {steps.map(([title, text], index) => (
          <li key={title} className="none">
            <div className="receipt-row">
              <Mark state="none">{index + 1}</Mark>
              <span className="receipt-row-text">
                <strong>{title}</strong>
                <span>{text}</span>
              </span>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function DoneStep({
  packet,
  rows,
  onPapers,
  onDetails,
}: {
  packet: ClaimPacket;
  rows: ClaimRow[];
  onPapers: () => void;
  onDetails: () => void;
}) {
  const progress = claimProgress(packet);
  const have = rows.filter((item) => item.done && !item.skipped).map((item) => item.label);
  const sign: [string, string] = ['ให้ผู้มีอำนาจลงนาม', 'ใช้เอกสารฉบับจริงเท่านั้น'];
  const send: [string, string] = ['ส่งงานการเงินและลง Log Book', 'ตัดรอบเอกสารทุกวัน 16.00 น.'];
  return (
    <>
      <section className="receipt-card">
        <CaseHead
          packet={packet}
          line={caseLine(packet)}
          chip={{ tone: 'ok', text: `ครบ ${progress.have} จาก ${progress.need}` }}
          onDetails={onDetails}
        />
        <ul className="receipt-rows">
          <li className="ok">
            <button className="receipt-row" onClick={onPapers}>
              <Mark state="ok" />
              <span className="receipt-row-text">
                <strong>เอกสารทั้งหมด</strong>
                <span>
                  {have.slice(0, 2).join(' ')}
                  {have.length > 2 && ` และอีก ${have.length - 2}`}
                </span>
              </span>
              <ChevronRight size={16} />
            </button>
          </li>
        </ul>
      </section>
      <Outside
        steps={
          packet.mode === 'paid'
            ? [['ส่งใบเสร็จเข้าระบบตรวจใน STeP MIS', 'รอการเงินกดอนุมัติทางอีเมล'], sign, send]
            : [sign, send, ['รออนุมัติก่อน แล้วค่อยจ่ายเงิน', leadTime(packet)]]
        }
      />
    </>
  );
}

function CodePicker({
  current,
  onPick,
  onClose,
}: {
  current: string;
  onPick: (code: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = CLAIM_CODES.filter((item) => {
    const text = `${item.code} ${item.name} ${item.short} ${CLAIM_TOPICS[item.topic]}`.toLowerCase();
    return words.every((word) => text.includes(word)) || Boolean(query.trim() && item.words?.test(query));
  });
  return (
    <Modal title="เบิกค่าอะไร" onClose={onClose} className="claim-codes">
      <input
        type="search"
        aria-label="ค้นค่าใช้จ่าย"
        placeholder="พิมพ์สิ่งที่ซื้อหรือจ้าง เช่น ป้าย ที่พัก"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="claim-codes-list">
        {(Object.entries(CLAIM_TOPICS) as [ClaimTopic, string][]).map(([topic, label]) => {
          const items = found.filter((item) => item.topic === topic);
          return (
            items.length > 0 && (
              <section key={topic}>
                <h3>{label}</h3>
                {items.map((item) => (
                  <button
                    key={item.code}
                    aria-pressed={current === item.code}
                    onClick={() => onPick(item.code)}
                  >
                    <span className="receipt-row-text">
                      <strong>{item.name}</strong>
                      <span>
                        {claimGroupLabel(item)}
                        {item.rule && ` ${item.rule}`}
                      </span>
                    </span>
                    {current === item.code && <Check size={16} />}
                  </button>
                ))}
              </section>
            )
          );
        })}
        {!found.length && <p className="muted">ไม่พบ ลองคำอื่น หรือถามการเงินที่ finance@step.cmu.ac.th</p>}
      </div>
    </Modal>
  );
}

function DetailsSheet({
  packet,
  busy,
  onClose,
  onSave,
  onAnswers,
  onDrafts,
  onDownload,
  onDelete,
}: {
  packet: ClaimPacket;
  busy: boolean;
  onClose: () => void;
  onSave: (fields: Pick<ClaimPacket, 'title' | 'project' | 'purpose'>) => void;
  onAnswers?: () => void;
  onDrafts: () => void;
  onDownload?: () => void;
  onDelete: () => void;
}) {
  const [title, setTitle] = useState(packet.title),
    [project, setProject] = useState(packet.project),
    [purpose, setPurpose] = useState(packet.purpose),
    [sure, setSure] = useState(false);
  return (
    <Modal title="จัดการเรื่องนี้" onClose={onClose}>
      <div className="claim-fields">
        <label>
          ชื่อเรื่อง
          <input value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label>
          โครงการหรือหน่วยงาน
          <input value={project} maxLength={200} onChange={(event) => setProject(event.target.value)} />
        </label>
        <label>
          วัตถุประสงค์
          <textarea
            rows={2}
            value={purpose}
            maxLength={1200}
            onChange={(event) => setPurpose(event.target.value)}
          />
        </label>
      </div>
      <div className="claim-more">
        {onAnswers && (
          <button className="text-button" onClick={onAnswers}>
            แก้หมวดและที่มาของเงิน
          </button>
        )}
        <button className="text-button" onClick={onDrafts}>
          ร่างใบสำคัญรับเงินหรือใบสำคัญจ่าย
        </button>
        {onDownload && (
          <button className="text-button" disabled={busy} onClick={onDownload}>
            ดาวน์โหลด PDF เท่าที่มี
          </button>
        )}
        <button
          className="text-button danger"
          disabled={busy}
          onClick={() => (sure ? onDelete() : setSure(true))}
        >
          {sure ? 'กดอีกครั้งเพื่อลบเรื่องและไฟล์ทั้งหมด' : 'ลบเรื่องนี้'}
        </button>
      </div>
      <footer>
        <button onClick={onClose}>ยกเลิก</button>
        <button
          className="primary"
          disabled={!title.trim()}
          onClick={() => onSave({ title: title.trim(), project: project.trim(), purpose })}
        >
          บันทึก
        </button>
      </footer>
    </Modal>
  );
}

/** "1-3, 5" as page numbers; empty when it names none of the file's pages. */
function pageNumbers(text: string, count: number) {
  const pages = new Set<number>();
  for (const part of text.split(',')) {
    const match = /^\s*(\d{1,3})\s*(?:-\s*(\d{1,3})\s*)?$/.exec(part);
    if (!match) return [];
    for (let n = Number(match[1]); n <= Math.min(count, Number(match[2] ?? match[1])); n++)
      if (n) pages.add(n);
  }
  return [...pages];
}
function pageText(source: PacketSource) {
  const used = source.pages.filter((page) => page.included).map((page) => page.number);
  const parts: string[] = [];
  for (let i = 0; i < used.length; i++) {
    const from = used[i];
    while (used[i + 1] === used[i] + 1) i++;
    parts.push(from === used[i] ? String(from) : `${from}-${used[i]}`);
  }
  return parts.join(', ');
}

function RowSheet({
  packet,
  row,
  doubts,
  busy,
  onClose,
  onAttach,
  onView,
  onRemove,
  onUse,
  onPages,
  onSkip,
  onReason,
  onDraft,
}: {
  packet: ClaimPacket;
  row: ClaimRow;
  doubts: Record<string, string>;
  busy: boolean;
  onClose: () => void;
  onAttach: () => void;
  onView: (source: PacketSource) => void;
  onRemove: (sourceId: string) => void;
  onUse: (sourceId: string) => void;
  onPages: (sourceId: string, pages: number[]) => void;
  onSkip: (skip: boolean) => void;
  onReason: (text: string) => void;
  onDraft: () => void;
}) {
  const [reason, setReason] = useState(packet.purpose);
  const others = packet.documents.filter((doc) => !row.sources.includes(doc));
  if (row.id === BV_REASON_ID)
    return (
      <Modal title={row.label} onClose={onClose}>
        <div className="claim-fields">
          <label>
            ใคร ทำอะไร เมื่อไร จากไหนไปไหน เพื่องานอะไร
            <textarea
              rows={5}
              value={reason}
              maxLength={1200}
              placeholder={BV_TEMPLATE}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
        </div>
        <p className="claim-hint" role="status">
          {bvReasonProblem(reason) ?? 'ครบทั้ง 5 ส่วน'}
        </p>
        <footer>
          <button onClick={onClose}>ยกเลิก</button>
          <button className="primary" onClick={() => onReason(reason.trim())}>
            บันทึก
          </button>
        </footer>
      </Modal>
    );
  return (
    <Modal title={row.label} onClose={onClose}>
      <p className="muted">{row.why}</p>
      {row.sources.map((doc) => (
        <div className="claim-file" key={doc.id}>
          <strong>{doc.name}</strong>
          {doubts[doc.id] && <p className="claim-hint warn">ไฟล์นี้ดูเหมือน “{doubts[doc.id]}”</p>}
          <div>
            <button className="text-button" onClick={() => onView(doc)}>
              เปิดดู
            </button>
            <button className="text-button danger" disabled={busy} onClick={() => onRemove(doc.id)}>
              เอาออก
            </button>
            {doc.pages.length > 1 && (
              <label>
                หน้าที่ใช้
                <input
                  key={pageText(doc)}
                  defaultValue={pageText(doc)}
                  aria-label={`หน้าที่ใช้ของ ${doc.name}`}
                  onBlur={(event) => {
                    const pages = pageNumbers(event.target.value, doc.pages.length);
                    if (!pages.length) event.target.value = pageText(doc);
                    else if (event.target.value.trim() !== pageText(doc)) onPages(doc.id, pages);
                  }}
                />
                จาก {doc.pages.length}
              </label>
            )}
          </div>
        </div>
      ))}
      {!row.skipped && others.length > 0 && (
        <label className="claim-reuse">
          ใช้ไฟล์ที่แนบไว้แล้ว
          <select value="" disabled={busy} onChange={(event) => onUse(event.target.value)}>
            <option value="" disabled>
              เลือกไฟล์
            </option>
            {others.map((doc) => (
              <option key={doc.id} value={doc.id}>
                {doc.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="claim-more">
        {row.id === 'receipt' && (
          <button className="text-button" onClick={onDraft}>
            ไม่มีใบเสร็จ ร่างใบสำคัญรับเงิน FM-AF-014
          </button>
        )}
        {row.id !== 'receipt' && !row.done && (
          <button className="text-button" onClick={() => onSkip(!row.skipped)}>
            {row.skipped ? 'เรื่องนี้ต้องใช้' : 'การเงินบอกว่าไม่ต้องใช้'}
          </button>
        )}
      </div>
      <footer>
        <button onClick={onClose}>ปิด</button>
        {!row.skipped && (
          <button className={row.done ? undefined : 'primary'} disabled={busy} onClick={onAttach}>
            <Paperclip size={16} />
            {row.done ? 'แนบเพิ่ม' : 'แนบ'}
          </button>
        )}
      </footer>
    </Modal>
  );
}

function SourceView({
  host,
  packetId,
  source,
  onClose,
}: {
  host: Host;
  packetId: string;
  source: PacketSource;
  onClose: () => void;
}) {
  const [view, setView] = useState<{ url: string; pages: number; blob: Blob } | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    let url = '';
    void (async () => {
      const blob = await host.call<Blob>('receiptPacketSource', { id: packetId, sourceId: source.id });
      const drawn =
        source.extension === 'pdf'
          ? await pdfPreview(blob).catch(() => ({ url: '', pages: source.pages.length }))
          : { url: URL.createObjectURL(blob), pages: 1 };
      url = drawn.url;
      if (live) setView({ ...drawn, blob });
      else if (url) URL.revokeObjectURL(url);
    })().catch((failure) => live && setError(explainError(failure)));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [host, packetId, source]);
  return (
    <Modal title={source.name} onClose={onClose} className="receipt-image-dialog">
      <div className="receipt-image-scroll">
        {error ? (
          <p role="alert">{error}</p>
        ) : !view ? (
          <Skeleton label="กำลังเปิดไฟล์" />
        ) : view.url ? (
          <img src={view.url} alt={`หน้าแรกของ ${source.name}`} />
        ) : (
          <p>แสดงตัวอย่างไม่ได้ กดดาวน์โหลดเพื่อเปิด</p>
        )}
      </div>
      <footer>
        {view && view.pages > 1 && <span className="muted">หน้า 1 จาก {view.pages}</span>}
        <button disabled={!view} onClick={() => view && saveBlob(view.blob, source.name)}>
          <Download size={16} />
          ดาวน์โหลด
        </button>
      </footer>
    </Modal>
  );
}
