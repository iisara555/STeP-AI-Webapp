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

test('a natural chat request starts the Desktop document mode without visiting a form', async ({
  page,
}, info) => {
  await signIn(page);
  const request = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/runs'));
  await page
    .getByRole('textbox', { name: 'ข้อความถึง AI' })
    .fill(`ช่วยร่างบันทึกข้อความขออนุมัติกิจกรรมสังเคราะห์ ${info.project.name}`);
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  expect((await request).postDataJSON().documentTool).toBe('memo');
  await expect(page.locator('.message.assistant')).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 15000 });
  await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).click();
  const pane = page.getByRole('complementary', { name: 'ผลงาน' });
  await expect(pane).toBeVisible();
  await pane.getByRole('button', { name: 'ตั้งค่าส่งออก' }).click();
  await expect(pane.getByLabel('การจัดหน้า', { exact: true })).toHaveValue('saraban');
});

test('a saved chat draft without document metadata keeps the official Word layout after reload', async ({
  page,
  isMobile,
}, info) => {
  await signIn(page);
  const workspaces = await (await page.request.get(GATEWAY + '/api/workspaces')).json();
  const home = workspaces.find((workspace: { name: string }) => workspace.name === 'งานของฉัน');
  expect(home).toBeTruthy();
  const title = `ช่วยร่างบันทึกข้อความสังเคราะห์สำหรับตรวจ Word ${info.project.name}`;
  const root = `${GATEWAY}/api/workspaces/${home.id}`;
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
