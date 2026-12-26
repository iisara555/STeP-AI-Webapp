// One ordered feed for "ผู้ช่วยของฉัน": what to do first, the card's one main action, and a one-line headline.
// Pure functions so the order and wording are tested without a browser.
import type { HostQuestion } from './host.ts';
import type { ActiveAssistantState, ActiveAssistantSuggestion } from '@step/harness-core/contracts';

type Item = ActiveAssistantSuggestion;
type Kind = Item['kind'];

/** How many cards show before "อีก N เรื่อง". Three fit a phone screen without scrolling. */
export const FEED_VISIBLE = 3;

const KIND_RANK: Record<Kind, number> = {
  overlap: 0,
  'meeting-prep': 1,
  'followup-due': 2,
  'receipt-review': 3,
  invitation: 4,
  'email-reply': 5,
  'task-due': 6,
  'meeting-transcript': 7,
  'org-date': 8,
};

export const KIND_LABELS: Record<Kind, string> = {
  overlap: 'นัดซ้อนกัน',
  invitation: 'คำเชิญรอตอบ',
  'meeting-prep': 'เตรียมประชุม',
  'email-reply': 'อีเมลรอตอบ',
  'task-due': 'งานใกล้กำหนด',
  'meeting-transcript': 'ถอดเสียงเสร็จ',
  'receipt-review': 'ใบเสร็จต้องตรวจ',
  'followup-due': 'ครบกำหนดติดตาม',
  'org-date': 'ปฏิทิน STeP',
};

const parse = (value?: string) => {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
};

/** The moment the card is about: a meeting's start, a due date, or when it arrived. */
export function actBy(item: Item): number | undefined {
  const starts = item.events
    .map((event) => parse(event.start))
    .filter((ms): ms is number => ms !== undefined);
  if (starts.length) return Math.min(...starts);
  return parse(item.meta?.dueAt) ?? parse(item.meta?.receivedAt) ?? parse(item.createdAt);
}

/** A card the person already answered: an email replied from the card, or a yes-or-no still inside its undo. */
export function answered(item: Item, answeredId?: string): boolean {
  return Boolean(item.mail) || item.id === answeredId;
}

/**
 * Urgent first, then whatever comes soonest, then the kind order above. Stable for equal cards. A card the person
 * already answered (an email replied from the card) goes last, and leaves every count below.
 */
export function feedOrder(items: Item[], now: number, answeredId?: string): Item[] {
  const done = (item: Item) => answered(item, answeredId);
  const timeKey = (item: Item) => {
    const at = actBy(item);
    if (at === undefined) return Number.MAX_SAFE_INTEGER;
    // Something already past (an overdue task, an email that arrived) waits behind what is still coming up today.
    return at >= now ? at - now : Number.MAX_SAFE_INTEGER / 2 + (now - at);
  };
  return items
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        Number(done(a.item)) - Number(done(b.item)) ||
        Number(b.item.priority === 'high') - Number(a.item.priority === 'high') ||
        timeKey(a.item) - timeKey(b.item) ||
        KIND_RANK[a.item.kind] - KIND_RANK[b.item.kind] ||
        a.index - b.index,
    )
    .map(({ item }) => item);
}

/** Cards that need the person now: urgent ones and work prepared for their review. Used for the mascot's number. */
export function needsYou(state: ActiveAssistantState | undefined, answeredId?: string): number {
  if (!state || state.inQuietHours) return 0;
  const items = state.enabled ? state.suggestions : state.suggestions.filter((s) => s.source === 'workspace');
  return items.filter(
    (s) => !answered(s, answeredId) && (s.priority === 'high' || s.status === 'needs_review'),
  ).length;
}

export type CardAction = { label: string; prompt: string; run: boolean };

/** One main button per card. A second way in (edit the request first) goes to the card's menu. */
export function cardActions(item: Item, fallback: string): { primary: CardAction; edit?: CardAction } {
  const runAction = item.actions?.find((a) => a.autoSubmit);
  const editAction = item.actions?.find((a) => !a.autoSubmit);
  if (runAction) {
    return {
      primary: { label: runAction.label, prompt: runAction.prompt, run: true },
      edit: {
        label: editAction?.label ?? 'ร่างคำขอให้ช่วยต่อ',
        prompt: editAction?.prompt ?? fallback,
        run: false,
      },
    };
  }
  if (editAction) return { primary: { label: editAction.label, prompt: editAction.prompt, run: false } };
  return { primary: { label: 'ร่างคำขอให้ช่วยต่อ', prompt: fallback, run: false } };
}

const clock = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  hour: '2-digit',
  minute: '2-digit',
});
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' });
const shortDay = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  day: 'numeric',
  month: 'short',
});

/** A short "when" for the card's top line: "อีก 25 นาที", "14:05", "พรุ่งนี้", "เลยกำหนด". */
export function whenText(item: Item, now: number): string {
  const at = actBy(item);
  if (at === undefined) return '';
  const minutes = Math.round((at - now) / 60_000);
  const isDue = item.kind === 'task-due' || item.kind === 'followup-due';
  if (minutes < 0 && isDue) return 'เลยกำหนด';
  const allDay = item.events.length > 0 && item.events.every((event) => event.allDay);
  if (minutes > 0 && minutes <= 90 && item.events.length && !allDay) return `อีก ${minutes} นาที`;
  if (dayKey.format(at) === dayKey.format(now)) return allDay ? 'วันนี้' : clock.format(at);
  if (dayKey.format(at) === dayKey.format(now + 86_400_000)) return 'พรุ่งนี้';
  return shortDay.format(at);
}

/** The card's time column: the clock time big, and "อีก 25 นาที" under it when the meeting is close. */
export function whenParts(item: Item, now: number): { main: string; sub?: string } {
  const text = whenText(item, now);
  const at = actBy(item);
  if (at !== undefined && text.startsWith('อีก ')) return { main: clock.format(at), sub: text };
  return { main: text };
}

/** Summary parts the time column already says, so the card does not say them twice. */
const SAYS_WHEN = /^(อีก \d+ นาที|กำลังประชุม)/;

/** The one quiet line under a card's title. A meeting brief shows only where; time lives in the time column. */
export function cardWhy(item: Item): string[] {
  const pack = item.preparedPack;
  if (pack) return pack.location ? [pack.location] : [];
  // Server summaries join their parts with " · "; the card shows them as spaced parts instead.
  const summary = (item.summary ?? '')
    .split(' · ')
    .map((part) => part.trim())
    .filter((part) => part && !SAYS_WHEN.test(part));
  if (summary.length) return summary;
  const titles = item.events.map((event) => event.title).filter(Boolean);
  if (titles.length) return titles;
  return item.meta?.from ? [`จาก ${item.meta.from}`] : [];
}

/** Checklist steps that only repeat the brief's decision or preparation line are left out. */
export function briefChecklist(pack: NonNullable<Item['preparedPack']>): string[] {
  const repeats = [pack.decision, pack.preparation].filter((text): text is string => Boolean(text));
  return pack.checklist.filter((step) => !repeats.some((text) => step.includes(text)));
}

/** The status beside the mascot: how many things wait, nothing more. The first card already names what. */
export function headline(items: Item[], answeredId?: string): string {
  const waiting = items.filter((item) => !answered(item, answeredId)).length;
  return waiting ? `${waiting} เรื่องรอคุณ` : 'ไม่มีเรื่องค้าง';
}

/** Urgent cards, shown as a red count beside the headline. */
export function urgentCount(items: Item[], answeredId?: string): number {
  return items.filter((item) => !answered(item, answeredId) && item.priority === 'high').length;
}

/** An AI question the start page can answer in place: two or three short choices. Longer ones open the task. */
export function quickAnswers(question: HostQuestion | undefined): string[] {
  const options = question?.options ?? [];
  return options.length >= 2 && options.length <= 3 && options.every((o) => o.trim() && o.length <= 30)
    ? options
    : [];
}

/** The two answers a card offers, or none: a follow-up (done, or one more day) and, with the grant, an invitation. */
export function cardAnswers(item: Item, rsvp: boolean | undefined) {
  if (item.kind === 'followup-due')
    return { ask: 'ได้คำตอบแล้วหรือยัง', yes: 'ได้แล้ว', no: 'ติดตามอีก 1 วัน' };
  if (item.kind === 'invitation' && rsvp && item.events.length === 1)
    return { ask: '', yes: 'ตอบรับ', no: 'ไม่สะดวก' };
  return undefined;
}
