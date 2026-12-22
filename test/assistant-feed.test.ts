import test from 'node:test';
import assert from 'node:assert/strict';
import type { ActiveAssistantState, ActiveAssistantSuggestion } from '@step/harness-core/contracts';
import { cardActions, feedOrder, headline, needsYou, whenText } from '../web/src/assistant-feed.ts';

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

test('headline names the first thing and how many more', () => {
  assert.equal(headline([], now), 'ไม่มีเรื่องค้าง');
  assert.equal(
    headline(
      [card('a', { title: 'ตอบอีเมลงบประมาณ' }), card('b', { priority: 'high', title: 'นัดซ้อน 14:00' })],
      now,
    ),
    'เริ่มที่ นัดซ้อน 14:00 · อีก 1 เรื่อง',
  );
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

test('a long first title is cut so the headline fits beside the mascot', () => {
  const long = 'เตรียมประชุม: พิจารณาร่าง TOR อาคารนวัตกรรมและแผนงบประมาณปี 2570';
  assert.equal(headline([card('a', { title: long })], now), 'เริ่มที่ เตรียมประชุม: พิจารณาร่าง TOR…');
});
