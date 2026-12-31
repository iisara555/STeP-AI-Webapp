// Runs and their event feed (ADR 0001 phase 3). A run belongs to the Gateway, not to the HTTP request that started
// it: closing the browser ends only the event stream, the runtime keeps working, and a client that comes back
// replays what it missed from the Workspace's feed and can still cancel.
import { randomUUID } from 'node:crypto';
import type { AskInput, AskResult, QuestionPrompt, RuntimeEvent } from '../workspace/contract.ts';
import type { RuntimeManager } from '../workspace/manager.ts';
import type { Audit } from './audit.ts';
import type { DailyFeatureCounts, DailyFeatureKey, QuotaStore } from './quota-store.ts';
import type { RunStore } from './run-store.ts';
import type { ResearchLimits } from './research-limits.ts';
import { bangkokDay } from './thai-time.ts';

export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled';

export type Run = {
  id: string;
  workspaceId: string;
  sessionId: string;
  status: RunStatus;
  /** Engine or Gateway error code when the run did not finish with an answer; never message text. */
  code?: string;
  startedAt: string;
  finishedAt?: string;
};

type OwnedRun = Run & {
  ownerId: string;
  dispatched: Promise<void>;
  google?: boolean;
  scheduled?: boolean;
  continuation?: boolean;
  /** Gives back this run's Deep Research slot (research-limits.ts). */
  releaseResearch?: () => void;
};

export type FeedEvent = {
  id: number;
  type:
    | 'run'
    | 'delta'
    | 'discard'
    | 'activity'
    | 'reset'
    | 'question'
    | 'question-close'
    | 'plan'
    | 'memory'
    | 'tool';
  data: unknown;
};

export type Quotas = {
  workspacesPerUser: number;
  activeRunsPerUser: number;
  runsPerUserPerDay: number;
};

export const DEFAULT_QUOTAS: Quotas = { workspacesPerUser: 10, activeRunsPerUser: 2, runsPerUserPerDay: 300 };

export class GatewayError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'GatewayError';
  }
}

/** Events kept per Workspace for a returning client; older ones are replaced by a `reset` telling it to reload. */
const FEED_LIMIT = 2_000;
/** Finished runs kept for status reads; the answers themselves stay in the Workspace's conversations. */
const FINISHED_LIMIT = 500;

class Feed {
  seq = 0;
  events: FeedEvent[] = [];
  listeners = new Set<(event: FeedEvent) => void>();
  unsubscribe?: () => void;

  push(type: FeedEvent['type'], data: unknown) {
    const event = { id: ++this.seq, type, data };
    this.events.push(event);
    if (this.events.length > FEED_LIMIT) this.events.splice(0, this.events.length - FEED_LIMIT);
    for (const listener of this.listeners) listener(event);
  }

  /** What a client that last saw `after` has missed, or a reset when that is no longer kept. */
  since(after: number): FeedEvent[] {
    if (after >= this.seq) return [];
    const first = this.events[0]?.id ?? this.seq + 1;
    if (after < first - 1) return [{ id: this.seq, type: 'reset', data: {} }];
    return this.events.filter((event) => event.id > after);
  }
}

export type RunStats = {
  active: number;
  today: { started: number; done: number; failed: number; cancelled: number };
  failuresByCode: Record<string, number>;
  featuresToday?: DailyFeatureCounts;
};

const DEFAULT_HOST_APPROVAL_TTL_MS = 5 * 60_000;

type PendingHostApproval = {
  id: string;
  ownerId: string;
  workspaceId: string;
  sessionId: string;
  runId: string;
  digest: string;
  approveValue: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (approved: boolean) => void;
};

export class RunService {
  private readonly runs = new Map<string, OwnedRun>();
  private readonly feeds = new Map<string, Feed>();
  /** Running run per conversation: `${owner}/${workspace}/${session}` → run id. */
  private readonly active = new Map<string, string>();
  private readonly daily = new Map<string, number>();
  private readonly questions = new Map<string, QuestionPrompt>();
  /** Gateway-owned human approvals (e.g. external Google writes), never controllable by a runtime. */
  private readonly hostApprovals = new Map<string, PendingHostApproval>();
  private onNotify?: (userId: string, kind: 'run-complete' | 'approval-needed') => void;
  private research?: ResearchLimits;
  private draining = false;
  private readonly idleWaiters = new Set<() => void>();
  private readonly featureCounts = new Map<string, DailyFeatureCounts>();
  private readonly featureActors = new Map<string, Set<string>>();
  private today = {
    day: '',
    started: 0,
    done: 0,
    failed: 0,
    cancelled: 0,
    codes: {} as Record<string, number>,
  };

  constructor(
    private readonly manager: RuntimeManager,
    private readonly audit: Audit,
    private readonly quotas: Quotas = DEFAULT_QUOTAS,
    private readonly now: () => number = Date.now,
    /** Keeps the daily counts across restarts; without it they live in memory only. */
    private readonly quotaStore?: QuotaStore,
    private readonly quotasFor?: (actor: string, email?: string) => Quotas,
    /** Persists run metadata across restarts so interrupted/past runs remain visible (PERF-001). */
    private readonly runStore?: RunStore,
  ) {
    if (this.quotaStore && this.runStore) {
      const today = bangkokDay(this.now());
      this.quotaStore.seedRunStatsIfEmpty(today, this.runStore.dailyStats(today));
    }
  }

  setNotifier(listener: (userId: string, kind: 'run-complete' | 'approval-needed') => void) {
    this.onNotify = listener;
  }

  /** Deep Research runs (`workflow: 'research'`) need a slot; without limits set they are refused. */
  setResearchLimits(limits: ResearchLimits) {
    this.research = limits;
  }

  private limitsFor(actor: string, email?: string): Quotas {
    return this.quotasFor ? this.quotasFor(actor, email) : this.quotas;
  }

  beginDrain() {
    this.draining = true;
  }

  isDraining() {
    return this.draining;
  }

  waitForIdle(timeoutMs: number): Promise<boolean> {
    if (this.active.size === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.idleWaiters.delete(wake);
        resolve(this.active.size === 0);
      };
      const wake = () => {
        if (this.active.size === 0) done();
      };
      const timer = setTimeout(done, Math.max(0, timeoutMs));
      timer.unref?.();
      this.idleWaiters.add(wake);
    });
  }

  async start(
    actor: string,
    workspaceId: string,
    input: Pick<
      AskInput,
      | 'text'
      | 'sessionId'
      | 'skill'
      | 'personalSkill'
      | 'documentTool'
      | 'documentVariant'
      | 'documentForm'
      | 'documentInvitation'
      | 'claimPacketId'
      | 'sourceText'
      | 'memories'
      | 'preferences'
      | 'lessons'
      | 'scheduled'
      | 'google'
      | 'aiSource'
      | 'effort'
      | 'images'
      | 'continuePlan'
      | 'workflow'
      | 'allowWeb'
      | 'memoryTool'
    > & { actorEmail?: string },
  ): Promise<Run> {
    if (this.draining) throw new GatewayError('GATEWAY_DRAINING');
    await this.manager.get(actor, workspaceId);
    const limits = this.limitsFor(actor, input.actorEmail);
    if (this.activeCount(actor) >= limits.activeRunsPerUser) throw new GatewayError('QUOTA_ACTIVE_RUNS');
    const day = this.day();
    const dayKey = `${actor}:${day}`;
    const usedToday = this.quotaStore ? this.quotaStore.used(actor, day) : (this.daily.get(dayKey) ?? 0);
    if (usedToday >= limits.runsPerUserPerDay) throw new GatewayError('QUOTA_DAILY_RUNS');
    if (input.sessionId && this.active.has(this.sessionKey(actor, workspaceId, input.sessionId)))
      throw new GatewayError('RUN_ALREADY_ACTIVE');

    // Listen before asking, so the first streamed words are in the feed.
    const feed = await this.feed(actor, workspaceId);
    const sessionId = input.sessionId ?? (await this.manager.newConversation(actor, workspaceId)).sessionId;
    const key = this.sessionKey(actor, workspaceId, sessionId);
    if (this.active.has(key)) throw new GatewayError('RUN_ALREADY_ACTIVE');
    // Checked again after the awaits above, so two requests at once cannot both pass the limit.
    if (this.draining) throw new GatewayError('GATEWAY_DRAINING');
    if (this.activeCount(actor) >= limits.activeRunsPerUser) throw new GatewayError('QUOTA_ACTIVE_RUNS');
    let releaseResearch: (() => void) | undefined;
    if (input.workflow === 'research') {
      if (!this.research) throw new GatewayError('RESEARCH_DISABLED');
      releaseResearch = this.research.take(actor);
    }
    // Counted at once with the check, with no await before the run is recorded, so nothing needs giving back.
    if (this.quotaStore) {
      if (!this.quotaStore.reserve(actor, day, limits.runsPerUserPerDay)) {
        releaseResearch?.();
        throw new GatewayError('QUOTA_DAILY_RUNS');
      }
    } else if ((this.daily.get(dayKey) ?? 0) >= limits.runsPerUserPerDay) {
      releaseResearch?.();
      throw new GatewayError('QUOTA_DAILY_RUNS');
    }

    let dispatched!: () => void;
    const run: OwnedRun = {
      id: `run_${randomUUID().replaceAll('-', '')}`,
      ownerId: actor,
      workspaceId,
      sessionId,
      status: 'running',
      startedAt: new Date(this.now()).toISOString(),
      dispatched: new Promise((done) => (dispatched = done)),
      ...(input.google ? { google: true } : {}),
      ...(input.scheduled ? { scheduled: true } : {}),
      ...(input.continuePlan ? { continuation: true } : {}),
      ...(releaseResearch ? { releaseResearch } : {}),
    };
    this.runs.set(run.id, run);
    this.active.set(key, run.id);
    this.runStore?.recordStart(actor, this.view(run));
    if (!this.quotaStore) this.daily.set(dayKey, (this.daily.get(dayKey) ?? 0) + 1);
    this.count('started');
    feed.push('run', this.view(run));
    this.audit({ actor, action: 'run.start', workspaceId, runId: run.id, outcome: 'accepted' });

    // Deliberately not awaited: the run outlives the request that started it.
    void this.manager
      .ask(
        actor,
        workspaceId,
        {
          text: input.text,
          sessionId,
          skill: input.skill,
          ...(input.personalSkill ? { personalSkill: input.personalSkill } : {}),
          documentTool: input.documentTool,
          ...(input.sourceText ? { sourceText: input.sourceText } : {}),
          ...(input.documentVariant ? { documentVariant: input.documentVariant } : {}),
          ...(input.documentForm ? { documentForm: input.documentForm } : {}),
          ...(input.documentInvitation ? { documentInvitation: input.documentInvitation } : {}),
          memories: input.memories,
          preferences: input.preferences,
          ...(input.lessons ? { lessons: input.lessons } : {}),
          scheduled: input.scheduled,
          google: input.google,
          aiSource: input.aiSource,
          ...(input.effort ? { effort: input.effort } : {}),
          ...(input.images ? { images: input.images } : {}),
          ...(input.continuePlan ? { continuePlan: true } : {}),
          ...(input.workflow ? { workflow: input.workflow } : {}),
          ...(input.allowWeb !== undefined ? { allowWeb: input.allowWeb } : {}),
          ...(input.memoryTool ? { memoryTool: true } : {}),
        },
        dispatched,
      )
      .then(
        (result) => this.finish(run, feed, result),
        (error) => {
          dispatched();
          this.finish(run, feed, undefined, codeOf(error));
        },
      );
    return this.view(run);
  }

  /**
   * Counts one of the person's runs today for work outside a conversation (a receipt check), with the same daily
   * limit as chat; QUOTA_DAILY_RUNS when none is left.
   */
  reserveDaily(actor: string, email?: string) {
    if (this.draining) throw new GatewayError('GATEWAY_DRAINING');
    const limits = this.limitsFor(actor, email);
    const day = this.day();
    if (this.quotaStore) {
      if (!this.quotaStore.reserve(actor, day, limits.runsPerUserPerDay))
        throw new GatewayError('QUOTA_DAILY_RUNS');
      return;
    }
    const key = `${actor}:${day}`;
    const used = this.daily.get(key) ?? 0;
    if (used >= limits.runsPerUserPerDay) throw new GatewayError('QUOTA_DAILY_RUNS');
    this.daily.set(key, used + 1);
  }

  /**
   * The active run in this owner's conversation that received a Google connection. Each tool read is tied to
   * this run; the Google service rechecks the saved connection and scopes when making the request.
   */
  googleRun(actor: string, workspaceId: string, sessionId: string) {
    const runId = this.active.get(this.sessionKey(actor, workspaceId, sessionId));
    const run = runId ? this.runs.get(runId) : undefined;
    return run?.google && run.status === 'running' && run.ownerId === actor ? run.id : undefined;
  }

  /** As googleRun, for a Google write: never in scheduled or resumed-plan runs. */
  googleWriteRun(actor: string, workspaceId: string, sessionId: string) {
    const runId = this.googleRun(actor, workspaceId, sessionId);
    const run = runId ? this.runs.get(runId) : undefined;
    return run && !run.scheduled && !run.continuation ? runId : undefined;
  }

  /** The active run of this conversation, scheduled ones too: the Python tool's run (it touches only this Workspace). */
  toolRun(actor: string, workspaceId: string, sessionId: string) {
    const runId = this.active.get(this.sessionKey(actor, workspaceId, sessionId));
    const run = runId ? this.runs.get(runId) : undefined;
    return run && run.status === 'running' && run.ownerId === actor && run.workspaceId === workspaceId
      ? run.id
      : undefined;
  }

  /** The active run of this conversation that someone is there to approve for: the task browser's run (never scheduled). */
  browserRun(actor: string, workspaceId: string, sessionId: string) {
    const runId = this.active.get(this.sessionKey(actor, workspaceId, sessionId));
    const run = runId ? this.runs.get(runId) : undefined;
    return run &&
      run.status === 'running' &&
      run.ownerId === actor &&
      run.workspaceId === workspaceId &&
      !run.scheduled
      ? run.id
      : undefined;
  }

  /** Tells the person's open chats that the AI changed one of their memories (memory-tool.ts), title only. */
  async memoryNotice(
    actor: string,
    workspaceId: string,
    data: { runId: string; sessionId: string; change: unknown },
  ) {
    (await this.feed(actor, workspaceId)).push('memory', data);
  }

  get(actor: string, workspaceId: string, runId: string): Run {
    const live = this.runs.get(runId);
    if (live && live.ownerId === actor && live.workspaceId === workspaceId) return this.view(live);
    const persisted = this.runStore?.get(actor, workspaceId, runId);
    if (persisted) return persisted;
    throw new GatewayError('RUN_NOT_FOUND');
  }

  async list(actor: string, workspaceId: string): Promise<Run[]> {
    await this.manager.get(actor, workspaceId);
    const byId = new Map<string, Run>();
    for (const persisted of this.runStore?.list(actor, workspaceId) ?? []) {
      byId.set(persisted.id, persisted);
    }
    for (const run of this.runs.values()) {
      if (run.ownerId === actor && run.workspaceId === workspaceId) byId.set(run.id, this.view(run));
    }
    return [...byId.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  pendingQuestions(actor: string, workspaceId: string): QuestionPrompt[] {
    const prefix = `${actor}/${workspaceId}/`;
    const list: QuestionPrompt[] = [];
    for (const [key, q] of this.questions) {
      if (key.startsWith(prefix)) list.push(q);
    }
    return list;
  }

  async answerQuestion(
    actor: string,
    workspaceId: string,
    sessionId: string,
    questionId: string,
    answer: string | null,
  ) {
    await this.manager.get(actor, workspaceId);
    const approval = this.hostApprovals.get(questionId);
    if (approval) {
      if (
        approval.ownerId !== actor ||
        approval.workspaceId !== workspaceId ||
        approval.sessionId !== sessionId
      ) {
        throw new GatewayError('NOT_FOUND');
      }
      const run = this.runs.get(approval.runId);
      const approved =
        Boolean(run && run.status === 'running') &&
        this.now() <= approval.expiresAt &&
        typeof answer === 'string' &&
        answer.trim() === approval.approveValue;
      this.settleHostApproval(approval, approved);
      return { ok: true as const };
    }
    await this.manager.answerQuestion(actor, workspaceId, { sessionId, questionId, answer });
    const qKey = this.sessionKey(actor, workspaceId, sessionId);
    if (this.questions.get(qKey)?.id === questionId) this.questions.delete(qKey);
    return { ok: true as const };
  }

  /**
   * Gateway-owned human confirmation for sensitive host actions (e.g. external Google writes).
   * Bound to (ownerId, workspaceId, sessionId, runId, canonical digest), single-use, and fail-closed on
   * timeout, run end, cancellation, or user revocation.
   */
  async confirmHostAction(
    actor: string,
    workspaceId: string,
    sessionId: string,
    runId: string,
    input: {
      question: string;
      options: string[];
      approveValue: string;
      digest: string;
      timeoutMs?: number;
    },
  ): Promise<boolean> {
    const sKey = this.sessionKey(actor, workspaceId, sessionId);
    const run = this.runs.get(runId);
    if (
      !run ||
      run.ownerId !== actor ||
      run.workspaceId !== workspaceId ||
      run.sessionId !== sessionId ||
      run.status !== 'running' ||
      run.scheduled ||
      this.active.get(sKey) !== runId
    ) {
      return false;
    }
    // Fail closed if another Gateway-owned approval is already open on this conversation.
    for (const existing of this.hostApprovals.values()) {
      if (
        existing.ownerId === actor &&
        existing.workspaceId === workspaceId &&
        existing.sessionId === sessionId
      ) {
        return false;
      }
    }
    const feed = await this.feed(actor, workspaceId);
    const id = randomUUID();
    const prompt: QuestionPrompt = {
      id,
      sessionId,
      question: input.question,
      options: input.options,
      kind: 'approval',
    };
    const timeoutMs = Math.max(100, input.timeoutMs ?? DEFAULT_HOST_APPROVAL_TTL_MS);
    return await new Promise<boolean>((resolve) => {
      const approval: PendingHostApproval = {
        id,
        ownerId: actor,
        workspaceId,
        sessionId,
        runId,
        digest: input.digest,
        approveValue: input.approveValue,
        expiresAt: this.now() + timeoutMs,
        timer: setTimeout(() => this.settleHostApproval(approval, false), timeoutMs),
        resolve,
      };
      approval.timer.unref?.();
      this.hostApprovals.set(id, approval);
      this.questions.set(sKey, prompt);
      feed.push('question', { runId, sessionId, question: prompt });
      this.onNotify?.(actor, 'approval-needed');
    });
  }

  /** Asks the runtime to stop; the run ends as `cancelled` when the engine has stopped it. */
  async cancel(actor: string, workspaceId: string, runId: string): Promise<Run> {
    const run = this.owned(actor, workspaceId, runId);
    if (run.status !== 'running') throw new GatewayError('RUN_NOT_ACTIVE');
    this.denyHostApprovalsForRun(runId);
    // A cancel right after the start must not overtake the request it cancels.
    await run.dispatched;
    if (run.status !== 'running') throw new GatewayError('RUN_NOT_ACTIVE');
    await this.manager.cancel(actor, workspaceId, run.sessionId);
    this.audit({ actor, action: 'run.cancel', workspaceId, runId, outcome: 'requested' });
    return this.view(run);
  }

  /** Cancels every active run and pending host approval belonging to a revoked user. */
  async cancelUser(actor: string): Promise<number> {
    for (const approval of [...this.hostApprovals.values()]) {
      if (approval.ownerId === actor) this.settleHostApproval(approval, false);
    }
    const activeRuns = [...this.runs.values()].filter(
      (run) => run.ownerId === actor && run.status === 'running',
    );
    await Promise.all(
      activeRuns.map(async (run) => {
        try {
          await run.dispatched;
          if (run.status === 'running') {
            await this.manager.cancel(actor, run.workspaceId, run.sessionId).catch(() => {});
          }
        } finally {
          if (run.status === 'running') {
            const feed = this.feeds.get(`${actor}/${run.workspaceId}`);
            if (feed) this.finish(run, feed, { sessionId: run.sessionId, status: 'cancelled', sources: [] });
          }
        }
      }),
    );
    return activeRuns.length;
  }

  /** Replays what the client missed after `after`, then follows live events until the returned stop is called. */
  async follow(actor: string, workspaceId: string, after: number, listener: (event: FeedEvent) => void) {
    await this.manager.get(actor, workspaceId);
    const feed = await this.feed(actor, workspaceId);
    for (const event of feed.since(after)) listener(event);
    feed.listeners.add(listener);
    return () => void feed.listeners.delete(listener);
  }

  /** This person's own counts against their limits, for the usage page. */
  usage(actor: string, email?: string) {
    const day = this.day();
    return {
      today: this.quotaStore ? this.quotaStore.used(actor, day) : (this.daily.get(`${actor}:${day}`) ?? 0),
      active: this.activeCount(actor),
      quotas: this.limitsFor(actor, email),
    };
  }

  /** Records one non-chat AI feature action (receipt, image, note, meeting) for daily overview counts. */
  recordFeatureUsage(feature: DailyFeatureKey, actor?: string): void {
    const day = this.day();
    if (this.quotaStore) {
      this.quotaStore.recordFeature(day, feature, actor);
      return;
    }
    const counts = this.featureCounts.get(day) ?? { receipt: 0, image: 0, note: 0, meeting: 0 };
    counts[feature] += 1;
    this.featureCounts.set(day, counts);
    if (actor) {
      const actors = this.featureActors.get(day) ?? new Set<string>();
      actors.add(actor);
      this.featureActors.set(day, actors);
    }
  }

  /** Daily counts of non-chat AI features for today (Bangkok time). */
  featuresToday(): DailyFeatureCounts {
    const day = this.day();
    if (this.quotaStore) return this.quotaStore.featuresToday(day);
    return { ...(this.featureCounts.get(day) ?? { receipt: 0, image: 0, note: 0, meeting: 0 }) };
  }

  /** Number of distinct users who ran AI chat or AI features today (Bangkok time). */
  aiActiveToday(): number {
    const day = this.day();
    if (this.quotaStore) return this.quotaStore.activeUsersOnDay(day);
    const actors = new Set<string>(this.featureActors.get(day) ?? []);
    const suffix = `:${day}`;
    for (const [key, count] of this.daily) {
      if (key.endsWith(suffix) && count > 0) actors.add(key.slice(0, -suffix.length));
    }
    return actors.size;
  }

  stats(): RunStats {
    const day = this.day();
    const active = [...this.runs.values()].filter((run) => run.status === 'running').length;
    if (this.quotaStore) {
      const durable = this.quotaStore.runStats(day);
      return {
        active,
        today: {
          started: durable.started,
          done: durable.done,
          failed: durable.failed,
          cancelled: durable.cancelled,
        },
        failuresByCode: durable.codes,
        featuresToday: this.quotaStore.featuresToday(day),
      };
    }
    const { started, done, failed, cancelled, codes } = this.today;
    return {
      active,
      today: { started, done, failed, cancelled },
      failuresByCode: { ...codes },
      featuresToday: this.featuresToday(),
    };
  }

  private settleHostApproval(approval: PendingHostApproval, approved: boolean) {
    if (!this.hostApprovals.delete(approval.id)) return;
    clearTimeout(approval.timer);
    const sKey = this.sessionKey(approval.ownerId, approval.workspaceId, approval.sessionId);
    if (this.questions.get(sKey)?.id === approval.id) this.questions.delete(sKey);
    const feed = this.feeds.get(`${approval.ownerId}/${approval.workspaceId}`);
    feed?.push('question-close', {
      runId: approval.runId,
      sessionId: approval.sessionId,
      questionId: approval.id,
    });
    approval.resolve(approved);
  }

  private denyHostApprovalsForRun(runId: string) {
    for (const approval of [...this.hostApprovals.values()]) {
      if (approval.runId === runId) this.settleHostApproval(approval, false);
    }
  }

  private finish(run: OwnedRun, feed: Feed, result?: AskResult, code?: string) {
    if (run.status !== 'running') return;
    run.releaseResearch?.();
    this.denyHostApprovalsForRun(run.id);
    const status: RunStatus =
      result?.status === 'review' ? 'done' : result?.status === 'cancelled' ? 'cancelled' : 'failed';
    run.status = status;
    const failure = status === 'failed' ? (result?.code ?? code ?? 'RUN_FAILED') : undefined;
    if (failure) run.code = failure;
    if (status === 'cancelled') run.code = 'CANCELLED';
    run.finishedAt = new Date(this.now()).toISOString();
    const sKey = this.sessionKey(run.ownerId, run.workspaceId, run.sessionId);
    const openQuestion = this.questions.get(sKey);
    if (openQuestion) {
      this.questions.delete(sKey);
      feed.push('question-close', { runId: run.id, sessionId: run.sessionId, questionId: openQuestion.id });
    }
    this.active.delete(sKey);
    this.runStore?.recordFinish(run.ownerId, this.view(run));
    this.count(status, failure);
    // The answer goes to the owner's feed; the audit trail keeps only the outcome.
    feed.push('run', {
      ...this.view(run),
      ...(result?.answer ? { answer: result.answer } : {}),
      sources: result?.sources ?? [],
    });
    this.audit({
      actor: run.ownerId,
      action: 'run.finish',
      workspaceId: run.workspaceId,
      runId: run.id,
      outcome: status,
      ...(run.code ? { code: run.code } : {}),
    });
    if (
      !run.scheduled &&
      (status === 'done' || status === 'failed') &&
      (feed.listeners.size === 0 || this.now() - Date.parse(run.startedAt) >= 3_000)
    ) {
      this.onNotify?.(run.ownerId, 'run-complete');
    }
    this.prune();
    if (this.active.size === 0 && this.idleWaiters.size > 0) {
      for (const wake of [...this.idleWaiters]) wake();
    }
  }

  private async feed(actor: string, workspaceId: string) {
    const key = `${actor}/${workspaceId}`;
    let feed = this.feeds.get(key);
    if (!feed) {
      feed = new Feed();
      this.feeds.set(key, feed);
      const target = feed;
      feed.unsubscribe = await this.manager.subscribe(actor, workspaceId, (event) =>
        this.relay(actor, workspaceId, target, event),
      );
    }
    return feed;
  }

  private relay(actor: string, workspaceId: string, feed: Feed, event: RuntimeEvent) {
    const sKey = this.sessionKey(actor, workspaceId, event.sessionId);
    const runId = this.active.get(sKey);
    if (!runId || event.type === 'status') return;
    if (event.type === 'question' && event.question) {
      this.questions.set(sKey, event.question);
      this.onNotify?.(actor, 'approval-needed');
    }
    if (event.type === 'question-close' && event.questionId) {
      if (this.questions.get(sKey)?.id === event.questionId) this.questions.delete(sKey);
    }
    feed.push(event.type, {
      runId,
      sessionId: event.sessionId,
      ...(event.text !== undefined ? { text: event.text } : {}),
      ...(event.count !== undefined ? { count: event.count } : {}),
      ...(event.question ? { question: event.question } : {}),
      ...(event.questionId ? { questionId: event.questionId } : {}),
      ...(event.plan ? { plan: event.plan } : {}),
      ...(event.step ? { step: event.step } : {}),
    });
  }

  private activeCount(actor: string) {
    return [...this.runs.values()].filter((run) => run.ownerId === actor && run.status === 'running').length;
  }

  private owned(actor: string, workspaceId: string, runId: string) {
    const run = this.runs.get(runId);
    // Someone else's run looks exactly like one that does not exist.
    if (!run || run.ownerId !== actor || run.workspaceId !== workspaceId)
      throw new GatewayError('RUN_NOT_FOUND');
    return run;
  }

  private prune() {
    const finished = [...this.runs.values()].filter((run) => run.status !== 'running');
    for (const run of finished.slice(0, Math.max(0, finished.length - FINISHED_LIMIT)))
      this.runs.delete(run.id);
  }

  private count(status: 'started' | RunStatus, code?: string) {
    const day = this.day();
    if (status === 'running') return;
    if (this.quotaStore) {
      this.quotaStore.recordRunStat(day, status, code);
      return;
    }
    this.today[status]++;
    if (code) this.today.codes[code] = (this.today.codes[code] ?? 0) + 1;
  }

  /** The Bangkok (UTC+7) day; counters and daily quotas reset at 00:00 ICT. */
  private day() {
    const day = bangkokDay(this.now());
    if (this.today.day !== day) {
      this.today = { day, started: 0, done: 0, failed: 0, cancelled: 0, codes: {} };
      for (const key of this.daily.keys()) if (!key.endsWith(`:${day}`)) this.daily.delete(key);
      for (const key of this.featureCounts.keys()) if (key !== day) this.featureCounts.delete(key);
      for (const key of this.featureActors.keys()) if (key !== day) this.featureActors.delete(key);
    }
    return day;
  }

  private sessionKey(actor: string, workspaceId: string, sessionId: string) {
    return `${actor}/${workspaceId}/${sessionId}`;
  }

  private view({
    ownerId: _owner,
    dispatched: _dispatched,
    releaseResearch: _release,
    ...run
  }: OwnedRun): Run {
    return { ...run };
  }
}

export function codeOf(error: unknown) {
  const code = (error as { code?: unknown })?.code ?? (error as Error)?.message;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/.test(code) ? code : 'RUN_FAILED';
}
