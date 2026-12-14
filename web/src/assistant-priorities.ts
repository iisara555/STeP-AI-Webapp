import type { ActiveAssistantBrief as Brief } from '@step/harness-core/contracts';
const zone = 'Asia/Bangkok';
const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
export const localTime = (ms: number) => clock.format(ms);

type Slot = Brief['meetingsToday'][number];
type Mail = Brief['unreadImportantEmails'][number];
type Task = Brief['dueTasks'][number];

export type Priority =
  | { source: 'calendar'; rank: number; meeting: Slot; conflict?: Slot; minutes: number }
  | { source: 'tasks'; rank: number; task: Task; due: 'late' | 'today' | 'later' | 'unknown' }
  | { source: 'gmail'; rank: number; mail: Mail; urgent: boolean };

export function currentBrief(brief: Brief, now: number) {
  const generated = Date.parse(brief.generatedAt);
  return Number.isFinite(generated) && day.format(generated) === day.format(now);
}

// Only today's authorized snapshot is used. Never open a message or an invitation in the background.
export function priorities(brief: Brief, now: number) {
  const rows: Priority[] = [];
  if (!currentBrief(brief, now)) return rows;
  const meetings = brief.sourcesUsed.includes('calendar')
    ? brief.meetingsToday
        .filter((m) => Date.parse(m.end) > now && Date.parse(m.end) > Date.parse(m.start))
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    : [];
  for (const meeting of meetings) {
    const start = Date.parse(meeting.start);
    const minutes = Math.ceil((start - now) / 60000);
    const conflict = !meeting.allDay
      ? meetings.find(
          (m) =>
            m !== meeting &&
            !m.allDay &&
            Date.parse(m.start) < Date.parse(meeting.end) &&
            Date.parse(m.end) > start,
        )
      : undefined;
    // Imminent meetings take precedence over overdue work. All-day events have no countdown.
    const rank = meeting.allDay ? 8 : minutes <= 30 ? 0 : conflict || meeting.waiting ? 2 : 5;
    rows.push({ source: 'calendar', rank, meeting, minutes, conflict });
  }
  const tasks = brief.sourcesUsed.includes('tasks') ? [...brief.dueTasks] : [];
  const deadline = (task: Task) => {
    const value = Date.parse(task.due ?? '');
    return Number.isFinite(value) ? value : Infinity;
  };
  for (const task of tasks.sort((a, b) => deadline(a) - deadline(b))) {
    const at = deadline(task);
    const date = Number.isFinite(at) ? day.format(at) : '';
    const due =
      task.overdue || (date && date < day.format(now))
        ? 'late'
        : !date
          ? 'unknown'
          : date === day.format(now)
            ? 'today'
            : 'later';
    rows.push({
      source: 'tasks',
      task,
      due,
      rank: due === 'late' ? 1 : due === 'today' ? 4 : due === 'later' ? 6 : 9,
    });
  }
  if (brief.sourcesUsed.includes('gmail'))
    for (const mail of brief.unreadImportantEmails) {
      const urgent =
        !/ไม่(?:ต้อง)?(?:เร่ง)?ด่วน|\b(?:non[- ]?|not )urgent\b|no action required/i.test(mail.subject) &&
        /ด่วน|ขออนุมัติ|\burgent\b|action required/i.test(mail.subject);
      rows.push({ source: 'gmail', mail, urgent, rank: urgent ? 3 : 7 });
    }
  return rows.sort((a, b) => a.rank - b.rank);
}

// Surface one next step per source before listing additional items.
export function shortlist(rows: Priority[]) {
  const first: Priority[] = [];
  const rest: Priority[] = [];
  for (const row of rows) (first.some((item) => item.source === row.source) ? rest : first).push(row);
  return { first, rest };
}

// Only condense a recognized invitation in Bangkok time. Always retain the original message.
export function invitationSummary(subject: string, language = 'th-TH') {
  const match =
    /^Invitation:\s*(.+?)\s+@\s+(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), (\d{4}) (\d{1,2})(?::([0-5]\d))?([ap]m)\s*[-–]\s*(\d{1,2})(?::([0-5]\d))?([ap]m)\s*\(GMT\+7\)(?:\s+\([^()]*\))?$/i.exec(
      subject.trim(),
    );
  if (!match) return;
  const [, title, weekday, month, date, year, fromHour, fromMinute, fromPeriod, toHour, toMinute, toPeriod] =
    match;
  const monthIndex = 'jan feb mar apr may jun jul aug sep oct nov dec'
    .split(' ')
    .indexOf(month.toLowerCase());
  const when = new Date(Date.UTC(+year, monthIndex, +date));
  if (
    when.getUTCDate() !== +date ||
    when.getUTCMonth() !== monthIndex ||
    when.toUTCString().slice(0, 3).toLowerCase() !== weekday.toLowerCase()
  )
    return;
  const minutes = (hour: string, minute: string, period: string) =>
    +hour >= 1 && +hour <= 12
      ? ((+hour % 12) + (period.toLowerCase() === 'pm' ? 12 : 0)) * 60 + Number(minute || 0)
      : NaN;
  const start = minutes(fromHour, fromMinute, fromPeriod),
    end = minutes(toHour, toMinute, toPeriod);
  if (!(end > start)) return;
  const time = (n: number) =>
    String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  const dayLabel = new Intl.DateTimeFormat(language, {
    timeZone: zone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(when);
  return { title, when: dayLabel + ' · ' + time(start) + '–' + time(end) };
}

// Extract a short request from an authorized excerpt, without converting it to an instruction.
export function mailRequest(snippet: string) {
  const parts = snippet.split(/[\n!?。]|\s{2,}/);
  const request = parts
    .map((part) => part.trim())
    .find((part) => /^(?:ขอให้|รบกวน|กรุณา|โปรด|ขอความกรุณา|please\b|could you\b)/i.test(part));
  return request && request.length <= 105 && !/https?:\/\//i.test(request) ? request : undefined;
}
