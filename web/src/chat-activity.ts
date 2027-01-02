import { extractUserMessageImages } from './chat-images.ts';
import { formatElapsed } from './run-clock.ts';

export type ActivityStep = { label: string; at: number };

/** One tool call of a run, for the tool card: what it was, what it worked on, and how it ended. */
export type ToolCall = {
  id: string;
  tool: string;
  label: string;
  target?: string;
  at: number;
  endAt?: number;
  ok?: boolean;
  code?: string;
};

export const MAX_ACTIVITY_STEPS = 24;

export const SETTLED_RUN_STATUSES = new Set(['completed', 'failed', 'interrupted', 'cancelled']);

/**
 * Append a live status step to the run timeline, skipping blank or consecutive duplicate labels
 * and bounding memory to the newest `max` steps.
 */
export function appendActivityStep(
  steps: readonly ActivityStep[],
  label: string,
  at = Date.now(),
  max = MAX_ACTIVITY_STEPS,
): ActivityStep[] {
  const clean = label.trim().slice(0, 200);
  if (!clean) return steps as ActivityStep[];
  if (steps.at(-1)?.label === clean) return steps as ActivityStep[];
  const next = [...steps, { label: clean, at }];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** Format a step or timeline duration concisely in Thai (`<1 วิ`, `12 วิ`, `1:05`). */
export function formatStepDuration(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 1000) return '<1 วิ';
  if (safe < 60_000) return `${Math.floor(safe / 1000)} วิ`;
  return formatElapsed(safe);
}

/**
 * Return clean prompt text for copying or reusing a user message in the composer.
 * Strips internal `![alt](step-file://...)` references when the message also has text
 * or attached workspace images; falls back to the raw body when empty.
 */
export function userMessageCopyText(body: string): string {
  if (!body) return '';
  if (!body.includes('step-file://') && !body.includes('ไฟล์แนบ:')) return body;
  const parsed = extractUserMessageImages(body);
  return parsed.images.length > 0 && parsed.text ? parsed.text : body;
}

export type PendingFollowUpDecision = { kind: 'interrupt' | 'queued'; text: string } | null;

/**
 * Decide whether a pending interrupt or queued follow-up should fire automatically once the
 * current run settles. Queued messages only auto-send after a clean `completed` run so they
 * are never silently lost or re-fired after an error or manual stop.
 */
export function resolvePendingFollowUp(input: {
  runStatus: string;
  interruptText?: string | null;
  queuedText?: string | null;
}): PendingFollowUpDecision {
  const interruptText = input.interruptText?.trim();
  if (interruptText && SETTLED_RUN_STATUSES.has(input.runStatus)) {
    return { kind: 'interrupt', text: interruptText };
  }
  const queuedText = input.queuedText?.trim();
  if (queuedText && input.runStatus === 'completed') {
    return { kind: 'queued', text: queuedText };
  }
  return null;
}

/** Compute per-step durations from chronological timestamps up to `endAt`. */
export function stepDurations(steps: readonly ActivityStep[], endAt: number): number[] {
  return steps.map((step, index) => {
    const nextAt = index < steps.length - 1 ? steps[index + 1].at : endAt;
    return Math.max(0, nextAt - step.at);
  });
}

/**
 * Fold one tool event (start or end) into the run's tool calls, newest last and bounded to `max`. An end without its
 * start (the page opened mid-run) is left out, so the list never shows a call with no beginning.
 */
export function applyToolStep(
  calls: readonly ToolCall[],
  step: {
    id: string;
    phase: 'start' | 'end';
    tool: string;
    label: string;
    target?: string;
    ok?: boolean;
    code?: string;
  },
  at = Date.now(),
  max = MAX_ACTIVITY_STEPS,
): ToolCall[] {
  if (!step?.id || typeof step.tool !== 'string') return calls as ToolCall[];
  const index = calls.findIndex((call) => call.id === step.id);
  if (step.phase === 'end') {
    if (index < 0 || calls[index].endAt) return calls as ToolCall[];
    const next = [...calls];
    next[index] = {
      ...calls[index],
      endAt: at,
      ok: step.ok === true,
      ...(step.code ? { code: String(step.code).slice(0, 60) } : {}),
    };
    return next;
  }
  if (index >= 0) return calls as ToolCall[];
  const label = String(step.label || '')
    .trim()
    .slice(0, 120);
  const target = String(step.target || '')
    .trim()
    .slice(0, 120);
  const next = [...calls, { id: step.id, tool: step.tool, label, ...(target ? { target } : {}), at }];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** A finished row says what was done ("ค้นเว็บ"), not what is going on ("กำลังค้นเว็บ"). */
export const doneLabel = (label: string) => label.replace(/^กำลัง/, '');

/** A stopped call (the employee pressed stop) is not an error. */
export const toolFailed = (call: ToolCall) =>
  call.endAt !== undefined && call.ok === false && call.code !== 'CANCELLED';

/** One short Thai line for why a tool call failed; the code itself stays out of sight. */
export function toolFailure(code = ''): string {
  if (code === 'TOOL_DENIED' || code === 'VAULT_ACCESS_DENIED' || code === 'AUTHORITY_REVIEW_REQUIRED')
    return 'ไม่ได้รับอนุญาต';
  if (code === 'PRIVACY_REVIEW_REQUIRED') return 'มีข้อมูลส่วนตัว จึงไม่ส่งให้ AI';
  if (code === 'TOOL_OUTPUT_LIMIT' || code === 'CONTEXT_LIMIT' || code === 'PICTURE_TOO_LARGE')
    return 'ข้อมูลยาวเกินกว่าจะอ่านได้';
  if (code === 'FILE_NOT_FOUND' || code === 'REFERENCE_UNAVAILABLE') return 'ไม่พบ';
  if (code.endsWith('_BUSY') || code === 'RATE_LIMITED') return 'คิวเต็มชั่วคราว รอสักครู่';
  if (code.endsWith('_LIMIT')) return 'ใช้ครบจำนวนครั้งของงานนี้แล้ว';
  if (/TIMEOUT/.test(code)) return 'หมดเวลา';
  // A search that found nothing opened no page: "เปิดไม่ได้" sent people looking for a broken site (2027-01-02).
  if (code === 'WEB_SEARCH_NO_RESULTS') return 'ไม่พบผล';
  if (code === 'WEB_SEARCH_UNAVAILABLE') return 'ค้นเว็บไม่ได้ตอนนี้';
  if (/^(INVALID_URL|INVALID_BROWSER_TARGET|WEB_|FETCH)/.test(code)) return 'เปิดไม่ได้';
  if (code.endsWith('_UNAVAILABLE') || code.endsWith('_DISABLED')) return 'ใช้ไม่ได้ตอนนี้';
  return 'ทำไม่สำเร็จ';
}
