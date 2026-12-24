// The Gateway's side of the AI's `schedule` tool (workspace/schedule-tool.ts, docs/schedule-from-chat.md). The runtime
// asks; this checks the request as the งานตั้งเวลา page's own save would, shows the employee a card in their chat
// (never trusting the runtime to have asked), and only then saves through the same ScheduleService. Only a live,
// unscheduled run of the employee's own conversation may ask, so a scheduled draft never sets up more schedules.
import { createHash } from 'node:crypto';
import { describeSchedule, toCron } from '../../../packages/harness-core/src/schedules.ts';
import { ScheduleCall } from '../workspace/schedule-tool.ts';
import type { Audit } from './audit.ts';
import { codeOf, GatewayError } from './runs.ts';
import type { SaveTask, ScheduledTask, ScheduleService } from './schedules.ts';
import { BANGKOK_OFFSET_MS } from './thai-time.ts';

export const SCHEDULE_APPROVE = 'ตั้งเลย';
export const SCHEDULE_DELETE = 'ลบงานนี้';
export const SCHEDULE_DECLINE = 'ไม่ต้อง';
/** Tasks the list gives the AI, and how much of each request. */
const LIST_LIMIT = 50;
const LIST_QUERY = 300;
/** How much of the request the card shows. */
const CARD_QUERY = 400;

export type ScheduleHostOptions = {
  schedules: Pick<ScheduleService, 'list' | 'check' | 'save' | 'remove'>;
  runs: {
    browserRun(actor: string, workspaceId: string, sessionId: string): string | undefined;
    confirmHostAction(
      actor: string,
      workspaceId: string,
      sessionId: string,
      runId: string,
      input: { question: string; options: string[]; approveValue: string; digest: string },
    ): Promise<boolean>;
  };
  /** The signed-in person's email, which a saved task needs to run in their name later. */
  email: (userId: string) => string | undefined;
  audit: Audit;
  now?: () => number;
};

/**
 * Staff say times in Thai time whatever zone the server runs in, so the shared cron helpers (which read the zone from
 * the Date they get) are given a clock that answers for Asia/Bangkok, which has no daylight saving.
 */
const bangkokClock = (now: number) =>
  Object.assign(new Date(now), { getTimezoneOffset: () => -BANGKOK_OFFSET_MS / 60_000 });

const fill = (text: string, args: string[]) => text.replace(/\{(\d+)\}/g, (_, i) => args[Number(i)] ?? '');

const when = (cron: string, now: number) => {
  const { text, args } = describeSchedule(cron, bangkokClock(now));
  return fill(text, args);
};

const THAI_TIME = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const firstRun = (at: number) => THAI_TIME.format(new Date(at)) + ' น.';

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) + '…' : text);

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function scheduleHost(options: ScheduleHostOptions) {
  const now = options.now ?? Date.now;

  const view = (task: ScheduledTask, workspaceId: string) => ({
    id: task.id,
    name: task.name,
    request: clip(task.query, LIST_QUERY),
    when: when(task.schedule, now()),
    enabled: task.enabled,
    ...(task.enabled ? { nextRun: firstRun(task.nextAt) } : {}),
    inThisWorkspace: task.workspaceId === workspaceId,
  });

  const ask = async (
    ownerId: string,
    workspaceId: string,
    sessionId: string,
    runId: string,
    question: string,
    approveValue: string,
    action: unknown,
  ) =>
    options.runs.confirmHostAction(ownerId, workspaceId, sessionId, runId, {
      question,
      options: [approveValue, SCHEDULE_DECLINE],
      approveValue,
      digest: digest(action),
    });

  return async (ownerId: string, workspaceId: string, params: unknown) => {
    const call = ScheduleCall.safeParse(params);
    if (!call.success) throw new GatewayError('INVALID_INPUT');
    const request = call.data;
    if (request.action === 'list') {
      const { tasks } = await options.schedules.list(ownerId);
      return {
        tasks: tasks.slice(0, LIST_LIMIT).map((task) => view(task, workspaceId)),
        ...(tasks.length > LIST_LIMIT ? { more: tasks.length - LIST_LIMIT } : {}),
      };
    }
    // A change needs someone there to confirm it: the conversation's live run, never a scheduled one.
    const runId = options.runs.browserRun(ownerId, workspaceId, request.sessionId);
    if (!runId) throw new GatewayError('SCHEDULE_NEEDS_EMPLOYEE');
    const email = options.email(ownerId);
    if (!email) throw new GatewayError('UNAUTHENTICATED');
    const audit = (outcome: string, code?: string) =>
      options.audit({
        actor: ownerId,
        action: `schedule.ai_${request.action}`,
        workspaceId,
        runId,
        outcome,
        ...(code ? { code } : {}),
      });
    try {
      const existing =
        request.action === 'create'
          ? undefined
          : (await options.schedules.list(ownerId)).tasks.find((task) => task.id === request.id);
      if (request.action !== 'create' && !existing) throw new GatewayError('SCHEDULE_NOT_FOUND');

      if (request.action === 'delete') {
        const task = existing!;
        const approved = await ask(
          ownerId,
          workspaceId,
          request.sessionId,
          runId,
          `ลบงานตั้งเวลานี้ไหม\nชื่อ: ${task.name}\nเวลา: ${when(task.schedule, now())}\nแชตที่ร่างไว้แล้วยังอยู่`,
          SCHEDULE_DELETE,
          { action: 'delete', id: task.id },
        );
        if (!approved) {
          audit('cancelled');
          return { saved: false, deleted: false };
        }
        if (options.runs.browserRun(ownerId, workspaceId, request.sessionId) !== runId)
          throw new GatewayError('SCHEDULE_NEEDS_EMPLOYEE');
        await options.schedules.remove(ownerId, task.id);
        audit('deleted');
        return { saved: true, deleted: true, name: task.name };
      }

      // A changed time comes as a whole choice; otherwise the task keeps its own (also one an administrator wrote).
      let schedule = existing?.schedule ?? '';
      if (request.choice)
        try {
          schedule = toCron(request.choice, bangkokClock(now()));
        } catch {
          throw new GatewayError('CRON_INVALID');
        }
      const input: SaveTask = {
        ...(existing ? { id: existing.id } : {}),
        name: request.name ?? existing!.name,
        query: request.query ?? existing!.query,
        schedule,
        enabled: request.action === 'update' ? (request.enabled ?? existing!.enabled) : true,
        // A new task lives in this Workspace; a changed one stays where it was made.
        workspaceId: existing?.workspaceId ?? workspaceId,
      };
      // Everything save would refuse is refused before the card, so the employee never confirms a failure.
      const { task, nextAt } = await options.schedules.check(ownerId, input);
      const lines = [
        existing ? 'แก้งานตั้งเวลานี้ไหม' : 'ตั้งงานตั้งเวลานี้ไหม',
        `ชื่อ: ${task.name}`,
        `เวลา: ${when(task.schedule, now())}${task.enabled ? ` (รอบถัดไป ${firstRun(nextAt)})` : ' (หยุดไว้)'}`,
        `ให้ AI ทำ: ${clip(task.query, CARD_QUERY)}`,
        'แต่ละรอบ AI ร่างไว้ในแชตใหม่ชื่อเดียวกับงาน ไม่ส่งหรือบันทึกอะไรออกไปเอง',
      ];
      const approved = await ask(
        ownerId,
        workspaceId,
        request.sessionId,
        runId,
        lines.join('\n'),
        SCHEDULE_APPROVE,
        { action: request.action, task },
      );
      if (!approved) {
        audit('cancelled');
        return { saved: false };
      }
      if (options.runs.browserRun(ownerId, workspaceId, request.sessionId) !== runId)
        throw new GatewayError('SCHEDULE_NEEDS_EMPLOYEE');
      const saved = await options.schedules.save(ownerId, email, input);
      audit('saved');
      return { saved: true, task: view(saved, workspaceId) };
    } catch (error) {
      audit('failed', codeOf(error));
      throw error;
    }
  };
}
