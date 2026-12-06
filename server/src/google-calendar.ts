import type { GoogleReader } from './google-tool.ts';

const DAY = 86_400_000;
const THAI_OFFSET = 7 * 3_600_000;
const MAX_OVERVIEW_DAYS = 93;
const MAX_PAGES = 16;
const MAX_READ_MS = 20_000;
/** Google tool results in Desktop's loop display the first 12,000 characters. Leave room for coverage and tokens. */
const EVENT_CHARS = 9_000;

export const CALENDAR_PAGE_SETTINGS = {
  overview: { size: '250', fields: 'nextPageToken,items(id,status,start(date,dateTime),end(date,dateTime))' },
  events: {
    size: '8',
    fields:
      'nextPageToken,items(id,status,summary,start(date,dateTime),end(date,dateTime),location,htmlLink)',
  },
} as const;

type EventTime = { dateTime?: unknown; date?: unknown };
type CalendarEvent = {
  id?: unknown;
  status?: unknown;
  summary?: unknown;
  start?: EventTime;
  end?: EventTime;
  location?: unknown;
  htmlLink?: unknown;
};
type CalendarPage = { items?: CalendarEvent[]; nextPageToken?: string };

const thaiDayNumber = (instant: number) => Math.floor((instant + THAI_OFFSET) / DAY);
const dayLabel = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const timeValue = (time: EventTime | undefined) =>
  typeof time?.dateTime === 'string' ? time.dateTime : typeof time?.date === 'string' ? time.date : undefined;
const eventTime = (time: EventTime | undefined) => {
  const value = timeValue(time);
  return value ? Date.parse(value.length === 10 ? value + 'T00:00:00+07:00' : value) : Number.NaN;
};
const clean = (value: unknown, limit: number) =>
  typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .trim()
        .slice(0, limit)
    : undefined;

function compactEvent(event: CalendarEvent) {
  const start = timeValue(event.start);
  const end = timeValue(event.end);
  const link = clean(event.htmlLink, 181);
  return {
    id: clean(event.id, 120),
    summary: clean(event.summary, 180),
    start,
    end,
    location: clean(event.location, 80),
    status: event.status === 'tentative' ? 'tentative' : undefined,
    htmlLink:
      link && link.length <= 180 && link.startsWith('https://www.google.com/calendar/') ? link : undefined,
  };
}

/** Thai calendar dates, clamping the day if the destination month is shorter. */
export function threeMonthsAfter(today: string) {
  const date = new Date(today + 'T00:00:00Z');
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 3;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay))).toISOString().slice(0, 10);
}

/** Eagerly follows Google's pages using the same calendar and bounds. Wide requests get daily counts. */
export async function readCalendarEvents(
  read: GoogleReader,
  params: Record<string, unknown> | undefined,
  signal: AbortSignal,
) {
  const { view, pageToken, ...filters } = params ?? {};
  const { calendarId, timeMin, timeMax } = filters;
  if (
    typeof timeMin !== 'string' ||
    typeof timeMax !== 'string' ||
    (view !== undefined && view !== 'overview' && view !== 'events' && view !== 'details') ||
    (pageToken !== undefined && typeof pageToken !== 'string')
  )
    throw new Error('INVALID_GOOGLE_INPUT');
  const from = Date.parse(timeMin);
  const until = Date.parse(timeMax);
  if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from)
    throw new Error('INVALID_GOOGLE_INPUT');
  if (view === 'details') return read('calendar.events', { ...filters, ...(pageToken ? { pageToken } : {}) });

  const mode = view ?? (until - from > 7 * DAY ? 'overview' : 'events');
  if (mode === 'overview' && thaiDayNumber(until - 1) - thaiDayNumber(from) + 1 > MAX_OVERVIEW_DAYS)
    throw new Error('CALENDAR_RANGE_TOO_LONG');
  const counts = new Map<number, number>();
  if (mode === 'overview') {
    for (let day = thaiDayNumber(from); day <= thaiDayNumber(until - 1); day++) counts.set(day, 0);
  }
  const seenEvents = new Set<string>();
  const seenPages = new Set<string>();
  const reasons = new Set<string>();
  const items: ReturnType<typeof compactEvent>[] = [];
  let next = pageToken || undefined;
  let pages = 0;
  let totalEvents = 0;
  let chars = 0;
  const started = performance.now();
  do {
    signal.throwIfAborted();
    if (next) seenPages.add(next);
    const page = (await read('calendar.events', {
      ...filters,
      calendarShape: mode,
      ...(next ? { pageToken: next } : {}),
    })) as CalendarPage;
    signal.throwIfAborted();
    if (
      !page ||
      typeof page !== 'object' ||
      Array.isArray(page) ||
      (page.items !== undefined && !Array.isArray(page.items)) ||
      (page.nextPageToken !== undefined && typeof page.nextPageToken !== 'string')
    )
      throw new Error('GOOGLE_SERVICE_ERROR');
    const rows = (page.items ?? []).filter((row) => {
      if (!row || typeof row !== 'object') {
        reasons.add('INVALID_EVENT');
        return false;
      }
      if (row.status === 'cancelled') return false;
      if (typeof row.id !== 'string') return true;
      if (seenEvents.has(row.id)) return false;
      seenEvents.add(row.id);
      return true;
    });
    if (mode === 'events') {
      const compact = rows.map(compactEvent);
      const pageChars = JSON.stringify(compact).length;
      if (chars + pageChars > EVENT_CHARS) {
        if (!pages) throw new Error('GOOGLE_RESULT_TOO_LARGE');
        reasons.add('EVENT_OUTPUT_LIMIT');
        break; // The current token remains valid because this page was not added.
      }
      chars += pageChars;
      items.push(...compact);
    } else {
      for (const row of rows) {
        const start = eventTime(row.start);
        const end = eventTime(row.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
          reasons.add('EVENT_TIME_UNAVAILABLE');
          continue;
        }
        totalEvents++;
        const first = thaiDayNumber(Math.max(from, start));
        const last = thaiDayNumber(Math.min(until, Math.max(start + 1, end)) - 1);
        for (let day = first; day <= last; day++) {
          if (counts.has(day)) counts.set(day, counts.get(day)! + 1);
        }
      }
    }
    pages++;
    next = page.nextPageToken || undefined;
    if (next && seenPages.has(next)) {
      reasons.add('REPEATED_PAGE_TOKEN');
      next = undefined;
      break;
    }
    if (next && performance.now() - started >= MAX_READ_MS) {
      reasons.add('CALENDAR_READ_TIME_LIMIT');
      break;
    }
  } while (next && pages < MAX_PAGES);
  if (next) reasons.add('NEXT_PAGE_AVAILABLE');
  if (pageToken) reasons.add('STARTED_FROM_PAGE_TOKEN');
  const complete = reasons.size === 0;
  const endOfResults = !next && !reasons.has('REPEATED_PAGE_TOKEN');
  return {
    calendarId,
    timeMin,
    timeMax,
    view: mode,
    ...(next ? { nextPageToken: next } : {}),
    readCoverage: {
      complete,
      endOfResults,
      pages,
      reasons: [...reasons],
      guidance: next
        ? 'More results exist. Repeat the same calendar, bounds, query and view using nextPageToken as pageToken.'
        : complete
          ? 'All results in the requested interval were read.'
          : endOfResults && pageToken
            ? 'This continuation reaches the final page. Use earlier pages as well for the whole interval.'
            : 'This is partial coverage. Read a narrower interval if needed; do not infer an empty day.',
    },
    ...(mode === 'overview'
      ? {
          timeZone: 'Asia/Bangkok',
          totalEvents,
          days: Array.from(counts, ([day, events]) => ({ date: dayLabel(day), events })).filter(
            (day) => complete || day.events > 0,
          ),
        }
      : { items }),
  };
}
