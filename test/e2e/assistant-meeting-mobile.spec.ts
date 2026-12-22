import { test, expect } from '@playwright/test';
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
function credential(subject = 'e2e-employee') {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}
const PLACE = 'หอประชุมมหาวิทยาลัยเชียงใหม่';
test.use({ colorScheme: 'dark' });

// A meeting already under way on a phone (owner report 2026-12-18): the inbox uses the full dialog width, the place
// shows once, and the advice fits a meeting in progress instead of "reply to the invite first".
test(
  'phone: a meeting in progress reads once and fits the dialog',
  { tag: '@mobile' },
  async ({ page, isMobile }, info) => {
    test.skip(!isMobile, 'phone layout');
    const r = await page.request.post(`${GATEWAY}/api/auth/session`, {
      headers: { Origin: APP, 'X-Step-Request': '1' },
      data: { credential: credential() },
    });
    expect(r.ok()).toBe(true);
    const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };
    // Noon in Bangkok: the app hides a brief from another day, so "18 minutes ago" on the real clock fails after midnight.
    const now = Date.parse('2026-12-18T12:00:00+07:00');
    await page.clock.setFixedTime(now);
    await page.route(`${GATEWAY}/api/assistant**`, async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.continue();
      if (req.url().includes('/assistant/meetings/'))
        return route.fulfill({
          headers,
          json: {
            location: PLACE + ', สถานที่ตัวอย่าง ' + PLACE + ' 239 ถนนตัวอย่าง 50200 ประเทศไทย',
            original: '',
            truncated: false,
          },
        });
      return route.fulfill({
        headers,
        json: {
          available: true,
          enabled: true,
          connectedSources: ['calendar', 'gmail', 'tasks'],
          automations: [],
          brief: {
            generatedAt: new Date(now - 18 * 60000).toISOString(),
            dateLabel: 'พฤ. 18 ธ.ค.',
            headline: '',
            meetingsToday: [
              {
                meetingKey: 'b'.repeat(32),
                title: 'งานนิทรรศการตัวอย่าง 2026',
                start: new Date(now - 48 * 60000).toISOString(),
                end: new Date(now + 162 * 60000).toISOString(),
                allDay: false,
                waiting: true,
              },
            ],
            unreadImportantEmails: [],
            dueTasks: [],
            sourcesUsed: ['calendar', 'gmail', 'tasks'],
          },
          lastCheck: { at: new Date(now - 18 * 60000).toISOString(), outcome: 'ok' },
          suggestions: [],
        },
      });
    });
    await page.goto(APP);
    await page.getByRole('region', { name: 'สรุปจากผู้ช่วยของฉัน' }).getByRole('button').click();
    const dialog = page.getByRole('dialog', { name: 'ผู้ช่วยของฉัน' });
    const plan = dialog.getByRole('region', { name: 'แผนวันนี้' });
    await expect(plan.getByText('ควรทำก่อน')).toBeVisible();
    const [box, inbox] = await Promise.all([
      dialog.boundingBox(),
      dialog.locator('.active-assistant').boundingBox(),
    ]);
    // The help button no longer floats beside the inbox and squeezes it to two thirds of the width.
    expect(inbox!.width).toBeGreaterThan(box!.width - 48);
    await expect(dialog.getByRole('button', { name: 'ถามวิธีใช้', exact: true })).toBeVisible();
    await expect(plan.getByText(/กำลังประชุม/)).toBeVisible();
    await expect(plan.getByText(/ยังไม่ได้ตอบรับ|ตรวจเวลาว่าง/)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('1-card.png'), animations: 'disabled' });
    await plan.getByRole('button', { name: 'อ่านคำเชิญและสรุปสิ่งที่ต้องเตรียม' }).click();
    await expect(plan.getByText(PLACE, { exact: true })).toBeVisible();
    await expect(plan.getByText(/239/)).toHaveCount(0);
    await expect(plan.getByRole('checkbox', { name: 'จดข้อสรุป ผู้รับผิดชอบ และกำหนดส่ง' })).toBeVisible();
    await expect(plan.getByText(/ตรวจเวลาว่าง|ขอวาระ|ยังไม่พบวาระ|จากคำเชิญ|เครื่องหมายถูก/)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('2-open.png'), animations: 'disabled' });
  },
);
