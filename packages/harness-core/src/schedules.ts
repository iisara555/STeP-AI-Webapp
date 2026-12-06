// Scheduled tasks, as STeP Desktop v0.6.47 keeps them (harness/desktop/electron/cron-schedule.ts and
// desktop/src/schedules.ts, copied so the web needs none of Desktop's host code): five-field cron in UTC, which
// staff pick as a local time and days. server/test/gateway-schedules.test.ts checks the copy against the pinned engine.
function field(raw: string, min: number, max: number) {
  const values = new Set<number>();
  for (const part of raw.split(',')) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) throw new Error('CRON_INVALID');
    const step = Number(match[2] || 1),
      range = match[1] === '*' ? [min, max] : match[1].split('-').map(Number);
    const start = range[0],
      end = range[1] ?? (match[2] ? max : start);
    if (start < min || end > max || start > end || step < 1 || step > max + 1)
      throw new Error('CRON_INVALID');
    for (let n = start; n <= end; n += step) values.add(n);
  }
  return values;
}

export function nextCron(schedule: string, now: number) {
  const parts = schedule.trim().split(/\s+/);
  if (parts.length !== 5 || schedule.length > 120) throw new Error('CRON_INVALID');
  const ranges = [
      [0, 59],
      [0, 23],
      [1, 31],
      [1, 12],
      [0, 6],
    ],
    sets = parts.map((p, i) => field(p, ...(ranges[i] as [number, number])));
  for (
    let at = Math.floor(now / 60_000) * 60_000 + 60_000, end = at + 370 * 86400_000;
    at < end;
    at += 60_000
  ) {
    const d = new Date(at),
      dom = sets[2].has(d.getUTCDate()),
      dow = sets[4].has(d.getUTCDay());
    const day = sets[2].size === 31 ? dow : sets[4].size === 7 ? dom : dom || dow;
    if (
      sets[0].has(d.getUTCMinutes()) &&
      sets[1].has(d.getUTCHours()) &&
      sets[3].has(d.getUTCMonth() + 1) &&
      day
    )
      return at;
  }
  throw new Error('CRON_INVALID');
}

export type Repeat = 'daily' | 'weekdays' | 'days' | 'hourly';
export type ScheduleChoice = { repeat: Repeat; time: string; days: number[] };

/** Sunday first, as cron and Date.getDay() count them. */
export const DAY_LABELS = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
export const REPEAT_LABELS: Record<Repeat, string> = {
  weekdays: 'วันทำงาน (จ.–ศ.)',
  daily: 'ทุกวัน',
  days: 'เลือกวันเอง',
  hourly: 'ทุกชั่วโมง',
};
const WEEKDAYS = [1, 2, 3, 4, 5];

const pad = (n: number) => String(n).padStart(2, '0');
const sorted = (days: number[]) => [...new Set(days)].sort((a, b) => a - b);

/** Minutes between UTC and local time at a given moment (positive east of Greenwich, +420 for Thailand). */
const offsetMinutes = (at: Date) => -at.getTimezoneOffset();

/** The employee's local choice as UTC cron. A local time that falls on the previous or next UTC day moves the days too. */
export function toCron(choice: ScheduleChoice, now = new Date()): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(choice.time);
  if (!match) throw new Error('INVALID_TIME');
  const hour = Number(match[1]),
    minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new Error('INVALID_TIME');
  if (choice.repeat === 'hourly') {
    const utcMinute = (((minute - offsetMinutes(now)) % 60) + 60) % 60;
    return `${utcMinute} * * * *`;
  }
  const local = hour * 60 + minute - offsetMinutes(now),
    shift = Math.floor(local / 1440),
    utc = ((local % 1440) + 1440) % 1440;
  const days = choice.repeat === 'daily' ? [] : choice.repeat === 'weekdays' ? WEEKDAYS : sorted(choice.days);
  if (choice.repeat === 'days' && !days.length) throw new Error('NO_DAYS');
  const dow = days.length ? sorted(days.map((d) => (((d + shift) % 7) + 7) % 7)).join(',') : '*';
  return `${utc % 60} ${Math.floor(utc / 60)} * * ${dow}`;
}

export function previewSchedule(choice: ScheduleChoice, now = Date.now()) {
  const schedule = toCron(choice, new Date(now));
  return { schedule, nextAt: nextCron(schedule, now) };
}

const parseDays = (field: string) => {
  const days = new Set<number>();
  for (const part of field.split(',')) {
    const range = /^(\d)(?:-(\d))?$/.exec(part);
    if (!range) return null;
    for (let d = Number(range[1]); d <= Number(range[2] ?? range[1]); d++) days.add(d % 7);
  }
  return [...days];
};

/** Reads cron this page wrote (or the old presets) back into a local choice; anything else returns null. */
export function fromCron(cron: string, now = new Date()): ScheduleChoice | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5 || parts[2] !== '*' || parts[3] !== '*' || !/^\d{1,2}$/.test(parts[0])) return null;
  const minute = Number(parts[0]);
  if (parts[1] === '*' && parts[4] === '*') {
    const local = (((minute + offsetMinutes(now)) % 60) + 60) % 60;
    return { repeat: 'hourly', time: `00:${pad(local)}`, days: [] };
  }
  if (!/^\d{1,2}$/.test(parts[1])) return null;
  const utc = Number(parts[1]) * 60 + minute + offsetMinutes(now),
    shift = Math.floor(utc / 1440),
    local = ((utc % 1440) + 1440) % 1440;
  const time = `${pad(Math.floor(local / 60))}:${pad(local % 60)}`;
  if (parts[4] === '*') return { repeat: 'daily', time, days: [] };
  const days = parseDays(parts[4]);
  if (!days) return null;
  const localDays = sorted(days.map((d) => (((d + shift) % 7) + 7) % 7));
  if (localDays.join(',') === WEEKDAYS.join(',')) return { repeat: 'weekdays', time, days: [] };
  return { repeat: 'days', time, days: localDays };
}

/** Thai words for a schedule, such as "วันทำงาน (จ.–ศ.) เวลา 08:30 น." */
export function describeSchedule(cron: string, now = new Date()) {
  const choice = fromCron(cron, now);
  if (!choice) return { text: 'ตารางที่ผู้ดูแลกำหนด', args: [] as string[] };
  if (choice.repeat === 'hourly') return { text: 'ทุกชั่วโมง นาทีที่ {0}', args: [choice.time.slice(3)] };
  if (choice.repeat === 'days')
    return {
      text: 'ทุก {0} เวลา {1} น.',
      args: [choice.days.map((d) => DAY_LABELS[d]).join(' '), choice.time],
    };
  return {
    text: choice.repeat === 'daily' ? 'ทุกวัน เวลา {0} น.' : 'วันทำงาน (จ.–ศ.) เวลา {0} น.',
    args: [choice.time],
  };
}

export type ScheduleTemplate = {
  id: string;
  name: string;
  query: string;
  choice: ScheduleChoice;
  note: string;
};

/** Ready-made tasks. Each works from organization documents and the employee's own notes, not from their accounts. */
export const SCHEDULE_TEMPLATES: ScheduleTemplate[] = [
  {
    id: 'weekly-summary',
    name: 'สรุปงานประจำสัปดาห์',
    query:
      'ร่างสรุปงานประจำสัปดาห์ของฉันเป็นหัวข้อ: งานที่เสร็จแล้ว งานที่ยังค้าง ปัญหาที่ต้องให้หัวหน้าช่วย และสิ่งที่จะทำสัปดาห์หน้า ใส่ [รอยืนยัน] ในส่วนที่ฉันต้องเติมเอง',
    choice: { repeat: 'days', time: '16:00', days: [5] },
    note: 'ทุกวันศุกร์ 16:00 น. ได้ร่างสรุปให้เติมและส่งหัวหน้า',
  },
  {
    id: 'weekly-agenda',
    name: 'ร่างวาระประชุมประจำสัปดาห์',
    query:
      'ร่างวาระการประชุมประจำสัปดาห์ของทีมตามรูปแบบรายงานการประชุมขององค์กร มีเรื่องแจ้งเพื่อทราบ เรื่องสืบเนื่อง เรื่องเพื่อพิจารณา และเรื่องอื่น ๆ ใส่ [รอยืนยัน] ในรายละเอียดที่ยังไม่รู้',
    choice: { repeat: 'days', time: '08:30', days: [1] },
    note: 'ทุกวันจันทร์ 08:30 น. ได้ร่างวาระพร้อมแก้ก่อนประชุม',
  },
  {
    id: 'afp-checklist',
    name: 'รายการตรวจก่อนส่งเบิก AFP',
    query:
      'สรุปขั้นตอนและระยะเวลาส่งเอกสารการเงิน AFP เช่น ยืมเงิน เคลียร์เงิน และส่งเบิก จากระเบียบการเงินขององค์กร เป็นเช็กลิสต์สั้น ๆ พร้อมระบุชื่อเอกสารอ้างอิง',
    choice: { repeat: 'days', time: '09:00', days: [1] },
    note: 'ทุกวันจันทร์ 09:00 น. ทบทวนก่อนเริ่มรอบเบิก',
  },
];
