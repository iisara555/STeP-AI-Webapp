import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { DocumentRecord } from '../../packages/harness-core/src/contracts.ts';
import { resolveWorkspaceMediaPath } from './chat-images.ts';
import { Skeleton } from './components.tsx';
import { Download, Pause, Play } from './icons.tsx';
import { saveBlob, type Host } from './host.ts';

const clock = (s: number) => {
  const t = Number.isFinite(s) && s > 0 ? Math.round(s) : 0;
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

/**
 * The app's own speech player. Chrome's built-in audio controls draw over themselves and miss clicks when the page is
 * zoomed (the STeP menu's ขยาย/ย่อ sets CSS zoom on the page), so speech gets a play button, a seek bar and the time.
 */
function AudioPlayer({ src, label }: { src: string; label: string }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(0);
  // Kept out of the page: speed extensions put a badge on every <audio> they find, over its top-left corner, which
  // here is the play button.
  useEffect(() => {
    const a = new Audio();
    a.preload = 'metadata';
    const on: Record<string, () => void> = {
      play: () => setPlaying(true),
      pause: () => setPlaying(false),
      ended: () => setPlaying(false),
      timeupdate: () => setAt(a.currentTime),
      loadedmetadata: () => setLength(a.duration),
      durationchange: () => setLength(a.duration),
    };
    for (const [event, run] of Object.entries(on)) a.addEventListener(event, run);
    a.src = src;
    audio.current = a;
    return () => {
      for (const [event, run] of Object.entries(on)) a.removeEventListener(event, run);
      a.pause();
      a.removeAttribute('src');
      a.load();
      audio.current = null;
    };
  }, [src]);
  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) {
      if (a.ended || a.currentTime >= a.duration) a.currentTime = 0;
      void a.play().catch(() => setPlaying(false));
    } else a.pause();
  };
  return (
    <div className="audio-player" role="group" aria-label={label}>
      <button
        type="button"
        className="audio-player-toggle"
        aria-label={playing ? 'หยุดเสียง' : 'เล่นเสียง'}
        onClick={toggle}
      >
        {playing ? <Pause size={16} /> : <Play size={16} />}
      </button>
      <input
        type="range"
        aria-label="ตำแหน่งเสียง"
        min={0}
        max={length || 0}
        step={0.01}
        value={Math.min(at, length || 0)}
        disabled={!length}
        style={{ '--played': length ? `${(Math.min(at, length) / length) * 100}%` : '0%' } as CSSProperties}
        onChange={(e) => {
          const a = audio.current;
          if (!a) return;
          a.currentTime = Number(e.target.value);
          setAt(a.currentTime);
        }}
      />
      <span className="audio-player-time">
        {clock(at)} / {clock(length)}
      </span>
    </div>
  );
}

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
          <AudioPlayer src={url} label={label || name} />
        ) : (
          <video controls playsInline preload="metadata" src={url} aria-label={label || name} />
        )
      ) : (
        <div className="workspace-image-loading">
          <Skeleton label={`กำลังโหลด${what}`} fill />
        </div>
      )}
      <figcaption>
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
