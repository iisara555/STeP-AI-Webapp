// What the administrator's page shows about the machine: free disk where people's data lives, and whether AI,
// Thai OCR, Web Search, Chromium Browser, Knowledge Pack, and runtimes are healthy. Checked only on request with short timeouts.
import { statfs } from 'node:fs/promises';

export type ServiceCheck = { reachable: boolean; ms?: number };
export type BrowserCheck = ServiceCheck & { engine?: string; active?: number };
export type KnowledgeStatus = {
  source: 'web-managed' | 'pack' | 'bundled';
  version: string;
  documentCount: number;
};
export type SystemStatus = {
  disk: { freeBytes: number; totalBytes: number } | null;
  ai: ServiceCheck & { model: string };
  ocr: ServiceCheck | null;
  webSearch?: ServiceCheck | null;
  browser?: BrowserCheck | null;
  knowledge?: KnowledgeStatus | null;
};

const TIMEOUT_MS = 3000;

/** Any HTTP answer counts as reachable (an AI proxy may answer 404 or 401 to a bare GET); only no answer is down. */
async function reach(url: string, fetcher: typeof fetch, now: () => number): Promise<ServiceCheck> {
  const started = now();
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'manual' });
    await response.body?.cancel().catch(() => {});
    return { reachable: true, ms: Math.max(0, Math.round(now() - started)) };
  } catch {
    return { reachable: false };
  }
}

async function reachBrowser(url: string, fetcher: typeof fetch, now: () => number): Promise<BrowserCheck> {
  const started = now();
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'manual' });
    const ms = Math.max(0, Math.round(now() - started));
    if (response.ok) {
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        engine?: unknown;
        active?: unknown;
      } | null;
      return {
        reachable: Boolean(data?.ok ?? true),
        ms,
        ...(typeof data?.engine === 'string' ? { engine: data.engine } : {}),
        ...(typeof data?.active === 'number' ? { active: data.active } : {}),
      };
    }
    await response.body?.cancel().catch(() => {});
    return { reachable: true, ms };
  } catch {
    return { reachable: false };
  }
}

export function systemStatus(options: {
  dataRoot: string;
  aiBaseUrl: string;
  aiModel: string;
  ocrUrl?: string;
  webSearchUrl?: string;
  browserUrl?: string;
  knowledge?: () => Promise<KnowledgeStatus | null> | KnowledgeStatus | null;
  fetcher?: typeof fetch;
  now?: () => number;
}): () => Promise<SystemStatus> {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const base = (url: string) => url.replace(/\/+$/, '');
  return async () => {
    const [disk, ai, ocr, webSearch, browser, knowledge] = await Promise.all([
      statfs(options.dataRoot).then(
        (s) => ({ freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize }),
        () => null,
      ),
      reach(`${base(options.aiBaseUrl)}/models`, fetcher, now),
      options.ocrUrl ? reach(`${base(options.ocrUrl)}/`, fetcher, now) : Promise.resolve(null),
      options.webSearchUrl
        ? reach(`${base(options.webSearchUrl)}/health`, fetcher, now)
        : Promise.resolve(null),
      options.browserUrl
        ? reachBrowser(`${base(options.browserUrl)}/health`, fetcher, now)
        : Promise.resolve(null),
      options.knowledge ? Promise.resolve(options.knowledge()).catch(() => null) : Promise.resolve(null),
    ]);
    return {
      disk,
      ai: { ...ai, model: options.aiModel },
      ocr,
      ...(options.webSearchUrl !== undefined ? { webSearch } : {}),
      ...(options.browserUrl !== undefined ? { browser } : {}),
      ...(options.knowledge !== undefined ? { knowledge } : {}),
    };
  };
}
