import { test, expect, type Page } from '@playwright/test';

// The start page headline that changes with use, in Cloud Workspace mode. The test Gateway answers with a fixed
// synthetic batch in place of the organization's AI. Each check signs in as a brand-new account.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const FIXED = 'เริ่มจากเรื่องไหนดี';
const BATCH = [
  'วันนี้อยากให้ช่วยเรื่องไหนก่อนดี',
  'มีงานไหนให้ช่วยคิดต่อไหม',
  'พร้อมช่วยร่างเอกสารให้แล้ว',
  'เล่าโจทย์วันนี้ให้ฟังหน่อย',
  'เริ่มงานแรกของวันด้วยกันไหม',
];
const ASK = 'ให้ AI อ่านความจำของคุณเพื่อเปลี่ยนหัวข้อนี้ทุกวันไหม';
const SHOTS = process.env.STEP_SHOTS_DIR;
/** For review pictures only (STEP_SHOTS_DIR): after the start splash has faded. */
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const credential = (subject: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
};
const headers = { Origin: APP, 'X-Step-Request': '1' };

/** A fresh account that has seen the tour, with or without one saved memory. */
async function signIn(page: Page, name: string, memory: boolean) {
  const subject = `e2e-tour-${name}-${Date.now().toString(36)}`;
  const session = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers,
    data: { credential: credential(subject) },
  });
  expect(session.ok()).toBe(true);
  expect((await page.request.put(`${GATEWAY}/api/onboarding`, { headers, data: { tour: 1000 } })).ok()).toBe(
    true,
  );
  if (memory)
    expect(
      (
        await page.request.post(`${GATEWAY}/api/memories`, {
          headers,
          data: { title: 'รูปแบบคำตอบ', body: 'ชอบคำตอบสั้น เป็นข้อ ๆ', kind: 'preference' },
        })
      ).ok(),
    ).toBe(true);
}

const headline = (page: Page) => page.locator('.welcome h1');

test('without memories the fixed headline stays and nothing is asked', async ({ page, isMobile }) => {
  await signIn(page, isMobile ? 'plain-phone' : 'plain', false);
  await page.goto(APP + '/');
  await expect(headline(page)).toHaveText(FIXED);
  await page.waitForTimeout(500);
  await expect(page.getByText(ASK)).toHaveCount(0);
});

test('after the OK the headline changes with each visit, and Settings can turn it off', async ({
  page,
  isMobile,
}) => {
  await signIn(page, isMobile ? 'adapt-phone' : 'adapt', true);
  await page.goto(APP + '/');
  await expect(headline(page)).toHaveText(FIXED);
  const ask = page.locator('.start-headline-ask');
  await expect(ask).toContainText(ASK);
  await shot(page, `${isMobile ? 'mobile' : 'desktop'}-1-ask`);
  await ask.getByRole('button', { name: 'ตกลง' }).click();
  await expect(ask).toHaveCount(0);
  // The headline on screen does not change; a written one shows from a later visit.
  await expect(headline(page)).toHaveText(FIXED);
  await expect
    .poll(
      async () => {
        await page.reload();
        await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();
        await page.waitForTimeout(300);
        return BATCH.includes((await headline(page).textContent()) ?? '');
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  const first = await headline(page).textContent();
  await shot(page, `${isMobile ? 'mobile' : 'desktop'}-2-headline`);
  await page.reload();
  await expect(headline(page)).not.toHaveText(first ?? '');
  await expect(headline(page)).toHaveText(new RegExp(BATCH.join('|')));

  // Settings › ความเป็นส่วนตัว holds the same answer.
  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'ความเป็นส่วนตัว' }).click();
  const toggle = page.getByRole('checkbox', { name: 'ใช้เปลี่ยนหัวข้อหน้าเริ่มงานทุกวัน' });
  await expect(toggle).toBeChecked();
  await shot(page, `${isMobile ? 'mobile' : 'desktop'}-3-settings`);
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await page.goto(APP + '/');
  await expect(headline(page)).toHaveText(FIXED);
  await page.waitForTimeout(500);
  await expect(page.getByText(ASK)).toHaveCount(0);
});
