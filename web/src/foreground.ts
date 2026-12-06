/** Coalesce the focus and visibility events browsers fire together on resume. */
export function onForeground(resume: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ready = () => document.visibilityState === 'visible' && navigator.onLine;
  const schedule = () => {
    if (!ready() || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (ready()) resume();
    }, 50);
  };
  const restored = (event: PageTransitionEvent) => {
    if (event.persisted) schedule();
  };
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('focus', schedule);
  window.addEventListener('online', schedule);
  window.addEventListener('pageshow', restored);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', schedule);
    window.removeEventListener('focus', schedule);
    window.removeEventListener('online', schedule);
    window.removeEventListener('pageshow', restored);
  };
}
