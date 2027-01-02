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

test('applyToolStep adds a call on start, ends it once, and ignores an end without a start', async () => {
  const { applyToolStep, toolFailed, toolFailure, doneLabel } = await import('../web/src/chat-activity.ts');
  let calls = applyToolStep(
    [],
    { id: 'a', phase: 'start', tool: 'web_search', label: 'กำลังค้นเว็บ', target: 'อัตราเบี้ยเลี้ยง' },
    1000,
  );
  assert.deepEqual(calls, [
    { id: 'a', tool: 'web_search', label: 'กำลังค้นเว็บ', target: 'อัตราเบี้ยเลี้ยง', at: 1000 },
  ]);
  // The same start again (a resent event) changes nothing.
  assert.equal(
    applyToolStep(calls, { id: 'a', phase: 'start', tool: 'web_search', label: 'x' }, 1500),
    calls,
  );
  // An end for a call this page never saw start is left out.
  assert.equal(
    applyToolStep(calls, { id: 'z', phase: 'end', tool: 'web_fetch', label: 'x', ok: false }, 1500),
    calls,
  );
  calls = applyToolStep(calls, { id: 'b', phase: 'start', tool: 'web_fetch', label: 'กำลังอ่านเว็บ' }, 2000);
  calls = applyToolStep(
    calls,
    { id: 'a', phase: 'end', tool: 'web_search', label: 'กำลังค้นเว็บ', ok: true },
    3000,
  );
  calls = applyToolStep(
    calls,
    { id: 'b', phase: 'end', tool: 'web_fetch', label: 'กำลังอ่านเว็บ', ok: false, code: 'WEB_READ_LIMIT' },
    4000,
  );
  assert.equal(calls[0].endAt, 3000);
  assert.equal(calls[0].ok, true);
  assert.equal(toolFailed(calls[0]), false);
  assert.equal(toolFailed(calls[1]), true);
  assert.equal(toolFailure(calls[1].code), 'ใช้ครบจำนวนครั้งของงานนี้แล้ว');
  // A second end keeps the first.
  assert.equal(
    applyToolStep(calls, { id: 'a', phase: 'end', tool: 'web_search', label: 'x', ok: false }, 5000),
    calls,
  );
  // A stopped call is not shown as an error.
  const stopped = applyToolStep(
    applyToolStep([], { id: 'c', phase: 'start', tool: 'files', label: 'กำลังอ่านไฟล์ใน Workspace' }, 1),
    { id: 'c', phase: 'end', tool: 'files', label: '', ok: false, code: 'CANCELLED' },
    2,
  );
  assert.equal(toolFailed(stopped[0]), false);
  assert.equal(doneLabel('กำลังค้นเว็บ'), 'ค้นเว็บ');
  assert.equal(doneLabel('รอคำตอบจากคุณ'), 'รอคำตอบจากคุณ');
  assert.equal(toolFailure('PRIVACY_REVIEW_REQUIRED'), 'มีข้อมูลส่วนตัว จึงไม่ส่งให้ AI');
  assert.equal(toolFailure('OCR_BUSY'), 'คิวเต็มชั่วคราว รอสักครู่');
  assert.equal(toolFailure('BROWSER_BUSY'), 'คิวเต็มชั่วคราว รอสักครู่');
  assert.equal(toolFailure('WEB_SEARCH_NO_RESULTS'), 'ไม่พบผล');
  assert.equal(toolFailure('WEB_SEARCH_UNAVAILABLE'), 'ค้นเว็บไม่ได้ตอนนี้');
  assert.equal(toolFailure('WEB_FETCH_FAILED'), 'เปิดไม่ได้');
  assert.equal(toolFailure('SOMETHING_NEW'), 'ทำไม่สำเร็จ');
});

test('tool-approval classifies external-write confirmations and parses structured facts safely', async () => {
  const { isApprovalQuestion, isCancelOption, parseApprovalPrompt } =
    await import('../web/src/tool-approval.ts');
  assert.equal(
    isApprovalQuestion({
      question: 'ต้องการสรุปเป็นตารางหรือข้อย่อย?',
      options: ['แบบตารางสรุป', 'แบบข้อย่อย'],
    }),
    false,
  );
  assert.equal(
    isApprovalQuestion({
      kind: 'approval',
      question: 'เปิดเว็บไซต์ภายนอก example.ac.th?',
      options: ['อนุญาต', 'ยกเลิก'],
    }),
    true,
  );
  assert.equal(
    isApprovalQuestion({
      question: 'ยืนยันส่งอีเมลผ่าน Gmail\n• ถึง: staff@step.cmu.ac.th\n• เรื่อง: สรุปประชุม',
      options: ['ยืนยันดำเนินการ', 'ยกเลิก'],
    }),
    true,
  );

  const parsed = parseApprovalPrompt(
    'คำสั่งนี้เคยทำสำเร็จไปแล้วในแชตนี้ กดทำซ้ำเฉพาะเมื่อต้องการส่งอีกครั้ง\nยืนยันส่งอีเมลผ่าน Gmail\n• ถึง: staff@step.cmu.ac.th\n• เรื่อง: สรุปประชุมประจำสัปดาห์\n• รายละเอียด: ขอส่งร่างรายงาน',
  );
  assert.match(parsed.warning ?? '', /คำสั่งนี้เคยทำสำเร็จไปแล้ว/);
  assert.equal(parsed.headline, 'ยืนยันส่งอีเมลผ่าน Gmail');
  assert.deepEqual(parsed.facts, [
    { label: 'ถึง', value: 'staff@step.cmu.ac.th' },
    { label: 'เรื่อง', value: 'สรุปประชุมประจำสัปดาห์' },
    { label: 'รายละเอียด', value: 'ขอส่งร่างรายงาน' },
  ]);
  assert.equal(isCancelOption('ยกเลิก'), true);
  assert.equal(isCancelOption('ยืนยันดำเนินการ'), false);
});
