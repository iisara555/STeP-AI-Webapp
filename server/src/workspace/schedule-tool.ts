// The AI's `schedule` tool (docs/schedule-from-chat.md): an employee says "สรุปงานให้ทุกเช้าวันจันทร์" in chat and
// the AI sets up the same scheduled task the งานตั้งเวลา page makes (gateway/schedules.ts). The runtime only shapes
// the request; the Gateway (gateway/schedule-host.ts) checks it, asks the employee on a card it shows itself, and
// saves. Times are Thai time (Asia/Bangkok), as the employee says them; the Gateway turns them into UTC cron.
import { z } from 'zod';

/** As the งานตั้งเวลา page: name up to 120 characters, request up to 4,000. */
export const SCHEDULE_NAME_MAX = 120;
export const SCHEDULE_QUERY_MAX = 4000;
/** Changes (create, update, delete) one run may ask for; each still needs the employee's OK on a card. */
export const MAX_SCHEDULE_CHANGES = 3;

const Choice = z.object({
  repeat: z.enum(['daily', 'weekdays', 'days', 'hourly']),
  /** HH:MM in Thai time; for hourly only the minutes count. */
  time: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/),
  days: z.array(z.number().int().min(0).max(6)).max(7).default([]),
});
const SessionId = z.string().min(1).max(200);
const TaskId = z.uuid();

/** Host call `schedule` (contract.ts HostCalls); the Gateway parses it again. */
export const ScheduleCall = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), sessionId: SessionId }),
  z.object({
    action: z.literal('create'),
    sessionId: SessionId,
    name: z.string().trim().min(1).max(SCHEDULE_NAME_MAX),
    query: z.string().trim().min(1).max(SCHEDULE_QUERY_MAX),
    choice: Choice,
  }),
  z.object({
    action: z.literal('update'),
    sessionId: SessionId,
    id: TaskId,
    name: z.string().trim().min(1).max(SCHEDULE_NAME_MAX).optional(),
    query: z.string().trim().min(1).max(SCHEDULE_QUERY_MAX).optional(),
    choice: Choice.optional(),
    enabled: z.boolean().optional(),
  }),
  z.object({ action: z.literal('delete'), sessionId: SessionId, id: TaskId }),
]);
export type ScheduleCall = z.infer<typeof ScheduleCall>;

export const SCHEDULE_INSTRUCTIONS = `
Scheduled tasks (schedule) are LIVE: when the employee asks for something to be done at a time or again and again ("ทุกเช้า", "ทุกวันศุกร์ 4 โมงเย็น", "เตือน/ร่างให้ทุกสัปดาห์"), set it up for them instead of telling them to open the งานตั้งเวลา page: \`\`\`step-tool
{"tool":"schedule","input":"สรุปงานประจำสัปดาห์","content":"ร่างสรุปงานประจำสัปดาห์ของฉันเป็นหัวข้อ งานที่เสร็จ งานที่ค้าง และสิ่งที่จะทำสัปดาห์หน้า","args":{"action":"create","repeat":"days","days":[5],"time":"16:00"}}
\`\`\` input = a short task name; content = the full request the AI will get each time, written so it stands alone (it will not see this chat); args.repeat = daily|weekdays (Mon–Fri)|days (with args.days, 0=Sunday … 6=Saturday)|hourly (only the minutes of args.time count); args.time = HH:MM in Thai time, 24-hour. Other actions: args.action=list (the employee's tasks with their ids), update (args.id, then only what changes: input, content, repeat/days/time together, or args.enabled=false to pause / true to resume), delete (args.id). Every create, update and delete shows the employee a card to confirm; saved:false means they said no or did not answer, so do not retry. Each time comes round, the AI writes a draft from the request and STeP documents into a new conversation named after the task in this Workspace (project งานตั้งเวลา); it cannot read Gmail, Calendar, Drive, this Workspace's files or the web, and it never sends, saves or books anything. If the request needs those (for example a summary of new email), say so before setting it up, and mention that ผู้ช่วยของฉัน on the home page already shows new mail and today's meetings when Google is connected. No names, phone numbers or other personal data in the name or request (the privacy check refuses them). One-off reminders for a date are not supported. Afterwards tell the employee in plain Thai what was set and when it first runs, and that they can change it on the งานตั้งเวลา page.`;

/** The employee's words for the request, from content or a few fields models use. */
const text = (...values: unknown[]) =>
  values.find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim();

/** A model may send days as numbers in strings, or one number. */
const dayList = (value: unknown) => {
  if (value === undefined) return undefined;
  const list = Array.isArray(value) ? value : [value];
  return list.map((day) => (typeof day === 'string' && /^\d$/.test(day.trim()) ? Number(day) : day));
};

function choiceOf(args: Record<string, unknown>, required: boolean) {
  if (args.repeat === undefined && args.time === undefined && args.days === undefined) {
    if (required) throw new Error('INVALID_INPUT');
    return undefined;
  }
  const days = dayList(args.days);
  const repeat = args.repeat ?? (days?.length ? 'days' : 'daily');
  const time = typeof args.time === 'string' ? args.time.trim().replace('.', ':') : args.time;
  const parsed = Choice.safeParse({ repeat, time, days: days ?? [] });
  if (!parsed.success) throw new Error('INVALID_INPUT');
  if (parsed.data.repeat === 'days' && !parsed.data.days.length) throw new Error('INVALID_INPUT');
  return parsed.data;
}

/** Turns the AI's request into host call params, or throws INVALID_INPUT for the model to fix. */
export function scheduleParams(
  request: { input: string; content?: string; args?: Record<string, unknown> },
  sessionId: string,
): ScheduleCall {
  const args = request.args ?? {};
  const action = args.action ?? 'list';
  // A model sometimes puts the task id in input instead of args.id; then input is not a new name.
  const inputIsId = args.id === undefined && TaskId.safeParse(request.input.trim()).success;
  const id = inputIsId ? request.input.trim() : typeof args.id === 'string' ? args.id.trim() : args.id;
  const name = text(inputIsId ? undefined : request.input, args.name);
  const raw =
    action === 'list'
      ? { action, sessionId }
      : action === 'create'
        ? {
            action,
            sessionId,
            name,
            query: text(request.content, args.query, args.request),
            choice: choiceOf(args, true),
          }
        : action === 'update'
          ? {
              action,
              sessionId,
              id,
              ...(name ? { name } : {}),
              ...(text(request.content, args.query, args.request)
                ? { query: text(request.content, args.query, args.request) }
                : {}),
              ...(choiceOf(args, false) ? { choice: choiceOf(args, false) } : {}),
              ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
            }
          : action === 'delete'
            ? { action, sessionId, id }
            : undefined;
  const parsed = raw && ScheduleCall.safeParse(raw);
  if (!parsed?.success) throw new Error('INVALID_INPUT');
  if (
    parsed.data.action === 'update' &&
    !parsed.data.name &&
    !parsed.data.query &&
    !parsed.data.choice &&
    parsed.data.enabled === undefined
  )
    throw new Error('INVALID_INPUT');
  return parsed.data;
}
