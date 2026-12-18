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

test('explicit Plan Mode creates draft plan, allows per-step comment, and approves to execute', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem('step-theme', 'dark');
  });

  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  await signInCloud(page);
  await page.goto(`${APP}/`);

  const textbox = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(textbox).toBeVisible({ timeout: 20_000 });

  // Toggle Plan Mode ON cleanly and submit a planning prompt.
  const options = page.getByRole('button', { name: 'ตัวเลือกแชต' });
  if (await options.isVisible()) await options.click();
  const planToggle = page.getByRole('button', { name: 'วางแผน', exact: true });
  await expect(planToggle).toBeVisible();
  await planToggle.click();
  await expect(planToggle).toHaveAttribute('aria-pressed', 'true');
  const tools = page.getByRole('dialog', { name: 'ตัวเลือกแชต' });
  if (await tools.isVisible()) await tools.getByRole('button', { name: 'ปิด', exact: true }).click();
  await expect(page.getByText(/โหมดวางแผน: AI จะร่างแผนเป็นขั้นตอน/)).toBeVisible();

  await textbox.fill('วางแผนจัดงานเปิดตัวโครงการนวัตกรรม');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();

  // Draft plan card appears in review state.
  await expect(page.getByText('ร่างแผนงาน', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/รอตรวจและอนุมัติ/)).toBeVisible();

  // Add a comment on step 1 before approval.
  await page.getByRole('button', { name: 'เพิ่มหมายเหตุขั้นที่ 1' }).click();
  await page.getByPlaceholder(/ระบุหมายเหตุ/).fill('เน้นอ้างอิงประกาศฉบับล่าสุด');
  await page.getByRole('button', { name: 'บันทึกหมายเหตุ' }).click();
  await expect(page.getByText('เน้นอ้างอิงประกาศฉบับล่าสุด')).toBeVisible();

  await page.screenshot({
    path: `${ARTIFACT_DIR}/pr2-plan-mode-${testInfo.project.name}.png`,
    fullPage: false,
  });

  // Approve and execute.
  await page.getByRole('button', { name: 'อนุมัติและเริ่มทำตามแผน' }).click();
  await expect(page.getByText('เสร็จ 2/2')).toBeVisible({ timeout: 20_000 });
});
