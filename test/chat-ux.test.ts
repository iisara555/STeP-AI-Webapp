import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendActivityStep,
  formatStepDuration,
  MAX_ACTIVITY_STEPS,
  resolvePendingFollowUp,
  stepDurations,
  userMessageCopyText,
} from '../web/src/chat-activity.ts';

test('appendActivityStep skips empty and consecutive duplicates and caps length', () => {
  let steps = appendActivityStep([], '   ', 1000);
  assert.equal(steps.length, 0);

  steps = appendActivityStep(steps, 'กำลังค้นหาข้อมูล', 1000);
  steps = appendActivityStep(steps, 'กำลังค้นหาข้อมูล', 2000);
  assert.deepEqual(steps, [{ label: 'กำลังค้นหาข้อมูล', at: 1000 }]);

  steps = appendActivityStep(steps, 'กำลังร่างคำตอบ', 3500);
  steps = appendActivityStep(steps, 'กำลังค้นหาข้อมูล', 5000);
  assert.equal(steps.length, 3);

  for (let i = 0; i < MAX_ACTIVITY_STEPS + 10; i++) {
    steps = appendActivityStep(steps, `ขั้นตอนที่ ${i}`, 6000 + i * 100);
  }
  assert.equal(steps.length, MAX_ACTIVITY_STEPS);
  assert.equal(steps.at(-1)?.label, `ขั้นตอนที่ ${MAX_ACTIVITY_STEPS + 9}`);
});

test('formatStepDuration and stepDurations compute Thai step durations safely', () => {
  assert.equal(formatStepDuration(-100), '<1 วิ');
  assert.equal(formatStepDuration(400), '<1 วิ');
  assert.equal(formatStepDuration(12_400), '12 วิ');
  assert.equal(formatStepDuration(65_000), '1:05');

  const durations = stepDurations(
    [
      { label: 'step-1', at: 1000 },
      { label: 'step-2', at: 3500 },
      { label: 'step-3', at: 7000 },
    ],
    9500,
  );
  assert.deepEqual(durations, [2500, 3500, 2500]);
  assert.deepEqual(stepDurations([{ label: 'late', at: 5000 }], 4000), [0]);
});

test('userMessageCopyText strips embedded workspace image tags while preserving user text', () => {
  assert.equal(userMessageCopyText('ช่วยสรุปรายงานให้หน่อย'), 'ช่วยสรุปรายงานให้หน่อย');
  assert.equal(
    userMessageCopyText('ตรวจรูปนี้ให้ที ![ใบเสร็จ](step-file://sample-receipt.png)'),
    'ตรวจรูปนี้ให้ที',
  );
  assert.equal(
    userMessageCopyText('![ใบเสร็จ](step-file://sample-receipt.png)'),
    '![ใบเสร็จ](step-file://sample-receipt.png)',
  );
  assert.equal(userMessageCopyText('อ่านไฟล์นี้\n\nไฟล์แนบ: sample-receipt.png'), 'อ่านไฟล์นี้');
});

test('resolvePendingFollowUp fires interrupt on any settled run and queued only on completed', () => {
  assert.equal(
    resolvePendingFollowUp({ runStatus: 'running', interruptText: 'แทรก', queuedText: 'คิว' }),
    null,
  );
  assert.deepEqual(
    resolvePendingFollowUp({ runStatus: 'cancelled', interruptText: 'แทรกทันที', queuedText: 'คิว' }),
    { kind: 'interrupt', text: 'แทรกทันที' },
  );
  assert.deepEqual(
    resolvePendingFollowUp({ runStatus: 'completed', interruptText: 'แทรกทันที', queuedText: 'คิว' }),
    { kind: 'interrupt', text: 'แทรกทันที' },
  );
  assert.deepEqual(resolvePendingFollowUp({ runStatus: 'completed', queuedText: 'คำสั่งถัดไป' }), {
    kind: 'queued',
    text: 'คำสั่งถัดไป',
  });
  assert.equal(resolvePendingFollowUp({ runStatus: 'failed', queuedText: 'คำสั่งถัดไป' }), null);
  assert.equal(resolvePendingFollowUp({ runStatus: 'cancelled', queuedText: 'คำสั่งถัดไป' }), null);
});
