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

test('Persona persistence + adapted home greeting + governed learning approval/revision in dark theme', async ({
  page,
  isMobile,
}) => {
  await signInDark(page);

  // Seed one distinct pending proposal per viewport so parallel Desktop/Mobile workers never collide
  const pendingTitle = isMobile ? 'สรุปประเด็นสำคัญ (มือถือ)' : 'รูปแบบสรุปเอกสารองค์กร';
  const pendingRule = isMobile
    ? 'สรุปประเด็นสำคัญบนมือถือเป็นหัวข้อสั้น 3 ข้อพร้อมกำหนดส่ง'
    : 'สรุปข้อเสนอเป็นตารางพร้อมผู้รับผิดชอบและวันครบกำหนดทุกครั้ง';
  const seed = await page.request.post(`${GATEWAY}/api/learning`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: {
      kind: 'procedure',
      title: pendingTitle,
      rule: pendingRule,
      mode: 'pending',
    },
  });
  expect(seed.status()).toBe(201);

  await page.goto(`${APP}/settings`, { waitUntil: 'networkidle' });

  // Update assistant persona fields
  await page.getByLabel('ชื่อเรียกของคุณ').fill('ต้น');
  await page.getByLabel('ชื่อผู้ช่วย').fill('น้องเหนือ');
  await page.getByRole('radio', { name: /คมคาย \(Witty\)/ }).click();
  await page.getByRole('radio', { name: /ภาษาเหนือ/ }).click();

  await page.getByRole('button', { name: 'บันทึกโปรไฟล์และผู้ช่วย' }).click();
  await expect(page.getByText(/ผู้ช่วย: น้องเหนือ · เรียกคุณว่า ต้น/)).toBeVisible({ timeout: 10_000 });

  // Reload to confirm persistence & check adapted home greeting
  await page.goto(APP, { waitUntil: 'networkidle' });
  await expect(page.getByText(/สวัสดีเจ้า คุณต้น · น้องเหนือ/)).toBeVisible({ timeout: 10_000 });

  // Open Memory & Governed Learning page, switch to learning tab
  await page.goto(`${APP}/memory`, { waitUntil: 'networkidle' });
  await page.getByRole('tab', { name: /การเรียนรู้ของผู้ช่วย/ }).click();

  await expect(page.getByText('การเรียนรู้แบบมีผู้ควบคุม', { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByText(pendingTitle)).toBeVisible();

  await page.screenshot({
    path: `${ARTIFACT_DIR}\\${isMobile ? 'pr5-persona-learning-mobile.png' : 'pr5-persona-learning-desktop.png'}`,
  });

  // Approve the seeded pending proposal card specifically -> active, then edit -> revision button appears
  const card = page.locator('article.learning-card').filter({ hasText: pendingTitle }).first();
  await card.getByRole('button', { name: 'อนุมัติให้เริ่มใช้' }).click();
  await expect(page.getByText(/บทเรียนที่กำลังใช้งาน/)).toBeVisible();
  await page
    .getByRole('button', { name: `แก้ไข ${pendingTitle}` })
    .first()
    .click();
  await page.getByRole('textbox', { name: 'หัวข้อสั้น' }).fill(`${pendingTitle} v2`);
  await page.getByRole('button', { name: 'บันทึกเวอร์ชันใหม่' }).click();
  const editedCard = page
    .locator('article.learning-card')
    .filter({ hasText: `${pendingTitle} v2` })
    .first();
  await expect(editedCard.getByRole('button', { name: /ย้อน \(1\)/ })).toBeVisible({ timeout: 10_000 });
  await editedCard.getByRole('button', { name: `ลบ ${pendingTitle} v2` }).click();
});
