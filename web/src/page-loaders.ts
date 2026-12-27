import type { Page } from './routes.ts';

/** Central dynamic import map so Suspense lazy() and idle/hover prefetch preserve exact component prop types. */
export const pageLoaders = {
  documents: () => import('./Documents.tsx').then((m) => ({ default: m.Documents })),
  memory: () => import('./Memories.tsx').then((m) => ({ default: m.Memories })),
  receipt: () => import('./ReceiptView.tsx').then((m) => ({ default: m.ReceiptView })),
  settings: () => import('./SettingsView.tsx').then((m) => ({ default: m.SettingsView })),
  skills: () => import('./SkillsHub.tsx').then((m) => ({ default: m.SkillsHub })),
  'document-tools': () => import('./DocumentTools.tsx').then((m) => ({ default: m.DocumentTools })),
  media: () => import('./MediaStudio.tsx').then((m) => ({ default: m.MediaStudio })),
  help: () => import('./Help.tsx').then((m) => ({ default: m.Help })),
  schedules: () => import('./Schedules.tsx').then((m) => ({ default: m.Schedules })),
  history: () => import('./History.tsx').then((m) => ({ default: m.History })),
  artifacts: () => import('./Artifacts.tsx').then((m) => ({ default: m.Artifacts })),
};

type LazyPage = keyof typeof pageLoaders;
// Compile-time guard ensuring every non-chat Page has a loader without widening component prop types.
type _MissingPageLoader = Exclude<Exclude<Page, 'chat'>, LazyPage>;
const _exhaustiveCheck: _MissingPageLoader extends never ? true : never = true;
void _exhaustiveCheck;

const prefetched = new Set<string>();

export function prefetchPage(page: Page | string): void {
  if (!(page in pageLoaders) || prefetched.has(page)) return;
  const loader = pageLoaders[page as LazyPage];
  prefetched.add(page);
  void loader().catch(() => {
    // Offline or transient network error must never break navigation; allow retry on later hover.
    prefetched.delete(page);
  });
}

const COMMON_PAGES: LazyPage[] = ['memory', 'documents', 'settings', 'skills', 'history'];

export function prefetchCommonPages(): () => void {
  if (typeof window === 'undefined') return () => {};
  const nav = navigator as { connection?: { saveData?: boolean } };
  if (nav.connection?.saveData) return () => {};

  const run = () => {
    for (const page of COMMON_PAGES) prefetchPage(page);
  };

  const w = window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof w.requestIdleCallback === 'function') {
    const idleId = w.requestIdleCallback(run, { timeout: 1500 });
    return () => w.cancelIdleCallback?.(idleId);
  }
  const timer = window.setTimeout(run, 1500);
  return () => window.clearTimeout(timer);
}
