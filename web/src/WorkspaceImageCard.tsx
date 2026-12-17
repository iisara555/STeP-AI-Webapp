import { useEffect, useState } from 'react';
import { Busy } from './components.tsx';
import { Download } from './icons.tsx';
import { saveBlob, type Host } from './host.ts';

const SAFE_IMAGE_NAME = /^[A-Za-z0-9._() -]+\.(?:png|jpe?g|webp)$/i;

/** Validates a plain workspace image filename referenced via `step-file://...`. */
export function safeStepImageName(rawTarget: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawTarget.trim());
  } catch {
    return null;
  }
  if (
    !decoded ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    decoded.includes('..') ||
    decoded.includes('\0')
  ) {
    return null;
  }
  return SAFE_IMAGE_NAME.test(decoded) ? decoded : null;
}

export function WorkspaceImageCard({
  host,
  workspaceId,
  fileName,
  alt,
}: {
  host: Host;
  workspaceId: string;
  fileName: string;
  alt?: string;
}) {
  const [url, setUrl] = useState<string>('');
  const [blob, setBlob] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl = '';
    setUrl('');
    setBlob(null);
    setFailed(false);
    host
      .download(`${workspaceId}/${encodeURIComponent(fileName)}`)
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
  }, [host, workspaceId, fileName]);

  if (failed) {
    return <p className="small muted">เปิดภาพ {fileName} ไม่ได้ (เปิดดูได้ที่หน้า เอกสาร)</p>;
  }

  return (
    <figure className="workspace-image-card">
      {url ? (
        <img src={url} alt={alt || fileName} />
      ) : (
        <div className="workspace-image-loading">
          <Busy label="กำลังโหลดภาพ" />
        </div>
      )}
      <figcaption>
        <span className="small muted">{fileName}</span>
        {blob && (
          <button type="button" onClick={() => saveBlob(blob, fileName)}>
            <Download size={14} />
            ดาวน์โหลดภาพ
          </button>
        )}
      </figcaption>
    </figure>
  );
}
