// Under an answer: 👎 opens a reason row in place (no dialog), an answer asked again folds the earlier one behind
// ‹ 1/2 ›, and ↻ asks the newest answer again. The Gateway's conversation is stubbed; no AI runs.
import { test, expect } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };

function credential(subject = 'e2e-employee') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

test('a reason row, a folded earlier answer, and ↻ under the newest answer', async ({ page, isMobile }) => {
  const auth = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential() },
  });
  expect(auth.ok()).toBe(true);
  const homeId = 'ws_' + '9'.repeat(32);
  const chat = 'c'.repeat(32);
  const root = `/api/workspaces/${homeId}`;
  const stub = (path: string, json: unknown) =>
    page.route(GATEWAY + path, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ headers, json }) : route.continue(),
    );
  await stub('/api/workspaces', [
    { id: homeId, name: 'พื้นที่ทดสอบ', createdAt: new Date().toISOString(), state: 'active' },
  ]);
  await stub(`${root}/files`, []);
  await stub(`${root}/runs`, []);
  await stub('/api/memories', []);
  await stub(`${root}/conversations`, [{ id: chat, title: 'สรุปรายงานประจำเดือน', status: 'review' }]);
  await stub(`${root}/conversations/${chat}/draft`, { text: '', revision: 0 });
  const at = (m: number) => new Date(Date.now() - (10 - m) * 60_000).toISOString();
  await stub(`${root}/conversations/${chat}/messages`, [
    { role: 'user', text: 'สรุปรายงานประจำเดือน', at: at(0), index: 0 },
    { role: 'assistant', text: 'ฉบับแรก ยาวมาก', at: at(1), index: 1 },
    { role: 'user', text: 'แก้คำตอบก่อนหน้าตามนี้: ยาวไป: สรุปเป็นตาราง', at: at(2), index: 2 },
    { role: 'assistant', text: 'ฉบับสอง เป็นตาราง', at: at(3), index: 3 },
  ]);
  const feedback: unknown[] = [];
  await page.route(`${GATEWAY}${root}/conversations/${chat}/messages/*/feedback`, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.continue();
    feedback.push({ url: route.request().url(), body: route.request().postDataJSON() });
    return route.fulfill({ headers, json: { rating: 'fix' } });
  });

  await page.goto(APP + '/');
  if (isMobile) await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).tap();
  await page
    .getByRole('complementary', { name: 'แถบงาน' })
    .getByRole('button', { name: /สรุปรายงานประจำเดือน/ })
    .first()
    .click();
  const conversation = page.locator('.conversation');
  await expect(conversation.getByText('ฉบับสอง เป็นตาราง')).toBeVisible();
  await expect(conversation.getByText('ฉบับแรก ยาวมาก')).toHaveCount(0);
  await expect(conversation.getByText('แก้คำตอบก่อนหน้าตามนี้', { exact: false })).toHaveCount(0);
  const pager = conversation.getByRole('group', { name: 'คำตอบแต่ละครั้ง' });
  await expect(pager).toContainText('2/2');
  await expect(conversation.getByText('ตอบใหม่: ยาวไป: สรุปเป็นตาราง')).toBeVisible();
  await pager.getByRole('button', { name: 'คำตอบก่อนหน้า' }).click();
  await expect(pager).toContainText('1/2');
  await expect(conversation.getByText('ฉบับแรก ยาวมาก')).toBeVisible();
  await pager.getByRole('button', { name: 'คำตอบถัดไป' }).click();
  await expect(conversation.getByText('ฉบับสอง เป็นตาราง')).toBeVisible();

  // 👎 opens the row under the answer, not a dialog; chips and a note make one line.
  await conversation.getByRole('button', { name: 'ต้องแก้', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const fix = conversation.getByRole('form', { name: 'คำตอบนี้ต้องแก้อะไร' });
  await fix.getByRole('button', { name: 'ภาษาไม่ทางการ' }).click();
  await expect(fix.getByRole('button', { name: 'ภาษาไม่ทางการ' })).toHaveAttribute('aria-pressed', 'true');
  await fix.getByRole('textbox', { name: 'บอกเพิ่ม' }).fill('ใช้คำราชการ');
  await expect(fix.getByRole('checkbox', { name: 'เสนอเป็นบทเรียนถาวร (รอฉันอนุมัติ)' })).toBeVisible();
  await fix.getByRole('button', { name: 'ส่งความเห็น' }).click();
  await expect(fix).toHaveCount(0);
  await expect.poll(() => feedback.length).toBe(1);
  expect(feedback[0]).toMatchObject({ body: { rating: 'fix' } });
  expect(String((feedback[0] as { url: string }).url)).toMatch(/\/messages\/3\/feedback$/);

  // ↻ puts the request to answer again in the composer, through the usual preview.
  await conversation.getByRole('button', { name: 'ตอบใหม่', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toHaveValue(
    'แก้คำตอบก่อนหน้าตามนี้: ตอบใหม่อีกครั้ง',
  );
});
