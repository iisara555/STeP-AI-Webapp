// Runtime Manager (ADR 0001 §3, phases 1–2): create, start, stop, resume and health of Workspace runtimes. Every call
// names the acting user, and a Workspace is reachable only through its owner; sharing by ACL comes later and must
// be granted explicitly, never by being in the same tenant.
import { join } from 'node:path';
import type { z } from 'zod';
import {
  AskInput,
  ConversationEdit,
  DraftEdit,
  DraftImageAdd,
  DraftImageRef,
  FormExport,
  InvitationEdit,
  DraftVersionRef,
  MessageFeedback,
  ChatNotesSave,
  PlanTaskComment,
  newWorkspaceId,
  ProviderGrant,
  parse,
  UserId,
  WorkspaceError,
  WorkspaceName,
  type AskResult,
  type ConversationMessage,
  type ConversationSummary,
  type DraftState,
  type OrgSkillChanges,
  type PlanView,
  SessionRef,
  type RuntimeDriver,
  type RuntimeEvent,
  type RuntimeHandle,
  type RuntimeHealth,
  type RuntimeState,
  type Workspace,
  type WorkspaceRecord,
} from './contract.ts';
import { ImportConversations, type ImportCounts } from './desktop-import.ts';
import {
  createWorkspaceFolders,
  listRecords,
  readSavedConversation,
  type SavedConversation,
  readConversationIndex,
  readRecord,
  saveRecord,
  workspacePaths,
} from './storage.ts';

export type RuntimeManagerOptions = {
  dataRoot: string;
  driver: RuntimeDriver;
  /** Admission limit. At capacity, an inactive runtime can give its slot to a new request. */
  maxRunning?: number;
  /**
   * Whether the machine has memory for one more runtime. While it says no, a new runtime takes an inactive one's
   * place or waits in the queue, whatever maxRunning allows; the first runtime always starts. Not set = never asked.
   */
  memoryRoom?: () => boolean;
  /**
   * Optional FIFO waiting timeout (ms) when all runtime slots are busy (PERF-003).
   * 0 (default) rejects immediately with RUNTIME_CAPACITY; production Gateway enables waiting.
   */
  queueTimeoutMs?: number;
  /** Maximum concurrent callers waiting for a runtime slot before failing fast with RUNTIME_CAPACITY. */
  maxQueued?: number;
  /** Minimum interval (ms) between workspace.json lastActiveAt disk flushes per workspace. */
  touchFlushMs?: number;
  /** A running Workspace with no activity for this long is stopped by sweepIdle(); its data stays. */
  idleMs?: number;
  /**
   * Opening the app starts the person's first Workspace in the background while fewer than this share of the slots
   * are taken, so their first question does not wait for a cold start (~1 s). 0 turns it off. Never stops anyone.
   */
  prewarmShare?: number;
  now?: () => number;
  /**
   * The AI endpoint and short-lived token for one runtime start, asked for again at every start and resume so a
   * token never outlives the runtime it was issued to. The Gateway supplies this from its secret store (phase 3).
   */
  grant?: (
    ownerId: string,
    workspaceId: string,
  ) => ProviderGrant | undefined | Promise<ProviderGrant | undefined>;
};

type Live = {
  state: RuntimeState;
  handle?: RuntimeHandle;
  starting?: Promise<void>;
  stopping?: Promise<void>;
  lastActive: number;
  lastSavedAt: number;
  /** Requests in flight; a busy runtime is never stopped as idle, so work goes on after the browser closes. */
  busy: number;
  error?: string;
};

type SlotWaiter = {
  ownerId: string;
  wake: () => void;
  fail: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type RuntimeStats = {
  running: number;
  starting: number;
  failed: number;
  max: number;
  busy: number;
  queued: number;
  /** Since the Gateway started: runtimes started, and idle ones stopped early to free a slot (churn at capacity). */
  starts: number;
  evictions: number;
  /** Starts since the Gateway started that found too little free memory and had to take a place or wait. */
  memoryHolds: number;
  /** Runtimes started ahead of a first question because the app was opened. */
  prewarms: number;
  /** Older chats shown from saved history without starting a runtime. */
  historyReads: number;
};

export class RuntimeManager {
  private readonly live = new Map<string, Live>();
  private readonly activeCalls = new Map<string, number>();
  private readonly waiters: SlotWaiter[] = [];
  private starts = 0;
  private evictions = 0;
  private memoryHolds = 0;
  private historyReads = 0;
  private prewarms = 0;
  private readonly prewarmShare: number;
  private readonly admissionEpochs = new Map<string, number>();
  private closing = false;
  /** Event listeners by Workspace; they outlive a runtime so a resumed Workspace keeps reporting to them. */
  private readonly listeners = new Map<string, Set<(event: RuntimeEvent) => void>>();
  private readonly dataRoot: string;
  private readonly driver: RuntimeDriver;
  private readonly maxRunning: number;
  private readonly memoryRoom: () => boolean;
  private readonly queueTimeoutMs: number;
  private readonly maxQueued: number;
  private readonly touchFlushMs: number;
  private readonly idleMs: number;
  private readonly now: () => number;
  private readonly grant: NonNullable<RuntimeManagerOptions['grant']>;
  /** Answers runtimes' requests (HostCalls); set by the Gateway once its services exist. */
  host?: (ownerId: string, workspaceId: string, method: string, params: unknown) => Promise<unknown>;
  /** The organization's Skills as administrators last left them; read for every run, so a change needs no restart. */
  orgSkills?: () => Promise<OrgSkillChanges | undefined>;

  constructor({
    dataRoot,
    driver,
    maxRunning = 8,
    memoryRoom = () => true,
    queueTimeoutMs = 0,
    maxQueued = 64,
    touchFlushMs = 30_000,
    idleMs = 30 * 60_000,
    prewarmShare = 0,
    now = Date.now,
    grant = () => undefined,
  }: RuntimeManagerOptions) {
    this.prewarmShare = Math.min(1, Math.max(0, prewarmShare));
    this.dataRoot = dataRoot;
    this.driver = driver;
    this.maxRunning = maxRunning;
    this.memoryRoom = memoryRoom;
    this.queueTimeoutMs = Math.max(0, queueTimeoutMs);
    this.maxQueued = Math.max(0, maxQueued);
    this.touchFlushMs = Math.max(0, touchFlushMs);
    this.idleMs = idleMs;
    this.now = now;
    this.grant = grant;
  }

  async create(actor: string, input: { name: string }): Promise<Workspace> {
    const ownerId = parse(UserId, actor, 'INVALID_ID');
    const name = parse(WorkspaceName, input.name, 'INVALID_NAME');
    const at = new Date(this.now()).toISOString();
    const record: WorkspaceRecord = { id: newWorkspaceId(), ownerId, name, createdAt: at, lastActiveAt: at };
    await createWorkspaceFolders(this.dataRoot, record);
    return this.view(record);
  }

  async list(actor: string): Promise<Workspace[]> {
    return (await listRecords(this.dataRoot, actor)).map((record) => this.view(record));
  }

  async get(actor: string, workspaceId: string): Promise<Workspace> {
    return this.view(await readRecord(this.dataRoot, actor, workspaceId));
  }

  /** The owner's own Workspace files folder (what the runtime's read-only file tools see), for the Gateway's uploads. */
  async filesDir(actor: string, workspaceId: string): Promise<string> {
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    return workspacePaths(this.dataRoot, record.ownerId, record.id).filesDir;
  }

  /** Every files folder of this user, for the storage limit across all of their Workspaces. */
  async allFilesDirs(actor: string): Promise<string[]> {
    return (await listRecords(this.dataRoot, actor)).map(
      (record) => workspacePaths(this.dataRoot, record.ownerId, record.id).filesDir,
    );
  }

  /** Starts the runtime, or resumes it from its folder after a stop, idle stop or crash. */
  async start(actor: string, workspaceId: string): Promise<Workspace> {
    const epoch = this.admissionEpoch(actor);
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    return this.withActivity(this.key(record), () => this.startRecord(record, epoch));
  }

  private admissionEpoch(actor: string) {
    return this.admissionEpochs.get(actor) ?? 0;
  }

  private checkAdmission(actor: string, epoch: number) {
    if (this.closing) throw new WorkspaceError('RUNTIME_CAPACITY');
    if (epoch !== this.admissionEpoch(actor)) throw new WorkspaceError('UNAUTHENTICATED');
  }

  /** `freed`: an inactive runtime was just stopped for this start, so it takes that memory without asking again. */
  private async startRecord(
    record: WorkspaceRecord,
    epoch: number,
    deadline?: number,
    freed = false,
  ): Promise<Workspace> {
    this.checkAdmission(record.ownerId, epoch);
    const key = this.key(record);
    const current = this.live.get(key);
    if (current?.stopping) {
      await current.stopping;
      return this.startRecord(record, epoch, deadline);
    }
    if (current?.state === 'running') return this.touchRecord(record, current);
    if (current?.starting) {
      await current.starting;
      return this.view(record);
    }
    const full = this.running() >= this.maxRunning;
    const lowMemory = !full && !freed && this.lowMemory();
    if (full || lowMemory) {
      if (lowMemory && deadline === undefined) this.memoryHolds++;
      const stopping = [...this.live.values()].find((entry) => entry.stopping)?.stopping;
      if (stopping) await stopping;
      else {
        const candidate = [...this.live]
          .filter(([id, entry]) => this.inactive(id, entry))
          .sort(([, a], [, b]) => a.lastActive - b.lastActive)[0];
        if (candidate) {
          this.evictions++;
          await this.stopKey(candidate[0]);
          return this.startRecord(record, epoch, deadline, true);
        } else {
          const until = deadline ?? this.now() + this.queueTimeoutMs;
          const remaining = until - this.now();
          if (remaining <= 0 || this.waiters.length >= this.maxQueued) {
            throw new WorkspaceError('RUNTIME_CAPACITY');
          }
          await this.waitForSlot(record.ownerId, remaining);
          return this.startRecord(record, epoch, until);
        }
      }
      return this.startRecord(record, epoch, deadline);
    }
    const entry: Live = { state: 'starting', lastActive: this.now(), lastSavedAt: 0, busy: 0 };
    this.live.set(key, entry);
    this.starts++;
    entry.starting = (async () => {
      try {
        const handle = await this.driver.start({
          ...workspacePaths(this.dataRoot, record.ownerId, record.id),
          knowledgeDir: join(this.dataRoot, 'knowledge-pack'),
        });
        try {
          const provider = await this.grant(record.ownerId, record.id);
          if (provider) await handle.call('connect', ProviderGrant.parse(provider));
        } catch (error) {
          await handle.stop();
          throw error;
        }
        // A runtime's own requests are answered for this Workspace's owner only; the Gateway decides each.
        handle.serve?.((method, params) =>
          this.host
            ? this.host(record.ownerId, record.id, method, params)
            : Promise.reject(new Error('TOOL_UNAVAILABLE')),
        );
        handle.onEvent?.((event) => {
          for (const listener of this.listeners.get(key) ?? []) listener(event);
        });
        entry.handle = handle;
        entry.state = 'running';
        handle.onExit(() => {
          if (this.live.get(key) !== entry) return;
          if (entry.state !== 'stopping')
            Object.assign(entry, { state: 'failed', handle: undefined, error: 'RUNTIME_EXITED' });
          this.notifyWaiters();
        });
      } catch {
        Object.assign(entry, { state: 'failed', error: 'RUNTIME_START_FAILED' });
        this.notifyWaiters();
        throw new WorkspaceError('RUNTIME_START_FAILED');
      } finally {
        entry.starting = undefined;
      }
    })();
    await entry.starting;
    return this.touchRecord(record, entry, true);
  }

  async stop(actor: string, workspaceId: string): Promise<Workspace> {
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    await this.stopKey(this.key(record));
    return this.view(record);
  }

  /** Invalidate all pending admissions before waiting for cancellation of already dispatched runs. */
  cancelQueuedUser(actor: string): void {
    this.admissionEpochs.set(actor, this.admissionEpoch(actor) + 1);
    for (let i = this.waiters.length - 1; i >= 0; i--) {
      const waiter = this.waiters[i];
      if (waiter.ownerId !== actor) continue;
      this.waiters.splice(i, 1);
      waiter.fail(new WorkspaceError('UNAUTHENTICATED'));
    }
    this.notifyWaiters();
  }

  /** Stops every running or starting Workspace runtime owned by a revoked user. */
  async stopUser(actor: string): Promise<number> {
    this.cancelQueuedUser(actor);
    const prefix = `${actor}/`;
    const keys = [...this.live.keys()].filter((key) => key.startsWith(prefix));
    await Promise.all(keys.map((key) => this.stopKey(key).catch(() => {})));
    return keys.length;
  }

  async health(actor: string, workspaceId: string): Promise<RuntimeHealth & { state: RuntimeState }> {
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    const entry = this.live.get(this.key(record));
    if (!entry?.handle || entry.state !== 'running')
      return { ok: false, workspaceId: record.id, state: entry?.state ?? 'stopped' };
    return { ...(await entry.handle.health()), state: entry.state };
  }

  /**
   * Runs one request in the Workspace's engine, resuming the runtime first when it is stopped. The request keeps
   * running if the caller goes away; its result stays in the Workspace's conversation history.
   */
  async ask(
    actor: string,
    workspaceId: string,
    input: AskInput,
    onDispatch?: () => void,
  ): Promise<AskResult> {
    const orgSkills = await this.orgSkills?.();
    const request = parse(AskInput, { ...input, orgSkills }, 'INVALID_INPUT');
    // onDispatch runs just before the request is sent; the channel keeps order, so a later cancel comes after it.
    return this.call(actor, workspaceId, (handle) => {
      onDispatch?.();
      return handle.call('ask', request);
    });
  }

  /** A running runtime answers itself; a stopped one is listed from its index, without being woken. */
  async conversations(actor: string, workspaceId: string): Promise<ConversationSummary[]> {
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    const key = this.key(record);
    const entry = this.live.get(key);
    if (entry?.handle && entry.state === 'running') {
      const handle = entry.handle;
      return this.withActivity(key, () => handle.call('conversations', {}));
    }
    return readConversationIndex(this.dataRoot, record.ownerId, record.id);
  }

  async newConversation(
    actor: string,
    workspaceId: string,
    params: { claimPacketId?: string; title?: string } = {},
  ): Promise<SessionRef> {
    return this.call(actor, workspaceId, (handle) => handle.call('newConversation', params));
  }

  async importConversations(
    actor: string,
    workspaceId: string,
    input: ImportConversations,
  ): Promise<ImportCounts> {
    const request = parse(ImportConversations, input, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('importConversations', request));
  }

  async answerQuestion(
    actor: string,
    workspaceId: string,
    params: { sessionId: string; questionId: string; answer: string | null },
  ): Promise<{ ok: true }> {
    return this.call(actor, workspaceId, (handle) => handle.call('answerQuestion', params));
  }

  async forkConversation(actor: string, workspaceId: string, sessionId: string): Promise<SessionRef> {
    const ref = parse(SessionRef, { sessionId }, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('forkConversation', ref));
  }

  /** A running runtime answers itself; a stopped one is read from the history it saved, without being woken. */
  async messages(actor: string, workspaceId: string, sessionId: string): Promise<ConversationMessage[]> {
    const ref = parse(SessionRef, { sessionId }, 'INVALID_INPUT');
    const saved = await this.saved(actor, workspaceId, ref.sessionId, 'messages');
    if (saved) return saved;
    return this.call(actor, workspaceId, (handle) => handle.call('messages', ref));
  }

  /**
   * One conversation for the web's ผลงาน list: the copy the runtime saved after its last change, or, for a chat with
   * no copy yet, a running runtime's own answer. Never wakes a stopped runtime; null when there is nothing to read.
   */
  async conversationForList(
    actor: string,
    workspaceId: string,
    sessionId: string,
  ): Promise<SavedConversation | null> {
    const ref = parse(SessionRef, { sessionId }, 'INVALID_INPUT');
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    const copy = await readSavedConversation(this.dataRoot, record.ownerId, record.id, ref.sessionId);
    if (copy?.messages) return copy;
    const key = this.key(record);
    const entry = this.live.get(key);
    if (!entry?.handle || entry.state !== 'running' || entry.stopping) return copy;
    const handle = entry.handle;
    const messages = await this.withActivity(key, () => handle.call('messages', ref));
    return { ...copy, messages };
  }

  /**
   * One part of a conversation from the copy the runtime saved, when the Workspace is stopped (or stopping), so that
   * opening an older chat does not start a runtime; undefined when the runtime has to answer.
   */
  private async saved<K extends keyof SavedConversation>(
    actor: string,
    workspaceId: string,
    sessionId: string,
    part: K,
  ): Promise<SavedConversation[K]> {
    const epoch = this.admissionEpoch(actor);
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    const entry = this.live.get(this.key(record));
    if (entry && !entry.stopping) return undefined;
    const copy = await readSavedConversation(this.dataRoot, record.ownerId, record.id, sessionId);
    if (!copy || copy[part] === undefined) return undefined;
    this.checkAdmission(actor, epoch);
    this.historyReads++;
    return copy[part];
  }

  /** The conversation's approved plan and its progress, for the web's checklist; null when it has none. */
  async plan(actor: string, workspaceId: string, sessionId: string): Promise<PlanView | null> {
    const ref = parse(SessionRef, { sessionId }, 'INVALID_INPUT');
    const saved = await this.saved(actor, workspaceId, ref.sessionId, 'plan');
    // Older runtimes may have been killed with a running plan in their history copy.
    // Let the engine reconcile SQLite once, without starting any model work.
    if (saved !== undefined && saved?.run?.status !== 'running') return saved;
    return this.call(actor, workspaceId, (handle) => handle.call('plan', ref));
  }

  async approvePlan(actor: string, workspaceId: string, sessionId: string): Promise<PlanView> {
    const ref = parse(SessionRef, { sessionId }, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('approvePlan', ref));
  }

  async commentPlanTask(
    actor: string,
    workspaceId: string,
    params: z.infer<typeof PlanTaskComment>,
  ): Promise<PlanView> {
    const checked = parse(PlanTaskComment, params, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('commentPlanTask', checked));
  }

  async draft(actor: string, workspaceId: string, sessionId: string): Promise<DraftState> {
    const ref = parse(SessionRef, { sessionId }, 'INVALID_INPUT');
    const saved = await this.saved(actor, workspaceId, ref.sessionId, 'draft');
    if (saved) return saved;
    return this.call(actor, workspaceId, (handle) => handle.call('draft', ref));
  }

  async saveDraft(actor: string, workspaceId: string, edit: DraftEdit): Promise<DraftState> {
    const checked = parse(DraftEdit, edit, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('saveDraft', checked));
  }

  async draftVersion(actor: string, workspaceId: string, params: z.infer<typeof DraftVersionRef>) {
    const ref = parse(DraftVersionRef, params, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('draftVersion', ref));
  }

  async addDraftImage(actor: string, workspaceId: string, params: z.infer<typeof DraftImageAdd>) {
    const input = parse(DraftImageAdd, params, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('addDraftImage', input));
  }

  async draftImage(actor: string, workspaceId: string, params: z.infer<typeof DraftImageRef>) {
    const ref = parse(DraftImageRef, params, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('draftImage', ref));
  }

  async exportForm(actor: string, workspaceId: string, params: FormExport) {
    const input = parse(FormExport, params, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('exportForm', input));
  }

  async saveInvitation(actor: string, workspaceId: string, edit: InvitationEdit) {
    const input = parse(InvitationEdit, edit, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('saveInvitation', input));
  }

  async editConversation(actor: string, workspaceId: string, edit: ConversationEdit) {
    const checked = parse(ConversationEdit, edit, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('editConversation', checked));
  }

  async deleteConversation(actor: string, workspaceId: string, sessionId: string) {
    const ref = parse(SessionRef, { sessionId }, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('deleteConversation', ref));
  }

  async feedback(actor: string, workspaceId: string, rating: MessageFeedback) {
    const checked = parse(MessageFeedback, rating, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('feedback', checked));
  }

  /** The conversation's notebook (สมุดงาน) and the STeP documents its answers used. */
  async chatNotes(actor: string, workspaceId: string, sessionId: string) {
    const ref = parse(SessionRef, { sessionId }, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('chatNotes', ref));
  }

  async chatNotesSave(actor: string, workspaceId: string, save: ChatNotesSave) {
    const checked = parse(ChatNotesSave, save, 'INVALID_INPUT');
    return this.call(actor, workspaceId, (handle) => handle.call('chatNotesSave', checked));
  }

  /** Cancels a running answer. A stopped runtime has nothing running, so there is nothing to cancel. */
  async cancel(actor: string, workspaceId: string, sessionId: string) {
    const ref = parse(SessionRef, { sessionId }, 'INVALID_INPUT');
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    const entry = this.live.get(this.key(record));
    if (!entry?.handle || entry.state !== 'running') throw new WorkspaceError('RUNTIME_NOT_RUNNING');
    await entry.handle.call('cancel', ref);
  }

  /** Receives the progress events of the owner's Workspace, across stops and resumes. Returns an unsubscribe. */
  async subscribe(actor: string, workspaceId: string, listener: (event: RuntimeEvent) => void) {
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    const key = this.key(record);
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    return () => {
      set.delete(listener);
      if (!set.size && this.listeners.get(key) === set) this.listeners.delete(key);
    };
  }

  /** Counts only, for the administrators' health page: no Workspace names, owners or content. */
  stats(): RuntimeStats {
    const entries = [...this.live.values()];
    const count = (state: RuntimeState) => entries.filter((entry) => entry.state === state).length;
    return {
      running: count('running'),
      starting: count('starting'),
      failed: count('failed'),
      max: this.maxRunning,
      busy: entries.filter((entry) => entry.busy > 0).length,
      queued: this.waiters.length,
      starts: this.starts,
      evictions: this.evictions,
      memoryHolds: this.memoryHolds,
      historyReads: this.historyReads,
      prewarms: this.prewarms,
    };
  }

  /**
   * Starts this Workspace in the background when the app opens, only into a free slot below the prewarm share and
   * with nobody waiting, so it never stops another runtime or delays a request. Errors are left to the real request.
   */
  prewarm(actor: string, workspaceId: string) {
    if (!this.prewarmShare || this.closing || this.waiters.length) return;
    if (this.running() >= Math.floor(this.maxRunning * this.prewarmShare) || this.lowMemory()) return;
    void (async () => {
      const record = await readRecord(this.dataRoot, actor, workspaceId);
      if (this.live.has(this.key(record))) return;
      this.prewarms++;
      await this.withActivity(this.key(record), () => this.startRecord(record, this.admissionEpoch(actor)));
    })().catch(() => {});
  }

  /** Records user or job activity so the idle policy leaves the runtime running. */
  async touch(actor: string, workspaceId: string) {
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    const entry = this.live.get(this.key(record));
    if (entry) await this.touchRecord(record, entry);
  }

  /** Stops runtimes idle longer than idleMs; returns the ids it stopped. Call it on a timer. */
  async sweepIdle(): Promise<string[]> {
    const cutoff = this.now() - this.idleMs;
    const idle = [...this.live].filter(
      ([key, entry]) => this.inactive(key, entry) && entry.lastActive < cutoff,
    );
    await Promise.all(idle.map(([key]) => this.stopKey(key)));
    return idle.map(([key]) => key.split('/')[1]);
  }

  async shutdown() {
    this.closing = true;
    while (this.waiters.length) {
      const waiter = this.waiters.shift()!;
      clearTimeout(waiter.timer);
      waiter.fail(new WorkspaceError('RUNTIME_CAPACITY'));
    }
    await Promise.all([...this.live.keys()].map((key) => this.stopKey(key)));
  }

  private waitForSlot(ownerId: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const waiter: SlotWaiter = {
        ownerId,
        wake: () => {
          clearTimeout(waiter.timer);
          resolve();
        },
        fail: (error) => {
          clearTimeout(waiter.timer);
          reject(error);
        },
        timer: setTimeout(() => {
          const idx = this.waiters.indexOf(waiter);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(new WorkspaceError('RUNTIME_CAPACITY'));
        }, timeoutMs),
      };
      waiter.timer.unref?.();
      this.waiters.push(waiter);
    });
  }

  /** Too little memory for another runtime. With none running the limit cannot be ours to relieve, so one may start. */
  private lowMemory() {
    return this.running() > 0 && !this.memoryRoom();
  }

  private notifyWaiters() {
    if (!this.waiters.length) return;
    const hasCapacity =
      (this.running() < this.maxRunning && !this.lowMemory()) ||
      [...this.live].some(([id, entry]) => this.inactive(id, entry));
    if (!hasCapacity) return;
    const next = this.waiters.shift();
    next?.wake();
  }

  private async call<T>(actor: string, workspaceId: string, fn: (handle: RuntimeHandle) => Promise<T>) {
    const epoch = this.admissionEpoch(actor);
    const record = await readRecord(this.dataRoot, actor, workspaceId);
    return this.withActivity(this.key(record), async () => {
      await this.startRecord(record, epoch);
      this.checkAdmission(actor, epoch);
      const entry = this.live.get(this.key(record));
      if (!entry?.handle || entry.state !== 'running') throw new WorkspaceError('RUNTIME_NOT_RUNNING');
      entry.busy++;
      try {
        return await fn(entry.handle);
      } finally {
        entry.busy--;
        await this.touchRecord(record, entry);
      }
    });
  }

  private async withActivity<T>(key: string, fn: () => Promise<T>): Promise<T> {
    this.activeCalls.set(key, (this.activeCalls.get(key) ?? 0) + 1);
    try {
      return await fn();
    } finally {
      const remaining = (this.activeCalls.get(key) ?? 1) - 1;
      if (remaining) this.activeCalls.set(key, remaining);
      else {
        this.activeCalls.delete(key);
        this.notifyWaiters();
      }
    }
  }

  private inactive(key: string, entry: Live) {
    return (
      entry.state === 'running' &&
      !entry.starting &&
      !entry.stopping &&
      !entry.busy &&
      !this.activeCalls.has(key)
    );
  }

  private async stopKey(key: string) {
    const entry = this.live.get(key);
    if (!entry) return;
    if (entry.stopping) return entry.stopping;
    entry.stopping = (async () => {
      if (entry.starting) await entry.starting.catch(() => {});
      try {
        if (entry.handle) {
          entry.state = 'stopping';
          await entry.handle.stop();
        }
      } finally {
        if (this.live.get(key) === entry) this.live.delete(key);
        this.notifyWaiters();
      }
    })();
    return entry.stopping;
  }

  private async touchRecord(record: WorkspaceRecord, entry: Live, force = false) {
    const at = this.now();
    entry.lastActive = at;
    record.lastActiveAt = new Date(at).toISOString();
    if (force || entry.lastSavedAt === 0 || at - entry.lastSavedAt >= this.touchFlushMs) {
      entry.lastSavedAt = at;
      await saveRecord(this.dataRoot, record);
    }
    return this.view(record);
  }

  private running() {
    return [...this.live.values()].filter(
      (entry) => entry.state === 'running' || entry.state === 'starting' || entry.state === 'stopping',
    ).length;
  }

  private key(record: WorkspaceRecord) {
    return `${record.ownerId}/${record.id}`;
  }

  private view(record: WorkspaceRecord): Workspace {
    const entry = this.live.get(this.key(record));
    return { ...record, state: entry?.state ?? 'stopped', ...(entry?.error ? { error: entry.error } : {}) };
  }
}
