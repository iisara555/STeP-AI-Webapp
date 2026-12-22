/**
 * Local-only IndexedDB checkpointing for mobile voice note recording so audio chunks survive
 * OS background tab kills or unexpected reloads. Never uploads until the user stops or recovers.
 */
const DB_NAME = 'step-voice-note-draft';
const STORE_NAME = 'drafts';
const ACTIVE_KEY = 'active';

export const MAX_RECORDING_SECONDS = 3599;

export type VoiceDraft = {
  mimeType: string;
  chunks: Blob[];
  startedAt: number;
  durationSec: number;
  updatedAt: number;
};

/** Compute accurate elapsed recording seconds from wall-clock timestamps (no setInterval drift). */
export function elapsedRecordingSeconds(
  startedAtMs: number,
  accumulatedPausedMs: number,
  pausedAtMs: number | null,
  nowMs = Date.now(),
): number {
  if (!startedAtMs || !Number.isFinite(startedAtMs)) return 0;
  const effectiveNow = pausedAtMs !== null ? Math.min(nowMs, pausedAtMs) : nowMs;
  return Math.max(0, Math.floor((effectiveNow - startedAtMs - accumulatedPausedMs) / 1000));
}

export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function shouldAutoStopRecording(seconds: number): boolean {
  return seconds >= MAX_RECORDING_SECONDS;
}

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveVoiceDraft(draft: VoiceDraft): Promise<void> {
  if (!draft.chunks.length) return;
  const db = await openDraftDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(draft, ACTIVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    } finally {
      db.close();
    }
  });
}

export async function loadVoiceDraft(): Promise<VoiceDraft | null> {
  const db = await openDraftDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(ACTIVE_KEY);
      req.onsuccess = () => {
        const value = req.result as VoiceDraft | undefined;
        if (!value || !Array.isArray(value.chunks) || !value.chunks.length) {
          resolve(null);
          return;
        }
        resolve(value);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    } finally {
      db.close();
    }
  });
}

export async function clearVoiceDraft(): Promise<void> {
  const db = await openDraftDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(ACTIVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    } finally {
      db.close();
    }
  });
}
