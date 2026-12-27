import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  Eye,
  FileText,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from './icons.tsx';
import { ChatAnswer } from './ChatAnswer.tsx';
import { isImageFileName } from './chat-images.ts';
import { Modal, Skeleton } from './components.tsx';
import { ApiError, saveBlob, type Host } from './host.ts';
import { WebAppFrame } from './WebAppFrame.tsx';

type PreviewBlock =
  | { kind: 'heading' | 'paragraph'; text: string }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'section'; title: string };

type WorkspacePreviewData =
  | { kind: 'document' | 'sheet' | 'slides'; blocks: PreviewBlock[]; truncated: boolean }
  | { kind: 'image'; url: string }
  | { kind: 'text'; text: string; markdown: boolean; truncated: boolean }
  /** A web page the AI made; `appUrl` when it may run here (the Gateway's closed frame), else its code only. */
  | { kind: 'html'; text: string; truncated: boolean; appUrl?: string }
  | { kind: 'pdf'; bytes: number };

function previewBlocksText(data: WorkspacePreviewData): string {
  if (data.kind === 'text' || data.kind === 'html') return data.text;
  if (data.kind === 'image' || data.kind === 'pdf') return '';
  return data.blocks
    .map((b) =>
      b.kind === 'table'
        ? b.rows.map((r) => r.join('\t')).join('\n')
        : b.kind === 'section'
          ? `## ${data.kind === 'slides' ? `สไลด์ที่ ${b.title}` : b.title}`
          : b.text,
    )
    .join('\n\n');
}

function PdfCanvasPreview({
  loadBytes,
  fail,
}: {
  loadBytes: () => Promise<Uint8Array>;
  fail: (err: unknown) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [doc, setDoc] = useState<any>(null);
  const [page, setPage] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    let loadedTask: any = null;
    setLoading(true);
    setDoc(null);
    setPage(1);
    void (async () => {
      try {
        const [bytes, pdfjs] = await Promise.all([loadBytes(), import('pdfjs-dist')]);
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          'pdfjs-dist/build/pdf.worker.min.mjs',
          import.meta.url,
        ).href;
        loadedTask = pdfjs.getDocument({ data: bytes });
        const pdfDoc = await loadedTask.promise;
        if (cancelled) {
          await loadedTask.destroy().catch(() => {});
          return;
        }
        setNumPages(pdfDoc.numPages);
        setDoc(pdfDoc);
      } catch (err) {
        if (!cancelled) fail(err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      void loadedTask?.destroy?.().catch(() => {});
    };
  }, [loadBytes, fail]);

  useEffect(() => {
    if (!doc || !canvasRef.current) return;
    let active = true;
    let renderTask: any = null;
    void (async () => {
      try {
        const pdfPage = await doc.getPage(page);
        if (!active || !canvasRef.current) return;
        const viewport = pdfPage.getViewport({ scale: 1.4 });
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        renderTask = pdfPage.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
      } catch (err) {
        if (active && (err as { name?: string })?.name !== 'RenderingCancelledException') fail(err);
      }
    })();
    return () => {
      active = false;
      renderTask?.cancel?.();
    };
  }, [doc, page, fail]);

  if (loading) return <Skeleton label="กำลังเปิด PDF" lines={6} />;
  if (!doc) return <p className="muted small">ไม่สามารถแสดง PDF นี้ได้</p>;
  return (
    <div className="pdf-preview-wrap">
      {numPages > 1 && (
        <div className="pdf-preview-nav">
          <button
            type="button"
            className="quiet"
            disabled={page <= 1}
            aria-label="หน้าก่อนหน้า"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft size={15} />
          </button>
          <span className="small muted">
            หน้า {page} / {numPages}
          </span>
          <button
            type="button"
            className="quiet"
            disabled={page >= numPages}
            aria-label="หน้าถัดไป"
            onClick={() => setPage((p) => Math.min(numPages, p + 1))}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      )}
      <canvas ref={canvasRef} className="file-preview-pdf-canvas" />
    </div>
  );
}

export function FilePreviewPane({
  name,
  path,
  host,
  onUseInChat,
  onAskFix,
  onClose,
  back,
  fail,
}: {
  name: string;
  path: string;
  host: Host;
  onUseInChat?: (text: string) => void;
  /** Puts a request to fix a web page's error in the chat (the chat's own composer); else onUseInChat. */
  onAskFix?: (text: string) => void;
  onClose: () => void;
  /** Inside a pane that has its own close: closing the preview goes back to the file list (an arrow, not a second ✕). */
  back?: boolean;
  fail: (err: unknown) => void;
}) {
  const [rawMarkdown, setRawMarkdown] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [restart, setRestart] = useState(0);
  const [appError, setAppError] = useState('');
  const appRef = useRef<HTMLDivElement>(null);
  const askFix = onAskFix ?? onUseInChat;
  const [preview, setPreview] = useState<WorkspacePreviewData | 'loading' | 'unsupported' | 'error'>(
    'loading',
  );
  useEffect(() => {
    let active = true;
    let fallbackUrl = '';
    setPreview('loading');
    setLightboxOpen(false);
    setAppError('');
    void host.call<WorkspacePreviewData>('document.preview', { id: path }).then(
      (result) => {
        if (active) setPreview(result);
      },
      async (error: unknown) => {
        if (isImageFileName(name)) {
          try {
            const downloaded = await host.download(path);
            if (!active) return;
            fallbackUrl = URL.createObjectURL(downloaded);
            setPreview({ kind: 'image', url: fallbackUrl });
            return;
          } catch {
            // Fall through to error handling.
          }
        }
        if (active)
          setPreview(
            error instanceof ApiError && error.code === 'PREVIEW_UNSUPPORTED' ? 'unsupported' : 'error',
          );
      },
    );
    return () => {
      active = false;
      if (fallbackUrl) URL.revokeObjectURL(fallbackUrl);
    };
  }, [host, path, name]);
  const loadPdfBytes = useCallback(
    async () => new Uint8Array(await (await host.download(path)).arrayBuffer()),
    [host, path],
  );
  const data = typeof preview === 'object' ? preview : null;
  const app = data?.kind === 'html' && data.appUrl && !showCode ? data.appUrl : null;

  return (
    <section className="file-preview workspace-file-preview" aria-label={`ดูไฟล์ ${name}`}>
      <header>
        <div className="file-preview-name">
          {back && (
            <button
              type="button"
              className="icon"
              onClick={onClose}
              aria-label="กลับไปรายการไฟล์"
              title="กลับ"
            >
              <ChevronLeft size={17} />
            </button>
          )}
          <strong title={name}>
            <FileText size={15} /> {name}
          </strong>
        </div>
        <div className="tool-actions">
          {data && onUseInChat && (
            <button
              type="button"
              className="quiet"
              onClick={() => {
                if (data.kind === 'image') {
                  onUseInChat(`![${name}](step-file://${name})\n\nช่วยดูและอธิบายภาพ ${name} นี้`);
                  return;
                }
                const extracted = previewBlocksText(data);
                onUseInChat(
                  extracted
                    ? `ไฟล์: ${name}\n\n${extracted.slice(0, 12000)}`
                    : `ช่วยอ่านและสรุปไฟล์ ${name} ใน Workspace นี้`,
                );
              }}
            >
              ใช้เนื้อหาในแชต
            </button>
          )}
          {data?.kind === 'image' && (
            <button
              type="button"
              className="quiet"
              aria-label={`ขยายดู ${name}`}
              onClick={() => setLightboxOpen(true)}
            >
              <Eye size={14} />
              ขยายดู
            </button>
          )}
          {data?.kind === 'text' && data.markdown && (
            <button type="button" className="quiet" onClick={() => setRawMarkdown((v) => !v)}>
              {rawMarkdown ? 'ดูแบบจัดรูปแบบ' : 'ดูข้อความดิบ'}
            </button>
          )}
          {data?.kind === 'html' && data.appUrl && (
            <>
              {!showCode && (
                <button
                  type="button"
                  className="icon"
                  aria-label="เริ่มหน้าเว็บใหม่"
                  title="เริ่มใหม่"
                  onClick={() => {
                    setAppError('');
                    setRestart((n) => n + 1);
                  }}
                >
                  <RotateCcw size={15} />
                </button>
              )}
              {!showCode && typeof document !== 'undefined' && document.fullscreenEnabled && (
                <button
                  type="button"
                  className="icon"
                  aria-label={`เต็มจอ ${name}`}
                  title="เต็มจอ"
                  onClick={() => void appRef.current?.requestFullscreen?.().catch(() => {})}
                >
                  <Maximize2 size={15} />
                </button>
              )}
              <button type="button" className="quiet" onClick={() => setShowCode((v) => !v)}>
                {showCode ? 'ดูหน้าเว็บ' : 'ดูโค้ด'}
              </button>
            </>
          )}
          <button
            type="button"
            className="quiet"
            onClick={() =>
              void host
                .download(path)
                .then((blob) => saveBlob(blob, name))
                .catch(fail)
            }
            aria-label={`ดาวน์โหลด ${name}`}
          >
            <Download size={14} />
            ดาวน์โหลด
          </button>
          {!back && (
            <button type="button" className="icon" onClick={onClose} aria-label="ปิดตัวอย่างไฟล์" title="ปิด">
              <X size={16} />
            </button>
          )}
        </div>
      </header>

      {preview === 'loading' ? (
        <Skeleton label="กำลังเตรียมตัวอย่างไฟล์" lines={6} />
      ) : !data ? (
        <p className="muted small" role="status">
          {preview === 'unsupported'
            ? 'ไฟล์ชนิดนี้ยังแสดงตัวอย่างในเว็บไม่ได้ กดดาวน์โหลดเพื่อเปิดด้วยโปรแกรมในเครื่อง'
            : 'เปิดตัวอย่างไฟล์นี้ไม่สำเร็จ ลองดาวน์โหลดไฟล์เพื่อเปิดด้วยโปรแกรมในเครื่อง'}
        </p>
      ) : data.kind === 'image' ? (
        <>
          <div className="file-preview-image-wrap">
            <button
              type="button"
              className="file-preview-image-trigger"
              aria-label={`ขยายภาพ ${name}`}
              title="คลิกเพื่อขยายเต็มจอ"
              onClick={() => setLightboxOpen(true)}
            >
              <img className="file-preview-image" src={data.url} alt={name} />
            </button>
          </div>
          {lightboxOpen && (
            <Modal className="wide" title={name} onClose={() => setLightboxOpen(false)}>
              <img className="image-lightbox-img" src={data.url} alt={name} />
              <footer>
                <button
                  type="button"
                  className="primary"
                  onClick={() =>
                    void host
                      .download(path)
                      .then((blob) => saveBlob(blob, name))
                      .catch(fail)
                  }
                >
                  <Download size={15} />
                  ดาวน์โหลดภาพ
                </button>
              </footer>
            </Modal>
          )}
        </>
      ) : data.kind === 'html' ? (
        app ? (
          <>
            {appError && (
              <p className="web-app-error small" role="status">
                <span>หน้านี้ทำงานไม่ครบ: {appError}</span>
                {askFix && (
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => askFix(`หน้าเว็บ ${name} มีข้อผิดพลาด "${appError}" ช่วยแก้ให้ใช้งานได้`)}
                  >
                    <Sparkles size={14} />
                    ให้ AI แก้
                  </button>
                )}
              </p>
            )}
            <div className="web-app-stage" ref={appRef}>
              <WebAppFrame name={name} url={app} reload={restart} onError={setAppError} />
            </div>
          </>
        ) : (
          <div className="file-preview-body text">
            <pre className="file-preview-raw">{data.text}</pre>
            {data.truncated && (
              <p className="muted small">ไฟล์ยาว แสดงเฉพาะส่วนต้น ดาวน์โหลดเพื่อดูทั้งหมด</p>
            )}
          </div>
        )
      ) : data.kind === 'pdf' ? (
        <PdfCanvasPreview loadBytes={loadPdfBytes} fail={fail} />
      ) : data.kind === 'text' ? (
        <div className="file-preview-body text">
          {data.markdown && !rawMarkdown ? (
            <ChatAnswer text={data.text} untrusted />
          ) : (
            <pre className="file-preview-raw">{data.text}</pre>
          )}
          {data.truncated && <p className="muted small">ไฟล์ยาว แสดงเฉพาะส่วนต้น ดาวน์โหลดเพื่อดูทั้งหมด</p>}
        </div>
      ) : (
        <div className={`file-preview-body ${data.kind}`}>
          <p className="muted small">
            ดูอย่างเดียว ตัวอักษร สี และรูปภาพในไฟล์อาจไม่แสดงตรงกับโปรแกรมต้นฉบับ
          </p>
          {data.blocks.length === 0 && <p className="muted small">ไม่พบข้อความในไฟล์นี้</p>}
          {data.blocks.map((block, index) =>
            block.kind === 'section' ? (
              <h4 key={index}>{data.kind === 'slides' ? `สไลด์ที่ ${block.title}` : `ชีต ${block.title}`}</h4>
            ) : block.kind !== 'table' ? (
              block.kind === 'heading' ? (
                <h5 key={index}>{block.text}</h5>
              ) : (
                <p key={index}>{block.text}</p>
              )
            ) : (
              <div key={index} className="file-preview-table">
                <table>
                  <tbody>
                    {block.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, c) => (
                          <td key={c}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ),
          )}
          {data.truncated && <p className="muted small">ไฟล์ยาว แสดงเฉพาะส่วนต้น ดาวน์โหลดเพื่อดูทั้งหมด</p>}
        </div>
      )}
    </section>
  );
}
