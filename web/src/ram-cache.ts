/**
 * Bounded in-memory LRU + TTL cache strictly in JS heap (RAM only).
 * Never persists to localStorage, sessionStorage, IndexedDB, or CacheStorage so sign-out/401 wipes everything.
 */
export class RamCache<V> {
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private readonly entries = new Map<string, { value: V; expiresAt: number }>();

  constructor(options?: { maxEntries?: number; ttlMs?: number }) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? 30);
    this.defaultTtlMs = Math.max(0, options?.ttlMs ?? 30_000);
  }

  /** Returns the cached entry and whether its TTL is still fresh, promoting it as most-recently-used. */
  get(key: string): { value: V; fresh: boolean } | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { value: entry.value, fresh: Date.now() <= entry.expiresAt };
  }

  /** Returns the cached value only when still within its TTL. */
  peekFresh(key: string): V | undefined {
    const hit = this.get(key);
    return hit?.fresh ? hit.value : undefined;
  }

  set(key: string, value: V, ttlMs = this.defaultTtlMs): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: Date.now() + Math.max(0, ttlMs) });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  deletePrefix(prefix: string): void {
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

/** Coalesces concurrent identical in-flight async reads so rapid clicks/tabs do not duplicate requests. */
export class InFlightMap {
  private readonly pending = new Map<string, Promise<unknown>>();

  dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const promise = fn().finally(() => {
      if (this.pending.get(key) === promise) this.pending.delete(key);
    });
    this.pending.set(key, promise);
    return promise;
  }

  clear(): void {
    this.pending.clear();
  }

  get size(): number {
    return this.pending.size;
  }
}

/** App-scoped RAM cache for Chat state so returning from other pages renders at 0ms without keeping hidden DOM. */
export type ChatViewCache<TSessionRead = unknown, THandoff = unknown> = {
  sessions: RamCache<TSessionRead>;
  unsent: Map<string, string>;
  scrollTop: Map<string, number>;
  /** What a document form prepared and the person has not sent yet, by task: its kind, recipients and files. */
  handoffs: Map<string, THandoff>;
  clear: () => void;
};

export function createChatViewCache<TSessionRead = unknown, THandoff = unknown>(): ChatViewCache<
  TSessionRead,
  THandoff
> {
  const sessions = new RamCache<TSessionRead>({ maxEntries: 25, ttlMs: 60_000 });
  const unsent = new Map<string, string>();
  const scrollTop = new Map<string, number>();
  const handoffs = new Map<string, THandoff>();
  return {
    sessions,
    unsent,
    scrollTop,
    handoffs,
    clear() {
      sessions.clear();
      unsent.clear();
      scrollTop.clear();
      handoffs.clear();
    },
  };
}

/** Pictures and PDFs this tab already holds (just sent, or opened before), least recently used dropped first. RAM only. */
export class FileCache {
  private readonly files = new Map<string, Blob>();
  private bytes = 0;
  private readonly maxBytes: number;

  constructor(maxBytes = 48_000_000) {
    this.maxBytes = maxBytes;
  }

  get(key: string): Blob | undefined {
    const file = this.files.get(key);
    if (!file) return undefined;
    this.files.delete(key);
    this.files.set(key, file);
    return file;
  }

  set(key: string, file: Blob): void {
    this.delete(key);
    if (file.size > this.maxBytes) return;
    this.files.set(key, file);
    this.bytes += file.size;
    for (const oldest of this.files.keys()) {
      if (this.bytes <= this.maxBytes) break;
      this.delete(oldest);
    }
  }

  /** Forgets a file whose stored size has changed: another one now has its name. */
  verify(key: string, bytes: number): void {
    const file = this.files.get(key);
    if (file && file.size !== bytes) this.delete(key);
  }

  delete(key: string): void {
    const file = this.files.get(key);
    if (!file) return;
    this.files.delete(key);
    this.bytes -= file.size;
  }

  clear(): void {
    this.files.clear();
    this.bytes = 0;
  }
}
