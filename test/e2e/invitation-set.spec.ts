import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };
const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;
const DRAFT = [
  'ที่ [รอยืนยัน: เลขหนังสือ]',
  'หน่วยงานสังเคราะห์',
  '๒๐ มกราคม ๒๕๗๐',
  'เรื่อง ขอเชิญร่วมงานสังเคราะห์',
  'เรียน [รอยืนยัน: ผู้รับ]',
  'ด้วยหน่วยงานสังเคราะห์จัดงานในวันที่ ๓๐ มกราคม ๒๕๗๐ จึงขอเรียนเชิญเข้าร่วมงาน',
  'ขอแสดงความนับถือ',
  '(ผู้ลงนามสมมติ)',
  'ผู้ประสานงาน คุณเอ',
].join('\n\n');

async function signIn(page: Page, sub: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = `${part({ alg: 'RS256' })}.${part({ sub, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  expect(
    (await page.request.post(GATEWAY + '/api/auth/session', { headers, data: { credential } })).ok(),
  ).toBe(true);
}

const phone = (page: Page) => page.viewportSize()!.width < 980;
const shot = async (page: Page, name: string, project: string) => {
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${name}-${project}.png` });
};
const row = (page: Page, n: number) => page.locator('.invitation-recipient-row').nth(n);

/** Opens the invitation form and lists two recipients, carrying over what the single form already held. */
async function listRecipients(page: Page, project: string) {
  await page.goto(APP + '/document-tools');
  await page
    .getByRole('navigation', { name: 'ประเภทเอกสาร' })
    .getByRole('button', { name: 'ร่างหนังสือราชการ', exact: true })
    .click();
  await page.getByLabel('ชนิด / เรื่อง').selectOption('invitation');
  await page.getByLabel('เรียน / ผู้รับ', { exact: true }).fill('คุณหนึ่ง สังเคราะห์');
  await page.getByRole('radio', { name: 'หลายหน่วยงาน' }).check();
  await expect(row(page, 0).getByLabel('ผู้รับ (เรียน)')).toHaveValue('คุณหนึ่ง สังเคราะห์');
  await row(page, 0).getByLabel('เลขหนังสือรายฉบับ').fill('ศธ 0000/1');
  await page.getByRole('button', { name: 'เพิ่มผู้รับ / หน่วยงาน' }).click();
  await row(page, 1).getByLabel('ผู้รับ (เรียน)').fill('คุณสอง สังเคราะห์');
  await row(page, 1).getByLabel('เลขหนังสือรายฉบับ').fill('ศธ 0000/2');
  await expect(page.getByRole('radio', { name: 'ผู้รับคนเดียว' })).toBeDisabled();
  await page.getByLabel('ลิงก์ตอบรับเข้าร่วมงาน').fill('not a link');
  await expect(page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' })).toBeDisabled();
  await page.getByLabel('ลิงก์ตอบรับเข้าร่วมงาน').fill('https://example.org/rsvp');
  await expect(page.getByAltText('QR ตอบรับเข้าร่วมงาน')).toBeVisible();
  await page.locator('.invitation-mode').scrollIntoViewIfNeeded();
  await shot(page, 'invitation-form', project);
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeAttached();
}

/** Sends the prepared letter and opens its draft. */
async function draft(page: Page) {
  await page
    .getByRole('textbox', { name: 'ข้อความถึง AI' })
    .fill('ช่วยร่างหนังสือเชิญ __E2E_FORMAT__\n' + DRAFT);
  const start = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/runs'));
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  const body = (await start).postDataJSON();
  await expect(page.getByText('ReviewOnly')).toBeVisible({ timeout: 15_000 });
  const footer = page.locator('.artifact-footer');
  if (!(await footer.isVisible()))
    await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).first().click();
  await expect(footer).toBeVisible();
  return body;
}

const letterText = async (bytes: Uint8Array | Buffer) =>
  (await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string')).replace(
    /<[^>]+>|\u200b/g,
    '',
  );

test(
  'an invitation goes to several organizations as one letter each, with its QR and answers',
  { tag: '@all-viewports' },
  async ({ page }, info) => {
    const project = info.project.name;
    await signIn(page, `e2e-invitation-${project}`);
    await listRecipients(page, project);
    if (phone(page)) await page.getByRole('button', { name: 'ปิดร่าง', exact: true }).click();
    const sent = await draft(page);
    expect(sent).toMatchObject({ documentTool: 'letter', documentVariant: 'invitation' });
    expect(sent.documentInvitation).toMatchObject({
      rsvpUrl: 'https://example.org/rsvp',
      recipients: [
        { number: 'ศธ 0000/1', recipient: 'คุณหนึ่ง สังเคราะห์' },
        { number: 'ศธ 0000/2', recipient: 'คุณสอง สังเคราะห์' },
      ],
    });
    // The names go beside the request, never in the words the AI reads.
    expect(sent.text).not.toContain('คุณหนึ่ง');
    const set = page.locator('.invitation-set');
    await expect(set).toContainText('หนังสือ 2 ฉบับ');
    await shot(page, 'invitation-draft', project);

    // The register fills the number and addressee of every letter, so nothing is left to confirm.
    await expect(page.getByText(/จุดที่ต้องเติมหรือยืนยัน/)).toHaveCount(0);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'ส่งออก', exact: true }).click();
    const zip = await JSZip.loadAsync(await readFile((await (await download).path())!));
    const names = Object.keys(zip.files);
    expect(names).toEqual([
      expect.stringMatching(/^1-.*คุณหนึ่ง.*\.docx$/),
      expect.stringMatching(/^2-.*คุณสอง.*\.docx$/),
    ]);
    const letters = await Promise.all(
      names.map(async (name) => letterText(await zip.file(name)!.async('uint8array'))),
    );
    expect(letters[0]).toContain('คุณหนึ่ง สังเคราะห์');
    expect(letters[0]).toContain('ศธ 0000/1');
    expect(letters[0]).not.toContain('คุณสอง');
    expect(letters[0]).not.toContain('รอยืนยัน');
    expect(letters[1]).toContain('คุณสอง สังเคราะห์');
    await expect(page.locator('.document-export-info')).toContainText('2 ฉบับ');
    await shot(page, 'invitation-done', project);

    // The page view shows the first letter as it prints, with its QR.
    await page.getByRole('tab', { name: 'หน้ากระดาษ', exact: true }).click();
    const sheet = page.frameLocator('iframe[title="ตัวอย่างหน้ากระดาษ"]');
    await expect(sheet.getByText('ที่ ศธ 0000/1')).toBeVisible();
    await expect(sheet.getByAltText('ตอบรับเข้าร่วมงาน')).toBeVisible();
    await shot(page, 'invitation-page', project);

    // An answer is recorded on the register and stays there after a reload.
    await set.getByRole('button', { name: 'ผู้รับและ QR' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('สถานะตอบรับ').first().selectOption('confirmed');
    await shot(page, 'invitation-answers', project);
    await dialog.getByRole('button', { name: 'บันทึก', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(set).toContainText('ตอบแล้ว 1 ฉบับ');
    await page.reload();
    if (phone(page)) await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).click();
    await page
      .getByRole('button', { name: /^ช่วยร่างหนังสือเชิญ/ })
      .first()
      .click();
    await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).first().click();
    await expect(set).toContainText('ตอบแล้ว 1 ฉบับ');
  },
);

test('a prepared invitation is still whole after opening another page first', async ({ page }, info) => {
  const project = info.project.name;
  await signIn(page, `e2e-invitation-later-${project}`);
  await listRecipients(page, project);
  const task = page.url();
  // Browser history keeps the same page session, as the app's own menu does.
  await page.goBack();
  await expect(page.getByRole('navigation', { name: 'ประเภทเอกสาร' })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(task);
  if (phone(page)) {
    const close = page.getByRole('button', { name: 'ปิดร่าง', exact: true });
    if (await close.isVisible()) await close.click();
  }
  const sent = await draft(page);
  expect(sent.documentInvitation.recipients).toHaveLength(2);
});

test(
  'answers from the Google Form go to the matching letters once the employee agrees',
  { tag: '@all-viewports' },
  async ({ page }, info) => {
    const project = info.project.name;
    await signIn(page, `e2e-invitation-answers-${project}`);
    const link = 'https://docs.google.com/forms/d/e/synthetic/viewform';
    await page.route(GATEWAY + '/api/google/form-answers', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      expect(route.request().postDataJSON()).toEqual({ link });
      const answer = (n: string, a: string) => ({ at: '2027-01-02T00:00:00Z', values: { n, a } });
      await route.fulfill({
        headers: { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' },
        json: {
          questions: [
            { id: 'n', title: 'ชื่อ' },
            { id: 'a', title: 'จะมาร่วมไหม', options: ['มาร่วม', 'ไม่สะดวก'] },
          ],
          answers: [answer('หนึ่ง สังเคราะห์', 'มาร่วม'), answer('ผู้ช่วยของคุณสอง', 'ไม่สะดวก')],
          more: false,
        },
      });
    });
    await listRecipients(page, project);
    if (phone(page)) await page.getByRole('button', { name: 'ปิดร่าง', exact: true }).click();
    await draft(page);
    const set = page.locator('.invitation-set');
    await set.getByRole('button', { name: 'ผู้รับและ QR' }).click();
    const dialog = page.getByRole('dialog');
    const pull = dialog.getByRole('button', { name: 'ดึงคำตอบจาก Google Forms' });
    // Another site's answers cannot be read, so nothing is offered for its link.
    await expect(pull).toHaveCount(0);
    await dialog.getByLabel('ลิงก์ตอบรับเข้าร่วมงาน').fill(link);
    await pull.click();
    const rowFor = (name: string) => dialog.getByLabel(`ใส่คำตอบของ ${name} ในหนังสือฉบับที่`);
    await expect(rowFor('หนึ่ง สังเคราะห์')).toHaveValue('0');
    await expect(rowFor('ผู้ช่วยของคุณสอง')).toHaveValue('-1');
    // The matches count rows, so removing one below takes the list away instead of filling the wrong letter.
    await dialog.getByRole('button', { name: 'ลบผู้รับลำดับที่ 1' }).click();
    await expect(rowFor('หนึ่ง สังเคราะห์')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'เลิกทำ' }).click();
    await pull.click();
    await rowFor('ผู้ช่วยของคุณสอง').selectOption('1');
    await shot(page, 'invitation-form-answers', project);
    await dialog.getByRole('button', { name: 'ใส่ในทะเบียน 2 รายการ' }).click();
    await expect(dialog.getByLabel('สถานะตอบรับ').nth(0)).toHaveValue('confirmed');
    await expect(dialog.getByLabel('สถานะตอบรับ').nth(1)).toHaveValue('declined');
    await shot(page, 'invitation-form-filled', project);
    await dialog.getByRole('button', { name: 'บันทึก', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(set).toContainText('ตอบแล้ว 2 ฉบับ เข้าร่วม 1 คน');
    // Pulling again finds nothing new.
    await set.getByRole('button', { name: 'ผู้รับและ QR' }).click();
    await pull.click();
    await expect(dialog.getByText('คำตอบทั้ง 2 รายการอยู่ในทะเบียนแล้ว')).toBeVisible();
  },
);
