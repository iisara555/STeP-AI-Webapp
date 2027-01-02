import { test, expect } from '@playwright/test';

const ARTIFACT_DIR = process.env.STEP_AUDIT_SHOT_DIR || 'test-results/audit-shots';

test('Antigravity deep-dark zones render with distinct surfaces and mobile back/forward navigation works', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem('step-theme', 'dark');
  });

  await page.goto('/?demo=1');
  await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible({ timeout: 20_000 });

  const themeAttr = await page.evaluate(() => document.documentElement.dataset.theme);
  expect(themeAttr).toBe('dark');

  const surfaces = await page.evaluate(() => {
    const pick = (sel: string) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).backgroundColor : '';
    };
    return {
      titlebar: pick('.titlebar'),
      sidebar: pick('.sidebar'),
      mainPane: pick('.main-pane'),
      composer: pick('.composer'),
    };
  });
  // A phone is one surface from bar to dock; a wide screen keeps its darker window bar.
  expect(surfaces.titlebar).toBe(testInfo.project.name === 'desktop' ? 'rgb(9, 10, 13)' : 'rgb(17, 19, 24)');
  expect(surfaces.mainPane).toBe('rgb(17, 19, 24)');
  expect(surfaces.composer).toBe('rgb(23, 26, 34)');

  if (testInfo.project.name === 'desktop') {
    expect(surfaces.sidebar).toBe('rgb(13, 15, 19)');
    // Open an existing demo session and draft pane if available so all zones are visible.
    const firstSession = page.locator('.sidebar .sessions .session-open').first();
    if (await firstSession.isVisible()) {
      await firstSession.click();
    }
    const openDraft = page.getByRole('button', { name: /เปิดร่าง/ }).first();
    if (await openDraft.isVisible()) {
      await openDraft.click();
    }
    await page.screenshot({ path: `${ARTIFACT_DIR}/pr1-dark-zones-desktop.png`, fullPage: false });
  } else {
    const backBtn = page.getByRole('button', { name: 'ย้อนกลับ' });
    const forwardBtn = page.getByRole('button', { name: 'ไปข้างหน้า' });
    await expect(backBtn).toBeVisible();
    await expect(forwardBtn).toBeVisible();
    await expect(backBtn).toBeDisabled();
    await expect(forwardBtn).toBeDisabled();

    // Check zero horizontal overflow on 390px viewport.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    // Navigate via STeP (...) menu to Settings, then Back -> Forward.
    await page.getByRole('button', { name: 'เมนู STeP' }).click();
    await page.getByRole('menuitem', { name: 'การตั้งค่า' }).click();
    await expect(page).toHaveURL(/\/settings/);
    await expect(backBtn).toBeEnabled();
    await expect(forwardBtn).toBeDisabled();
    await page.screenshot({ path: `${ARTIFACT_DIR}/pr1-mobile-settings-dark.png`, fullPage: false });

    await backBtn.click();
    await expect(page).toHaveURL(/\/\?demo=1$|\/$/);
    await expect(forwardBtn).toBeEnabled();
    await page.screenshot({ path: `${ARTIFACT_DIR}/pr1-mobile-nav-dark.png`, fullPage: false });

    await forwardBtn.click();
    await expect(page).toHaveURL(/\/settings/);
  }
});

test('dark-mode user question bubble wraps only the text pill without an outer full-width bar', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem('step-theme', 'dark');
  });

  await page.goto('/?demo=1');
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(composer).toBeVisible({ timeout: 20_000 });

  await composer.fill('ทดลองอีกรอบ');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();

  const startWorkBtn = page.getByRole('button', { name: 'เริ่มงาน', exact: true });
  if (await startWorkBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await startWorkBtn.click();
  }

  const body = page.locator('.message.user .message-body').first();
  await expect(body).toBeVisible({ timeout: 10_000 });

  const metrics = await page.evaluate(() => {
    const outer = document.querySelector('.message.user');
    const inner = document.querySelector('.message.user .message-body');
    if (!outer || !inner) return null;
    const outerStyle = getComputedStyle(outer);
    const innerStyle = getComputedStyle(inner);
    const outerRect = outer.getBoundingClientRect();
    const innerRect = inner.getBoundingClientRect();
    return {
      outerBg: outerStyle.backgroundColor,
      outerBorderTopWidth: outerStyle.borderTopWidth,
      innerBg: innerStyle.backgroundColor,
      innerBorderTopWidth: innerStyle.borderTopWidth,
      innerBorderTopColor: innerStyle.borderTopColor,
      outerWidth: outerRect.width,
      innerWidth: innerRect.width,
      rightAlignedDelta: Math.abs(outerRect.right - innerRect.right),
    };
  });

  expect(metrics).not.toBeNull();
  expect(metrics!.outerBg).toBe('rgba(0, 0, 0, 0)');
  expect(metrics!.outerBorderTopWidth).toBe('0px');
  expect(metrics!.innerBg).toBe('rgb(24, 28, 37)');
  expect(metrics!.innerBorderTopWidth).toBe('1px');
  expect(metrics!.innerBorderTopColor).toBe('rgb(38, 44, 57)');
  expect(metrics!.innerWidth).toBeLessThan(metrics!.outerWidth * 0.7);
  expect(metrics!.rightAlignedDelta).toBeLessThanOrEqual(2);

  if (process.env.STEP_AUDIT_SHOT_DIR) {
    const variant = testInfo.project.name === 'desktop' ? 'desktop' : 'mobile';
    await page.screenshot({
      path: `${process.env.STEP_AUDIT_SHOT_DIR}/dark-user-bubble-fixed-${variant}.png`,
      fullPage: false,
    });
  }
});

test('mobile chat composer rises above visualViewport when software keyboard opens', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'Mobile keyboard viewport check runs on mobile viewport only');

  await page.addInitScript(() => {
    localStorage.setItem('step-theme', 'dark');
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const initialHeight = window.innerHeight || 844;
    const state = { height: initialHeight, offsetTop: 0, width: window.innerWidth || 390, scale: 1 };
    const mockViewport = {
      get height() {
        return state.height;
      },
      get width() {
        return state.width;
      },
      get offsetTop() {
        return state.offsetTop;
      },
      get scale() {
        return state.scale;
      },
      addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        listeners.get(type)?.delete(fn);
      },
    };
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => mockViewport });
    (window as any).__setMockKeyboard = (height: number, offsetTop = 0) => {
      state.height = height;
      state.offsetTop = offsetTop;
      Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => height });
      for (const fn of listeners.get('resize') ?? []) {
        if (typeof fn === 'function') fn(new Event('resize'));
        else fn.handleEvent(new Event('resize'));
      }
      for (const fn of listeners.get('scroll') ?? []) {
        if (typeof fn === 'function') fn(new Event('scroll'));
        else fn.handleEvent(new Event('scroll'));
      }
    };
  });

  await page.goto('/?demo=1');
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(composer).toBeVisible({ timeout: 20_000 });

  await composer.click();
  await page.evaluate(() => {
    (window as any).__setMockKeyboard(460, 0);
  });

  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.keyboard)).toBe('open');

  const layout = await page.evaluate(() => {
    const form = document.querySelector('form.composer');
    const dock = document.querySelector('.mobile-dock');
    const formRect = form?.getBoundingClientRect();
    return {
      keyboardHeightVar: document.documentElement.style.getPropertyValue('--keyboard-height'),
      composerBottom: formRect?.bottom ?? 9999,
      composerTop: formRect?.top ?? -1,
      dockDisplay: dock ? getComputedStyle(dock).display : 'missing',
    };
  });

  expect(layout.keyboardHeightVar).toBe('460px');
  expect(layout.composerTop).toBeGreaterThanOrEqual(40);
  expect(layout.composerBottom).toBeLessThanOrEqual(460);
  expect(layout.dockDisplay).toBe('none');

  if (process.env.STEP_AUDIT_SHOT_DIR) {
    await page.screenshot({
      path: `${process.env.STEP_AUDIT_SHOT_DIR}/mobile-keyboard-composer.png`,
      fullPage: false,
    });
  }
});
