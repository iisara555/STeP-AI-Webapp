import { test, expect } from '@playwright/test';

// The administrators' monthly AI budget sliders (docs/ai-gateway.md): saved on the test AI gateway, shown in the
// usage report, and back to the settings file with one button.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };

const credential = (subject: string, email: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email, exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
};

test('administrators slide the monthly AI budget, confirm, and can go back to the settings file', async ({
  page,
}, info) => {
  // Both projects share one test AI gateway; only one of them saves, so they never race over the budget file.
  test.skip(info.project.name !== 'desktop', 'saving runs once, on desktop');
  const session = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers,
    data: { credential: credential('e2e-admin', 'admin@step.example') },
  });
  expect(session.ok()).toBe(true);
  const before = await (await page.request.get(`${GATEWAY}/api/admin/ai-budget`, { headers })).json();
  expect(before).toMatchObject({ configured: true, editable: true, saved: null });

  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
  await page.getByRole('tab', { name: 'การใช้จ่ายและโควตา' }).click();
  const card = page.locator('.budget-card');
  await expect(card.getByRole('heading', { name: 'งบ AI รายเดือน' })).toBeVisible();
  await expect(card.getByText('ตามไฟล์ตั้งค่า ai-gateway.json')).toBeVisible();
  await expect(card.getByText(/วงเงิน key ใน OpenRouter/)).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('budget-desktop.png') });

  const org = card.getByRole('slider', { name: 'งบทั้งองค์กรต่อเดือน' });
  const user = card.getByRole('slider', { name: 'งบต่อคนต่อเดือน' });
  await expect(org).toHaveValue(String(before.orgMonthlyUsd));
  await org.fill('30');
  await user.fill('4.5');
  // Above the key's own $20 limit: the page says AI stops when the key runs out.
  await expect(card.getByText(/AI จะหยุดเมื่อ key หมด/)).toBeVisible();
  await org.fill('15');
  await expect(card.getByText(/AI จะหยุดเมื่อ key หมด/)).toHaveCount(0);
  await card.getByRole('button', { name: 'บันทึกงบ' }).click();
  await card.getByRole('button', { name: 'ยืนยันบันทึกงบ' }).click();
  await expect(card.getByText('บันทึกงบแล้ว (มีผลทันที)')).toBeVisible();
  await expect(card.getByText(/ตั้งจากหน้านี้ โดย admin@step.example/)).toBeVisible();
  const saved = await (await page.request.get(`${GATEWAY}/api/admin/ai-budget`, { headers })).json();
  expect([saved.orgMonthlyUsd, saved.userMonthlyUsd]).toEqual([15, 4.5]);
  await expect(page.getByText(/จากงบ\s*US\$15/)).toBeVisible();

  await card.getByRole('button', { name: /ใช้ค่าจากไฟล์ตั้งค่า/ }).click();
  await expect(card.getByText('กลับไปใช้งบจากไฟล์ตั้งค่าแล้ว (มีผลทันที)')).toBeVisible();
  await expect(org).toHaveValue(String(before.orgMonthlyUsd));
});

test('on a phone the budget sliders fit the screen and are big enough to drag', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'phone layout');
  const session = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers,
    data: { credential: credential('e2e-admin', 'admin@step.example') },
  });
  expect(session.ok()).toBe(true);
  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
  await page.getByRole('tab', { name: 'การใช้จ่ายและโควตา' }).click();
  const card = page.locator('.budget-card');
  const org = card.getByRole('slider', { name: 'งบทั้งองค์กรต่อเดือน' });
  await expect(org).toBeVisible();
  const box = (await org.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(32);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('budget-mobile.png') });
});
