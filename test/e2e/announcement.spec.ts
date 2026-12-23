import { test, expect, type Browser, type Page } from '@playwright/test';

// The administrator's announcement, a popup for every staff member when the web opens (a 16:9 picture, a headline,
// a short line). The announcement is one for the whole test Gateway and a popup would cover other specs' pages, so
// the test saves it to start tomorrow (nobody sees it yet), shows staff pages that saved card through a routed
// GET /api/announcement (the day window and per-person closing are checked in server/test/announcement.test.ts),
// and removes it at the end.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const SHOTS = process.env.STEP_SHOTS_DIR;
const HEADLINE = 'สัปดาห์นี้ลองโมเดลใหม่ได้เต็มที่';
const TEXT = 'ใช้ได้ทุกงานถึงวันศุกร์ ลองแล้วเล่าให้ทีมฟังด้วย';
const headers = { Origin: APP, 'X-Step-Request': '1' };

const credential = (subject: string, email = 'e2e@step.example') => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email, exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
};

async function signIn(page: Page, subject: string, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((t) => localStorage.setItem('step-theme', t), theme);
  const email = subject === 'e2e-admin' ? 'admin@step.example' : 'e2e@step.example';
  const session = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers,
    data: { credential: credential(subject, email) },
  });
  expect(session.ok()).toBe(true);
  if (subject !== 'e2e-admin')
    expect(
      (await page.request.put(`${GATEWAY}/api/onboarding`, { headers, data: { tour: 1000 } })).ok(),
    ).toBe(true);
}

/** A synthetic wide picture (3:2, so the 16:9 crop shows), drawn in the page: no real photo in the repository. */
async function syntheticPicture(page: Page) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1500;
    canvas.height = 1000;
    const ctx = canvas.getContext('2d')!;
    const sky = ctx.createLinearGradient(0, 0, 1500, 1000);
    sky.addColorStop(0, '#ffc709');
    sky.addColorStop(1, '#ff8a3d');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 1500, 1000);
    ctx.fillStyle = '#231f20';
    ctx.beginPath();
    ctx.arc(750, 520, 230, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 120px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('AI', 750, 560);
    return canvas.toDataURL('image/png');
  });
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

async function staffPage(browser: Browser, name: string, mobile: boolean, theme: 'light' | 'dark' = 'light') {
  const context = await browser.newContext(
    mobile
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : { viewport: { width: 1440, height: 1000 } },
  );
  const page = await context.newPage();
  await signIn(page, `e2e-tour-ann-${name}-${Date.now().toString(36)}`, theme);
  return page;
}

test('an administrator posts an announcement; staff see it as a popup once and can close it', async ({
  page,
  browser,
  isMobile,
}) => {
  test.skip(isMobile, 'One Gateway-wide announcement: the desktop run also checks the phone.');
  await signIn(page, 'e2e-admin');
  try {
    await page.goto(APP + '/settings');
    await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
    await page.getByRole('tab', { name: 'สมาชิก' }).click();
    const editor = page.locator('section.announcement-editor');
    await expect(editor.getByRole('heading', { name: 'ประกาศถึงพนักงาน' })).toBeVisible();
    await editor.getByLabel('หัวข้อประกาศ').fill(HEADLINE);
    await editor.getByLabel('ข้อความสั้น').fill(TEXT);
    const tomorrow = new Date(Date.now() + 31 * 3_600_000).toISOString().slice(0, 10);
    await editor.locator('input[type=date]').first().fill(tomorrow);
    await editor.locator('input[type=file]').setInputFiles({
      name: 'promo.png',
      mimeType: 'image/png',
      buffer: await syntheticPicture(page),
    });
    const preview = editor.locator('.announcement-card');
    await expect(preview.locator('img')).toBeVisible();
    // The picture is cropped to 16:9 before it is sent.
    const ratio = await preview
      .locator('img')
      .evaluate((img: HTMLImageElement) => img.naturalWidth / img.naturalHeight);
    expect(ratio).toBeCloseTo(16 / 9, 2);
    await editor.getByRole('button', { name: 'บันทึก', exact: true }).click();
    await expect(editor.getByRole('status')).toHaveText('บันทึกแล้ว');
    await expect(editor.locator('.announcement-state')).toContainText('เริ่มแสดง');
    if (SHOTS) await editor.screenshot({ path: `${SHOTS}/admin-editor.png` });
    const saved = (await (await page.request.get(`${GATEWAY}/api/admin/announcement`, { headers })).json())
      .announcement as { id: string; headline: string; text: string; image: string };
    expect(saved.headline).toBe(HEADLINE);
    expect(saved.image).toMatch(/^[a-f0-9]{32}$/);

    for (const [name, mobile, theme] of [
      ['desktop', false, 'light'],
      ['phone', true, 'light'],
      ['desktop-dark', false, 'dark'],
      ['phone-dark', true, 'dark'],
    ] as const) {
      const staff = await staffPage(browser, name, mobile, theme);
      // The saved card as the Gateway sends it once its first day comes.
      await staff.route(`${GATEWAY}/api/announcement`, (route) =>
        route.fulfill({
          json: {
            announcement: { id: saved.id, headline: saved.headline, text: saved.text, image: saved.image },
          },
        }),
      );
      await staff.goto(APP + '/');
      const popup = staff.getByRole('dialog', { name: 'ประกาศ' });
      await expect(popup).toContainText(HEADLINE);
      await expect(popup).toContainText(TEXT);
      await expect(popup.locator('img')).toBeVisible();
      await shot(staff, `popup-${name}`);
      const dismissed = staff.waitForRequest(
        (r) => r.url() === `${GATEWAY}/api/announcement/dismiss` && r.method() === 'POST',
      );
      await popup.getByRole('button', { name: mobile ? 'ปิดประกาศ' : 'รับทราบ' }).click();
      await expect(popup).toHaveCount(0);
      expect((await dismissed).postDataJSON()).toEqual({ id: saved.id });
      await expect(staff.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();
      await staff.context().close();
    }
  } finally {
    // Leave the start page as other specs expect it.
    expect((await page.request.delete(`${GATEWAY}/api/admin/announcement`, { headers })).ok()).toBe(true);
  }
});
