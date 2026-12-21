import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };
const memo = [
  '# บันทึกข้อความ',
  '',
  'ส่วนราชการ หน่วยงานสังเคราะห์',
  '',
  'ที่ สค ๐๐๐๑\tวันที่ ๑ มกราคม ๒๕๖๙',
  '',
  'เรื่อง กิจกรรมสังเคราะห์',
  '',
  'เรียน ผู้รับสังเคราะห์',
  '',
  'ข้อความสังเคราะห์สำหรับตรวจรูปแบบ Word',
  '',
  '| รายการ | จำนวน |',
  '| --- | ---: |',
  '| อุปกรณ์สังเคราะห์ | 10 |',
  '',
  '(ผู้ลงนามสังเคราะห์)',
].join('\n');

async function signIn(page: Page) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = `${part({ alg: 'RS256' })}.${part({ sub: 'e2e-employee', email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  expect(
    (await page.request.post(GATEWAY + '/api/auth/session', { headers, data: { credential } })).ok(),
  ).toBe(true);
  await page.goto(APP);
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();
}

test('a draft requested in chat keeps its formatting in the transcript, clipboard and editor', async ({
  page,
}, info) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP });
  await signIn(page);
  const request = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/runs'));
  await page
    .getByRole('textbox', { name: 'ข้อความถึง AI' })
    .fill(`ช่วยร่างบันทึกข้อความขออนุมัติกิจกรรมสังเคราะห์ ${info.project.name} __E2E_CHAT_MEMO__`);
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  expect((await request).postDataJSON().documentTool).toBe('memo');

  const card = page.getByRole('region', { name: 'ร่างเอกสาร', exact: true });
  const review = page.getByRole('region', { name: 'ผลตรวจร่าง' });
  const pane = page.getByRole('complementary', { name: 'ผลงาน' });
  await expect(card.getByRole('heading', { name: 'บันทึกข้อความ' })).toBeVisible({ timeout: 15000 });
  await expect(card.getByRole('listitem')).toHaveCount(2);
  await expect(card.getByRole('cell', { name: 'อุปกรณ์สังเคราะห์' })).toBeVisible();
  const fields = card.getByText(/ส่วนราชการ หน่วยงานสังเคราะห์/);
  expect(await fields.innerText()).toBe('ส่วนราชการ หน่วยงานสังเคราะห์\nเรื่อง กิจกรรมสังเคราะห์');
  await expect(card).not.toContainText(/ยืนยันผู้รับผิดชอบกิจกรรม|document_draft/);
  await expect(review).toContainText('ยืนยันผู้รับผิดชอบกิจกรรม');
  await expect(pane).toHaveCount(0);
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);

  await card.getByRole('button', { name: 'คัดลอกร่าง' }).click();
  const copied = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
  expect(copied).toMatch(/^# บันทึกข้อความ\n/);
  expect(copied).toContain('| อุปกรณ์สังเคราะห์ | 10 |');
  expect(copied).not.toMatch(/ยืนยันผู้รับผิดชอบกิจกรรม|document_(?:draft|review)|```/);

  await card.getByRole('button', { name: 'เปิดในผลงาน' }).click();
  await expect(pane).toBeVisible();
  const editor = pane.getByRole('textbox', { name: 'ร่างเอกสาร' });
  await expect(editor.getByRole('heading', { name: 'บันทึกข้อความ' })).toBeVisible();
  await expect(editor.getByRole('table')).toContainText('อุปกรณ์สังเคราะห์');
  await expect(editor).not.toContainText('ยืนยันผู้รับผิดชอบกิจกรรม');
  await pane.getByRole('button', { name: 'ตั้งค่าส่งออก' }).click();
  await expect(pane.getByLabel('การจัดหน้า', { exact: true })).toHaveValue('saraban');
});

const signature = '\n\n(ผู้ลงนามสังเคราะห์)\nผู้อำนวยการหน่วยงานสังเคราะห์';
const reference = '**ที่:** สค ๑/๒๕๖๙  \n';
const issued = '๑ มกราคม ๒๕๖๙';
const subject = '**เรื่อง** : กิจกรรมสังเคราะห์  \n';
const request = subject + '**เรียน:** ผู้รับสังเคราะห์  \n\nขอเชิญเข้าร่วมกิจกรรมสังเคราะห์';
const samples = [
  [
    'memo',
    'บันทึกข้อความ',
    '**บันทึกข้อความ**\n**ส่วนราชการ:** งานสังเคราะห์  \n' +
      reference +
      '**วันที่**: ' +
      issued +
      '  \n' +
      request +
      signature,
  ],
  [
    'letter',
    'หนังสือภายนอก',
    reference + 'หน่วยงานสังเคราะห์\n' + issued + '\n' + request + '\n\nขอแสดงความนับถือ' + signature,
  ],
  [
    'minutes',
    'รายงานการประชุม',
    'รายงานการประชุมสังเคราะห์\n**ครั้งที่:** ๑\nเมื่อ ' +
      issued +
      '\nณ ห้องสังเคราะห์\nผู้มาประชุม: กรรมการสังเคราะห์\nผู้ไม่มาประชุม: ไม่มี\nผู้เข้าร่วมประชุม: ไม่มี\nเริ่มประชุมเวลา ๙.๐๐ น.\n\n## ระเบียบวาระที่ ๑\n\nมติที่ประชุม: รับทราบ\nเลิกประชุมเวลา ๑๐.๐๐ น.\n(ผู้จดสังเคราะห์)\nผู้จดรายงานการประชุม',
  ],
  [
    'project',
    'ข้อเสนอโครงการ',
    'ข้อเสนอโครงการสังเคราะห์\n\n## หลักการและเหตุผล\n\nเพื่อทดสอบรูปแบบเอกสารสังเคราะห์\n\n## วัตถุประสงค์\n\n- ทดสอบการจัดหน้า',
  ],
  [
    'tor',
    'TOR',
    'ขอบเขตของงาน\nงานจ้างสังเคราะห์\n\n## ๑. ความเป็นมา\n\n๑.๑ ทดสอบรูปแบบเอกสารสังเคราะห์\n\n| รายการ | จำนวน |\n| --- | --- |\n| ตัวอย่าง | ๑ |',
  ],
  [
    'announcement',
    'ประกาศ',
    'ประกาศหน่วยงานสังเคราะห์\n' + subject + '\nข้อความสังเคราะห์\n\nประกาศ ณ วันที่ ' + issued + signature,
  ],
  [
    'order',
    'คำสั่ง',
    'คำสั่งหน่วยงานสังเคราะห์\n' +
      reference +
      subject +
      '\nข้อความสังเคราะห์\n\nสั่ง ณ วันที่ ' +
      issued +
      signature,
  ],
  [
    'certificate',
    'หนังสือรับรอง',
    reference +
      'หน่วยงานสังเคราะห์\n\nหนังสือฉบับนี้ให้ไว้เพื่อรับรองข้อมูลสังเคราะห์\n\nให้ไว้ ณ วันที่ ' +
      issued +
      signature,
  ],
  ['report', 'รายงานผล', 'รายงานผลกิจกรรมสังเคราะห์\n\n## ผลการดำเนินงาน\n\nทดสอบการจัดหน้า'],
  ['agreement', 'ข้อตกลง', 'ข้อตกลงสังเคราะห์\n\nข้อ ๑ ขอบเขตการทดสอบ\n\nทดสอบการจัดหน้า'],
];

for (const [kind, name, body] of samples) {
  test('Word from a chat proposal / ' + kind, async ({ page }, info) => {
    await signIn(page);
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    const send = async (message: string) => {
      await composer.fill(message);
      await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
    };
    const cards = page.getByRole('region', { name: 'ร่างเอกสาร', exact: true });
    if (kind === 'memo') {
      await send('ช่วยร่างบันทึกข้อความ __E2E_CHAT_MEMO__');
      await expect(cards).toHaveCount(1, { timeout: 15000 });
    }
    const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/runs'));
    await send((kind === 'memo' ? 'แก้ไขร่างเดิม' : 'ช่วยร่าง' + name) + ' __E2E_FORMAT__\n' + body);
    expect((await sent).postDataJSON().documentTool).toBe(
      ['announcement', 'order', 'certificate', 'report', 'agreement'].includes(kind) ? 'other' : kind,
    );
    await expect(cards).toHaveCount(kind === 'memo' ? 2 : 1, { timeout: 15000 });
    await cards.last().getByRole('button', { name: 'เปิดในผลงาน' }).click();
    const pane = page.getByRole('complementary', { name: 'ผลงาน' });
    const editor = pane.getByRole('textbox', { name: 'ร่างเอกสาร' });
    await expect(editor).toContainText('สังเคราะห์');
    await expect(editor).not.toContainText('ReviewOnly');
    const download = page.waitForEvent('download');
    await pane.getByRole('button', { name: 'ส่งออก', exact: true }).click();
    const file = await download;
    await file.saveAs(info.outputPath(kind + '.docx'));
    const zip = await JSZip.loadAsync(await readFile((await file.path())!));
    const xml = (await zip.file('word/document.xml')!.async('string')).replace(/\u200b/g, '');
    const headers = (
      await Promise.all(
        Object.keys(zip.files)
          .filter((k) => /^word\/header\d+\.xml$/.test(k))
          .map((k) => zip.file(k)!.async('string')),
      )
    ).join('');
    expect(xml).not.toMatch(/ReviewOnly|document_draft|\*\*/);
    expect(xml).toContain('สังเคราะห์');
    expect(xml).toContain('w:left="1701"');
    expect(xml).toContain('w:right="1134"');
    if (kind === 'memo') {
      expect(xml).toContain('<w:tab/>');
      expect(xml).not.toContain('อุปกรณ์สังเคราะห์');
      expect(headers).toContain('cx="540000"');
    } else if (['letter', 'announcement', 'certificate', 'order'].includes(kind))
      expect(headers).toContain('cx="1080000" cy="1080000"');
    else expect(headers).not.toContain('cx="1080000" cy="1080000"');
    if (kind === 'tor') expect(xml).toContain('<w:tbl>');
  });
}

test('an earlier memo keeps its own layout after a letter, manual editing, save and reload', async ({
  page,
  isMobile,
}, info) => {
  await signIn(page);
  const title = 'ช่วยร่างบันทึกข้อความหลายฉบับ ' + info.project.name;
  const cards = page.getByRole('region', { name: 'ร่างเอกสาร', exact: true });
  const send = async (request: string, count: number) => {
    await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill(request);
    await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
    await expect(cards).toHaveCount(count, { timeout: 15000 });
    await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 15000 });
  };
  await send(title + ' __E2E_FORMAT__\n' + memo, 1);
  await send(
    'ช่วยร่างหนังสือภายนอกฉบับใหม่ __E2E_FORMAT__\nที่ ก ๒\nหน่วยงานสังเคราะห์\nเรื่อง SecondLetter\nเรียน ผู้รับ',
    2,
  );
  await cards.first().getByRole('button', { name: 'เปิดในผลงาน' }).click();
  const pane = page.getByRole('complementary', { name: 'ผลงาน' });
  const editor = pane.getByRole('textbox', { name: 'ร่างเอกสาร' });
  await expect(editor).toContainText('อุปกรณ์สังเคราะห์');
  await editor.click();
  await editor.press('Control+End');
  await editor.press('Enter');
  await page.keyboard.insertText('ManualAddition');
  await expect(editor).toContainText('ManualAddition');
  await pane.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(pane.getByText(/เวอร์ชัน \d+ · บันทึกแล้ว/)).toBeVisible();
  await page.reload();
  if (isMobile) await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).click();
  await page
    .getByRole('button', { name: new RegExp('^' + title) })
    .first()
    .click();
  await expect(cards).toHaveCount(2);
  await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).click();
  await expect(editor).toContainText('ManualAddition');
  const download = page.waitForEvent('download');
  await pane.getByRole('button', { name: 'ส่งออก', exact: true }).click();
  const file = await download;
  await file.saveAs(info.outputPath('reopened-memo.docx'));
  const zip = await JSZip.loadAsync(await readFile((await file.path())!));
  const xml = await zip.file('word/document.xml')!.async('string');
  expect(xml).toContain('ManualAddition');
  expect(xml).not.toContain('SecondLetter');
  expect(xml).toContain('<w:tbl>');
  const heads = (await Promise.all(zip.file(/^word\/header\d+\.xml$/).map((f) => f.async('string')))).join(
    '',
  );
  expect(heads).toContain('cx="540000"');
  expect(heads.replace(/\u200b/g, '')).toContain('บันทึกข้อความ');
});

test('a saved chat draft without document metadata keeps the official Word layout after reload', async ({
  page,
  isMobile,
}, info) => {
  await signIn(page);
  const workspaces = GATEWAY + '/api/workspaces';
  const workspace = await page.request.post(workspaces, {
    headers,
    data: { name: `งานทดสอบการจัดหน้า ${info.project.name}` },
  });
  expect(workspace.ok()).toBe(true);
  const { id: workspaceId } = await workspace.json();
  const title = `ช่วยร่างบันทึกข้อความสังเคราะห์สำหรับตรวจ Word ${info.project.name}`;
  const root = `${workspaces}/${workspaceId}`;
  const created = await page.request.post(root + '/runs', { headers, data: { text: title } });
  expect(created.ok()).toBe(true);
  const { id: runId, sessionId } = await created.json();
  await expect
    .poll(async () => (await (await page.request.get(root + '/runs/' + runId)).json()).status, {
      timeout: 15000,
    })
    .toBe('done');
  const draftPath = root + '/conversations/' + sessionId + '/draft';
  const current = await (await page.request.get(draftPath)).json();
  expect(
    (await page.request.put(draftPath, { headers, data: { revision: current.revision, text: memo } })).ok(),
  ).toBe(true);
  await page.reload();
  if (isMobile) await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).click();
  await page
    .getByRole('button', { name: new RegExp('^' + title.slice(0, 50)) })
    .first()
    .click();
  await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).click();
  const pane = page.getByRole('complementary', { name: 'ผลงาน' });
  const download = page.waitForEvent('download');
  await pane.getByRole('button', { name: 'ส่งออก', exact: true }).click();
  const downloaded = await download;
  await downloaded.saveAs(info.outputPath('chat-memo.docx'));
  const zip = await JSZip.loadAsync(await readFile((await downloaded.path())!));
  const xml = await zip.file('word/document.xml')!.async('string');
  const styles = await zip.file('word/styles.xml')!.async('string');
  const head = (
    await Promise.all(
      Object.keys(zip.files)
        .filter((name) => /^word\/header\d+\.xml$/.test(name))
        .map((name) => zip.file(name)!.async('string')),
    )
  ).join('\n');
  expect(xml).toContain('w:left="1701"');
  expect(xml).toContain('<w:tbl>');
  expect(styles).toContain('TH Sarabun New');
  expect(styles).toContain('w:sz w:val="32"');
  expect(head.replace(/\u200b/g, '')).toContain('บันทึกข้อความ');
  expect(head).toContain('cx="540000"');
  expect(head).toContain('PAGE');
  expect(Object.keys(zip.files).filter((name) => /^word\/fonts\/.+\.odttf$/.test(name))).toHaveLength(4);
  expect((await (await page.request.get(draftPath)).json()).text).toBe(memo);
});
