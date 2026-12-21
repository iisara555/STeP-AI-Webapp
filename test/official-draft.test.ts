import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documentText, markdownDocument } from '../harness/desktop/src/draft.ts';
import { documentLayoutRoles } from '../harness/desktop/src/document-layout.ts';
import {
  missingParts,
  officialDraft,
  officialLayout,
  otherVariant,
  printDocument,
} from '../web/src/official-draft.ts';

test('memo fields survive Markdown labels, line breaks and repeated conversion without joining the body', () => {
  const text = officialDraft(
    '**บันทึกข้อความ**\n**ส่วนราชการ:** หน่วยทดสอบ  \n**ที่** : ก ๑\n\nวันที่: ๑ มกราคม ๒๕๖๙<br>**เรื่อง:** **ตรวจงาน**  \nเรียน: ผู้รับ\nข้อความทดสอบ\n(ผู้ลงนาม)\nตำแหน่ง ทดสอบ',
    'memo',
  );
  assert.equal(officialDraft(text, 'memo'), text);
  assert.ok(text.includes('เรื่อง **ตรวจงาน**'));
  const doc = markdownDocument(text);
  assert.deepEqual(documentLayoutRoles(doc, 'memo'), [
    'title',
    'field',
    'memo-reference',
    'field',
    'field',
    'body',
    'signature',
    'signature',
  ]);
  assert.equal(documentText(doc.content![2]), 'ที่ ก ๑\tวันที่ ๑ มกราคม ๒๕๖๙');
  assert.deepEqual(missingParts(text, doc, 'memo'), []);
  const body = 'เรียน ผู้รับ\nที่ ก ๒\nวันที่ ๑ มกราคม ๒๕๖๙';
  assert.equal(officialDraft(body, 'memo'), body);
  assert.equal(officialDraft('ที่ ก ๑  วันที่ **๑ มกราคม**', 'memo'), 'ที่ ก ๑\tวันที่ **๑ มกราคม**');
  assert.equal(officialDraft('ที่ ก ๑  **วันที่:** **๑ มกราคม**', 'memo'), 'ที่ ก ๑\tวันที่ **๑ มกราคม**');
  assert.equal(officialDraft('ข้อความแรก<br>ข้อความถัดไป', 'memo'), 'ข้อความแรก\n\nข้อความถัดไป');
});

test('preserve lists, tables, soft wraps and code samples, without guessing missing details', () => {
  const text =
    '## รายละเอียด\n\n- ข้อที่หนึ่ง\n- ข้อที่สอง\n\n| เรื่อง | จำนวน |\n| --- | --- |\n| ส่วนงาน | ๑ |\n\nข้อความ\nต่อเนื่อง\n\n~~~\nเรื่อง: x\n~~~';
  for (const kind of ['tor', 'project', 'other', 'minutes', 'letter', 'memo'] as const)
    assert.equal(officialDraft(text, kind), text);
  assert.ok(missingParts(text, undefined, 'memo').includes('วันที่'));
  assert.ok(missingParts(text, undefined, 'letter').includes('คำลงท้าย'));
  assert.ok(missingParts(text, undefined, 'minutes').includes('เริ่มประชุม'));
  assert.deepEqual(missingParts(text, undefined, 'project'), []);
  assert.deepEqual(missingParts(text, undefined, 'tor'), []);
});

test('only official subtypes get letterhead, with print grouping isolated from saved content', () => {
  assert.equal(otherVariant('ช่วยร่างคำสั่งหน่วยงาน'), 'order');
  assert.equal(otherVariant('ช่วยร่างรายงานผลตามประกาศ'), null);
  for (const choice of ['custom', 'agreement', 'report'])
    assert.equal(officialLayout('other', choice), 'other');
  for (const choice of ['announcement', 'order', 'certificate'])
    assert.equal(officialLayout('other', choice), 'letter');
  const doc = markdownDocument('# คำสั่งหน่วยงาน\nที่ ก ๑\nเรื่อง งาน\n\nรายละเอียด');
  const printed = printDocument(doc, 'order');
  assert.equal(doc.content?.length, 4);
  assert.equal(printed.content?.length, 2);
  const cert = printDocument(
    markdownDocument('ที่ ก ๑\nหน่วยงาน ทดสอบ\n\nหนังสือฉบับนี้ให้ไว้เพื่อรับรองข้อมูล\n\n(ผู้ลงนาม)'),
    'certificate',
  );
  assert.deepEqual(documentLayoutRoles(cert, 'letter').slice(-2), ['body', 'signature']);
});
