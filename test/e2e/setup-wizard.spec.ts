import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;

const credential = (subject: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
};
const freshAccount = (name: string) => `e2e-setup-${name}-${Date.now().toString(36)}`;

async function signIn(page: Page, subject: string) {
  const response = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject) },
  });
  expect(response.ok()).toBe(true);
}

test('first-time setup wizard guides a new staff member through 4 steps, saves profile, and replays from Settings', async ({
  page,
  isMobile,
}) => {
  const account = freshAccount(isMobile ? 'wizard-mobile' : 'wizard-desktop');
  await signIn(page, account);
  await page.goto(APP + '/');

  const dialog = page.locator('.setup-wizard');
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog).toContainText('ขั้นตอน 1 / 4');
  await expect(dialog.getByRole('heading', { name: 'ยินดีต้อนรับสู่ STeP AI' })).toBeVisible();

  const axe = await new AxeBuilder({ page }).include('.setup-wizard').analyze();
  expect(axe.violations).toEqual([]);

  if (SHOT_DIR && !isMobile) {
    await page.screenshot({ path: `${SHOT_DIR}/setup-wizard-step1-desktop.png`, fullPage: false });
  }

  // Step 2: Name & Team
  await dialog.getByRole('button', { name: 'ถัดไป' }).click();
  await expect(dialog).toContainText('ขั้นตอน 2 / 4');
  await expect(dialog.getByRole('heading', { name: 'ข้อมูลของคุณและทีม' })).toBeVisible();
  await dialog.getByLabel('ชื่อเรียกของคุณ').fill(isMobile ? 'น้องมินท์' : 'คุณต้น');
  await dialog.getByLabel('ทีมหลักของคุณ').selectOption('cc');

  // Step 3: Assistant & Accent
  await dialog.getByRole('button', { name: 'ถัดไป' }).click();
  await expect(dialog).toContainText('ขั้นตอน 3 / 4');
  await expect(dialog.getByRole('heading', { name: 'ตั้งค่าผู้ช่วยส่วนตัว' })).toBeVisible();
  await dialog.getByLabel('ชื่อผู้ช่วยของคุณ').fill('ลำดวน');
  await dialog.getByRole('radio', { name: /ชวนคิด/ }).click();
  await dialog.getByRole('radio', { name: /ภาษาเหนือ/ }).click();

  if (SHOT_DIR) {
    await page.screenshot({
      path: `${SHOT_DIR}/${isMobile ? 'setup-wizard-mobile.png' : 'setup-wizard-step3-desktop.png'}`,
      fullPage: false,
    });
  }

  // Step 4: Theme & Notifications -> Save and start
  await dialog.getByRole('button', { name: 'ถัดไป' }).click();
  await expect(dialog).toContainText('ขั้นตอน 4 / 4');
  await dialog.getByRole('radio', { name: 'มืด' }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');

  await dialog.getByRole('button', { name: 'บันทึกและเริ่มใช้งาน' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.tour')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();

  // Reloading never re-opens the wizard, and saved profile stays.
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(500);
  await expect(dialog).toHaveCount(0);

  // Replay from Settings -> Account tab works cleanly.
  if (isMobile) {
    await page.getByRole('button', { name: 'เมนู STeP' }).click();
    await page.getByRole('menuitem', { name: 'การตั้งค่า' }).click();
  } else {
    await page.getByRole('button', { name: 'การตั้งค่า', exact: true }).click();
  }
  await page.getByRole('tab', { name: 'บัญชีและองค์กร' }).click();
  await page.getByRole('button', { name: 'เปิดตัวช่วยตั้งค่าเริ่มต้น' }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'ข้ามตอนนี้' }).click();
  await expect(dialog).toHaveCount(0);
});
