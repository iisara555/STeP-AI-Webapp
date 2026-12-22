import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOrgDates } from '../web/src/org-calendar-lines.ts';

test('admin calendar lines: date | kind | title | note', () => {
  const { dates, bad } = parseOrgDates(
    [
      '2026-12-31 | หยุด | วันสิ้นปี',
      '',
      '2027-01-10 | กำหนดส่ง | ปิดรับเบิก | ส่งที่การเงิน',
      '31/12 | หยุด | ผิดรูปแบบ',
      '2027-01-01 | อื่น ๆ | ไม่รู้จัก',
    ].join('\n'),
  );
  assert.deepEqual(dates, [
    { date: '2026-12-31', kind: 'holiday', title: 'วันสิ้นปี' },
    { date: '2027-01-10', kind: 'deadline', title: 'ปิดรับเบิก', note: 'ส่งที่การเงิน' },
  ]);
  assert.deepEqual(bad, [4, 5]);
});
