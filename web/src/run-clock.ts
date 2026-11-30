import { useEffect, useState, useSyncExternalStore } from 'react';

/**
 * When the open task's run started, so the status bar can show how long it has taken, as Desktop's does. The chat
 * sets it while a run is active and clears it when the run ends.
 */
let startedAt = 0;
const listeners = new Set<() => void>();
export const runClock = {
  set(value: number) {
    if (value === startedAt) return;
    startedAt = value;
    listeners.forEach((listener) => listener());
  },
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Desktop's elapsed format (desktop/src/ui.tsx formatElapsed): 0:04, 12:30. */
export const formatElapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** The elapsed time since `since` (ms), ticking each second; empty when `since` is 0. */
export function useElapsed(since: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return since ? formatElapsed(now - since) : '';
}

/** The running task's elapsed time for the status bar. */
export function useRunElapsed() {
  return useElapsed(useSyncExternalStore(subscribe, () => startedAt));
}
