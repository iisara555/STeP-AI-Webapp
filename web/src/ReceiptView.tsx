import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  ChevronRight,
  Download,
  FileImage,
  Image as ImageIcon,
  ListChecks,
  Receipt,
  RotateCw,
  ScanText,
  Upload,
  X,
} from './icons.tsx';
import type { DocumentRecord, ReceiptResult, Run } from '../../packages/harness-core/src/contracts.ts';
import { RECEIPT_BUYER, errorView } from '../../packages/harness-core/src/index.ts';
import type { ViewProps } from './App.tsx';
import { ReceiptOverview, receiptStatuses as statuses } from './ReceiptOverview.tsx';
import './receipt-overview.css';
import { Art, Busy, FreeTierNote, Modal } from './components.tsx';
import { prepareReceipt, uploadFile } from './uploads.ts';
import { receiptOcrHint } from '../../packages/harness-core/src/receipt-ocr.ts';
import { ApiError, saveBlob } from './host.ts';
import { cloudMode } from './gateway.ts';
import { pdfPreview } from './pdf-preview.ts';
import type { ReviewedReceipt } from '../../harness/desktop/src/receipt-packet.ts';
const ReceiptPacketBridge = lazy(() =>
  import('./ReceiptPacketBridge.tsx').then((m) => ({ default: m.ReceiptPacketBridge })),
);
const types: Record<ReceiptResult['document_type'], string> = {
  full_tax_invoice: 'ใบเสร็จรับเงิน/ใบกำกับภาษีแบบเต็มรูป',
  abbreviated_tax_invoice: 'ใบเสร็จรับเงิน/ใบกำกับภาษีอย่างย่อ',
  cash_bill: 'บิลเงินสด',
  general_receipt: 'ใบเสร็จรับเงินทั่วไป',
  unknown: 'ยังระบุประเภทไม่ได้',
};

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
    [sourceToken, setSourceToken] = useState('');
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
  const allFields = useRef<HTMLDetailsElement>(null);
  const showFields = () => {
    if (!allFields.current) return;
    allFields.current.open = true;
    allFields.current.querySelector('summary')?.focus({ preventScroll: true });
    allFields.current.scrollIntoView({ block: 'start' });
  };
  const downloadOriginal = document?.object_path
    ? () =>
        void host
          .download(document.object_path!)
          .then((blob) => saveBlob(blob, document.name))
          .catch(fail)
    : undefined;
  const editField = (index: number, value: string) => {
    if (result)
      editResult({ ...result, checks: result.checks.map((c, n) => (n === index ? { ...c, value } : c)) });
  };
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
  const save = async () => {
    if (!current?.document || !current.run || !current.result || !current.confirmed) return;
    const key = current.key;
    try {
      await host.call('receipt.review', {
        tenant,
        id: current.run.id,
        document: current.document.id,
        result: current.result,
        sourceConfirmed: true,
      });
      // Editing while a save is in flight must not mark the newer revision as confirmed.
      const latest = itemsRef.current.find((item) => item.key === key);
      if (latest?.confirmed && latest.result === current.result) patch(key, { saved: true });
    } catch (e) {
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

  const fieldValue = (needle: string) =>
    result?.checks.find((c) => c.field.includes(needle))?.value?.trim() || '';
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
    cloud && current?.confirmed && result && document && sourceToken
      ? {
          sourceToken,
          checked: true,
          recipient: fieldValue('ผู้รับ') || fieldValue('ร้าน') || fieldValue('ผู้ออก'),
          date: fieldValue('วันที่'),
          description:
            result.checks
              .map((c) => c.value)
              .filter(Boolean)
              .slice(0, 2)
              .join(' · ') || document.name,
          total: fieldValue('ยอดรวม') || fieldValue('จำนวนเงิน'),
          kind: mappedKind,
        }
      : undefined;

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
  const readingLabel =
    current?.run?.status === 'queued'
      ? 'กำลังรอคิวตรวจใบเสร็จ'
      : current?.phase === 'reading'
        ? cloud
          ? 'กำลังตรวจใบเสร็จ'
          : 'กำลังอ่านข้อความและจัดกลุ่มข้อมูล'
        : current?.phase === 'queued'
          ? 'รอคิวอ่าน'
          : 'กำลังเตรียมภาพ';

  /** The one main action of the page right now, kept in reach at the bottom of the screen. */
  const action = (() => {
    if (current?.phase === 'done' && result && !current.saved)
      return (
        <>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={current.confirmed}
              onChange={(e) => patch(current.key, { confirmed: e.target.checked, saved: false })}
            />
            ตรวจข้อมูลที่แสดงกับต้นฉบับ และแก้ส่วนที่อ่านผิดแล้ว
          </label>
          <button className="primary" disabled={!current.confirmed} onClick={() => void save()}>
            <Check size={16} />
            บันทึกผลตรวจ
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
    if (nextUnsaved)
      return (
        <>
          {current?.saved && <SavedNote />}
          <button className="primary" onClick={() => select(nextUnsaved.key)}>
            ใบถัดไป
            <ChevronRight size={16} />
          </button>
        </>
      );
    if (current?.saved) return <SavedNote />;
    return null;
  })();

  return (
    <div className="receipt-app-shell">
      <div className="page-heading">
        <div>
          <h1>{receiptMode === 'packet' ? 'ผู้ช่วยเบิกจ่าย · ชุดเอกสารเบิกจ่าย' : 'ผู้ช่วยเบิกจ่าย'}</h1>
          <p>
            {receiptMode === 'packet'
              ? 'จัดชุดเอกสารเบิกจ่าย ตรวจความสอดคล้อง ร่างใบสำคัญรับเงิน (FM-AF-014) และใบสำคัญจ่าย AFP'
              : 'ดูต้นฉบับ แก้ข้อมูลที่อ่านผิด แล้วตรวจยืนยันก่อนใช้ต่อ'}
          </p>
        </div>
      </div>
      {cloud && (
        <nav className="receipt-modes" aria-label="งานใบเสร็จและชุดเอกสาร">
          <button
            type="button"
            aria-pressed={receiptMode === 'review'}
            onClick={() => setReceiptMode('review')}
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
            ชุดเอกสารเบิกจ่าย
          </button>
        </nav>
      )}
      {cloud && packetOpened && (
        <div hidden={receiptMode !== 'packet'} className="receipt-app">
          <Suspense fallback={<Busy label="กำลังเปิดชุดเอกสารเบิกจ่าย" />}>
            <ReceiptPacketBridge
              active={receiptMode === 'packet'}
              host={host}
              review={reviewedForPacket}
              reviewedDocumentId={document?.object_path || document?.id}
              aiName={data.ai?.displayName || 'AI ขององค์กร'}
              onOpenAiSettings={() => {}}
              onError={fail}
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
      <div
        className={
          reviewing ? 'receipt-grid receipt-inspect' + (preview ? ' has-picture' : '') : 'receipt-grid'
        }
        style={receiptMode === 'packet' ? { display: 'none' } : undefined}
      >
        <section className="receipt-source" aria-label="ใบเสร็จต้นฉบับ">
          <header>
            <ScanText size={16} />
            <span>{items.length > 1 ? `ใบเสร็จ ${items.length} ใบ` : 'ใบเสร็จต้นฉบับ'}</span>
          </header>
          {items.length > 0 && (
            <ol className="receipt-queue" aria-label="ใบเสร็จที่เพิ่มไว้">
              {items.map((item, i) => (
                <li key={item.key}>
                  <button
                    type="button"
                    className={'receipt-thumb ' + item.phase + (item.saved ? ' saved' : '')}
                    aria-pressed={item.key === currentKey}
                    aria-label={`ใบที่ ${i + 1} ${item.name} · ${phaseLabel(item)}`}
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
          {current ? (
            <>
              <div
                className="receipt-preview-frame"
                tabIndex={0}
                role="region"
                aria-label="ภาพต้นฉบับ เลื่อนดูได้"
              >
                {preview ? (
                  <>
                    <img
                      src={preview}
                      alt={previewPages ? 'หน้าแรกของ PDF ต้นฉบับ' : 'ต้นฉบับใบเสร็จ'}
                      style={{ transform: `rotate(${current.rotation}deg)` }}
                    />
                    {previewPages > 1 && (
                      <p className="receipt-preview-pages small muted">
                        หน้า 1 จาก {previewPages} · หน้าอื่นเปิดจากปุ่มดาวน์โหลดต้นฉบับ
                      </p>
                    )}
                  </>
                ) : (
                  <div className="receipt-placeholder">
                    <FileImage size={36} />
                    <p>
                      {current.phase === 'uploading'
                        ? 'กำลังเตรียมภาพ'
                        : current.name.toLowerCase().endsWith('.pdf')
                          ? 'กำลังแสดงหน้าแรกของ PDF · ถ้าไม่ขึ้น เปิดต้นฉบับจากปุ่มดาวน์โหลดเพื่อตรวจเทียบ'
                          : 'เปิดต้นฉบับจากปุ่มดาวน์โหลดเพื่อตรวจเทียบ'}
                    </p>
                  </div>
                )}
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
                      disabled={['uploading', 'queued', 'reading'].includes(current.phase)}
                      onClick={() => void rotate()}
                    >
                      <RotateCw size={16} />
                    </button>
                  )}
                  <button
                    className="icon-button"
                    aria-label="เอาใบนี้ออก"
                    title="เอาใบนี้ออก"
                    disabled={['uploading', 'queued', 'reading'].includes(current.phase)}
                    onClick={() => remove(current.key)}
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>
              <p className="receipt-filename">{current.name}</p>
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
              <p className="receipt-support">PDF, JPG, PNG, WebP · ไม่เกิน 10 MB</p>
            </div>
          )}
          {receipts.length > 0 && (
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
          {current?.warnings.map((w) => (
            <p className="warning-note" key={w}>
              {w}
            </p>
          ))}
        </section>
        <div key={current?.key} className="receipt-form">
          {current && ['uploading', 'queued', 'reading'].includes(current.phase) ? (
            <section className="receipt-review-section">
              <Busy label={readingLabel} />
              <p className="muted">ต้นฉบับยังเก็บไว้ ผลที่อ่านได้จะให้คุณตรวจอีกครั้ง</p>
            </section>
          ) : current?.phase === 'failed' && !result ? (
            <section className="receipt-review-section">
              <h2>อ่านใบนี้ไม่สำเร็จ</h2>
              <p className="muted">{errorView(current.error || 'RUN_INTERRUPTED').title}</p>
            </section>
          ) : result && current ? (
            <>
              <ReceiptOverview
                name={current.name}
                preview={preview}
                rotation={current.rotation}
                result={result}
                original={(current.run?.result as { receipt?: ReceiptResult } | null)?.receipt}
                onEdit={editField}
                onShowFields={showFields}
                onDownload={downloadOriginal}
              />
              {result.warnings.map((warning, i) => (
                <p className="warning-note" key={i}>
                  {warning}
                </p>
              ))}
              <details ref={allFields} className="receipt-fold receipt-all-fields">
                <summary>
                  <ListChecks size={18} />
                  ดูข้อมูลทั้งหมด<small>{result.checks.length + 1} รายการ</small>
                </summary>
                <section className="receipt-review-section">
                  <div className="receipt-section-head">
                    <h2>ใบเสร็จประเภทไหน</h2>
                    <button
                      className="text-button"
                      disabled={cannotRead || reading || !current.document}
                      onClick={() => askConsent([current.key])}
                    >
                      {cloud ? 'ตรวจอีกครั้ง' : 'ตรวจจากภาพอีกครั้ง'}
                    </button>
                  </div>

                  {readingInfo && <p className="muted small">{receiptReadingLabel(readingInfo)}</p>}
                  <select
                    aria-label="ประเภทใบเสร็จ"
                    value={result.document_type}
                    onChange={(e) =>
                      editResult({
                        ...result,
                        document_type: e.target.value as ReceiptResult['document_type'],
                      })
                    }
                  >
                    {Object.entries(types).map(([key, title]) => (
                      <option key={key} value={key}>
                        {title}
                      </option>
                    ))}
                  </select>
                </section>
                <section className="receipt-review-section">
                  <h2>องค์ประกอบครบหรือไม่</h2>
                  <p className="result-summary">
                    {result.complete === 'complete'
                      ? 'พบข้อมูลหลักครบ · รอตรวจเทียบต้นฉบับ'
                      : result.complete === 'incomplete'
                        ? 'มีข้อมูลที่ยังขาดหรือไม่ตรง'
                        : 'ยังต้องตรวจข้อมูลบางจุด'}
                  </p>
                  <p className="muted small">
                    ลายเซ็นผู้รับเงิน:{' '}
                    {result.signature === 'present'
                      ? 'พบรอยลายเซ็น'
                      : result.signature === 'absent'
                        ? 'ไม่พบ'
                        : 'ยังระบุไม่ได้'}
                  </p>
                  {result.checks.map((check, i) => (
                    <div key={i} className={'receipt-value-row ' + check.status}>
                      <div>
                        <strong>{check.field}</strong>
                        <span className={'check-status ' + check.status}>{statuses[check.status]}</span>
                      </div>
                      <input
                        aria-label={'แก้ไข ' + check.field}
                        value={check.value || ''}
                        enterKeyHint="next"
                        placeholder={
                          check.status === 'uncertain' ? 'ตรวจจากต้นฉบับแล้วกรอก' : 'ยังไม่มีข้อมูล'
                        }
                        onChange={(e) => editField(i, e.target.value)}
                      />
                      {check.evidence && <small>อ่านได้ว่า: {check.evidence}</small>}
                    </div>
                  ))}
                </section>
              </details>
              <details className="receipt-fold receipt-guidance">
                <summary>ทำอะไรต่อ</summary>
                <ul>
                  {result.next_steps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ul>

                <p className="small muted">
                  ผลตรวจช่วยเตรียมเอกสาร ไม่ใช่การอนุมัติเบิกจ่ายหรือรับรองลายเซ็น
                </p>
              </details>
            </>
          ) : (
            <section className="receipt-review-section receipt-intro">
              <h2>ตรวจเฉพาะสิ่งที่ต้องรู้ก่อนเบิก</h2>
              <ol>
                <li>ใบเสร็จประเภทไหน</li>
                <li>ข้อมูลหลักครบตามเอกสารหรือไม่</li>
                <li>ต้องแก้ไขหรือเตรียมอะไรเพิ่ม</li>
              </ol>
              <p className="small muted receipt-note">
                ผลตรวจช่วยเตรียมเอกสาร ไม่ใช่การอนุมัติเบิกจ่าย เก็บต้นฉบับและยืนยันเงื่อนไขกับ AFP
              </p>
            </section>
          )}
          {!ocrReady && (
            <p className="warning-note">ตัวอ่านใบเสร็จภาษาไทยยังไม่เปิดบนเซิร์ฟเวอร์นี้ แจ้งผู้ดูแลระบบ</p>
          )}
          <section className="receipt-review-section receipt-buyer">
            <details>
              <summary>ข้อมูลผู้ซื้อที่ใช้ตรวจเทียบ</summary>
              <p className="muted">
                {RECEIPT_BUYER.name}
                <br />
                {RECEIPT_BUYER.address}
                <br />
                เลขประจำตัวผู้เสียภาษี 0-9940-00423-17-9
              </p>
            </details>
          </section>
          {reviewing && action && <div className="receipt-actionbar">{action}</div>}
        </div>
        {!reviewing && action && <div className="receipt-actionbar">{action}</div>}
      </div>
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
    .join(' · ');
}

function SavedNote() {
  return (
    <span className="receipt-saved" role="status">
      <CheckCircle2 size={16} />
      บันทึกผลตรวจแล้ว
    </span>
  );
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
            ถ้าโมเดลรองรับ ระบบจะส่งภาพให้ AI อ่านโดยตรง หากอ่านภาพไม่ได้ Typhoon OCR
            จะอ่านบนเซิร์ฟเวอร์ขององค์กร แล้วส่งเฉพาะข้อความให้ AI ตรวจ เทียบผลและลายเซ็นกับต้นฉบับก่อนนำไปใช้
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
