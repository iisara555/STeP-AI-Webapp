import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };
const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;

test('a Word file the AI made shows as a card that downloads and opens beside the chat', async ({
  page,
}, info) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = `${part({ alg: 'RS256' })}.${part({ sub: 'e2e-employee', email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  expect(
    (await page.request.post(GATEWAY + '/api/auth/session', { headers, data: { credential } })).ok(),
  ).toBe(true);
  await page.goto(APP);
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(composer).toBeVisible();
  await composer.fill('ทำรายงานเป็นไฟล์ Word __E2E_OFFICE_FILE__');
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();

  // The scripted answer arrives at once; the live preview and the saved answer settle into one card.
  await expect(page.locator('.workspace-file-card')).toHaveCount(1, { timeout: 15_000 });
  const card = page.locator('.workspace-file-card');
  await expect(card).toContainText('synthetic-report.docx');
  await expect(card).toContainText('Word');
  await expect(page.getByText('step-file://')).toHaveCount(0);
  if (SHOT_DIR) await card.screenshot({ path: `${SHOT_DIR}/chat-office-file-${info.project.name}.png` });

  const download = page.waitForEvent('download');
  await card.getByRole('button', { name: 'ดาวน์โหลด synthetic-report.docx' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('synthetic-report.docx');
  expect(await readFile((await file.path())!, 'utf8')).toBe('synthetic office file');

  await card.getByRole('button', { name: 'เปิดดู synthetic-report.docx' }).click();
  await expect(page.getByRole('region', { name: 'ดูไฟล์ synthetic-report.docx' })).toBeVisible();
});
