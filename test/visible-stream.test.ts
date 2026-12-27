import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visibleStream, withoutToolEcho } from '../web/src/visible-stream.ts';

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

// iPhone 2026-12-27: DeepSeek typed the artifact_save result back into its answer before "ทำเสร็จแล้วครับ".
const ECHO =
  '[tool_result]{"ok":true,"result":{"traceId":"9a1f38f5","repaired":"Your request was repaired before it ran (moved args.content to content). Next time send it in this form: {\\"tool\\",\\"input\\"}","id":"4321bc7b","text":"{\\"path\\":\\"travel-cost-calculator.html\\",\\"bytes\\":13060,\\"saved\\":true}","total":65}}';

test('an echoed tool result never shows, saved or streaming, and the words around it stay', () => {
  const answer =
    ECHO + '\n\nทำเสร็จแล้วครับ\n\n[travel-cost-calculator.html](step-file://travel-cost-calculator.html)';
  const words = 'ทำเสร็จแล้วครับ\n\n[travel-cost-calculator.html](step-file://travel-cost-calculator.html)';
  assert.equal(withoutToolEcho(answer), words);
  assert.equal(visibleStream(answer), words);
  // While it streams: half the object, or half the marker, shows nothing.
  for (const cut of [ECHO.slice(0, 40), '[tool_res', 'กำลังทำ\n[tool_result]{"ok":tr'])
    assert.doesNotMatch(visibleStream(cut), /tool_res|"ok"|traceId/);
  assert.equal(visibleStream('ทำเสร็จ<tool_result>{"ok":true}</tool_result> แล้วครับ'), 'ทำเสร็จ แล้วครับ');
  assert.equal(withoutToolEcho('{"ok":false,"error":{"code":"X"}}\nลองใหม่ครับ'), 'ลองใหม่ครับ');
});

test('ordinary answers, links and JSON in code fences are left as they are', () => {
  for (const text of [
    'ดู [ไฟล์](step-file://a.html) ได้เลยครับ',
    'ตัวอย่าง:\n```json\n[tool_result]{"ok":true,"result":1}\n```',
    'ค่า {"ok": "ใช่"} เป็นข้อความธรรมดา',
  ])
    assert.equal(withoutToolEcho(text), text);
});
