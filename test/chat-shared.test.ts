import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ChatMessage, Run } from '../packages/harness-core/src/contracts.ts';
import {
  savedAnswer,
  streamBatchMs,
  strings,
  titleFrom,
  trailingSkillToken,
} from '../web/src/chat-shared.ts';

test('the "/" Skill token is read only at the end of the composer text', () => {
  assert.deepEqual(trailingSkillToken('/'), { query: '', start: 0 });
  assert.deepEqual(trailingSkillToken('ช่วยร่าง /หนังสือ'), { query: 'หนังสือ', start: 9 });
  assert.equal(trailingSkillToken('ช่วยร่าง /หนังสือ ต่อ'), undefined);
  assert.equal(trailingSkillToken('a/b'), undefined);
});

test('a new task is named from the first line of its request, at most 60 characters', () => {
  assert.equal(titleFrom('  สรุปประชุม\nรายละเอียด'), 'สรุปประชุม');
  assert.equal(titleFrom(''), 'งานใหม่');
  const long = titleFrom('ก'.repeat(80));
  assert.equal(long.length, 58);
  assert.ok(long.endsWith('…'));
});

test('a long streamed answer waits longer between draws, from 80 ms up to 320 ms', () => {
  assert.equal(streamBatchMs(0), 80);
  assert.equal(streamBatchMs(5_000), 180);
  assert.equal(streamBatchMs(50_000), 320);
  assert.deepEqual(strings(['a', 1]), ['a', '1']);
  assert.deepEqual(strings('a'), []);
});

test('the run answer counts as saved only when the last message is an answer written after the run began', () => {
  const run = { created_at: '2027-01-01T08:00:00Z' } as Run;
  const answer = (at: string) => ({ role: 'assistant', body: 'คำตอบ', created_at: at }) as ChatMessage;
  assert.equal(savedAnswer([answer('2027-01-01T08:00:05Z')], run), 'คำตอบ');
  assert.equal(savedAnswer([answer('2027-01-01T07:59:00Z')], run), undefined);
  assert.equal(savedAnswer([{ ...answer('2027-01-01T08:00:05Z'), role: 'user' }], run), undefined);
  assert.equal(savedAnswer([], run), undefined);
});

test('Chat.tsx still offers the types and helpers other views import from it', () => {
  const chat = readFileSync('web/src/Chat.tsx', 'utf8');
  assert.match(
    chat,
    /export type \{ ChatSessionRead, PreparedAttachment, PreparedText \} from '\.\/chat-shared\.ts';/,
  );
  assert.match(chat, /<DraftPane\b/);
});
