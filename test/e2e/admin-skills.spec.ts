import { test, expect, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const SHOT_DIR = process.env.STEP_CAPTURE_DIR;

function credential(subject: string, email: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({
    sub: subject,
    email,
    name: 'E2E Admin',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.synthetic`;
}

async function signInAdmin(page: Page, theme: 'dark' | 'light') {
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript((nextTheme) => {
    window.localStorage.setItem('step-theme', nextTheme);
  }, theme);
  const res = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential('e2e-admin', 'admin@step.example') },
  });
  expect(res.ok()).toBe(true);
}

test('admin publishes a new org Skill from Settings -> Knowledge -> Skill องค์กร', async ({
  page,
}, testInfo) => {
  const isMobile = testInfo.project.name === 'mobile';
  await signInAdmin(page, isMobile ? 'light' : 'dark');
  await page.goto(`${APP}/settings`, { waitUntil: 'networkidle' });

  await page.getByRole('tab', { name: /คลังความรู้ STeP/ }).click();
  await expect(page.getByRole('tab', { name: 'Skill องค์กร' })).toBeVisible({ timeout: 10_000 });
  await page.getByRole('tab', { name: 'Skill องค์กร' }).click();

  await expect(page.getByText('Skill องค์กร (เผยแพร่จากเว็บ)')).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'ออก Skill ใหม่' }).click();

  const skillKey = isMobile ? 'e2e-mobile-brief' : 'e2e-desktop-brief';
  const skillTitle = isMobile ? 'สรุปข่าวสารมือถือ' : 'สรุปแคมเปญสื่อสาร CC';
  await page.getByLabel('ชื่อ Skill').fill(skillTitle);
  await page.getByLabel('รหัสคำสั่ง (slash key)').fill(skillKey);
  await page.getByLabel('คำอธิบายสั้น').fill('ช่วยจัดโครงสรุปแคมเปญสื่อสารสำหรับทีม');
  await page
    .getByLabel('คำสั่ง Skill (Markdown)')
    .fill('## ขั้นตอน\n1. สรุปเป้าหมายและกลุ่มเป้าหมาย\n2. เสนอช่องทางสื่อสารหลัก\n3. ระบุตัวชี้วัดผลลัพธ์');

  if (SHOT_DIR) {
    await page.screenshot({
      path: `${SHOT_DIR}/admin-skill-editor-${testInfo.project.name}.png`,
      fullPage: false,
    });
  }

  await page.getByRole('button', { name: 'เผยแพร่ทันที' }).click();
  await expect(page.getByText(new RegExp(`เผยแพร่ Skill "${skillTitle}" แล้ว`))).toBeVisible({
    timeout: 10_000,
  });

  if (SHOT_DIR) {
    await page.screenshot({
      path: `${SHOT_DIR}/admin-skills-list-${testInfo.project.name}.png`,
      fullPage: false,
    });
  }
});
