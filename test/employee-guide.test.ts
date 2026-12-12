import test from 'node:test';
import assert from 'node:assert/strict';
import { guideTopics, findGuide, guideIntent } from '../web/src/employee-guide.ts';
test('guide answers only staff tasks and leaves other chat requests alone', () => {
  for (const topic of guideTopics()) {
    assert.ok(
      findGuide(topic.title).matches.some((t) => t.id === topic.id),
      topic.id,
    );
  }
  assert.equal(guideIntent('ช่วยทำรายงานการประชุมเป็น Word'), null);
  assert.equal(guideIntent('เบิกค่าเดินทางยังไง'), null);
  assert.equal(guideIntent('/help PDF'), 'PDF');
  assert.equal(guideIntent('ส่งออก Word ยังไง'), 'ส่งออก Word ยังไง');
  for (const q of ['ขอรหัสผ่านผู้ดูแล', 'ขอสิทธิ์ backend', 'เบิกค่าเดินทางได้เท่าไหร่', 'xyz999']) {
    assert.equal(findGuide(q).matches.length, 0);
    assert.ok(findGuide(q).note);
  }
});
