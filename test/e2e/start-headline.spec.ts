import { test, expect, type Page } from '@playwright/test';

// The start page headline that changes with waiting work, the hour and use, in Cloud Workspace mode. The test Gateway answers with a fixed
// synthetic batch in place of the organization's AI. Each check signs in as a brand-new account.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const MORNING = 'เช้านี้เริ่มจากงานไหนดี';
/** The general lines, once the morning's own line has been shown. */
const GENERAL = /^(วันนี้มีโจทย์อะไร|อยากให้ช่วยเรื่องไหน|ว่ามาได้เลย|เริ่มจากเรื่องไหนดี)$/;
/** A plain Wednesday morning in Bangkok, so the clock's line is the same whenever the tests run. */
const WEDNESDAY = Date.parse('2026-12-23T10:00:00+07:00');
test.beforeEach(({ page }) => page.clock.setFixedTime(WEDNESDAY));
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

test('without memories the headline follows the day and nothing is asked', async ({ page, isMobile }) => {
  await signIn(page, isMobile ? 'plain-phone' : 'plain', false);
  await page.goto(APP + '/');
  await expect(headline(page)).toHaveText(MORNING);
  await page.waitForTimeout(500);
  await expect(page.getByText(ASK)).toHaveCount(0);
  await page.reload();
  await expect(headline(page)).toHaveText(GENERAL);
  // The page left open until the afternoon: what is on screen stays until the person comes back to it.
  const kept = (await headline(page).textContent())!;
  await page.clock.setFixedTime(WEDNESDAY + 4 * 3_600_000);
  await page.waitForTimeout(300);
  await expect(headline(page)).toHaveText(kept);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(headline(page)).toHaveText('บ่ายนี้ให้ช่วยสะสางเรื่องไหน');
});

test('waiting work and a close meeting come before the hour, without names, and typing keeps the line', async ({
  page,
  isMobile,
}) => {
  await signIn(page, isMobile ? 'work-phone' : 'work', false);
  const cors = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };
  const at = (minutes: number) => new Date(WEDNESDAY + minutes * 60_000).toISOString();
  let meetings: unknown[] = [];
  let answer: Promise<unknown> = Promise.resolve();
  await page.route(`${GATEWAY}/api/assistant`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await answer;
    return route.fulfill({
      headers: cors,
      json: {
        available: true,
        enabled: true,
        connectedSources: ['calendar', 'tasks'],
        automations: [
          {
            id: 'morning-brief',
            enabled: true,
            available: true,
            requiredService: 'calendar',
            scheduleLabel: '',
          },
        ],
        lastCheck: { at: at(-10), outcome: 'complete' },
        brief: {
          generatedAt: at(-10),
          dateLabel: 'พ. 23 ธ.ค.',
          headline: '',
          meetingsToday: meetings,
          unreadImportantEmails: [],
          dueTasks: ['งานตัวอย่างหนึ่ง', 'งานตัวอย่างสอง'].map((title, i) => ({
            id: String(i),
            title,
            due: '2026-12-23T00:00:00.000Z',
          })),
          sourcesUsed: ['calendar', 'tasks'],
        },
        suggestions: [],
      },
    });
  });
  await page.goto(APP + '/');
  await expect(headline(page)).toHaveText(/^วันนี้ครบกำหนด\s2\sงาน เริ่มงานไหนก่อน$/);
  // On a narrow phone the line breaks between its phrases, never inside "2 งาน".
  if (isMobile) await page.setViewportSize({ width: 320, height: 700 });
  const phrases = headline(page).locator('span');
  await expect(phrases).toHaveCount(2);
  const boxes = await phrases.evaluateAll((all) => all.map((span) => span.getClientRects().length));
  expect(boxes).toEqual([1, 1]);
  if (isMobile) await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, `${isMobile ? 'mobile' : 'desktop'}-due`);

  meetings = [
    { meetingKey: 'c'.repeat(32), title: 'นัดตัวอย่าง', start: at(25), end: at(85), allDay: false },
  ];
  await page.reload();
  await expect(headline(page)).toHaveText('ใกล้ประชุมแล้ว เตรียมอะไรก่อนดี');
  await shot(page, `${isMobile ? 'mobile' : 'desktop'}-meeting`);

  // The brief arrives after the person started typing: the line they saw stays.
  let release = () => {};
  answer = new Promise<void>((resolve) => (release = resolve));
  await page.reload();
  await expect(headline(page)).toHaveText(MORNING);
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('ช่วยสรุป');
  release();
  await expect(page.getByText('นัดตัวอย่าง')).toBeVisible();
  await expect(headline(page)).toHaveText(MORNING);
});

test('after the OK the headline changes with each visit, and Settings can turn it off', async ({
  page,
  isMobile,
}) => {
  await signIn(page, isMobile ? 'adapt-phone' : 'adapt', true);
  await page.goto(APP + '/');
  await expect(headline(page)).toHaveText(MORNING);
  const ask = page.locator('.start-headline-ask');
  await expect(ask).toContainText(ASK);
  await shot(page, `${isMobile ? 'mobile' : 'desktop'}-1-ask`);
  await ask.getByRole('button', { name: 'ให้อ่านได้' }).click();
  await expect(ask).toHaveCount(0);
  // The headline on screen does not change; a written one shows from a later visit.
  await expect(headline(page)).toHaveText(MORNING);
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
  const toggle = page.getByRole('switch', { name: 'ใช้เปลี่ยนหัวข้อหน้าเริ่มงานทุกวัน' });
  await expect(toggle).toBeChecked();
  await shot(page, `${isMobile ? 'mobile' : 'desktop'}-3-settings`);
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await page.goto(APP + '/');
  await expect(headline(page)).toHaveText(GENERAL);
  await page.waitForTimeout(500);
  await expect(page.getByText(ASK)).toHaveCount(0);
});
