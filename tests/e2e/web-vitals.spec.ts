// Browser performance of the production build (docs/performance/FRONTEND_AUDIT.md): LCP, CLS, INP-like interaction
// latency, long tasks, JS heap and transfer size, on desktop and on a throttled phone, for the journeys staff use most.
// Runs against the scripted test Gateway (no AI, no Google). Results go to test-results/perf/web-vitals-<project>.json;
// the assertions are the acceptance targets (LCP ≤ 2.5 s, CLS ≤ 0.1, INP ≤ 200 ms).
import { mkdir, writeFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { PERF_APP as APP, PERF_GATEWAY as GATEWAY } from './playwright.perf.config.ts';

const results: Record<string, unknown> = {};

function credential(subject = 'e2e-employee') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

async function signIn(page: Page, subject: string) {
  const response = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject) },
  });
  expect(response.ok()).toBe(true);
}

/** Collects LCP, CLS, event timing (for INP) and long tasks from the first byte of every page. */
async function observe(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__perf = { lcp: 0, cls: 0, events: [] as number[], longTasks: [] as number[], shifts: [] as unknown[] };
    const describe = (node: Element | null) =>
      node
        ? `${node.tagName.toLowerCase()}${node.className ? '.' + String(node.className).split(' ').join('.') : ''}`
        : '';
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__perf.lcp = e.startTime;
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as any[]) {
        if (e.hadRecentInput) continue;
        w.__perf.cls += e.value;
        // Where the biggest shifts come from, to point a fix at the right element.
        if (e.value >= 0.005)
          w.__perf.shifts.push({
            at: Math.round(e.startTime),
            value: Math.round(e.value * 1000) / 1000,
            nodes: (e.sources ?? [])
              .map(
                (source: any) =>
                  `${describe(source.node)} y${Math.round(source.previousRect.y)}→${Math.round(source.currentRect.y)} h${Math.round(source.previousRect.height)}→${Math.round(source.currentRect.height)}`,
              )
              .slice(0, 3),
          });
      }
    }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as any[]) if (e.interactionId) w.__perf.events.push(e.duration);
    }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__perf.longTasks.push(e.duration);
    }).observe({ type: 'longtask', buffered: true });
  });
  // No request leaves the machine. Google's sign-in script is stood in for by one that draws a button of the same
  // size after a short delay, as the real one does, so the sign-in page lays out as it does for staff.
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.href.startsWith('https://accounts.google.com/gsi/client'))
      return route.fulfill({
        contentType: 'application/javascript',
        body: `window.google = { accounts: { id: {
          initialize() {},
          renderButton(el) { setTimeout(() => { el.innerHTML = '<button type="button" style="height:44px;width:240px">ลงชื่อเข้าใช้ด้วย Google</button>'; }, 300); },
          prompt() {}, disableAutoSelect() {},
        } } };`,
      });
    return ['127.0.0.1', 'localhost'].includes(url.hostname) ? route.continue() : route.abort();
  });
}

async function read(page: Page) {
  return page.evaluate(() => {
    const w = window as any;
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const scripts = resources.filter((r) => r.initiatorType === 'script' || r.name.endsWith('.js'));
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
    const events = [...w.__perf.events].sort((a: number, b: number) => b - a);
    return {
      lcpMs: Math.round(w.__perf.lcp),
      fcpMs: fcp === null ? null : Math.round(fcp),
      cls: Math.round(w.__perf.cls * 1000) / 1000,
      // INP: the worst interaction (the 98th percentile when there are 50 or more).
      inpMs: events.length ? Math.round(events[Math.floor(events.length / 50)]) : 0,
      interactions: events.length,
      longTasks: w.__perf.longTasks.length,
      longTaskTotalMs: Math.round(w.__perf.longTasks.reduce((a: number, b: number) => a + b, 0)),
      longTaskMaxMs: Math.round(Math.max(0, ...w.__perf.longTasks)),
      domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
      scriptBytes: scripts.reduce((a, r) => a + (r.encodedBodySize || 0), 0),
      requests: resources.length,
      heapMb: (performance as any).memory
        ? Math.round((performance as any).memory.usedJSHeapSize / 2 ** 20)
        : null,
      domNodes: document.getElementsByTagName('*').length,
      topShifts: [...w.__perf.shifts].sort((a: any, b: any) => b.value - a.value).slice(0, 5),
    };
  });
}

async function resetCounters(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    w.__perf.events = [];
    w.__perf.longTasks = [];
  });
}

test.beforeEach(async ({ page, isMobile }) => {
  await observe(page);
  if (isMobile) {
    // A mid-range phone on 4G: 4x slower CPU, 4 Mbps down, 100 ms round trip.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 100,
      downloadThroughput: 500_000,
      uploadThroughput: 375_000,
    });
  }
});

test.afterAll(async ({}, info) => {
  await mkdir('test-results/perf', { recursive: true });
  await writeFile(`test-results/perf/web-vitals-${info.project.name}.json`, JSON.stringify(results, null, 2));
});

test('sign-in page, first visit', async ({ page }, info) => {
  await page.goto(APP + '/');
  await expect(page.getByRole('heading').first()).toBeVisible();
  await page.waitForTimeout(1500);
  const m = await read(page);
  results['sign-in'] = m;
  console.log(info.project.name, 'sign-in', JSON.stringify(m));
  expect(m.cls).toBeLessThanOrEqual(0.1);
  expect(m.lcpMs).toBeLessThanOrEqual(2500);
});

test('app opens signed in, then a question streams an answer', async ({ page }, info) => {
  await signIn(page, 'e2e-employee');
  const started = Date.now();
  await page.goto(APP + '/');
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(composer).toBeVisible({ timeout: 30_000 });
  const ready = Date.now() - started;
  await page.waitForTimeout(1500);
  const open = { ...(await read(page)), composerReadyMs: ready };
  results['app-open'] = open;
  console.log(info.project.name, 'app-open', JSON.stringify(open));

  await resetCounters(page);
  await composer.click();
  await page.keyboard.type('ติดต่อฝ่ายบุคคลช่องทางไหน', { delay: 40 });
  const sent = Date.now();
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(
    page
      .locator('.message.assistant')
      .getByText(/ติดต่อฝ่ายบุคคล/)
      .first(),
  ).toBeVisible({
    timeout: 30_000,
  });
  const firstText = Date.now() - sent;
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 30_000 });
  const ask = { ...(await read(page)), firstTextVisibleMs: firstText };
  results['ask'] = ask;
  console.log(info.project.name, 'ask', JSON.stringify(ask));
  expect(open.cls).toBeLessThanOrEqual(0.1);
  expect(open.lcpMs).toBeLessThanOrEqual(2500);
  expect(ask.inpMs).toBeLessThanOrEqual(200);
});

test('a long answer streams while the person types the next question', async ({ page }, info) => {
  await signIn(page, 'e2e-employee');
  await page.goto(APP + '/');
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(composer).toBeVisible({ timeout: 30_000 });
  await composer.fill('__E2E_LONG_STREAM__ ขอคำอธิบายยาว');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(
    page
      .locator('.message.assistant')
      .getByText(/สรุปข้อ 1/)
      .first(),
  ).toBeVisible({ timeout: 30_000 });
  await resetCounters(page);
  const started = Date.now();
  // Typing during the stream is where a re-render per token would show up as input delay.
  await composer.click();
  await page.keyboard.type('คำถามถัดไประหว่างที่คำตอบยังมาไม่ครบ', { delay: 60 });
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 60_000 });
  const m = { ...(await read(page)), streamMs: Date.now() - started };
  results['long-stream'] = m;
  console.log(info.project.name, 'long-stream', JSON.stringify(m));
  expect(m.inpMs).toBeLessThanOrEqual(200);
});

test('a long conversation (300 messages) opens and scrolls', async ({ page, isMobile }, info) => {
  await signIn(page, 'e2e-employee');
  await page.goto(APP + '/');
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(composer).toBeVisible({ timeout: 30_000 });
  await composer.fill('__E2E_SEED_LONG__:150 เตรียมแชตยาว');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  const last = page.locator('.message.assistant').getByText('สรุปข้อ 151', { exact: true }).last();
  await expect(last).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 30_000 });
  // Open it fresh from the task list, as after a reload.
  await page.goto(APP + '/');
  await expect(composer).toBeVisible({ timeout: 30_000 });
  if (isMobile) await page.getByRole('button', { name: 'เปิดเมนู' }).click();
  const row = page
    .getByRole('complementary', { name: 'แถบงาน' })
    .getByRole('button', { name: /__E2E_SEED_LONG__/ })
    .first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await resetCounters(page);
  const started = Date.now();
  await row.click();
  await expect(last).toBeVisible({ timeout: 60_000 });
  const openMs = Date.now() - started;
  await page.waitForTimeout(1000);
  const opened = { ...(await read(page)), openMs };
  await resetCounters(page);
  // Scroll the whole conversation and count frames drawn meanwhile.
  const frames = await page.evaluate(async () => {
    const scroller =
      [...document.querySelectorAll('*')].find(
        (el) => el.scrollHeight > el.clientHeight + 2000 && getComputedStyle(el).overflowY !== 'visible',
      ) ?? document.scrollingElement!;
    let count = 0;
    let worst = 0;
    let last = performance.now();
    let running = true;
    const tick = (now: number) => {
      count++;
      worst = Math.max(worst, now - last);
      last = now;
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const t0 = performance.now();
    for (let y = scroller.scrollHeight; y > 0; y -= 600) {
      scroller.scrollTop = y;
      await new Promise((done) => setTimeout(done, 16));
    }
    running = false;
    const seconds = (performance.now() - t0) / 1000;
    return { fps: Math.round(count / seconds), worstFrameMs: Math.round(worst) };
  });
  const m = { ...opened, scroll: frames, afterScroll: await read(page) };
  results['long-conversation'] = m;
  console.log(info.project.name, 'long-conversation', JSON.stringify(m));
  expect(opened.cls).toBeLessThanOrEqual(0.1);
});
