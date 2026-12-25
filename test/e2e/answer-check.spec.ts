import { expect, test } from '@playwright/test';

// Desktop's answer check on the web: it ends some seconds after the answer, so the page reads the task again for it.
// The app built for the Gateway (:5175) against the test Gateway, with this task's messages stubbed.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';

function credential(subject: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

for (const { name, unsupported, text } of [
  {
    name: 'lists what the documents do not support',
    unsupported: [{ claim: 'ลาได้ 99 วัน', reason: 'เอกสารไม่ได้ระบุ' }],
    text: 'ข้อความเหล่านี้ไม่พบในเอกสาร STeP โปรดตรวจก่อนใช้',
  },
  {
    name: 'says so when nothing contradicts the documents',
    unsupported: [],
    text: 'ตรวจกับเอกสาร STeP แล้ว ไม่พบข้อความที่ขัดกับเอกสาร',
  },
])
  test(`the answer check ${name}, without reloading`, async ({ page, isMobile }) => {
    const signedIn = await page.request.post(`${GATEWAY}/api/auth/session`, {
      headers: { Origin: APP, 'X-Step-Request': '1' },
      data: { credential: credential('e2e-research-answer-check') },
    });
    expect(signedIn.ok()).toBe(true);
    const root = '/api/workspaces/ws_' + 'c'.repeat(32);
    const task = root + '/conversations/' + 'd'.repeat(32);
    const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };
    const stub = (path: string, json: () => unknown) =>
      page.route(GATEWAY + path, (route) =>
        route.request().method() === 'GET' ? route.fulfill({ headers, json: json() }) : route.continue(),
      );
    await stub('/api/workspaces', () => [
      {
        id: 'ws_' + 'c'.repeat(32),
        name: 'พื้นที่ทดสอบ',
        createdAt: new Date().toISOString(),
        state: 'active',
      },
    ]);
    await stub(root + '/files', () => []);
    await stub(root + '/runs', () => []);
    await stub(root + '/conversations', () => [
      { id: 'd'.repeat(32), title: 'ถามเรื่องวันลา', status: 'review' },
    ]);
    await stub(task + '/draft', () => ({ text: '', revision: 0 }));
    const startedAt = new Date().toISOString();
    let finished = false;
    await stub(task + '/messages', () => [
      { role: 'user', text: 'ลาพักผ่อนได้กี่วัน', index: 0, at: startedAt },
      {
        role: 'assistant',
        text: 'ลาได้ 99 วัน',
        index: 1,
        at: startedAt,
        ...(finished ? { check: { unsupported } } : { checkPending: startedAt }),
      },
    ]);
    await page.goto(`${APP}/`);
    if (isMobile) await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).click();
    await page.getByText('ถามเรื่องวันลา').first().click();
    await expect(page.getByText('กำลังตรวจคำตอบกับเอกสาร STeP')).toBeVisible();
    finished = true;
    await expect(page.getByText(text)).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText('กำลังตรวจคำตอบกับเอกสาร STeP')).toHaveCount(0);
    for (const item of unsupported) await expect(page.getByText(item.reason)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('answer-check.png') });
  });
