import test from 'node:test';
import assert from 'node:assert/strict';
import type { ActiveAssistantSuggestion } from '@step/harness-core/contracts';
import { cardAnswers, quickAnswers } from '../web/src/assistant-feed.ts';

const item = (kind: ActiveAssistantSuggestion['kind'], events = 1): ActiveAssistantSuggestion => ({
  id: 'x',
  kind,
  events: Array.from({ length: events }, () => ({
    title: 'ประชุมทดสอบ',
    start: '2026-12-26T07:00:00Z',
    end: '2026-12-26T08:00:00Z',
    allDay: false,
  })),
});

test('only a follow-up, and an invitation with the Calendar grant, get two answers', () => {
  assert.deepEqual(cardAnswers(item('followup-due', 0), false), {
    ask: 'ได้คำตอบแล้วหรือยัง',
    yes: 'ได้แล้ว',
    no: 'ติดตามอีก 1 วัน',
  });
  assert.equal(cardAnswers(item('invitation'), false), undefined);
  assert.deepEqual(cardAnswers(item('invitation'), true), {
    ask: '',
    yes: 'ตอบรับ',
    no: 'ไม่สะดวก',
  });
  assert.equal(cardAnswers(item('overlap', 2), true), undefined);
  assert.equal(cardAnswers(item('task-due', 0), true), undefined);
});

test('the start page answers an AI question in place only for two or three short choices', () => {
  const q = (options: string[]) => ({ id: 'q', sessionId: 's', question: 'เบิกแบบไหน', options });
  assert.deepEqual(quickAnswers(q(['เหมาจ่าย', 'ตามจริง'])), ['เหมาจ่าย', 'ตามจริง']);
  assert.deepEqual(quickAnswers(q(['ก'])), []);
  assert.deepEqual(quickAnswers(q(['ก', 'ข', 'ค', 'ง'])), []);
  assert.deepEqual(
    quickAnswers(q(['สั้น', 'ตัวเลือกนี้ยาวเกินกว่าจะเป็นปุ่มเล็กบนหน้าเริ่มงานได้จริง'])),
    [],
  );
  assert.deepEqual(quickAnswers(undefined), []);
});
