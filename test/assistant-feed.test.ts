import test from 'node:test';
import assert from 'node:assert/strict';
import type { ActiveAssistantState, ActiveAssistantSuggestion } from '@step/harness-core/contracts';
import {
  briefChecklist,
  cardActions,
  cardWhy,
  feedOrder,
  headline,
  needsYou,
  urgentCount,
  whenParts,
  whenText,
} from '../web/src/assistant-feed.ts';

// 10:00 Bangkok time.
const now = Date.parse('2026-12-22T03:00:00Z');
const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const card = (id: string, extra: Partial<ActiveAssistantSuggestion> = {}): ActiveAssistantSuggestion => ({
  id,
  kind: 'email-reply',
  events: [],
  ...extra,
});
const meeting = (minutes: number) => [
  { title: 'ประชุมทดสอบ', start: at(minutes), end: at(minutes + 60), allDay: false },
];

test('urgent cards come first, then what is coming up soonest', () => {
  const items = [
    card('mail', { meta: { receivedAt: at(-30) } }),
    card('later', { kind: 'meeting-prep', events: meeting(120) }),
    card('soon', { kind: 'meeting-prep', events: meeting(20) }),
    card('urgent', { priority: 'high', meta: { receivedAt: at(-60) } }),
  ];
  assert.deepEqual(
    feedOrder(items, now).map((item) => item.id),
    ['urgent', 'soon', 'later', 'mail'],
  );
});

test('equal cards keep the order they arrived in', () => {
  const items = [card('a'), card('b'), card('c')];
  assert.deepEqual(
    feedOrder(items, now).map((item) => item.id),
    ['a', 'b', 'c'],
  );
});

test('the count shows only what needs the person now', () => {
  const state = {
    enabled: true,
    inQuietHours: false,
    suggestions: [card('a', { priority: 'high' }), card('b', { status: 'needs_review' }), card('c')],
  } as unknown as ActiveAssistantState;
  assert.equal(needsYou(state), 2);
  assert.equal(needsYou({ ...state, inQuietHours: true }), 0);
  assert.equal(needsYou({ ...state, enabled: false }), 0, 'paused: only Workspace cards count');
  assert.equal(needsYou(undefined), 0);
});

test('one main button; the request-to-edit goes to the menu', () => {
  const both = cardActions(
    card('a', {
      actions: [
        { label: 'ช่วยพิจารณาและร่างคำตอบ', prompt: 'run', autoSubmit: true },
        { label: 'แก้คำขอก่อนส่ง', prompt: 'edit' },
      ],
    } as Partial<ActiveAssistantSuggestion>),
    'fallback',
  );
  assert.deepEqual(both.primary, { label: 'ช่วยพิจารณาและร่างคำตอบ', prompt: 'run', run: true });
  assert.equal(both.edit?.prompt, 'edit');
  const none = cardActions(card('b'), 'fallback');
  assert.deepEqual(none.primary, { label: 'ร่างคำขอให้ช่วยต่อ', prompt: 'fallback', run: false });
  assert.equal(none.edit, undefined);
});

test('short when text', () => {
  assert.equal(whenText(card('a', { kind: 'meeting-prep', events: meeting(25) }), now), 'อีก 25 นาที');
  assert.equal(whenText(card('b', { kind: 'task-due', meta: { dueAt: at(-120) } }), now), 'เลยกำหนด');
  assert.equal(whenText(card('c', { kind: 'meeting-prep', events: meeting(24 * 60) }), now), 'พรุ่งนี้');
  assert.equal(whenText(card('d'), now), '');
});

test('headline says how many things wait; the urgent count stands on its own', () => {
  assert.equal(headline([]), 'ไม่มีเรื่องค้าง');
  const items = [
    card('a', { title: 'ตอบอีเมลงบประมาณ' }),
    card('b', { priority: 'high', title: 'นัดซ้อน 14:00' }),
  ];
  assert.equal(headline(items), '2 เรื่องรอคุณ');
  assert.equal(urgentCount(items), 1);
});

test('a close meeting shows its clock time with the minutes left under it', () => {
  const parts = whenParts(card('a', { kind: 'meeting-prep', events: meeting(25) }), now);
  assert.match(parts.main, /^\d{2}:\d{2}$/);
  assert.equal(parts.sub, 'อีก 25 นาที');
  assert.deepEqual(whenParts(card('b', { kind: 'task-due', meta: { dueAt: at(-120) } }), now), {
    main: 'เลยกำหนด',
  });
});

test('the line under a title never repeats the time column or the brief', () => {
  const summary = 'อีก 25 นาที (09:30–10:30) · สถานที่: ห้อง 3 · เชื่อมโยงข้อมูลที่เกี่ยวข้อง 2 รายการ';
  assert.deepEqual(cardWhy(card('a', { summary })), [
    'สถานที่: ห้อง 3',
    'เชื่อมโยงข้อมูลที่เกี่ยวข้อง 2 รายการ',
  ]);
  const pack = {
    status: 'needs_review' as const,
    preparedAt: now.toString(),
    location: 'ห้อง 3',
    checklist: [],
  };
  assert.deepEqual(cardWhy(card('b', { summary, preparedPack: pack })), ['ห้อง 3']);
  assert.deepEqual(cardWhy(card('c', { meta: { from: 'pm@step.example' } })), ['จาก pm@step.example']);
});

test('brief checklist drops steps that only repeat the decision or preparation', () => {
  const pack = {
    status: 'needs_review' as const,
    preparedAt: now.toString(),
    decision: 'อนุมัติขอบเขตเฟส 1',
    preparation: 'ตารางราคากลาง',
    checklist: [
      'เตรียมข้อสรุป/การตัดสินใจ: อนุมัติขอบเขตเฟส 1',
      'ตรวจสิ่งที่ต้องเตรียมล่วงหน้า: ตารางราคากลาง',
      'อ่านอีเมลล่าสุดก่อนเข้าประชุม',
    ],
  };
  assert.deepEqual(briefChecklist(pack), ['อ่านอีเมลล่าสุดก่อนเข้าประชุม']);
});

test('an all-day STeP date says วันนี้, not a clock time', () => {
  const day = card('org', {
    kind: 'org-date',
    events: [
      {
        title: 'ปิดรับเบิก',
        start: '2026-12-21T17:00:00.000Z',
        end: '2026-12-22T17:00:00.000Z',
        allDay: true,
      },
    ],
  });
  assert.equal(whenText(day, now), 'วันนี้');
});

test('an email answered from its card goes last and leaves every count', () => {
  const done = { state: 'sent' as const, at: at(-1) };
  const items = [
    card('answered', { priority: 'high', status: 'needs_review', mail: done }),
    card('open', { meta: { receivedAt: at(-30) } }),
  ];
  assert.deepEqual(
    feedOrder(items, now).map((item) => item.id),
    ['open', 'answered'],
  );
  assert.equal(urgentCount(items), 0);
  assert.equal(headline(items), '1 เรื่องรอคุณ');
  assert.equal(headline([items[0]!]), 'ไม่มีเรื่องค้าง');
  assert.equal(needsYou({ enabled: true, suggestions: items } as ActiveAssistantState), 0);
});

test('a card answered a moment ago counts as answered while its undo is open', () => {
  const items = [card('follow', { kind: 'followup-due', priority: 'high' }), card('mail')];
  assert.deepEqual(
    feedOrder(items, now, 'follow').map((item) => item.id),
    ['mail', 'follow'],
  );
  assert.equal(urgentCount(items, 'follow'), 0);
  assert.equal(headline(items, 'follow'), '1 เรื่องรอคุณ');
  assert.equal(needsYou({ enabled: true, suggestions: items } as ActiveAssistantState, 'follow'), 0);
});
