import { expect, test, type Page } from '@playwright/test';

// "Skill ของฉัน": the AI drafts one from the employee's own words, the employee proposes it, an administrator
// publishes or declines it. Synthetic people and text; the drafting AI is scripted in e2e-gateway.ts.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const headers = { Origin: APP, 'X-Step-Request': '1' };
const SHOTS = process.env.STEP_AUDIT_SHOT_DIR;

async function signIn(page: Page, sub: string, email = 'e2e@step.example') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = `${part({ alg: 'RS256' })}.${part({ sub, email, exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  const session = await page.request.post(GATEWAY + '/api/auth/session', { headers, data: { credential } });
  expect(session.ok()).toBe(true);
}
const shot = async (page: Page, name: string, project: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/staff-skill-${name}-${project}.png` });
};
async function openInbox(page: Page) {
  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: /คลังความรู้ STeP/ }).click();
  await page.getByRole('tab', { name: 'Skill องค์กร' }).click();
  return page.getByRole('region', { name: 'Skill ที่พนักงานเสนอ' });
}

test('an employee has the AI draft a Skill, proposes it, and an administrator publishes it', async ({
  page,
  browser,
}, info) => {
  // Letters and digits: a bare timestamp reads as a 13-digit ID number to the privacy check.
  const id = `${info.project.name}-${Date.now().toString(36)}`;
  const title = `ร่างอีเมลจองห้อง ${id}`;
  await signIn(page, 'e2e-skills-' + id);
  await page.goto(APP + '/skills');
  await page.getByRole('button', { name: 'เพิ่ม Skill ของฉัน' }).click();
  const add = page.getByRole('dialog', { name: 'เพิ่ม Skill ของฉัน' });
  await expect(add.getByRole('button', { name: 'ให้ AI ร่าง Skill' })).toBeDisabled();
  await add.getByLabel('งานนี้คืออะไร และใช้เมื่อไร').fill(title);
  await add.getByLabel('ทำทีละขั้นอย่างไร').fill('1. ถามวันและเวลา 2. ร่างอีเมลให้หัวหน้าตรวจ');
  await shot(page, 'questions', info.project.name);
  // Closing by mistake loses nothing.
  await add.getByRole('button', { name: 'ปิด' }).click();
  await page.getByRole('button', { name: 'เพิ่ม Skill ของฉัน' }).click();
  await add.getByRole('button', { name: 'ให้ AI ร่าง Skill' }).click();
  await expect(add.getByText('ผ่านมาตรฐาน STeP')).toBeVisible();
  await expect(add.getByLabel('ฉบับร่าง แก้ได้ก่อนบันทึก')).toHaveValue(new RegExp(title));
  await shot(page, 'draft', info.project.name);
  await add.getByRole('button', { name: 'บันทึก Skill' }).click();
  await expect(page.getByRole('status').filter({ hasText: '/personal-synthetic-skill' })).toBeVisible();

  await page.getByRole('button', { name: 'รายละเอียด ' + title }).click();
  const mine = page.getByRole('dialog', { name: title });
  await mine.getByRole('button', { name: 'เสนอให้องค์กรใช้' }).click();
  await expect(mine.getByRole('alertdialog')).toContainText('ชื่อ ทีม และอีเมลของคุณ');
  await expect(mine.getByRole('alertdialog')).toContainText('เฉพาะจำนวนรายการ');
  await shot(page, 'propose', info.project.name);
  await mine.getByRole('button', { name: 'ส่งให้ผู้ดูแล' }).click();
  await expect(mine.getByText('รอผู้ดูแลพิจารณา')).toBeVisible();
  await expect(mine.getByRole('button', { name: 'เสนอให้องค์กรใช้' })).toHaveCount(0);

  const other = await browser.newContext({ viewport: page.viewportSize() });
  const admin = await other.newPage();
  await signIn(admin, 'e2e-admin', 'admin@step.example');
  // The administrator sees a pending badge from the start page before opening the inbox.
  await admin.goto(APP + '/');
  if (info.project.name === 'mobile') {
    await admin.getByRole('button', { name: 'เมนู STeP' }).click();
    await expect(admin.getByRole('menuitem', { name: /การตั้งค่า.*รอตรวจ \d+ รายการ/ })).toBeVisible();
    await shot(admin, 'admin-badge', info.project.name);
    await admin.getByRole('menuitem', { name: /การตั้งค่า/ }).click();
  } else {
    const settingsBtn = admin.getByRole('button', { name: /การตั้งค่า \(รอตรวจ \d+ รายการ\)/ });
    await expect(settingsBtn).toBeVisible();
    await shot(admin, 'admin-badge', info.project.name);
    await settingsBtn.click();
  }
  const knowledgeTab = admin.getByRole('tab', { name: /คลังความรู้ STeP.*รอตรวจ \d+ รายการ/ });
  await expect(knowledgeTab).toBeVisible();
  await knowledgeTab.click();
  const orgSkillsTab = admin.getByRole('tab', { name: /Skill องค์กร.*รอตรวจ \d+ รายการ/ });
  await expect(orgSkillsTab).toBeVisible();
  await shot(admin, 'admin-tabs-badge', info.project.name);
  await orgSkillsTab.click();
  const inbox = admin.getByRole('region', { name: 'Skill ที่พนักงานเสนอ' });
  await inbox.getByRole('button', { name: 'ตรวจ ' + title }).click();
  const review = admin.getByRole('dialog', { name: 'Skill ที่เสนอ: ' + title });
  await expect(review.getByText('e2e@step.example')).toBeVisible();
  await expect(review.getByText('ผ่านมาตรฐาน STeP')).toBeVisible();
  await shot(admin, 'review', info.project.name);
  // A key the organization already uses is refused inside the dialog, and the Skill there stays as it was.
  await review.getByLabel('รหัสคำสั่ง (slash key)').fill('step-copywriting');
  await review.getByRole('button', { name: 'เผยแพร่ทันที' }).click();
  await expect(review.getByText('มี Skill องค์กรใช้รหัสคำสั่งนี้แล้ว')).toBeVisible();
  await review.getByLabel('รหัสคำสั่ง (slash key)').fill('room-' + id);
  await review.getByRole('button', { name: 'เผยแพร่ทันที' }).click();
  await expect(admin.getByText(`เผยแพร่ Skill "${title}" แล้ว`, { exact: false })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'ตรวจ ' + title })).toHaveCount(0);
  await other.close();

  await page.reload();
  await page
    .getByRole('button', { name: 'รายละเอียด ' + title })
    .first()
    .click();
  await expect(page.getByRole('dialog', { name: title })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
  ).toBe(true);
});

test('a Skill below the Standard is restructured by the AI, declined with a reason, then deleted', async ({
  page,
  browser,
}, info) => {
  // Letters and digits: a bare timestamp reads as a 13-digit ID number to the privacy check.
  const id = `${info.project.name}-${Date.now().toString(36)}`;
  const title = `ตรวจบันทึก ${id}`;
  await signIn(page, 'e2e-skills-fix-' + id);
  await page.goto(APP + '/skills');
  await page.getByRole('button', { name: 'เพิ่ม Skill ของฉัน' }).click();
  const add = page.getByRole('dialog', { name: 'เพิ่ม Skill ของฉัน' });
  await add.getByRole('tab', { name: 'ใช้ไฟล์ที่มี' }).click();
  await add
    .getByLabel('คำแนะนำ Skill')
    .fill(
      `---\nname: tidy-notes\ndescription: ช่วยตรวจบันทึก\n---\n# ${title}\n\nให้สรุปเป็นสองข้อและใส่วันที่`,
    );
  await add.getByRole('button', { name: 'บันทึก Skill' }).click();
  await page.getByRole('button', { name: 'รายละเอียด ' + title }).click();
  const mine = page.getByRole('dialog', { name: title });
  await expect(mine.getByText('ยังไม่ผ่านมาตรฐาน STeP')).toBeVisible();
  await expect(mine.getByRole('button', { name: 'เสนอให้องค์กรใช้' })).toHaveCount(0);
  await shot(page, 'below-standard', info.project.name);
  await mine.getByRole('button', { name: 'ให้ AI แก้ตามมาตรฐาน' }).click();
  await expect(mine.getByText('เนื้อหาเดิมหายไป 1 บรรทัด')).toBeVisible();
  await expect(mine.getByText('ให้สรุปเป็นสองข้อและใส่วันที่')).toBeVisible();
  await shot(page, 'fixed', info.project.name);
  await mine.getByRole('button', { name: 'บันทึก Skill' }).click();
  await mine.getByRole('button', { name: 'เสนอให้องค์กรใช้' }).click();
  await mine.getByRole('button', { name: 'ส่งให้ผู้ดูแล' }).click();
  await expect(mine.getByText('รอผู้ดูแลพิจารณา')).toBeVisible();

  const other = await browser.newContext({ viewport: page.viewportSize() });
  const admin = await other.newPage();
  await signIn(admin, 'e2e-admin', 'admin@step.example');
  const inbox = await openInbox(admin);
  await inbox.getByRole('button', { name: 'ตรวจ ' + title }).click();
  const review = admin.getByRole('dialog', { name: 'Skill ที่เสนอ: ' + title });
  await review.getByRole('button', { name: 'ไม่รับ', exact: true }).click();
  await review.getByLabel('เหตุผลถึงผู้เสนอ').fill('ซ้ำกับ Skill ที่มีอยู่');
  await review.getByRole('button', { name: 'ยืนยันไม่รับ' }).click();
  await expect(admin.getByRole('button', { name: 'ตรวจ ' + title })).toHaveCount(0);
  await other.close();

  await page.reload();
  await page.getByRole('button', { name: 'รายละเอียด ' + title }).click();
  await expect(mine.getByText('ซ้ำกับ Skill ที่มีอยู่')).toBeVisible();
  await mine.getByRole('button', { name: 'ลบ' }).click();
  await mine.getByRole('button', { name: 'ลบ Skill' }).click();
  await expect(page.getByRole('button', { name: 'รายละเอียด ' + title })).toHaveCount(0);
});
