import { expect, test } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };
const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;

test('ผลงาน lists the file the AI made, opens it beside the list and goes back to its task', async ({
  page,
}, info) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  // A fresh person past setup and tour (e2e-gateway.ts), so each run starts with no ผลงาน.
  const sub = `e2e-research-artifacts-${info.project.name}-${Date.now()}`;
  const credential = `${part({ alg: 'RS256' })}.${part({ sub, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  expect(
    (await page.request.post(GATEWAY + '/api/auth/session', { headers, data: { credential } })).ok(),
  ).toBe(true);

  await page.goto(APP + '/artifacts');
  await expect(page.getByRole('heading', { name: 'ผลงาน', level: 1 })).toBeVisible();
  await expect(page.getByText('ยังไม่มีผลงาน')).toBeVisible();

  await page.goto(APP);
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await composer.fill('ทำรายงานเป็นไฟล์ Word __E2E_OFFICE_FILE__');
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  await expect(page.locator('.workspace-file-card')).toHaveCount(1, { timeout: 15_000 });

  // The sidebar's ผลงาน (in the ☰ menu on a phone).
  if (info.project.name === 'mobile') await page.getByRole('button', { name: 'เปิดเมนู' }).click();
  await page.getByRole('navigation', { name: 'เครื่องมือ' }).getByRole('button', { name: 'ผลงาน' }).click();
  await expect(page).toHaveURL(/\/artifacts$/);
  const card = page.locator('.artifact-card').filter({ hasText: 'synthetic-report.docx' });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Word');
  await expect(page.locator('.artifact-groups').getByRole('region', { name: 'วันนี้' })).toBeVisible();
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/artifacts-${info.project.name}.png` });

  await card.getByRole('button', { name: 'ดู synthetic-report.docx' }).click();
  await expect(page.getByRole('region', { name: 'ดูไฟล์ synthetic-report.docx' })).toBeVisible();
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/artifacts-preview-${info.project.name}.png` });

  const download = page.waitForEvent('download');
  await card.getByRole('button', { name: 'ดาวน์โหลด synthetic-report.docx' }).click();
  expect((await download).suggestedFilename()).toBe('synthetic-report.docx');

  await card.getByRole('button', { name: /^ไปที่งาน / }).click();
  await expect(page).toHaveURL(APP + '/');
  await expect(page.locator('.workspace-file-card')).toContainText('synthetic-report.docx');

  // Deleting asks once, removes the file from the Workspace and leaves ผลงาน empty again.
  await page.goto(APP + '/artifacts');
  await card.getByRole('button', { name: 'ดู synthetic-report.docx' }).click();
  await card.getByRole('button', { name: 'ลบ synthetic-report.docx' }).click();
  const dialog = page.getByRole('dialog', { name: 'ลบไฟล์' });
  await expect(dialog).toContainText('synthetic-report.docx');
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/artifacts-delete-${info.project.name}.png` });
  await dialog.getByRole('button', { name: 'ลบไฟล์' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'ดูไฟล์ synthetic-report.docx' })).toHaveCount(0);
  await expect(page.getByText('ยังไม่มีผลงาน')).toBeVisible();
  await page.reload();
  await expect(page.getByText('ยังไม่มีผลงาน')).toBeVisible();
});
