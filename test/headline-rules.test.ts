import test from 'node:test';
import assert from 'node:assert/strict';
import {
  headlinePeriod,
  markSeen,
  pickHeadline,
  START_HEADLINE,
  type HeadlineContext,
  type HeadlineSeen,
} from '../web/src/headline-rules.ts';

const NONE: HeadlineSeen = { period: '', ids: [], turn: 0 };
const thai = (text: string) => Date.parse(text + '+07:00');
// 2026-12-23 is a Wednesday.
const WED = thai('2026-12-23T09:00');
const first = (context: HeadlineContext) => pickHeadline(context, NONE).text;
/** The lines of several visits in a row at the same moment. */
const visits = (context: HeadlineContext, count: number) => {
  let seen = NONE;
  return Array.from({ length: count }, () => {
    const line = pickHeadline(context, seen);
    seen = markSeen(seen, line, context.now);
    return line.text;
  });
};
const brief = (now: number, extra: Partial<NonNullable<HeadlineContext['brief']>> = {}) => ({
  generatedAt: new Date(now).toISOString(),
  meetingsToday: [],
  ...extra,
});
const meeting = (now: number, minutes: number, allDay = false) => ({
  title: 'ประชุมลับมาก',
  start: new Date(now + minutes * 60_000).toISOString(),
  end: new Date(now + (minutes + 60) * 60_000).toISOString(),
  allDay,
});
const holiday = (day: string) => ({
  meta: { orgDate: 'holiday' as const },
  events: [
    {
      title: 'วันหยุดทดสอบ',
      start: new Date(thai(day + 'T00:00')).toISOString(),
      end: new Date(thai(day + 'T23:59')).toISOString(),
      allDay: true,
    },
  ],
});

test('with nothing waiting, the line follows the Thai clock', () => {
  const at = (time: string) => first({ now: thai('2026-12-23T' + time) });
  assert.equal(at('05:00'), 'เช้านี้เริ่มจากงานไหนดี');
  assert.equal(at('11:59'), 'เช้านี้เริ่มจากงานไหนดี');
  assert.equal(at('12:00'), 'บ่ายนี้ให้ช่วยสะสางเรื่องไหน');
  assert.equal(at('16:00'), 'ก่อนกลับบ้าน มีอะไรให้ช่วยเก็บไหม');
  assert.equal(at('19:00'), 'ค่ำแล้ว ให้ช่วยอะไรให้เสร็จไวขึ้นดี');
  assert.equal(at('22:00'), 'ดึกแล้ว ให้ช่วยอะไรให้เสร็จไวขึ้นดี');
  assert.equal(at('04:59'), 'ดึกแล้ว ให้ช่วยอะไรให้เสร็จไวขึ้นดี');
});

test('Monday morning, Friday afternoon and the day before a holiday have their own line', () => {
  assert.equal(first({ now: thai('2026-12-21T09:00') }), 'สัปดาห์นี้ต้องปิดงานไหนบ้าง');
  assert.equal(first({ now: thai('2026-12-21T13:00') }), 'บ่ายนี้ให้ช่วยสะสางเรื่องไหน');
  assert.equal(first({ now: thai('2026-12-25T13:00') }), 'สรุปงานปิดสัปดาห์กันไหม');
  assert.equal(first({ now: thai('2026-12-25T09:00') }), 'เช้านี้เริ่มจากงานไหนดี');
  const cards = [holiday('2026-12-31')];
  assert.equal(first({ now: thai('2026-12-30T09:00'), cards }), 'พรุ่งนี้หยุดแล้ว มีอะไรต้องส่งวันนี้ไหม');
  assert.equal(first({ now: thai('2026-12-29T09:00'), cards }), 'เช้านี้เริ่มจากงานไหนดี');
});

test('days off do not talk about going home, closing the week or tomorrow off', () => {
  assert.equal(first({ now: thai('2026-12-26T17:00') }), 'เย็นนี้ให้ช่วยเรื่องไหนดี');
  const cards = [holiday('2026-12-25'), holiday('2026-12-26')];
  assert.equal(first({ now: thai('2026-12-25T17:00'), cards }), 'เย็นนี้ให้ช่วยเรื่องไหนดี');
});

test('a deadline or event of STeP is not a day off', () => {
  const [card] = [holiday('2026-12-24')];
  const cards = [{ ...card, meta: { orgDate: 'deadline' as const } }];
  assert.equal(first({ now: WED, cards }), 'เช้านี้เริ่มจากงานไหนดี');
});

test('a meeting within the hour leads on every visit and is never named', () => {
  const context = { now: WED, brief: brief(WED, { meetingsToday: [meeting(WED, 25)] }) };
  assert.deepEqual(visits(context, 3), Array(3).fill('ใกล้ประชุมแล้ว เตรียมอะไรก่อนดี'));
  for (const slot of [meeting(WED, 61), meeting(WED, 0), meeting(WED, -5), meeting(WED, 25, true)])
    assert.equal(
      first({ now: WED, brief: brief(WED, { meetingsToday: [slot] }) }),
      'เช้านี้เริ่มจากงานไหนดี',
    );
});

test('waiting work comes once each in its part of the day, then the clock, then the general lines in turn', () => {
  const context: HeadlineContext = {
    now: WED,
    brief: brief(WED, {
      dueTasks: [
        { id: 'a', title: 'ก', due: '2026-12-23T00:00:00.000Z', overdue: true },
        { id: 'b', title: 'ข', due: '2026-12-23T00:00:00.000Z' },
        { id: 'c', title: 'ค', due: '2026-12-24T00:00:00.000Z' },
      ],
    }),
    tasks: [
      { status: 'waiting', created_at: new Date(WED).toISOString(), draft: '' },
      { created_at: new Date(thai('2026-12-22T16:00')).toISOString(), draft: '', has_draft: true },
    ],
  };
  assert.deepEqual(visits(context, 9), [
    'วันนี้ครบกำหนด\u00a02\u00a0งาน เริ่มงานไหนก่อน',
    'มีงานรอข้อมูลจากคุณ ทำต่อเลยไหม',
    'มีร่างจากเมื่อวาน ทำต่อเลยไหม',
    'เช้านี้เริ่มจากงานไหนดี',
    'วันนี้มีโจทย์อะไร',
    'อยากให้ช่วยเรื่องไหน',
    'ว่ามาได้เลย',
    START_HEADLINE,
    'วันนี้มีโจทย์อะไร',
  ]);
  assert.equal(first({ ...context, quiet: true }), 'เช้านี้เริ่มจากงานไหนดี', 'quiet hours: no waiting work');
});

test("yesterday's brief and older drafts say nothing about today", () => {
  const old = thai('2026-12-22T09:00');
  const context: HeadlineContext = {
    now: WED,
    brief: brief(old, {
      meetingsToday: [meeting(WED, 25)],
      dueTasks: [{ id: 'a', title: 'ก', due: '2026-12-23T00:00:00.000Z' }],
    }),
    tasks: [
      { created_at: new Date(thai('2026-12-21T16:00')).toISOString(), draft: '', has_draft: true },
      { created_at: new Date(WED).toISOString(), draft: '', has_draft: true },
      { created_at: new Date(old).toISOString(), draft: '', has_draft: false },
    ],
  };
  assert.equal(first(context), 'เช้านี้เริ่มจากงานไหนดี');
});

test('dates that cannot be read match no day instead of breaking the page', () => {
  const context: HeadlineContext = {
    now: WED,
    brief: { generatedAt: '', meetingsToday: [] },
    tasks: [{ created_at: '', draft: 'ร่าง' }],
    cards: [{ ...holiday('2026-12-24'), events: [{ title: '', start: '?', end: '?', allDay: true }] }],
  };
  assert.equal(first(context), 'เช้านี้เริ่มจากงานไหนดี');
});

test('the AI line takes the general place only', () => {
  const personal = 'เล่าโจทย์วันนี้ให้ฟังหน่อย';
  assert.deepEqual(visits({ now: WED, personal }, 3), ['เช้านี้เริ่มจากงานไหนดี', personal, personal]);
});

test('a new part of the day starts over, and one night is one part across midnight', () => {
  const seen = markSeen(NONE, pickHeadline({ now: WED }, NONE), WED);
  assert.equal(pickHeadline({ now: WED }, seen).id, 'general');
  assert.equal(pickHeadline({ now: WED + 4 * 3_600_000 }, seen).text, 'บ่ายนี้ให้ช่วยสะสางเรื่องไหน');
  assert.equal(headlinePeriod(thai('2026-12-23T23:30')), headlinePeriod(thai('2026-12-24T01:00')));
  assert.notEqual(headlinePeriod(thai('2026-12-24T01:00')), headlinePeriod(thai('2026-12-24T06:00')));
});
