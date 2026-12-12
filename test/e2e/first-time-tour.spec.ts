import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';

// The first-time tour in Cloud Workspace mode (playwright.config.ts serves the Gateway build on :5175 beside the test
// Gateway). Each check signs in as a brand-new e2e-tour-* account; every other test account has seen the tour already.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';

const credential = (subject: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
};
const freshAccount = (name: string) => `e2e-tour-${name}-${Date.now().toString(36)}`;

async function signIn(page: Page, subject: string) {
  const response = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject) },
  });
  expect(response.ok()).toBe(true);
}

test.describe.configure({ mode: 'default' });

test('a new staff member gets the tour once, on any browser, and can skip it', async ({
  page,
  browser,
  isMobile,
}) => {
  const account = freshAccount(isMobile ? 'once-phone' : 'once');
  await signIn(page, account);
  await page.goto(APP + '/');
  const tour = page.getByRole('dialog', { name: 'ยินดีต้อนรับสู่ STeP AI' });
  await expect(tour).toBeVisible();
  await expect(tour).toContainText('1 / 6');
  // Keyboard: the first button has focus, → moves on, ← goes back.
  await expect(tour.getByRole('button', { name: 'เริ่มทัวร์' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'สั่งงานเป็นภาษาไทยธรรมดา' })).toBeVisible();
  await expect(page.locator('.tour-spot')).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(tour).toBeVisible();
  await tour.getByRole('button', { name: 'ข้าม' }).click();
  await expect(page.locator('.tour')).toHaveCount(0);

  // Seen is kept with the account: a reload or a different browser does not show it again.
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.locator('.tour')).toHaveCount(0);
  const other = await browser.newContext(
    isMobile ? { viewport: { width: 390, height: 844 }, isMobile, hasTouch: true } : {},
  );
  const second = await other.newPage();
  await signIn(second, account);
  await second.goto(APP + '/');
  await expect(second.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();
  await second.waitForTimeout(800);
  await expect(second.locator('.tour')).toHaveCount(0);
  await other.close();
});

test('every step points at what it names; on a phone the folded-away tools point at the menu', async ({
  page,
  isMobile,
}) => {
  await signIn(page, freshAccount(isMobile ? 'steps-phone' : 'steps'));
  await page.goto(APP + '/');
  const card = page.locator('.tour-card');
  await expect(card).toBeVisible();
  const seen: [string | null, string | null][] = [];
  for (let i = 0; i < 6; i++) {
    await expect(card).toContainText(`${i + 1} / 6`);
    await page.waitForTimeout(400); // the ring glides to its next target
    const step = await card.getAttribute('data-step');
    const spot = step === 'welcome' ? null : await page.locator('.tour-spot').boundingBox();
    // What sits under the middle of the ring, with the tour itself out of the way.
    const target = await page.evaluate(() => {
      const ring = document.querySelector('.tour-spot')?.getBoundingClientRect();
      if (!ring) return null;
      const tour = document.querySelector<HTMLElement>('.tour')!;
      tour.style.visibility = 'hidden';
      const hit = document
        .elementFromPoint(ring.left + ring.width / 2, ring.top + ring.height / 2)
        ?.closest('[data-tour]')
        ?.getAttribute('data-tour');
      tour.style.visibility = '';
      return hit ?? null;
    });
    // The card stays inside the window and never covers the thing it points at.
    const box = (await card.boundingBox())!;
    const view = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(view.width);
    expect(box.y + box.height).toBeLessThanOrEqual(view.height);
    if (spot) {
      const overlap =
        Math.max(0, Math.min(box.x + box.width, spot.x + spot.width) - Math.max(box.x, spot.x)) *
        Math.max(0, Math.min(box.y + box.height, spot.y + spot.height) - Math.max(box.y, spot.y));
      expect(overlap, `${step} card covers its target`).toBe(0);
    }
    seen.push([step, target]);
    if (i < 5) await card.getByRole('button', { name: i === 0 ? 'เริ่มทัวร์' : 'ถัดไป' }).click();
  }
  expect(seen).toEqual([
    ['welcome', null],
    ['composer', 'composer'],
    ['attach', 'attach'],
    ['skills', isMobile ? 'menu' : 'skills'],
    ['receipt', isMobile ? 'menu' : 'receipt'],
    ['help', 'help'],
  ]);
  // Keyboard hints only where there is a keyboard.
  if (isMobile) await expect(card).not.toContainText('Ctrl+K');
  else await expect(card).toContainText('Ctrl+K');
  await card.getByRole('button', { name: 'เริ่มใช้งาน' }).click();
  await expect(page.locator('.tour')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();
});

test('the tour is readable by screen readers and keeps keyboard focus inside', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard and axe once, on the desktop layout');
  await signIn(page, freshAccount('a11y'));
  await page.goto(APP + '/');
  const dialog = page.getByRole('dialog', { name: 'ยินดีต้อนรับสู่ STeP AI' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(dialog).toHaveAccessibleDescription(/บอกงานเป็นภาษาไทยธรรมดา/);
  await expect(dialog.locator('[aria-live="polite"]')).toContainText('ขั้นที่ 1 จาก 6');
  await page.keyboard.press('ArrowRight');
  // The dialog takes each step's title as its name, and the live region reads the step out.
  const moved = page.getByRole('dialog', { name: 'สั่งงานเป็นภาษาไทยธรรมดา' });
  await expect(moved.locator('[aria-live="polite"]')).toContainText('ขั้นที่ 2 จาก 6');
  // Tab cycles through Skip, Back and Next without leaving the card.
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.tour-card')))).toBe(true);
  }
  const results = await new AxeBuilder({ page }).include('.tour-card').analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
  // Esc closes it like Skip, and focus goes back to the page.
  await page.keyboard.press('Escape');
  await expect(page.locator('.tour')).toHaveCount(0);
});

test('the tour can be replayed from Settings and from Ctrl+K', async ({ page, isMobile }) => {
  await signIn(page, freshAccount(isMobile ? 'replay-phone' : 'replay'));
  await page.goto(APP + '/');
  await page.locator('.tour-card').getByRole('button', { name: 'ข้าม' }).click();
  await expect(page.locator('.tour')).toHaveCount(0);

  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'บัญชีและองค์กร' }).click();
  await page.getByRole('button', { name: 'ดูทัวร์แนะนำอีกครั้ง' }).click();
  await expect(page).toHaveURL(APP + '/');
  const dialog = page.getByRole('dialog', { name: 'ยินดีต้อนรับสู่ STeP AI' });
  await expect(dialog).toContainText('1 / 6');
  await page.keyboard.press('Escape');
  await expect(page.locator('.tour')).toHaveCount(0);

  if (isMobile) return;
  await page.keyboard.press('Control+k');
  await page.getByRole('option', { name: /ดูทัวร์แนะนำอีกครั้ง/ }).click();
  await expect(page.getByRole('dialog', { name: 'ยินดีต้อนรับสู่ STeP AI' })).toBeVisible();
});
