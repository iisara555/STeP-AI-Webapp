import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import { Document, Packer, Paragraph } from 'docx';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';

// Cloud Workspace mode (ADR 0001 phase 3b) in the real screens: playwright.config.ts serves the app built for the
// Gateway on :5175 next to a test Gateway whose runtime streams a scripted answer. No AI provider or Google service.
const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';
const QUESTION = 'ติดต่อฝ่ายบุคคลช่องทางไหน';

/** A credential the test Gateway accepts; exchanged once for a sliding 15-day HttpOnly cookie. */
function credential(subject = 'e2e-employee') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

async function signInCloud(page: import('@playwright/test').Page, subject = 'e2e-employee') {
  const response = await page.request.post(`${GATEWAY}/api/auth/session`, {
    headers: { Origin: APP, 'X-Step-Request': '1' },
    data: { credential: credential(subject) },
  });
  expect(response.ok()).toBe(true);
}

async function mockGoogleSignIn(page: import('@playwright/test').Page, subject = 'e2e-employee') {
  const token = credential(subject);
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `
        let autoDisabled = false;
        window.google = {
          accounts: {
            id: {
              initialize(opts) { window.__stepGisCb = opts.callback; },
              renderButton(el) {
                el.innerHTML = '<button type="button" data-testid="mock-google-btn">ยืนยันบัญชี Google</button>';
                el.querySelector('button').addEventListener('click', () => {
                  window.__stepGisCb && window.__stepGisCb({ credential: ${JSON.stringify(token)} });
                });
              },
              prompt() {
                if (!autoDisabled && window.__stepGisCb) {
                  window.__stepGisCb({ credential: ${JSON.stringify(token)} });
                }
              },
              disableAutoSelect() { autoDisabled = true; },
            },
          },
        };
      `,
    }),
  );
}

// Every test in this file shares one stateful e2e-gateway process (activeRunsPerUser: 2), so run sequentially.
test.describe.configure({ mode: 'default' });

test.beforeEach(({ isMobile }, info) =>
  test.skip(
    !info.tags.includes('@all-viewports') && isMobile !== info.tags.includes('@mobile'),
    'viewport for this flow',
  ),
);

test(
  'Team mascot follows the profile, loads only the visible poses and respects reduced motion',
  { tag: '@all-viewports' },
  async ({ page, isMobile }, info) => {
    await signInCloud(page, `e2e-skills-mascot-${info.project.name}`);
    const chooseTeam = async (team: string) => {
      const saved = await page.request.put(GATEWAY + '/api/profile', {
        headers: { Origin: APP, 'X-Step-Request': '1' },
        data: { display_name: 'ผู้ทดสอบ', team },
      });
      expect(saved.ok()).toBe(true);
    };
    await chooseTeam('tech-spin');
    let alert = false;
    await page.route(GATEWAY + '/api/assistant', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            headers: { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' },
            json: {
              available: true,
              enabled: alert,
              lastCheck: alert ? { at: new Date().toISOString(), outcome: 'failed' } : null,
              suggestions: [],
              automations: [],
            },
          })
        : route.continue(),
    );
    const loaded = new Set<string>();
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/assets/team-assistants/')) loaded.add(path);
    });
    const openSidebar = async () => {
      if (isMobile) await page.getByRole('button', { name: 'เปิดเมนู' }).click();
    };
    const shortcut = page
      .getByRole('complementary', { name: 'แถบงาน' })
      .getByRole('button', { name: /ผู้ช่วยของฉัน/ });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(APP);
    await openSidebar();
    const icon = shortcut.locator('[data-mascot="tech-spin"] img');
    await expect(icon).toHaveJSProperty('naturalWidth', 256);
    expect([...loaded].every((path) => /\/tech-spin\/(greeting|sleep|idle)\.webp$/.test(path))).toBe(true);
    await shortcut.click();
    const assistant = page.getByRole('dialog', { name: 'ผู้ช่วยของฉัน' });
    const tap = assistant.getByRole('button', { name: 'ทักทายผู้ช่วย' });
    const portrait = tap.locator('img');
    for (const pose of ['greeting', 'curiosity', 'shy', 'laugh', 'proud', 'doubt', 'concern', 'relief']) {
      await tap.click();
      await expect(portrait).toHaveJSProperty('naturalWidth', 256);
      await expect
        .poll(() => portrait.evaluate((el: HTMLImageElement) => el.currentSrc))
        .toContain('/tech-spin/' + pose + '.webp');
    }
    await expect(tap.locator('[data-mood="sleep"]')).toBeVisible({ timeout: 7000 });
    expect([...loaded].every((path) => path.includes('/tech-spin/'))).toBe(true);
    if (process.env.STEP_SCREENSHOTS) {
      await tap.click();
      await expect(portrait).toHaveJSProperty('naturalWidth', 256);
      await assistant.screenshot({
        path: `${process.env.STEP_SCREENSHOTS}/assistant-${info.project.name}.png`,
      });
    }
    // A media change also makes the current page request stills. Start the second visit on a clean page.
    await page.goto('about:blank');
    await chooseTeam('afp');
    alert = true;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    loaded.clear();
    await page.goto(APP);
    await openSidebar();
    await expect(shortcut.locator('[data-mascot="afp"] img')).toHaveJSProperty('naturalWidth', 256);
    await shortcut.click();
    await expect(tap).toBeDisabled();
    await expect(tap).toHaveCSS('opacity', '1');
    await expect(tap.locator('[data-mood="alert"] img')).toHaveJSProperty('naturalWidth', 256);
    expect([...loaded].some((path) => path.endsWith('/afp/alert-still.webp'))).toBe(true);
    expect([...loaded].every((path) => path.includes('/afp/') && path.endsWith('-still.webp'))).toBe(true);
    await page.route('**/assets/team-assistants/**', (route) => route.abort());
    await page.reload();
    await openSidebar();
    await expect(shortcut.locator('svg.assistant-mascot-rig')).toBeVisible();
  },
);

test(
  'Active assistant lives in sidebar drawer without top-right header button, greets on a tap, supports Inbox/Run Now/Automations, and drafts safely',
  { tag: '@all-viewports' },
  async ({ page, isMobile }) => {
    await signInCloud(page);
    const { userId } = await (
      await page.request.get(GATEWAY + '/api/me', { headers: { Origin: APP } })
    ).json();
    const homeId = 'ws_' + 'a'.repeat(32);
    const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };
    const stub = (path: string, json: unknown) =>
      page.route(GATEWAY + path, (route) =>
        route.request().method() === 'GET' ? route.fulfill({ headers, json }) : route.continue(),
      );
    await stub('/api/workspaces', [
      { id: homeId, name: 'พื้นที่ทดสอบ', createdAt: new Date().toISOString(), state: 'active' },
    ]);
    const root = '/api/workspaces/' + homeId;
    await stub(root + '/files', []);
    const sessionPath = root + '/conversations/' + 'b'.repeat(32);
    await stub(root + '/runs', []);
    await stub(sessionPath + '/draft', { text: '', revision: 0 });
    await stub(sessionPath + '/messages', [{ role: 'user', text: 'เปิดถึงงานที่บันทึกไว้แล้ว' }]);
    await stub(root + '/conversations', [
      { id: 'b'.repeat(32), title: 'ร่างอีเมลขออนุมัติแผนจัดกิจกรรม', status: 'review', hasDraft: true },
    ]);
    await page.route(GATEWAY + '/api/memories', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      return route.fulfill({
        response,
        json: [
          {
            id: 'm1',
            owner_id: userId,
            tenant_id: 'cloud',
            visibility: 'private',
            workspace_id: null,
            title: 'รูปแบบอีเมล',
            body: 'เขียนอีเมลเป็นข้อสั้น ๆ',
            kind: 'preference',
            confirmed: true,
            expires_at: null,
            created_at: new Date().toISOString(),
            origin: 'manual',
          },
        ],
      });
    });
    let enabled = false;
    let dismissed = false;
    let ran = false;
    let gmailTriage = true;
    const id = 'a'.repeat(32);
    let modelRequests = 0;
    let meetingRequests = 0;
    const putPayloads: unknown[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && /\/runs(?:\?|$)/.test(request.url())) modelRequests++;
    });
    await page.route(`${GATEWAY}/api/assistant**`, async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.continue();
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        putPayloads.push(body);
        enabled = body.enabled;
        if (body.automations && 'gmail-triage' in body.automations) {
          gmailTriage = body.automations['gmail-triage'];
        }
      }
      if (request.method() === 'POST' && request.url().endsWith('/api/assistant/run')) {
        ran = true;
      }
      if (request.url().includes('/assistant/meetings/')) {
        meetingRequests++;
        return route.fulfill({
          headers: { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' },
          json: request.url().endsWith('b'.repeat(32))
            ? {
                topic: 'กิจกรรมวันเปิดบ้าน',
                decision: 'เลือกวันจัดงาน',
                preparation: 'นำผังห้องและรายชื่อทีมมาด้วย',
                location: 'ห้องประชุม 2',
                original: 'ข้อความตัวอย่าง',
              }
            : { original: '' },
        });
      }
      if (request.url().endsWith(`/${id}/dismiss`)) dismissed = true;
      await route.fulfill({
        headers: { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' },
        json: {
          available: true,
          enabled,
          ...(enabled
            ? {
                connectedSources: ['calendar', 'gmail', 'tasks'],
                automations: [
                  {
                    id: 'morning-brief',
                    enabled: true,
                    available: true,
                    requiredService: 'calendar',
                    scheduleLabel: 'ทุกวัน 08:30 น.',
                  },
                  {
                    id: 'calendar-conflicts',
                    enabled: true,
                    available: true,
                    requiredService: 'calendar',
                    scheduleLabel: 'ทุกวัน 08:30 น.',
                  },
                  {
                    id: 'gmail-triage',
                    enabled: gmailTriage,
                    available: true,
                    requiredService: 'gmail',
                    scheduleLabel: 'ทุกวัน 08:30 น.',
                  },
                  {
                    id: 'tasks-due',
                    enabled: true,
                    available: true,
                    requiredService: 'tasks',
                    scheduleLabel: 'ทุกวัน 08:30 น.',
                  },
                ],
                brief: ran
                  ? {
                      generatedAt: new Date().toISOString(),
                      dateLabel: 'อ. 8 ธ.ค.',
                      headline: 'สรุปเช้าวันนี้ · ประชุมวันนี้ 1 รายการ · อีเมลรออ่าน 1 ฉบับ',
                      meetingsToday: [
                        {
                          meetingKey: 'b'.repeat(32),
                          title: 'นัดทดสอบ',
                          start: new Date(Date.now() + 5 * 60000).toISOString(),
                          end: new Date(Date.now() + 35 * 60000).toISOString(),
                          allDay: false,
                        },
                        {
                          meetingKey: 'c'.repeat(32),
                          title: 'คุยงานอื่น',
                          start: new Date(Date.now() + 20 * 60000).toISOString(),
                          end: new Date(Date.now() + 45 * 60000).toISOString(),
                          allDay: false,
                        },
                      ],
                      unreadImportantEmails: [
                        {
                          id: 'mail-1',
                          from: 'ฝ่ายประสานงาน',
                          subject: 'ขออนุมัติแผนจัดกิจกรรม',
                          snippet: 'กรุณาตรวจเอกสารฉบับที่สอง',
                          receivedAt: new Date().toISOString(),
                        },
                      ],
                      dueTasks: [
                        { id: 'task-1', title: 'ส่งรายงานความคืบหน้า', listTitle: 'โครงการ', overdue: true },
                      ],
                      sourcesUsed: ['calendar', 'gmail', 'tasks'],
                    }
                  : null,
              }
            : {}),
          lastCheck: enabled ? { at: '2026-12-05T01:30:00Z', outcome: 'partial' } : null,
          suggestions:
            enabled && !dismissed
              ? [
                  {
                    id,
                    kind: 'invitation',
                    source: 'calendar',
                    title: 'ประชุมสังเคราะห์',
                    summary: '6 ธ.ค. 2569 12:00–12:30 น.',
                    preparedDraft: 'โครงร่างเตรียมประชุมสังเคราะห์',
                    events: [
                      {
                        title: 'ประชุมสังเคราะห์',
                        start: '2026-12-06T05:00:00Z',
                        end: '2026-12-06T05:30:00Z',
                        allDay: false,
                      },
                    ],
                    actions: [
                      {
                        id: 'reply-invite',
                        label: 'ช่วยพิจารณาและร่างคำตอบ',
                        prompt: 'ช่วยพิจารณาคำเชิญ ประชุมสังเคราะห์',
                        autoSubmit: true,
                      },
                      {
                        id: 'draft',
                        label: 'ร่างคำขอให้ช่วยต่อ',
                        prompt: 'ช่วยเสนอทางเลือกสำหรับ ประชุมสังเคราะห์',
                        autoSubmit: false,
                      },
                    ],
                  },
                ]
              : [],
        },
      });
    });
    await page.goto(APP);
    // Top header never shows the corner mascot button; sidebar drawer holds the shortcut cleanly on desktop & mobile.
    await expect(page.getByRole('navigation', { name: 'เมนูหลัก' })).toHaveCount(0);
    await expect(
      page.getByRole('banner', { name: 'แถบหัวหน้าต่าง' }).getByRole('button', { name: /ผู้ช่วยของฉัน/ }),
    ).toHaveCount(0);
    if (isMobile) {
      await page.getByRole('button', { name: 'เปิดเมนู' }).click();
    }
    const shortcut = page
      .getByRole('complementary', { name: 'แถบงาน' })
      .getByRole('button', { name: /ผู้ช่วยของฉัน/ });
    await expect(shortcut).toBeVisible();
    const shortcutBox = await shortcut.locator('.assistant-mascot-rig').boundingBox();
    expect(shortcutBox && shortcutBox.width >= 20 && shortcutBox.height >= 14).toBe(true);
    // Exactly one vector, no old raster overlays.
    await expect(shortcut.locator('svg.assistant-mascot-rig')).toHaveCount(1);
    await expect(shortcut.locator('.assistant-mascot-stage img')).toHaveCount(0);
    expect(await shortcut.evaluate((button) => button.previousElementSibling?.textContent?.trim())).toBe(
      'เริ่มงานใหม่',
    );
    const composer = page.locator('textarea').first();
    await composer.fill('ร่างเดิม');
    await shortcut.click();
    const assistant = page.getByRole('dialog', { name: 'ผู้ช่วยของฉัน' });
    await expect(assistant.getByText('พักอยู่')).toBeVisible();
    await expect(assistant.getByText('ประชุมสังเคราะห์')).toHaveCount(0);
    await expect(assistant.locator('svg.assistant-mascot-rig')).toBeVisible();
    // Pausing Google checks must not disable the local greeting.
    const mascot = assistant.getByRole('button', { name: 'ทักทายผู้ช่วย' });
    const stage = mascot.locator('[data-mood]');
    const body = mascot.locator('[data-part="body"]');
    const shape = () => body.getAttribute('d');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await mascot.click();
    await expect(stage).toHaveAttribute('data-mood', 'greeting');
    const before = await shape();
    await expect.poll(shape, { intervals: [40] }).not.toBe(before);
    await expect(stage).toHaveAttribute('data-mood', 'sleep', { timeout: 6500 });
    await expect(assistant.getByText('พักอยู่')).toBeVisible();
    // Reduced motion: each mood is one still picture, and the picture still changes with the mood.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // The media query change reaches the page at its next rendering step, before animation frames: until then the
    // last moving frame can still be on screen (seen in CI 2026-12-26).
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const asleep = await shape();
    await page.waitForTimeout(200);
    expect(await shape()).toBe(asleep);
    // The eyes are the same two round dots in every mood, asleep too.
    const eyes = mascot.locator('circle.mascot-ink');
    await expect(eyes).toHaveCount(2);
    const radius = await eyes.first().getAttribute('r');
    await mascot.click();
    await expect(stage).toHaveAttribute('data-mood', 'greeting');
    const waving = await shape();
    expect(waving).not.toBe(asleep);
    await page.waitForTimeout(200);
    expect(await shape()).toBe(waving);
    for (const eye of await eyes.all()) await expect(eye).toHaveAttribute('r', radius!);
    await expect(assistant.locator('.assistant-mascot-stage img')).toHaveCount(0);

    await assistant.getByRole('button', { name: 'อนุญาตให้ตรวจทุกวัน' }).click();
    await expect(assistant.getByText('อ่านได้บางส่วน')).toBeVisible();
    await assistant.getByRole('button', { name: 'ตรวจตอนนี้เลย' }).click();
    await expect(assistant.getByText(/สรุปเช้าวันนี้ ประชุมวันนี้ 1 รายการ/)).toBeHidden();
    // Cards sit in one feed (no collapsed group): the invitation's prepared draft is one tap away.
    const invite = assistant.locator('.assistant-card', { hasText: 'ประชุมสังเคราะห์' });
    await expect(invite.getByText('ดูร่างที่เตรียมไว้')).toBeVisible();
    await expect(invite.getByRole('button')).toHaveCount(2);
    const local = assistant.getByRole('region', { name: 'ต่อจากงานของคุณ' });
    await expect(local.getByRole('button', { name: 'เปิดงานเดิม' })).toHaveCount(0);
    await local.locator('.inbox-group > summary').click();
    await expect(local.getByText('ร่างอีเมลขออนุมัติแผนจัดกิจกรรม', { exact: true })).toBeVisible();
    await expect(local.getByText(/อีเมลที่อาจเกี่ยวข้อง: ขออนุมัติแผนจัดกิจกรรม/)).toBeVisible();
    await expect(local.getByText('ตรวจว่าไฟล์ตรงกับที่ผู้ส่งขอและเป็นฉบับล่าสุดก่อนตอบ')).toBeVisible();
    await expect(local.getByRole('button', { name: 'เปิดงานเดิม' })).toBeVisible();
    const memory = local.getByText(/ความจำที่เกี่ยวข้อง: รูปแบบอีเมล/);
    await expect(memory).toBeVisible();
    await expect(local.getByText('เขียนอีเมลเป็นข้อสั้น ๆ')).not.toBeVisible();
    await expect(local.getByText(/ลองแยกประเด็นที่ต้องตอบเป็นข้อสั้น ๆ/)).toBeVisible();
    await memory.click();
    await expect(local.getByText('เขียนอีเมลเป็นข้อสั้น ๆ')).toBeVisible();
    await memory.click();
    const plan = assistant.getByRole('region', { name: 'แผนวันนี้' });
    await expect(plan.getByText('ควรทำก่อน')).toBeVisible();
    await expect(plan.getByText(/เวลาซ้อนกับ “คุยงานอื่น”/)).toBeVisible();
    await expect(plan.getByText('ส่งรายงานความคืบหน้า')).toBeHidden();
    await plan.locator('.plan-rest > summary').click();
    await expect(plan.getByText('ส่งรายงานความคืบหน้า')).toBeVisible();
    await expect(plan.getByText(/งานเลยกำหนด 1 งาน/)).toBeVisible();
    await expect(plan.getByText(/Tasks เลยกำหนด/)).toBeVisible();
    await expect(plan.getByText('ขออนุมัติแผนจัดกิจกรรม')).toBeVisible();
    await expect(plan.getByText('“กรุณาตรวจเอกสารฉบับที่สอง”')).toBeVisible();
    await plan.locator('.plan-snippet > summary').click();
    await expect(plan.getByText('ตรวจเอกสารและเงื่อนไขก่อนพิจารณาอนุมัติ')).toBeVisible();
    await plan.locator('.plan-rest > summary').click();
    await expect(plan.getByText('นำผังห้องและรายชื่อทีมมาด้วย')).toHaveCount(0);
    expect(meetingRequests).toBe(0);
    await plan.getByRole('button', { name: 'อ่านคำเชิญและสรุปสิ่งที่ต้องเตรียม' }).click();
    await expect(plan.getByText('เลือกวันจัดงาน')).toBeVisible();
    await expect(plan.getByText('นำผังห้องและรายชื่อทีมมาด้วย')).toBeVisible();
    const prep = plan.getByRole('checkbox', { name: 'นำผังห้องและรายชื่อทีมมาด้วย' });
    await prep.check();
    await expect(prep).toBeChecked();
    expect(meetingRequests).toBe(1);
    expect(modelRequests).toBe(0);
    await plan.getByRole('button', { name: 'ปิดสรุปนัด' }).click();
    await expect(plan.getByText('นำผังห้องและรายชื่อทีมมาด้วย')).toHaveCount(0);

    await invite.getByRole('button', { name: 'ตัวเลือกเพิ่มเติม' }).click();
    await assistant.getByRole('menuitem', { name: 'ร่างคำขอให้ช่วยต่อ' }).click();
    await expect(composer).toHaveValue(/^ร่างเดิม[\s\S]*ประชุมสังเคราะห์/);
    expect(modelRequests).toBe(0);

    await page.locator('.staff-next', { hasText: 'นัดทดสอบ' }).click();
    const meetingDialog = page.getByRole('dialog', { name: /นัดวันนี้/ });
    await expect(meetingDialog.getByText('กิจกรรมวันเปิดบ้าน', { exact: true })).toBeVisible();
    await expect(meetingDialog.getByText(/เวลาซ้อนกัน/)).toBeVisible();
    await meetingDialog.getByRole('button', { name: 'เตรียมคำถาม' }).click();
    await expect(meetingDialog.getByText(/ช่วงที่นัดซ้อนกัน/)).toBeVisible();
    await meetingDialog.getByRole('button', { name: /คุยงานอื่น/ }).click();
    await expect(meetingDialog.getByText(/ยังไม่พบวาระ/)).toBeVisible();
    await expect(meetingDialog.getByText('กิจกรรมวันเปิดบ้าน')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(composer).toHaveValue(/^ร่างเดิม/);
    expect(modelRequests).toBe(0);
    // Wide screens: the sidebar shortcut is the only assistant entry (no second summary strip on the start page).
    const inbox = page.getByRole('region', { name: 'สรุปจากผู้ช่วยของฉัน' });
    await expect(inbox).toHaveCount(isMobile ? 1 : 0);
    if (isMobile) {
      await expect(inbox).not.toContainText('ประชุมสังเคราะห์');
      await inbox.getByRole('button', { name: /เปิดกล่องผู้ช่วย/ }).tap();
    } else await shortcut.click();
    await assistant.getByRole('button', { name: 'ร่างแผนวันนี้ในแชต' }).click();
    await expect(composer).toHaveValue(/^ร่างเดิม[\s\S]*ช่วยวางแผนวันนี้[\s\S]*ส่งรายงานความคืบหน้า/);
    expect(await composer.inputValue()).not.toMatch(
      /นำผังห้อง|กรุณาตรวจเอกสารฉบับที่สอง|เขียนอีเมลเป็นข้อสั้น|ร่างอีเมลขออนุมัติ/,
    );
    expect(modelRequests).toBe(0);
    if (isMobile) await inbox.getByRole('button', { name: /เปิดกล่องผู้ช่วย/ }).tap();
    else await shortcut.click();
    await assistant.getByRole('button', { name: 'งานอัตโนมัติ' }).click();
    await expect(assistant.getByText(/สรุปเช้าวันนี้ ประชุมวันนี้ 1 รายการ/)).toBeVisible();
    const mailSwitch = assistant.getByRole('switch', { name: 'คัดกรองอีเมลที่ควรตอบกลับ' });
    await mailSwitch.click();
    expect(putPayloads.some((p: any) => p.automations?.['gmail-triage'] === false)).toBe(true);

    await assistant.getByRole('button', { name: /กล่องงาน/ }).click();
    await invite.getByRole('button', { name: 'ตัวเลือกเพิ่มเติม' }).click();
    await assistant.getByRole('menuitem', { name: 'ซ่อน' }).click();
    await expect(assistant.getByText('ประชุมสังเคราะห์')).toHaveCount(0);
    await assistant.getByRole('button', { name: 'งานอัตโนมัติ' }).click();
    await assistant.getByRole('button', { name: 'พักการตรวจ' }).click();
    await expect(assistant.getByText('พักอยู่')).toBeVisible();
    await assistant.getByRole('button', { name: 'ดูคำแนะนำจากงานและความจำในแอป' }).click();
    await expect(local.getByText(/อีเมลที่อาจเกี่ยวข้อง/)).toHaveCount(0);
    await local.getByRole('button', { name: 'เปิดงานเดิม' }).click();
    await expect(assistant).toHaveCount(0);
    await expect(page.getByText('เปิดถึงงานที่บันทึกไว้แล้ว', { exact: true })).toBeVisible();
    expect(modelRequests).toBe(0);
  },
);

test(
  'Meeting invitation reader distinguishes errors from permission issues and supports retry without re-opening',
  { tag: '@all-viewports' },
  async ({ page, isMobile }) => {
    await signInCloud(page);
    const homeId = 'ws_' + 'c'.repeat(32);
    const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };
    const stub = (path: string, json: unknown) =>
      page.route(GATEWAY + path, (route) =>
        route.request().method() === 'GET' ? route.fulfill({ headers, json }) : route.continue(),
      );
    await stub('/api/workspaces', [
      { id: homeId, name: 'พื้นที่ทดสอบ', createdAt: new Date().toISOString(), state: 'active' },
    ]);
    const root = '/api/workspaces/' + homeId;
    await stub(root + '/files', []);
    await stub(root + '/runs', []);
    await stub(root + '/conversations', []);
    await stub('/api/memories', []);

    const keyTransient = 'd'.repeat(32);
    const keyReauth = 'e'.repeat(32);
    const keyEmpty = 'f'.repeat(32);
    let transientAttempt = 0;

    await page.route(`${GATEWAY}/api/assistant**`, async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.continue();
      if (request.url().includes('/assistant/meetings/')) {
        if (request.url().endsWith(keyTransient)) {
          transientAttempt++;
          if (transientAttempt === 1) {
            return route.fulfill({ status: 502, headers, json: { code: 'GOOGLE_SERVICE_ERROR' } });
          }
          return route.fulfill({
            headers,
            json: {
              topic: 'ทบทวนแผนสื่อสารประจำเดือน',
              preparation: 'นำปฏิทินกิจกรรมล่าสุดมาด้วย',
              location: 'ห้องประชุม 1',
              original: 'ทบทวนแผนสื่อสารประจำเดือน\nนำปฏิทินกิจกรรมล่าสุดมาด้วย',
              truncated: false,
            },
          });
        }
        if (request.url().endsWith(keyReauth)) {
          return route.fulfill({ status: 409, headers, json: { code: 'GOOGLE_REAUTH_REQUIRED' } });
        }
        return route.fulfill({
          headers,
          json: { location: '', original: '', truncated: false },
        });
      }
      await route.fulfill({
        headers,
        json: {
          available: true,
          enabled: true,
          connectedSources: ['calendar'],
          automations: [
            {
              id: 'morning-brief',
              enabled: true,
              available: true,
              requiredService: 'calendar',
              scheduleLabel: 'ทุกวัน 08:30 น.',
            },
            {
              id: 'calendar-conflicts',
              enabled: true,
              available: true,
              requiredService: 'calendar',
              scheduleLabel: 'ทุกวัน 08:30 น.',
            },
          ],
          brief: {
            generatedAt: new Date().toISOString(),
            dateLabel: 'อ. 8 ธ.ค.',
            headline: 'สรุปเช้าวันนี้ · ประชุมวันนี้ 3 รายการ',
            meetingsToday: [
              {
                meetingKey: keyTransient,
                title: 'นัดตรวจแก้คำเชิญ',
                start: new Date(Date.now() + 15 * 60000).toISOString(),
                end: new Date(Date.now() + 45 * 60000).toISOString(),
                allDay: false,
              },
              {
                meetingKey: keyReauth,
                title: 'นัดสิทธิ์หมดอายุ',
                start: new Date(Date.now() + 60 * 60000).toISOString(),
                end: new Date(Date.now() + 90 * 60000).toISOString(),
                allDay: false,
              },
              {
                meetingKey: keyEmpty,
                title: 'นัดไม่มีรายละเอียด',
                start: new Date(Date.now() + 120 * 60000).toISOString(),
                end: new Date(Date.now() + 150 * 60000).toISOString(),
                allDay: false,
              },
            ],
            unreadImportantEmails: [],
            dueTasks: [],
            sourcesUsed: ['calendar'],
          },
          lastCheck: { at: new Date().toISOString(), outcome: 'complete' },
          suggestions: [],
        },
      });
    });

    await page.goto(APP);
    if (isMobile) await page.getByRole('button', { name: 'เปิดเมนู' }).click();
    const shortcut = page
      .getByRole('complementary', { name: 'แถบงาน' })
      .getByRole('button', { name: /ผู้ช่วยของฉัน/ });
    await shortcut.click();
    const assistant = page.getByRole('dialog', { name: 'ผู้ช่วยของฉัน' });
    const plan = assistant.getByRole('region', { name: 'แผนวันนี้' });
    await plan.getByRole('button', { name: 'อ่านคำเชิญและสรุปสิ่งที่ต้องเตรียม' }).click();

    const alert = plan.getByRole('alert');
    await expect(alert).toContainText('เชื่อมต่อปฏิทินไม่สำเร็จชั่วคราว ลองอ่านคำเชิญอีกครั้ง');
    await expect(alert).not.toContainText('โปรดตรวจสิทธิ์ปฏิทิน');
    await alert.getByRole('button', { name: 'ลองอ่านอีกครั้ง' }).click();
    await expect(plan.getByRole('checkbox', { name: 'นำปฏิทินกิจกรรมล่าสุดมาด้วย' })).toBeVisible();
    expect(transientAttempt).toBe(2);

    await page.keyboard.press('Escape');
    await page.locator('.staff-next', { hasText: 'นัดตรวจแก้คำเชิญ' }).click();
    const dialog = page.getByRole('dialog', { name: /นัดวันนี้/ });
    await expect(dialog.getByText('ทบทวนแผนสื่อสารประจำเดือน', { exact: true })).toBeVisible();

    await dialog.getByRole('button', { name: /นัดสิทธิ์หมดอายุ/ }).click();
    await expect(dialog.getByRole('alert')).toContainText(
      'อ่านคำเชิญไม่ได้ โปรดตรวจสิทธิ์ปฏิทินในตั้งค่า Google',
    );

    await dialog.getByRole('button', { name: /นัดไม่มีรายละเอียด/ }).click();
    await expect(dialog.getByText('ยังไม่พบวาระที่ชัดเจนในคำเชิญ')).toBeVisible();
  },
);

test(
  'the phone refreshes open chat, task history, and workspace files when returning from another device',
  { tag: '@mobile' },
  async ({ page, browser }) => {
    const subject = 'e2e-cross-device';
    const pc = await browser.newPage();
    const headers = { Origin: APP, 'X-Step-Request': '1' };
    try {
      await signInCloud(pc, subject);
      await signInCloud(page, subject);
      const workspaces = `${GATEWAY}/api/workspaces`;
      const workspace = await pc.request.post(workspaces, { headers, data: { name: 'งานทดสอบสองอุปกรณ์' } });
      expect(workspace.ok()).toBe(true);
      const root = `${workspaces}/${(await workspace.json()).id}`;
      const first = await pc.request.post(root + '/conversations', {
        headers,
        data: { title: 'งานที่เปิดไว้บนมือถือ' },
      });
      expect(first.ok()).toBe(true);
      const { sessionId } = await first.json();
      await page.goto(APP);
      await page.getByRole('button', { name: 'เปิดเมนู' }).click();
      await Promise.all([
        page.waitForResponse(
          (response) => response.url().endsWith(`/conversations/${sessionId}/messages`) && response.ok(),
        ),
        page.getByRole('button', { name: /^งานที่เปิดไว้บนมือถือ/ }).click(),
      ]);
      await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).click();
      await page.getByRole('tab', { name: 'เอกสาร', exact: true }).click();
      await expect(page.getByRole('tabpanel', { name: 'เอกสาร' })).toContainText(
        'ยังไม่มีเอกสารใน Workspace นี้',
      );
      await page.getByRole('button', { name: 'ปิดร่าง', exact: true }).click();
      const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
      await composer.fill('ข้อความที่ยังพิมพ์บนมือถือ');
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });

      const second = await pc.request.post(root + '/conversations', {
        headers,
        data: { title: 'งานใหม่จากคอม' },
      });
      expect(second.ok()).toBe(true);
      const otherFile = await pc.request.post(root + '/files?name=other-workspace.txt', {
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        data: Buffer.from('another workspace'),
      });
      expect(otherFile.ok()).toBe(true);
      const project = await pc.request.post(workspaces, { headers, data: { name: 'โครงการทดสอบจากคอม' } });
      expect(project.ok()).toBe(true);
      const projectRoot = `${workspaces}/${(await project.json()).id}`;
      const projectTask = await pc.request.post(projectRoot + '/conversations', {
        headers,
        data: { title: 'งาน Excel จากคอม' },
      });
      expect(projectTask.ok()).toBe(true);
      const workbook = new ExcelJS.Workbook();
      workbook.addWorksheet('รายการ').addRow(['001', 'ข้อมูลสังเคราะห์']);
      const fileName = 'บันทึกจากคอม.xlsx';
      const workbookBytes = Buffer.from(await workbook.xlsx.writeBuffer());
      const uploaded = await pc.request.post(projectRoot + '/files?name=' + encodeURIComponent(fileName), {
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        data: workbookBytes,
      });
      expect(uploaded.ok()).toBe(true);
      const sent = await pc.request.post(root + '/runs', {
        headers,
        data: { sessionId, text: 'ข้อความใหม่ที่ส่งจากคอม', useGoogle: false },
      });
      expect(sent.ok()).toBe(true);
      const { id } = await sent.json();
      await expect
        .poll(async () => (await (await pc.request.get(root + '/runs/' + id, { headers })).json()).status)
        .toBe('done');
      await expect(page.getByText('ข้อความใหม่ที่ส่งจากคอม', { exact: true })).toHaveCount(0);
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await expect(page.getByText('ข้อความใหม่ที่ส่งจากคอม', { exact: true })).toBeVisible();
      await expect(composer).toHaveValue('ข้อความที่ยังพิมพ์บนมือถือ');
      await page.getByRole('button', { name: 'เปิดเมนู' }).click();
      await expect(page.getByRole('button', { name: /^งานใหม่จากคอม/ })).toBeVisible();
      // The task belongs to a named workspace even when opened from the all-tasks sidebar.
      await page.getByRole('button', { name: /^งาน Excel จากคอม/ }).click();
      await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).click();
      const panel = page.getByRole('complementary', { name: 'ผลงาน' });
      const tabs = panel.getByRole('tablist', { name: 'ผลงาน' });
      await expect(tabs.getByRole('tab', { name: 'ร่างผลงาน' })).toHaveAttribute('aria-selected', 'true');
      await tabs.getByRole('tab', { name: 'เอกสาร', exact: true }).click();
      const files = panel.getByRole('tabpanel', { name: 'เอกสาร' });
      await expect(files.getByRole('listitem')).toHaveCount(1);
      await expect(files).toContainText(fileName);
      await expect(files).not.toContainText('other-workspace.txt');
      await files.getByRole('button', { name: 'ดูไฟล์ ' + fileName }).click();
      const preview = files.getByRole('region', { name: 'ดูไฟล์ ' + fileName });
      await expect(preview.getByRole('heading', { name: 'ชีต รายการ' })).toBeVisible();
      await expect(preview.getByRole('cell', { name: '001', exact: true })).toBeVisible();
      const downloaded = page.waitForEvent('download');
      await preview.getByRole('button', { name: 'ดาวน์โหลด ' + fileName }).click();
      const download = await downloaded;
      expect(download.suggestedFilename()).toBe(fileName);
      expect(await readFile((await download.path())!)).toEqual(workbookBytes);
      await preview.getByRole('button', { name: 'กลับไปรายการไฟล์' }).click();

      const remove = files.getByRole('button', { name: 'ลบ ' + fileName });
      const confirm = page.getByRole('dialog', { name: 'ลบเอกสาร' });
      await remove.click();
      await expect(confirm).toContainText(fileName);
      await confirm.getByRole('button', { name: 'ยกเลิก' }).click();
      await expect(remove).toBeVisible();
      expect((await pc.request.get(projectRoot + '/files/' + encodeURIComponent(fileName))).ok()).toBe(true);
      await remove.click();
      await confirm.getByRole('button', { name: 'ลบเอกสาร' }).click();
      await expect(confirm).toHaveCount(0);
      await expect(files).toContainText('ยังไม่มีเอกสารใน Workspace นี้');
      expect((await pc.request.get(projectRoot + '/files/' + encodeURIComponent(fileName))).status()).toBe(
        404,
      );
      expect((await pc.request.get(root + '/files/other-workspace.txt')).ok()).toBe(true);
    } finally {
      await pc.close();
    }
  },
);

test('the right-hand files tab previews PDF, Word, PowerPoint, images and text', async ({ page }) => {
  await signInCloud(page, 'e2e-cross-device');
  const headers = { Origin: APP, 'X-Step-Request': '1' };
  const workspace = await page.request.post(GATEWAY + '/api/workspaces', {
    headers,
    data: { name: 'ตัวอย่างไฟล์' },
  });
  expect(workspace.ok()).toBe(true);
  const root = `${GATEWAY}/api/workspaces/${(await workspace.json()).id}`;
  const task = await page.request.post(root + '/conversations', {
    headers,
    data: { title: 'ทดสอบดูตัวอย่างไฟล์' },
  });
  expect(task.ok()).toBe(true);
  const docx = new Document({ sections: [{ children: [new Paragraph('ข้อความในเอกสาร Word')] }] });
  const pdf = await PDFDocument.create();
  pdf.addPage([220, 120]).drawText('First page');
  pdf.addPage([220, 120]).drawText('Second page');
  const deck = new JSZip();
  deck.file(
    'ppt/slides/slide1.xml',
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>ข้อความในสไลด์</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  );
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=',
    'base64',
  );
  for (const [name, data] of [
    ['memo.docx', await Packer.toBuffer(docx)],
    ['slides.pptx', await deck.generateAsync({ type: 'nodebuffer' })],
    ['handout.pdf', Buffer.from(await pdf.save())],
    ['pixel.png', png],
    ['table.csv', Buffer.from('ชื่อ,จำนวน\nโครงการ,3')],
    ['notes.md', Buffer.from('# หัวข้อจาก Markdown')],
    [
      'broken.docx',
      Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('corrupt office zip')]),
    ],
  ] as const) {
    const upload = await page.request.post(root + '/files?name=' + name, {
      headers: { ...headers, 'Content-Type': 'application/octet-stream' },
      data,
    });
    expect(upload.ok()).toBe(true);
  }

  await page.goto(APP);
  await page.getByRole('button', { name: /^ทดสอบดูตัวอย่างไฟล์/ }).click();
  await page.getByRole('button', { name: 'เปิดร่าง', exact: true }).click();
  await page.getByRole('tab', { name: 'เอกสาร', exact: true }).click();
  const files = page.getByRole('tabpanel', { name: 'เอกสาร' });
  const open = async (name: string) => {
    await files.getByRole('button', { name: 'ดูไฟล์ ' + name, exact: true }).click();
    return files.getByRole('region', { name: 'ดูไฟล์ ' + name, exact: true });
  };
  const close = () => files.getByRole('button', { name: 'กลับไปรายการไฟล์' }).click();
  await expect(await open('memo.docx')).toContainText('ข้อความในเอกสาร Word');
  await close();
  await expect(await open('slides.pptx')).toContainText('ข้อความในสไลด์');
  await close();
  const image = (await open('pixel.png')).getByRole('img', { name: 'pixel.png' });
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await close();
  await expect(await open('table.csv')).toContainText('โครงการ,3');
  await close();
  await expect((await open('notes.md')).getByRole('heading', { name: 'หัวข้อจาก Markdown' })).toBeVisible();
  await close();
  const handout = await open('handout.pdf');
  await expect(handout).toContainText('หน้า 1 / 2');
  await expect
    .poll(() =>
      handout.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
        const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
        return pixels?.some((value, index) => index % 4 === 0 && value > 0);
      }),
    )
    .toBe(true);
  await handout.getByRole('button', { name: 'หน้าถัดไป' }).click();
  await expect(handout).toContainText('หน้า 2 / 2');
  await close();
  const unreadable = await open('broken.docx');
  await expect(unreadable.getByRole('status')).toContainText('เปิดตัวอย่างไฟล์นี้ไม่สำเร็จ');
  await expect(unreadable.getByRole('button', { name: 'ดาวน์โหลด broken.docx' })).toBeVisible();
});

test('a personal Skill can be imported and selected only from the composer slash menu', async ({ page }) => {
  await signInCloud(page);
  await page.goto(APP + '/skills');
  await page.getByRole('button', { name: 'เพิ่ม Skill ของฉัน' }).click();
  await page.getByRole('tab', { name: 'ใช้ไฟล์ที่มี' }).click();
  await page.getByLabel('เลือกไฟล์ Skill').setInputFiles({
    name: 'SKILL.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      '---\nname: tidy-notes\ndescription: ช่วยตรวจบันทึก\n---\n# ตรวจบันทึกของฉัน\n\nให้สรุปเป็นสองข้อ',
    ),
  });
  await expect(page.getByLabel('คำแนะนำ Skill')).toHaveValue(/สรุปเป็นสองข้อ/);
  await page.getByRole('button', { name: 'บันทึก Skill' }).click();
  await expect(page.getByRole('status').filter({ hasText: '/personal-tidy-notes' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'ใช้ Skill ตรวจบันทึกของฉัน' })).toHaveCount(0);
  await page.goto(APP);
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await composer.fill('/personal-tidy-notes');
  await page.getByRole('option', { name: /ตรวจบันทึกของฉัน/ }).click();
  await composer.fill('ทดสอบ Skill ส่วนตัว');
  const start = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/runs'),
  );
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  expect((await start).postDataJSON().skill).toBe('personal-tidy-notes');
  await expect(page.getByText('(คำตอบสังเคราะห์)', { exact: false })).toBeVisible();
  await expect(page.locator('.skill-chip')).toHaveCount(0);
});

async function syntheticMic(page: Page) {
  await page.addInitScript(() => {
    // Give the native MediaRecorder a real audio track without depending on a runner's capture device.
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const capture = audio.createMediaStreamDestination();
      tone.connect(capture);
      tone.start();
      await audio.resume();
      return capture.stream;
    };
  });
}

test(
  'records through the browser and saves the transcript to the signed-in workspace',
  { tag: '@all-viewports' },
  async ({ page }, info) => {
    await signInCloud(page, `e2e-meeting-${info.project.name}`);
    await syntheticMic(page);
    await page.goto(APP);
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await composer.fill('/meeting-summary');
    await page.getByRole('option', { name: /สรุป.*ประชุม/ }).click();
    await page.getByRole('button', { name: 'อัดเสียงประชุมสด' }).click();
    await expect(page.locator('.recorder-timer')).toHaveText(/^00:0[1-9]$/, { timeout: 10000 });

    const completed = page.waitForResponse(async (response) => {
      if (!response.ok() || !/\/api\/meeting-audio\/aud_[a-f0-9]+$/.test(response.url())) return false;
      return (await response.json()).status === 'done';
    });
    await page.getByRole('button', { name: 'หยุดและถอดเสียง' }).click();
    const job = await (await completed).json();
    await expect(page.getByRole('button', { name: /นำไฟล์ออก ถอดเสียงประชุม-.*\.md/ })).toBeVisible();

    const transcript = await page.request.get(
      `${GATEWAY}/api/workspaces/${job.workspaceId}/files/${encodeURIComponent(job.file.name)}`,
      { headers: { Origin: APP, 'X-Step-Request': '1' } },
    );
    expect(transcript.ok()).toBe(true);
    expect(await transcript.text()).toContain('ทดสอบบันทึกการประชุม');
  },
);

test('document tools record a meeting, attach a source and send the form kind like Desktop', async ({
  page,
}, info) => {
  await signInCloud(page, `e2e-doc-tools-${info.project.name}`);
  await syntheticMic(page);
  await page.goto(APP + '/document-tools');
  const menu = page.getByRole('navigation', { name: 'ประเภทเอกสาร' });
  await expect(menu.getByRole('button', { name: 'ร่างเอกสารอื่น', exact: true })).toBeVisible();
  const sent = () =>
    page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/runs'));

  // Minutes: a live recording becomes the form's source, as Desktop's อัดเสียงประชุมสด.
  await menu.getByRole('button', { name: 'ร่างรายงานการประชุม', exact: true }).click();
  await page.getByRole('button', { name: 'อัดเสียงประชุมสด' }).click();
  await expect(page.locator('.recorder-timer')).toHaveText(/^00:0[1-9]$/, { timeout: 10000 });
  await page.getByRole('button', { name: 'หยุดและถอดเสียง' }).click();
  await expect(page.getByRole('button', { name: /นำต้นเรื่องออก ถอดเสียงประชุม-.*\.md/ })).toBeVisible();
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await expect(page.getByRole('button', { name: /นำไฟล์ออก ถอดเสียงประชุม-.*\.md/ })).toBeVisible();
  let start = sent();
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  let body = (await start).postDataJSON();
  expect([body.documentTool, body.documentVariant]).toEqual(['minutes', 'minutes']);
  expect(body.text).toMatch(/ไฟล์แนบ: ถอดเสียงประชุม-.*\.md/);
  await expect(page.getByText('(คำตอบสังเคราะห์)', { exact: false })).toBeVisible();

  // Project proposal: one of Desktop's five kinds, with an attached source file.
  await page.goto(APP + '/document-tools');
  await menu.getByRole('button', { name: 'ร่างโครงการ', exact: true }).click();
  await page.getByLabel('ชนิด / เรื่อง').selectOption('logframe');
  await page.getByLabel('เลือกไฟล์ต้นเรื่อง').setInputFiles({
    name: 'ต้นเรื่องสังเคราะห์.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('ต้นเรื่องสังเคราะห์สำหรับทดสอบ'),
  });
  await expect(page.getByLabel('ใช้ไฟล์แนบเป็น')).toHaveValue('source');
  await expect(page.getByRole('option', { name: /เฉพาะไฟล์ Word/ })).toHaveAttribute('disabled', '');
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  await expect(page.getByRole('button', { name: 'นำไฟล์ออก ต้นเรื่องสังเคราะห์.txt' })).toBeVisible();
  start = sent();
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  body = (await start).postDataJSON();
  expect([body.documentTool, body.documentVariant]).toEqual(['project', 'logframe']);
  expect(body.text).toContain('Logframe 4×4');
  expect(body.text).toContain('ไฟล์แนบ: ต้นเรื่องสังเคราะห์.txt');
  expect(body.text).toContain('ไฟล์ที่แนบเป็นต้นเรื่องของงานนี้');
});

test(
  'dictates from the send controls into the existing draft without sending',
  { tag: '@all-viewports' },
  async ({ page }, info) => {
    await signInCloud(page, `e2e-dictation-${info.project.name}`);
    await syntheticMic(page);
    await page.goto(APP);
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await composer.fill('ข้อความเดิม');
    const sendControls = page.locator('.composer-submit');
    const mic = sendControls.getByRole('button', { name: 'พิมพ์ด้วยเสียง' });
    let sent = false;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/runs')) sent = true;
    });
    await mic.click();
    const stop = sendControls.getByRole('button', { name: 'หยุดบันทึกเสียง' });
    await expect(stop).toHaveAttribute('aria-pressed', 'true');
    await expect(sendControls.getByRole('button', { name: 'ส่งคำขอ' })).toBeDisabled();
    await page.waitForTimeout(350);
    await stop.click();
    await expect(composer).toHaveValue('ข้อความเดิม\nทดสอบบันทึกการประชุม');
    await expect(sendControls.getByRole('button', { name: 'ส่งคำขอ' })).toBeEnabled();
    await expect(page.locator('.composer-files')).toHaveCount(0);
    expect(sent).toBe(false);
  },
);

test(
  'receipt history on mobile shows the actual reader, model and elapsed time',
  { tag: '@mobile' },
  async ({ page }) => {
    await signInCloud(page);
    const receipt = {
      id: 'rcpt_' + '1'.repeat(32),
      workspaceId: 'ws_' + '1'.repeat(32),
      file: 'synthetic-receipt.jpg',
      status: 'done',
      startedAt: '2026-12-06T01:00:00.000Z',
      finishedAt: '2026-12-06T01:01:12.000Z',
      result: {
        document_type: 'general_receipt',
        complete: 'uncertain',
        signature: 'uncertain',
        checks: [],
        next_steps: [],
        warnings: [],
      },
      ocr: { engine: 'Typhoon OCR', reviewLines: 0 },
      reading: { model: 'synthetic/text', ocrReason: 'model-list-unavailable' },
    };
    await page.route('**/api/receipts', (route) => route.fulfill({ json: [receipt] }));
    await page.route(`**/api/receipts/${receipt.id}`, (route) => route.fulfill({ json: receipt }));
    await page.goto(APP + '/receipt');
    await page
      .locator('.receipt-history')
      .getByRole('button', { name: /ดูผลตรวจ/ })
      .click();
    const details = page.locator('.receipt-read-by');
    await expect(details).toContainText('อ่านด้วย Typhoon OCR');
    await expect(details).toContainText('ตรวจความสามารถของโมเดลไม่ได้');
    await expect(details).toContainText('synthetic/text');
    await expect(details).toContainText('ใช้เวลา 72 วินาที');
  },
);

test('dropping files over the conversation attaches supported files without sending a request', async ({
  page,
}) => {
  await signInCloud(page);
  await page.goto(APP);
  const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
  await expect(composer).toBeVisible();
  const data = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['หัวข้อสังเคราะห์'], 'บันทึกจากการลาก.txt', { type: 'text/plain' }));
    transfer.items.add(new File(['sample'], 'ไฟล์ไม่รองรับ.zip', { type: 'application/zip' }));
    transfer.items.add(new File(['name,total\nexample,42'], 'ยอดทดลอง.csv', { type: 'text/csv' }));
    return transfer;
  });
  const conversation = page.locator('.conversation');
  await conversation.dispatchEvent('dragenter', { dataTransfer: data });
  await expect(page.getByText('วางไฟล์เพื่อแนบ')).toBeVisible();
  await conversation.dispatchEvent('drop', { dataTransfer: data });
  await data.dispose();
  const note = page.getByRole('button', { name: 'นำไฟล์ออก บันทึกจากการลาก.txt' });
  await expect(note).toBeVisible();
  const total = page.getByRole('button', { name: 'นำไฟล์ออก ยอดทดลอง.csv' });
  await expect(total).toBeVisible();
  await expect(page.getByRole('alert').getByText('ไฟล์ชนิดนี้ยังแนบไม่ได้')).toBeVisible();
  await expect(page.getByText('วางไฟล์เพื่อแนบ')).toHaveCount(0);
  const send = page.getByRole('button', { name: 'ส่งคำขอ' });
  await expect(send).toBeDisabled();
  await total.click();
  await composer.fill('ช่วยอ่านไฟล์ที่แนบ');
  const posted = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/runs'),
  );
  await send.click();
  expect((await posted).postDataJSON().text).toBe('ช่วยอ่านไฟล์ที่แนบ\n\nไฟล์แนบ: บันทึกจากการลาก.txt');
  await expect(note).toHaveCount(0);
  await expect(page.getByText('(คำตอบสังเคราะห์)', { exact: false })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 10000 });
});

test(
  'pasting a screenshot in the mobile composer adds an attachment and leaves plain text to the browser',
  { tag: '@mobile' },
  async ({ page }) => {
    await signInCloud(page);
    await page.goto(APP);
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await composer.fill('ช่วยดูไฟล์นี้');
    const textPaste = await composer.evaluate((field) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', 'ข้อความประกอบ');
      const image =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/XxkAAAAASUVORK5CYII=';
      clipboardData.items.add(
        new File([Uint8Array.from(atob(image), (byte) => byte.charCodeAt(0))], '', { type: 'image/png' }),
      );
      return field.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    expect(textPaste).toBe(true);
    await expect(composer).toHaveValue('ช่วยดูไฟล์นี้');
    await expect(page.getByRole('button', { name: 'นำไฟล์ออก ไฟล์แนบ.png' })).toBeVisible();
  },
);

test('the same screens run on the Gateway: the answer streams, survives a reload, and missing tools are hidden', async ({
  page,
}) => {
  const external: string[] = [];
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
      external.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  await signInCloud(page);
  await page.goto(APP + '/');

  // Only what the Gateway serves is offered, and the task list keeps Desktop's four tools; the web's own pages
  // (documents, memory, old-task search) are one step away in the STeP menu.
  const tools = page.getByRole('navigation', { name: 'เครื่องมือ' });
  await expect(tools.getByRole('button', { name: /^ศูนย์รวม Skill/ })).toBeVisible();
  await expect(tools.getByRole('button', { name: /^ค้นงานเก่า/ })).toHaveCount(0);
  const stepMenu = async (name: string) => {
    await page.getByRole('button', { name: 'เมนู STeP', exact: true }).click();
    await page.getByRole('menuitem', { name: new RegExp('^' + name) }).click();
  };
  await page.getByRole('button', { name: 'เมนู STeP', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /^ค้นงานเก่า/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'เลือกเอกสาร' })).toHaveCount(0);

  // Receipts are read by the organization's Thai OCR on the server; this test Gateway has none, and says so.
  await tools.getByRole('button', { name: /^ผู้ช่วยเบิกจ่าย/ }).click();
  await expect(page.getByText('ตัวอ่านใบเสร็จภาษาไทยยังไม่เปิดบนเซิร์ฟเวอร์นี้')).toBeVisible();
  await expect(page.getByRole('button', { name: 'เลือกใบเสร็จ', exact: true })).toBeVisible();
  await expect(page.locator('.receipt-actionbar')).toHaveCount(0);

  // The organization's Skills come from the Gateway, with their details.
  await tools.getByRole('button', { name: /^ศูนย์รวม Skill/ }).click();
  await expect(page.getByRole('heading', { name: 'ถามสิทธิและระเบียบงานบุคคล' })).toBeVisible();
  await page.getByRole('button', { name: 'รายละเอียด ถามสิทธิและระเบียบงานบุคคล' }).click();
  await expect(page.getByRole('dialog').getByText('อ่านคำแนะนำ Skill')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'ปิด', exact: true }).last().click();

  // A document is kept in the person's Workspace and listed; Drive and indexing are not offered.
  await stepMenu('เอกสาร');
  await expect(page.getByRole('button', { name: 'เลือกจาก Google Drive' })).toHaveCount(0);
  await page.getByLabel('เลือกไฟล์อัปโหลด').setInputFiles({
    name: 'ช่องทางติดต่อ.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('ติดต่อฝ่ายบุคคลทางอีเมล (ข้อมูลสังเคราะห์)'),
  });
  await expect(page.getByRole('status').getByText('ถามถึงไฟล์นี้ในแชตได้เลย')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'ช่องทางติดต่อ.md' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'เตรียมให้ AI ค้น' })).toHaveCount(0);
  await page.goto(APP + '/');

  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill(QUESTION);
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(page.getByRole('dialog', { name: 'ข้อมูลที่จะให้ AI อ่าน' })).toHaveCount(0);

  // The answer streams in while the runtime is still working…
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toBeVisible();
  await expect(
    page
      .locator('.message.assistant')
      .getByText(/ติดต่อฝ่ายบุคคล/)
      .first(),
  ).toBeVisible();
  await expect(page.getByText('(คำตอบสังเคราะห์)')).toHaveCount(0);

  // …the tab is reloaded mid-answer, the task is opened again, and the finished answer is there.
  await page.reload();
  await page
    .getByRole('button', { name: new RegExp(QUESTION) })
    .first()
    .click();
  await expect(page.getByText('(คำตอบสังเคราะห์)', { exact: false })).toBeVisible({ timeout: 15000 });

  // An answer can be kept as a memory; it is listed on the Memory page and offered for the next question.
  await page.getByRole('button', { name: 'จำสิ่งนี้' }).first().click();
  const remember = page.getByRole('dialog');
  await remember.getByLabel('ชื่อความจำ').fill('ช่องทางติดต่อ HR');
  await remember.getByRole('button', { name: 'ยืนยันและบันทึก' }).click();
  await expect(remember).toHaveCount(0);

  // As on Desktop: the answer keeps its thinking (folded) and how long it took, and can be rated. "ต้องแก้" opens a
  // reason row under the answer; a note there asks for a better answer in the same conversation.
  await expect(page.getByText('แสดงความคิด')).toBeVisible();
  await expect(page.getByText(/^ใช้เวลา \d+:\d\d$/)).toBeVisible();
  const good = page.getByRole('button', { name: 'ดี', exact: true });
  await good.click();
  await expect(good).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'ต้องแก้', exact: true }).click();
  const fix = page.getByRole('form', { name: 'คำตอบนี้ต้องแก้อะไร' });
  await fix.getByRole('textbox', { name: 'บอกเพิ่ม' }).fill('สรุปเป็นตาราง');
  const revision = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/runs'));
  await fix.getByRole('button', { name: 'ตอบใหม่' }).click();
  expect((await revision).postDataJSON().text).toBe('แก้คำตอบก่อนหน้าตามนี้: สรุปเป็นตาราง');
  await expect(page.getByRole('button', { name: 'ต้องแก้', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(good).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'หยุดงาน' }).click();
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0);

  // The answer becomes the task's draft, is saved in the Workspace, survives a reload and exports to Word.
  await page.getByRole('button', { name: 'เปิดในผลงาน' }).first().click();
  const pane = page.getByRole('complementary', { name: 'ผลงาน' });
  await expect(pane.getByText('ยังไม่บันทึก', { exact: false })).toBeVisible();
  const document = pane.getByRole('textbox', { name: 'ร่างเอกสาร' });
  await document.press('Control+Home');
  await pane.getByRole('combobox', { name: 'รูปแบบข้อความ' }).selectOption('h2');
  await expect(document.getByRole('heading', { level: 2 })).toContainText('คำตอบสังเคราะห์');
  const tabs = pane.getByRole('tablist', { name: 'ผลงาน', exact: true });
  await tabs.getByRole('tab', { name: 'เอกสาร', exact: true }).click();
  await expect(pane.getByRole('tabpanel', { name: 'เอกสาร' })).toContainText('ช่องทางติดต่อ.md');
  await tabs.getByRole('tab', { name: 'ร่างผลงาน' }).click();
  await expect(document.getByRole('heading', { level: 2 })).toContainText('คำตอบสังเคราะห์');
  await pane.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(pane.getByText(/บันทึกเวอร์ชัน \d+ แล้ว/)).toBeVisible();
  await page.reload();
  await page
    .getByRole('button', { name: new RegExp(QUESTION) })
    .first()
    .click();
  await page.getByRole('button', { name: 'เปิดร่าง' }).click();
  await expect(document.getByRole('heading', { level: 2 })).toContainText('คำตอบสังเคราะห์');
  const download = page.waitForEvent('download');
  await pane.getByRole('button', { name: 'ส่งออก', exact: true }).click();
  // A Word file built in the browser from the saved draft. (With every request routed, Chromium may not keep the
  // file name of a blob download, so its content is checked instead.)
  const archive = await JSZip.loadAsync(await readFile((await (await download).path())!));
  // Thai word breaks for Word are zero-width spaces between words.
  expect((await archive.file('word/document.xml')!.async('string')).replace(/\u200b/g, '')).toContain(
    'คำตอบสังเคราะห์',
  );
  await page.getByRole('button', { name: 'ปิดร่าง' }).click();

  // A second question is stopped from the chat while it streams; no answer follows.
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('ลาพักผ่อนได้กี่วัน');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  const stop = page.getByRole('button', { name: 'หยุดงาน' });
  await expect(stop).toBeVisible();
  await stop.click();
  await expect(stop).toHaveCount(0, { timeout: 10000 });
  // The scripted answer would finish within four seconds; after six there is still only the first one.
  await page.waitForTimeout(6000);
  await expect(page.getByText('(คำตอบสังเคราะห์)', { exact: false })).toHaveCount(1);

  await stepMenu('ความจำ');
  await expect(page.getByRole('heading', { name: 'ช่องทางติดต่อ HR' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'แชร์ใน workspace' })).toHaveCount(0);

  // Settings has the person's own profile and usage; organization-run sections are not offered.
  await page.getByRole('button', { name: 'การตั้งค่า', exact: true }).first().click();
  const sections = page.getByRole('tablist', { name: 'หมวดการตั้งค่า' });
  await expect(sections.getByRole('tab', { name: 'ทั่วไป' })).toHaveAttribute('aria-selected', 'true');
  await expect(sections.getByRole('tab', { name: /Google Workspace|เชื่อมต่อ AI|จัดการสมาชิก/ })).toHaveCount(
    0,
  );
  await sections.getByRole('tab', { name: 'ปริมาณการใช้' }).click();
  await expect(page.getByText('ใช้ AI วันนี้')).toBeVisible();
  await expect(page.getByText(/\/ 300 ครั้ง/)).toBeVisible();
  await sections.getByRole('tab', { name: 'ทั่วไป' }).click();
  await page.getByLabel('ชื่อเรียกของคุณ').fill('พี่ทดสอบ');
  await page.getByRole('button', { name: 'เปลี่ยนรูป' }).click();
  await page.getByLabel('อัปโหลดรูปโปรไฟล์', { exact: false }).setInputFiles({
    name: 'portrait.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      await page.evaluate(() => {
        const canvas = globalThis.document.createElement('canvas');
        canvas.width = canvas.height = 8;
        canvas.getContext('2d')!.fillRect(0, 0, 8, 8);
        return canvas.toDataURL('image/png').split(',')[1];
      }),
      'base64',
    ),
  });
  await expect(page.locator('.profile-summary img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await page.getByRole('button', { name: 'บันทึกโปรไฟล์และผู้ช่วย' }).click();
  await expect(page.getByText('บันทึกโปรไฟล์และผู้ช่วยแล้ว')).toBeVisible();
  await page.reload();
  await expect(page.locator('.profile-summary img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);

  // The drafting tools are offered too; they prepare a task as on Desktop.
  await tools.getByRole('button', { name: /^เครื่องมือร่างเอกสาร/ }).click();
  await expect(page.getByRole('heading', { name: 'เครื่องมือร่างเอกสาร' })).toBeVisible();
  const form = page.locator('form').first();
  await form.getByRole('textbox').first().fill('จ้างทำความสะอาดอาคาร (ข้อมูลสังเคราะห์)');
  await page.getByRole('button', { name: 'เตรียมร่างในบทสนทนา' }).click();
  // The form becomes the new task's saved draft, ready beside the chat as on Desktop.
  await expect(document).toContainText('จ้างทำความสะอาดอาคาร');
  await expect(pane.getByText(/บันทึกเวอร์ชัน \d+ แล้ว/)).toBeVisible();
  await page.getByRole('button', { name: 'ปิดร่าง' }).click();
  await tools.getByRole('button', { name: /^สื่อภายใน/ }).click();
  await expect(page.getByRole('heading', { name: /สื่อภายใน/ }).first()).toBeVisible();

  expect(external, 'nothing left the machine').toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('a scheduled task is saved from a template, runs now on the server and opens as a draft', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await signInCloud(page);
  await page.goto(APP + '/');
  // As on Desktop, scheduled tasks are the last tool at the top of the sidebar.
  await page
    .getByRole('complementary', { name: 'แถบงาน' })
    .getByRole('button', { name: 'งานตั้งเวลา' })
    .click();
  await expect(page.getByRole('heading', { name: 'งานตั้งเวลา', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: /สรุปงานประจำสัปดาห์/ }).click();
  const editor = page.getByRole('form', { name: 'งานตั้งเวลาใหม่' });
  await expect(editor.getByLabel('ชื่องานตั้งเวลา')).toHaveValue('สรุปงานประจำสัปดาห์');
  await expect(editor.getByText('ทุก ศ. เวลา 16:00 น.')).toBeVisible();
  await editor.getByRole('button', { name: 'บันทึกและเปิดใช้' }).click();
  const card = page.getByRole('list', { name: 'งานของฉัน' }).getByRole('listitem');
  await expect(card.getByText(/รอบถัดไป/)).toBeVisible();

  await card.getByRole('button', { name: 'ทำตอนนี้' }).click();
  await expect(card.getByText(/ร่างรอตรวจ/)).toBeVisible({ timeout: 20000 });
  await card.getByRole('button', { name: 'เปิดผล' }).click();
  await expect(page.getByText('(คำตอบสังเคราะห์)', { exact: false })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('a task row can be renamed, pinned and deleted, as on Desktop', async ({ page }) => {
  await signInCloud(page);
  await page.goto(APP + '/');
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('งานที่จะเปลี่ยนชื่อ');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(page.getByText('(คำตอบสังเคราะห์)', { exact: false })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 10000 });

  const tasks = page.locator('.sidebar .sessions');
  const row = tasks.locator('.session').filter({ hasText: 'งานที่จะเปลี่ยนชื่อ' });
  await row.hover();
  await row.getByRole('button', { name: 'เปลี่ยนชื่อ', exact: true }).click();
  await tasks.getByRole('textbox', { name: 'ชื่องาน' }).fill('ชื่อใหม่ของงาน');
  await tasks.getByRole('textbox', { name: 'ชื่องาน' }).press('Enter');
  const renamed = tasks.locator('.session').filter({ hasText: 'ชื่อใหม่ของงาน' });
  await expect(renamed).toBeVisible();

  await renamed.hover();
  await renamed.getByRole('button', { name: 'ปักหมุด', exact: true }).click();
  await expect(tasks.getByRole('region', { name: 'ปักหมุด' }).getByText('ชื่อใหม่ของงาน')).toBeVisible();

  await renamed.hover();
  await renamed.getByRole('button', { name: 'ลบงาน', exact: true }).click();
  await page.getByRole('dialog', { name: 'ลบงานนี้?' }).getByRole('button', { name: 'ลบงาน' }).click();
  await expect(tasks.getByText('ชื่อใหม่ของงาน')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.sidebar .sessions').getByText('ชื่อใหม่ของงาน')).toHaveCount(0);
});

test(
  'members can open the online list next to Feedback on a tablet or phone',
  { tag: '@all-viewports' },
  async ({ page, browser, isMobile }) => {
    const other = await browser.newContext();
    try {
      await signInCloud(await other.newPage(), 'e2e-admin');
      await signInCloud(page);
      await page.emulateMedia({ colorScheme: 'light' });
      await page.goto(APP);
      const header = page.getByRole('banner', { name: 'แถบหัวหน้าต่าง' });
      const button = header.getByRole('button', { name: /^คนออนไลน์ \d+ คน$/ });
      if (isMobile) await header.getByRole('button', { name: 'เมนู STeP' }).tap();
      const feedback = header.getByRole('button', { name: 'แจ้งปัญหา / เสนอแนะ' });
      await expect(feedback).toBeVisible();
      await button.click();
      const panel = header.getByRole('region', { name: 'รายชื่อคนออนไลน์' });
      await expect(panel.getByRole('listitem').filter({ hasText: 'ผู้ดูแล ทดสอบ' })).toBeVisible();
      await expect(panel.getByText('คุณ', { exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(button).toBeFocused();

      await page.setViewportSize({ width: 1180, height: 820 });
      await header.evaluate((element) =>
        (element as HTMLElement).style.setProperty('--titlebar-top-inset', '24px'),
      );
      await expect(header).toHaveCSS('padding-top', '24px');
      await expect(header).toHaveCSS('background-color', 'rgb(255, 255, 255)');
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#ffffff');
      await expect(button).toBeInViewport();
      await expect(feedback).toBeInViewport();
    } finally {
      await other.close();
    }
  },
);

test('“แจ้งปัญหา / เสนอแนะ” goes to the administrators, as on Desktop, and can carry the answer', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await mockGoogleSignIn(page);
  await page.goto(APP + '/');

  // From the title bar: a problem, confirmed with what goes and where before anything is sent.
  await page.getByRole('button', { name: 'แจ้งปัญหา / เสนอแนะ' }).click();
  let report = page.getByRole('dialog', { name: 'แจ้งปัญหา / เสนอแนะ' });
  await expect(report.getByRole('radio', { name: 'ปัญหาการใช้งาน' })).toBeChecked();
  await expect(report.getByText('แนบคำตอบของ AI ข้อนี้ไปด้วย')).toHaveCount(0);
  await report.getByRole('textbox').fill('ปุ่มส่งคำขอกดยากบนจอเล็ก');
  await report.getByRole('button', { name: 'ส่งถึงผู้ดูแล' }).click();
  const confirm = page.getByRole('dialog', { name: 'ส่งเรื่องนี้ถึงผู้ดูแลแอป' });
  await expect(confirm.getByText(/script\.google\.com/)).toBeVisible();
  await confirm.getByRole('button', { name: 'ส่งถึงผู้ดูแล' }).click();
  await expect(page.getByText('ส่งถึงผู้ดูแลแล้ว เลขที่ FB-E2E-0001', { exact: false })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'ปิด', exact: true }).last().click();

  // Personal data never leaves: the Gateway runs Desktop's check first and the dialog says why.
  await page.getByRole('button', { name: 'แจ้งปัญหา / เสนอแนะ' }).click();
  report = page.getByRole('dialog', { name: 'แจ้งปัญหา / เสนอแนะ' });
  await report.getByRole('textbox').fill('โทรกลับที่ 081-234-5678 ได้เลย');
  await report.getByRole('button', { name: 'ส่งถึงผู้ดูแล' }).click();
  await page
    .getByRole('dialog', { name: 'ส่งเรื่องนี้ถึงผู้ดูแลแอป' })
    .getByRole('button', { name: 'ส่งถึงผู้ดูแล' })
    .click();
  await expect(page.getByRole('alert').getByText('พบข้อมูลส่วนบุคคลหรือรหัสลับในข้อความ')).toBeVisible();
  await page
    .getByRole('dialog', { name: 'แจ้งปัญหา / เสนอแนะ' })
    .getByRole('button', { name: 'ยกเลิก' })
    .click();

  // From a wrong answer, as Desktop's "ต้องแก้" offers: the note carries over and the answer can go with it.
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill(QUESTION);
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(page.getByText('(คำตอบสังเคราะห์)', { exact: false })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 10000 });
  await page.getByRole('button', { name: 'ต้องแก้', exact: true }).click();
  const fix = page.getByRole('form', { name: 'คำตอบนี้ต้องแก้อะไร' });
  await fix.getByRole('textbox', { name: 'บอกเพิ่ม' }).fill('ชื่อทีมในคำตอบไม่ถูก');
  await fix.getByRole('button', { name: 'แจ้งปัญหาแอป' }).click();
  report = page.getByRole('dialog', { name: 'แจ้งปัญหา / เสนอแนะ' });
  await expect(report.getByRole('radio', { name: 'คำตอบไม่ถูกต้อง' })).toBeChecked();
  await expect(report.getByRole('textbox')).toHaveValue('ชื่อทีมในคำตอบไม่ถูก');
  await report.getByRole('checkbox', { name: 'แนบคำตอบของ AI ข้อนี้ไปด้วย' }).check();
  await report.getByRole('button', { name: 'ส่งถึงผู้ดูแล' }).click();
  await page
    .getByRole('dialog', { name: 'ส่งเรื่องนี้ถึงผู้ดูแลแอป' })
    .getByRole('button', { name: 'ส่งถึงผู้ดูแล' })
    .click();
  await expect(page.getByText('ส่งถึงผู้ดูแลแล้ว เลขที่ FB-E2E-ANSWER', { exact: false })).toBeVisible();

  // And from the STeP menu's help group.
  await page.getByRole('dialog').getByRole('button', { name: 'ปิด', exact: true }).last().click();
  await page.getByRole('button', { name: 'เมนู STeP', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /^แจ้งปัญหา \/ เสนอแนะ/ })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('without a credential the sign-in screen offers Google’s own button, not the Supabase one', async ({
  page,
}) => {
  await page.route('**/*', (route) =>
    ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
      ? route.continue()
      : route.abort(),
  );
  await page.goto(APP + '/');
  await expect(page.getByRole('heading', { name: /พื้นที่ทำงานของคุณ/ })).toBeVisible();
  // Google's script is blocked here, so the button cannot load; the app says so instead of offering a dead button.
  await expect(page.getByRole('button', { name: 'ลงชื่อเข้าใช้ด้วย Google' })).toHaveCount(0);
  await expect(page.getByText('ระบบยังไม่เปิดให้เข้าใช้งานจริง')).toHaveCount(0);
});

test(
  'mobile switches chat AI sources on the home request and its follow-up without a Google checkbox',
  { tag: '@mobile' },
  async ({ page }) => {
    await signInCloud(page);
    await page.route('**/api/google', (route) =>
      route.fulfill({ json: { configured: true, status: 'ready', services: ['calendar-read'] } }),
    );
    const sent: { text: string; aiSource: string }[] = [];
    // The browser contract only: a completed synthetic run, without contacting Google.
    await page.route('**/api/workspaces/*/runs', (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const body = route.request().postDataJSON();
      expect(body).not.toHaveProperty('useGoogle');
      sent.push({ text: body.text, aiSource: body.aiSource });
      return route.fulfill({
        json: {
          id: 'run_' + '4'.repeat(32),
          sessionId: body.sessionId,
          workspaceId: route.request().url().split('/').at(-2),
          status: 'done',
          startedAt: new Date().toISOString(),
        },
      });
    });
    await page.goto(APP);
    const google = page.getByRole('checkbox', { name: /อ่าน Google/ });
    await expect(google).toHaveCount(0);
    const options = page.getByRole('button', { name: 'ตัวเลือกแชต' });
    const tools = page.getByRole('dialog', { name: 'ตัวเลือกแชต' });
    const close = tools.getByRole('button', { name: 'ปิด', exact: true });
    await options.click();
    await expect(google).toHaveCount(0);
    const model = tools.getByRole('combobox', { name: 'แหล่ง AI สำหรับแชต' });
    await expect(model).toHaveValue('organization');
    await model.selectOption('local');
    await close.click();
    const text = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await text.fill('วันนี้มีประชุมไหม');
    await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
    await expect.poll(() => sent.slice()).toEqual([{ text: 'วันนี้มีประชุมไหม', aiSource: 'local' }]);
    await expect(text).toHaveValue('');
    await expect(google).toHaveCount(0);
    await options.click();
    await expect(google).toHaveCount(0);
    await expect(model).toHaveValue('local');
    await model.selectOption('organization');
    await close.click();
    await text.fill('แล้วพรุ่งนี้ล่ะ');
    await text.press('Enter');
    await expect
      .poll(() => sent.slice())
      .toEqual([
        { text: 'วันนี้มีประชุมไหม', aiSource: 'local' },
        { text: 'แล้วพรุ่งนี้ล่ะ', aiSource: 'organization' },
      ]);
    await expect(page.getByRole('dialog', { name: 'ข้อมูลที่จะให้ AI อ่าน' })).toHaveCount(0);
  },
);

test(
  'a mobile administrator exports a formatted draft after granting a Google account access',
  { tag: '@mobile' },
  async ({ page }) => {
    const recipient = 'invitee+draft@step.example';
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP });
    await signInCloud(page, 'e2e-admin');
    await page.goto(APP + '/settings');
    await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
    await page.getByRole('tab', { name: 'สมาชิก', exact: true }).click();
    await page.getByRole('textbox', { name: 'อีเมลพนักงานที่จะเชิญ' }).fill(recipient);
    await page.getByRole('button', { name: 'เชิญ', exact: true }).click();

    const draft = page.getByRole('dialog', { name: 'อีเมลเชิญเข้าใช้งาน' });
    await expect(draft.getByText('ยินดีต้อนรับสู่ STeP AI')).toBeVisible();
    await expect(draft.getByRole('link', { name: 'เปิด Cloud Workspace' })).toHaveAttribute(
      'href',
      APP + '/',
    );
    const compose = await draft.getByRole('link', { name: 'เปิดแอปอีเมล' }).getAttribute('href');
    const mail = new URL(compose!);
    expect(decodeURIComponent(mail.pathname)).toBe(recipient);
    expect(mail.searchParams.get('subject')).toBe('คำเชิญ STeP AI');
    expect(mail.searchParams.get('body')).toContain('ลงชื่อเข้าใช้ด้วยบัญชี Google ' + recipient);

    await draft.getByRole('button', { name: 'คัดลอกแบบจัดรูปแบบ' }).click();
    await expect(draft.getByRole('status')).toContainText('คัดลอกแล้ว');
    const clipboard = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      return (await item.getType('text/html')).text();
    });
    expect(clipboard).toContain('ยินดีต้อนรับสู่ STeP AI');
    expect(clipboard).toContain(recipient);

    const downloadReady = page.waitForEvent('download');
    await draft.getByRole('button', { name: 'ดาวน์โหลด .eml' }).click();
    const download = await downloadReady;
    expect(download.suggestedFilename()).toBe('STeP-AI-invitation.eml');
    const file = await readFile(await download.path(), 'utf8');
    expect(file).toContain(`To: ${recipient}\r\n`);
    expect(file).toContain('X-Unsent: 1');
    const html =
      /Content-Type: text\/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)--step-ai-invitation--/.exec(
        file,
      );
    expect(html).not.toBeNull();
    const content = Buffer.from(html![1], 'base64').toString('utf8');
    expect(content).toContain(`href="${APP}/"`);
    expect(content).toContain(recipient);

    await draft.getByRole('button', { name: 'ปิด' }).click();
    const member = page.locator('.cloud-members > div').filter({ hasText: recipient });
    await member.getByRole('button', { name: 'อีเมลเชิญ' }).click();
    await expect(draft.getByText('ลงชื่อเข้าใช้ด้วยบัญชี Google ' + recipient)).toBeVisible();
  },
);

test(
  'a mobile administrator reads OpenRouter credit and saves the Cloud model',
  { tag: '@mobile' },
  async ({ page }) => {
    await signInCloud(page, 'e2e-admin');
    await page.goto(APP + '/settings');
    const finder = page.getByRole('searchbox', { name: 'ค้นหาการตั้งค่า' });
    await finder.fill('credit');
    await page
      .getByRole('region', { name: 'ผลค้นหาการตั้งค่า' })
      .getByRole('button', { name: 'ผู้ดูแลระบบ' })
      .click();
    await expect(page.getByRole('tab', { name: 'ผู้ดูแลระบบ' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(/74\.75/)).toBeVisible();
    await expect(page.getByText(/วงเงิน.*20\.00.*เหลือ.*14\.00/)).toBeVisible();
    const model = page.getByRole('combobox', { name: 'โมเดลสำหรับ Cloud Workspace ของทุกคน' });
    const catalogId = 'synthetic/synthetic-catalog-model-with-a-long-identifier-for-openrouter-chat';
    await page.getByRole('searchbox', { name: 'ค้นหาโมเดล OpenRouter' }).fill('Synthetic Catalog');
    await model.selectOption(catalogId);
    await page.getByRole('button', { name: 'บันทึกโมเดล' }).click();
    await expect(page.getByText('บันทึกโมเดลแล้ว')).toBeVisible();
    await page.reload();
    await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
    await page.getByRole('tab', { name: 'AI และเครดิต' }).click();
    await expect(model).toHaveValue(catalogId);
  },
);

test('an administrator chooses the meeting transcription model among the installed ones', async ({
  page,
}) => {
  await signInCloud(page, 'e2e-admin');
  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
  await page.getByRole('tab', { name: 'AI และเครดิต' }).click();
  const models = page.getByRole('radiogroup', { name: 'โมเดลถอดเสียง' });
  const poopey = models.getByRole('radio', { name: /Paxa PoopeyASR/ });
  const visai = models.getByRole('radio', { name: /VISAI OpenSpeech/ });
  await expect(poopey).toBeChecked();
  await expect(models.getByRole('radio', { name: /Typhoon/ })).toBeDisabled();
  await expect(models.getByText('ยังไม่ได้ติดตั้งบนเครื่อง')).toBeVisible();
  const card = page.locator('section.settings-card').filter({ has: models });
  await visai.check();
  await card.screenshot({ path: 'test-results/admin-asr-model.png' });
  await card.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(card.getByText('บันทึกแล้ว ใช้กับไฟล์เสียงถัดไป')).toBeVisible();
  await page.reload();
  await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
  await page.getByRole('tab', { name: 'AI และเครดิต' }).click();
  await expect(visai).toBeChecked();
  // Back to the server's default, so later tests read with it.
  await poopey.check();
  await card.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(card.getByText('บันทึกแล้ว ใช้กับไฟล์เสียงถัดไป')).toBeVisible();
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(
    'mobile workspace opens with only the STeP mark and respects motion = ' + reducedMotion,
    { tag: '@mobile' },
    async ({ page }) => {
      await signInCloud(page);
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion });
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/api/workspaces', async (route) => {
        await waiting;
        await route.continue();
      });
      await page.goto(APP);
      const splash = page.locator('.workspace-splash');
      try {
        await expect(splash.getByRole('img', { name: 'STeP' })).toBeVisible();
        await expect(splash.getByRole('status')).toContainText('กำลังเปิดพื้นที่ทำงาน');
        expect(
          await splash.evaluate((element) => element.querySelector('.sr-only')!.clientWidth),
        ).toBeLessThanOrEqual(1);
        await page.evaluate(() => {
          const observer = new MutationObserver(() => {
            const mark = document.querySelector('.mobile-welcome .brand-symbol');
            if (!mark) return;
            document.body.dataset.moved = String(mark.getAnimations().length > 0);
            observer.disconnect();
          });
          observer.observe(document.body, { childList: true, subtree: true });
        });
      } finally {
        release();
      }
      await expect(page.locator('.mobile-welcome .brand-symbol')).toBeVisible();
      await expect(splash).toHaveCount(0);
      await expect(page.locator('body')).toHaveAttribute(
        'data-moved',
        String(reducedMotion === 'no-preference'),
      );
      await expect(page.getByText('เริ่มต้นงานที่อยากทำ', { exact: true })).toHaveCount(0);
      const input = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
      expect((await input.boundingBox())!.y).toBeGreaterThan(page.viewportSize()!.height * 0.7);
    },
  );
}

test(
  'iPhone sized screens keep chat controls reachable and expose task actions to touch',
  { tag: '@mobile' },
  async ({ page }) => {
    await signInCloud(page);
    await page.goto(APP);
    const send = page.getByRole('button', { name: 'ส่งคำขอ' });
    const attach = page.getByRole('button', { name: 'แนบไฟล์', exact: true });
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [430, 932],
      [932, 430],
    ]) {
      await page.setViewportSize({ width, height });
      await expect(page.getByRole('button', { name: 'เปิดเมนู', exact: true })).toBeVisible();
      await expect(send).toBeInViewport();
      const addBox = (await attach.boundingBox())!;
      const sendBox = (await send.boundingBox())!;
      expect(addBox.height).toBeGreaterThanOrEqual(44);
      expect(sendBox.height).toBeGreaterThanOrEqual(44);
      expect(Math.abs(addBox.y - sendBox.y)).toBeLessThan(3);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const menu = page.getByRole('button', { name: 'เมนู STeP', exact: true });
    await menu.tap();
    await page.getByRole('button', { name: 'สร้าง workspace', exact: true }).tap();
    const createProject = page.getByRole('dialog', { name: 'สร้าง workspace' });
    await createProject.getByLabel('ชื่อ workspace').fill('โครงการจาก iPhone');
    await createProject.getByRole('button', { name: 'สร้าง workspace' }).tap();
    await expect(createProject).toHaveCount(0);
    await menu.tap();
    const selectedProject = page.getByRole('combobox', { name: 'เลือก workspace' });
    const workspaceId = await selectedProject.inputValue();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    expect(workspaceId).toMatch(/^ws_/);
    await composer.fill('ทดสอบสำเนางานจากมือถือ');
    // Simulate Safari shrinking/panning only the visual viewport for the software keyboard.
    await page.evaluate(() => {
      Object.defineProperties(visualViewport!, {
        height: { configurable: true, value: 370 },
        offsetTop: { configurable: true, value: 24 },
      });
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    await expect(page.locator('html')).toHaveAttribute('data-keyboard', 'open');
    const box = (await send.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(394);
    await page.evaluate(() => {
      Reflect.deleteProperty(visualViewport!, 'height');
      Reflect.deleteProperty(visualViewport!, 'offsetTop');
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    // A slow status poll must not delay text already arriving over the workspace stream.
    let release!: () => void;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    await page.route('**/runs/run_*', async (route) => {
      await gate;
      await route.continue();
    });
    await send.tap();
    try {
      await expect(
        page
          .locator('.message.assistant')
          .getByText(/ติดต่อฝ่ายบุคคล/)
          .first(),
      ).toBeVisible({ timeout: 15000 });
    } finally {
      release();
    }
    await expect(page.getByRole('button', { name: 'จำสิ่งนี้' }).first()).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: 'ตัวเลือกงานนี้' }).tap();
    await page.getByRole('menuitem', { name: 'ทำสำเนาเป็นงานใหม่' }).tap();
    await menu.tap();
    await expect(selectedProject).toHaveValue(workspaceId);
    await page.keyboard.press('Escape');
    const copyTitle = page.locator('.topbar-name');
    await expect(copyTitle).toHaveText(/ทดสอบสำเนางานจากมือถือ.*\(fork\)/);
    await expect(page.locator('.message.assistant').first()).toBeVisible();
    await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).tap();
    const actions = page
      .getByRole('button', { name: 'จัดการงาน ' + (await copyTitle.innerText()), exact: true })
      .first();
    await actions.tap();
    const group = page.getByRole('group', { name: /^คำสั่งสำหรับ .*\(fork\)/ }).first();
    await group.getByRole('button', { name: 'เปลี่ยนชื่อ' }).tap();
    const rename = page.getByRole('textbox', { name: 'ชื่องาน' });
    await rename.fill('สำเนาสำหรับมือถือ');
    await rename.press('Enter');
    await page
      .getByRole('button', { name: /^สำเนาสำหรับมือถือ/ })
      .first()
      .tap();
    await expect(copyTitle).toHaveText('สำเนาสำหรับมือถือ');
    await page.getByRole('button', { name: 'เมนู STeP', exact: true }).tap();
    await page.getByRole('menuitem', { name: /^การตั้งค่า/ }).tap();
    const finder = page.getByRole('searchbox', { name: 'ค้นหาการตั้งค่า' });
    await finder.fill('OpenRouter');
    await expect(page.getByText('ไม่พบหมวดที่ตรงกับคำค้น')).toBeVisible();
    await finder.fill('theme');
    await finder.press('Enter');
    await expect(page.getByRole('tab', { name: 'บัญชีและองค์กร' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'กลับไปทำงาน' }).tap();
    await expect(copyTitle).toHaveText('สำเนาสำหรับมือถือ');
  },
);

test(
  'sliding cookie session stays HttpOnly across tabs, delivers feedback without another sign-in, and signs out cleanly',
  { tag: '@all-viewports' },
  async ({ page, isMobile }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await signInCloud(page);
    await page.goto(APP + '/');
    await expect(page.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();

    // Session cookie is HttpOnly (unreadable to JS) and nothing is stored in sessionStorage.
    expect(await page.evaluate(() => document.cookie)).not.toContain('step_session');
    expect(await page.evaluate(() => sessionStorage.getItem('step-gateway-credential'))).toBeNull();

    // Opening a second tab shares the 15-day cookie session automatically.
    const second = await page.context().newPage();
    await second.goto(APP + '/');
    await expect(second.getByRole('textbox', { name: 'ข้อความถึง AI' })).toBeVisible();
    await second.close();

    // A subsequent visit has a verified session but no in-memory Google ID token. The local inbox accepts the report.
    const googleRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().startsWith('https://accounts.google.com/gsi/')) googleRequests.push(request.url());
    });
    if (isMobile) await page.getByRole('button', { name: 'เมนู STeP', exact: true }).click();
    await page.getByRole('button', { name: 'แจ้งปัญหา / เสนอแนะ' }).click();
    const report = page.getByRole('dialog', { name: 'แจ้งปัญหา / เสนอแนะ' });
    await report.getByRole('textbox').fill('ทดสอบยืนยัน Google ก่อนส่ง');
    await report.getByRole('button', { name: 'ส่งถึงผู้ดูแล' }).click();
    await page
      .getByRole('dialog', { name: 'ส่งเรื่องนี้ถึงผู้ดูแลแอป' })
      .getByRole('button', { name: 'ส่งถึงผู้ดูแล' })
      .click();
    await expect(report.getByRole('status')).toContainText('ส่งถึงผู้ดูแลแล้ว เลขที่ FB-WEB-');
    await expect(
      report.getByText('บันทึกเรื่องไว้ในหน้าผู้ดูแลระบบของเว็บแล้ว โดยไม่ได้ส่งไป Google Sheet'),
    ).toBeVisible();
    expect(googleRequests).toEqual([]);
    await page.getByRole('dialog').getByRole('button', { name: 'ปิด', exact: true }).last().click();

    // Explicit logout revokes the cookie and keeps the browser signed out across reload.
    await page.unroute('https://accounts.google.com/gsi/client');
    await page.route('https://accounts.google.com/gsi/client', (route) => route.abort());
    await page.getByRole('button', { name: 'เมนู STeP', exact: true }).click();
    await page.getByRole('menuitem', { name: 'ออกจากระบบ' }).click();
    await expect(page.getByRole('heading', { name: /พื้นที่ทำงานของคุณ/ })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: /พื้นที่ทำงานของคุณ/ })).toBeVisible();
    expect(pageErrors).toEqual([]);
  },
);

test('administrators view answer ratings and manage feedback without breaking anonymity', async ({
  page,
  browser,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  adminPage.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await signInCloud(adminPage, 'e2e-admin');
    const baselineRes = await adminPage.request.get(`${GATEWAY}/api/admin/feedback`);
    expect(baselineRes.ok()).toBe(true);
    const baseline = (await baselineRes.json()) as {
      counts: { total: number };
      ratings: { today: { good: number; fix: number } };
    };

    // Employee sets profile, rates one answer "ดี", and sends one named + one anonymous feedback.
    await mockGoogleSignIn(page);
    await page.goto(APP + '/settings');
    await page.getByLabel('ชื่อเรียกของคุณ').fill('ผู้ทดสอบระบบ');
    await page.getByLabel('ทีมหลัก').selectOption('ga');
    await page.getByRole('button', { name: 'บันทึกโปรไฟล์และผู้ช่วย' }).click();
    await expect(page.getByText('บันทึกโปรไฟล์และผู้ช่วยแล้ว')).toBeVisible();

    await page.getByRole('button', { name: 'กลับไปทำงาน' }).click();
    await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('สรุปวิธีติดต่อฝ่ายบุคคล');
    await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
    await expect(page.getByText('(คำตอบสังเคราะห์)', { exact: false })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: 'หยุดงาน' })).toHaveCount(0, { timeout: 10000 });

    const good = page.getByRole('button', { name: 'ดี', exact: true }).first();
    await good.click();
    await expect(good).toHaveAttribute('aria-pressed', 'true');

    // Named feedback with attached AI answer via the "ต้องแก้" shortcut.
    await page.getByRole('button', { name: 'ต้องแก้', exact: true }).first().click();
    const fix = page.getByRole('form', { name: 'คำตอบนี้ต้องแก้อะไร' });
    await fix.getByRole('textbox', { name: 'บอกเพิ่ม' }).fill('คำตอบตัวเลขงบคลาดเคลื่อน');
    await fix.getByRole('button', { name: 'แจ้งปัญหาแอป' }).click();
    let report = page.getByRole('dialog', { name: 'แจ้งปัญหา / เสนอแนะ' });
    await expect(report.getByRole('radio', { name: 'คำตอบไม่ถูกต้อง' })).toBeChecked();
    await report.getByRole('checkbox', { name: 'แนบคำตอบของ AI ข้อนี้ไปด้วย' }).check();
    await expect(report.getByRole('checkbox', { name: /ใส่ชื่อของฉัน/ })).toBeChecked();
    await report.getByRole('button', { name: 'ส่งถึงผู้ดูแล' }).click();
    await page
      .getByRole('dialog', { name: 'ส่งเรื่องนี้ถึงผู้ดูแลแอป' })
      .getByRole('button', { name: 'ส่งถึงผู้ดูแล' })
      .click();
    await expect(page.getByText('ส่งถึงผู้ดูแลแล้ว เลขที่ FB-E2E-ANSWER', { exact: false })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'ปิด', exact: true }).last().click();

    // Anonymous idea feedback from the title bar.
    await page.getByRole('button', { name: 'แจ้งปัญหา / เสนอแนะ' }).click();
    report = page.getByRole('dialog', { name: 'แจ้งปัญหา / เสนอแนะ' });
    await report.getByRole('radio', { name: 'ข้อเสนอแนะ' }).check();
    await report.getByRole('textbox').fill('อยากให้หน้าแรกมีปุ่มลัดเพิ่ม');
    await report.getByRole('checkbox', { name: /ใส่ชื่อของฉัน/ }).uncheck();
    await report.getByRole('button', { name: 'ส่งถึงผู้ดูแล' }).click();
    await page
      .getByRole('dialog', { name: 'ส่งเรื่องนี้ถึงผู้ดูแลแอป' })
      .getByRole('button', { name: 'ส่งถึงผู้ดูแล' })
      .click();
    await expect(page.getByText('ส่งถึงผู้ดูแลแล้ว เลขที่ FB-E2E-0001', { exact: false })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'ปิด', exact: true }).last().click();

    // Administrator finds the feedback section via Settings search and manages the inbox.
    await adminPage.goto(APP + '/settings');
    await adminPage.getByRole('searchbox', { name: 'ค้นหาการตั้งค่า' }).fill('feedback');
    await adminPage
      .getByRole('region', { name: 'ผลค้นหาการตั้งค่า' })
      .getByRole('button', { name: 'ผู้ดูแลระบบ' })
      .click();
    await expect(adminPage.getByRole('tab', { name: 'ผู้ดูแลระบบ' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const feedbackSection = adminPage.locator('.cloud-feedback');
    await expect(feedbackSection.getByRole('heading', { name: 'ความเห็นและข้อเสนอแนะ' })).toBeVisible();
    await expect(
      feedbackSection.getByText(
        `วันนี้ ดี ${baseline.ratings.today.good + 1}, ต้องแก้ ${baseline.ratings.today.fix}`,
      ),
    ).toBeVisible();

    const anonCard = feedbackSection
      .locator('.feedback-admin-item')
      .filter({ hasText: 'อยากให้หน้าแรกมีปุ่มลัดเพิ่ม' })
      .first();
    await expect(anonCard).toContainText('ผู้ส่ง: ไม่ระบุชื่อ');
    await expect(anonCard).not.toContainText('e2e@step.example');
    await expect(anonCard).not.toContainText('ผู้ทดสอบระบบ');

    const namedCard = feedbackSection
      .locator('.feedback-admin-item')
      .filter({ hasText: 'คำตอบตัวเลขงบคลาดเคลื่อน' })
      .first();
    await expect(namedCard).toContainText('ผู้ทดสอบระบบ, GA (e2e@step.example)');
    await namedCard.getByText('คำตอบของ AI ที่แนบ').click();
    await expect(namedCard.locator('pre')).toContainText('(คำตอบสังเคราะห์)');

    await feedbackSection.getByLabel('กรองตามประเภทความเห็น').selectOption('answer');
    await expect(namedCard).toBeVisible();
    await expect(anonCard).toHaveCount(0);
    await feedbackSection.getByLabel('กรองตามประเภทความเห็น').selectOption('all');

    await feedbackSection.getByLabel('กรองตามสถานะความเห็น').selectOption('new');
    await expect(namedCard).toBeVisible();
    await namedCard.getByLabel('สถานะของ FB-E2E-ANSWER').selectOption('reviewing');
    await namedCard.getByLabel('หมายเหตุผู้ดูแลของ FB-E2E-ANSWER').fill('กำลังตรวจเอกสารอ้างอิง');
    await namedCard.getByRole('button', { name: 'บันทึก', exact: true }).click();
    await expect(feedbackSection.getByText('บันทึกสถานะแล้ว')).toBeVisible();

    // Persisted after full page reload.
    await feedbackSection.getByLabel('กรองตามสถานะความเห็น').selectOption('all');
    await adminPage.reload();
    await adminPage.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
    await adminPage.getByRole('tab', { name: 'ข้อเสนอแนะ' }).click();
    const persistedCard = adminPage
      .locator('.feedback-admin-item')
      .filter({ hasText: 'คำตอบตัวเลขงบคลาดเคลื่อน' })
      .first();
    await expect(persistedCard.locator('.feedback-status-reviewing')).toHaveText('กำลังดู');
    await expect(persistedCard.getByLabel('หมายเหตุผู้ดูแลของ FB-E2E-ANSWER')).toHaveValue(
      'กำลังตรวจเอกสารอ้างอิง',
    );
    await expect(persistedCard).toContainText('อัปเดตโดย admin@step.example');
    expect(pageErrors).toEqual([]);
  } finally {
    await adminContext.close();
  }
});

test('desktop parity: white top bar, looped font, official icon, STeP knowledge base, workspace file preview, rich answers/ask_user, and claims', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) return route.abort();
    return route.continue();
  });

  await signInCloud(page);
  await page.goto(APP + '/');

  // Items 2, 3, 4: white theme-color, Noto Sans Thai Looped default UI font, and official STeP icon.
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#ffffff');
  const fontFamily = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  expect(fontFamily).toContain('Noto Sans Thai Looped');
  const iconRes = await page.request.get(APP + '/icon.svg');
  expect(iconRes.ok()).toBe(true);
  const iconSvg = await iconRes.text();
  expect(iconSvg).toContain('#ffc609');
  expect(iconSvg).toContain('#231f20');

  // Item 5: STeP organization knowledge base inside Settings.
  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'คลังความรู้ STeP' }).click();
  await expect(page.getByRole('heading', { name: /เอกสารองค์กรที่ลงทะเบียน/ })).toBeVisible();
  await page.getByRole('button', { name: 'เปิดอ่าน' }).first().click();
  const docModal = page.getByRole('dialog');
  await expect(docModal).toBeVisible();
  await docModal.getByRole('button', { name: 'ปิด', exact: true }).last().click();
  await expect(docModal).toHaveCount(0);

  // Item 6: Workspace read-only file preview pane.
  await page.goto(APP + '/documents');
  await page.getByLabel('เลือกไฟล์อัปโหลด').setInputFiles({
    name: 'บันทึกพรีวิว.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# หัวข้อพรีวิวทดสอบ\n\nเนื้อหาสังเคราะห์สำหรับพรีวิว'),
  });
  await page.getByRole('button', { name: 'ดูไฟล์ บันทึกพรีวิว.md' }).click();
  const preview = page.locator('section.file-preview');
  await expect(preview).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'หัวข้อพรีวิวทดสอบ' })).toBeVisible({ timeout: 15000 });
  await preview.getByRole('button', { name: 'ดูข้อความดิบ' }).click();
  await expect(preview.locator('pre.file-preview-raw')).toContainText('# หัวข้อพรีวิวทดสอบ');

  // Item 7: QuestionCard (ask_user), callout alert, KaTeX math, and Mermaid SVG diagram.
  await page.goto(APP + '/');
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('__E2E_RICH_QUESTION__');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  const questionCard = page.locator('section.tool-question');
  await expect(questionCard).toBeVisible({ timeout: 15000 });
  await questionCard.getByRole('button', { name: /แบบตารางสรุป/ }).click();
  await expect(questionCard).toHaveCount(0, { timeout: 10000 });
  const assistantMessage = page.locator('.message.assistant').last();
  await expect(assistantMessage.locator('.chat-alert.alert-note')).toContainText('แบบตารางสรุป', {
    timeout: 15000,
  });
  await expect(assistantMessage.locator('.katex').first()).toBeVisible();
  await expect(assistantMessage.locator('figure.chat-diagram .chat-diagram-stage svg')).toBeVisible({
    timeout: 15000,
  });

  // Item 1: claims ("เรื่องเบิก"), the web's own page over Desktop's packets. Its steps have their own test below.
  await page.goto(APP + '/receipt');
  await page.getByRole('button', { name: 'เรื่องเบิก' }).click();
  await expect(page.getByRole('heading', { name: 'เริ่มเรื่องเบิก' })).toBeVisible({ timeout: 15000 });

  expect(pageErrors).toEqual([]);
});

test('a claim goes from three answers to its papers to one PDF', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await signInCloud(page, 'e2e-claim-by-hand');
  await page.goto(APP + '/receipt');
  await page.getByRole('button', { name: 'เรื่องเบิก' }).click();
  const claims = page.locator('.claims');

  // "Paid" goes to the receipt check with its picker already open: in the tap itself, or iPhone ignores it.
  await Promise.all([
    page.waitForEvent('filechooser', { timeout: 3000 }),
    claims.getByRole('button', { name: /จ่ายแล้ว มีใบเสร็จ/ }).click(),
  ]);
  await expect(page.getByRole('button', { name: 'ตรวจใบเสร็จ', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'เรื่องเบิก' }).click();

  const accessible = async () =>
    expect(
      (await new AxeBuilder({ page }).include('.claims').withTags(['wcag2a', 'wcag2aa']).analyze())
        .violations,
    ).toEqual([]);
  await accessible();

  // Three answers. The date is typed the way staff write it, without dots.
  await claims.getByRole('button', { name: /ขอกรอกเอง/ }).click();
  const next = claims.getByRole('button', { name: 'ดูเอกสารที่ต้องใช้' });
  await expect(next).toBeDisabled();
  await claims.getByLabel('ร้านหรือผู้รับเงิน').fill('ร้านป้ายตัวอย่าง');
  await claims.getByLabel('วันที่', { exact: true }).fill('1 ธค 2568');
  await claims.getByLabel('ยอดเงิน (บาท)').fill('12,000');
  await claims.getByRole('button', { name: /เลือกค่าใช้จ่าย/ }).click();
  await page.getByLabel('ค้นค่าใช้จ่าย').fill('ป้าย');
  await page.getByRole('button', { name: /หมวด B1 / }).click();
  await claims.getByRole('button', { name: 'อบรม', exact: true }).click();
  await claims.getByRole('button', { name: 'ยืมเงินมา' }).click();
  await expect(claims.getByRole('heading', { name: 'ค่าจัดงานอบรม' })).toBeVisible();
  await expect(claims.getByText(/ยอดเกินเพดาน 10,000 บาทของหมวด B1/)).toBeVisible();
  await accessible();
  await next.click();

  // The papers, and a deadline that says it has passed.
  await expect(claims.getByText('มีแล้ว 0 จาก 5')).toBeVisible();
  await expect(claims.getByText('รายงานขอความเห็นชอบ เลยกำหนด 4 ธ.ค. 2568 แล้ว')).toBeVisible();

  await accessible();

  // Answers survive a reload, and closing the picker without a file never locks the page.
  await page.reload();
  await expect(claims.getByText('มีแล้ว 0 จาก 5')).toBeVisible({ timeout: 15000 });
  const [closed] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 3000 }),
    claims.getByRole('button', { name: 'แนบ ใบขอเบิก FM-AF-002' }).click(),
  ]);
  await closed.element().dispatchEvent('cancel');
  await expect(claims.getByRole('button', { name: 'แนบ ใบขอเบิก FM-AF-002' })).toBeEnabled();

  const picture = (shade: number) =>
    page.evaluate(async (value) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 8 });
      const ink = canvas.getContext('2d')!;
      ink.fillStyle = `rgb(${value},${value},${value})`;
      ink.fillRect(0, 0, 8, 8);
      return canvas.toDataURL('image/png').split(',')[1];
    }, shade);
  const png = async (name: string, shade: number) => ({
    name,
    mimeType: 'image/png',
    buffer: Buffer.from(await picture(shade), 'base64'),
  });
  // One button takes several files; names that say what they are go to their rows, the rest wait for an answer.
  const [several] = await Promise.all([
    page.waitForEvent('filechooser'),
    claims.getByRole('button', { name: 'แนบเอกสารที่ขาด' }).click(),
  ]);
  await several.setFiles([
    await png('ใบเสร็จ.png', 10),
    await png('FM-AF-002.png', 20),
    await png('รายงานขอความเห็นชอบ.png', 30),
    await png('scan01.png', 40),
  ]);
  await expect(claims.getByText('มีแล้ว 3 จาก 5')).toBeVisible({ timeout: 15000 });
  await expect(claims.getByText(/เลยกำหนด/)).toHaveCount(0);
  await claims.getByLabel('scan01.png คือเอกสารอะไร').selectOption({ label: 'ชุดยืมเงินเดิม' });
  await expect(claims.getByText('มีแล้ว 4 จาก 5')).toBeVisible();
  const [one] = await Promise.all([
    page.waitForEvent('filechooser'),
    claims.getByRole('button', { name: 'แนบ ใบเซ็นชื่อ FM-AF-015' }).click(),
  ]);
  await one.setFiles(await png('scan02.png', 50));
  await expect(claims.getByText('มีแล้ว 5 จาก 5')).toBeVisible({ timeout: 15000 });

  // A file can be looked at again, and taken out.
  await claims.getByRole('button', { name: /ใบเซ็นชื่อ FM-AF-015/ }).click();
  await page.getByRole('button', { name: 'เปิดดู' }).click();
  await expect(page.getByAltText('หน้าแรกของ scan02.png')).toBeVisible();
  await page.getByRole('dialog', { name: 'scan02.png' }).getByRole('button', { name: 'ปิด' }).click();
  await page
    .getByRole('dialog', { name: 'ใบเซ็นชื่อ FM-AF-015' })
    .getByRole('button', { name: 'ปิด' })
    .last()
    .click();

  await claims.getByRole('button', { name: 'เทียบต้นฉบับแล้ว เอกสารครบ' }).click();
  await expect(claims.getByText('ครบ 5 จาก 5')).toBeVisible();
  await expect(claims.getByText('จัดเอกสารให้ครบ ไม่ใช่การอนุมัติเบิกจ่าย')).toBeVisible();
  await accessible();
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    claims.getByRole('button', { name: 'ดาวน์โหลด PDF รวม' }).click(),
  ]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);

  // The list says it is complete; deleting asks twice.
  await claims.getByRole('button', { name: 'เรื่องทั้งหมด' }).click();
  await claims.getByRole('button', { name: /ค่าจัดงานอบรม.*ครบแล้ว/ }).click();
  await claims.getByRole('button', { name: 'จัดการเรื่องนี้' }).click();
  await page.getByRole('button', { name: 'ลบเรื่องนี้' }).click();
  await page.getByRole('button', { name: /กดอีกครั้งเพื่อลบ/ }).click();
  await expect(claims.getByRole('heading', { name: 'เริ่มเรื่องเบิก' })).toBeVisible();
  await expect(claims.getByText('ค่าจัดงานอบรม')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test('a claim file that meets a full OCR queue says to try again later', async ({ page }) => {
  await signInCloud(page, 'e2e-claim-ocr-busy');
  await page.goto(APP + '/receipt');
  await page.getByRole('button', { name: 'เรื่องเบิก' }).click();
  const claims = page.locator('.claims');
  await claims.getByRole('button', { name: /ขอกรอกเอง/ }).click();
  await claims.getByLabel('ร้านหรือผู้รับเงิน').fill('ร้านป้ายตัวอย่าง');
  await claims.getByLabel('วันที่', { exact: true }).fill('1 ธค 2568');
  await claims.getByLabel('ยอดเงิน (บาท)').fill('500');
  await claims.getByRole('button', { name: /เลือกค่าใช้จ่าย/ }).click();
  await page.getByLabel('ค้นค่าใช้จ่าย').fill('ป้าย');
  await page.getByRole('button', { name: /หมวด B1 / }).click();
  await claims.getByRole('button', { name: 'อบรม', exact: true }).click();
  await claims.getByRole('button', { name: 'ยืมเงินมา' }).click();
  await claims.getByRole('button', { name: 'ดูเอกสารที่ต้องใช้' }).click();

  // The test Gateway's OCR answers 503 for a file that carries OCR-BUSY: a full queue, not a file without text.
  const picture = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 8 });
    canvas.getContext('2d')!.fillRect(0, 0, 8, 8);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    claims.getByRole('button', { name: 'แนบเอกสารที่ขาด' }).click(),
  ]);
  await chooser.setFiles({
    name: 'scan-busy.png',
    mimeType: 'image/png',
    buffer: Buffer.concat([Buffer.from(picture, 'base64'), Buffer.from('OCR-BUSY')]),
  });
  await expect(
    claims.getByText('ระบบอ่านไฟล์มีคิวเต็ม ลองอ่านใหม่ภายหลัง หรือเลือกประเภทเองได้เลย'),
  ).toBeVisible({
    timeout: 15000,
  });
  const again = claims.getByRole('button', { name: 'อ่านใหม่' });
  await again.click();
  // Read again, the queue is still full here: it says so again, and the file can still be sorted by hand.
  await expect(again).toBeVisible({ timeout: 15000 });
  await expect(claims.getByLabel('scan-busy.png คือเอกสารอะไร')).toBeEnabled();
  expect(
    (await new AxeBuilder({ page }).include('.claims').withTags(['wcag2a', 'wcag2aa']).analyze()).violations,
  ).toEqual([]);
});

test('a checked receipt starts a claim with its amount and date, and the AI answers about that claim', async ({
  page,
}) => {
  await signInCloud(page, 'e2e-claim-from-receipt');
  const id = 'rcpt_' + 'a'.repeat(32);
  const found = (field: string, value: string) => ({ field, value, status: 'found', evidence: value });
  let file = '';
  const check = () => ({
    id,
    workspaceId: 'ws_' + '0'.repeat(32),
    file,
    status: 'done',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    reading: { model: 'step-read' },
    result: {
      document_type: 'general_receipt',
      complete: 'complete',
      signature: 'present',
      checks: [
        found('ชื่อร้านค้า', 'ร้านป้ายตัวอย่าง'),
        found('วันที่', '1 ธ.ค. 2568'),
        found('รายการ', 'ป้ายไวนิล 2 ผืน'),
        found('ยอดรวม', '1,200.00'),
      ],
      next_steps: [],
      warnings: [],
    },
  });
  // Only the reading is made up: the file, the claim and its chat go to the real Gateway.
  await page.route('**/api/receipts/status', (route) =>
    route.fulfill({ json: { available: true, pictures: true } }),
  );
  await page.route('**/api/receipts', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/workspaces/*/receipts?file=*', (route) => {
    file = new URL(route.request().url()).searchParams.get('file') ?? '';
    return route.fulfill({ json: check() });
  });
  await page.route(`**/api/receipts/${id}`, (route) => route.fulfill({ json: check() }));
  await page.route(`**/api/receipts/${id}/review`, (route) => route.fulfill({ json: { ok: true } }));

  await page.goto(APP + '/receipt');
  const image = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 9, height: 9 });
    canvas.getContext('2d')!.fillRect(0, 0, 9, 9);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByLabel('เลือกไฟล์อัปโหลด').setInputFiles({
    name: 'ใบเสร็จค่าป้าย.png',
    mimeType: 'image/png',
    buffer: Buffer.from(image, 'base64'),
  });
  await page.getByRole('button', { name: 'เริ่มตรวจใบเสร็จ' }).click();
  await page.getByRole('button', { name: 'ยืนยันและเริ่มตรวจ' }).click();
  await page.getByRole('button', { name: /เทียบต้นฉบับแล้ว บันทึก/ }).click({ timeout: 15000 });
  await page.getByRole('button', { name: 'ทำเรื่องเบิกต่อ' }).click();

  // The receipt's own facts are in the claim, its category is suggested, and the file already fills its row.
  const claims = page.locator('.claims');
  await expect(claims.getByText(/ร้านป้ายตัวอย่าง 1 ธ.ค. 2568 1,200.00 บาท/)).toBeVisible({
    timeout: 15000,
  });
  await expect(claims.getByText('หมวด B1 เสนอจากรายการในใบเสร็จ')).toBeVisible();
  await claims.getByRole('button', { name: 'กิจกรรม', exact: true }).click();
  await claims.getByRole('button', { name: 'จ่ายเองไปก่อน' }).click();
  await claims.getByRole('button', { name: 'ดูเอกสารที่ต้องใช้' }).click();
  await expect(claims.getByText(/มีแล้ว 1 จาก/)).toBeVisible();
  await expect(
    claims.getByRole('button', { name: /ใบเสร็จรับเงิน ร้านป้ายตัวอย่าง ตรวจแล้ว/ }),
  ).toBeVisible();

  await claims.getByRole('button', { name: 'ถามเรื่องนี้กับ AI' }).click();
  const chat = page.getByRole('dialog', { name: 'ถามเรื่องนี้กับ AI' });
  const sent = page.waitForRequest(
    (request) => request.method() === 'POST' && (request.postData() ?? '').includes('ขาดเอกสารอะไร'),
  );
  await chat.getByLabel('คำถามถึง AI').fill('ขาดเอกสารอะไร');
  await chat.getByRole('button', { name: 'ส่งคำถาม' }).click();
  // The AI gets the answers with the question, without the seller's name.
  const body = (await sent).postData()!;
  expect(body).toContain('ไม่ต้องถามซ้ำ');
  expect(body).not.toContain('ร้านป้ายตัวอย่าง');
  await expect(chat.locator('.claim-said')).toHaveText(['ขาดเอกสารอะไร']);
  await expect(chat.getByText(/คำตอบสังเคราะห์/)).toBeVisible({ timeout: 20000 });
  await expect(chat.getByRole('alert')).toHaveCount(0);
});

test('an administrator adds, edits and restores organization knowledge from the web', async ({ page }) => {
  const shots = process.env.KNOWLEDGE_SHOTS;
  const shot = (name: string) =>
    shots ? page.screenshot({ path: `${shots}/${name}.png` }) : Promise.resolve();
  await signInCloud(page, 'e2e-admin');
  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'คลังความรู้ STeP' }).click();
  await page.getByRole('button', { name: 'เพิ่มเอกสาร' }).click();
  const editor = page.getByRole('dialog', { name: 'เพิ่มเอกสาร' });
  await editor.getByLabel('ชื่อเอกสาร').fill('แนวปฏิบัติการจองห้องประชุม (ตัวอย่างสังเคราะห์)');
  await editor.getByLabel('คำค้น').fill('จองห้องประชุม, ห้องประชุม');
  await editor
    .getByLabel('เนื้อหาเอกสาร (Markdown)')
    .fill(
      '# การจองห้องประชุม\n\n- จองล่วงหน้าอย่างน้อย 2 วันทำการ\n- ยกเลิกก่อนเวลา 1 วัน\n\nติดต่อ นายสมมติ ทดสอบ โทร 081-234-5678',
    );
  await shot('1-add-document');
  await editor.getByRole('button', { name: 'เผยแพร่' }).click();
  // The privacy gate flags the phone number: nothing is published until the administrator confirms.
  await expect(editor.getByRole('alert')).toContainText('เบอร์โทร');
  await expect(editor.getByRole('button', { name: 'เผยแพร่' })).toBeDisabled();
  await shot('2-privacy-check');
  await editor.getByLabel('ตรวจแล้ว เผยแพร่ได้').check();
  await editor.getByRole('button', { name: 'เผยแพร่' }).click();
  await expect(page.getByText('เผยแพร่รุ่น 2 แล้ว ใช้ได้ทันที')).toBeVisible();
  await expect(page.getByText(/แก้จากเว็บ รุ่น 2/)).toBeVisible();
  await page.getByRole('searchbox', { name: 'ค้นหาเอกสารในคลังความรู้' }).fill('จองห้องประชุม');
  await shot('3-published-list');

  await page.getByRole('button', { name: /^แก้ไข แนวปฏิบัติการจองห้องประชุม/ }).click();
  const edit = page.getByRole('dialog', { name: 'แก้ไขเอกสาร' });
  await edit
    .getByLabel('เนื้อหาเอกสาร (Markdown)')
    .fill('# การจองห้องประชุม\n\n- จองล่วงหน้าอย่างน้อย 3 วันทำการ\n- ยกเลิกก่อนเวลา 1 วัน');
  await edit.getByRole('tab', { name: 'ตัวอย่าง' }).click();
  await expect(edit.getByRole('heading', { name: 'การจองห้องประชุม' })).toBeVisible();
  await shot('4-edit-preview');
  await edit.getByRole('button', { name: 'เผยแพร่' }).click();
  await expect(page.getByText('เผยแพร่รุ่น 3 แล้ว ใช้ได้ทันที')).toBeVisible();

  await page.getByRole('button', { name: 'ประวัติรุ่น' }).click();
  const history = page.getByRole('dialog', { name: 'ประวัติรุ่น' });
  await expect(history.getByText('ใช้อยู่')).toBeVisible();
  await shot('5-history');
  await history.getByRole('button', { name: 'ใช้รุ่นนี้' }).nth(0).click();
  await expect(page.getByText('ใช้เนื้อหารุ่น 2 แล้ว (บันทึกเป็นรุ่น 4)')).toBeVisible();

  // Staff read the published text; the edit controls are administrators' only.
  await page.getByRole('button', { name: 'เปิดอ่าน' }).first().click();
  await expect(page.getByRole('dialog')).toContainText('2 วันทำการ');
});

test('an approved plan shows as a checklist and its open tasks go on with ทำต่อตามแผน', async ({ page }) => {
  const shots = process.env.PLAN_SHOTS;
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await signInCloud(page);
  await page.goto(APP + '/');
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('__E2E_PLAN__ ทำรายงานสรุปการอบรม');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  const checklist = page.locator('details.work-plan');
  await expect(checklist.locator('summary')).toContainText('1/2', { timeout: 15000 });
  await expect(checklist.getByRole('progressbar', { name: 'ความคืบหน้าของแผน' })).toHaveAttribute(
    'aria-valuenow',
    '1',
  );
  await expect(checklist).toContainText('รายงานสรุปการอบรม');
  await expect(checklist).toContainText('อ่านครบ 3 ไฟล์');
  await expect(checklist.getByRole('status')).toContainText('หยุดเมื่อครบรอบหรือเวลาที่กำหนด (รอบ 3/3)');
  const carryOn = checklist.getByRole('button', { name: 'ทำต่อตามแผน' });
  await expect(carryOn).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/plan-open.png` });
  await carryOn.click();
  await expect(checklist.locator('summary')).toContainText('2/2', { timeout: 15000 });
  // A finished plan folds away; opening it shows how the run ended.
  await expect(checklist).not.toHaveAttribute('open', '');
  await checklist.locator('summary').click();
  await expect(checklist.getByRole('status')).toContainText('ทำครบตามแผนแล้ว');
  await expect(carryOn).toHaveCount(0);
  await expect(page.locator('.message.assistant').last()).toContainText('ร่างรายงานสรุปเสร็จแล้ว', {
    timeout: 15000,
  });
  // Carrying on adds no request of the employee's own.
  await expect(page.locator('.message.user')).toHaveCount(1);
  if (shots) await page.screenshot({ path: `${shots}/plan-done.png` });
  // Reopening the conversation reads the plan back from the Gateway.
  await page.reload();
  await page.getByText('__E2E_PLAN__', { exact: false }).first().click();
  await expect(page.locator('details.work-plan summary')).toContainText('2/2', { timeout: 15000 });
  expect(pageErrors).toEqual([]);
});

test('the chat notebook keeps notes for the whole chat and lists the STeP documents used', async ({
  page,
}) => {
  const shots = process.env.PLAN_SHOTS;
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await signInCloud(page);
  await page.goto(APP + '/');
  await page.getByRole('textbox', { name: 'ข้อความถึง AI' }).fill('__E2E_PLAN__ ทำรายงานสรุปการอบรม');
  await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(page.locator('details.work-plan summary')).toContainText('1/2', { timeout: 15000 });
  const toggle = page.getByRole('button', { name: 'สมุดงาน' });
  await toggle.click();
  const panel = page.getByRole('dialog', { name: 'สมุดงานของแชตนี้' });
  await expect(panel).toContainText('คู่มือการจัดอบรม (สังเคราะห์)');
  await panel.getByRole('textbox', { name: 'บันทึกใหม่' }).fill('งบไม่เกิน 18,450 บาท');
  await panel.getByRole('textbox', { name: 'บันทึกใหม่' }).press('Enter');
  await expect(panel.getByRole('listitem').filter({ hasText: 'งบไม่เกิน 18,450 บาท' })).toBeVisible();
  await expect(toggle).toContainText('1');
  if (shots) await page.screenshot({ path: `${shots}/notebook.png` });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  // Reopening the conversation reads the notes back from the Gateway.
  await page.reload();
  await page.getByText('__E2E_PLAN__', { exact: false }).first().click();
  await page.getByRole('button', { name: 'สมุดงาน' }).click();
  await expect(page.getByRole('dialog', { name: 'สมุดงานของแชตนี้' })).toContainText('งบไม่เกิน 18,450 บาท');
  await page.getByRole('button', { name: 'ลบบันทึก' }).click();
  await expect(page.getByRole('dialog', { name: 'สมุดงานของแชตนี้' }).getByRole('listitem')).toHaveCount(1);
  expect(pageErrors).toEqual([]);
});

test('the administrator sees who is online now, with their photo', async ({ page }, info) => {
  // The employee has the app open; signing in is enough to count.
  await signInCloud(page);
  await page.goto(APP);
  await signInCloud(page, 'e2e-admin');
  await page.goto(APP + '/settings');
  await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
  const tile = page.locator('.online-now');
  await expect(tile.getByText('ออนไลน์ตอนนี้')).toBeVisible();
  const faces = tile.getByRole('list', { name: 'คนที่ออนไลน์' });
  await expect(faces.getByText('สมใจ ทดสอบ')).toBeAttached();
  await expect(faces.getByText('ผู้ดูแล ทดสอบ')).toBeAttached();
  await expect(tile.locator('img')).toHaveCount(2);
  if (process.env.STEP_SCREENSHOTS)
    await tile.screenshot({ path: `${process.env.STEP_SCREENSHOTS}/online-tile-${info.project.name}.png` });
  await page.getByRole('tab', { name: 'สมาชิก', exact: true }).click();
  await expect(tile).toHaveCount(0);
  // In the member list the same people carry a green mark; someone never signed in keeps their email and initial.
  const members = page.locator('.cloud-members');
  await expect(members.getByText('สมใจ ทดสอบ')).toBeVisible();
  await expect(members.locator('.presence-dot')).toHaveCount(2);
  await expect(members.getByText('new@step.example')).toBeVisible();
  await page.getByLabel('เรียงตาม').selectOption('tokens');
  await expect(members.locator(':scope > div').first()).toContainText('Token 444');
  await page.getByLabel('เรียงตาม').selectOption('spentUsd');
  await expect(members.locator(':scope > div').first()).toContainText('0.017');
  await page.getByRole('searchbox', { name: 'ค้นหาสมาชิก' }).fill('สมใจ');
  await expect(members.locator(':scope > div')).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'ค้นหาสมาชิก' }).fill('new@step.example');
  await expect(members.locator(':scope > div').first()).toContainText('ยังไม่เคยเข้าใช้');
  await page.getByRole('searchbox', { name: 'ค้นหาสมาชิก' }).clear();
  if (process.env.STEP_SCREENSHOTS) {
    await members.scrollIntoViewIfNeeded();
    await members.screenshot({
      path: `${process.env.STEP_SCREENSHOTS}/online-members-${info.project.name}.png`,
    });
  }
});

test(
  'mobile AI Note combines help and inbox, preserves the chat and saves an editable private checklist',
  { tag: '@mobile' },
  async ({ page, browser }, info) => {
    await signInCloud(page, 'mobile-notes');
    page.setDefaultTimeout(9000);
    await page.route(GATEWAY + '/api/assistant', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.continue()
        : route.fulfill({
            headers: { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' },
            json: {
              available: true,
              enabled: true,
              connectedSources: ['calendar'],
              automations: [],
              suggestions: [
                {
                  id: 'a'.repeat(32),
                  source: 'calendar',
                  kind: 'invitation',
                  summary: 'เปิดลงทะเบียน 22 ธ.ค.',
                  preparedDraft: 'ตรวจสอบร่างโปสเตอร์',
                  events: [],
                  actions: [],
                  status: 'needs_review',
                  priority: 'high',
                  title: 'เตรียมงาน Open House',
                  body: 'ทบทวนวันเปิดลงทะเบียน',
                  createdAt: new Date().toISOString(),
                },
              ],
            },
          }),
    );
    await page.addInitScript(() => localStorage.setItem('step-theme', 'dark'));
    await page.goto(APP);
    const dock = page.locator('.unified-dock');
    const capture = dock.getByRole('button', { name: 'AI Note' });
    const screenshot = async (name: string) => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.allSettled(
          document
            .getAnimations()
            .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
            .map((a) => a.finished),
        );
      });
      await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    };
    await expect(capture).toBeVisible({ timeout: 20000 });
    await expect(dock.getByRole('button')).toHaveCount(4);
    await expect(dock.locator('.assistant-mascot-stage')).toHaveCount(1);
    await expect(dock.locator('.mobile-inbox small')).toHaveText('1');
    await expect(page.locator('.workspace-splash')).toBeHidden();
    await screenshot('home');
    await dock.getByRole('button', { name: /เปิดกล่องผู้ช่วย/ }).click();
    const assistant = page.getByRole('dialog', { name: 'ผู้ช่วยของฉัน' });
    await assistant.getByRole('button', { name: 'ถามวิธีใช้', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'ถามวิธีใช้' })).toBeVisible();
    await page.keyboard.press('Escape');
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await composer.fill('ข้อความค้างในแชต');
    await capture.click();
    const sheet = page.locator('.notes-sheet');
    await sheet.getByRole('button', { name: 'จดโน้ต' }).click();
    await sheet
      .getByLabel('ต้นฉบับ')
      .fill(
        'Open House เปิดลงทะเบียน 22 ธ.ค. รับ 80 คน ใช้ QR code เดียวกัน มินทำแบบฟอร์ม 18 ธ.ค. นนท์ส่งโปสเตอร์ 19 ธ.ค.',
      );
    await sheet.getByText('สรุปและแยกงาน').click();
    await expect(sheet.getByLabel('แก้ไขสรุป')).toHaveValue(/เปิดลงทะเบียน/);
    await expect(sheet.getByRole('checkbox')).toHaveCount(2);
    await expect(sheet.getByRole('status')).toContainText('บันทึกแล้ว');
    await screenshot('summary');
    await sheet.getByRole('checkbox').first().check();
    await sheet.getByRole('button', { name: /ส่งโปสเตอร์/ }).click();
    await sheet.getByLabel('ผู้รับผิดชอบ').fill('อิง');
    await sheet.getByLabel('กำหนดส่ง').fill('20 ธ.ค.');
    await sheet.getByText('เสร็จแล้ว', { exact: true }).click();
    await sheet.getByLabel('รูปแบบสรุป').selectOption('email');
    await sheet.getByText('สรุปใหม่', { exact: true }).click();
    // The question is asked inside the sheet, not in a browser dialog on top of it.
    await sheet.getByRole('alertdialog').getByRole('button', { name: 'แทนที่สรุปเดิม' }).click();
    await expect(sheet.getByLabel('แก้ไขสรุป')).toHaveValue('สวัสดีทีมงาน');
    await expect(sheet.getByRole('status')).toContainText('บันทึกแล้ว');
    await sheet.getByRole('button', { name: 'โน้ตของฉัน' }).click();
    await expect(sheet.getByText('จดโน้ต', { exact: true })).toBeVisible();
    await sheet.getByRole('button', { name: 'ปิด', exact: true }).click();
    await expect(composer).toHaveValue('ข้อความค้างในแชต');
    await page.reload();
    await capture.click();
    await expect(sheet.getByText('เตรียมงาน Open House')).toBeVisible();
    await screenshot('capture');
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
      expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    await sheet.getByText('งานจากโน้ต', { exact: true }).click();
    await expect(sheet.getByRole('checkbox')).toHaveCount(2);
    await sheet.getByLabel('ค้นหางาน').fill('อิง');
    await expect(sheet.getByRole('checkbox')).toHaveCount(1);
    await sheet.getByRole('button', { name: /ส่งโปสเตอร์/ }).click();
    await expect(sheet.getByRole('checkbox').first()).toBeChecked();
    await expect(sheet.getByText(/อิง/)).toBeVisible();
    await sheet.getByText('งานจากโน้ต', { exact: true }).click();
    const form = sheet.getByRole('checkbox', { name: /ทำแบบฟอร์ม/ });
    await form.uncheck();
    await expect(form).not.toBeChecked();
    await expect(sheet.getByRole('checkbox')).toHaveCount(2);
    await sheet.getByRole('button', { name: /ส่งโปสเตอร์/ }).click();
    await expect(sheet.getByRole('checkbox').first()).not.toBeChecked();
    const lists = await page.request.get(GATEWAY + '/api/ai-notes/tasks', {
      headers: { Origin: APP, 'X-Step-Request': '1' },
    });
    const [list] = await lists.json();
    const item = list.tasks[1];
    expect(item.key).toBeTruthy();
    const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };
    const requests: unknown[] = [];
    const token = crypto.randomUUID();
    await page.route(GATEWAY + '/api/ai-notes/tasks/preview', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.continue()
        : route.fulfill({
            headers,
            json: {
              token,
              email: 'demo@example.invalid',
              lists: [
                { id: 'mine', title: 'งานของฉัน' },
                { id: 'team', title: 'Open House' },
              ],
              items: [
                {
                  key: item.key,
                  title: item.name,
                  text: 'ผู้รับผิดชอบ · ' + item.owner + '\nกำหนดส่ง · ' + item.due,
                },
                {
                  key: list.tasks[0].key,
                  title: list.tasks[0].name,
                  text: 'ผู้รับผิดชอบ · มิน\nกำหนดส่ง · 18 ธ.ค.',
                },
              ],
            },
          }),
    );
    await page.route(GATEWAY + '/api/ai-notes/tasks/confirm', (route) => {
      if (route.request().method() === 'OPTIONS') return route.continue();
      requests.push(route.request().postDataJSON());
      return route.fulfill({ headers, json: { [item.key]: 'confirmed' } });
    });
    const choose = sheet.getByText('เลือกสร้างใน Google Tasks');
    await choose.click();
    await expect(sheet.getByText('ยืนยันสร้าง 0 งาน')).toBeDisabled();
    await sheet.getByText('กลับ', { exact: true }).click();
    expect(requests).toEqual([]);
    await choose.click();
    await sheet.getByLabel('รายการปลายทาง').selectOption('team');
    await sheet.getByRole('checkbox', { name: /ส่งโปสเตอร์/ }).check();
    await screenshot('tasks');
    await page.setViewportSize({ width: 320, height: 568 });
    expect(await sheet.locator('.notes-inner').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
      true,
    );
    await sheet.getByText('ยืนยันสร้าง 1 งาน').click();
    await expect(sheet.getByRole('status')).toContainText('สร้างแล้ว 1 จาก 1');
    expect(requests).toEqual([{ token, listId: 'team', keys: [item.key], confirmed: true }]);
    await expect(sheet.getByRole('checkbox').first()).toBeDisabled();
    await sheet.getByText('กลับไปที่โน้ต').click();
    const other = await browser.newPage();
    try {
      await signInCloud(other, 'other-mobile-notes');
      const privateList = await other.request.get(GATEWAY + '/api/ai-notes', {
        headers: { Origin: APP, 'X-Step-Request': '1' },
      });
      expect(privateList.ok()).toBe(true);
      expect(await privateList.json()).toEqual([]);
    } finally {
      await other.close();
    }
    await sheet.getByRole('button', { name: 'ลบโน้ต' }).click();
    await sheet.getByRole('alertdialog').getByRole('button', { name: 'ลบโน้ตนี้' }).click();
    await expect(sheet.getByText('งานที่แยกจากโน้ตจะปรากฏที่นี่')).toBeVisible();
    await sheet.getByText('โน้ตของฉัน', { exact: true }).click();
    await expect(sheet.getByText('เริ่มจดโน้ตแรก')).toBeVisible();
  },
);

test(
  'mobile AI Note keeps manual work on close even without Google and recovers after a failed save',
  { tag: '@mobile' },
  async ({ page }) => {
    await signInCloud(page, 'note-manual');
    await page.goto(APP);
    const open = page.locator('.unified-dock').getByRole('button', { name: 'AI Note' });
    await open.click();
    const sheet = page.locator('.notes-sheet');
    const button = (name: string) => sheet.getByRole('button', { name, exact: true });
    await button('จดโน้ต').click();
    const saveUrl = GATEWAY + '/api/ai-notes';
    await page.route(saveUrl, (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    );
    await sheet.getByLabel('ต้นฉบับ').fill('เตรียมประชุมรอบบ่าย');
    await expect(sheet.getByRole('alert')).toContainText('ลองบันทึกอีกครั้ง');
    await page.unroute(saveUrl);
    await button('ลองบันทึกอีกครั้ง').click();
    await expect(sheet.getByRole('status')).toContainText('บันทึกแล้ว');
    await button('เพิ่มงานเอง').click();
    await sheet.getByLabel('สิ่งที่ต้องทำ').fill('พิมพ์กำหนดการ');
    await button('เสร็จแล้ว').click();
    await button('เลือกสร้างใน Google Tasks').click();
    await expect(sheet.getByRole('alert')).toContainText('Google Tasks');
    await button('ปิด').click();
    await open.click();
    await sheet.getByText('เตรียมประชุมรอบบ่าย').click();
    await expect(sheet.getByRole('checkbox', { name: 'พิมพ์กำหนดการ' })).not.toBeChecked();
    await sheet.getByLabel('แก้ไขสรุป').fill('ประชุมบ่าย');
    await button('ต้นฉบับ').click();
    await sheet.getByRole('textbox', { name: 'ต้นฉบับ' }).fill('ประชุมเช้า');
    await button('ปิด').click();
    await open.click();
    await sheet.getByText('เตรียมประชุมรอบบ่าย').click();
    await expect(button('เลือกสร้างใน Google Tasks')).toBeDisabled();
    await sheet.getByLabel('แก้ไขสรุป').fill('ประชุมเช้าแทน');
    await expect(button('เลือกสร้างใน Google Tasks')).toBeEnabled();
    await button('ปิด').click();
    await expect(sheet).toBeHidden();
  },
);

test(
  'mobile AI Note records, pauses and releases the mic and keeps the editor above the keyboard',
  { tag: '@mobile' },
  async ({ page }, info) => {
    await signInCloud(page, 'mobile-import');
    await page.addInitScript(() => {
      localStorage.setItem('step-theme', 'light');
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async () => {
          const ctx = new AudioContext();
          const out = ctx.createMediaStreamDestination();
          const osc = ctx.createOscillator();
          osc.connect(out);
          osc.start();
          await ctx.resume();
          Object.defineProperty(window, 'fakeMic', { value: out.stream.getAudioTracks()[0] });
          return out.stream;
        },
      });
    });
    await page.goto(APP);
    page.setDefaultTimeout(10000);
    const dock = page.locator('.unified-dock');
    await dock.getByRole('button', { name: 'AI Note' }).click();
    const sheet = page.locator('.notes-sheet');
    const button = (name: string) => sheet.getByRole('button', { name, exact: true });
    await button('อัดเสียง').click();
    await button('เริ่มอัดเสียง').click();
    await expect(sheet.locator('.note-record strong')).toHaveText(/00:0[1-9]/);
    await page.screenshot({ path: info.outputPath('record.png') });
    await button('พักการบันทึก').click();
    await button('อัดต่อ').click();
    await button('หยุดและถอดเสียง').click();
    const raw = sheet.getByRole('textbox', { name: 'ต้นฉบับ' });
    await expect(raw).toHaveValue(/ประชุม/);
    expect(await page.evaluate(() => Reflect.get(window, 'fakeMic').readyState)).toEqual('ended');
    await raw.fill('เอ่อ วันนี้ทำ Project อ่านงาน');
    await page.evaluate(() => {
      Object.defineProperties(visualViewport!, {
        height: { configurable: true, value: 370 },
        offsetTop: { configurable: true, value: 24 },
      });
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    await expect(page.locator('html')).toHaveAttribute('data-keyboard', 'open');
    await expect
      .poll(async () => {
        const input = (await raw.boundingBox())!;
        return input.y + input.height;
      })
      .toBeLessThanOrEqual(382);
    const box = (await sheet.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(394);
    await page.evaluate(() => {
      Reflect.deleteProperty(visualViewport!, 'height');
      Reflect.deleteProperty(visualViewport!, 'offsetTop');
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    await sheet.getByText('ดูข้อความหลังตัดคำ').click();
    await expect(sheet.getByText('วันนี้ทำ Project อ่านงาน', { exact: true })).toBeVisible();
    await sheet.getByLabel('รูปแบบสรุป').selectOption('study');
    await button('สรุปไว้อ่านสอบ').click();
    await expect(sheet.getByLabel('แก้ไขสรุป')).toHaveValue(/ประเด็นทบทวน/);
    await sheet.getByRole('checkbox').first().check();
    await page.screenshot({ path: info.outputPath('light.png') });
  },
);

test(
  'mobile AI Note reads voice, images, PDF and public captions into editable text before analysis',
  { tag: '@mobile' },
  async ({ page }) => {
    await signInCloud(page, 'mobile-import');
    await page.goto(APP);
    const sheet = page.locator('.notes-sheet');
    const calls: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/ai-notes/analyze')) calls.push(r.url());
    });
    for (const source of ['image', 'pdf', 'link', 'audio']) {
      await page.locator('.unified-dock').getByRole('button', { name: 'AI Note' }).click();
      if (source !== 'audio') await sheet.getByRole('button', { name: 'นำเข้า' }).click();
      if (source === 'link') {
        await sheet.getByText('YouTube', { exact: true }).click();
        await sheet.getByLabel('ลิงก์ YouTube').fill('https://youtu.be/abcdefghijk');
        await sheet.getByText('อ่านคำบรรยาย', { exact: true }).click();
      } else if (source === 'audio') {
        await sheet.getByRole('button', { name: 'อัดเสียง', exact: true }).click();
        await sheet.locator('input[type=file]').setInputFiles({
          name: 'meeting.mp3',
          mimeType: 'audio/mpeg',
          buffer: Buffer.from('synthetic recording'),
        });
      } else {
        const pdf = source === 'pdf';
        await sheet.getByLabel(pdf ? 'เลือก PDF' : 'เลือกรูปภาพ').setInputFiles({
          name: pdf ? 'note.pdf' : 'slide.png',
          mimeType: pdf ? 'application/pdf' : 'image/png',
          buffer: pdf ? Buffer.from('%PDF-1.3') : Buffer.from('89504e470d0a1a0a', 'hex'),
        });
      }
      const text = sheet.getByRole('textbox', { name: 'ต้นฉบับ' });
      await expect(text).toHaveValue(
        source === 'link' ? /คำบรรยาย/ : source === 'audio' ? /ประชุม/ : /Open House/,
      );
      await text.fill('แก้ข้อความก่อนสรุป');
      await sheet.getByRole('button', { name: 'ปิด', exact: true }).click();
    }
    expect(calls).toEqual([]);
  },
);

test(
  'an administrator sets the monthly AI budget with a slider',
  { tag: '@all-viewports' },
  async ({ page }, info) => {
    await signInCloud(page, 'e2e-admin');
    await page.goto(APP + '/settings');
    await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
    await page.getByRole('tab', { name: 'การใช้จ่ายและโควตา' }).click();
    const card = page.locator('section.settings-card').filter({ hasText: 'การใช้จ่ายและปริมาณ AI รายเดือน' });
    await card.getByRole('button', { name: 'ปรับงบ' }).click();
    const window = page.getByRole('dialog', { name: 'ปรับงบ AI ต่อเดือน' });
    const org = window.getByRole('spinbutton', { name: 'งบทั้งองค์กร' });
    const person = window.getByRole('spinbutton', { name: 'โควตาต่อคน' });
    const slider = window.getByRole('slider', { name: 'เลื่อนปรับงบทั้งองค์กร' });
    const save = window.getByRole('button', { name: 'บันทึกงบ' });
    await expect(save).toBeDisabled();
    // The range follows the money there is: this fixture's account has $74.75 of credit left.
    await expect(slider).toHaveAttribute('max', '75');
    // The provider key has $14 left, so a higher budget says which limit comes first.
    await slider.fill('40');
    await expect(org).toHaveValue('40');
    await expect(window.getByText(/วงเงินของ API key เหลือ US\$14\.00/)).toBeVisible();
    await slider.fill('10');
    await expect(window.getByText(/วงเงินของ API key/)).toHaveCount(0);
    await slider.press('ArrowRight');
    await expect(org).toHaveValue('11');
    // A figure past the slider can be typed; an empty box cannot be saved.
    await org.fill('250');
    await expect(save).toBeEnabled();
    await org.fill('');
    await expect(save).toBeDisabled();
    await org.fill('12.5');
    await window.getByRole('slider', { name: 'เลื่อนปรับโควตาต่อคน' }).fill('4');
    await expect(person).toHaveValue('4');
    if (info.project.name === 'mobile') {
      // Both viewports share one test server; the budget is saved once, on desktop, so the runs cannot collide.
      await window.getByRole('button', { name: 'ยกเลิก' }).click();
      await expect(window).toHaveCount(0);
      return;
    }
    await save.click();
    await expect(window).toHaveCount(0);
    await expect(card.getByText('บันทึกงบ AI แล้ว')).toBeVisible();
    await expect(card.getByText(/จากงบ US\$12\.50/)).toBeVisible();
    await page.reload();
    await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
    await page.getByRole('tab', { name: 'การใช้จ่ายและโควตา' }).click();
    await card.getByRole('button', { name: 'ปรับงบ' }).click();
    await expect(org).toHaveValue('12.5');
    await expect(person).toHaveValue('4');
  },
);

test(
  'an administrator sees what AI is used for and puts people into teams',
  { tag: '@all-viewports' },
  async ({ page }, info) => {
    await signInCloud(page, 'e2e-admin');
    await page.goto(APP + '/settings');
    await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
    await page.getByRole('tab', { name: 'การใช้จ่ายและโควตา' }).click();
    const card = page.locator('section.settings-card').filter({ hasText: 'การใช้จ่ายและปริมาณ AI รายเดือน' });
    const kinds = card.locator('.usage-feature-list li');
    await expect(kinds.first()).toContainText('แชต');
    await expect(card.locator('.usage-feature-list')).toContainText('ร่างเอกสาร');
    await expect(card.getByText(/เรียกบ่อย: web_search 2, reference 1/)).toBeVisible();
    await expect(card.getByText('ใช้จากที่ไหน')).toBeVisible();
    await expect(card.getByLabel('ทีมของ e2e@step.example')).toBeVisible();
    if (info.project.name === 'mobile') {
      // Both viewports share one test server; teams are edited once, on desktop, so the runs cannot collide.
      if (process.env.STEP_SCREENSHOTS)
        await card.screenshot({ path: `${process.env.STEP_SCREENSHOTS}/ai-usage-teams-mobile.png` });
      return;
    }
    // The team picked in a person's own profile is the one shown here.
    const pickTeam = async (value: string) => {
      await page.getByRole('tab', { name: 'ทั่วไป' }).click();
      await page.getByLabel('ทีมหลัก').selectOption(value);
      await page.getByRole('button', { name: 'บันทึกโปรไฟล์และผู้ช่วย' }).click();
      await expect(page.getByRole('button', { name: 'บันทึกโปรไฟล์และผู้ช่วย' })).toBeDisabled();
      await page.reload();
      await page.getByRole('tab', { name: 'ผู้ดูแลระบบ' }).click();
      await page.getByRole('tab', { name: 'การใช้จ่ายและโควตา' }).click();
    };
    await pickTeam('afp');
    await expect(card.getByLabel('ทีมของ admin@step.example').locator('option:checked')).toHaveText(
      'บัญชี การเงิน และจัดซื้อ (เลือกเอง)',
    );
    const ownRow = card.locator('tr').filter({ hasText: 'บัญชี การเงิน และจัดซื้อ' }).first();
    await expect(ownRow).toContainText('ร่างเอกสาร');
    await card.getByLabel('ทีมใหม่').fill('งานการเงิน');
    await card.getByRole('button', { name: 'เพิ่มทีม' }).click();
    await expect(card.getByText('เพิ่มทีมงานการเงินแล้ว')).toBeVisible();
    await card.getByLabel('ทีมของ admin@step.example').selectOption({ label: 'งานการเงิน' });
    await expect(card.getByText('ย้ายทีมแล้ว')).toBeVisible();
    const teamRow = card.locator('tr').filter({ hasText: 'งานการเงิน' }).first();
    await expect(teamRow).toContainText('ร่างเอกสาร');
    if (process.env.STEP_SCREENSHOTS)
      await card.screenshot({
        path: `${process.env.STEP_SCREENSHOTS}/ai-usage-teams-${info.project.name}.png`,
      });
    // Back to no team, so the fixture stays as other tests expect.
    await card.getByLabel('ทีมของ admin@step.example').selectOption('');
    await expect(card.getByText('ย้ายทีมแล้ว')).toBeVisible();
    await expect(ownRow).toContainText('ร่างเอกสาร');
    await teamRow.getByRole('button', { name: 'ลบทีม' }).click();
    await expect(card.getByText(/^ลบทีมแล้ว คนในทีมกลับไปใช้ทีมที่เลือกเอง/)).toBeVisible();
    await pickTeam('');
    await expect(card.getByLabel('ทีมของ admin@step.example').locator('option:checked')).toHaveText(
      'ไม่ระบุทีม',
    );
  },
);

test('Google settings adds Apps Script to a ready connection without disconnecting first', async ({
  page,
}, testInfo) => {
  await signInCloud(page);
  await page.route('**/api/google', (route) =>
    route.fulfill({ json: { configured: true, status: 'ready', services: ['calendar-read'] } }),
  );
  const asked: string[][] = [];
  await page.route('**/api/google/connect', (route) => {
    asked.push(route.request().postDataJSON().services);
    return route.fulfill({ json: { url: APP + '/?google=synthetic' } });
  });
  await page.goto(APP);
  await page.getByRole('button', { name: 'การตั้งค่า', exact: true }).first().click();
  await page
    .getByRole('tablist', { name: 'หมวดการตั้งค่า' })
    .getByRole('tab', { name: /Google/ })
    .click();
  const again = page.getByRole('button', { name: 'อนุญาตตามที่เลือก' });
  await expect(again).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'เขียนและติดตั้ง Google Apps Script' }).check();
  await expect(page.getByRole('link', { name: /เปิด Google Apps Script API/ })).toHaveAttribute(
    'href',
    'https://script.google.com/home/usersettings',
  );
  await page.screenshot({ path: testInfo.outputPath('apps-script-settings.png'), fullPage: true });
  await again.click();
  await expect.poll(() => asked).toEqual([['calendar-read', 'apps-script']]);
});
