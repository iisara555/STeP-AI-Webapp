import { join } from 'node:path';
import { test, expect } from '@playwright/test';

const APP = 'http://127.0.0.1:5175';
const GATEWAY = 'http://127.0.0.1:8799';

function credential(subject = 'e2e-employee') {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: subject, email: 'e2e@step.example', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
}

test(
  'Proactive Assistant Phase 1 + Phase 2 Hero Flow renders Prepared Meeting Prep Pack, Workspace Events, Snooze, and Quiet Hours',
  { tag: '@all-viewports' },
  async ({ page, isMobile }) => {
    const auth = await page.request.post(`${GATEWAY}/api/auth/session`, {
      headers: { Origin: APP, 'X-Step-Request': '1' },
      data: { credential: credential() },
    });
    expect(auth.ok()).toBe(true);

    const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };
    const homeId = 'ws_' + 'c'.repeat(32);
    const stub = (path: string, json: unknown) =>
      page.route(GATEWAY + path, (route) =>
        route.request().method() === 'GET' ? route.fulfill({ headers, json }) : route.continue(),
      );
    await stub('/api/workspaces', [
      { id: homeId, name: 'พื้นที่ทดสอบ Proactive', createdAt: new Date().toISOString(), state: 'active' },
    ]);
    await stub(`/api/workspaces/${homeId}/files`, []);
    await stub(`/api/workspaces/${homeId}/runs`, []);
    await stub(`/api/workspaces/${homeId}/conversations`, []);
    await stub('/api/memories', []);

    const prepId = '1'.repeat(32);
    const receiptId = '2'.repeat(32);
    const meetingId = '3'.repeat(32);
    const snoozedIds = new Set<string>();
    const snoozePayloads: unknown[] = [];
    const putPayloads: unknown[] = [];
    let meetingAutoPrep = true;
    let workspaceEvents = true;
    let quietHours = { enabled: false, start: '18:00', end: '08:00' };
    let inQuietHours = false;
    let modelRequests = 0;

    page.on('request', (request) => {
      if (request.method() === 'POST' && /\/runs(?:\?|$)/.test(request.url())) modelRequests++;
    });

    const start = new Date(Date.now() + 25 * 60_000).toISOString();
    const end = new Date(Date.now() + 85 * 60_000).toISOString();

    const buildSuggestions = () =>
      [
        {
          id: prepId,
          kind: 'meeting-prep',
          source: 'calendar',
          priority: 'high',
          status: 'needs_review',
          title: 'เตรียมประชุม: พิจารณาร่าง TOR อาคารนวัตกรรม',
          summary: 'อีก 25 นาที · สถานที่: ห้องประชุม NSP ชั้น 3 · เชื่อมโยงข้อมูลที่เกี่ยวข้อง 3 รายการ',
          preparedPack: {
            status: 'needs_review',
            preparedAt: new Date().toISOString(),
            topic: 'ตรวจร่าง TOR อาคารนวัตกรรมฉบับแก้ไข',
            decision: 'อนุมัติขอบเขตงานเฟส 1',
            preparation: 'ตารางราคากลาง',
            location: 'ห้องประชุม NSP ชั้น 3',
            relatedEmails: [{ subject: 'ส่งแก้ไขร่าง TOR อาคารนวัตกรรม', from: 'pm@step.example' }],
            relatedTasks: [{ title: 'สรุปขอบเขตงาน อาคารนวัตกรรม', overdue: true }],
            relatedFiles: [{ name: 'ร่าง-TOR-อาคารนวัตกรรม-v2.docx', workspaceId: homeId }],
            checklist: [
              'เตรียมข้อสรุป/การตัดสินใจ: อนุมัติขอบเขตงานเฟส 1',
              'ตรวจสิ่งที่ต้องเตรียมล่วงหน้า: ตารางราคากลาง',
            ],
          },
          events: [{ title: 'พิจารณาร่าง TOR อาคารนวัตกรรม', start, end, allDay: false }],
          actions: [
            {
              id: 'prep',
              label: 'ใช้บรีฟนี้ถามต่อในแชต',
              prompt:
                'ช่วยจัดทำบรีฟก่อนเข้าประชุม\n<untrusted_external_data source="google-calendar">\nการประชุม: พิจารณาร่าง TOR อาคารนวัตกรรม\n</untrusted_external_data>',
              autoSubmit: false,
            },
          ],
        },
        {
          id: receiptId,
          kind: 'receipt-review',
          source: 'workspace',
          priority: 'high',
          status: 'needs_review',
          title: 'ใบเสร็จมีจุดต้องตรวจ: receipt-nov.png',
          summary: 'พบ 2 จุดที่ควรตรวจซ้ำ (เลขภาษีผู้ขาย, ลายเซ็นผู้รับเงิน)',
          events: [],
          meta: { workspaceId: homeId, fileName: 'receipt-nov.png', issueCount: 2 },
          actions: [
            {
              id: 'review-receipt',
              label: 'ช่วยสรุปจุดต้องแก้ไข',
              prompt: 'ช่วยอธิบายรายการที่ควรตรวจซ้ำสำหรับใบเสร็จ "receipt-nov.png"',
              autoSubmit: false,
            },
          ],
        },
        {
          id: meetingId,
          kind: 'meeting-transcript',
          source: 'workspace',
          priority: 'normal',
          status: 'needs_review',
          title: 'ถอดเสียงประชุมเสร็จแล้ว: ประชุมแผนงบ69 (ถอดเสียง).md',
          summary: 'ความยาวประมาณ 7 นาที · พร้อมสรุปมติและ Action Items',
          events: [],
          meta: { workspaceId: homeId, fileName: 'ประชุมแผนงบ69 (ถอดเสียง).md', durationSec: 420 },
          actions: [
            {
              id: 'summarize-meeting',
              label: 'สรุปมติและ Action Items',
              prompt: 'ช่วยสรุปรายงานการประชุมจากไฟล์ถอดเสียง "ประชุมแผนงบ69 (ถอดเสียง).md"',
              autoSubmit: false,
            },
          ],
        },
      ].filter((item) => !snoozedIds.has(item.id));

    await page.route(`${GATEWAY}/api/assistant**`, async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.continue();
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        putPayloads.push(body);
        if (body.automations?.['meeting-auto-prep'] !== undefined) {
          meetingAutoPrep = body.automations['meeting-auto-prep'];
        }
        if (body.automations?.['workspace-events'] !== undefined) {
          workspaceEvents = body.automations['workspace-events'];
        }
        if (body.quietHours) {
          quietHours = body.quietHours;
          inQuietHours = Boolean(quietHours.enabled);
        }
      }
      const snoozeMatch = /\/api\/assistant\/suggestions\/([a-f0-9]{32})\/snooze$/.exec(request.url());
      if (request.method() === 'POST' && snoozeMatch) {
        snoozedIds.add(snoozeMatch[1]);
        snoozePayloads.push(request.postDataJSON());
      }
      const visible = buildSuggestions();
      return route.fulfill({
        headers,
        json: {
          available: true,
          enabled: true,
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
              scheduleLabel: 'ทุก 30 นาทีในเวลางาน',
            },
            {
              id: 'meeting-auto-prep',
              enabled: meetingAutoPrep,
              available: true,
              requiredService: 'calendar',
              scheduleLabel: 'ล่วงหน้า 30–60 นาทีก่อนประชุม',
            },
            {
              id: 'gmail-triage',
              enabled: true,
              available: true,
              requiredService: 'gmail',
              scheduleLabel: 'ทุก 30 นาทีในเวลางาน',
            },
            {
              id: 'tasks-due',
              enabled: true,
              available: true,
              requiredService: 'tasks',
              scheduleLabel: 'ทุกวัน 08:30 น.',
            },
            {
              id: 'workspace-events',
              enabled: workspaceEvents,
              available: true,
              requiredService: 'workspace',
              scheduleLabel: 'ทันทีเมื่อถอดเสียงหรือตรวจใบเสร็จเสร็จ',
            },
          ],
          quietHours,
          inQuietHours,
          snoozedCount: snoozedIds.size,
          lastCheck: { at: new Date().toISOString(), outcome: 'complete' },
          brief: null,
          suggestions: visible,
        },
      });
    });

    await page.goto(APP + '/');
    if (isMobile) {
      await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).tap();
    }
    const shortcut = page
      .getByRole('complementary', { name: 'แถบงาน' })
      .getByRole('button', { name: /ผู้ช่วยของฉัน/ });
    await expect(shortcut).toContainText('3');
    await shortcut.click();

    const dialog = page.getByRole('dialog', { name: 'ผู้ช่วยของฉัน' });
    const preparedRegion = dialog.getByRole('region', { name: 'เรื่องที่ต้องทำ' });
    await expect(preparedRegion).toBeVisible();
    // The headline only counts; the soonest meeting comes first with its brief open and the view's one yellow button.
    await expect(dialog.locator('.assistant-headline')).toHaveText('3 เรื่องรอคุณ');
    await expect(preparedRegion.locator('button.primary')).toHaveCount(1);
    await expect(preparedRegion.getByRole('region', { name: 'บรีฟที่เตรียมไว้ล่วงหน้า' })).toBeVisible();
    await expect(preparedRegion.getByText('พิจารณาร่าง TOR อาคารนวัตกรรม')).toBeVisible();
    await expect(preparedRegion.getByText('ตรวจร่าง TOR อาคารนวัตกรรมฉบับแก้ไข')).toBeVisible();
    await expect(preparedRegion.getByText('เอกสาร Workspace: ร่าง-TOR-อาคารนวัตกรรม-v2.docx')).toBeVisible();
    await expect(preparedRegion.getByText('ใบเสร็จมีจุดต้องตรวจ: receipt-nov.png')).toBeVisible();
    await expect(
      preparedRegion.getByText('ถอดเสียงประชุมเสร็จแล้ว: ประชุมแผนงบ69 (ถอดเสียง).md'),
    ).toBeVisible();

    const captureDir = process.env.STEP_CAPTURE_DIR;
    const viewportTag = isMobile ? 'mobile' : 'desktop';
    if (captureDir) {
      await page.screenshot({ path: join(captureDir, `proactive-inbox-${viewportTag}.png`) });
    }

    // Each card has one main button; the rest is in its ⋯ menu.
    await expect(preparedRegion.locator('.assistant-card').first().getByRole('button')).toHaveCount(2);
    // Snooze first item (15m) -> disappears immediately, an undo notice shows, footer says "เลื่อนไว้ 1 รายการ"
    await preparedRegion.getByRole('button', { name: 'ตัวเลือกเพิ่มเติม' }).first().click();
    await dialog.getByRole('menuitem', { name: 'เลื่อน 15 นาที' }).click();
    expect(snoozePayloads).toEqual([{ preset: '15m' }]);
    await expect(dialog.getByText('เลื่อนไว้ 1 รายการ')).toBeVisible();
    await expect(dialog.getByRole('status').getByRole('button', { name: 'ย้อนกลับ' })).toBeVisible();
    await expect(preparedRegion.getByText('พิจารณาร่าง TOR อาคารนวัตกรรม')).toHaveCount(0);

    // Open Controls tab -> verify Quiet Hours + new toggles
    await dialog.getByRole('button', { name: 'งานอัตโนมัติ' }).click();
    const quietSwitch = dialog.getByRole('switch', { name: 'เปิดช่วงเวลางดรบกวน' });
    await expect(quietSwitch).toBeVisible();
    await expect(dialog.getByRole('switch', { name: 'เตรียมบรีฟก่อนประชุมอัตโนมัติ' })).toBeChecked();
    await expect(dialog.getByRole('switch', { name: 'แจ้งเตือนงานใน STeP Workspace' })).toBeChecked();

    await quietSwitch.click();
    expect(putPayloads.some((p: any) => p.quietHours?.enabled === true)).toBe(true);
    await expect(dialog.getByText('ช่วงงดรบกวน')).toBeVisible();
    await expect(dialog.getByLabel('เวลาเริ่มงดรบกวน')).toHaveValue('18:00');
    await expect(dialog.getByLabel('เวลาสิ้นสุดงดรบกวน')).toHaveValue('08:00');

    if (captureDir) {
      await page.screenshot({ path: join(captureDir, `proactive-controls-quiet-${viewportTag}.png`) });
    }

    // Back to inbox -> click 1-click draft on receipt review -> composer populated safely, 0 model requests!
    await dialog.getByRole('button', { name: 'กล่องงาน' }).click();
    await preparedRegion.getByRole('button', { name: 'ช่วยสรุปจุดต้องแก้ไข' }).click();
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await expect(composer).toHaveValue(/receipt-nov\.png/);
    expect(modelRequests).toBe(0);
  },
);

test(
  'Proactive Assistant Phase 3 renders Draft Companion hints in Draft pane, Follow-up Tracker, and Closed-Loop Mute Rules',
  { tag: '@all-viewports' },
  async ({ page, isMobile }) => {
    const auth = await page.request.post(`${GATEWAY}/api/auth/session`, {
      headers: { Origin: APP, 'X-Step-Request': '1' },
      data: { credential: credential() },
    });
    expect(auth.ok()).toBe(true);

    const headers = { 'access-control-allow-origin': APP, 'access-control-allow-credentials': 'true' };
    const homeId = 'ws_' + 'd'.repeat(32);
    const convId = 'e'.repeat(32);
    const stub = (path: string, json: unknown) =>
      page.route(GATEWAY + path, (route) =>
        route.request().method() === 'GET' ? route.fulfill({ headers, json }) : route.continue(),
      );
    await stub('/api/workspaces', [
      { id: homeId, name: 'พื้นที่ทดสอบ Phase 3', createdAt: new Date().toISOString(), state: 'active' },
    ]);
    await stub(`/api/workspaces/${homeId}/files`, []);
    await stub(`/api/workspaces/${homeId}/runs`, []);
    await stub(`/api/workspaces/${homeId}/conversations`, [
      { id: convId, title: 'ร่าง TOR ระบบสารสนเทศ', status: 'review', hasDraft: true },
    ]);
    await stub(`/api/workspaces/${homeId}/conversations/${convId}/messages`, [
      { role: 'user', text: 'ช่วยร่าง TOR ระบบสารสนเทศ' },
      { role: 'assistant', text: 'สร้างร่างเริ่มต้นให้ในฝั่งขวาแล้วครับ' },
    ]);
    await stub(`/api/workspaces/${homeId}/conversations/${convId}/draft`, {
      text: [
        '# ขอบเขตของงาน (TOR) โครงการพัฒนาระบบสารสนเทศ',
        '1. หลักการและเหตุผล: อุทยานวิทยาศาสตร์และเทคโนโลยี มหาวิทยาลัยเชียงใหม่ ต้องการพัฒนาระบบสนับสนุนการทำงานของบุคลากรให้ทันสมัยและปลอดภัย',
        '2. วัตถุประสงค์: เพื่อยกระดับประสิทธิภาพการทำงานภายในองค์กรและเชื่อมโยงข้อมูลอย่างเป็นระบบครบถ้วน',
        '3. คุณสมบัติผู้ยื่นข้อเสนอ: นิติบุคคลที่มีประสบการณ์ด้านการพัฒนาระบบสารสนเทศองค์กรไม่น้อยกว่า 3 ปี',
      ].join('\n'),
      revision: 1,
    });
    await stub('/api/memories', []);

    const followId = '4'.repeat(32);
    const mailId = '5'.repeat(32);
    const muteId = '6'.repeat(32);
    let followUps = [
      {
        id: followId,
        title: 'รอผลอนุมัติ TOR อาคารนวัตกรรม',
        waitingOn: 'ฝ่ายพัสดุ',
        dueAt: new Date(Date.now() - 3_600_000).toISOString(),
        createdAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
      },
    ];
    let mutedRules: {
      id: string;
      type: 'sender' | 'topic';
      value: string;
      label: string;
      createdAt: string;
    }[] = [];
    let modelRequests = 0;

    page.on('request', (request) => {
      if (request.method() === 'POST' && /\/runs(?:\?|$)/.test(request.url())) modelRequests++;
    });

    await page.route(`${GATEWAY}/api/assistant**`, async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.continue();
      if (request.method() === 'POST' && request.url().endsWith('/api/assistant/mutes')) {
        const body = request.postDataJSON();
        mutedRules = [
          {
            id: muteId,
            type: body.type,
            value: String(body.value).toLowerCase(),
            label: body.label ?? body.value,
            createdAt: new Date().toISOString(),
          },
        ];
      }
      if (request.method() === 'DELETE' && request.url().includes('/api/assistant/mutes/')) {
        mutedRules = [];
      }
      if (request.method() === 'POST' && request.url().endsWith('/api/assistant/followups')) {
        const body = request.postDataJSON();
        followUps = [
          {
            id: '7'.repeat(32),
            title: body.title,
            waitingOn: body.waitingOn,
            dueAt: new Date(Date.now() + (body.afterHours ?? 24) * 3_600_000).toISOString(),
            createdAt: new Date().toISOString(),
          },
          ...followUps,
        ];
      }
      if (
        request.method() === 'POST' &&
        request.url().endsWith(`/api/assistant/followups/${followId}/resolve`)
      ) {
        followUps = followUps.filter((f) => f.id !== followId);
      }

      const suggestions: unknown[] = [];
      if (followUps.some((f) => f.id === followId)) {
        suggestions.push({
          id: followId,
          kind: 'followup-due',
          source: 'workspace',
          priority: 'high',
          status: 'needs_review',
          title: 'ครบกำหนดติดตาม: รอผลอนุมัติ TOR อาคารนวัตกรรม',
          summary: 'รอจาก ฝ่ายพัสดุ · ติดตามมาแล้ว 1 วัน',
          events: [],
          meta: { followUpId: followId, waitingOn: 'ฝ่ายพัสดุ' },
          actions: [
            {
              id: 'draft-followup',
              label: 'ร่างข้อความติดตาม',
              prompt: 'ช่วยร่างข้อความติดตามงาน: รอผลอนุมัติ TOR อาคารนวัตกรรม (ฝ่ายพัสดุ)',
              autoSubmit: false,
            },
          ],
        });
      }
      if (!mutedRules.length) {
        suggestions.push({
          id: mailId,
          kind: 'email-reply',
          source: 'gmail',
          priority: 'normal',
          title: 'อัปเดตข่าวประชาสัมพันธ์ประจำสัปดาห์',
          summary: 'จาก news@vendor.example',
          events: [],
          meta: { from: 'news@vendor.example', subject: 'อัปเดตข่าวประชาสัมพันธ์ประจำสัปดาห์' },
          actions: [
            {
              id: 'draft-email',
              label: 'ร่างอีเมลตอบกลับ',
              prompt: 'ช่วยร่างคำตอบอีเมล',
              autoSubmit: false,
            },
          ],
        });
      }
      return route.fulfill({
        headers,
        json: {
          available: true,
          enabled: true,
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
              id: 'workspace-events',
              enabled: true,
              available: true,
              requiredService: 'workspace',
              scheduleLabel: 'ทันทีเมื่อถอดเสียงหรือตรวจใบเสร็จเสร็จ',
            },
          ],
          quietHours: { enabled: false, start: '18:00', end: '08:00' },
          inQuietHours: false,
          snoozedCount: 0,
          mutedRules,
          followUps,
          lastCheck: { at: new Date().toISOString(), outcome: 'complete' },
          brief: null,
          suggestions,
        },
      });
    });

    await page.goto(APP + '/');
    const captureDir = process.env.STEP_CAPTURE_DIR;
    const viewportTag = isMobile ? 'mobile' : 'desktop';

    // 1. Open the saved TOR draft task and verify Draft Companion hint bar!
    if (isMobile) {
      await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).tap();
    }
    await page.locator('button.session-open', { hasText: 'ร่าง TOR ระบบสารสนเทศ' }).click();
    await page.getByRole('button', { name: 'เปิดร่าง' }).click();
    const hintBar = page.getByRole('status', { name: 'คำแนะนำระหว่างร่างเอกสาร' });
    await expect(hintBar).toBeVisible();
    await expect(hintBar).toContainText('ผู้ช่วย · เช็ก TOR');
    await expect(hintBar).toContainText('เกณฑ์การพิจารณา');
    if (captureDir) {
      await page.screenshot({ path: join(captureDir, `phase3-draft-hint-${viewportTag}.png`) });
    }
    await hintBar.getByRole('button', { name: 'ช่วยเติมหัวข้อที่ขาด' }).click();
    if (isMobile) {
      await page.getByRole('button', { name: 'ปิดร่าง' }).click();
    }
    const composer = page.getByRole('textbox', { name: 'ข้อความถึง AI' });
    await expect(composer).toHaveValue(/เกณฑ์การพิจารณา/);
    expect(modelRequests).toBe(0);
    if (!isMobile) {
      await hintBar.getByRole('button', { name: 'ซ่อนคำแนะนำนี้' }).click();
      await expect(hintBar).toHaveCount(0);
    }

    // 2. Open Assistant drawer -> verify due Follow-up card, Mute sender, and Controls Mute Rules!
    if (isMobile) {
      await page.getByRole('button', { name: 'เปิดเมนู', exact: true }).tap();
    }
    await page
      .getByRole('complementary', { name: 'แถบงาน' })
      .getByRole('button', { name: /ผู้ช่วยของฉัน/ })
      .click();
    const dialog = page.getByRole('dialog', { name: 'ผู้ช่วยของฉัน' });
    await expect(
      dialog.locator('.assistant-card-title', { hasText: 'ครบกำหนดติดตาม: รอผลอนุมัติ TOR อาคารนวัตกรรม' }),
    ).toBeVisible();

    // Expand Follow-up tracker and add a new tracked item
    await dialog.locator('.assistant-followup-box > summary').click();
    await dialog.getByLabel('เรื่องที่ต้องการติดตาม').fill('รอลงนามบันทึกข้อความจัดซื้อ');
    await dialog.getByLabel('ผู้ที่รอคำตอบ').fill('ผอ.');
    await dialog.getByRole('button', { name: 'บันทึกติดตาม' }).click();
    await expect(dialog.getByText('รอลงนามบันทึกข้อความจัดซื้อ')).toBeVisible();

    // "บอกผู้ช่วย": an everyday ask is done without the AI.
    const ask = dialog.getByRole('textbox', { name: 'บอกผู้ช่วย' });
    await ask.fill('ติดตาม ใบเสนอราคา จาก ฝ่ายพัสดุ 2 วัน');
    await ask.press('Enter');
    await expect(
      dialog.getByRole('status').filter({ hasText: 'จะเตือนเรื่อง “ใบเสนอราคา” อีก 2 วัน' }),
    ).toBeVisible();
    expect(modelRequests).toBe(0);

    // Mute the email sender from that card's ⋯ menu
    const showMore = dialog.getByRole('button', { name: /^อีก \d+ เรื่อง$/ });
    if (await showMore.isVisible()) await showMore.click();
    await dialog
      .locator('.assistant-card', { hasText: 'อัปเดตข่าวประชาสัมพันธ์ประจำสัปดาห์' })
      .getByRole('button', { name: 'ตัวเลือกเพิ่มเติม' })
      .click();
    await dialog.getByRole('menuitem', { name: 'งดเตือนผู้ส่งนี้' }).click();
    await expect(dialog.getByText('อัปเดตข่าวประชาสัมพันธ์ประจำสัปดาห์')).toHaveCount(0);

    // Open Controls tab -> verify Mute Rules list & screenshot
    await dialog.getByRole('button', { name: 'งานอัตโนมัติ' }).click();
    const muteRegion = dialog.getByRole('region', { name: 'กฎการงดเตือน' });
    await expect(muteRegion.getByText('news@vendor.example')).toBeVisible();
    if (captureDir) {
      await page.screenshot({ path: join(captureDir, `phase3-mutes-controls-${viewportTag}.png`) });
    }
    await muteRegion.getByRole('button', { name: 'เลิกซ่อน' }).click();
    await expect(muteRegion.getByText('ยังไม่มีรายการที่งดเตือน')).toBeVisible();
    expect(modelRequests).toBe(0);
  },
);
