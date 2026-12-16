import { expect, test } from '@playwright/test';

const CAPTURE_DIR = process.env.STEP_CAPTURE_DIR;

test('Keep-alive Chat preserves unsent composer text & avoids private browser storage across page switches', async ({
  page,
  isMobile,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('step-theme', 'dark');
  });
  await page.goto('/?demo=1');

  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(composer).toBeVisible({ timeout: 20_000 });

  const draftPrompt = isMobile
    ? 'ช่วยสรุปวาระประชุมทีมสื่อสาร (มือถือ)'
    : 'ช่วยร่างบันทึกข้อความขออนุมัติจัดอบรม STeP';
  await composer.fill(draftPrompt);

  // Switch away to ความจำ -> Chat & artifact-slot stay hidden cleanly without overlapping.
  if (isMobile) {
    await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).click();
  }
  await page.getByRole('button', { name: 'ความจำ', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ความจำ', exact: true })).toBeVisible();
  await expect(page.locator('.page.chat-page')).toBeHidden();
  await expect(page.locator('.artifact-slot')).toBeHidden();

  // Switch to การตั้งค่า then return to Chat (via mobile Back button on mobile, or เริ่มงานใหม่ / browser back).
  if (isMobile) {
    await page.getByRole('button', { name: 'ย้อนกลับ', exact: true }).click();
  } else {
    await page.goBack();
  }

  await expect(page.locator('.page.chat-page')).toBeVisible();
  await expect(composer).toBeVisible();
  await expect(composer).toHaveValue(draftPrompt);

  // Confirm no private API/session cache is ever written to persistent browser storage.
  const storageAudit = await page.evaluate(() => {
    const keys = [...Object.keys(localStorage), ...Object.keys(sessionStorage)];
    return {
      badKeys: keys.filter((k) => /session\.read|ramcache|messages|conversation/i.test(k)),
    };
  });
  expect(storageAudit.badKeys).toEqual([]);

  if (CAPTURE_DIR) {
    await page.screenshot({
      path: `${CAPTURE_DIR}/${isMobile ? 'fast-nav-chat-preserved-mobile.png' : 'fast-nav-chat-preserved-desktop.png'}`,
    });
  }
});
