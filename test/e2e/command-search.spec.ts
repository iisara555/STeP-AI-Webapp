import { test, expect, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const ARTIFACT_DIR = 'C:\\Users\\Itsara\\.gemini\\antigravity\\brain\\cd2f8387-88b7-43c1-9c7d-ca4629253a69';

function credential(subject = 'e2e-employee') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({
    sub: subject,
    email: 'e2e@step.example',
    name: 'E2E Staff',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.synthetic`;
}

async function signInDark(page: Page) {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => {
    window.localStorage.setItem('step-theme', 'dark');
  });
  const res = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential() },
  });
  expect(res.ok()).toBe(true);
}

test('Command Palette searches STeP teams directory & org docs in dark theme', async ({ page, isMobile }) => {
  await signInDark(page);
  await page.goto(APP, { waitUntil: 'networkidle' });

  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'ค้นหารายชื่อ เอกสาร Skill และงาน' });
  await expect(dialog).toBeVisible();

  const searchInput = dialog.getByRole('combobox');
  const query = isMobile ? 'GA' : 'AFP';
  await searchInput.fill(query);

  // Expect live Gateway results for STeP directory team and filter pills
  await expect(dialog.getByText(/รายชื่อ \/ ทีม STeP/)).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByRole('option', { name: new RegExp(query) }).first()).toBeVisible();
  await expect(dialog.getByRole('tab', { name: 'รายชื่อ/ทีม' })).toBeVisible();

  await page.screenshot({
    path: `${ARTIFACT_DIR}\\${isMobile ? 'pr4-search-mobile.png' : 'pr4-search-desktop.png'}`,
  });

  // Switch filter tab to verify filtering works cleanly
  await dialog.getByRole('tab', { name: 'รายชื่อ/ทีม' }).click();
  await expect(dialog.getByRole('option', { name: new RegExp(query) }).first()).toBeVisible();
});
