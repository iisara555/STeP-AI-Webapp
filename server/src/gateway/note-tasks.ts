import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { NoteTaskPreview, TaskExportState } from '../../../packages/harness-core/src/ai-note.ts';
import type { AiNotes } from './ai-notes.ts';
import type { GoogleService } from './google.ts';
import type { Audit } from './audit.ts';
import { GatewayError } from './runs.ts';
import {
  executeJournaledAction,
  NOT_APPLIED_GOOGLE_WRITE_CODES,
  type ExternalActionJournal,
} from './external-action-journal.ts';

export const noteTaskConfirmation = z
  .object({
    token: z.uuid(),
    listId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
    keys: z.array(z.uuid()).min(1).max(5),
    confirmed: z.literal(true),
  })
  .strict();
const listResponse = z.object({ items: z.array(z.object({ id: z.string(), title: z.string() })).optional() });
type Preview = { id: string; revision: number; expires: number; data: NoteTaskPreview };

// Browser confirmations only. The client can select saved rows but cannot supply a Google operation or task body.
export class NoteTaskExports {
  private pending = new Map<string, Preview>();
  constructor(
    private notes: AiNotes,
    private google: Pick<GoogleService, 'state' | 'read' | 'write'>,
    private journal: ExternalActionJournal,
    private enabled: () => boolean,
    private audit: Audit,
  ) {}
  private async account(owner: string) {
    if (!this.enabled()) throw new GatewayError('GOOGLE_WRITE_DISABLED');
    const account = await this.google.state(owner);
    if (account.status === 'reauth_required') throw new GatewayError('GOOGLE_REAUTH_REQUIRED');
    if (account.status === 'paused') throw new GatewayError('GOOGLE_PAUSED');
    if (account.status !== 'ready' || !account.email) throw new GatewayError('GOOGLE_NOT_CONNECTED');
    if (!account.services.includes('tasks')) throw new GatewayError('GOOGLE_SCOPE_MISSING');
    return account.email;
  }
  // A checklist row keeps its identity when it moves or its text changes.
  private key(ownerId: string, id: string, key: string) {
    return { ownerId, workspaceId: 'ai-notes', sessionId: id, digest: 'note-task-' + key };
  }
  async preview(owner: string, id: string, revision: number) {
    const note = await this.notes.get(owner, id);
    if (note.revision !== revision || note.summaryStale) throw new GatewayError('NOTE_CONFLICT');
    const email = await this.account(owner);
    this.audit({ actor: owner, action: 'google.read', outcome: 'tasks.lists' });
    const response = listResponse.safeParse(
      await this.google.read(owner, { operation: 'tasks.lists', params: {} }),
    );
    if (!response.success) throw new GatewayError('GOOGLE_SERVICE_ERROR');
    const lists = (response.data.items ?? []).filter((l) => /^[A-Za-z0-9_-]{1,200}$/.test(l.id));
    const items = note.tasks
      .filter((t) => !t.done && t.key)
      .map((t) => ({
        key: t.key!,
        title: t.name,
        text: [t.owner && 'ผู้รับผิดชอบ · ' + t.owner, t.due && 'กำหนดส่ง · ' + t.due]
          .filter(Boolean)
          .join('\n'),
        state: taskState(this.journal.externalActionState(this.key(owner, id, t.key!))),
      }));
    const data = { token: randomUUID(), email, lists, items };
    for (const [key, p] of this.pending) if (p.expires <= Date.now()) this.pending.delete(key);
    this.pending.set(owner, { id, revision, data, expires: Date.now() + 5 * 60_000 });
    return data;
  }
  async confirm(owner: string, request: z.infer<typeof noteTaskConfirmation>) {
    const p = this.pending.get(owner);
    if (!p || request.token !== p.data.token || p.expires <= Date.now())
      throw new GatewayError('NOTE_CONFLICT');
    this.pending.delete(owner);
    if (
      !request.confirmed ||
      !p.data.lists.some((l) => l.id === request.listId) ||
      new Set(request.keys).size !== request.keys.length
    )
      throw new GatewayError('INVALID_INPUT');
    const rows = request.keys.map((key) => {
      const item = p.data.items.find((t) => t.key === key);
      if (!item || item.state || item.title.length > 200) throw new GatewayError('INVALID_INPUT');
      if (!this.notes.canExport([item.title, item.text].filter(Boolean).join('\n')))
        throw new GatewayError('PRIVACY_REVIEW_REQUIRED');
      return item;
    });
    const results: Record<string, TaskExportState> = {};
    for (const item of rows) {
      const key = { ...this.key(owner, p.id, item.key), runId: p.data.token };
      try {
        if ((await this.notes.get(owner, p.id)).revision !== p.revision)
          throw new GatewayError('NOTE_CONFLICT');
        if ((await this.account(owner)) !== p.data.email) throw new GatewayError('GOOGLE_NOT_CONNECTED');
        await executeJournaledAction(
          this.journal,
          key,
          () =>
            this.google.write(owner, {
              operation: 'tasks.create',
              params: { tasklistId: request.listId },
              body: { title: item.title, ...(item.text ? { text: item.text } : {}) },
            }),
          (e) => e instanceof GatewayError && NOT_APPLIED_GOOGLE_WRITE_CODES.has(e.code),
        );
        results[item.key] = 'confirmed';
      } catch (e) {
        results[item.key] = taskState(this.journal.externalActionState(key)) ?? 'failed';
        if (e instanceof GatewayError && Object.keys(results).length === 1) throw e;
      } finally {
        this.audit({ actor: owner, action: 'google.write', outcome: results[item.key] ?? 'failed' });
      }
      if (results[item.key] !== 'confirmed') break;
    }
    return results;
  }
}

// Tasks have a single write. Only multi-step Forms can report partial completion.
function taskState(
  state: import('./external-action-journal.ts').ExternalActionState | undefined,
): TaskExportState | undefined {
  return state === 'partial' ? 'uncertain' : state;
}
