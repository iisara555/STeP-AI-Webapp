import { expect, test, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const SHOTS = process.env.STEP_CAPTURE_DIR;

async function signIn(page: Page) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = `${part({ alg: 'RS256' })}.${part({ sub: 'e2e-employee', email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  const response = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential },
  });
  expect(response.ok()).toBe(true);
}

test(
  'the picked thinking level goes with each request until it is changed back',
  { tag: '@mobile' },
  async ({ page }, testInfo) => {
    await page.route('https://accounts.google.com/gsi/client', (route) =>
      route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
    );
    await signIn(page);
    const sent: unknown[] = [];
    // The browser contract only: a finished synthetic run, with no AI behind it.
    await page.route('**/api/workspaces/*/runs', (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const body = route.request().postDataJSON();
      sent.push([body.text, body.effort]);
      return route.fulfill({
        json: {
          id: 'run_' + '7'.repeat(32),
          sessionId: body.sessionId,
          workspaceId: route.request().url().split('/').at(-2),
          status: 'done',
          startedAt: new Date().toISOString(),
        },
      });
    });
    await page.goto(APP);
    const text = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await expect(text).toBeVisible({ timeout: 20_000 });
    const level = page.getByRole('combobox', { name: 'ระดับการคิดของ AI' });
    // On a phone the choices sit in the chat options sheet.
    const withOptions = async (act: () => Promise<void>) => {
      const open = page.getByRole('button', { name: 'ตัวเลือกแชต' });
      const phone = await open.isVisible();
      if (phone) await open.click();
      await act();
      if (phone)
        await page
          .getByRole('dialog', { name: 'ตัวเลือกแชต' })
          .getByRole('button', { name: 'ปิด', exact: true })
          .click();
    };
    await withOptions(async () => {
      await expect(level).toHaveValue('');
      await level.selectOption('high');
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}.png` });
    });
    await text.fill('ช่วยวิเคราะห์ข้อเสนอโครงการนี้');
    await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
    await expect.poll(() => sent.slice()).toEqual([['ช่วยวิเคราะห์ข้อเสนอโครงการนี้', 'high']]);
    await expect(text).toHaveValue('');
    await withOptions(async () => {
      await expect(level).toHaveValue('high');
      await level.selectOption('');
    });
    await text.fill('ขอบคุณ ช่วยสรุปอีกครั้ง');
    await text.press('Enter');
    await expect.poll(() => sent.at(-1)).toEqual(['ขอบคุณ ช่วยสรุปอีกครั้ง', undefined]);
    // The Local LLM has no such choice.
    await withOptions(async () => {
      const source = page.getByRole('combobox', { name: 'แหล่ง AI สำหรับแชต' });
      if (await source.locator('option[value="local"]').isDisabled()) return;
      await source.selectOption('local');
      await expect(level).toHaveCount(0);
    });
  },
);
