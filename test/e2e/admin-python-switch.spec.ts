import { test, expect } from '@playwright/test';

// The administrators' switch for the AI's Python (docs/python-sandbox.md). The test Gateway has no Python box, so its
// policy says so and the switch stays hidden; a routed answer stands for a server that has the box set up.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };

const credential = (subject: string, email: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email, exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
};

test('the Python switch shows only where the server has the box, and saves like the other tool switches', async ({
  page,
}) => {
  const session = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers,
    data: { credential: credential('e2e-admin', 'admin@step.example') },
  });
  expect(session.ok()).toBe(true);
  const real = await page.request.get(`${GATEWAY}/api/admin/policy`, { headers });
  expect((await real.json()).available).toEqual({ python: false });

  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
  await page.getByRole('tab', { name: 'AI และเครดิต' }).click();
  await expect(page.getByText('เปิดใช้ Web Browser และค้นเว็บ')).toBeVisible();
  await expect(page.getByText('ให้ AI รัน Python')).toHaveCount(0);

  let saved: unknown;
  let tools = { webBrowser: true, googleWrite: true, receiptVision: true, python: true };
  await page.route(`${GATEWAY}/api/admin/policy`, async (route) => {
    if (route.request().method() === 'PUT') {
      saved = route.request().postDataJSON();
      tools = { ...tools, ...(saved as object) };
    }
    await route.fulfill({ json: { editable: true, tools, available: { python: true } } });
  });
  await page.getByRole('button', { name: 'โหลดอีกครั้ง' }).first().click();
  const python = page.getByRole('switch', { name: /ให้ AI รัน Python/ });
  await expect(python).toBeChecked();
  await python.click();
  await page.getByRole('button', { name: 'บันทึก Tool Policy' }).click();
  await page.getByRole('button', { name: 'ยืนยันบันทึกนโยบาย' }).click();
  await expect(page.getByText('บันทึกนโยบายเครื่องมือแล้ว')).toBeVisible();
  expect(saved).toMatchObject({ python: false });
  await expect(python).not.toBeChecked();
});
