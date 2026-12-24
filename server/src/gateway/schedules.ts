// Scheduled tasks in Cloud Workspace (Desktop's "งานตั้งเวลา", electron/cron.ts): a person names a task, says what
// the assistant should draft and when, and each time comes round the Gateway starts a run in their Workspace, as if
// they had asked. The draft waits in a conversation named after the task. Unlike Desktop, nothing needs to be open:
// the Gateway keeps the times. Tasks and their history live in one file per person, outside every Workspace.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { nextCron } from '../../../packages/harness-core/src/schedules.ts';
import type { AskInput } from '../workspace/contract.ts';
import type { Audit } from './audit.ts';
import { codeOf, GatewayError, type Run } from './runs.ts';
import { UserJsonFile } from './user-json.ts';

/** As on Desktop: 50 tasks a person, 200 past runs kept. */
export const SCHEDULE_LIMIT = 50;
export const SCHEDULE_HISTORY = 200;
/** A time missed while the Gateway was down runs once on start if it fell within the last 12 hours, as on Desktop. */
export const CATCH_UP_MS = 12 * 3600_000;

export type ScheduledTask = {
  id: string;
  name: string;
  query: string;
  /** Five-field cron in UTC. */
  schedule: string;
  enabled: boolean;
  workspaceId: string;
  at: string;
  nextAt: number;
  /** A run of this task is going now. */
  running: boolean;
};
export type ScheduledRunStatus = 'running' | 'review' | 'error' | 'cancelled' | 'interrupted';
export type ScheduledRun = {
  id: string;
  taskId: string;
  status: ScheduledRunStatus;
  at: string;
  workspaceId: string;
  runId?: string;
  sessionId?: string;
  code?: string;
};

const Task = z.object({
  id: z.uuid(),
  name: z.string(),
  query: z.string(),
  schedule: z.string(),
  enabled: z.boolean(),
  workspaceId: z.string(),
  at: z.string(),
  nextAt: z.number(),
  /** The owner's email, so a run after a restart still goes out in their name; never shown or logged. */
  email: z.string(),
});
const RunRecord = z.object({
  id: z.uuid(),
  taskId: z.string(),
  status: z.enum(['running', 'review', 'error', 'cancelled', 'interrupted']),
  at: z.string(),
  workspaceId: z.string(),
  runId: z.string().optional(),
  sessionId: z.string().optional(),
  code: z.string().optional(),
});
const File = z.object({ tasks: z.array(Task), runs: z.array(RunRecord) });
type Stored = z.infer<typeof File>;
type StoredTask = z.infer<typeof Task>;

export const SaveTask = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(120),
  query: z.string().trim().min(1).max(4000),
  schedule: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  workspaceId: z.string().regex(/^ws_[0-9a-f]{32}$/),
});
export type SaveTask = z.input<typeof SaveTask>;

/** What the scheduler needs from the rest of the Gateway. */
export type ScheduleOptions = {
  dataRoot: string;
  runs: {
    start(
      actor: string,
      workspaceId: string,
      input: Pick<AskInput, 'text' | 'preferences' | 'scheduled'>,
    ): Promise<Run>;
    get(actor: string, workspaceId: string, runId: string): Run;
    cancel(actor: string, workspaceId: string, runId: string): unknown;
  };
  /** Checks the Workspace is the person's own; throws WORKSPACE_NOT_FOUND otherwise. */
  workspace: (actor: string, workspaceId: string) => Promise<unknown>;
  /** Desktop's privacy gate; a task's name and request are kept, so they must hold no personal data. */
  privacy: (text: string) => { action?: string; containsPersonalData?: boolean; redactedText?: string };
  /** Whether this person is still invited; a removed person's tasks stop. */
  invited: (email: string) => Promise<boolean>;
  /** Tells the Gateway whose run this is (the runtime's AI token is signed in their name). */
  remember: (userId: string, email: string) => void;
  preferences?: (userId: string) => Promise<AskInput['preferences']>;
  audit: Audit;
  now?: () => number;
  tickMs?: number;
  pollMs?: number;
};

export class ScheduleService {
  private readonly file: UserJsonFile<Stored>;
  private readonly now: () => number;
  /** People who have tasks, so a tick reads only their files. */
  private readonly owners = new Set<string>();
  /** Task ids with a run going in this process, and that run once the Gateway has started it. */
  private readonly running = new Map<string, { workspaceId: string; runId?: string }>();
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private ticking?: Promise<void>;
  /** Runs being followed, so stopping waits until none can still write. */
  private readonly following = new Set<Promise<void>>();

  constructor(private readonly options: ScheduleOptions) {
    this.now = options.now ?? Date.now;
    this.file = new UserJsonFile(
      options.dataRoot,
      'schedules.json',
      (raw) => File.parse(raw),
      () => ({
        tasks: [],
        runs: [],
      }),
    );
  }

  /** Loads every person's tasks, ends runs cut off by a restart, and starts keeping time. */
  async start() {
    for (const owner of await this.file.users()) {
      this.owners.add(owner);
      await this.file.change(owner, (stored) => {
        const interrupted = new Set<string>();
        for (const run of stored.runs)
          if (run.status === 'running') {
            run.status = 'interrupted';
            interrupted.add(run.taskId);
          }
        // A run cut off by the restart is never replayed; an older or paused time moves on to the next one.
        for (const task of stored.tasks)
          if (
            task.nextAt <= this.now() &&
            (!task.enabled || interrupted.has(task.id) || this.now() - task.nextAt > CATCH_UP_MS)
          )
            task.nextAt = nextCron(task.schedule, this.now());
      });
    }
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? 15_000);
    this.timer.unref();
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.ticking;
    await Promise.all(this.following);
  }

  async list(userId: string): Promise<{ tasks: ScheduledTask[]; runs: ScheduledRun[] }> {
    const stored = await this.file.read(userId);
    return { tasks: stored.tasks.map((task) => this.view(task)), runs: stored.runs };
  }

  /**
   * Every check save makes before it writes (Workspace, privacy, time, the 50-task limit), so the AI's schedule tool
   * can ask the employee to confirm only a task that would then be saved. Returns the task and its first time.
   */
  async check(userId: string, input: SaveTask) {
    const task = SaveTask.parse(input);
    await this.options.workspace(userId, task.workspaceId);
    const text = task.name + '\n' + task.query;
    const review = this.options.privacy(text);
    if (review.action !== 'pass' || review.containsPersonalData || review.redactedText !== text)
      throw new GatewayError('PRIVACY_REVIEW_REQUIRED');
    let nextAt: number;
    try {
      nextAt = nextCron(task.schedule, this.now());
    } catch {
      throw new GatewayError('CRON_INVALID');
    }
    const stored = await this.file.read(userId);
    if (task.id && !stored.tasks.some((t) => t.id === task.id)) throw new GatewayError('SCHEDULE_NOT_FOUND');
    if (task.id && this.running.has(task.id)) throw new GatewayError('RUN_ALREADY_ACTIVE');
    if (!task.id && stored.tasks.length >= SCHEDULE_LIMIT) throw new GatewayError('SCHEDULE_LIMIT');
    return { task, nextAt };
  }

  async save(userId: string, email: string, input: SaveTask): Promise<ScheduledTask> {
    const { task, nextAt } = await this.check(userId, input);
    const saved = await this.file.change(userId, (stored) => {
      const existing = task.id ? stored.tasks.find((t) => t.id === task.id) : undefined;
      if (task.id && !existing) throw new GatewayError('SCHEDULE_NOT_FOUND');
      if (existing && this.running.has(existing.id)) throw new GatewayError('RUN_ALREADY_ACTIVE');
      if (!existing && stored.tasks.length >= SCHEDULE_LIMIT) throw new GatewayError('SCHEDULE_LIMIT');
      const row: StoredTask = {
        id: existing?.id ?? randomUUID(),
        name: task.name,
        query: task.query,
        schedule: task.schedule,
        enabled: task.enabled,
        workspaceId: task.workspaceId,
        at: new Date(this.now()).toISOString(),
        nextAt,
        email,
      };
      if (existing) Object.assign(existing, row);
      else stored.tasks.push(row);
      return row;
    });
    this.owners.add(userId);
    this.options.audit({
      actor: userId,
      action: task.id ? 'schedule.edit' : 'schedule.create',
      outcome: 'saved',
    });
    return this.view(saved);
  }

  /** As on Desktop, removing a task stops its run; drafts already made stay in their conversations. */
  async remove(userId: string, id: string) {
    await this.file.change(userId, (stored) => {
      const index = stored.tasks.findIndex((t) => t.id === id);
      if (index < 0) throw new GatewayError('SCHEDULE_NOT_FOUND');
      stored.tasks.splice(index, 1);
    });
    await this.stopRun(userId, id).catch(() => {});
    this.options.audit({ actor: userId, action: 'schedule.delete', outcome: 'deleted' });
  }

  /** "ทำตอนนี้": one run now, whatever the schedule says. */
  async runNow(userId: string, id: string): Promise<ScheduledRun> {
    const task = (await this.file.read(userId)).tasks.find((t) => t.id === id);
    if (!task) throw new GatewayError('SCHEDULE_NOT_FOUND');
    if (this.running.has(id)) throw new GatewayError('RUN_ALREADY_ACTIVE');
    return this.execute(userId, task);
  }

  /** "หยุดรอบนี้": cancels the task's run that is going now. */
  async cancel(userId: string, id: string) {
    if (!(await this.file.read(userId)).tasks.some((t) => t.id === id))
      throw new GatewayError('SCHEDULE_NOT_FOUND');
    if (!(await this.stopRun(userId, id))) throw new GatewayError('RUN_NOT_ACTIVE');
    return { ok: true };
  }

  private async stopRun(userId: string, id: string) {
    const current = this.running.get(id);
    if (!current?.runId) return false;
    await this.options.runs.cancel(userId, current.workspaceId, current.runId);
    return true;
  }

  /** Starts every task whose time has come. Exposed for tests; the timer calls it every 15 seconds. */
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.ticking ??= (async () => {
      try {
        for (const owner of this.owners) {
          const due: StoredTask[] = [];
          await this.file.change(owner, (stored) => {
            for (const task of stored.tasks)
              if (task.enabled && task.nextAt <= this.now()) {
                task.nextAt = nextCron(task.schedule, this.now());
                if (!this.running.has(task.id)) due.push({ ...task });
              }
          });
          for (const task of due) await this.execute(owner, task).catch(() => {});
        }
      } finally {
        this.ticking = undefined;
      }
    })();
    return this.ticking;
  }

  private async execute(owner: string, task: StoredTask): Promise<ScheduledRun> {
    const current: { workspaceId: string; runId?: string } = { workspaceId: task.workspaceId };
    this.running.set(task.id, current);
    const record: ScheduledRun = {
      id: randomUUID(),
      taskId: task.id,
      status: 'running',
      at: new Date(this.now()).toISOString(),
      workspaceId: task.workspaceId,
    };
    try {
      if (!(await this.options.invited(task.email))) throw new GatewayError('INVITE_REQUIRED');
      this.options.remember(owner, task.email);
      const preferences = await this.options.preferences?.(owner);
      const run = await this.options.runs.start(owner, task.workspaceId, {
        text: task.query,
        scheduled: { title: task.name },
        ...(preferences ? { preferences } : {}),
      });
      record.runId = run.id;
      record.sessionId = run.sessionId;
      current.runId = run.id;
    } catch (error) {
      record.status = 'error';
      record.code = codeOf(error);
    }
    await this.record(owner, record);
    this.options.audit({
      actor: owner,
      action: 'schedule.run',
      workspaceId: task.workspaceId,
      ...(record.runId ? { runId: record.runId } : {}),
      outcome: record.status === 'error' ? 'failed' : 'started',
      ...(record.code ? { code: record.code } : {}),
    });
    if (record.status === 'error') {
      this.running.delete(task.id);
      return record;
    }
    // Deliberately not awaited: the run outlives the tick (or request) that started it.
    const following = this.follow(owner, task, record);
    this.following.add(following);
    void following.finally(() => this.following.delete(following));
    return { ...record };
  }

  private async follow(owner: string, task: StoredTask, record: ScheduledRun) {
    try {
      for (;;) {
        await new Promise((done) => setTimeout(done, this.options.pollMs ?? 2_000));
        let run: Run;
        try {
          run = this.options.runs.get(owner, task.workspaceId, record.runId!);
        } catch {
          // The Gateway forgot the run (pruned): its outcome is in the conversation, not here.
          record.status = 'interrupted';
          break;
        }
        if (run.status === 'running') {
          // Left as running on disk, so the next start marks it interrupted and never replays its time.
          if (this.stopped) return;
          continue;
        }
        record.status = run.status === 'done' ? 'review' : run.status === 'cancelled' ? 'cancelled' : 'error';
        if (run.code && record.status === 'error') record.code = run.code;
        break;
      }
      // The outcome is decided: clear the running mark first, so no list read sees the finished run while the
      // task still shows as running.
      this.running.delete(task.id);
      await this.record(owner, record);
    } finally {
      this.running.delete(task.id);
    }
  }

  private view({ email: _email, ...task }: StoredTask): ScheduledTask {
    return { ...task, running: this.running.has(task.id) };
  }

  private record(owner: string, record: ScheduledRun) {
    return this.file
      .change(owner, (stored) => {
        const index = stored.runs.findIndex((r) => r.id === record.id);
        if (index >= 0) stored.runs[index] = { ...record };
        else stored.runs.unshift({ ...record });
        stored.runs.splice(SCHEDULE_HISTORY);
      })
      .catch(() => {});
  }
}
