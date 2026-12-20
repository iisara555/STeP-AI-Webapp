import { test, expect } from '@playwright/test';

// The chat's web panel (docs/browser-actions.md) against the test Gateway, with the task browser's routes stubbed:
// a tab the assistant opened shows in the chat, and "ควบคุมเอง" sends the employee's click, typing and keys.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const TAB = '0b7f6c1e-3a52-4d8e-9f00-5c2a1d3e4f56';
const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };

function credential(subject: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

test('the assistant’s web page shows in the chat and the employee can take over', async ({
  page,
  context,
  isMobile,
}) => {
  const subject = isMobile ? 'e2e-browser-mobile' : 'e2e-browser-desktop';
  const signIn = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject) },
  });
  expect(signIn.ok()).toBe(true);

  // A picture of a synthetic shop page, as the sidecar would send.
  const painter = await context.newPage();
  await painter.setViewportSize({ width: 1280, height: 800 });
  await painter.setContent(
    '<body style="font:32px sans-serif;margin:48px"><h1>ร้านกาแฟ (สังเคราะห์)</h1><button style="font:inherit">เพิ่มลงตะกร้า</button></body>',
  );
  const picture = await painter.screenshot({ type: 'jpeg' });
  await painter.close();

  const inputs: Record<string, unknown>[] = [];
  let open = true;
  await page.route(
    /\/api\/workspaces\/ws_[0-9a-f]{32}\/conversations\/[^/]+\/browser(\/.*)?$/,
    async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS')
        return route.fulfill({
          status: 204,
          headers: {
            ...headers,
            'access-control-allow-methods': 'GET, POST, DELETE',
            'access-control-allow-headers': 'content-type, x-step-request, authorization',
          },
        });
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/screenshot'))
        return route.fulfill({
          status: 200,
          headers: { ...headers, 'content-type': 'image/jpeg' },
          body: picture,
        });
      if (path.endsWith('/input')) {
        inputs.push(request.postDataJSON());
        return route.fulfill({ status: 200, headers, json: { done: true } });
      }
      if (request.method() === 'DELETE') {
        open = false;
        return route.fulfill({ status: 200, headers, json: { closed: true } });
      }
      return route.fulfill({
        status: 200,
        headers,
        json: {
          enabled: true,
          tabs: open
            ? [
                {
                  tab: TAB,
                  url: 'https://shop.example/menu',
                  title: 'ร้านกาแฟ',
                  origin: 'https://shop.example',
                  busy: false,
                },
              ]
            : [],
        },
      });
    },
  );

  await page.goto(APP + '/');
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('ช่วยสั่งกาแฟจากเว็บร้าน');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();

  const panel = page.getByRole('region', { name: 'หน้าเว็บที่ผู้ช่วยเปิด' });
  await expect(panel).toBeVisible({ timeout: 15000 });
  await expect(panel.getByRole('button', { name: /ร้านกาแฟ · shop\.example/ })).toBeVisible();
  const shot = panel.getByRole('img', { name: 'หน้าเว็บ shop.example' });
  await expect(shot).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('panel.png') });

  await panel.getByRole('button', { name: 'ควบคุมเอง' }).click();
  await expect(panel.getByText('ผู้ช่วยไม่เห็นสิ่งที่คุณพิมพ์')).toBeVisible();
  await shot.click({ position: { x: 10, y: 10 } });
  await page.keyboard.type('abc');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => inputs.map((e) => e.type))
    .toEqual(expect.arrayContaining(['click', 'text', 'key']));
  expect(inputs.find((e) => e.type === 'key')).toEqual({ type: 'key', key: 'Enter' });
  expect(
    inputs
      .filter((e) => e.type === 'text')
      .map((e) => e.text)
      .join(''),
  ).toBe('abc');
  const click = inputs.find((e) => e.type === 'click') as { x: number; y: number };
  expect(click.x).toBeGreaterThanOrEqual(0);
  expect(click.x).toBeLessThan(200);
  await page.screenshot({ path: test.info().outputPath('control.png') });

  await panel.getByRole('button', { name: 'ปิดแท็บนี้' }).click();
  await expect(panel).toHaveCount(0);
});

test('a Vault form in the panel sends the PIN and the sign-in to the Gateway, not the chat', async ({
  page,
  isMobile,
}) => {
  const subject = isMobile ? 'e2e-browser-mobile' : 'e2e-browser-desktop';
  const signIn = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject) },
  });
  expect(signIn.ok()).toBe(true);

  const PROMPT = '7c1d2e3f-4a5b-4c6d-8e7f-90a1b2c3d4e5';
  const answers: Record<string, unknown>[] = [];
  await page.route(
    /\/api\/workspaces\/ws_[0-9a-f]{32}\/conversations\/[^/]+\/browser(\/.*)?$/,
    async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS')
        return route.fulfill({
          status: 204,
          headers: {
            ...headers,
            'access-control-allow-methods': 'GET, POST, DELETE',
            'access-control-allow-headers': 'content-type, x-step-request, authorization',
          },
        });
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/screenshot'))
        return route.fulfill({ status: 404, headers, json: { error: 'BROWSER_CLOSED' } });
      if (path.endsWith(`/browser/vault/${PROMPT}`)) {
        const body = request.postDataJSON() as Record<string, unknown>;
        if (body.pin !== '246810')
          return route.fulfill({ status: 403, headers, json: { error: 'VAULT_PIN_WRONG' } });
        answers.push(body);
        return route.fulfill({ status: 200, headers, json: { done: true } });
      }
      return route.fulfill({
        status: 200,
        headers,
        json: {
          enabled: true,
          tabs: [
            {
              tab: TAB,
              url: 'https://mis.example/login',
              title: 'เข้าสู่ระบบ',
              origin: 'https://mis.example',
              busy: false,
            },
          ],
          ...(answers.length
            ? {}
            : { vault: { id: PROMPT, kind: 'login', origin: 'https://mis.example', pin: 'setup' } }),
        },
      });
    },
  );

  await page.goto(APP + '/');
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('ช่วยเข้าระบบเว็บให้หน่อย');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();

  const dialog = page.getByRole('dialog', { name: 'บันทึกบัญชีและเข้าสู่ระบบ' });
  await expect(dialog).toBeVisible({ timeout: 15000 });
  await expect(dialog.getByText('mis.example', { exact: true })).toBeVisible();
  const save = dialog.getByRole('button', { name: 'บันทึกและเข้าสู่ระบบ' });
  await dialog.getByLabel('ชื่อผู้ใช้หรืออีเมล').fill('staff01');
  await dialog.getByLabel('รหัสผ่านของเว็บไซต์นี้').fill('Pw-synthetic-1');
  await dialog.getByLabel('ตั้งรหัส Vault (6 ตัวขึ้นไป)').fill('246810');
  await dialog.getByLabel('ใส่รหัส Vault อีกครั้ง').fill('246811');
  await expect(save).toBeDisabled();
  await dialog.getByLabel('ใส่รหัส Vault อีกครั้ง').fill('246810');
  await page.screenshot({ path: test.info().outputPath('vault-form.png') });
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(answers).toEqual([{ pin: '246810', username: 'staff01', password: 'Pw-synthetic-1' }]);
  // What was typed never shows in the conversation.
  await expect(page.getByText('Pw-synthetic-1')).toHaveCount(0);
});
