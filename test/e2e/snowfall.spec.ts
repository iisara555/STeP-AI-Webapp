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
  // Snow stays in the chat zone: nothing is drawn over the title bar (or the sidebar on a computer).
  await page.waitForTimeout(800);
  const outside = await snow.evaluate((el: HTMLCanvasElement, wide) => {
    const ctx = el.getContext('2d')!;
    const ratio = el.width / window.innerWidth;
    const zone = document.querySelector('.conversation-col')!.getBoundingClientRect();
    const sum = (x: number, y: number, w: number, h: number) => {
      if (w <= 0 || h <= 0) return 0;
      const data = ctx.getImageData(x * ratio, y * ratio, w * ratio, h * ratio).data;
      let alpha = 0;
      for (let i = 3; i < data.length; i += 4) alpha += data[i];
      return alpha;
    };
    return sum(0, 0, window.innerWidth, 30) + (wide ? sum(0, 0, zone.left - 1, window.innerHeight) : 0);
  }, testInfo.project.name === 'desktop');
  expect(outside).toBe(0);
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

test('at Songkran water falls instead, with its own switch', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2027-04-13T10:00:00'));
  await page.goto('/?demo=1');
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('canvas.snowfall')).toBeAttached();
  if (SHOTS) {
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${SHOTS}/songkran-${testInfo.project.name}-light.png` });
    await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${SHOTS}/songkran-${testInfo.project.name}-dark.png` });
  }
  if (testInfo.project.name === 'mobile') {
    await page.getByRole('button', { name: 'เมนู STeP' }).click();
    await page.getByRole('menuitem', { name: 'การตั้งค่า' }).click();
  } else {
    await page.getByRole('button', { name: 'การตั้งค่า', exact: true }).click();
  }
  await page.getByRole('searchbox', { name: 'ค้นหาการตั้งค่า' }).fill('สงกรานต์');
  await page.getByRole('region', { name: 'ผลค้นหาการตั้งค่า' }).getByRole('button').first().click();
  const toggle = page.getByRole('switch', { name: 'ละอองน้ำสงกรานต์' });
  await expect(toggle).toBeChecked();
  await expect(page.getByRole('switch', { name: 'หิมะตก' })).toHaveCount(0);
  await toggle.click();
  await expect(page.locator('canvas.snowfall')).toHaveCount(0);
});

test('the snow keeps its shape and place when the screen height changes (a phone keyboard)', async ({
  page,
}, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-12-24T10:00:00'));
  await page.goto('/?demo=1');
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
  const snow = page.locator('canvas.snowfall');
  await expect(snow).toBeAttached();
  const fit = () =>
    snow.evaluate((el: HTMLCanvasElement) => {
      const rect = el.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      return {
        cssHeight: Math.round(rect.height),
        viewport: window.innerHeight,
        // Drawing buffer and box must agree, or flakes turn into ovals and piles drift off the message box.
        bufferMatches:
          Math.abs(el.height / ratio - rect.height) < 1.5 && Math.abs(el.width / ratio - rect.width) < 1.5,
      };
    });
  const size = page.viewportSize()!;
  for (const height of [Math.round(size.height * 0.55), size.height]) {
    await page.setViewportSize({ width: size.width, height });
    await page.waitForTimeout(700);
    const now = await fit();
    expect(now.cssHeight).toBe(now.viewport);
    expect(now.bufferMatches).toBe(true);
  }
  if (testInfo.project.name === 'mobile' && SHOTS)
    await page.screenshot({ path: `${SHOTS}/snow-mobile-fixed.png` });
});

test('a finger dragged along the message box sweeps its snow away', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'touch only');
  await page.clock.setFixedTime(new Date('2026-12-24T10:00:00'));
  await page.goto('/?demo=1');
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
  const box = (await page.locator('.conversation-col .composer').boundingBox())!;
  const snowAbove = () =>
    page.locator('canvas.snowfall').evaluate((el: HTMLCanvasElement, b) => {
      const ratio = el.width / el.getBoundingClientRect().width;
      const data = el
        .getContext('2d')!
        .getImageData((b.x + 30) * ratio, (b.y - 16) * ratio, (b.width - 60) * ratio, 16 * ratio).data;
      let alpha = 0;
      for (let i = 3; i < data.length; i += 4) alpha += data[i];
      return alpha;
    }, box);
  // Wait until the pile on the message box is drawn (no fixed sleep: slow CI machines draw the first frame later).
  await expect.poll(snowAbove, { timeout: 10_000 }).toBeGreaterThan(0);
  const before = await snowAbove();
  const cdp = await page.context().newCDPSession(page);
  const y = box.y - 4;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 10, y }] });
  for (let n = 1; n <= 20; n++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: box.x + 10 + ((box.width - 20) * n) / 20, y }],
    });
    await page.waitForTimeout(30);
  }
  // The swept pile is gone once the strip holds less than half of the snow it had.
  await expect.poll(snowAbove, { timeout: 5_000 }).toBeLessThan(before * 0.5);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // Falling flakes then build the pile back up. Swept clumps and passing flakes make single readings noisy, so
  // compare with the emptiest reading seen so far and wait (up to a limit) until the pile has clearly grown from it.
  let lowest = Infinity;
  await expect
    .poll(
      async () => {
        const now = await snowAbove();
        lowest = Math.min(lowest, now);
        return now - lowest;
      },
      { timeout: 25_000, intervals: [500] },
    )
    .toBeGreaterThan(before * 0.05);
});
