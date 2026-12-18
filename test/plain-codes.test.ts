import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainCodes } from '../web/src/plain-codes.ts';

test('internal codes an AI answer repeats read as plain Thai, outside code blocks only', () => {
  // The answer seen on a phone on 2026-12-18.
  const answer =
    'ยังเปิดไฟล์ **ใบเสร็จ.jpg** ไม่สำเร็จ (ระบบแจ้ง `CONTEXT_LIMIT` และค้นไม่พบ)\n\nทุกช่องยังเป็น `EXTRACTED_UNVERIFIED` จนกว่าคนจะเทียบกับตัวจริง';
  const shown = plainCodes(answer);
  assert.doesNotMatch(shown, /CONTEXT_LIMIT|EXTRACTED_UNVERIFIED|`/);
  assert.match(shown, /ระบบแจ้ง ไฟล์ใหญ่เกินกว่าจะอ่านได้ และ/);
  assert.match(shown, /ทุกช่องยังเป็น ค่าที่ AI อ่านได้ ยังไม่ได้ตรวจเทียบต้นฉบับ จนกว่า/);
  assert.equal(plainCodes('สถานะ PICTURE_TOO_LARGE'), 'สถานะ รูปใหญ่เกินกว่าจะอ่านได้');
  // A longer name, an unknown code and a fenced block stay as written.
  for (const kept of ['ตั้งค่า MY_CONTEXT_LIMIT_X', 'รหัส `SOME_OTHER_CODE`', '```\nCONTEXT_LIMIT\n```'])
    assert.equal(plainCodes(kept), kept);
  assert.equal(plainCodes('ไม่มีรหัส'), 'ไม่มีรหัส');
});
