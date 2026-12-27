import { expect, test, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };
const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;

async function signIn(page: Page) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = `${part({ alg: 'RS256' })}.${part({ sub: 'e2e-employee', email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  expect(
    (await page.request.post(GATEWAY + '/api/auth/session', { headers, data: { credential } })).ok(),
  ).toBe(true);
}

test('a web page the AI made opens beside the chat and runs in its own closed frame', async ({
  page,
}, info) => {
  await signIn(page);
  await page.goto(APP);
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await composer.fill('ทำหน้าเว็บลูกบาศก์ 3 มิติ __E2E_WEB_APP__');
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();

  const card = page.locator('.workspace-file-card');
  await expect(card).toHaveCount(1, { timeout: 15_000 });
  await expect(card).toContainText('synthetic-cube.html');
  await expect(card).toContainText('หน้าเว็บ');
  if (SHOT_DIR) await card.screenshot({ path: `${SHOT_DIR}/web-app-card-${info.project.name}.png` });

  await card.getByRole('button', { name: 'เปิดลอง synthetic-cube.html' }).click();
  const pane = page.getByRole('region', { name: 'ดูไฟล์ synthetic-cube.html' });
  await expect(pane).toBeVisible();
  const frameEl = pane.locator('iframe.web-app-frame');
  await expect(frameEl).toHaveAttribute('sandbox', 'allow-scripts allow-pointer-lock allow-downloads');
  const frame = page.frameLocator('iframe.web-app-frame');
  await expect(frame.getByText('ลูกบาศก์ทดลอง ลากเพื่อหมุน')).toBeVisible();
  const inside = page.frames().find((f) => f.url().includes('/apps/'))!;
  await expect
    .poll(() => inside.evaluate(() => (window as unknown as { __ok?: string }).__ok))
    .toBe('three 188');
  // The page has an origin of its own: no sign-in, no app data, no network.
  expect(await inside.evaluate(() => self.origin)).toBe('null');
  expect(
    await inside.evaluate(() =>
      fetch('/api/me').then(
        () => 'reached',
        () => 'blocked',
      ),
    ),
  ).toBe('blocked');
  await expect(frameEl).toHaveClass(/loaded/);
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/web-app-open-${info.project.name}.png` });

  await pane.getByRole('button', { name: 'ดูโค้ด' }).click();
  await expect(pane.locator('pre.file-preview-raw')).toContainText("import * as THREE from 'three'");
  await pane.getByRole('button', { name: 'ดูหน้าเว็บ' }).click();
  await expect(frame.getByText('ลูกบาศก์ทดลอง ลากเพื่อหมุน')).toBeVisible();
});

test('an error in a web page shows one line and asks the AI to fix it in the same chat', async ({
  page,
}, info) => {
  await signIn(page);
  await page.goto(APP);
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await composer.fill('ทำหน้าเว็บ __E2E_WEB_APP__:error');
  await page.getByRole('button', { name: 'ส่งคำขอ', exact: true }).click();
  const card = page.locator('.workspace-file-card');
  await expect(card).toHaveCount(1, { timeout: 15_000 });
  await card.getByRole('button', { name: 'เปิดลอง synthetic-broken.html' }).click();
  const pane = page.getByRole('region', { name: 'ดูไฟล์ synthetic-broken.html' });
  await expect(pane.locator('.web-app-error')).toContainText('missingFunction');
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/web-app-error-${info.project.name}.png` });
  await pane.getByRole('button', { name: 'ให้ AI แก้' }).click();
  await expect(composer).toHaveValue(/หน้าเว็บ synthetic-broken\.html มีข้อผิดพลาด/);
});
