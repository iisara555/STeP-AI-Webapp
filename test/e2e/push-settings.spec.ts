import { test, expect, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const ARTIFACT_DIR =
  process.env.STEP_AUDIT_SHOT_DIR ||
  'C:/Users/Itsara/.gemini/antigravity/brain/cd2f8387-88b7-43c1-9c7d-ca4629253a69';

function credential(subject = 'e2e-employee') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

async function signInCloud(page: Page, subject = 'e2e-employee') {
  const response = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject) },
  });
  expect(response.ok()).toBe(true);
}

test('Settings account tab displays mobile push notification controls and preferences', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem('step-theme', 'dark');
  });

  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  await signInCloud(page);
  await page.goto(`${APP}/settings`);

  await page.getByRole('tab', { name: 'บัญชีและองค์กร' }).click();
  await expect(page.getByText('การแจ้งเตือนบนมือถือและเบราว์เซอร์')).toBeVisible({ timeout: 20_000 });

  const checkbox = page.getByLabel('แจ้งเมื่อ AI ทำงานเสร็จแล้ว');
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await expect(checkbox).toBeChecked();

  await page.screenshot({
    path: `${ARTIFACT_DIR}/pr3-push-settings-${testInfo.project.name}.png`,
    fullPage: false,
  });
});
