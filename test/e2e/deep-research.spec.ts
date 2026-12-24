import { test, expect, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;

function credential(subject: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

async function signInCloud(page: Page, subject: string) {
  const response = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject) },
  });
  expect(response.ok()).toBe(true);
}

// "ค้นลึก" (Deep Research): the next message goes as a research run, its progress shows while the web is searched,
// and the report with sources arrives in the chat. The test Gateway's runtime is scripted; no AI or web is used.
test('Deep Research mode sends one research run and shows its progress and report', async ({
  page,
}, testInfo) => {
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  // Each project has its own person, so the daily count of one never limits the other.
  await signInCloud(page, `e2e-research-${testInfo.project.name}-${Date.now()}`);
  const started: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/workspaces\/[^/]+\/runs$/.test(request.url()))
      started.push(request.postDataJSON());
  });
  await page.goto(`${APP}/`);
  const textbox = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(textbox).toBeVisible({ timeout: 20_000 });

  const options = page.getByRole('button', { name: 'ตัวเลือกแชต' });
  if (await options.isVisible()) await options.click();
  const toggle = page.getByRole('button', { name: 'ค้นลึก', exact: true });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('title', /เหลือวันนี้ 3 ครั้ง/);
  // Plan Mode and Deep Research shape the same message: one on turns the other off.
  const plan = page.getByRole('button', { name: 'วางแผน', exact: true });
  await plan.click();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(plan).toHaveAttribute('aria-pressed', 'false');
  const tools = page.getByRole('dialog', { name: 'ตัวเลือกแชต' });
  if (await tools.isVisible()) await tools.getByRole('button', { name: 'ปิด', exact: true }).click();
  await expect(page.getByText(/ค้นลึก: AI ค้นเว็บหลายรอบ/)).toBeVisible();
  if (SHOT_DIR)
    await page.screenshot({
      path: `${SHOT_DIR}/deep-research-mode-${testInfo.project.name}.png`,
      fullPage: false,
    });

  await textbox.fill('แนวทางลดขยะในงานอบรมของหน่วยงานรัฐ');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(page.getByText('ค้นรอบ 1: 4 คำค้น').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/แนวทางลดขยะในงานอบรมเริ่มจากงดภาชนะใช้ครั้งเดียว/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('link', { name: 'ประกาศสังเคราะห์' })).toBeVisible();
  expect(started).toHaveLength(1);
  expect(started[0]).toMatchObject({ workflow: 'research', text: 'แนวทางลดขยะในงานอบรมของหน่วยงานรัฐ' });
  // The mode is for one message, and the count left today goes down.
  await expect(page.getByText(/ค้นลึก: AI ค้นเว็บหลายรอบ/)).toHaveCount(0);
  if (await options.isVisible()) await options.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toHaveAttribute('title', /เหลือวันนี้ 2 ครั้ง/);
  if (SHOT_DIR)
    await page.screenshot({
      path: `${SHOT_DIR}/deep-research-report-${testInfo.project.name}.png`,
      fullPage: false,
    });
});
