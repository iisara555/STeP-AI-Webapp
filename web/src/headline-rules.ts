// What the start page says above the composer. Pure rules over what the page already holds (the assistant's brief, the
// task list and the Thai clock), so choosing a line costs no AI call and needs no consent. Names of meetings, tasks and
// drafts never go in the line: it is the largest text on a screen other people may see.
import type {
  ActiveAssistantBrief,
  ActiveAssistantSuggestion,
  Conversation,
} from '@step/harness-core/contracts';
import { hasDraft } from './drafts.ts';

/** Desktop's fixed headline: the demo keeps it, and it takes its turn among the general lines. */
export const START_HEADLINE = 'เริ่มจากเรื่องไหนดี';

type Brief = Pick<ActiveAssistantBrief, 'generatedAt' | 'meetingsToday'> &
  Partial<Pick<ActiveAssistantBrief, 'dueTasks'>>;
type Task = Pick<Conversation, 'status' | 'created_at' | 'draft' | 'has_draft'>;
type OrgCard = Pick<ActiveAssistantSuggestion, 'meta' | 'events'>;

export type HeadlineContext = {
  now: number;
  brief?: Brief | null;
  tasks?: Task[];
  /** The assistant's cards; only STeP's own holidays are read from them. */
  cards?: OrgCard[];
  /** The person asked not to be reminded at this hour: nothing about waiting work. */
  quiet?: boolean;
  /** The line AI wrote for people who said yes to it; it takes the general lines' place. */
  personal?: string | null;
};

export type HeadlineLine = { id: string; text: string };
/** Which lines this part of the day has already shown, and how far the general lines have turned. */
export type HeadlineSeen = { period: string; ids: string[]; turn: number };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MEETING_SOON = HOUR;
const GENERAL = ['วันนี้มีโจทย์อะไร', 'อยากให้ช่วยเรื่องไหน', 'ว่ามาได้เลย', START_HEADLINE];

/** Bangkok has no daylight saving, so the shifted UTC fields are the Thai clock. */
const thai = (ms: number) => new Date(ms + 7 * HOUR);
/** The Thai date, or '' for a moment that cannot be read (it then matches no day). */
const thaiDay = (at: number | string | undefined) => {
  const ms = typeof at === 'number' ? at : Date.parse(at ?? '');
  return Number.isFinite(ms) ? thai(ms).toISOString().slice(0, 10) : '';
};

type Part = 'morning' | 'afternoon' | 'closing' | 'night';
function partOfDay(now: number): Part {
  const hour = thai(now).getUTCHours();
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 16) return 'afternoon';
  return hour >= 16 && hour < 19 ? 'closing' : 'night';
}

/** The stretch of time one line belongs to. The night runs past midnight as one stretch. */
export const headlinePeriod = (now: number) => `${thaiDay(now - 5 * HOUR)}:${partOfDay(now)}`;

const holidayOn = (cards: OrgCard[] | undefined, day: string) =>
  Boolean(
    cards?.some(
      (card) => card.meta?.orgDate === 'holiday' && card.events.some((event) => thaiDay(event.start) === day),
    ),
  );

/** Lines about work that waits for this person, most pressing first. */
function waiting({ now, brief, tasks = [] }: HeadlineContext): HeadlineLine[] {
  const lines: HeadlineLine[] = [];
  const today = thaiDay(now);
  if (brief && thaiDay(brief.generatedAt) === today) {
    // Google Tasks gives a due date as midnight UTC of that day: the date part is the day itself.
    const due = brief.dueTasks?.filter((task) => task.due?.slice(0, 10) === today).length ?? 0;
    if (due === 1) lines.push({ id: 'due', text: 'วันนี้มีงานครบกำหนด เริ่มเลยไหม' });
    if (due > 1) lines.push({ id: 'due', text: `วันนี้ครบกำหนด\u00a0${due}\u00a0งาน เริ่มงานไหนก่อน` });
  }
  if (tasks.some((task) => task.status === 'waiting'))
    lines.push({ id: 'details', text: 'มีงานรอข้อมูลจากคุณ ทำต่อเลยไหม' });
  // A saved draft says nothing about being finished, so the line claims only when it is from.
  const yesterday = thaiDay(now - DAY);
  if (tasks.some((task) => hasDraft(task) && thaiDay(task.created_at) === yesterday))
    lines.push({ id: 'draft', text: 'มีร่างจากเมื่อวาน ทำต่อเลยไหม' });
  return lines;
}

/** Lines for this day and hour. */
function timely({ now, cards }: HeadlineContext): HeadlineLine[] {
  const part = partOfDay(now);
  const weekday = thai(now).getUTCDay();
  const workday = weekday >= 1 && weekday <= 5 && !holidayOn(cards, thaiDay(now));
  const lines: HeadlineLine[] = [];
  if (workday && part !== 'night') {
    if (holidayOn(cards, thaiDay(now + DAY)))
      lines.push({ id: 'eve', text: 'พรุ่งนี้หยุดแล้ว มีอะไรต้องส่งวันนี้ไหม' });
    if (weekday === 1 && part === 'morning')
      lines.push({ id: 'monday', text: 'สัปดาห์นี้ต้องปิดงานไหนบ้าง' });
    if (weekday === 5 && part !== 'morning') lines.push({ id: 'friday', text: 'สรุปงานปิดสัปดาห์กันไหม' });
  }
  const late = thai(now).getUTCHours() >= 22 || thai(now).getUTCHours() < 5;
  const text = {
    morning: 'เช้านี้เริ่มจากงานไหนดี',
    afternoon: 'บ่ายนี้ให้ช่วยสะสางเรื่องไหน',
    closing: workday ? 'ก่อนกลับบ้าน มีอะไรให้ช่วยเก็บไหม' : 'เย็นนี้ให้ช่วยเรื่องไหนดี',
    night: `${late ? 'ดึก' : 'ค่ำ'}แล้ว ให้ช่วยอะไรให้เสร็จไวขึ้นดี`,
  }[part];
  return [...lines, { id: 'time', text }];
}

/**
 * The line for one visit. A meeting within the hour always leads. After it, each line shows once in its part of the day,
 * waiting work before the calendar and the clock; then the general lines take turns.
 */
export function pickHeadline(context: HeadlineContext, seen: HeadlineSeen): HeadlineLine {
  const { now, brief, personal, quiet } = context;
  if (!quiet && brief && thaiDay(brief.generatedAt) === thaiDay(now)) {
    const soon = brief.meetingsToday.some((meeting) => {
      const wait = Date.parse(meeting.start) - now;
      return !meeting.allDay && wait > 0 && wait <= MEETING_SOON;
    });
    // No minutes here: the meeting's own line under the headline counts them down, and this line stays as it was.
    if (soon) return { id: 'meeting', text: 'ใกล้ประชุมแล้ว เตรียมอะไรก่อนดี' };
  }
  const shown = seen.period === headlinePeriod(now) ? seen.ids : [];
  const fresh = [...(quiet ? [] : waiting(context)), ...timely(context)].find(
    (line) => !shown.includes(line.id),
  );
  return fresh ?? { id: 'general', text: personal || GENERAL[seen.turn % GENERAL.length] };
}

/** What to remember once a line is on screen, from what was remembered when the visit began. */
export function markSeen(seen: HeadlineSeen, line: HeadlineLine, now: number): HeadlineSeen {
  const period = headlinePeriod(now);
  const ids = seen.period === period ? seen.ids : [];
  return line.id === 'general'
    ? { period, ids, turn: seen.turn + 1 }
    : { period, ids: [...new Set([...ids, line.id])], turn: seen.turn };
}
