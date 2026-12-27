import { useEffect, useRef, useState } from 'react';
import type { DocumentRecord } from '../../packages/harness-core/src/contracts.ts';
import { resolveWorkspaceMediaPath } from './chat-images.ts';
import { Skeleton } from './components.tsx';
import { Download, Pause, Play } from './icons.tsx';
import { saveBlob, type Host } from './host.ts';

/** Speech or a video the AI made in the Workspace, played in the chat; the file stays in เอกสาร. */
export function WorkspaceMediaCard({
  host,
  kind,
  workspaceId,
  documents,
  fileName,
  label,
  onPreviewFile,
}: {
  host: Host;
  kind: 'audio' | 'video';
  workspaceId?: string;
  documents?: readonly DocumentRecord[];
  fileName: string;
  label?: string;
  onPreviewFile?: (fileName: string) => void;
}) {
  const [url, setUrl] = useState('');
  const [blob, setBlob] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  // The app's own play button, beside the name: a browser extension (a speed badge) can sit on the player's own ▶
  // and take its clicks, as one did on ผลงาน (2026-12-27).
  const media = useRef<HTMLAudioElement & HTMLVideoElement>(null);
  const toggle = () => {
    const el = media.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => setPlaying(false));
    else el.pause();
  };
  const follow = {
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => setPlaying(false),
  };
  // Fetched only when it is about to be seen, as pictures are.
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

  const path = resolveWorkspaceMediaPath(fileName, workspaceId, documents);
  const name = documents?.find((d) => d.object_path === path)?.name || fileName;
  const what = kind === 'audio' ? 'เสียง' : 'วิดีโอ';

  useEffect(() => {
    if (!path) {
      setFailed(true);
      return;
    }
    if (!near) return;
    let active = true;
    let objectUrl = '';
    setFailed(false);
    host
      .download(path)
      .then((downloaded) => {
        if (!active) return;
        // The player needs the real kind even when the download came back untyped.
        const typed = downloaded.type
          ? downloaded
          : new Blob([downloaded], { type: kind === 'audio' ? 'audio/mpeg' : 'video/mp4' });
        objectUrl = URL.createObjectURL(typed);
        setBlob(typed);
        setUrl(objectUrl);
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [host, path, near, kind]);

  if (failed) {
    return (
      <p className="small muted">
        {onPreviewFile ? (
          <button type="button" className="document-open-link" onClick={() => onPreviewFile(name)}>
            เปิด{what} {name} ในเอกสาร
          </button>
        ) : (
          `เปิด${what} ${name} ไม่ได้ (ดูได้ที่หน้า เอกสาร)`
        )}
      </p>
    );
  }

  return (
    <figure ref={card} className={`workspace-media-card ${kind}`}>
      {url ? (
        kind === 'audio' ? (
          <audio ref={media} controls preload="metadata" src={url} aria-label={label || name} {...follow} />
        ) : (
          <video
            ref={media}
            controls
            playsInline
            preload="metadata"
            src={url}
            aria-label={label || name}
            {...follow}
          />
        )
      ) : (
        <div className="workspace-image-loading">
          <Skeleton label={`กำลังโหลด${what}`} fill />
        </div>
      )}
      <figcaption>
        {url && (
          <button
            type="button"
            className="icon-button workspace-media-toggle"
            aria-label={`${playing ? 'หยุด' : 'เล่น'}${what} ${name}`}
            aria-pressed={playing}
            title={playing ? 'หยุด' : 'เล่น'}
            onClick={toggle}
          >
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
        )}
        <span>{name}</span>
        {blob && (
          <button
            type="button"
            className="icon-button"
            aria-label={`ดาวน์โหลด${what} ${name}`}
            title="ดาวน์โหลด"
            onClick={() => saveBlob(blob, name)}
          >
            <Download size={15} />
          </button>
        )}
      </figcaption>
    </figure>
  );
}
