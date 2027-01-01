import { join } from 'node:path';
import { test, expect } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };

const credential = (subject: string, email: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({
    sub: subject,
    email,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.synthetic`;
};

test('administrator rotates OpenRouter API key and configures OpenCode Zen backup provider with live catalog and connection test', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'mutates shared e2e-gateway ai-providers state');

  const session = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers,
    data: { credential: credential('e2e-admin', 'admin@step.example') },
  });
  expect(session.ok()).toBe(true);

  // Ensure clean starting state
  await page.request.delete(`${GATEWAY}/api/admin/ai-providers?id=opencode-zen`, { headers });

  const captureDir = process.env.STEP_CAPTURE_UI_DIR;

  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
  await page.getByRole('tab', { name: 'AI และเครดิต' }).click();

  // 1. OpenRouter card shows masked key hint and supports write-only key rotation
  const orCard = page.locator('section.settings-card').filter({ hasText: 'ยอดใช้ของ API key' });
  await expect(orCard.getByText(/ตั้งค่าแล้ว \(••••-key\)/)).toBeVisible();
  await orCard.getByRole('button', { name: 'เปลี่ยน API Key' }).click();

  const orKeyInput = orCard.getByPlaceholder('sk-or-v1-...');
  await orKeyInput.fill('sk-or-v1-invalid-key-rejected-0000');
  await orCard.getByRole('button', { name: 'ตรวจสอบและบันทึก Key' }).click();
  await expect(orCard.getByText(/OpenRouter ปฏิเสธ API Key นี้/)).toBeVisible();

  await orKeyInput.fill('sk-or-v1-synthetic-e2e-rotated-key-7788');
  await orCard.getByRole('button', { name: 'ตรวจสอบและบันทึก Key' }).click();
  await expect(orCard.getByText(/ตรวจสอบและบันทึก OpenRouter API Key ใหม่แล้ว/)).toBeVisible();
  await expect(orCard.getByText(/ตั้งค่าแล้ว \(••••7788\)/)).toBeVisible();

  // 2. OpenCode Zen Backup Provider form loads live catalog, tests connection, saves, and switches modes
  const backupCard = page
    .locator('section.settings-card')
    .filter({ hasText: 'ผู้ให้บริการ AI สำรอง (OpenCode / ทางเลือกอื่น)' });
  await expect(backupCard).toBeVisible();
  await expect(backupCard.getByLabel('ค่ายผู้ให้บริการ (Preset)')).toHaveValue('opencode-zen');
  await expect(backupCard.getByText(/3 โมเดลที่รองรับ/)).toBeVisible();

  const backupKeyInput = backupCard.getByPlaceholder('วาง OpenCode API Key');
  await backupKeyInput.fill('oc-zen-synthetic-e2e-key-9f2a');
  await backupCard.getByRole('button', { name: 'ทดสอบการเชื่อมต่อ' }).click();
  await expect(backupCard.getByText(/เชื่อมต่อสำเร็จ: โมเดล deepseek-v4\.1-flash/)).toBeVisible();

  if (captureDir) {
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });
    await backupCard.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(captureDir, 'admin_opencode_form_light.png'), fullPage: false });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
    });
    await page.screenshot({ path: join(captureDir, 'admin_opencode_form_dark.png'), fullPage: false });
  }

  await backupCard.getByRole('button', { name: 'บันทึกผู้ให้บริการ' }).click();
  await expect(backupCard.getByText('บันทึกผู้ให้บริการ AI สำรองแล้ว (มีผลทันที)')).toBeVisible();
  await expect(backupCard.getByText('พร้อมสำรองอัตโนมัติ')).toBeVisible();
  await expect(backupCard.getByText(/••••9f2a/)).toBeVisible();

  // Switch to Primary Override and back to Auto-Failover
  await backupCard.getByRole('button', { name: /สลับมาใช้ OpenCode Zen เป็นตัวหลักตอนนี้/ }).click();
  await expect(backupCard.getByText('ใช้อยู่เป็นตัวหลัก')).toBeVisible();

  if (captureDir) {
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });
    await orCard.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(captureDir, 'admin_ai_cards_saved_light.png'), fullPage: false });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
    });
    await page.screenshot({ path: join(captureDir, 'admin_ai_cards_saved_dark.png'), fullPage: false });
  }

  await backupCard.getByRole('button', { name: 'สลับกลับไปใช้ OpenRouter เป็นหลัก' }).click();
  await expect(backupCard.getByText('พร้อมสำรองอัตโนมัติ')).toBeVisible();

  // Clean up so repeated local runs stay idempotent
  await backupCard.getByRole('button', { name: 'ลบ' }).click();
  await expect(backupCard.getByText(/ลบ OpenCode Zen และไฟล์ Key ออกจากเซิร์ฟเวอร์แล้ว/)).toBeVisible();
});
