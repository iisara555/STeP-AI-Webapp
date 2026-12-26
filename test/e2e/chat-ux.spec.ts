import { test, expect, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;

function credential(subject = 'e2e-employee') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

async function signInCloud(page: Page, subject = 'e2e-employee') {
  const response = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject) },
  });
  expect(response.ok()).toBe(true);
}

test('user prompt copy/reuse, collapsible activity timeline, queue and interrupt-and-send', async ({
  page,
}, testInfo) => {
  const theme = testInfo.project.name === 'mobile' ? 'light' : 'dark';
  await page.addInitScript((nextTheme) => {
    localStorage.setItem('step-theme', nextTheme);
  }, theme);
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  await signInCloud(page);
  await page.goto(`${APP}/`);

  const textbox = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(textbox).toBeVisible({ timeout: 20_000 });

  // Start a multi-step synthetic run so live SSE activity events flow into the collapsible timeline.
  await textbox.fill('__E2E_ACTIVITY_TIMELINE__ ช่วยตรวจสรุประเบียบการลา');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();

  const timelineSummary = page.locator('.activity-timeline summary');
  await expect(timelineSummary).toBeVisible({ timeout: 15_000 });
  await timelineSummary.click();
  await expect(page.locator('.activity-step').first()).toBeVisible();
  await expect(page.getByText('กำลังค้นหาเอกสารที่เกี่ยวข้อง').first()).toBeVisible();
  await expect(timelineSummary).toContainText('กำลังค้นหาเอกสารที่เกี่ยวข้อง');

  // Queue a follow-up message with Enter while AI is still working.
  await textbox.fill('คำสั่งที่สองรอเข้าคิว');
  await textbox.press('Enter');
  await expect(page.locator('.queued-prompt-banner')).toBeVisible();
  await expect(page.locator('.queued-prompt-banner')).toContainText('เข้าคิวรอส่ง');

  // Typing another message while active reveals Interrupt & Send beside Stop.
  await textbox.fill('คำสั่งแทรกทันที');
  const steerButton = page.locator('button.send.steer');
  await expect(steerButton).toBeVisible();
  await expect(page.locator('button.send.stop')).toBeVisible();

  if (SHOT_DIR) {
    await page.screenshot({
      path: `${SHOT_DIR}/chat-ux-active-${testInfo.project.name}.png`,
      fullPage: false,
    });
  }

  // Click Interrupt & Send to cancel the active run and submit immediately in the same chat.
  await steerButton.click();
  await expect(page.locator('.message.user', { hasText: 'คำสั่งแทรกทันที' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText('ติดต่อฝ่ายบุคคล')).toBeVisible({ timeout: 15_000 });

  // Hover/focus the user message to reveal Copy and Reuse/Edit buttons.
  const userMessage = page.locator('.message.user', { hasText: 'คำสั่งแทรกทันที' });
  await userMessage.hover();
  const reuseButton = userMessage.getByRole('button', { name: 'นำคำสั่งกลับมาแก้ไข' });
  await expect(reuseButton).toBeVisible();
  await expect(userMessage.getByRole('button', { name: 'คัดลอกคำสั่ง' })).toBeVisible();

  if (SHOT_DIR) {
    await page.screenshot({
      path: `${SHOT_DIR}/chat-ux-done-${testInfo.project.name}.png`,
      fullPage: false,
    });
  }

  await reuseButton.click();
  await expect(textbox).toHaveValue('คำสั่งแทรกทันที');
});

test('a queued request stays manual after Stop even when a different run completes', async ({ page }) => {
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  await signInCloud(page);
  await page.goto(APP + '/');
  const textbox = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/runs$/.test(request.url())) sent.push(request.postDataJSON().text);
  });
  await textbox.fill('__E2E_ACTIVITY_TIMELINE__ ช่วยตรวจสรุประเบียบการลา');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(page.locator('.activity-timeline summary')).toBeVisible({ timeout: 15000 });
  const queued = 'คำสั่งที่ต้องรอกดยืนยัน';
  await textbox.fill(queued);
  await expect(page.locator('button.send.steer')).toBeVisible();
  await textbox.press('Enter');
  const banner = page.locator('.queued-prompt-banner');
  await expect(banner).toBeVisible();
  await page.locator('button.send.stop').click();
  const send = banner.getByRole('button', { name: 'ส่งเลย' });
  await expect(send).toBeVisible();
  await textbox.fill('คำถามใหม่ในแชตเดิม');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(page.locator('.message.user', { hasText: 'คำถามใหม่ในแชตเดิม' })).toBeVisible();
  await expect(page.locator('button.send.stop')).toHaveCount(0, { timeout: 15000 });
  await expect(page.getByText('ติดต่อฝ่ายบุคคล').last()).toBeVisible({ timeout: 15000 });
  await expect(send).toBeVisible({ timeout: 15000 });
  expect(sent).not.toContain(queued);
  await send.click();
  await expect.poll(() => sent.filter((text) => text === queued).length).toBe(1);
});

test('a late status read of the stopped run does not hide the answer sent with interrupt-and-send', async ({
  page,
}) => {
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  await signInCloud(page);

  // Hold the status read of the stopped run until the start of the next one has been read by the app, so both land
  // before React has switched to the new run.
  await page.addInitScript(() => {
    const realFetch = window.fetch.bind(window);
    let starts = 0;
    let cancelled = false;
    let held = false;
    let readArrived!: () => void;
    let startRead!: () => void;
    const oldRead = new Promise<void>((done) => (readArrived = done));
    const newStart = new Promise<void>((done) => (startRead = done));
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      const response = await realFetch(input, init);
      if (/\/runs\/[^/]+\/cancel$/.test(url)) cancelled = true;
      else if (/\/runs$/.test(url) && method === 'POST' && ++starts === 2) {
        await oldRead;
        const json = response.json.bind(response);
        response.json = async () => {
          const body = await json();
          startRead();
          return body;
        };
      } else if (cancelled && !held && /\/runs\/run_[^/]+$/.test(url)) {
        held = true;
        document.documentElement.dataset.heldRead = 'true';
        const body = await response.json();
        response.json = async () => body;
        readArrived();
        await newStart;
      }
      return response;
    };
  });

  await page.goto(`${APP}/`);
  const textbox = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(textbox).toBeVisible({ timeout: 20_000 });
  await textbox.fill('__E2E_ACTIVITY_TIMELINE__ ช่วยตรวจสรุประเบียบการลา');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(page.locator('.activity-timeline summary')).toBeVisible({ timeout: 15_000 });
  await textbox.fill('คำสั่งแทรกทันที');
  await page.locator('button.send.steer').click();
  await expect(page.locator('.message.user', { hasText: 'คำสั่งแทรกทันที' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText('ติดต่อฝ่ายบุคคล')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('html')).toHaveAttribute('data-held-read', 'true');
});

test('the tool card names what each tool worked on, marks a failed one, and folds to one line when done', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  await signInCloud(page);
  await page.goto(APP + '/');
  const textbox = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(textbox).toBeVisible({ timeout: 20_000 });
  await textbox.fill('__E2E_TOOL_STEPS__ เบิกเบี้ยเลี้ยงได้วันละเท่าไร');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();

  const card = page.locator('.activity-timeline.has-tools');
  await expect(card.locator('summary')).toContainText('อัตราเบี้ยเลี้ยงสังเคราะห์', { timeout: 15_000 });
  await card.locator('summary').click();
  const rows = card.getByRole('list', { name: 'เครื่องมือที่ AI ใช้' }).getByRole('listitem');
  await expect(rows.first()).toContainText('ค้นเว็บ', { timeout: 10_000 });
  await expect(rows.first()).not.toContainText('กำลังค้นเว็บ');
  const failed = card.locator('.tool-step.failed');
  await expect(failed).toContainText('example.org/travel', { timeout: 10_000 });
  await expect(failed).toContainText('ใช้ครบจำนวนครั้งของงานนี้แล้ว');
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/tool-card-live.png` });

  // Once answered, the card is one line; opening it lists every call.
  const saved = page.locator('.activity-timeline.saved.has-tools');
  await expect(saved.locator('summary')).toContainText('ใช้เครื่องมือ 3 ครั้ง', { timeout: 20_000 });
  await saved.locator('summary').click();
  await expect(saved.locator('.tool-step')).toHaveCount(3);
  await expect(saved.locator('.tool-step.failed')).toHaveCount(1);
  await expect(saved).toContainText('ค่าเดินทางสังเคราะห์.xlsx');
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/tool-card-done.png` });
  expect(pageErrors).toEqual([]);
});
