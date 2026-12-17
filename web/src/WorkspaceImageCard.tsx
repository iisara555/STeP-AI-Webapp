import { useEffect, useState } from 'react';
import type { DocumentRecord } from '../../packages/harness-core/src/contracts.ts';
import { safeStepImageName, resolveWorkspaceImagePath } from './chat-images.ts';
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
          <button type="button" className="document-open-link" onClick={() => onPreviewFile(fileName)}>
            เปิดภาพ {fileName} ในเอกสาร
          </button>
        ) : (
          `เปิดภาพ ${fileName} ไม่ได้ (เปิดดูได้ที่หน้า เอกสาร)`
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
            aria-label={onPreviewFile ? `ดูภาพ ${fileName} ในเอกสาร` : `ขยายภาพ ${fileName}`}
            title={onPreviewFile ? 'คลิกเพื่อดูภาพในเอกสาร' : 'คลิกเพื่อขยายดู'}
            onClick={() => (onPreviewFile ? onPreviewFile(fileName) : setLightboxOpen(true))}
          >
            <img src={url} alt={alt || fileName} />
          </button>
        ) : (
          <div className="workspace-image-loading">
            <Busy label="กำลังโหลดภาพ" />
          </div>
        )}
        <figcaption>
          <span className="small muted" title={fileName}>
            {fileName}
          </span>
          <span className="workspace-image-actions">
            {onPreviewFile && (
              <button
                type="button"
                className="quiet"
                aria-label={`ดูในเอกสาร ${fileName}`}
                onClick={() => onPreviewFile(fileName)}
              >
                <Eye size={14} />
                ดูในเอกสาร
              </button>
            )}
            {url && (
              <button
                type="button"
                className="quiet"
                aria-label={`ขยายดู ${fileName}`}
                onClick={() => setLightboxOpen(true)}
              >
                <Search size={14} />
                ขยายดู
              </button>
            )}
            {blob && (
              <button type="button" onClick={() => saveBlob(blob, fileName)}>
                <Download size={14} />
                {compact ? 'โหลด' : 'ดาวน์โหลดภาพ'}
              </button>
            )}
          </span>
        </figcaption>
      </figure>
      {lightboxOpen && url && (
        <Modal className="wide" title={fileName} onClose={() => setLightboxOpen(false)}>
          <img className="image-lightbox-img" src={url} alt={alt || fileName} />
          {(onPreviewFile || blob) && (
            <footer>
              {onPreviewFile && (
                <button
                  type="button"
                  onClick={() => {
                    setLightboxOpen(false);
                    onPreviewFile(fileName);
                  }}
                >
                  <Eye size={15} />
                  ดูในเอกสาร
                </button>
              )}
              {blob && (
                <button type="button" className="primary" onClick={() => saveBlob(blob, fileName)}>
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
