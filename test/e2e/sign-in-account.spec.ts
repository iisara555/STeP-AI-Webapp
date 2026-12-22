import { test, expect, type Page } from '@playwright/test';

// The sign-in page when the phone or browser holds only a personal Google account, or the link was opened inside
// LINE. Google's script is stood in for; nothing reaches Google and no personal account reaches the Gateway.
const APP = 'http://127.0.0.1:5175';
const SHOTS = process.env.STEP_SIGN_IN_SHOTS;

function credential(email: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: 'personal-1', email, exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

async function googleReturns(page: Page, email: string) {
  const token = credential(email);
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `
        window.__gis = { autoDisabled: false };
        window.google = { accounts: { id: {
          initialize(opts) { window.__gis.opts = { hd: opts.hd, auto_select: opts.auto_select }; window.__gis.cb = opts.callback; },
          renderButton(el) {
            el.innerHTML = '<button type="button" style="height:44px;width:240px">ลงชื่อเข้าใช้ด้วย Google</button>';
            el.querySelector('button').addEventListener('click', () => window.__gis.cb({ credential: ${JSON.stringify(token)} }));
          },
          prompt() {},
          disableAutoSelect() { window.__gis.autoDisabled = true; },
        } } };
      `,
    }),
  );
}

test.describe.configure({ mode: 'default' });

test('a personal Google account is named, never sent to the Gateway, and never picked again by itself', async ({
  page,
  isMobile,
}) => {
  const sessions: string[] = [];
  page.on(
    'request',
    (request) => request.url().endsWith('/api/auth/session') && sessions.push(request.method()),
  );
  await googleReturns(page, 'someone@gmail.example');
  await page.goto(APP);
  await page.getByRole('button', { name: 'ลงชื่อเข้าใช้ด้วย Google' }).click();
  const refused = page.getByRole('alert').filter({ hasText: 'someone@gmail.example' });
  await expect(refused).toContainText('ไม่ใช่บัญชี @step.example');
  await expect(refused).toContainText('ใช้บัญชีอื่น');
  const gis = await page.evaluate(() => (window as any).__gis);
  expect(gis.opts.hd).toBe('step.example');
  expect(gis.autoDisabled).toBe(true);
  expect(sessions).toEqual([]);
  if (SHOTS)
    await page.screenshot({ path: `${SHOTS}/${isMobile ? 'mobile' : 'desktop'}-personal-account.png` });
});

test('inside LINE the page asks LINE to open the phone browser, and offers the link if it did not', async ({
  browser,
  isMobile,
}) => {
  test.skip(!isMobile, 'phones only');
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.20.0',
  });
  const page = await context.newPage();
  let gisLoaded = false;
  await page.route('https://accounts.google.com/gsi/client', (route) => {
    gisLoaded = true;
    return route.abort();
  });
  try {
    await page.goto(APP + '/');
    await expect(page).toHaveURL(/openExternalBrowser=1/);
    await expect(page.getByText('เปิดลิงก์นี้ใน Chrome หรือ Safari')).toBeVisible();
    await expect(page.getByRole('button', { name: 'คัดลอกลิงก์' })).toBeVisible();
    expect(gisLoaded).toBe(false);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/mobile-line-in-app.png` });
  } finally {
    await context.close();
  }
});

test('in the phone browser the LINE flag leaves the address', async ({ page }) => {
  await googleReturns(page, 'e2e@step.example');
  await page.goto(APP + '/?openExternalBrowser=1');
  await expect(page.getByRole('button', { name: 'ลงชื่อเข้าใช้ด้วย Google' })).toBeVisible();
  await expect(page).not.toHaveURL(/openExternalBrowser/);
});
