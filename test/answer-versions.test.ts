import test from 'node:test';
import assert from 'node:assert/strict';
import { answerVersions, reviseRequest, reviseNote } from '../web/src/answer-versions.ts';

const u = (body: string) => ({ role: 'user', body });
const a = (body: string) => ({ role: 'assistant', body });

test('revise turns fold into the newest answer, oldest version first', () => {
  const messages = [
    u('สรุปรายงาน'),
    a('ฉบับแรก'),
    u(reviseRequest('ยาวไป', 'ฉบับแรก', true)),
    a('ฉบับสอง'),
    u(reviseRequest('ใช้ภาษาทางการ', 'ฉบับสอง', true)),
    a('ฉบับสาม'),
    u('คำถามต่อไป'),
    a('ตอบเรื่องอื่น'),
  ];
  const v = answerVersions(messages);
  assert.deepEqual([...v.hidden].sort(), [1, 2, 3, 4]);
  assert.deepEqual([...v.groups.entries()], [[5, [1, 3, 5]]]);
  assert.equal(v.notes.get(3), 'ยาวไป');
  assert.equal(v.notes.get(5), 'ใช้ภาษาทางการ');
});

test('a revise still waiting for its answer, or one that follows a question, folds nothing', () => {
  assert.equal(answerVersions([u('ถาม'), a('ตอบ'), u(reviseRequest('ยาวไป', 'ตอบ', true))]).hidden.size, 0);
  assert.equal(answerVersions([u('ถาม'), u(reviseRequest('ยาวไป', '', true)), a('ตอบ')]).hidden.size, 0);
});

test('the note is the first line of what was asked', () => {
  assert.equal(reviseNote(reviseRequest('ยาวไป', 'หัวข้อแรก\nเนื้อหา', false)), 'ยาวไป');
});
