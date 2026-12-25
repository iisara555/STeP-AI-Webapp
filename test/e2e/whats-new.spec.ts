import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import { WEB_RELEASE_NOTES } from '../../web/src/whats-new.ts';

// "มีอะไรใหม่": the ✨ button in the title bar (on a phone, in the ⋯ menu) lists what changed on the web. A dot marks
// a note the person has not opened; opening it clears the dot on every device, because the Gateway keeps it with the
// account. Each run signs in as a fresh e2e-whatsnew-* person who is past the setup wizard and tour.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const SHOTS = process.env.STEP_SHOTS_DIR;

const credential = (subject: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
};

async function signIn(page: Page, subject: string, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((t) => localStorage.setItem('step-theme', t), theme);
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  const response = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject) },
  });
  expect(response.ok()).toBe(true);
}

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

/** Opens the notes the way each screen offers them: the title bar on a computer, the ⋯ menu on a phone. */
async function openNotes(page: Page, isMobile: boolean, unseen: boolean) {
  const name = unseen ? 'มีอะไรใหม่ (มีรายการที่ยังไม่ได้ดู)' : 'มีอะไรใหม่';
  if (isMobile) {
    const menu = page.getByRole('button', { name: 'เมนู STeP' });
    await expect(menu.locator('.unseen-dot')).toHaveCount(unseen ? 1 : 0);
    await menu.click();
    if (unseen) await shot(page, 'mobile-1b-menu');
  }
  const button = page.getByRole('button', { name, exact: true });
  await expect(button).toBeVisible();
  await expect(button.locator('.unseen-dot')).toHaveCount(unseen ? 1 : 0);
  await button.click();
  return page.getByRole('dialog', { name: 'มีอะไรใหม่' });
}

test('the dot shows until the notes are opened, then stays cleared on another browser', async ({
  page,
  browser,
  isMobile,
}, testInfo) => {
  const account = `e2e-whatsnew-${testInfo.project.name}-${Date.now().toString(36)}`;
  await signIn(page, account);
  await page.goto(APP + '/');
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
  await shot(page, `${testInfo.project.name}-1-dot`);

  const dialog = await openNotes(page, isMobile, true);
  await expect(dialog).toBeVisible();
  const [newest, ...older] = WEB_RELEASE_NOTES;
  // The newest note is open; older ones fold under ก่อนหน้านี้.
  await expect(dialog.getByRole('listitem').first()).toHaveText(newest.items[0]);
  const folded = dialog.locator('details.whats-new-older');
  await expect(folded).toHaveCount(older.length ? 1 : 0);
  if (older.length) {
    await expect(folded).not.toHaveAttribute('open', '');
    await expect(folded.getByText(older[0].items[0])).toBeHidden();
  }
  const axe = await new AxeBuilder({ page }).include('dialog.whats-new').analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await shot(page, `${testInfo.project.name}-2-notes`);
  if (older.length) {
    await folded.locator('summary').click();
    await expect(folded.getByText(older[0].items[0])).toBeVisible();
    await shot(page, `${testInfo.project.name}-3-older`);
  }

  // Info dialogs close from the corner ×; the dot is gone at once.
  await dialog.getByRole('button', { name: 'ปิด' }).click();
  await expect(dialog).toHaveCount(0);
  if (isMobile) await page.keyboard.press('Escape');
  await expect(page.locator('.unseen-dot')).toHaveCount(0);

  // Kept with the account: a different browser shows no dot either.
  const other = await browser.newContext(
    isMobile ? { viewport: { width: 390, height: 844 }, isMobile, hasTouch: true } : {},
  );
  const second = await other.newPage();
  await signIn(second, account);
  await second.goto(APP + '/');
  await expect(second.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
  await expect(
    second.getByRole('button', { name: isMobile ? 'เมนู STeP' : 'มีอะไรใหม่', exact: true }),
  ).toBeVisible();
  await second.waitForTimeout(500);
  await expect(second.locator('.unseen-dot')).toHaveCount(0);
  // Opened again later, everything is still there.
  const again = await openNotes(second, isMobile, false);
  await expect(again.getByRole('listitem').first()).toHaveText(newest.items[0]);
  await other.close();
});

test('Ctrl+K finds มีอะไรใหม่', async ({ page, isMobile }, testInfo) => {
  test.skip(isMobile, 'the command search is the same on a phone; the keyboard shortcut is a computer thing');
  await signIn(page, `e2e-whatsnew-palette-${testInfo.project.name}-${Date.now().toString(36)}`, 'dark');
  await page.goto(APP + '/');
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press('Control+K');
  await page.keyboard.type('มีอะไรใหม่');
  await page
    .getByRole('option', { name: /มีอะไรใหม่/ })
    .first()
    .click();
  await expect(page.getByRole('dialog', { name: 'มีอะไรใหม่' })).toBeVisible();
  await shot(page, `${testInfo.project.name}-4-dark`);
  await expect(page.locator('.unseen-dot')).toHaveCount(0);
});
