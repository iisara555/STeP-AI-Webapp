// Cards that only need a yes or a no carry their two answers; an answer folds the card and waits 6 seconds with
// "เลิกทำ" before it is carried out. The start page answers an AI question with short choices in place.
// The gateway is stubbed; nothing reaches Google or an AI.
import { test, expect, type Page } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };

function credential(subject = 'e2e-employee') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

async function signIn(page: Page, conversations: unknown[] = []) {
  const auth = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential() },
  });
  expect(auth.ok()).toBe(true);
  const homeId = 'ws_' + 'e'.repeat(32);
  const stub = (path: string, json: unknown) =>
    page.route(GATEWAY + path, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ headers, json }) : route.continue(),
    );
  await stub('/api/workspaces', [
    { id: homeId, name: 'พื้นที่ทดสอบ', createdAt: new Date().toISOString(), state: 'active' },
  ]);
  await stub(`/api/workspaces/${homeId}/files`, []);
  await stub(`/api/workspaces/${homeId}/runs`, []);
  await stub(`/api/workspaces/${homeId}/conversations`, conversations);
  await stub('/api/memories', []);
  return homeId;
}

test('a follow-up and an invitation answer from the card, and each answer can be taken back', async ({
  page,
  isMobile,
}) => {
  await signIn(page);
  const followId = 'f'.repeat(32);
  const inviteId = 'b'.repeat(32);
  const posts: { path: string; body: unknown; at: number }[] = [];
  const gone = new Set<string>();
  const start = new Date(Date.now() + 3 * 3600_000).toISOString();
  const end = new Date(Date.now() + 4 * 3600_000).toISOString();
  const state = () => ({
    available: true,
    enabled: true,
    connectedSources: ['calendar'],
    can: { rsvp: true },
    automations: [],
    quietHours: { enabled: false, start: '18:00', end: '08:00' },
    inQuietHours: false,
    lastCheck: { at: new Date().toISOString(), outcome: 'complete' },
    brief: null,
    suggestions: [
      {
        id: followId,
        kind: 'followup-due',
        source: 'workspace',
        priority: 'high',
        title: 'ครบกำหนดติดตาม: ใบเสนอราคาห้องประชุม',
        events: [],
        meta: { followUpId: followId, waitingOn: 'ร้านทดสอบ' },
        actions: [{ id: 'draft-followup', label: 'ร่างข้อความติดตาม', prompt: 'x' }],
      },
      {
        id: inviteId,
        kind: 'invitation',
        source: 'calendar',
        title: 'ประชุมทดสอบแผนงาน',
        events: [{ title: 'ประชุมทดสอบแผนงาน', start, end, allDay: false }],
        actions: [{ id: 'reply-invite', label: 'ช่วยพิจารณาและร่างคำตอบ', prompt: 'x' }],
      },
    ].filter((item) => !gone.has(item.id)),
  });
  await page.route(`${GATEWAY}/api/assistant**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.continue();
    if (request.method() === 'POST') {
      const path = new URL(request.url()).pathname;
      posts.push({ path, body: request.postDataJSON(), at: Date.now() });
      if (path.endsWith(`/followups/${followId}/resolve`)) gone.add(followId);
      if (path.endsWith(`/suggestions/${inviteId}/rsvp`)) gone.add(inviteId);
    }
    return route.fulfill({ headers, json: state() });
  });

  await page.goto(APP + '/');
  if (isMobile) await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).tap();
  await page
    .getByRole('complementary', { name: 'แถบงาน' })
    .getByRole('button', { name: /ผู้ช่วยของฉัน/ })
    .click();
  const dialog = page.getByRole('dialog', { name: 'ผู้ช่วยของฉัน' });
  const feed = dialog.getByRole('region', { name: 'เรื่องที่ต้องทำ' });
  await expect(feed.getByText('ได้คำตอบแล้วหรือยัง')).toBeVisible();
  await expect(feed.locator('button.primary')).toHaveCount(1);
  await expect(dialog.locator('.assistant-headline')).toHaveText('2 เรื่องรอคุณ');

  // "ได้แล้ว", then take it back: nothing reaches the gateway.
  await feed.getByRole('button', { name: 'ได้แล้ว' }).click();
  await expect(feed.getByRole('status').getByText('ได้แล้ว')).toBeVisible();
  await expect(dialog.locator('.assistant-headline')).toHaveText('1 เรื่องรอคุณ');
  await feed.getByRole('button', { name: 'เลิกทำ' }).click();
  await expect(feed.getByText('ได้คำตอบแล้วหรือยัง')).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(posts).toHaveLength(0);

  // The invitation: "ไม่สะดวก" goes to Calendar after the hold.
  const pressed = Date.now();
  await feed.getByRole('button', { name: 'ไม่สะดวก' }).click();
  await expect(feed.getByText('แจ้งไม่สะดวกแล้ว')).toBeVisible();
  await expect(feed.getByText('ประชุมทดสอบแผนงาน')).toHaveCount(0, { timeout: 10_000 });
  expect(posts).toHaveLength(1);
  expect(posts[0]!.path).toBe(`/api/assistant/suggestions/${inviteId}/rsvp`);
  expect(posts[0]!.body).toEqual({ response: 'declined' });
  expect(posts[0]!.at - pressed).toBeGreaterThanOrEqual(5_500);
});

test('the start page answers a waiting task’s short AI question in place', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the waiting list sits in the start page menu on phones');
  const homeId = await signIn(page, [
    { id: 'c1', title: 'เบิกค่าที่พักอบรม', status: 'waiting', updatedAt: new Date().toISOString() },
  ]);
  const answers: unknown[] = [];
  await page.route(`${GATEWAY}/api/workspaces/${homeId}/questions**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.continue();
    if (request.method() === 'POST') {
      answers.push(request.postDataJSON());
      return route.fulfill({ headers, json: { ok: true } });
    }
    return route.fulfill({
      headers,
      json: [
        { id: 'q1', sessionId: 'c1', question: 'ค่าที่พักจะเบิกแบบไหน', options: ['เหมาจ่าย', 'ตามจริง'] },
      ],
    });
  });
  await page.route(`${GATEWAY}/api/assistant**`, (route) =>
    route.request().method() === 'OPTIONS'
      ? route.continue()
      : route.fulfill({ headers, json: { available: false, enabled: false, suggestions: [] } }),
  );
  await page.goto(APP + '/');
  const waiting = page.getByRole('region', { name: 'รอคุณดำเนินการ' });
  await expect(waiting.getByText('ค่าที่พักจะเบิกแบบไหน')).toBeVisible();
  await waiting.getByRole('button', { name: 'เหมาจ่าย' }).click();
  await expect(waiting.getByRole('status').getByText('เหมาจ่าย')).toBeVisible();
  await waiting.getByRole('button', { name: 'เลิกทำ' }).click();
  await page.waitForTimeout(500);
  expect(answers).toHaveLength(0);
  await waiting.getByRole('button', { name: 'ตามจริง' }).click();
  await expect.poll(() => answers.length, { timeout: 10_000 }).toBe(1);
  expect(answers[0]).toEqual({ sessionId: 'c1', answer: 'ตามจริง' });
});
