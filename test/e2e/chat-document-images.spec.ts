import { expect, test } from '@playwright/test';

const SHOT_DIR = process.env.STEP_AUDIT_SHOT_DIR;

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAE0lEQVR4nGP4z8CAFWBifMRAEQEAP8gECfQ3l9MAAAAASUVORK5CYII=';

function samplePngPayload(name = 'sample-photo.png') {
  return {
    name,
    mimeType: 'image/png',
    buffer: Buffer.from(SAMPLE_PNG_BASE64, 'base64'),
  };
}

test('Documents supports uploading and previewing images cleanly including fullscreen lightbox', async ({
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
  await page.getByRole('button', { name: 'เอกสาร', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'เอกสาร', exact: true })).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles(samplePngPayload('ภาพตัวอย่าง.png'));
  await expect(page.getByRole('button', { name: 'ดูไฟล์ ภาพตัวอย่าง.png', exact: true })).toBeVisible({
    timeout: 10_000,
  });

  await page.getByRole('button', { name: 'ดูไฟล์ ภาพตัวอย่าง.png', exact: true }).click();
  const previewImg = page.locator('img.file-preview-image');
  await expect(previewImg).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => previewImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  if (!isMobile && SHOT_DIR) {
    await page.screenshot({ path: `${SHOT_DIR}/documents-image-preview-desktop.png`, fullPage: false });
  }

  await page.getByRole('button', { name: 'ขยายดู ภาพตัวอย่าง.png', exact: true }).click();
  const lightboxImg = page.locator('img.image-lightbox-img');
  await expect(lightboxImg).toBeVisible();
  await expect.poll(() => lightboxImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole('dialog').getByRole('button', { name: 'ปิด', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Chat shows sent and received images as plain pictures that open large when pressed', async ({
  page,
  isMobile,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('step-theme', 'dark');
  });
  await page.goto('/?demo=1');
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });

  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'แนบไฟล์', exact: true }).click(),
  ]);
  await chooser.setFiles(samplePngPayload('sent-photo.png'));
  const thumb = page.locator('.composer-files img.composer-file-thumb');
  await expect(thumb).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => thumb.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('ช่วยดูภาพนี้และสร้างภาพประกอบ');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();

  const consent = page.getByRole('dialog');
  await expect(consent.getByRole('heading', { name: 'ข้อมูลที่จะให้ AI อ่าน' })).toBeVisible();
  await consent.getByRole('button', { name: 'เริ่มงาน', exact: true }).click();

  const sentImg = page.locator('.message.user .user-message-images .workspace-image-card img');
  await expect(sentImg).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => sentImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

  // Preserve borderless .message.user container invariant in dark theme.
  const userArticleBg = await page
    .locator('.message.user')
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(userArticleBg).toBe('rgba(0, 0, 0, 0)');

  const receivedImg = page.locator('.message.assistant .workspace-image-card img');
  await expect(receivedImg).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => receivedImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  if (SHOT_DIR) {
    await page.screenshot({
      path: `${SHOT_DIR}/${isMobile ? 'chat-images-mobile.png' : 'chat-images-desktop.png'}`,
      fullPage: false,
    });
  }

  // The picture itself is the only control; pressing it opens it large, where it can be saved.
  await expect(page.locator('.workspace-image-card')).toHaveCount(2);
  await expect(page.locator('.workspace-image-card button')).toHaveCount(2);
  await expect(page.locator('.workspace-image-card')).toHaveText(['', '']);
  await page.getByRole('button', { name: 'ขยายภาพ generated-chat-demo.png', exact: true }).click();
  const large = page.getByRole('dialog').locator('img.image-lightbox-img');
  await expect(large).toBeVisible();
  await expect.poll(() => large.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole('dialog').getByRole('button', { name: 'ดาวน์โหลดภาพ' })).toBeVisible();
});
