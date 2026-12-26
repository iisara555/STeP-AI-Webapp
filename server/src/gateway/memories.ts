// A person's own memories in Cloud Workspace: what they asked the assistant to keep (a preferred answer style, how
// their documents should look), as on Desktop and the Supabase web. One file per person, outside every Workspace, so
// all of their Workspaces share it and no runtime can read it; the Gateway hands a run only the few memories that
// apply to its request, and only when the person asked to use them.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import {
  LIMITS,
  selectMemories,
  validateMemory,
  type Memory,
} from '../../../packages/harness-core/src/index.ts';
import { parse, UserId } from '../workspace/contract.ts';
import { GatewayError } from './runs.ts';

/** As on the Supabase web: 200 memories per person. */
export const MEMORY_LIMIT = 200;

const KINDS = ['preference', 'reference', 'feedback', 'project'] as const;

export const SaveMemory = z.object({
  /** Present when an existing memory is edited. */
  id: z.uuid().optional(),
  title: z.string().max(120),
  body: z.string().max(LIMITS.memoryChars),
  kind: z.enum(KINDS).default('preference'),
  /** Days until it stops being used; 0 removes the expiry. Left out on an edit, the expiry stays as it was. */
  ttlDays: z.number().int().min(0).max(3650).optional(),
  /** Where a new memory came from, shown beside it as on Desktop; `ai` = the AI kept it during a chat (memory-tool.ts). */
  origin: z.enum(['manual', 'chat', 'import', 'ai']).default('manual'),
});
export type SaveMemory = z.input<typeof SaveMemory>;

/** A stored memory, in the shape the web's Memory page already reads. */
export type StoredMemory = Memory & { updated_at: string };

const Stored = z.object({
  id: z.uuid(),
  title: z.string(),
  body: z.string(),
  kind: z.enum(KINDS),
  origin: z.string(),
  expires_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export class MemoryStore {
  /** One write at a time per person, so two quick saves cannot lose each other. */
  private queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly dataRoot: string,
    private readonly now: () => number = Date.now,
  ) {}

  async list(userId: string): Promise<StoredMemory[]> {
    return (await this.read(userId)).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  /** Creates or edits a memory; the text is checked for secrets and passing task state first. */
  save(userId: string, input: SaveMemory, restoreExpiry?: string | null): Promise<StoredMemory> {
    const p = SaveMemory.parse(input);
    const safe = validateMemory(p.title, p.body);
    return this.change(userId, (rows) => {
      const at = new Date(this.now()).toISOString();
      const expires_at = p.ttlDays ? new Date(this.now() + p.ttlDays * 86_400_000).toISOString() : null;
      if (p.id) {
        const row = rows.find((m) => m.id === p.id);
        if (!row) throw new GatewayError('MEMORY_NOT_FOUND');
        Object.assign(
          row,
          safe,
          { kind: p.kind, updated_at: at },
          p.ttlDays === undefined ? {} : { expires_at },
        );
        return row;
      }
      if (rows.length >= MEMORY_LIMIT) throw new GatewayError('MEMORY_LIMIT');
      const row: StoredMemory = {
        id: randomUUID(),
        tenant_id: 'cloud',
        owner_id: userId,
        workspace_id: null,
        visibility: 'private',
        confirmed: true,
        ...safe,
        kind: p.kind,
        origin: p.origin,
        // Only the gateway's undo journal supplies an absolute deadline. Never restart a TTL on restore.
        expires_at: restoreExpiry === undefined ? expires_at : restoreExpiry,
        created_at: at,
        updated_at: at,
      };
      rows.push(row);
      return row;
    });
  }

  /**
   * Brings memories from the Supabase web into this person's Cloud memories: each is checked like a new one, keeps
   * its kind, dates and expiry, and is skipped when the same title and text are already there. Expired ones are not
   * brought over. Returns counts only.
   */
  importRows(
    userId: string,
    rows: unknown[],
  ): Promise<{ imported: number; skipped: number; refused: number }> {
    const Row = z.object({
      title: z.string(),
      body: z.string(),
      kind: z.enum(KINDS).catch('preference'),
      expires_at: z.string().nullable().optional(),
      created_at: z.string().optional(),
    });
    return this.change(userId, (current) => {
      const counts = { imported: 0, skipped: 0, refused: 0 };
      const seen = new Set(current.map((m) => m.title + '\0' + m.body));
      for (const raw of rows) {
        const row = Row.safeParse(raw);
        let safe: { title: string; body: string };
        try {
          if (!row.success) throw new Error('MEMORY_INVALID');
          safe = validateMemory(row.data.title, row.data.body);
        } catch {
          counts.refused++;
          continue;
        }
        const expires = row.data.expires_at ?? null;
        if ((expires && !(Date.parse(expires) > this.now())) || seen.has(safe.title + '\0' + safe.body)) {
          counts.skipped++;
          continue;
        }
        if (current.length >= MEMORY_LIMIT) {
          counts.refused++;
          continue;
        }
        const at = new Date(this.now()).toISOString();
        const created =
          row.data.created_at && Number.isFinite(Date.parse(row.data.created_at)) ? row.data.created_at : at;
        current.push({
          id: randomUUID(),
          tenant_id: 'cloud',
          owner_id: userId,
          workspace_id: null,
          visibility: 'private',
          confirmed: true,
          ...safe,
          kind: row.data.kind,
          origin: 'import',
          expires_at: expires,
          created_at: created,
          updated_at: at,
        });
        seen.add(safe.title + '\0' + safe.body);
        counts.imported++;
      }
      return counts;
    });
  }

  remove(userId: string, id: string): Promise<void> {
    return this.change(userId, (rows) => {
      const index = rows.findIndex((m) => m.id === id);
      if (index < 0) throw new GatewayError('MEMORY_NOT_FOUND');
      rows.splice(index, 1);
    });
  }

  /** The memories that apply to this request, chosen as the Supabase web chooses them: a few, never expired ones. */
  async relevant(userId: string, text: string): Promise<StoredMemory[]> {
    return selectMemories(await this.read(userId), text, 'private', this.now()) as StoredMemory[];
  }

  private path(userId: string) {
    const owner = parse(UserId, userId, 'INVALID_ID');
    return join(resolve(this.dataRoot), 'users', owner, 'memories.json');
  }

  private async read(userId: string): Promise<StoredMemory[]> {
    let raw: string;
    try {
      raw = await readFile(this.path(userId), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const rows = z.array(Stored).parse(JSON.parse(raw));
    return rows.map((row) => ({
      ...row,
      tenant_id: 'cloud',
      owner_id: userId,
      workspace_id: null,
      visibility: 'private' as const,
      confirmed: true,
    }));
  }

  private change<T>(userId: string, edit: (rows: StoredMemory[]) => T): Promise<T> {
    const previous = this.queues.get(userId) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(async () => {
        const rows = await this.read(userId);
        const result = edit(rows);
        const file = this.path(userId);
        await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
        const temp = `${file}.${randomUUID()}.tmp`;
        // Only the fields that belong to the person's memory are written; the rest is filled in on read.
        const body = rows.map(({ id, title, body, kind, origin, expires_at, created_at, updated_at }) => ({
          id,
          title,
          body,
          kind,
          origin,
          expires_at,
          created_at,
          updated_at,
        }));
        try {
          await writeFile(temp, JSON.stringify(body), { mode: 0o600, flag: 'wx' });
          await rename(temp, file);
        } finally {
          await rm(temp, { force: true });
        }
        return result;
      });
    this.queues.set(userId, next);
    next
      .finally(() => {
        if (this.queues.get(userId) === next) this.queues.delete(userId);
      })
      .catch(() => {});
    return next;
  }
}
