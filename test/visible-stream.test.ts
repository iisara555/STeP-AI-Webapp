import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visibleStream } from '../web/src/visible-stream.ts';

test('visibleStream hides bare JSON tool calls reported during mobile chat streaming', () => {
  const streamed = [
    '{"tool":"reference","input":"step-executive-board","args":{"action":"outline"}}',
    '',
    '{"tool":"reference","input":"step-internal-staff-directory","args":{"section":"ดัชนีสรุปเรื่องและหน้าที่รับผิดชอบตามตำแหน่ง (Responsibility Index)"}}',
    '',
    '{"tool":"reference","input":"step-executive-board","args":{"section":"คณะผู้บริหาร STeP และผู้กำกับดูแลแต่ละทีม"}}',
    '',
    '{"tool":"reference","input":"step-executive-board"}',
  ].join('\n');

  assert.equal(visibleStream(streamed), '');
});

test('visibleStream hides bare JSON while preserving Thai prose before or after it', () => {
  const mixed = [
    'กำลังตรวจข้อมูลผู้บริหารให้ครับ',
    '{"tool":"reference","input":"step-executive-board","args":{"section":"คณะผู้บริหาร STeP และผู้กำกับดูแลแต่ละทีม"}}',
    '',
    'พบรายชื่อผู้บริหาร 2 ท่านครับ',
  ].join('\n');

  assert.equal(visibleStream(mixed), 'กำลังตรวจข้อมูลผู้บริหารให้ครับ\n\nพบรายชื่อผู้บริหาร 2 ท่านครับ');
});

test('visibleStream suppresses partial streaming tool prefixes without touching normal fenced code blocks', () => {
  for (const prefix of ['{', '{"', '{"tool', '{"tool":"reference","input":"step', 'กำลังหา\n{"tool":']) {
    const out = visibleStream(prefix);
    assert.doesNotMatch(out, /\{.*"tool|\{\s*$/);
  }

  const normalCode = 'ตัวอย่าง JSON:\n```json\n{"hello": "world", "toolCount": 3}\n```\nอธิบายต่อครับ';
  assert.equal(visibleStream(normalCode), normalCode);

  const fencedTool = 'รอสักครู่ครับ\n```step-tool\n{"tool":"reference","input":"doc"}\n```\nสรุปผลครับ';
  assert.equal(visibleStream(fencedTool), 'รอสักครู่ครับ\n\nสรุปผลครับ');

  const xmlAndThink =
    '<think>คิดในใจ</think><tool_call>{"tool":"reference","input":"x"}</tool_call>\nตอบจริงครับ';
  assert.equal(visibleStream(xmlAndThink), 'ตอบจริงครับ');
});
