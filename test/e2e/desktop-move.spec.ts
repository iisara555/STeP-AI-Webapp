import { expect, test, type Page } from '@playwright/test';

// "ย้ายงานจาก STeP Desktop": the employee picks the file Desktop saved, and their chats, memories and own Skills are
// here. Synthetic people and text.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };
const SHOTS = process.env.STEP_AUDIT_SHOT_DIR;

async function signIn(page: Page, sub: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = `${part({ alg: 'RS256' })}.${part({ sub, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  const session = await page.request.post(GATEWAY + '/api/auth/session', { headers, data: { credential } });
  expect(session.ok()).toBe(true);
}
const MOVE = {
  format: 'step-desktop-move',
  version: 1,
  chats: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      title: 'ชื่องานสัมมนาจาก Desktop',
      updatedAt: '2026-12-01T03:00:00.000Z',
      messages: [
        { role: 'user', text: 'ช่วยคิดชื่องานสัมมนา' },
        { role: 'assistant', text: 'กล้วยไม้พันดาว' },
      ],
    },
  ],
  memories: [
    { title: 'สไตล์จาก Desktop', body: 'ใช้ภาษาทางการ', kind: 'preference', expires_at: null },
    { title: 'รหัส', body: 'password: hunter2hunter2', kind: 'reference' },
  ],
  skills: [{ name: 'tidy-notes.md', text: '---\nname: tidy-notes\n---\n# ตรวจบันทึก\n\nสรุปเป็นสองข้อ' }],
};
const upload = (value: unknown) => ({
  name: 'step-desktop.json',
  mimeType: 'application/json',
  buffer: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)),
});

test('an employee moves chats, memories and Skills from the file Desktop saved', async ({ page }, info) => {
  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/desktop-move-${name}-${info.project.name}.png` });
  };
  await signIn(page, `e2e-move-${info.project.name}-${Date.now().toString(36)}`);
  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'บัญชีและองค์กร' }).click();
  const card = page.getByRole('region', { name: 'ย้ายงานจาก STeP Desktop' });
  const pick = card.getByLabel('เลือกไฟล์จาก STeP Desktop');

  await pick.setInputFiles(upload('{"schema_version":1}'));
  await expect(card.getByRole('alert')).toContainText('ไม่ใช่ไฟล์ย้ายงาน');

  await pick.setInputFiles(upload(MOVE));
  await expect(card.getByRole('alert')).toHaveCount(0);
  await expect(card.getByLabel('แชต 1 รายการ')).toBeChecked();
  await card.scrollIntoViewIfNeeded();
  await shot('chosen');
  await card.getByRole('button', { name: 'ย้ายมาที่เว็บ' }).click();
  const done = card.getByRole('status');
  await expect(done).toContainText('ย้ายเสร็จแล้ว');
  await expect(done).toContainText('แชต ย้ายแล้ว 1 รายการ');
  await expect(done).toContainText('ความจำ ย้ายแล้ว 1 รายการ ย้ายไม่ได้ 1');
  await shot('done');

  // The same file again adds nothing.
  await pick.setInputFiles(upload(MOVE));
  await card.getByRole('button', { name: 'ย้ายมาที่เว็บ' }).click();
  await expect(done).toContainText('แชต ย้ายแล้ว 0 รายการ มีอยู่แล้ว 1');

  await page.goto(APP + '/memory');
  await expect(page.getByText('สไตล์จาก Desktop')).toBeVisible();
  await expect(page.getByText('ย้ายมา', { exact: true })).toBeVisible();
  await page.goto(APP + '/');
  if (info.project.name === 'mobile') await page.getByRole('button', { name: 'เปิดเมนู' }).first().click();
  await page.getByText('ชื่องานสัมมนาจาก Desktop').first().click();
  await expect(page.getByText('กล้วยไม้พันดาว')).toBeVisible();
});
