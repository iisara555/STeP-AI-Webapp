import { test, expect } from '@playwright/test';

const SHOTS = process.env.STEP_CAPTURE_DIR;

test('snow falls in season, never takes a click, and turns off in Settings', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-12-24T10:00:00'));
  await page.goto('/?demo=1');
  const input = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(input).toBeVisible({ timeout: 20_000 });
  const snow = page.locator('canvas.snowfall');
  await expect(snow).toBeAttached();
  expect(await snow.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
  // The composer under the snow still takes typing.
  await input.click();
  await input.fill('ทดสอบ');
  await expect(input).toHaveValue('ทดสอบ');
  if (SHOTS) {
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${SHOTS}/snow-${testInfo.project.name}-light.png` });
    await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${SHOTS}/snow-${testInfo.project.name}-dark.png` });
  }

  if (testInfo.project.name === 'mobile') {
    await page.getByRole('button', { name: 'เมนู STeP' }).click();
    await page.getByRole('menuitem', { name: 'การตั้งค่า' }).click();
  } else {
    await page.getByRole('button', { name: 'การตั้งค่า', exact: true }).click();
  }
  await page.getByRole('searchbox', { name: 'ค้นหาการตั้งค่า' }).fill('หิมะ');
  await page.getByRole('region', { name: 'ผลค้นหาการตั้งค่า' }).getByRole('button').first().click();
  const toggle = page.getByRole('switch', { name: 'หิมะตก' });
  await expect(toggle).toBeChecked();
  if (SHOTS)
    await page
      .locator('.snow-field')
      .screenshot({ path: `${SHOTS}/snow-${testInfo.project.name}-switch.png` });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(snow).toHaveCount(0);
  await page.reload();
  await expect(page.locator('canvas.snowfall')).toHaveCount(0);
});

test('no snow outside the season or when motion is reduced', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-03-10T10:00:00'));
  await page.goto('/?demo=1');
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('canvas.snowfall')).toHaveCount(0);

  await page.clock.setFixedTime(new Date('2026-12-24T10:00:00'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('canvas.snowfall')).toHaveCount(0);
});
