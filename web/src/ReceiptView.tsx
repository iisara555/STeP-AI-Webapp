import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  ChevronRight,
  Download,
  FileImage,
  Image as ImageIcon,
  Receipt,
  RotateCw,
  ScanText,
  Upload,
  X,
} from './icons.tsx';
import type { DocumentRecord, ReceiptResult, Run } from '../../packages/harness-core/src/contracts.ts';
import { errorView } from '../../packages/harness-core/src/index.ts';
import type { ViewProps } from './App.tsx';
import { ReceiptCard } from './ReceiptCard.tsx';
import { receiptFacts } from './receipt-checks.ts';
import './receipt-card.css';
import { Art, Busy, FreeTierNote, Modal, Swap, Skeleton } from './components.tsx';
import { prepareReceipt, uploadFile } from './uploads.ts';
import { receiptOcrHint } from '../../packages/harness-core/src/receipt-ocr.ts';
import { ApiError, saveBlob } from './host.ts';
import { cloudMode } from './gateway.ts';
import { pdfPreview } from './pdf-preview.ts';
import type { CheckedReceipt } from './ClaimCases.tsx';
import type { ReviewedReceipt } from '../../harness/desktop/src/receipt-packet.ts';
const ClaimCases = lazy(() => import('./ClaimCases.tsx').then((m) => ({ default: m.ClaimCases })));

/**
 * Picture types the camera may hand over. Listing them (not image/*) makes iOS Safari convert a HEIC photo to JPEG,
 * which the Gateway and the image worker both read.
 */
const CAMERA_ACCEPT = 'image/jpeg,image/png,image/webp';
const FILE_ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf';
const CAMERA_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
/** Errors while polling a check that only mean "ask again later"; the check itself goes on. */
const RETRY_READ = new Set(['NETWORK_ERROR', 'SERVER_ERROR', 'INTERNAL_ERROR', 'DATA_ERROR']);
const HISTORY_SHOWN = 8;

type Phase = 'uploading' | 'ready' | 'queued' | 'reading' | 'done' | 'failed';
/** One receipt on this page: a photo just taken, a file picked, a stored file or an earlier check. */
type Item = {
  key: string;
  name: string;
  /** The file as picked on this device; none for stored files and earlier checks. */
  file: File | null;
  /** Prepared copy used by the Supabase pilot's optional Thai OCR. */
  ocrFile?: File;
  /** Object URL of `file` when it is a picture, for the strip and the preview. */
  thumb: string;
  document: DocumentRecord | null;
  phase: Phase;
  rotation: number;
  warnings: string[];
  run: Run | null;
  result: ReceiptResult | null;
  /** The person pressed save: they compared it with the original. Any later edit clears both. */
  confirmed: boolean;
  saved: boolean;
  error?: string;
};

const codeOf = (e: unknown) =>
  e instanceof ApiError ? e.code : e instanceof Error ? e.message : 'NETWORK_ERROR';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const two = (n: number) => String(n).padStart(2, '0');

/** Phone cameras name every photo alike ("image.jpg" on iPhone); give each one a name staff can find later. */
function namedCapture(file: File, index: number, at: Date) {
  const ext = CAMERA_EXT[file.type];
  if (!ext) return file;
  const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
  return new File([file], `ใบเสร็จ-${stamp}${index ? '-' + (index + 1) : ''}.${ext}`, {
    type: file.type,
    lastModified: file.lastModified,
  });
}

function isTouch() {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

const RECEIPT_MODE_KEY = 'step.receiptMode';
function storedReceiptMode(): 'review' | 'packet' {
  try {
    return sessionStorage.getItem(RECEIPT_MODE_KEY) === 'packet' ? 'packet' : 'review';
  } catch {
    return 'review';
  }
}

export function ReceiptView({ host, data, tenant, refresh, fail }: ViewProps) {
  const [items, setItemsState] = useState<Item[]>([]),
    [currentKey, setCurrentKeyState] = useState(''),
    [preview, setPreview] = useState(''),
    [previewPages, setPreviewPages] = useState(0),
    [consent, setConsent] = useState<{
      keys: string[];
      providerName: string;
      providerConsent?: string;
    } | null>(null),
    [reading, setReading] = useState(false),
    [progress, setProgress] = useState<{ index: number; total: number } | null>(null),
    [history, setHistory] = useState<Run[]>([]),
    [historyOpen, setHistoryOpen] = useState(false),
    // Cloud Workspace reads receipts with the organization's AI (pictures) or its Thai OCR, when either is on.
    [ocrReady, setOcrReady] = useState(true),
    // Coming back to this page reopens the claim packets where the person left them, case chat included.
    [receiptMode, setReceiptModeState] = useState<'review' | 'packet'>(() => storedReceiptMode()),
    [packetOpened, setPacketOpened] = useState(() => storedReceiptMode() === 'packet'),
    [sourceToken, setSourceToken] = useState(''),
    [viewing, setViewing] = useState(false),
    [enlarged, setEnlarged] = useState(false),
    // The saved receipt on its way into a claim; the claims tab asks which one, or starts a new one.
    [handedOver, setHandedOver] = useState<CheckedReceipt | null>(null);
  const cloud = cloudMode();
  const touch = useMemo(isTouch, []);
  const fileInput = useRef<HTMLInputElement>(null),
    cameraInput = useRef<HTMLInputElement>(null),
    itemsRef = useRef<Item[]>([]),
    currentRef = useRef(''),
    uploads = useRef<Promise<unknown>>(Promise.resolve()),
    /** Bumped on unmount and tenant change, so uploads and reads of the old page stop touching state. */
    generation = useRef(0);

  const setItems = (edit: (prev: Item[]) => Item[]) => {
    itemsRef.current = edit(itemsRef.current);
    setItemsState(itemsRef.current);
  };
  const patch = (key: string, change: Partial<Item>) =>
    setItems((prev) => prev.map((item) => (item.key === key ? { ...item, ...change } : item)));
  const select = (key: string) => {
    currentRef.current = key;
    setCurrentKeyState(key);
  };

  const current = items.find((item) => item.key === currentKey) || null;
  const setReceiptMode = (mode: 'review' | 'packet') => {
    setReceiptModeState(mode);
    try {
      sessionStorage.setItem(RECEIPT_MODE_KEY, mode);
    } catch {
      // Storage can be unavailable; the choice still holds for this visit.
    }
  };
  const document = current?.document || null;
  const result = current?.result || null;
  const reviewing = current?.phase === 'done' && Boolean(result);
  const downloadOriginal = document?.object_path
    ? () =>
        void host
          .download(document.object_path!)
          .then((blob) => saveBlob(blob, document.name))
          .catch(fail)
    : undefined;
  const readingInfo = (current?.run?.result as { receiptReading?: ReceiptReading } | null)?.receiptReading;
  const uploading = items.some((item) => item.phase === 'uploading');
  const waiting = items.filter((item) => item.document && ['ready', 'failed'].includes(item.phase));
  const nextUnsaved = items.find((item) => item.key !== currentKey && item.phase === 'done' && !item.saved);

  const receipts = data.documents.filter(
    (d) =>
      d.tenant_id === tenant &&
      d.owner_id === data.user.id &&
      d.status === 'ready' &&
      (d.mime.startsWith('image/') || d.mime === 'application/pdf'),
  );

  useEffect(() => {
    if (!cloud) return;
    void host
      .call<{ available: boolean }>('receipt.status')
      .then((status) => setOcrReady(status.available))
      .catch(() => {});
  }, [cloud, host]);
  useEffect(() => {
    const mine = ++generation.current;
    void host
      .call<Run[]>('receipt.history', { tenant })
      .then((runs) => mine === generation.current && setHistory(runs))
      .catch(() => {});
    return () => {
      generation.current++;
      for (const item of itemsRef.current) if (item.thumb) URL.revokeObjectURL(item.thumb);
      itemsRef.current = [];
      setItemsState([]);
      select('');
      setReading(false);
    };
  }, [tenant, host]);
  // The preview, and the fingerprint the packet uses to recognise this exact file.
  useEffect(() => {
    const item = itemsRef.current.find((i) => i.key === currentKey);
    if (item?.file) {
      let active = true;
      let pdfUrl = '';
      if (item.thumb) setPreview(item.thumb);
      else if (item.file.type === 'application/pdf')
        void pdfPreview(item.file)
          .then((drawn) => {
            pdfUrl = drawn.url;
            if (!active) return URL.revokeObjectURL(drawn.url);
            setPreview(drawn.url);
            setPreviewPages(drawn.pages);
          })
          .catch(() => {});
      void item.file
        .arrayBuffer()
        .then((bytes) => crypto.subtle.digest('SHA-256', bytes))
        .then((digest) => {
          if (active)
            setSourceToken(
              Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(''),
            );
        })
        .catch(() => {});
      return () => {
        active = false;
        if (pdfUrl) URL.revokeObjectURL(pdfUrl);
        setPreview('');
        setPreviewPages(0);
        setSourceToken('');
      };
    }
    if (!document?.object_path) {
      setPreview('');
      setSourceToken('');
      return;
    }
    let active = true;
    let url = '';
    void host
      .download(document.object_path)
      .then(async (blob) => {
        if (!active) return;
        if (blob.type.startsWith('image/')) {
          url = URL.createObjectURL(blob);
          setPreview(url);
        } else if (blob.type === 'application/pdf' || document.mime === 'application/pdf') {
          const drawn = await pdfPreview(blob).catch(() => null);
          if (drawn && !active) URL.revokeObjectURL(drawn.url);
          else if (drawn) {
            url = drawn.url;
            setPreview(url);
            setPreviewPages(drawn.pages);
          }
        }
        const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
        if (active) {
          setSourceToken(Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(''));
        }
      })
      .catch(fail);
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
      setPreview('');
      setPreviewPages(0);
      setSourceToken('');
    };
  }, [currentKey, document?.id, host]);

  /** Stores each picked file (and its prepared copy) one after another, in the order they were picked. */
  const add = (list: File[], camera: boolean) => {
    if (!list.length) return;
    const at = new Date();
    const fresh: Item[] = list.map((picked, i) => {
      const file = camera ? namedCapture(picked, i, at) : picked;
      return {
        key: crypto.randomUUID(),
        name: file.name,
        file,
        thumb: file.type.startsWith('image/') ? URL.createObjectURL(file) : '',
        document: null,
        phase: 'uploading',
        rotation: 0,
        warnings: [],
        run: null,
        result: null,
        confirmed: false,
        saved: false,
      };
    });
    setItems((prev) => [...prev, ...fresh]);
    // Stay on a result being reviewed; otherwise show the newest receipt.
    const shown = itemsRef.current.find((item) => item.key === currentRef.current);
    if (!shown || shown.phase !== 'done' || shown.saved) select(fresh[0].key);
    const mine = generation.current;
    uploads.current = uploads.current
      .catch(() => {})
      .then(async () => {
        for (const item of fresh) {
          if (mine !== generation.current) return;
          try {
            const doc = await uploadFile(host, tenant, null, 'private', item.file!);
            if (mine !== generation.current) return;
            let warnings: string[] = [];
            let ocrFile = !cloud && host.readReceiptText ? item.file! : undefined;
            if (item.file!.type.startsWith('image/')) {
              const prepared = await prepareReceipt(item.file!);
              await uploadFile(host, tenant, null, 'private', prepared.file, doc.id);
              warnings = prepared.warnings;
              if (ocrFile) ocrFile = prepared.file;
            }
            if (mine === generation.current)
              patch(item.key, { document: doc, phase: 'ready', warnings, ocrFile });
          } catch (e) {
            if (mine !== generation.current) return;
            remove(item.key);
            fail(e);
          }
        }
        if (mine === generation.current) await refresh();
      });
  };
  const remove = (key: string) => {
    const index = itemsRef.current.findIndex((item) => item.key === key);
    const item = itemsRef.current[index];
    if (!item) return;
    if (item.thumb) URL.revokeObjectURL(item.thumb);
    setItems((prev) => prev.filter((i) => i.key !== key));
    if (currentRef.current === key) {
      const rest = itemsRef.current;
      select(rest[Math.min(index, rest.length - 1)]?.key || '');
    }
  };
  const rotate = async () => {
    if (!current?.document || !current.file) return;
    const key = current.key;
    const next = (current.rotation + 90) % 360;
    patch(key, { phase: 'uploading' });
    try {
      const prepared = await prepareReceipt(current.file, next);
      await uploadFile(host, tenant, null, 'private', prepared.file, current.document.id);
      patch(key, {
        rotation: next,
        ocrFile: current.ocrFile ? prepared.file : undefined,
        warnings: prepared.warnings,
        phase: 'ready',
        result: null,
        run: null,
        confirmed: false,
        saved: false,
      });
    } catch (e) {
      patch(key, { phase: current.phase === 'uploading' ? 'ready' : current.phase });
      fail(e);
    }
  };

  /** Waits for one check to end. Only reads the existing job again; never starts another reading here. */
  const finished = async (key: string, run: Run, mine: number): Promise<Run | null> => {
    let delay = 1000;
    for (;;) {
      await sleep(delay);
      if (mine !== generation.current) return null;
      try {
        const value = await host.call<Run>('run.read', { tenant, id: run.id });
        if (mine !== generation.current) return null;
        patch(key, { run: value });
        if (!['queued', 'running'].includes(value.status)) return value;
        delay = 1500;
      } catch (e) {
        if (mine !== generation.current) return null;
        fail(e);
        if (!RETRY_READ.has(codeOf(e))) throw e;
        delay = 5000;
      }
    }
  };
  /** Reads the receipts one at a time: the server checks one per person at a time. */
  const readAll = async (keys: string[], providerConsent?: string) => {
    const mine = generation.current;
    const todo = keys.filter((key) => itemsRef.current.find((i) => i.key === key)?.document);
    setReading(true);
    try {
      for (const [n, key] of todo.entries()) {
        if (mine !== generation.current) return;
        const item = itemsRef.current.find((i) => i.key === key);
        if (!item?.document || item.phase !== 'queued') continue;
        setProgress({ index: n + 1, total: todo.length });
        patch(key, { phase: 'reading', run: null, result: null, confirmed: false, saved: false, error: '' });
        let value: Run | null;
        try {
          const ocr =
            item.ocrFile && host.readReceiptText
              ? receiptOcrHint(await host.readReceiptText(item.ocrFile))
              : null;
          if (mine !== generation.current) return;
          const run = await host.call<Run>('run.start', {
            tenant,
            document: item.document.id,
            kind: 'receipt',
            requestId: crypto.randomUUID(),
            consent: true,
            providerConsent,
            ...(ocr ? { ocr } : {}),
          });
          if (mine !== generation.current) return;
          patch(key, { run });
          value = await finished(key, run, mine).catch((e) => {
            // finished() already showed it; the check may still be running on the server.
            patch(key, { phase: 'failed', error: codeOf(e) });
            throw e;
          });
        } catch (e) {
          if (mine !== generation.current) return;
          if (itemsRef.current.find((i) => i.key === key)?.phase === 'reading') {
            patch(key, { phase: 'failed', error: codeOf(e) });
            fail(e);
          }
          // Nothing more is sent until the person presses the button again.
          setItems((prev) => prev.map((i) => (i.phase === 'queued' ? { ...i, phase: 'ready' } : i)));
          return;
        }
        if (!value) return;
        const receipt =
          value.status === 'completed' ? (value.result as { receipt?: ReceiptResult })?.receipt : undefined;
        if (receipt) {
          patch(key, { phase: 'done', result: receipt });
          // Open the result unless the person is already reviewing another one.
          const shown = itemsRef.current.find((i) => i.key === currentRef.current);
          if (!shown || shown.key === key || shown.phase !== 'done' || shown.saved) select(key);
          void host
            .call<Run[]>('receipt.history', { tenant })
            .then((runs) => mine === generation.current && setHistory(runs))
            .catch(() => {});
        } else {
          const code = value.status === 'completed' ? 'PROVIDER_STREAM_INVALID' : value.error_code;
          patch(key, { phase: 'failed', error: code || 'RUN_INTERRUPTED' });
          if (code) fail(new Error(code));
        }
      }
    } finally {
      if (mine === generation.current) {
        setReading(false);
        setProgress(null);
      }
    }
  };
  const askConsent = (keys: string[]) =>
    setConsent({
      keys,
      providerName: data.ai?.displayName || 'Google Gemini API',
      providerConsent: data.ai?.consentId,
    });
  const start = () => {
    if (!consent) return;
    const { keys, providerConsent } = consent;
    setConsent(null);
    setItems((prev) => prev.map((i) => (keys.includes(i.key) && i.document ? { ...i, phase: 'queued' } : i)));
    void readAll(keys, providerConsent);
  };
  /** One press says "I compared it with the original" and saves that. */
  const save = async () => {
    if (!current?.document || !current.run || !current.result) return;
    const { key, result: reviewed } = current;
    patch(key, { confirmed: true });
    try {
      await host.call('receipt.review', {
        tenant,
        id: current.run.id,
        document: current.document.id,
        result: reviewed,
        sourceConfirmed: true,
      });
      // Editing while a save is in flight must not mark the newer revision as confirmed.
      const latest = itemsRef.current.find((item) => item.key === key);
      if (latest?.confirmed && latest.result === reviewed) patch(key, { saved: true });
    } catch (e) {
      if (itemsRef.current.find((item) => item.key === key)?.result === reviewed)
        patch(key, { confirmed: false });
      fail(e);
    }
  };
  const openHistory = async (r: Run) => {
    const found = itemsRef.current.find((item) => item.run?.id === r.id);
    if (found) {
      select(found.key);
      return;
    }
    const doc = data.documents.find((d) => d.id === r.document_id) || null;
    const key = crypto.randomUUID();
    const mine = generation.current;
    setItems((prev) => [
      ...prev,
      {
        key,
        name: doc?.name || 'ใบเสร็จ',
        file: null,
        thumb: '',
        document: doc,
        phase: r.status === 'completed' ? 'done' : 'failed',
        rotation: 0,
        warnings: [],
        run: r,
        result: (r.result as { receipt?: ReceiptResult })?.receipt || null,
        confirmed: false,
        saved: false,
        error: r.error_code || undefined,
      },
    ]);
    select(key);
    try {
      const review = await host.call<{ review: ReceiptResult; reviewed_at: string } | null>(
        'receipt.read-review',
        { tenant, id: r.id },
      );
      if (mine === generation.current && review)
        patch(key, { result: review.review, confirmed: true, saved: true, phase: 'done' });
    } catch (e) {
      if (mine === generation.current) fail(e);
    }
  };
  const pickStored = (id: string) => {
    const doc = receipts.find((d) => d.id === id);
    if (!doc) return;
    const found = itemsRef.current.find((item) => item.document?.id === id && !item.run);
    if (found) return select(found.key);
    const key = crypto.randomUUID();
    setItems((prev) => [
      ...prev,
      {
        key,
        name: doc.name,
        file: null,
        thumb: '',
        document: doc,
        phase: 'ready',
        rotation: 0,
        warnings: [],
        run: null,
        result: null,
        confirmed: false,
        saved: false,
      },
    ]);
    select(key);
  };
  const editResult = (next: ReceiptResult) =>
    current && patch(current.key, { result: next, confirmed: false, saved: false });

  const mappedKind: ReviewedReceipt['kind'] =
    result?.document_type === 'full_tax_invoice'
      ? 'tax_invoice'
      : result?.document_type === 'abbreviated_tax_invoice'
        ? 'abbreviated_tax_invoice'
        : result?.document_type === 'cash_bill'
          ? 'cash_bill'
          : result?.document_type === 'general_receipt'
            ? 'receipt'
            : '';
  const reviewedForPacket: ReviewedReceipt | undefined =
    cloud && current?.saved && result && document && sourceToken
      ? {
          sourceToken,
          checked: true,
          recipient: receiptFacts(result).merchant,
          date: receiptFacts(result).date,
          description: receiptFacts(result).items || document.name,
          total: receiptFacts(result).total,
          kind: mappedKind,
        }
      : undefined;

  const busy = Boolean(current && ['uploading', 'queued', 'reading'].includes(current.phase));
  const cannotRead = Boolean(data.ai?.textOnly) || !ocrReady;
  const pickFiles = () => fileInput.current?.click();
  const takePhoto = () => cameraInput.current?.click();
  const phaseLabel = (item: Item) =>
    item.phase === 'uploading'
      ? 'กำลังเตรียมภาพ'
      : item.phase === 'queued'
        ? 'รอคิว'
        : item.phase === 'reading'
          ? 'กำลังอ่าน'
          : item.phase === 'failed'
            ? 'อ่านไม่สำเร็จ'
            : item.phase === 'done'
              ? item.saved
                ? 'บันทึกแล้ว'
                : 'รอตรวจผล'
              : 'ยังไม่ได้อ่าน';
  /** The one main action of the page right now, kept in reach at the bottom of the screen. */
  const action = (() => {
    if (current?.phase === 'done' && result && !current.saved)
      return (
        <button className="primary" disabled={!document || current.confirmed} onClick={() => void save()}>
          <Swap
            busy={Boolean(current.confirmed)}
            label={
              <>
                <Check size={16} />
                เทียบต้นฉบับแล้ว บันทึก
              </>
            }
            busyLabel="กำลังบันทึก"
          />
        </button>
      );
    const next =
      nextUnsaved &&
      ((className?: string) => (
        <button className={className} onClick={() => select(nextUnsaved.key)}>
          ใบถัดไป
          <ChevronRight size={16} />
        </button>
      ));
    if (cloud && document && result && current?.saved)
      return (
        <>
          {next?.()}
          <button
            className="primary"
            disabled={!reviewedForPacket}
            onClick={() => {
              if (!reviewedForPacket) return;
              setHandedOver({
                review: reviewedForPacket,
                documentId: document.object_path || document.id,
                name: receiptFacts(result).merchant || current.name,
              });
              setPacketOpened(true);
              setReceiptMode('packet');
            }}
          >
            ทำเรื่องเบิกต่อ
          </button>
        </>
      );
    if (waiting.length && !reading && !uploading)
      return (
        <button
          className="primary"
          disabled={cannotRead}
          onClick={() => askConsent(waiting.map((item) => item.key))}
        >
          <ScanText size={16} />
          {waiting.length === 1 ? 'เริ่มตรวจใบเสร็จ' : `ตรวจใบเสร็จ ${waiting.length} ใบ`}
        </button>
      );
    if (reading || uploading)
      return (
        <Busy
          label={
            uploading
              ? 'กำลังเตรียมภาพ'
              : progress && progress.total > 1
                ? `กำลังอ่านใบที่ ${progress.index} จาก ${progress.total}`
                : 'กำลังอ่านใบเสร็จ'
          }
        />
      );
    if (next) return next('primary');
    return null;
  })();

  const tools = current && (
    <div className="receipt-preview-tools">
      {document?.object_path && (
        <button
          className="icon-button"
          aria-label="ดาวน์โหลดต้นฉบับ"
          title="ดาวน์โหลดต้นฉบับ"
          onClick={downloadOriginal}
        >
          <Download size={16} />
        </button>
      )}
      {current.file?.type.startsWith('image/') && current.document && (
        <button
          className="icon-button"
          aria-label="หมุนภาพ"
          title="หมุนภาพ"
          disabled={busy}
          onClick={() => void rotate()}
        >
          <RotateCw size={16} />
        </button>
      )}
      <button
        className="icon-button"
        aria-label="เอาใบนี้ออก"
        title="เอาใบนี้ออก"
        disabled={busy}
        onClick={() => {
          setViewing(false);
          remove(current.key);
        }}
      >
        <X size={16} />
      </button>
    </div>
  );
  const picture = preview && current && (
    <img
      src={preview}
      alt={previewPages ? 'หน้าแรกของ PDF ต้นฉบับ' : 'ต้นฉบับใบเสร็จ'}
      style={{ transform: `rotate(${current.rotation}deg)` }}
    />
  );
  const morePages = previewPages > 1 && (
    <p className="receipt-preview-pages small muted">
      หน้า 1 จาก {previewPages} หน้าอื่นเปิดจากปุ่มดาวน์โหลดต้นฉบับ
    </p>
  );

  return (
    <div className="receipt-app-shell page-frame">
      <div className="page-heading">
        <div>
          <h1>ผู้ช่วยเบิกจ่าย</h1>
        </div>
      </div>
      {cloud && (
        <nav className="receipt-modes" aria-label="งานใบเสร็จและเรื่องเบิก">
          <button
            type="button"
            aria-pressed={receiptMode === 'review'}
            onClick={() => {
              setHandedOver(null);
              setReceiptMode('review');
            }}
          >
            ตรวจใบเสร็จ
          </button>
          <button
            type="button"
            aria-pressed={receiptMode === 'packet'}
            onClick={() => {
              setPacketOpened(true);
              setReceiptMode('packet');
            }}
          >
            เรื่องเบิก
          </button>
        </nav>
      )}
      {cloud && packetOpened && (
        <div hidden={receiptMode !== 'packet'} className="receipt-app">
          <Suspense fallback={<Skeleton label="กำลังเปิดเรื่องเบิก" lines={4} />}>
            <ClaimCases
              active={receiptMode === 'packet'}
              host={host}
              aiName={data.ai?.displayName || 'AI ขององค์กร'}
              incoming={handedOver ?? undefined}
              onTaken={() => setHandedOver(null)}
              onCheckReceipt={() => {
                setHandedOver(null);
                setReceiptMode('review');
                fileInput.current?.click();
              }}
            />
          </Suspense>
        </div>
      )}
      <input
        aria-label="เลือกไฟล์อัปโหลด"
        className="visually-hidden"
        tabIndex={-1}
        type="file"
        multiple
        accept={FILE_ACCEPT}
        ref={fileInput}
        onChange={(e) => {
          add(Array.from(e.target.files || []), false);
          e.target.value = '';
        }}
      />
      <input
        aria-label="ภาพจากกล้อง"
        className="visually-hidden"
        tabIndex={-1}
        type="file"
        accept={CAMERA_ACCEPT}
        capture="environment"
        ref={cameraInput}
        onChange={(e) => {
          add(Array.from(e.target.files || []), true);
          e.target.value = '';
        }}
      />
      {receiptMode !== 'packet' && items.length > 0 && (
        <ol className="receipt-queue" aria-label="ใบเสร็จที่เพิ่มไว้">
          {items.map((item, i) => (
            <li key={item.key}>
              <button
                type="button"
                className={'receipt-thumb ' + item.phase + (item.saved ? ' saved' : '')}
                aria-pressed={item.key === currentKey}
                aria-label={`ใบที่ ${i + 1} ${item.name} ${phaseLabel(item)}`}
                title={item.name}
                onClick={() => select(item.key)}
              >
                {item.thumb ? (
                  <img src={item.thumb} alt="" style={{ transform: `rotate(${item.rotation}deg)` }} />
                ) : (
                  <FileImage size={20} />
                )}
                <span className="receipt-thumb-mark" aria-hidden="true">
                  {item.saved ? <Check size={12} /> : null}
                </span>
              </button>
            </li>
          ))}
          <li className="receipt-queue-add">
            {touch && (
              <button type="button" aria-label="ถ่ายใบถัดไป" title="ถ่ายใบถัดไป" onClick={takePhoto}>
                <Camera size={20} />
              </button>
            )}
            <button
              type="button"
              aria-label={touch ? 'เลือกรูปหรือ PDF' : 'เพิ่มใบเสร็จ'}
              title={touch ? 'เลือกรูปหรือ PDF' : 'เพิ่มใบเสร็จ'}
              onClick={pickFiles}
            >
              {touch ? <ImageIcon size={20} /> : <Upload size={18} />}
            </button>
          </li>
        </ol>
      )}
      <div
        className={reviewing ? 'receipt-grid receipt-inspect' : 'receipt-grid'}
        style={receiptMode === 'packet' ? { display: 'none' } : undefined}
      >
        <section className="receipt-source" aria-label="ใบเสร็จต้นฉบับ">
          {current ? (
            <>
              <button type="button" className="receipt-strip" onClick={() => setViewing(true)}>
                {picture || <FileImage size={24} />}
                <span>
                  <strong>ดูต้นฉบับ</strong>
                  <small>{current.name}</small>
                </span>
                <ChevronRight size={16} />
              </button>
              <div className="receipt-preview-frame">
                {picture ? (
                  <>
                    <button
                      type="button"
                      className="receipt-zoom"
                      aria-label="ขยายใบเสร็จต้นฉบับ"
                      onClick={() => setViewing(true)}
                    >
                      {picture}
                    </button>
                    {morePages}
                  </>
                ) : (
                  <div className="receipt-placeholder">
                    <FileImage size={36} />
                    <p>
                      {current.phase === 'uploading'
                        ? 'กำลังเตรียมภาพ'
                        : 'ถ้าภาพไม่ขึ้น เปิดต้นฉบับจากปุ่มดาวน์โหลดเพื่อตรวจเทียบ'}
                    </p>
                  </div>
                )}
                {tools}
              </div>
              <p className="receipt-filename">{current.name}</p>
              {!reviewing &&
                current.warnings.map((w) => (
                  <p className="warning-note" key={w}>
                    {w}
                  </p>
                ))}
            </>
          ) : (
            <div className="receipt-empty">
              <Art scene="receipt" />
              <p>{touch ? 'ถ่ายให้เห็นทั้งใบ ตัวอักษรชัด' : 'เลือกรูปหรือ PDF ของใบเสร็จ ได้หลายไฟล์'}</p>
              <div className="receipt-start">
                {touch && (
                  <button className="primary" onClick={takePhoto}>
                    <Camera size={18} />
                    ถ่ายรูปใบเสร็จ
                  </button>
                )}
                <button className={touch ? '' : 'primary'} onClick={pickFiles}>
                  {touch ? <ImageIcon size={16} /> : <Upload size={16} />}
                  {touch ? 'เลือกรูปหรือ PDF' : 'เลือกใบเสร็จ'}
                </button>
              </div>
              <p className="receipt-support">PDF, JPG, PNG, WebP ไม่เกิน 10 MB</p>
            </div>
          )}
        </section>
        <div className="receipt-form">
          <ReceiptCard
            key={current?.key || 'none'}
            name={current?.name || ''}
            reading={current?.phase === 'queued' || current?.phase === 'reading'}
            error={
              current?.phase === 'failed' && !result
                ? errorView(current.error || 'RUN_INTERRUPTED').title
                : undefined
            }
            result={reviewing ? result : null}
            original={(current?.run?.result as { receipt?: ReceiptResult } | null)?.receipt}
            saved={Boolean(current?.saved)}
            onEdit={editResult}
            onShowImage={() => setViewing(true)}
            footer={
              reviewing &&
              current && (
                <p className="receipt-read-by">
                  {readingInfo && <span>{receiptReadingLabel(readingInfo)}</span>}
                  <button
                    className="text-button"
                    disabled={cannotRead || reading || !current.document}
                    onClick={() => askConsent([current.key])}
                  >
                    ตรวจอีกครั้ง
                  </button>
                </p>
              )
            }
          />
          {!ocrReady && (
            <p className="warning-note">ตัวอ่านใบเสร็จภาษาไทยยังไม่เปิดบนเซิร์ฟเวอร์นี้ แจ้งผู้ดูแลระบบ</p>
          )}
          <p className="receipt-disclaimer">ผลตรวจช่วยเตรียมเอกสาร ไม่ใช่การอนุมัติเบิกจ่าย</p>
        </div>
        {action && <div className="receipt-actionbar">{action}</div>}
      </div>
      {receipts.length > 0 && receiptMode !== 'packet' && (
        <label className="existing-file">
          หรือเลือกไฟล์ที่เก็บไว้
          <select
            aria-label="เลือกใบเสร็จที่เก็บไว้"
            value={!current?.run && document ? document.id : ''}
            disabled={reading || uploading}
            onChange={(e) => pickStored(e.target.value)}
          >
            <option value="">เลือกเอกสาร</option>
            {receipts.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {history.length > 0 && receiptMode !== 'packet' && (
        <section className="receipt-history">
          <h2>ผลตรวจล่าสุด</h2>
          {(historyOpen ? history : history.slice(0, HISTORY_SHOWN)).map((r) => (
            <button disabled={uploading} key={r.id} onClick={() => void openHistory(r)}>
              <Receipt size={16} />
              <span>{data.documents.find((d) => d.id === r.document_id)?.name || 'ใบเสร็จ'}</span>
              <small>
                {r.status === 'completed' ? 'ดูผลตรวจ' : errorView(r.error_code || 'RUN_INTERRUPTED').title}
              </small>
            </button>
          ))}
          {!historyOpen && history.length > HISTORY_SHOWN && (
            <button className="receipt-history-more" onClick={() => setHistoryOpen(true)}>
              ดูทั้งหมด {history.length} รายการ
            </button>
          )}
        </section>
      )}
      {viewing && current && (
        <Modal title="ใบเสร็จต้นฉบับ" onClose={() => setViewing(false)} className="receipt-image-dialog">
          <div className="receipt-image-scroll">
            {picture ? (
              <button
                type="button"
                className={enlarged ? 'enlarged' : undefined}
                aria-label={enlarged ? 'ย่อภาพ' : 'ขยายภาพ'}
                onClick={() => setEnlarged(!enlarged)}
              >
                {picture}
              </button>
            ) : (
              <div className="receipt-placeholder">
                <FileImage size={36} />
                <p>เปิดต้นฉบับจากปุ่มดาวน์โหลดเพื่อตรวจเทียบ</p>
              </div>
            )}
            {morePages}
          </div>
          {tools}
        </Modal>
      )}
      {consent && consent.keys.length > 0 && (
        <ConsentDialog
          cloud={cloud}
          names={consent.keys.map((key) => items.find((item) => item.key === key)?.name || 'ใบเสร็จ')}
          providerName={consent.providerName}
          ai={data.ai}
          onCancel={() => setConsent(null)}
          onConfirm={start}
        />
      )}
    </div>
  );
}

type ReceiptReading = { source: 'ocr' | 'image'; model?: string; ocrReason?: string; elapsedMs?: number };

const ocrReasons: Record<string, string> = {
  'vision-disabled': 'ปิดการอ่านภาพจาก AI',
  'file-too-large': 'ไฟล์เกินขนาดที่ส่งให้ AI อ่านภาพได้',
  'model-text-only': 'โมเดลที่ใช้ยังอ่านภาพไม่ได้',
  'model-list-unavailable': 'ตรวจความสามารถของโมเดลไม่ได้',
  'image-service-error': 'บริการ AI อ่านภาพขัดข้อง',
  'image-result-invalid': 'ผลอ่านภาพไม่อยู่ในรูปแบบที่ใช้ตรวจได้',
  'image-answer-cut-off': 'ผลอ่านภาพยาวเกินจึงถูกตัด',
};

function receiptReadingLabel(info: ReceiptReading) {
  const seconds = info.elapsedMs === undefined ? undefined : Math.round(info.elapsedMs / 1000);
  return [
    info.source === 'ocr' ? 'อ่านด้วย Typhoon OCR' : 'อ่านภาพด้วย AI ขององค์กร',
    info.ocrReason && ocrReasons[info.ocrReason],
    info.model && (info.source === 'ocr' ? `AI ตรวจข้อความด้วย ${info.model}` : info.model),
    seconds !== undefined && `ใช้เวลา ${seconds} วินาที`,
  ]
    .filter(Boolean)
    .join(', ');
}

function ConsentDialog({
  cloud,
  names,
  providerName,
  ai,
  onCancel,
  onConfirm,
}: {
  cloud: boolean;
  names: string[];
  providerName: string;
  ai: ViewProps['data']['ai'];
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const what = names.length === 1 ? `“${names[0]}”` : `ใบเสร็จ ${names.length} ใบ`;
  const count =
    names.length === 1 ? 'นับเป็นงานหนึ่งครั้งของวันนี้' : `นับเป็นงาน ${names.length} ครั้งของวันนี้`;
  return (
    <Modal title="ส่งใบเสร็จให้ AI อ่าน" onClose={onCancel}>
      {cloud ? (
        <>
          <p>
            ให้ AI ขององค์กรตรวจ {what} {count}
          </p>
          <p className="muted">
            ส่งภาพให้ AI อ่าน ถ้าอ่านภาพไม่ได้ Typhoon OCR จะถอดข้อความบนเซิร์ฟเวอร์ขององค์กร
            แล้วส่งเฉพาะข้อความให้ AI
          </p>
        </>
      ) : (
        <>
          <p>
            ส่งภาพ {what} ให้ {providerName} เพื่อตรวจข้อมูลและลายเซ็น ใช้วงเงิน AI ขององค์กร
          </p>
          <p className="muted">
            เก็บต้นฉบับไว้เสมอ ภาพที่ปรับก่อนอ่านเป็นสำเนา ผลที่อ่านได้ยังต้องตรวจเทียบก่อนนำไปใช้
          </p>
          <FreeTierNote ai={ai} />
        </>
      )}
      <footer>
        <button onClick={onCancel}>ยกเลิก</button>
        <button className="primary" onClick={onConfirm}>
          ยืนยันและเริ่มตรวจ
        </button>
      </footer>
    </Modal>
  );
}
