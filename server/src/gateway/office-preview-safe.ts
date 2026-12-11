// Typed isolated worker runner for Gateway Office & image file previews (SEC-003).
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { GatewayError } from './runs.ts';

export type PreviewBlock =
  | { kind: 'heading' | 'paragraph'; text: string }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'section'; title: string };

export type SafeFilePreview =
  | { kind: 'document' | 'sheet' | 'slides'; blocks: PreviewBlock[]; truncated: boolean }
  | { kind: 'image'; url: string };

const WORKER_PATH = fileURLToPath(new URL('./preview-worker.mjs', import.meta.url));
const MAX_CONCURRENT = 2;
const WORKER_TIMEOUT_MS = 10_000;
const WORKER_MAX_OLD_SPACE_MB = 256;

let active = 0;
const waiters: (() => void)[] = [];

async function acquireSlot(): Promise<void> {
  if (active < MAX_CONCURRENT) {
    active++;
    return;
  }
  if (waiters.length >= 16) throw new GatewayError('PREVIEW_LIMIT');
  await new Promise<void>((resolve) => waiters.push(resolve));
  active++;
}

function releaseSlot(): void {
  active = Math.max(0, active - 1);
  const next = waiters.shift();
  if (next) next();
}

export async function isolatedFilePreview(
  bytes: Buffer | Uint8Array,
  ext: string,
  timeoutMs = WORKER_TIMEOUT_MS,
): Promise<SafeFilePreview> {
  await acquireSlot();
  try {
    return await new Promise<SafeFilePreview>((resolve, reject) => {
      const child = fork(WORKER_PATH, [], {
        execArgv: [`--max-old-space-size=${WORKER_MAX_OLD_SPACE_MB}`],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: { NODE_ENV: process.env.NODE_ENV ?? 'production' },
      });
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => {
        done(() => {
          child.kill('SIGKILL');
          reject(new GatewayError('PREVIEW_LIMIT'));
        });
      }, timeoutMs);
      timer.unref?.();

      child.once('message', (msg: { ok?: boolean; preview?: SafeFilePreview; code?: string }) => {
        done(() => {
          if (msg?.ok && msg.preview) resolve(msg.preview);
          else reject(new GatewayError(msg?.code || 'PREVIEW_UNREADABLE'));
        });
      });
      child.once('error', () => {
        done(() => reject(new GatewayError('PREVIEW_UNREADABLE')));
      });
      child.once('exit', (code, signal) => {
        done(() => reject(new GatewayError(signal || code ? 'PREVIEW_LIMIT' : 'PREVIEW_UNREADABLE')));
      });
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      child.send({ bytesBase64: buf.toString('base64'), ext });
    });
  } finally {
    releaseSlot();
  }
}
