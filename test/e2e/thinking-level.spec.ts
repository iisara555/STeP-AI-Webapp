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
    let offer: { efforts: string[]; default: string | null } = {
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      default: 'medium',
    };
    await page.route('**/api/ai-efforts', (route) => route.fulfill({ json: offer }));
    await page.goto(APP);
    const text = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await expect(text).toBeVisible({ timeout: 20_000 });
    const level = page.getByRole('combobox', { name: /^ระดับการคิดของ AI/ });
    // On a phone the choices sit in the chat options sheet.
    const withOptions = async (act: () => Promise<void>) => {
      await expect(text).toBeVisible({ timeout: 20_000 });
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
      await expect(level).toHaveValue('medium');
      await expect(level.locator('option')).toHaveText([
        'Effort: Low',
        'Effort: Medium',
        'Effort: High',
        'Effort: Extra',
        'Effort: Max',
      ]);
      await level.selectOption({ label: 'Effort: Extra' });
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}.png` });
    });
    await text.fill('ช่วยวิเคราะห์ข้อเสนอโครงการนี้');
    await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
    await expect.poll(() => sent.slice()).toEqual([['ช่วยวิเคราะห์ข้อเสนอโครงการนี้', 'xhigh']]);
    await expect(text).toHaveValue('');
    await withOptions(async () => {
      await expect(level).toHaveValue('xhigh');
      await level.selectOption('medium');
    });
    await text.fill('ขอบคุณ ช่วยสรุปอีกครั้ง');
    await text.press('Enter');
    await expect.poll(() => sent.at(-1)).toEqual(['ขอบคุณ ช่วยสรุปอีกครั้ง', undefined]);
    // The Local LLM has no such choice.
    const source = page.getByRole('combobox', { name: 'แหล่ง AI สำหรับแชต' });
    await withOptions(async () => {
      await source.selectOption('local');
      await expect(level).toHaveCount(0);
    });
    // Only what the model takes is offered, and nothing for a model without levels.
    offer = { efforts: ['low', 'high'], default: null };
    await page.reload();
    await withOptions(async () => {
      await expect(level.locator('option')).toHaveText(['Effort: Default', 'Effort: Low', 'Effort: High']);
      await expect(level).toHaveValue('');
    });
    offer = { efforts: [], default: null };
    await page.reload();
    await withOptions(async () => {
      await expect(source).toBeVisible();
      await expect(level).toHaveCount(0);
    });
  },
);
