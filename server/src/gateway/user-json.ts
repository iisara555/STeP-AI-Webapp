// One small JSON file per person under <dataRoot>/users/<id>/, outside every Workspace so no runtime can read it.
// Writes go one at a time per person and replace the file atomically (0600), so two quick changes cannot lose each
// other and a crash never leaves half a file.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parse, UserId } from '../workspace/contract.ts';

export class UserJsonFile<T> {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly dataRoot: string,
    private readonly name: string,
    private readonly decode: (raw: unknown) => T,
    private readonly empty: () => T,
  ) {}

  async read(userId: string): Promise<T> {
    let raw: string;
    try {
      raw = await readFile(this.path(userId), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.empty();
      throw error;
    }
    return this.decode(JSON.parse(raw));
  }

  change<R>(userId: string, edit: (value: T) => R): Promise<R> {
    return this.queue(userId, async () => {
      const value = await this.read(userId);
      const result = edit(value);
      await this.write(userId, value);
      return result;
    });
  }

  /** Replaces the person's file with `value`, in turn with their other changes. */
  put(userId: string, value: T): Promise<void> {
    return this.queue(userId, () => this.write(userId, value));
  }

  /** Deletes the person's file, in turn with their other changes. */
  remove(userId: string): Promise<void> {
    return this.queue(userId, () => rm(this.path(userId), { force: true }));
  }

  private async write(userId: string, value: T) {
    const file = this.path(userId);
    await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }

  private queue<R>(userId: string, work: () => Promise<R>): Promise<R> {
    const previous = this.queues.get(userId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.queues.set(userId, next);
    next
      .finally(() => {
        if (this.queues.get(userId) === next) this.queues.delete(userId);
      })
      .catch(() => {});
    return next;
  }

  /** Everyone who has this file, for work that runs without a request (a scheduler starting up). */
  async users(): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(join(resolve(this.dataRoot), 'users'), { withFileTypes: true });
    } catch {
      return [];
    }
    const found: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !UserId.safeParse(entry.name).success) continue;
      const has = await readFile(join(resolve(this.dataRoot), 'users', entry.name, this.name)).then(
        () => true,
        () => false,
      );
      if (has) found.push(entry.name);
    }
    return found;
  }

  private path(userId: string) {
    const owner = parse(UserId, userId, 'INVALID_ID');
    return join(resolve(this.dataRoot), 'users', owner, this.name);
  }
}
