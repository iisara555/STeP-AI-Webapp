// The AI keeps a person's own memories during a chat (docs/memory-tool.md), as ChatGPT and Claude do: it saves a
// stable preference or fact the person stated, edits one that changed, or forgets one they asked it to drop. Each
// change goes into the same private memories the person edits by hand (memories.ts), is checked there for secrets
// and passing task state and here by the privacy gate, is shown under the answer, and can be undone from the chat.
// Only the Gateway writes; the runtime asks by host call `memory` and never sees anyone else's memories.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { overlap } from '../../../harness/desktop/src/learning-curator.ts';
import { parse, UserId } from '../workspace/contract.ts';
import type { MemoryStore, StoredMemory } from './memories.ts';
import { GatewayError } from './runs.ts';
import { bangkokDay } from './thai-time.ts';

/** Changes the AI may make in one run, and per person per Thai day; reading the list is not counted. */
export const MEMORY_CHANGES_PER_RUN = 3;
export const MEMORY_CHANGES_PER_DAY = 20;
/** Changes kept for the chat's "จำไว้แล้ว" line and its undo. */
const KEEP_CHANGES = 50;
const KEEP_DAYS = 30;
/** As Desktop's SIMILAR_ON_SAVE: a new memory that mostly repeats a saved one should edit that one instead. */
const SIMILAR = 0.6;
const LIST_LIMIT = 60;
const LIST_TEXT = 400;

const KINDS = ['preference', 'reference', 'feedback', 'project'] as const;

/** What the runtime sends (HostCalls.memory in contract.ts); checked again here. */
export const MemoryToolCall = z.object({
  sessionId: z.string().min(1).max(200),
  action: z.enum(['list', 'save', 'update', 'forget']),
  id: z.uuid().optional(),
  title: z.string().max(120).optional(),
  text: z.string().max(4000).optional(),
  kind: z.enum(KINDS).optional(),
});
export type MemoryToolCall = z.infer<typeof MemoryToolCall>;

const Before = z.object({
  title: z.string(),
  body: z.string(),
  kind: z.enum(KINDS),
  // Earlier journal entries lack these fields.
  origin: z.enum(['manual', 'chat', 'import', 'ai']).optional(),
  expires_at: z.string().nullable().optional(),
});
type Before = z.infer<typeof Before>;
const Change = z.object({
  id: z.uuid(),
  at: z.string(),
  workspaceId: z.string(),
  sessionId: z.string(),
  action: z.enum(['save', 'update', 'forget']),
  memoryId: z.string(),
  title: z.string(),
  before: Before.optional(),
  undoneAt: z.string().optional(),
});
type Change = z.infer<typeof Change>;
const Saved = z.object({ on: z.boolean().optional(), changes: z.array(Change).default([]) });
type Saved = z.infer<typeof Saved>;

/** What the chat shows: never the memory's text, only its title and what was done. */
export type MemoryChangeView = Pick<Change, 'id' | 'at' | 'sessionId' | 'action' | 'memoryId' | 'title'> & {
  undone: boolean;
};

type PrivacyScan = {
  action: string;
  redactedText?: string;
  containsPersonalData?: boolean;
  classification?: string;
};

export type MemoryToolOptions = {
  memories: MemoryStore;
  dataRoot: string;
  privacy: (text: string) => PrivacyScan;
  /** Whether a person who never touched the switch has it on (STEP_MEMORY_AUTO=on|off). */
  defaultOn: boolean;
  now?: () => number;
};

export class MemoryTool {
  private readonly now: () => number;
  private queues = new Map<string, Promise<unknown>>();
  private perRun = new Map<string, number>();
  private perDay = new Map<string, number>();

  constructor(private readonly options: MemoryToolOptions) {
    this.now = options.now ?? Date.now;
  }

  /** The person's switch: on unless they turned it off (or the default is off and they never turned it on). */
  async isOn(userId: string): Promise<boolean> {
    return (await this.read(userId)).on ?? this.options.defaultOn;
  }

  async setOn(userId: string, on: boolean): Promise<{ on: boolean }> {
    await this.change(userId, (saved) => {
      saved.on = on;
    });
    return { on };
  }

  /** One request of the AI during the person's own run (`runId` from RunService, checked by the caller). */
  async run(
    userId: string,
    workspaceId: string,
    runId: string,
    call: MemoryToolCall,
  ): Promise<Record<string, unknown>> {
    if (!(await this.isOn(userId))) throw new GatewayError('MEMORY_TOOL_OFF');
    if (call.action === 'save' && call.id !== undefined) throw new GatewayError('INVALID_INPUT');
    const { memories } = this.options;
    // The owner can still manage expired entries. All AI actions share the same live view.
    const rows = (await memories.list(userId)).filter(
      (m) => !m.expires_at || Date.parse(m.expires_at) > this.now(),
    );
    if (call.action === 'list') {
      return {
        memories: rows.slice(0, LIST_LIMIT).map((m) => ({
          id: m.id,
          title: m.title,
          text: m.body.length > LIST_TEXT ? m.body.slice(0, LIST_TEXT) + '…' : m.body,
          kind: m.kind,
        })),
        ...(rows.length > LIST_LIMIT ? { more: rows.length - LIST_LIMIT } : {}),
      };
    }
    const runCount = this.perRun.get(runId) ?? 0;
    const dayKey = `${userId}:${bangkokDay(this.now())}`;
    const dayCount = this.perDay.get(dayKey) ?? 0;
    if (runCount >= MEMORY_CHANGES_PER_RUN || dayCount >= MEMORY_CHANGES_PER_DAY)
      throw new GatewayError('MEMORY_TOOL_LIMIT');

    const existing = call.id ? rows.find((m) => m.id === call.id) : undefined;
    if (call.action !== 'save' && !existing) throw new GatewayError('MEMORY_NOT_FOUND');
    let memoryId: string, title: string, before: Before | undefined;
    if (call.action === 'forget') {
      before = beforeOf(existing!);
      await memories.remove(userId, existing!.id);
      memoryId = existing!.id;
      title = existing!.title;
    } else {
      const nextTitle = (call.title ?? existing?.title ?? '').trim();
      const nextText = (call.text ?? existing?.body ?? '').trim();
      if (!nextTitle || !nextText) throw new GatewayError('MEMORY_INVALID');
      this.privateEnough(`${nextTitle}\n${nextText}`);
      if (call.action === 'save') {
        const similar = rows.filter(
          (m) =>
            m.title.trim().toLowerCase() === nextTitle.toLowerCase() || overlap(nextText, m.body) >= SIMILAR,
        );
        // Not an error: the AI should edit the one already saved rather than keep two that may disagree.
        if (similar.length)
          return {
            saved: false,
            similar: similar
              .slice(0, 3)
              .map((m) => ({ id: m.id, title: m.title, text: m.body.slice(0, LIST_TEXT) })),
            next: 'update the similar memory by its id instead of saving a second one',
          };
      } else before = beforeOf(existing!);
      let saved: StoredMemory;
      try {
        saved = await memories.save(userId, {
          ...(existing ? { id: existing.id } : {}),
          title: nextTitle,
          body: nextText,
          kind: call.kind ?? existing?.kind ?? 'preference',
          origin: 'ai',
        });
      } catch (error) {
        // validateMemory's own codes (secrets, passing task state, length) go back to the AI as they are.
        if (error instanceof GatewayError) throw error;
        const code =
          error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'MEMORY_INVALID';
        throw new GatewayError(code);
      }
      memoryId = saved.id;
      title = saved.title;
    }
    this.perRun.set(runId, runCount + 1);
    this.perDay.set(dayKey, dayCount + 1);
    this.trim();
    const change: Change = {
      id: randomUUID(),
      at: new Date(this.now()).toISOString(),
      workspaceId,
      sessionId: call.sessionId,
      action: call.action,
      memoryId,
      title,
      ...(before ? { before } : {}),
    };
    await this.change(userId, (saved) => {
      saved.changes.push(change);
    });
    return {
      done: call.action,
      id: memoryId,
      title,
      shown:
        'the employee sees this change under your answer and can undo it; say in one short line what you remembered',
    };
  }

  /** The person's recent changes, newest first, for one conversation when asked. */
  async changes(userId: string, filter: { workspaceId?: string; sessionId?: string } = {}) {
    const { changes } = await this.read(userId);
    return changes
      .filter(
        (c) =>
          (!filter.workspaceId || c.workspaceId === filter.workspaceId) &&
          (!filter.sessionId || c.sessionId === filter.sessionId),
      )
      .reverse()
      .map(view);
  }

  /** Puts the memory back as it was before the AI's change; a second undo of the same change does nothing. */
  async undo(userId: string, changeId: string): Promise<MemoryChangeView> {
    const { changes } = await this.read(userId);
    const change = changes.find((c) => c.id === changeId);
    if (!change) throw new GatewayError('MEMORY_CHANGE_NOT_FOUND');
    if (change.undoneAt) return view(change);
    const { memories } = this.options;
    const rows = await memories.list(userId);
    const current = rows.find((m) => m.id === change.memoryId);
    let restoredId: string | undefined;
    if (change.action === 'save') {
      if (current) await memories.remove(userId, current.id);
    } else if (change.before) {
      // A legacy deletion has no known deadline. Restore it to the owner page only, pending review.
      const expiry = change.before.expires_at === undefined ? change.at : change.before.expires_at;
      const restored = await memories.save(
        userId,
        {
          ...(change.action === 'update' && current ? { id: current.id } : {}),
          title: change.before.title,
          body: change.before.body,
          kind: change.before.kind,
          origin: change.before.origin ?? 'ai',
        },
        expiry,
      );
      restoredId = restored.id;
    }
    let done: Change = change;
    await this.change(userId, (saved) => {
      const row = saved.changes.find((c) => c.id === changeId);
      if (!row) return;
      row.undoneAt = new Date(this.now()).toISOString();
      // A forgotten memory comes back with a new id; a later undo of an older change must find it there.
      if (restoredId && restoredId !== row.memoryId)
        for (const other of saved.changes) if (other.memoryId === row.memoryId) other.memoryId = restoredId;
      done = row;
    });
    return view(done);
  }

  /** Desktop's safeMemory: only text the privacy gate passes untouched, with no personal data in it. */
  private privateEnough(text: string) {
    const scan = this.options.privacy(text);
    if (
      scan.action !== 'pass' ||
      scan.containsPersonalData ||
      scan.classification === 'restricted' ||
      scan.classification === 'secret' ||
      scan.redactedText !== text
    )
      throw new GatewayError('MEMORY_PRIVACY_BLOCKED');
  }

  private trim() {
    if (this.perRun.size > 2000) this.perRun.clear();
    const today = bangkokDay(this.now());
    if (this.perDay.size > 2000)
      for (const key of this.perDay.keys()) if (!key.endsWith(`:${today}`)) this.perDay.delete(key);
  }

  private path(userId: string) {
    const owner = parse(UserId, userId, 'INVALID_ID');
    return join(resolve(this.options.dataRoot), 'users', owner, 'memory-tool.json');
  }

  private async read(userId: string): Promise<Saved> {
    let raw: string;
    try {
      raw = await readFile(this.path(userId), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { changes: [] };
      throw error;
    }
    return Saved.parse(JSON.parse(raw));
  }

  private change(userId: string, edit: (saved: Saved) => void): Promise<void> {
    const previous = this.queues.get(userId) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(async () => {
        const saved = await this.read(userId);
        edit(saved);
        const oldest = this.now() - KEEP_DAYS * 86_400_000;
        saved.changes = saved.changes.filter((c) => Date.parse(c.at) >= oldest).slice(-KEEP_CHANGES);
        const file = this.path(userId);
        await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
        const temp = `${file}.${randomUUID()}.tmp`;
        try {
          await writeFile(temp, JSON.stringify(saved), { mode: 0o600, flag: 'wx' });
          await rename(temp, file);
        } finally {
          await rm(temp, { force: true });
        }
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

const beforeOf = (m: StoredMemory): Before => Before.parse(m);
const view = (c: Change): MemoryChangeView => ({
  id: c.id,
  at: c.at,
  sessionId: c.sessionId,
  action: c.action,
  memoryId: c.memoryId,
  title: c.title,
  undone: Boolean(c.undoneAt),
});

/** STEP_MEMORY_AUTO: on (default) gives everyone the switch on until they turn it off; off waits for their OK. */
export function memoryAutoDefault(value: string | undefined) {
  return value?.trim().toLowerCase() !== 'off';
}
