import { useEffect, useState } from 'react';
import type { Host } from './host.ts';
import { X } from './icons.tsx';

export type Announcement = { id: string; headline: string; text: string; image: string | null };

/** Each picture is fetched once per page load. undefined = still loading, null = none or it could not load. */
const pictures = new Map<string, Promise<Blob | null>>();
export function useAnnouncementPicture(host: Host, image: string | null | undefined) {
  const [src, setSrc] = useState<string | null | undefined>(image ? undefined : null);
  useEffect(() => {
    if (!image) return setSrc(null);
    setSrc(undefined);
    let picture = pictures.get(image);
    if (!picture) {
      picture = host.call<Blob>('announcement.image', { image }).then(
        (blob) => (blob instanceof Blob && blob.size > 0 ? blob : null),
        () => null,
      );
      pictures.set(image, picture);
    }
    let url: string | null = null;
    let live = true;
    void picture.then((blob) => {
      if (!live) return;
      if (!blob) return setSrc(null);
      url = URL.createObjectURL(blob);
      setSrc(url);
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [host, image]);
  return src;
}

/** The card itself: a 4:3 picture, the headline and one short line. Shared by the start page and the admin preview. */
export function AnnouncementCardView({
  headline,
  text,
  picture,
  onClose,
}: {
  headline: string;
  text: string;
  picture: string | null;
  onClose?: () => void;
}) {
  return (
    <section className={'announcement-card' + (picture ? ' has-picture' : '')} aria-label="ประกาศ">
      {picture && <img src={picture} alt="" />}
      <div className="announcement-body">
        <p className="announcement-headline">{headline}</p>
        {text && <p className="announcement-text">{text}</p>}
      </div>
      {onClose && (
        <button
          type="button"
          className="announcement-close"
          aria-label="ปิดประกาศ"
          title="ปิดประกาศ"
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

/**
 * The administrator's announcement on the start page (for example "สัปดาห์นี้ลองโมเดลใหม่ได้เต็มที่").
 * The Gateway sends it only between its start and end days and only to people who have not closed it,
 * so closing it here also hides it on the person's other devices.
 */
export function AnnouncementCard({ host, enabled }: { host: Host; enabled: boolean }) {
  const [shown, setShown] = useState<Announcement | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    host
      .call<{ announcement: Announcement | null }>('announcement.state', {})
      .then((state) => {
        if (alive) setShown(state?.announcement ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [host, enabled]);
  const picture = useAnnouncementPicture(host, shown?.image);
  // With a picture, wait for it so the card does not jump in two steps; one that cannot load is left out.
  if (!shown || picture === undefined) return null;
  return (
    <AnnouncementCardView
      headline={shown.headline}
      text={shown.text}
      picture={picture}
      onClose={() => {
        setShown(null);
        // Closing is best-effort: if the server misses it, the card comes back on the next visit.
        void host.call('announcement.dismiss', { id: shown.id }).catch(() => undefined);
      }}
    />
  );
}

const WIDTH = 1200;
const HEIGHT = 900;

/** The picture cropped from its centre to 4:3 landscape and saved as a 1200×900 JPEG (the Gateway keeps only these). */
export async function toAnnouncementPicture(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.max(WIDTH / bitmap.width, HEIGHT / bitmap.height);
    const w = WIDTH / scale;
    const h = HEIGHT / scale;
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('NO_CANVAS');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.drawImage(bitmap, (bitmap.width - w) / 2, (bitmap.height - h) / 2, w, h, 0, 0, WIDTH, HEIGHT);
    for (const quality of [0.85, 0.7, 0.55]) {
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', quality));
      if (blob && blob.size <= 950_000) return blob;
    }
    throw new Error('TOO_LARGE');
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}
