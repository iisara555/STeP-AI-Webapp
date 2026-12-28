import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import { memoForm } from '../../server/test/support/memo-form.ts';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };
const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;
const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DRAFT = [
  '# บันทึกข้อความ',
  'ส่วนงาน หน่วยงานสังเคราะห์',
  'ที่ [รอยืนยัน: เลขหนังสือ] วันที่ [รอยืนยัน: วันที่]',
  'เรื่อง ขอใช้ห้องประชุม',
  'เรียน ผู้รับสังเคราะห์',
  'ด้วยหน่วยงานสังเคราะห์ขอใช้ห้องประชุมใหญ่',
  '(ผู้เสนอสมมติ)',
].join('\n\n');

async function signIn(page: Page, sub: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = `${part({ alg: 'RS256' })}.${part({ sub, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  expect(
    (await page.request.post(GATEWAY + '/api/auth/session', { headers, data: { credential } })).ok(),
  ).toBe(true);
}

/** Attaches a Word form to a memo, drafts, and opens the draft with its export panel. */
async function draftWithForm(page: Page, form: Buffer) {
  // A name of its own: a gateway kept between runs would store a second copy as "(2)".
  const name = `memo-form-${Date.now()}.docx`;
  await page.goto(APP + '/document-tools');
  await page
    .getByRole('navigation', { name: 'ประเภทเอกสาร' })
    .getByRole('button', { name: 'ร่างบันทึกข้อความ', exact: true })
    .click();
  await page.getByLabel('เลือกไฟล์ต้นเรื่อง').setInputFiles({ name, mimeType: WORD, buffer: form });
  await expect(page.getByLabel('ใช้ไฟล์แนบเป็น')).toHaveValue('template');
  await expect(page.getByRole('option', { name: 'แบบฟอร์ม (ส่งออก Word ลงแบบนี้)' })).toBeAttached();
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await expect(page.getByRole('button', { name: 'นำไฟล์ออก ' + name })).toBeVisible();
  // On a phone the prepared draft covers the message box.
  if (page.viewportSize()!.width < 980)
    await page.getByRole('button', { name: 'ปิดร่าง', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'ข้อความถึง AI' })
    .fill('ช่วยร่างบันทึกข้อความ __E2E_FORMAT__\n' + DRAFT);
  const start = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/runs'));
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  expect((await start).postDataJSON()).toMatchObject({
    documentTool: 'memo',
    documentForm: name,
  });
  await expect(page.getByText('ReviewOnly')).toBeVisible({ timeout: 15_000 });
  const footer = page.locator('.artifact-footer');
  if (!(await footer.isVisible()))
    await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).first().click();
  await expect(footer).toBeVisible();
  return name;
}

test(
  'a draft is exported as Word into the agency form the employee attached',
  { tag: '@all-viewports' },
  async ({ page }, info) => {
    await signIn(page, `e2e-agency-form-${info.project.name}`);
    const name = await draftWithForm(page, await memoForm());

    const layout = page.getByLabel('จัดหน้า Word ตาม');
    await expect(layout).toHaveValue('form');
    await expect(layout.locator('option:checked')).toHaveText('แบบฟอร์มที่แนบ');
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/agency-form-${info.project.name}.png` });

    // The text stays in its own box above the export rows, on a phone too.
    const box = (selector: string) => page.locator(selector).boundingBox();
    const [editor, row] = [await box('.editor-scroll'), await box('.export-form')];
    expect(editor!.y + editor!.height).toBeLessThanOrEqual(row!.y);

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'ส่งออกเป็นร่าง' }).click();
    const zip = await JSZip.loadAsync(await readFile((await (await download).path())!));
    const body = await zip.file('word/document.xml')!.async('string');
    expect(body).toContain('w:left="1777"');
    expect(body.replace(/<[^>]+>|\u200b/g, '')).toContain('ขอใช้ห้องประชุมใหญ่');
    expect(body).not.toContain('FILLED EXAMPLE');
    expect(await zip.file('word/footer1.xml')!.async('string')).toContain('แบบสังเคราะห์');
    const result = page.locator('.document-export-info');
    await expect(result).toContainText('จัดลงแบบฟอร์ม ' + name);
    await expect(result).toContainText('ไฟล์ใช้ฟอนต์ TH SarabunIT๙');
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/agency-form-done-${info.project.name}.png` });

    // The standard layout stays one choice away, made in the browser as before.
    await layout.selectOption('standard');
    const standard = page.waitForEvent('download');
    await page.getByRole('button', { name: 'ส่งออกเป็นร่าง' }).click();
    const plain = await JSZip.loadAsync(await readFile((await (await standard).path())!));
    expect(await plain.file('word/document.xml')!.async('string')).not.toContain('w:left="1777"');
    await expect(result).not.toContainText('จัดลงแบบฟอร์ม');
  },
);

test('a form that cannot be filled says so and leaves the standard Word export', async ({ page }, info) => {
  await signIn(page, `e2e-agency-form-wrong-${info.project.name}`);
  const name = await draftWithForm(page, await memoForm('แบบฟอร์มขอลา'));
  await expect(page.locator('.export-form-problem')).toContainText(name);
  await expect(page.locator('.export-form-problem')).toContainText('ไม่ตรงกับชนิดเอกสาร');
  await expect(page.getByLabel('จัดหน้า Word ตาม')).toHaveCount(0);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'ส่งออกเป็นร่าง' }).click();
  await JSZip.loadAsync(await readFile((await (await download).path())!));
});
