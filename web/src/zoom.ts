import { useEffect, useMemo, useState } from 'react';

/** Desktop's text-size steps (Electron zoom levels), kept per browser like Desktop's per computer. */
const STEPS = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const KEY = 'step.zoom';
const read = () => {
  try {
    const value = Number(localStorage.getItem(KEY));
    return STEPS.includes(value) ? value : 1;
  } catch {
    return 1;
  }
};

/**
 * ขยาย/ย่อ/ขนาดปกติ from the STeP menu and Ctrl+= / Ctrl+- / Ctrl+0, as on Desktop. The keys are taken from the
 * browser so the app's own size and the browser's never stack.
 */
export function useZoom() {
  const [level, setLevel] = useState(read);
  useEffect(() => {
    document.documentElement.style.zoom = level === 1 ? '' : String(level);
    try {
      if (level === 1) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, String(level));
    } catch {
      /* A convenience only. */
    }
  }, [level]);
  const zoom = useMemo(() => {
    const step = (by: number) => () =>
      setLevel((now) => STEPS[Math.min(STEPS.length - 1, Math.max(0, STEPS.indexOf(now) + by))] ?? 1);
    return { in: step(1), out: step(-1), reset: () => setLevel(1) };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing) return;
      const run =
        e.key === '=' || e.key === '+'
          ? zoom.in
          : e.key === '-'
            ? zoom.out
            : e.key === '0'
              ? zoom.reset
              : null;
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [zoom]);
  return zoom;
}
