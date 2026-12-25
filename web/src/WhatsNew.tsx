import { useCallback, useEffect, useState } from 'react';
import type { Host } from './host.ts';
import { Modal } from './components.tsx';
import { hasUnseen, LATEST_NOTE, noteDate, WEB_RELEASE_NOTES, type WebReleaseNote } from './whats-new.ts';

const localKey = (account: string) => 'step.whatsNew.' + account;
function readLocal(account: string) {
  try {
    return Number(localStorage.getItem(localKey(account))) || 0;
  } catch {
    return 0;
  }
}
function saveLocal(account: string, seen: number) {
  try {
    localStorage.setItem(localKey(account), String(seen));
  } catch {
    /* A convenience only: the dot comes back on this browser. */
  }
}

/**
 * The newest note this person has seen, kept with the account on the Gateway so the dot clears on every device;
 * builds whose server keeps no record (demo, the Supabase web) keep it in this browser.
 */
export function useWhatsNew(host: Host, account: string | undefined, remote: boolean) {
  const [seen, setSeen] = useState<number | undefined>(undefined);
  const [local, setLocal] = useState(!remote);
  const [shown, setShown] = useState<{ since: number } | null>(null);
  useEffect(() => {
    if (!account) return;
    let live = true;
    const fallback = () => {
      if (!live) return;
      setLocal(true);
      setSeen(readLocal(account));
    };
    if (!remote) fallback();
    else
      host
        .call<{ whatsNew: number | null }>('whatsNew.state', {})
        .then((state) => {
          if (!live) return;
          if (typeof state?.whatsNew !== 'number') return fallback();
          setLocal(false);
          setSeen(state.whatsNew);
        })
        .catch(fallback);
    return () => {
      live = false;
    };
  }, [host, account, remote]);
  const open = useCallback(() => {
    const since = seen ?? LATEST_NOTE;
    setShown({ since });
    if (!account || since >= LATEST_NOTE) return;
    setSeen(LATEST_NOTE);
    if (local) saveLocal(account, LATEST_NOTE);
    // Best-effort: if the server misses it, the dot comes back on the next visit.
    else void host.call('whatsNew.seen', { whatsNew: LATEST_NOTE }).catch(() => undefined);
  }, [host, account, local, seen]);
  return {
    unseen: seen !== undefined && hasUnseen(seen),
    open,
    dialog: shown && <WhatsNewDialog since={shown.since} onClose={() => setShown(null)} />,
  };
}

function Note({ note }: { note: WebReleaseNote }) {
  return (
    <section className="whats-new-note">
      <h3>
        <time dateTime={note.date}>{noteDate(note.date)}</time>
      </h3>
      <ul>
        {note.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

/**
 * What changed on the web, newest first. What arrived since the person last looked stays open (at least the newest
 * note); older notes fold away so a long history does not bury what changed now. Closes from the corner ×.
 */
export function WhatsNewDialog({
  since,
  onClose,
  notes = WEB_RELEASE_NOTES,
}: {
  since: number;
  onClose: () => void;
  notes?: WebReleaseNote[];
}) {
  // Someone opening it for the first time (since 0) gets the newest note only, not the whole history.
  const fresh = notes.filter((note, i) => i === 0 || (since > 0 && note.n > since));
  const older = notes.slice(fresh.length);
  return (
    <Modal title="มีอะไรใหม่" className="whats-new" onClose={onClose}>
      {fresh.map((note) => (
        <Note key={note.n} note={note} />
      ))}
      {older.length > 0 && (
        <details className="whats-new-older">
          <summary>ก่อนหน้านี้</summary>
          {older.map((note) => (
            <Note key={note.n} note={note} />
          ))}
        </details>
      )}
    </Modal>
  );
}
