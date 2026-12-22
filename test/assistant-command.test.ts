import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAssistantCommand } from '../web/src/assistant-command.ts';

test('everyday asks are done without the AI', () => {
  assert.deepEqual(parseAssistantCommand('เลื่อนทั้งหมดไปพรุ่งนี้'), {
    type: 'snooze-all',
    preset: 'tomorrow',
  });
  assert.deepEqual(parseAssistantCommand('พักทุกเรื่อง 1 ชม.'), { type: 'snooze-all', preset: '1h' });
  assert.deepEqual(parseAssistantCommand('งดเตือน news@vendor.example'), {
    type: 'mute',
    value: 'news@vendor.example',
  });
  assert.deepEqual(parseAssistantCommand('งดเตือนอีเมลจาก ข่าวประชาสัมพันธ์'), {
    type: 'mute',
    value: 'ข่าวประชาสัมพันธ์',
  });
  assert.deepEqual(parseAssistantCommand('ติดตาม ร่าง TOR จาก ผอ. 2 วัน'), {
    type: 'follow',
    title: 'ร่าง TOR',
    afterHours: 48,
    waitingOn: 'ผอ.',
  });
  assert.deepEqual(parseAssistantCommand('ตามเรื่องใบเสนอราคา พรุ่งนี้'), {
    type: 'follow',
    title: 'ใบเสนอราคา',
    afterHours: 24,
  });
  assert.deepEqual(parseAssistantCommand('ติดตาม ผลอนุมัติ อีก 3 ชั่วโมง'), {
    type: 'follow',
    title: 'ผลอนุมัติ',
    afterHours: 3,
  });
});

test('anything else goes to the chat as typed', () => {
  assert.deepEqual(parseAssistantCommand('  สรุปอีเมลเรื่องงบให้หน่อย '), {
    type: 'chat',
    text: 'สรุปอีเมลเรื่องงบให้หน่อย',
  });
  assert.deepEqual(parseAssistantCommand('เลื่อนทั้งหมดไปวันจันทร์'), {
    type: 'chat',
    text: 'เลื่อนทั้งหมดไปวันจันทร์',
  });
  assert.equal(parseAssistantCommand('   '), undefined);
});
