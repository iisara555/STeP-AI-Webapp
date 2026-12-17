import { expect, test } from '@playwright/test';

const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;

test('Media Studio lists image model, shows quota, generates image via AI, and supports download', async ({
  page,
  isMobile,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('step-theme', 'dark');
  });
  await page.goto('/?demo=1');
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });

  if (isMobile) {
    await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).click();
  }
  await page.getByRole('button', { name: 'สื่อภายใน', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'สื่อภายใน', exact: true })).toBeVisible();

  await expect(page.getByLabel('โมเดลสร้างภาพ')).toBeVisible();
  await expect(page.locator('.studio-ai-bar')).toContainText('โควตาเดือนนี้');

  await page
    .getByLabel(/คำอธิบายภาพโดยตรง/)
    .fill('ภาพประกอบสไตล์มินิมอลโทนเหลืองและเทาเข้ม แสดงทีมงาน STeP ทำงานร่วมกัน');
  await page.getByRole('button', { name: 'สร้างภาพด้วย AI' }).click();

  const img = page.locator('.media-preview.generated img');
  await expect(img).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'ดาวน์โหลดภาพ' })).toBeVisible();
  await expect(page.locator('.media-preview.generated')).toContainText(
    'บันทึกเป็น generated-image-demo-2.png',
  );

  if (SHOT_DIR) {
    await page.screenshot({
      path: `${SHOT_DIR}/${isMobile ? 'media-studio-generate-mobile.png' : 'media-studio-generate-desktop.png'}`,
      fullPage: false,
    });
  }
});
