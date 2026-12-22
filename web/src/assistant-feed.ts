// One ordered feed for "ผู้ช่วยของฉัน": what to do first, the card's one main action, and a one-line headline.
// Pure functions so the order and wording are tested without a browser.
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

/** Urgent first, then whatever comes soonest, then the kind order above. Stable for equal cards. */
export function feedOrder(items: Item[], now: number): Item[] {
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
        Number(b.item.priority === 'high') - Number(a.item.priority === 'high') ||
        timeKey(a.item) - timeKey(b.item) ||
        KIND_RANK[a.item.kind] - KIND_RANK[b.item.kind] ||
        a.index - b.index,
    )
    .map(({ item }) => item);
}

/** Cards that need the person now: urgent ones and work prepared for their review. Used for the mascot's number. */
export function needsYou(state: ActiveAssistantState | undefined): number {
  if (!state || state.inQuietHours) return 0;
  const items = state.enabled ? state.suggestions : state.suggestions.filter((s) => s.source === 'workspace');
  return items.filter((s) => s.priority === 'high' || s.status === 'needs_review').length;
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

const words = new Intl.Segmenter('th', { granularity: 'word' });

/** Cuts at a word (Thai has no spaces), never inside one or between a letter and its marks. */
function shorten(text: string, max: number) {
  if (text.length <= max) return text;
  let out = '';
  for (const { segment } of words.segment(text)) {
    if ((out + segment).length > max - 1) break;
    out += segment;
  }
  return (out.trimEnd() || text.slice(0, max - 1)) + '…';
}

/** The one sentence under the mascot: what to start with, or that nothing is waiting. */
export function headline(items: Item[], now: number): string {
  const ordered = feedOrder(items, now);
  const first = ordered[0];
  if (!first) return 'ไม่มีเรื่องค้าง';
  // Short enough for one line beside the mascot on a phone; the card itself has the full title.
  const full = first.title || KIND_LABELS[first.kind];
  const title = shorten(full, 32);
  const rest = ordered.length - 1;
  return `เริ่มที่ ${title}${rest > 0 ? ` · อีก ${rest} เรื่อง` : ''}`;
}
