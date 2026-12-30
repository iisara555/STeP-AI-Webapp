// Bounded FIFO concurrency gate for CPU/RAM-heavy loopback sidecars (starting with Thai OCR).
// Ensures concurrent requests across Gateway services never stampede a single-machine sidecar,
// while failing fast with a clear busy code when the queue is full or a caller waits too long.
import { GatewayError } from './runs.ts';

export type SidecarQueueOptions = {
  maxConcurrent?: number;
  maxQueued?: number;
  waitMs?: number;
  busyCode?: string;
};

export type SidecarQueueStats = {
  active: number;
  queued: number;
  maxConcurrent: number;
  maxQueued: number;
  rejected: number;
  timedOut: number;
};

type Waiter = {
  grant: () => void;
  cancel: (error: Error) => void;
};

function positiveInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

function nonNegativeInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

export class SidecarQueue {
  private readonly maxConcurrent: number;
  private readonly maxQueued: number;
  private readonly waitMs: number;
  private readonly busyCode: string;
  private active = 0;
  private rejected = 0;
  private timedOut = 0;
  private readonly waiters: Waiter[] = [];

  constructor(options: SidecarQueueOptions = {}) {
    this.maxConcurrent = positiveInt(options.maxConcurrent, 1);
    this.maxQueued = nonNegativeInt(options.maxQueued, 12);
    this.waitMs = nonNegativeInt(options.waitMs, 120_000);
    this.busyCode = options.busyCode ?? 'OCR_BUSY';
  }

  stats(): SidecarQueueStats {
    return {
      active: this.active,
      queued: this.waiters.length,
      maxConcurrent: this.maxConcurrent,
      maxQueued: this.maxQueued,
      rejected: this.rejected,
      timedOut: this.timedOut,
    };
  }

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new GatewayError(this.busyCode);
    await this.acquire(signal);
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    if (this.waiters.length >= this.maxQueued) {
      this.rejected += 1;
      return Promise.reject(new GatewayError(this.busyCode));
    }
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      };

      const removeWaiter = () => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        removeWaiter();
        reject(new GatewayError(this.busyCode));
      };

      const waiter: Waiter = {
        grant: () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        },
        cancel: (error: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        },
      };

      if (this.waitMs > 0) {
        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          removeWaiter();
          this.timedOut += 1;
          reject(new GatewayError(this.busyCode));
        }, this.waitMs);
        timer.unref?.();
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }

  private release() {
    const next = this.waiters.shift();
    if (next) {
      next.grant();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }
}
