import { useEffect, useState } from 'react';
import type { DocumentRecord } from '../../packages/harness-core/src/contracts.ts';
import { safeStepImageName, resolveWorkspaceImagePath, isWorkspaceImageReference } from './chat-images.ts';
import { Busy, Modal } from './components.tsx';
import { Download, Eye, Search } from './icons.tsx';
import { saveBlob, type Host } from './host.ts';

export { safeStepImageName };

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

  const downloadPath = resolveWorkspaceImagePath(fileName, workspaceId, documents);
  const caption = isWorkspaceImageReference(fileName) ? 'ภาพที่แนบ' : fileName;
  const imageAlt = isWorkspaceImageReference(fileName) ? caption : alt || fileName;
  const previewName = documents?.find((document) => document.object_path === downloadPath)?.name || fileName;

  useEffect(() => {
    if (!downloadPath) {
      setFailed(true);
      return;
    }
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
  }, [host, downloadPath]);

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
      <figure className={`workspace-image-card${compact ? ' compact' : ''}`}>
        {url ? (
          <button
            type="button"
            className="workspace-image-trigger"
            aria-label={!compact && onPreviewFile ? `ดูภาพ ${caption} ในเอกสาร` : `ขยายภาพ ${caption}`}
            title={!compact && onPreviewFile ? 'คลิกเพื่อดูภาพในเอกสาร' : 'คลิกเพื่อขยายดู'}
            onClick={() => (!compact && onPreviewFile ? onPreviewFile(previewName) : setLightboxOpen(true))}
          >
            <img src={url} alt={imageAlt} />
          </button>
        ) : (
          <div className="workspace-image-loading">
            <Busy label="กำลังโหลดภาพ" />
          </div>
        )}
        <figcaption>
          <span className="small muted" title={caption}>
            {caption}
          </span>
          <span className="workspace-image-actions">
            {onPreviewFile && (
              <button
                type="button"
                className="quiet"
                aria-label={`ดูในเอกสาร ${caption}`}
                onClick={() => onPreviewFile(previewName)}
              >
                <Eye size={14} />
                ดูในเอกสาร
              </button>
            )}
            {url && (
              <button
                type="button"
                className="quiet"
                aria-label={`ขยายดู ${caption}`}
                onClick={() => setLightboxOpen(true)}
              >
                <Search size={14} />
                ขยายดู
              </button>
            )}
            {blob && (
              <button type="button" onClick={() => saveBlob(blob, previewName)}>
                <Download size={14} />
                {compact ? 'โหลด' : 'ดาวน์โหลดภาพ'}
              </button>
            )}
          </span>
        </figcaption>
      </figure>
      {lightboxOpen && url && (
        <Modal className="wide" title={caption} onClose={() => setLightboxOpen(false)}>
          <img className="image-lightbox-img" src={url} alt={imageAlt} />
          {(onPreviewFile || blob) && (
            <footer>
              {onPreviewFile && (
                <button
                  type="button"
                  onClick={() => {
                    setLightboxOpen(false);
                    onPreviewFile(previewName);
                  }}
                >
                  <Eye size={15} />
                  ดูในเอกสาร
                </button>
              )}
              {blob && (
                <button type="button" className="primary" onClick={() => saveBlob(blob, previewName)}>
                  <Download size={15} />
                  ดาวน์โหลดภาพ
                </button>
              )}
            </footer>
          )}
        </Modal>
      )}
    </>
  );
}
