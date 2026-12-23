import { test, expect, type Page } from '@playwright/test';

/** Opens the staff guide: beside เปิดร่าง on wide screens; phones keep only the ? button in the bar (no header button). */
async function openGuideInTask(page: Page, isMobile: boolean) {
  const inHeader = page.locator('.topbar').getByRole('button', { name: 'ถามวิธีใช้', exact: true });
  await expect(inHeader).toHaveCount(isMobile ? 0 : 1);
  await page.getByRole('button', { name: 'ถามวิธีใช้', exact: true }).click();
}

test('Word walkthrough highlights the actual controls without exporting', async ({ page, isMobile }) => {
  await page.goto('/?demo=1');
  const menu = page.getByRole('button', { name: 'เปิดเมนู', exact: true });
  if (await menu.isVisible()) await menu.click();
  await page
    .getByRole('navigation', { name: 'เครื่องมือ' })
    .getByRole('button', { name: /เครื่องมือร่างเอกสาร/ })
    .click();
  await page.getByRole('textbox', { name: 'ชื่อเอกสาร / ชื่อโครงการ', exact: true }).fill('ร่างทดสอบ');
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await page
    .getByRole('complementary', { name: 'ผลงาน' })
    .getByRole('button', { name: 'ปิดร่าง', exact: true })
    .click();
  await openGuideInTask(page, isMobile);
  await page.getByRole('dialog', { name: 'ถามวิธีใช้' }).getByRole('searchbox').fill('Word');
  await page.getByRole('button', { name: 'ชี้ปุ่มให้ดู' }).click();
  await page.locator('[data-word-step=open].staff-point').click({ timeout: 5000 });
  await page.locator('[data-word-step=format].staff-point').selectOption('docx', { timeout: 5000 });
  await expect(page.locator('[data-word-step=export].staff-point')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.staff-point')).toHaveCount(0);
});
test('staff guide is local, preserves unsent text and keeps policy questions out of app help', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await composer.fill('ร่างเดิม');
  await page.getByRole('button', { name: 'ถามวิธีใช้', exact: true }).click();
  const guide = page.getByRole('dialog', { name: 'ถามวิธีใช้' });
  const search = guide.getByRole('searchbox');
  await expect(guide.locator('.staff-topic-list button')).toHaveCount(12);
  await search.fill('ขอรหัสผ่านผู้ดูแล');
  await expect(guide.getByText(/คู่มือนี้ช่วยเฉพาะ/)).toBeVisible();
  await search.fill('เบิกได้เท่าไหร่');
  await expect(guide.getByText(/เอกสารองค์กร/)).toBeVisible();
  await search.fill('Calendar');
  await expect(guide.getByText(/Google Workspace/)).toBeVisible();
  await search.fill('เอาร่างนี้ไปแก้ต่อใน Word ยังไง');
  await expect(guide.getByRole('listitem')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(composer).toHaveValue('ร่างเดิม');
  await composer.fill('ส่งออก Word ยังไง');
  await composer.press('Enter');
  await expect(guide.getByRole('button', { name: 'ชี้ปุ่มให้ดู' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(composer).toHaveValue('');
  await page.getByRole('button', { name: 'ถามวิธีใช้', exact: true }).click();
  await search.fill('Word');
  await guide.getByRole('button', { name: 'ชี้ปุ่มให้ดู' }).click();
  await expect(page.getByText(/ยังไม่พบปุ่มที่ใช้ได้/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.staff-instruction')).toHaveCount(0);
});
