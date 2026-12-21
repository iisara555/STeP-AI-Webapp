import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { chatDocumentTool, requestedChatDocumentTool } from '../web/src/chat-document-tool.ts';
import { turnDocumentTool } from '../packages/harness-core/src/document-context.ts';
import { exportDocx } from '../packages/harness-core/vendor/desktop/document-export.ts';
import { resolvePresentation } from '../packages/harness-core/vendor/desktop/document-presentation.ts';

const user = (body: string) => ({ role: 'user', body });
const assistant = (body: string) => ({ role: 'assistant', body });

test('natural chat drafting requests use Desktop document kinds, including a request after discussion', () => {
  for (const [request, expected] of [
    ['ช่วยร่างบันทึกข้อความขออนุมัติกิจกรรม', 'memo'],
    ['ช่วยเขียนหนังสือภายนอกถึงหน่วยงานสังเคราะห์', 'letter'],
    ['ช่วยจัดทำ TOR สำหรับจัดซื้ออุปกรณ์สังเคราะห์', 'tor'],
    ['ช่วยร่างรายงานการประชุมจากข้อมูลนี้', 'minutes'],
    ['เขียนข้อเสนอโครงการอบรมสังเคราะห์', 'project'],
    ['ช่วยร่างประกาศหน่วยงานสังเคราะห์', 'other'],
  ] as const) {
    assert.equal(requestedChatDocumentTool(request, []), expected, request);
    assert.equal(turnDocumentTool(requestedChatDocumentTool(request, []), request, false), expected);
  }
  const history = [user('วันนี้จะเตรียมบันทึกข้อความขออนุมัติกิจกรรม'), assistant('ข้อมูลประกอบการคุย')];
  assert.equal(requestedChatDocumentTool('ช่วยร่างตามที่คุยกันเลย', history), 'memo');
});

test('legacy drafts recover their layout from user requests without treating model prose as intent', () => {
  const history = [
    user('อธิบายขั้นตอนการจัดซื้อ'),
    assistant('ตัวอย่างร่างบันทึกข้อความจากคำตอบ AI'),
    user('ช่วยจัดทำ TOR ซื้ออุปกรณ์สังเคราะห์'),
    assistant('ร่าง TOR สังเคราะห์'),
    user('ปรับวัตถุประสงค์ให้กระชับ'),
  ];
  assert.equal(chatDocumentTool(undefined, history), 'tor');
  assert.equal(chatDocumentTool('memo', history), 'memo', 'explicit saved metadata wins');
  assert.equal(chatDocumentTool(undefined, history.slice(0, 2)), undefined);
  assert.equal(
    requestedChatDocumentTool('ช่วยร่างตามที่คุยกันเลย', [assistant('เรากำลังร่าง TOR')]),
    undefined,
  );
  assert.equal(
    chatDocumentTool(undefined, [user('ช่วยร่างบันทึกข้อความ'), user('ช่วยร่างหนังสือภายนอก')]),
    'letter',
  );
});

test('questions, partial drafting, cancellation and non-document work stay ordinary chat', () => {
  for (const text of [
    'บันทึกข้อความคืออะไร',
    'ช่วยอธิบายวิธีร่างบันทึกข้อความ',
    'ยังไม่ต้องร่าง TOR',
    'ร่างเฉพาะวัตถุประสงค์ของ TOR',
    'เขียนแคปชันสำหรับโครงการอบรม',
    'เขียนอีเมลส่งบันทึกข้อความให้ผู้ประสานงาน',
  ]) {
    assert.equal(requestedChatDocumentTool(text, []), undefined, text);
    assert.equal(chatDocumentTool(undefined, [user(text)]), undefined, text);
  }
  assert.equal(turnDocumentTool('memo', 'ช่วยตรวจข้อมูลที่ยังต้องยืนยันก่อนเสนอ', true), undefined);
  assert.equal(turnDocumentTool('memo', '/step:official-correspondence', true), undefined);
});

test('a memo drafted in chat exports the same official page furniture and typography as a form draft', async () => {
  const history = [user('ช่วยร่างบันทึกข้อความขออนุมัติกิจกรรมสังเคราะห์')];
  const tool = chatDocumentTool(undefined, history);
  const draft =
    '# บันทึกข้อความ\n\nส่วนราชการ หน่วยงานสังเคราะห์\n\nที่ สค ๐๐๐๑\tวันที่ ๑ มกราคม ๒๕๖๙\n\nเรื่อง กิจกรรมสังเคราะห์\n\nเรียน ผู้รับสังเคราะห์\n\nเนื้อหาสังเคราะห์สำหรับเปรียบเทียบรูปแบบ\n\n(ผู้ลงนามสังเคราะห์)';
  const output = await exportDocx(draft, {
    documentTool: tool,
    presentation: resolvePresentation({}, tool || false),
  });
  const fromForm = await exportDocx(draft, { documentTool: 'memo' });
  const actual = await JSZip.loadAsync(output.bytes);
  const expected = await JSZip.loadAsync(fromForm.bytes);
  const normalize = (xml: string | undefined) => xml?.replace(/<wp:docPr id="\d+"/g, '<wp:docPr id="image"');
  for (const name of ['word/document.xml', 'word/styles.xml', 'word/header1.xml', 'word/header2.xml']) {
    assert.equal(
      normalize(await actual.file(name)?.async('string')),
      normalize(await expected.file(name)?.async('string')),
      name,
    );
  }
  const xml = await actual.file('word/document.xml')!.async('string');
  assert.match(xml, /w:left="1701"/);
  assert.match(await actual.file('word/styles.xml')!.async('string'), /w:sz w:val="32"/);
});
