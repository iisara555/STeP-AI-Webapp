// An email card answered from the card: edit the AI draft, make a Gmail draft, undo it, then send with the
// 10-second hold and its "เลิกส่ง". The gateway is stubbed; nothing reaches Gmail or an AI.
import { test, expect } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';

function credential(subject = 'e2e-employee') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

test('an email card makes a Gmail draft, undoes it, and holds a send long enough to stop it', async ({
  page,
  isMobile,
}) => {
  const auth = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential() },
  });
  expect(auth.ok()).toBe(true);
  const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };
  const homeId = 'ws_' + 'd'.repeat(32);
  const stub = (path: string, json: unknown) =>
    page.route(GATEWAY + path, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ headers, json }) : route.continue(),
    );
  await stub('/api/workspaces', [
    { id: homeId, name: 'พื้นที่ทดสอบอีเมล', createdAt: new Date().toISOString(), state: 'active' },
  ]);
  await stub(`/api/workspaces/${homeId}/files`, []);
  await stub(`/api/workspaces/${homeId}/runs`, []);
  await stub(`/api/workspaces/${homeId}/conversations`, []);
  await stub('/api/memories', []);

  const id = 'a'.repeat(32);
  const posts: { action: string; text?: string; tone?: string; at: number }[] = [];
  let done: { state: 'drafted' | 'sent'; at: string } | undefined;
  const state = () => ({
    available: true,
    enabled: true,
    connectedSources: ['gmail'],
    can: { draft: true, send: true, tone: true },
    automations: [],
    quietHours: { enabled: false, start: '18:00', end: '08:00' },
    inQuietHours: false,
    lastCheck: { at: new Date().toISOString(), outcome: 'complete' },
    brief: null,
    suggestions: [
      {
        id,
        kind: 'email-reply',
        source: 'gmail',
        status: 'needs_review',
        aiPrepared: true,
        title: 'ขอเอกสารประกอบการเบิกโครงการอบรม',
        preparedDraft: 'เรียน คุณทดสอบ\nจะส่งเอกสารให้ภายในวันศุกร์\nขอบคุณครับ',
        events: [],
        meta: {
          from: 'คุณทดสอบ',
          replyTo: 'tester@step.example',
          threadId: 'thr1',
          receivedAt: new Date().toISOString(),
        },
        actions: [{ id: 'gmail-draft', label: 'ตรวจแล้วสร้างร่างใน Gmail', prompt: 'x' }],
        ...(done ? { mail: done } : {}),
      },
    ],
  });
  await page.route(`${GATEWAY}/api/assistant**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.continue();
    if (request.method() === 'POST' && request.url().endsWith(`/suggestions/${id}/mail`)) {
      const body = request.postDataJSON();
      posts.push({ ...body, at: Date.now() });
      if (body.action === 'tone')
        return route.fulfill({ headers, json: { text: 'เรียน คุณทดสอบ\nส่งเอกสารภายในศุกร์ครับ' } });
      done =
        body.action === 'undo'
          ? undefined
          : { state: body.action === 'send' ? 'sent' : 'drafted', at: new Date().toISOString() };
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
  const card = dialog.locator('.assistant-card').first();

  await expect(card.getByText('tester@step.example')).toBeVisible();
  const box = card.getByRole('textbox', { name: 'ร่างอีเมล แก้ได้' });
  await expect(box).toHaveValue(/จะส่งเอกสารให้ภายในวันศุกร์/);
  await expect(dialog.getByRole('region', { name: 'เรื่องที่ต้องทำ' }).locator('button.primary')).toHaveCount(
    1,
  );

  await card.getByRole('radio', { name: 'กระชับ' }).click();
  await expect(box).toHaveValue('เรียน คุณทดสอบ\nส่งเอกสารภายในศุกร์ครับ');
  await expect(card.getByRole('radio', { name: 'กระชับ' })).toHaveAttribute('aria-checked', 'true');

  await box.fill('เรียน คุณทดสอบ\nแก้เองแล้ว');
  await card.getByRole('button', { name: 'สร้างร่างใน Gmail' }).click();
  await expect(card.getByText('สร้างร่างแล้ว')).toBeVisible();
  expect(posts.at(-1)).toMatchObject({ action: 'draft', text: 'เรียน คุณทดสอบ\nแก้เองแล้ว' });
  await expect(card.getByRole('link', { name: /เปิดใน Gmail/ })).toHaveAttribute(
    'href',
    'https://mail.google.com/mail/u/0/#all/thr1',
  );
  await expect(dialog.locator('.assistant-headline')).toHaveText('ไม่มีเรื่องค้าง');

  await card.getByRole('button', { name: 'เลิกทำ' }).click();
  await expect(box).toBeVisible();
  expect(posts.at(-1)?.action).toBe('undo');

  // Send, then stop it: nothing reaches the gateway.
  const before = posts.length;
  await card.getByRole('button', { name: 'ส่ง', exact: true }).click();
  await expect(card.getByText(/ส่งถึง tester@step\.example ใน/)).toBeVisible();
  await card.getByRole('button', { name: 'เลิกส่ง' }).click();
  await expect(box).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(posts.length).toBe(before);

  // Send and let the hold run out.
  const pressed = Date.now();
  await card.getByRole('button', { name: 'ส่ง', exact: true }).click();
  await expect(card.getByText(/^ส่งแล้ว/)).toBeVisible({ timeout: 15_000 });
  const send = posts.at(-1)!;
  expect(send.action).toBe('send');
  expect(send.at - pressed).toBeGreaterThanOrEqual(9_500);
  await expect(card.getByRole('button', { name: 'เลิกทำ' })).toHaveCount(0);
});
