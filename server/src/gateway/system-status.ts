// What the administrator's page shows about the machine: free disk where people's data lives, and whether the AI and
// the Thai OCR answer at all. Checked only when the page asks, with a short timeout; no key, prompt or file is sent.
import { statfs } from 'node:fs/promises';

export type ServiceCheck = { reachable: boolean; ms?: number };
export type SystemStatus = {
  disk: { freeBytes: number; totalBytes: number } | null;
  ai: ServiceCheck & { model: string };
  ocr: ServiceCheck | null;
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

export function systemStatus(options: {
  dataRoot: string;
  aiBaseUrl: string;
  aiModel: string;
  ocrUrl?: string;
  fetcher?: typeof fetch;
  now?: () => number;
}): () => Promise<SystemStatus> {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const base = (url: string) => url.replace(/\/+$/, '');
  return async () => {
    const [disk, ai, ocr] = await Promise.all([
      statfs(options.dataRoot).then(
        (s) => ({ freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize }),
        () => null,
      ),
      reach(`${base(options.aiBaseUrl)}/models`, fetcher, now),
      options.ocrUrl ? reach(`${base(options.ocrUrl)}/`, fetcher, now) : Promise.resolve(null),
    ]);
    return { disk, ai: { ...ai, model: options.aiModel }, ocr };
  };
}
