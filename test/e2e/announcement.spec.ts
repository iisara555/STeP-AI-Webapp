import { test, expect, type Page } from '@playwright/test';

// The organization's announcement bar. The Gateway is shared by every spec running in parallel, so the employee's
// bar is served by a route here, and the admin writes an announcement that starts far in the future and takes it
// down again: no other spec ever sees a bar.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';

function credential(subject: string, email: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email, exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

async function signIn(page: Page, subject: string, email: string) {
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  const res = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject, email) },
  });
  expect(res.ok()).toBe(true);
}

test('an employee sees the announcement bar and can close it for good', async ({ page }) => {
  const announcement = {
    id: 'e2e-announcement-1',
    title: 'สัปดาห์นี้ลองโมเดลใหม่ได้เต็มที่',
    message: 'ใช้ได้ทุกคนถึงวันศุกร์ (ข้อความสังเคราะห์)',
    endsOn: '2099-12-31',
  };
  await page.route(`${GATEWAY}/api/announcement`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ announcement }) }),
  );
  await signIn(page, 'e2e-employee', 'e2e@step.example');
  await page.goto(APP);

  const bar = page.getByRole('region', { name: 'ประกาศจาก STeP' });
  await expect(bar).toBeVisible({ timeout: 20_000 });
  await expect(bar).toContainText(announcement.title);
  await expect(bar).toContainText(announcement.message);
  await expect(bar).toContainText('ถึง 31 ธ.ค. 2642');

  await bar.getByRole('button', { name: 'ปิดประกาศนี้' }).click();
  await expect(bar).toBeHidden();
  await page.reload();
  await expect(page.getByRole('region', { name: 'ประกาศจาก STeP' })).toBeHidden();
});

test('an administrator writes and takes down the announcement on the admin page', async ({
  page,
}, testInfo) => {
  // One Gateway store: only one project writes it.
  test.skip(testInfo.project.name !== 'desktop', 'the admin writes once, on desktop');
  await signIn(page, 'e2e-admin', 'admin@step.example');
  await page.goto(`${APP}/settings`, { waitUntil: 'networkidle' });
  await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();

  await expect(page.getByRole('heading', { name: 'ประกาศถึงพนักงาน' })).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('หัวข้อ').fill('ทดลองโมเดลใหม่ (สังเคราะห์)');
  await page.getByLabel('เริ่ม').fill('2099-01-01');
  await page.getByLabel('ถึง').fill('2099-01-07');
  await page.getByRole('button', { name: 'ประกาศ', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'จะเริ่มแสดง 1 ม.ค. 2642' })).toBeVisible();

  const stored = await page.request.get(`${GATEWAY}/api/admin/announcement`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
  });
  expect((await stored.json()).announcement).toMatchObject({
    title: 'ทดลองโมเดลใหม่ (สังเคราะห์)',
    startsOn: '2099-01-01',
    endsOn: '2099-01-07',
  });

  await page.getByRole('button', { name: 'เอาประกาศลง' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'เอาประกาศลงแล้ว' })).toBeVisible();
});
