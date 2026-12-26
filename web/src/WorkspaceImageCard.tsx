import { useEffect, useRef, useState } from 'react';
import type { DocumentRecord } from '../../packages/harness-core/src/contracts.ts';
import { safeStepImageName, resolveWorkspaceImagePath, isWorkspaceImageReference } from './chat-images.ts';
import { Modal, Skeleton } from './components.tsx';
import { Download } from './icons.tsx';
import { saveBlob, type Host } from './host.ts';

export { safeStepImageName };

/** A picture in the chat: nothing but the picture, which opens large when pressed. */
export function WorkspaceImageCard({
  host,
  workspaceId,
  documents,
  fileName,
  alt,
  compact = false,
  onPreviewFile,
}: {
  host: Host;
  workspaceId?: string;
  documents?: readonly DocumentRecord[];
  fileName: string;
  alt?: string;
  compact?: boolean;
  onPreviewFile?: (fileName: string) => void;
}) {
  const [url, setUrl] = useState<string>('');
  const [blob, setBlob] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  // A long chat fetches a picture only when it is about to be seen.
  const card = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !card.current) return;
    const observer = new IntersectionObserver(
      (entries) => entries.some((entry) => entry.isIntersecting) && setNear(true),
      { rootMargin: '600px' },
    );
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [near]);

  const downloadPath = resolveWorkspaceImagePath(fileName, workspaceId, documents);
  const caption = isWorkspaceImageReference(fileName) ? 'ภาพที่แนบ' : fileName;
  const imageAlt = isWorkspaceImageReference(fileName) ? caption : alt || fileName;
  const previewName = documents?.find((document) => document.object_path === downloadPath)?.name || fileName;

  useEffect(() => {
    if (!downloadPath) {
      setFailed(true);
      return;
    }
    if (!near) return;
    let active = true;
    let objectUrl = '';
    setUrl('');
    setBlob(null);
    setFailed(false);
    host
      .download(downloadPath)
      .then((downloaded) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(downloaded);
        setBlob(downloaded);
        setUrl(objectUrl);
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [host, downloadPath, near]);

  if (failed) {
    return (
      <p className="small muted">
        {onPreviewFile ? (
          <button type="button" className="document-open-link" onClick={() => onPreviewFile(previewName)}>
            เปิดภาพ {caption} ในเอกสาร
          </button>
        ) : (
          `เปิดภาพ ${caption} ไม่ได้ (เปิดดูได้ที่หน้า เอกสาร)`
        )}
      </p>
    );
  }

  return (
    <>
      <figure ref={card} className={`workspace-image-card${compact ? ' compact' : ''}`}>
        {url ? (
          <button
            type="button"
            className="workspace-image-trigger"
            aria-label={`ขยายภาพ ${caption}`}
            onClick={() => setLightboxOpen(true)}
          >
            <img src={url} alt={imageAlt} />
          </button>
        ) : (
          <div className="workspace-image-loading">
            <Skeleton label="กำลังโหลดภาพ" fill />
          </div>
        )}
      </figure>
      {lightboxOpen && blob && (
        <Modal className="wide" title={caption} onClose={() => setLightboxOpen(false)}>
          <img className="image-lightbox-img" src={url} alt={imageAlt} />
          <footer>
            <button type="button" className="primary" onClick={() => saveBlob(blob, previewName)}>
              <Download size={15} />
              ดาวน์โหลดภาพ
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
