import { test, expect, type Page } from '@playwright/test';

// The AI keeps the person's own memories during a chat (docs/memory-tool.md): each change shows as one quiet line
// under the answers with undo, and the person's switch lives in การตั้งค่า › ข้อมูลและความเป็นส่วนตัว. The synthetic
// AI never calls tools, so the conversation's changes are a stub; the switch uses the real test Gateway.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };
const SHOTS = process.env.STEP_SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
const credential = (subject: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
};

async function signIn(page: Page, name: string) {
  const subject = `e2e-tour-memory-${name}-${Date.now().toString(36)}`;
  const api = { Origin: APP, 'X-Step-Request': '1' };
  expect(
    (
      await page.request.post(`${GATEWAY}/api/auth/session`, {
        headers: api,
        data: { credential: credential(subject) },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (await page.request.put(`${GATEWAY}/api/onboarding`, { headers: api, data: { tour: 1000 } })).ok(),
  ).toBe(true);
}

test('a memory the AI kept shows under the answer and can be undone', async ({ page, isMobile }) => {
  await signIn(page, isMobile ? 'phone' : 'desk');
  const change = {
    id: '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b',
    at: new Date().toISOString(),
    sessionId: 'x',
    action: 'save',
    memoryId: '6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d',
    title: 'สรุปเป็นตาราง',
    undone: false,
  };
  let undone = false;
  await page.route(/\/api\/workspaces\/ws_[0-9a-f]{32}\/conversations\/[^/]+\/memory-changes$/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ headers, json: [{ ...change, undone }] })
      : route.continue(),
  );
  await page.route(`${GATEWAY}/api/memories/changes/${change.id}/undo`, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    undone = true;
    return route.fulfill({ headers, json: { ...change, undone: true } });
  });

  await page.goto(APP + '/');
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('ต่อไปสรุปเป็นตารางเสมอนะ');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  const notices = page.getByRole('list', { name: 'ความจำที่ AI จด' });
  await expect(notices).toBeVisible({ timeout: 15000 });
  await expect(notices.getByRole('button', { name: 'จำไว้แล้ว · สรุปเป็นตาราง' })).toBeVisible();
  await shot(page, isMobile ? 'notice-mobile' : 'notice-desktop');
  await notices.getByRole('button', { name: 'เลิกทำ', exact: true }).click();
  await expect(notices.getByRole('button', { name: 'เลิกทำแล้ว · สรุปเป็นตาราง' })).toBeVisible();
  await expect(notices.getByRole('button', { name: 'เลิกทำ', exact: true })).toHaveCount(0);
  expect(undone).toBe(true);
  await shot(page, isMobile ? 'notice-undone-mobile' : 'notice-undone-desktop');
  // The line's title opens the ความจำ page.
  await notices.getByRole('button', { name: 'เลิกทำแล้ว · สรุปเป็นตาราง' }).click();
  await expect(page).toHaveURL(/\/memory$/);
});

test('the switch in Settings turns the AI keeping memories off and on', async ({ page, isMobile }) => {
  await signIn(page, isMobile ? 'switch-phone' : 'switch-desk');
  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'ความเป็นส่วนตัว' }).click();
  const toggle = page.getByRole('switch', { name: 'ให้ AI จดความจำเองระหว่างคุย' });
  await expect(toggle).toBeChecked();
  await shot(page, isMobile ? 'switch-mobile' : 'switch-desktop');
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  const saved = await page.request.get(`${GATEWAY}/api/memories/auto`, { headers: { Origin: APP } });
  expect(await saved.json()).toEqual({ available: true, on: false });
  await page.reload();
  await page.getByRole('tab', { name: 'ความเป็นส่วนตัว' }).click();
  await expect(page.getByRole('switch', { name: 'ให้ AI จดความจำเองระหว่างคุย' })).not.toBeChecked();
  await page.getByRole('switch', { name: 'ให้ AI จดความจำเองระหว่างคุย' }).click();
  await expect(page.getByRole('switch', { name: 'ให้ AI จดความจำเองระหว่างคุย' })).toBeChecked();
});
