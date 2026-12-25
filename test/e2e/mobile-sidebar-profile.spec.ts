import { expect, test, type Page } from '@playwright/test';

const CAPTURE_DIR = process.env.STEP_CAPTURE_DIR;

/** The profile row's box and whether the settings gear is the topmost thing at its centre (not covered). */
const footOf = (page: Page) =>
  page.evaluate(() => {
    const aside = document.querySelector('.sidebar.mobile-open') as HTMLElement;
    const row = aside.querySelector('.profile') as HTMLElement;
    const gear = row.querySelector('.settings-button') as HTMLElement;
    const box = row.getBoundingClientRect();
    const g = gear.getBoundingClientRect();
    const hit = document.elementFromPoint(g.left + g.width / 2, g.top + g.height / 2);
    return {
      bottom: Math.round(box.bottom),
      drawerBottom: Math.round(aside.getBoundingClientRect().bottom),
      gearOnTop: !!hit && gear.contains(hit),
      left: Math.round(box.left),
      right: Math.round(box.right),
      drawerLeft: Math.round(aside.getBoundingClientRect().left),
      drawerRight: Math.round(aside.getBoundingClientRect().right),
      scrolls: aside.scrollHeight > aside.clientHeight,
    };
  });

test.describe('Phone menu keeps the profile and settings in reach', () => {
  for (const theme of ['light', 'dark']) {
    test(`profile and settings stay at the foot of the ☰ menu while it scrolls (${theme})`, async ({
      page,
      isMobile,
    }) => {
      test.skip(!isMobile, 'Phone drawer');
      await page.addInitScript((t) => window.localStorage.setItem('step-theme', t), theme);
      // Short enough that the tools and tasks overflow the drawer.
      await page.setViewportSize({ width: 390, height: 520 });
      await page.goto('/?demo=1');
      await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
      await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).click();
      const sidebar = page.locator('.sidebar.mobile-open');
      await expect.poll(() => sidebar.evaluate((el) => getComputedStyle(el).transform)).toBe('none');

      // Opened at the top: the gear is already on screen, at the drawer's foot, without scrolling.
      const top = await footOf(page);
      expect(top.scrolls).toBe(true);
      expect(top.bottom).toBe(top.drawerBottom);
      expect(top.gearOnTop).toBe(true);
      // The row covers the drawer's full width, so tasks passing under it never show beside it.
      expect(top.left).toBe(top.drawerLeft);
      expect(top.right).toBeGreaterThanOrEqual(top.drawerRight - 1);
      await expect(sidebar.getByRole('button', { name: 'การตั้งค่า', exact: true })).toBeInViewport();
      if (CAPTURE_DIR) await page.screenshot({ path: `${CAPTURE_DIR}/menu-top-${theme}.png` });

      // Halfway down, still there.
      await sidebar.evaluate((el) => (el.scrollTop = el.scrollHeight / 3));
      const middle = await footOf(page);
      expect(middle.bottom).toBe(middle.drawerBottom);
      expect(middle.gearOnTop).toBe(true);
      if (CAPTURE_DIR) await page.screenshot({ path: `${CAPTURE_DIR}/menu-middle-${theme}.png` });

      // At the end the task list's last line sits fully above the row, not hidden under it.
      await sidebar.evaluate((el) => (el.scrollTop = el.scrollHeight));
      const end = await page.evaluate(() => {
        const last = document
          .querySelector('.sidebar.mobile-open .sessions')
          ?.lastElementChild?.getBoundingClientRect();
        const row = document.querySelector('.sidebar.mobile-open .profile')!.getBoundingClientRect();
        return last ? { last: Math.round(last.bottom), row: Math.round(row.top) } : null;
      });
      expect(end).not.toBeNull();
      expect(end!.last).toBeLessThanOrEqual(end!.row);

      await sidebar.getByRole('button', { name: 'การตั้งค่า', exact: true }).click();
      await expect(page.locator('.sidebar.mobile-open')).toHaveCount(0);
    });
  }
});
