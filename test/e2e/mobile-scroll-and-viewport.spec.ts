import { expect, test, type Page } from '@playwright/test';

const CAPTURE_DIR = process.env.STEP_CAPTURE_DIR;

// The workspace flow runs against the test Gateway on :5175 (see cloud-workspace.spec.ts).
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';

async function signInToWorkspace(page: Page, subject: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  const headers = { Origin: APP, 'X-Step-Request': '1' };
  const session = await page.request.post(`${GATEWAY}/api/auth/session`, { headers, data: { credential } });
  expect(session.ok()).toBe(true);
  await page.request.put(`${GATEWAY}/api/onboarding`, { headers, data: { tour: 1000 } });
  await page.request.put(`${GATEWAY}/api/onboarding/setup`, { headers, data: { setup: 1000 } });
}

test.describe('Mobile scroll & iOS keyboard viewport recovery', () => {
  test('mobile sidebar scrolls smoothly to bottom profile without transform scroll-lock', async ({
    page,
    isMobile,
  }) => {
    test.skip(!isMobile, 'Mobile drawer test');
    await page.addInitScript(() => {
      window.localStorage.setItem('step-theme', 'dark');
    });
    // Short mobile viewport guarantees sidebar items + profile overflow cleanly without DOM faking.
    await page.setViewportSize({ width: 390, height: 520 });
    await page.goto('/?demo=1');
    await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });

    await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).click();
    const sidebar = page.locator('.sidebar.mobile-open');
    await expect(sidebar).toBeVisible();

    // Wait for slide-in transition to settle, then verify single scroll container and no transform lock.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const el = document.querySelector('.sidebar.mobile-open');
          return el ? getComputedStyle(el).transform : '';
        }),
      )
      .toBe('none');

    const layout = await page.evaluate(() => {
      const aside = document.querySelector('.sidebar.mobile-open') as HTMLElement | null;
      const sessions = document.querySelector('.sidebar.mobile-open .sessions') as HTMLElement | null;
      if (!aside || !sessions) return null;
      const asideStyle = getComputedStyle(aside);
      const sessionsStyle = getComputedStyle(sessions);
      return {
        asideOverflowY: asideStyle.overflowY,
        asideTouchAction: asideStyle.touchAction,
        sessionsOverflowY: sessionsStyle.overflowY,
        scrollHeight: aside.scrollHeight,
        clientHeight: aside.clientHeight,
      };
    });

    expect(layout).not.toBeNull();
    expect(layout!.asideOverflowY).toBe('auto');
    expect(layout!.asideTouchAction).toBe('pan-y');
    expect(layout!.sessionsOverflowY).toBe('visible');
    expect(layout!.scrollHeight).toBeGreaterThan(layout!.clientHeight);

    const scrollTop = await page.evaluate(() => {
      const aside = document.querySelector('.sidebar.mobile-open') as HTMLElement;
      aside.scrollTop = aside.scrollHeight;
      return aside.scrollTop;
    });
    expect(scrollTop).toBeGreaterThan(0);

    const profileRect = await page.evaluate(() => {
      const profile = document.querySelector('.sidebar.mobile-open .profile')?.getBoundingClientRect();
      return profile ? { top: profile.top, bottom: profile.bottom, height: profile.height } : null;
    });
    expect(profileRect).not.toBeNull();
    expect(profileRect!.height).toBeGreaterThan(30);
    expect(profileRect!.bottom).toBeLessThanOrEqual(521);

    const settingsBtn = sidebar.getByRole('button', { name: 'การตั้งค่า', exact: true });
    await expect(settingsBtn).toBeVisible();

    if (CAPTURE_DIR) {
      await page.screenshot({ path: `${CAPTURE_DIR}/mobile-sidebar-scrolled.png` });
    }
  });

  test('iOS keyboard dismissal clears stale data-keyboard and restores full-height main pane', async ({
    page,
    isMobile,
  }) => {
    test.skip(!isMobile, 'Mobile viewport keyboard recovery test');
    await page.addInitScript(() => {
      window.localStorage.setItem('step-theme', 'dark');
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?demo=1');

    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await composer.click();

    await page.evaluate(() => {
      Object.defineProperties(window.visualViewport!, {
        height: { configurable: true, value: 370 },
        offsetTop: { configurable: true, value: 0 },
      });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });

    await expect(page.locator('html')).toHaveAttribute('data-keyboard', 'open');
    const shrunk = await page.evaluate(() => {
      const main = document.querySelector('.main-pane')?.getBoundingClientRect();
      return main ? Math.round(main.bottom) : 0;
    });
    expect(shrunk).toBeLessThanOrEqual(372);

    // Simulate iOS PWA dismissing the keyboard via Done button without firing visualViewport.resize.
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });

    await expect(page.locator('html')).not.toHaveAttribute('data-keyboard', 'open');
    const restored = await page.evaluate(() => {
      const shell = document.querySelector('.shell')?.getBoundingClientRect();
      const main = document.querySelector('.main-pane')?.getBoundingClientRect();
      const col = document.querySelector('.conversation-col');
      const conv = document.querySelector('.conversation');
      const colStyle = col ? getComputedStyle(col) : null;
      const convStyle = conv ? getComputedStyle(conv) : null;
      return {
        shellHeight: shell ? Math.round(shell.height) : 0,
        mainBottom: main ? Math.round(main.bottom) : 0,
        colMinHeight: colStyle?.minHeight ?? '',
        convMinHeight: convStyle?.minHeight ?? '',
        convTouchAction: convStyle?.touchAction ?? '',
      };
    });

    expect(restored.shellHeight).toBeGreaterThanOrEqual(840);
    expect(restored.mainBottom).toBeGreaterThanOrEqual(840);
    expect(restored.colMinHeight).toBe('0px');
    expect(restored.convMinHeight).toBe('0px');
    expect(restored.convTouchAction).toBe('pan-y');

    if (CAPTURE_DIR) {
      await page.screenshot({ path: `${CAPTURE_DIR}/mobile-home-recovered.png` });
    }
  });

  test('a keyboard that comes up late and without a viewport event still lifts the composer', async ({
    page,
    isMobile,
  }) => {
    test.skip(!isMobile, 'Phone keyboard');
    // iPhone 2027-01-02 (iOS 26, Home Screen app): the keyboard covered the composer. The checks ran only at 0, 80 and
    // 300 ms after focus plus on viewport events, so a keyboard that settled later with no event was never seen.
    await page.setViewportSize({ width: 402, height: 874 });
    await page.goto('/?demo=1');
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await composer.click();
    await page.waitForTimeout(700);
    await expect(page.locator('html')).not.toHaveAttribute('data-keyboard', 'open');
    await page.evaluate(() => {
      Object.defineProperties(window.visualViewport!, {
        height: { configurable: true, value: 483 },
        offsetTop: { configurable: true, value: 0 },
      });
    });
    await expect(page.locator('html')).toHaveAttribute('data-keyboard', 'open', { timeout: 1500 });
    const bottom = await composer.evaluate((el) =>
      Math.round(el.closest('.composer')!.getBoundingClientRect().bottom),
    );
    expect(bottom).toBeLessThanOrEqual(483);
    // Done on the keyboard: the checks stop with the focus and the page returns to full height.
    await page.evaluate(() => {
      Reflect.deleteProperty(window.visualViewport!, 'height');
      Reflect.deleteProperty(window.visualViewport!, 'offsetTop');
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await expect(page.locator('html')).not.toHaveAttribute('data-keyboard', 'open');
  });

  test('with the keyboard up the chat scrolls up to read, and one tap sends', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Phone keyboard');
    await page.setViewportSize({ width: 402, height: 874 });
    await signInToWorkspace(page, `e2e-tour-keyboard-${Date.now()}`);
    await page.goto(APP + '/');
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await composer.fill('ติดต่อฝ่ายบุคคลช่องทางไหน');
    await page.getByRole('button', { name: 'ส่งคำขอ' }).tap();
    await expect(
      page
        .locator('.message.assistant')
        .getByText(/คำตอบสังเคราะห์/)
        .first(),
    ).toBeVisible({
      timeout: 20_000,
    });
    const conv = page.locator('.chat-stage .conversation');
    await conv.evaluate((el) => {
      const filler = document.createElement('div');
      filler.style.cssText = 'height:3000px;flex:none';
      el.prepend(filler);
    });
    await composer.click();
    await page.evaluate(() => {
      Object.defineProperties(window.visualViewport!, {
        height: { configurable: true, value: 483 },
        offsetTop: { configurable: true, value: 0 },
      });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await expect(page.locator('html')).toHaveAttribute('data-keyboard', 'open');
    // The newest message shows as the keyboard comes up, then scrolling up stays where the person put it. Each 250 ms
    // check used to scroll back to the end, so earlier messages could not be read while typing (iPhone 2027-01-02).
    await expect
      .poll(() => conv.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeLessThan(2);
    await conv.evaluate((el) => {
      el.scrollTop = 200;
    });
    await page.waitForTimeout(900);
    expect(await conv.evaluate((el) => Math.round(el.scrollTop))).toBe(200);
    // Pressing send must not take the focus from the box: on an iPhone that closed the keyboard and moved the button
    // away before the finger lifted, so the first tap was lost.
    await composer.fill('ขอบคุณครับ');
    await page.getByRole('button', { name: 'ส่งคำขอ' }).tap();
    await expect(composer).toHaveValue('');
    await expect(composer).toBeFocused();
    await page.evaluate(() => {
      Reflect.deleteProperty(window.visualViewport!, 'height');
      Reflect.deleteProperty(window.visualViewport!, 'offsetTop');
      (document.activeElement as HTMLElement | null)?.blur();
    });
  });

  // A long answer ends while the person is: back up from its end, on the way down from its start, or at its end.
  for (const reader of ['up from the end', 'down from the start', 'at the end'] as const)
    test(`a long answer that ends leaves a reader in place: ${reader}`, async ({ page, isMobile }) => {
      test.skip(!isMobile, 'Phone layout');
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 390, height: 700 });
      await signInToWorkspace(page, `e2e-tour-read-${reader.split(' ')[0]}-${Date.now()}`);
      await page.goto(APP + '/');
      const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
      const stop = page.locator('.composer .send.stop');
      const conversation = page.locator('.conversation');
      await expect(composer).toBeVisible({ timeout: 20_000 });
      await composer.fill('__E2E_LONG_STREAM__');
      await page.getByRole('button', { name: 'ส่งคำขอ' }).tap();
      const part = (n: number) => page.getByRole('heading', { name: `สรุปข้อ ${n}`, exact: true });
      await expect(part(5)).toBeAttached({ timeout: 30_000 });
      /** Scroll as a finger does, over several frames, until the part is near the top of the screen. */
      const readTo = (n: number) =>
        part(n).evaluate(async (el) => {
          const view = el.closest('.conversation')!;
          for (let i = 0; i < 200; i++) {
            const gap = el.getBoundingClientRect().top - view.getBoundingClientRect().top - 250;
            if (Math.abs(gap) < 2) break;
            view.scrollTop += Math.max(-150, Math.min(150, gap));
            await new Promise(requestAnimationFrame);
          }
        });
      const toEnd = () => conversation.evaluate((el) => (el.scrollTop = el.scrollHeight));
      const fromEnd = () => conversation.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
      if (reader === 'at the end') {
        // Stay with the text as it grows, up to the moment the answer ends.
        await expect(part(20)).toBeAttached({ timeout: 45_000 });
        while (await stop.isVisible()) await toEnd();
        await expect.poll(fromEnd).toBeLessThan(80);
        return;
      }
      if (reader === 'up from the end') {
        await toEnd();
        await page.waitForTimeout(100);
      }
      await readTo(2);
      const place = () => part(2).evaluate((el) => el.getBoundingClientRect().top);
      const reading = await place();
      await expect(stop).toBeVisible();
      await expect(stop).toBeHidden({ timeout: 45_000 });
      await expect(part(20)).toBeAttached();
      await page.waitForTimeout(700); // a pull to the end is a smooth scroll
      // What counts is the text on screen, not scrollTop: one row ("แสดงความคิด") is added above the saved answer.
      expect(Math.abs((await place()) - reading)).toBeLessThan(60);
    });

  test('a new version shows its update button on the phone itself', async ({ page, isMobile }) => {
    await signInToWorkspace(page, `e2e-tour-update-${Date.now()}`);
    await page.goto(APP + '/');
    await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => window.dispatchEvent(new Event('step-update-ready')));
    const pill = page.getByRole('button', { name: 'มีแอปรุ่นใหม่ แตะเพื่ออัปเดต' });
    if (!isMobile) {
      await expect(page.locator('.update-card')).toBeVisible();
      await expect(pill).toHaveCount(0);
      return;
    }
    await pill.tap();
    await expect(page.getByRole('button', { name: 'อัปเดตตอนนี้' })).toBeVisible();
  });

  test('an open task has one floating header row, and its menus keep what left the bar', async ({
    page,
    isMobile,
  }) => {
    test.skip(!isMobile, 'Phone layout');
    await page.setViewportSize({ width: 390, height: 844 });
    // A snow day, to check that none falls over the floating title row.
    await page.clock.setFixedTime(new Date('2026-12-24T10:00:00'));
    await signInToWorkspace(page, `e2e-tour-airy-${Date.now()}`);
    await page.goto(APP + '/');
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await composer.fill('ติดต่อฝ่ายบุคคลช่องทางไหน');
    await page.getByRole('button', { name: 'ส่งคำขอ' }).tap();
    const title = page.locator('.mobile-bar .topbar-name');
    await expect(title).toHaveText(/ติดต่อฝ่ายบุคคล/, { timeout: 20_000 });
    await expect(page.locator('.conversation-col > .topbar')).toHaveCount(0);
    // While the AI works the chat itself shows the time: no strip under the dock.
    await expect(page.locator('.statusbar')).toBeHidden();
    await expect(
      page
        .locator('.message.assistant')
        .getByText(/คำตอบสังเคราะห์/)
        .first(),
    ).toBeVisible({
      timeout: 20_000,
    });
    // The conversation runs under the bar, and its first message still starts below it.
    const place = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      document.querySelector('.conversation')!.scrollTop = 0;
      return {
        conversation: box('.conversation').top,
        bar: box('.mobile-bar').bottom,
        first: box('.message').top,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(place.conversation).toBe(0);
    expect(place.first).toBeGreaterThanOrEqual(place.bar);
    expect(place.overflow).toBeLessThanOrEqual(0);
    const snow = (fromBar: boolean) =>
      page.evaluate((fromBar) => {
        const canvas = document.querySelector<HTMLCanvasElement>('canvas.snowfall')!;
        const ratio = canvas.width / canvas.getBoundingClientRect().width;
        // 12 px of slack: a new flake starts just above its zone.
        const edge = Math.round(
          (document.querySelector('.mobile-bar')!.getBoundingClientRect().bottom - 12) * ratio,
        );
        const [top, height] = fromBar ? [edge, canvas.height - edge] : [0, edge];
        const data = canvas.getContext('2d')!.getImageData(0, top, canvas.width, height).data;
        return data.some((value, i) => i % 4 === 3 && value > 0);
      }, fromBar);
    await expect.poll(() => snow(true)).toBe(true);
    for (let i = 0; i < 5; i++) {
      expect(await snow(false)).toBe(false);
      await page.waitForTimeout(200);
    }
    // The tabs are icons here, but keep their names for a screen reader.
    await expect(page.getByRole('button', { name: 'AI Note', exact: true })).toBeVisible();
    // Anywhere on the title opens the task's menu; search moved into ⋯.
    await page.locator('.mobile-task-slot .topbar-heading').tap({ position: { x: 30, y: 20 } });
    await expect(page.getByRole('menuitem', { name: 'ลบงานนี้' })).toBeVisible();
    await page.mouse.click(20, 700);
    await page.getByRole('button', { name: 'เมนู STeP', exact: true }).tap();
    await page.getByRole('menuitem', { name: 'ค้นหางานและคำสั่ง' }).tap();
    await expect(page.locator('.palette')).toBeVisible();
  });

  test('tapping ⋯ opens only the menu, not the workspace list', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Phone menu');
    await page.setViewportSize({ width: 390, height: 844 });
    await signInToWorkspace(page, `e2e-tour-menu-${Date.now()}`);
    await page.goto(APP + '/');
    await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });
    const menu = page.getByRole('button', { name: 'เมนู STeP', exact: true });
    await menu.tap();
    const panel = page.getByRole('dialog', { name: 'เมนู STeP' });
    const picker = page.getByRole('combobox', { name: 'เลือก workspace' });
    await expect(picker).toBeVisible();
    // iOS opens a select's own list as soon as it takes focus, so the menu must not hand it focus.
    await expect(picker).not.toBeFocused();
    await expect(panel).toBeFocused();
    // A keyboard still lands in the menu: Tab reaches the picker first, Escape goes back to ⋯.
    await page.keyboard.press('Tab');
    await expect(picker).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(menu).toBeFocused();
  });

  test('turning the phone and back keeps text at its own size', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Phone rotation');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?demo=1');
    const box = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await expect(box).toBeVisible({ timeout: 20_000 });
    const sizes = () =>
      page.evaluate(() => {
        const root = getComputedStyle(document.documentElement) as CSSStyleDeclaration & {
          webkitTextSizeAdjust?: string;
        };
        const composer = document.querySelector('.composer');
        return {
          adjust: root.webkitTextSizeAdjust || root.getPropertyValue('-webkit-text-size-adjust'),
          composerAdjust: composer
            ? getComputedStyle(composer).getPropertyValue('-webkit-text-size-adjust')
            : 'missing',
          body: getComputedStyle(document.body).fontSize,
          box: getComputedStyle(document.querySelector('.composer textarea')!).fontSize,
        };
      });
    const upright = await sizes();
    // iPhone's own text enlarging is off everywhere, fixed bars included (WebKit bug 219824).
    expect(upright.adjust).toBe('100%');
    expect(upright.composerAdjust).toBe('100%');
    await page.setViewportSize({ width: 844, height: 390 });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await sizes()).toEqual(upright);
  });
});
