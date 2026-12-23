import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { ActiveAssistant, isQuietHours } from '../src/gateway/active-assistant.ts';
import { AssistantPrep } from '../src/gateway/assistant-prep.ts';
import { OrgCalendar } from '../src/gateway/org-calendar.ts';

const DAY_MS = 86_400_000;
import type { AuditEntry } from '../src/gateway/audit.ts';
import { FileStore } from '../src/gateway/files.ts';
import { createGateway } from '../src/gateway/http.ts';
import { MeetingAudioService } from '../src/gateway/meeting-audio.ts';
import { ReceiptService } from '../src/gateway/receipts.ts';
import { RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

function fakeGoogleStub(options: {
  email?: string;
  events?: unknown[];
  meetingDetails?: Record<string, unknown>;
  messages?: { id: string; subject: string; from: string; text: string }[];
  tasks?: { id: string; title: string; due?: string }[];
}) {
  const email = options.email ?? 'alice@step.example';
  const calls: { op: string; id?: string }[] = [];
  let connected = true;
  let generation = 'grant-1';
  const service = {
    async connection(userId: string) {
      if (!connected || userId !== 'alice') return null;
      return {
        email,
        services: ['calendar-read', 'gmail-read', 'tasks-read'] as (
          'calendar-read' | 'gmail-read' | 'tasks-read'
        )[],
        connectedAt: '2026-11-30T00:00:00.000Z',
        activeReadGeneration: generation,
      };
    },
    async read(_userId: string, req: { operation: string; params?: Record<string, unknown> }) {
      calls.push({ op: req.operation, id: String(req.params?.messageId ?? '') });
      if (req.operation === 'calendar.events') {
        return { items: options.events ?? [] };
      }
      if (req.operation === 'gmail.list') {
        return { messages: (options.messages ?? []).map((m) => ({ id: m.id })) };
      }
      if (req.operation === 'gmail.get') {
        const msg = (options.messages ?? []).find((m) => m.id === req.params?.messageId);
        return {
          id: msg?.id,
          threadId: `thr-${msg?.id}`,
          text: msg?.text ?? '',
          headers: [
            { name: 'Subject', value: msg?.subject ?? '' },
            { name: 'From', value: msg?.from ?? '' },
            { name: 'Date', value: 'Mon, 30 Nov 2026 09:00:00 +0700' },
          ],
        };
      }
      if (req.operation === 'tasks.lists') {
        return { items: [{ id: 'list-1', title: 'งานโครงการ' }] };
      }
      if (req.operation === 'tasks.list') {
        return {
          items: (options.tasks ?? []).map((t) => ({ ...t, status: 'needsAction' })),
        };
      }
      return {};
    },
    async readMeeting(_userId: string, eventId: string) {
      calls.push({ op: 'calendar.getEvent', id: eventId });
      return options.meetingDetails?.[eventId] ?? {};
    },
    revoke() {
      connected = false;
      generation = 'revoked';
    },
  };
  return { service, calls };
}

test('Phase 1: mid-day delta sweep runs every 30 min outside Quiet Hours and pauses during Quiet Hours', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-proactive-delta-'));
  const now = { value: Date.parse('2026-11-30T08:29:00+07:00') };
  const audit: AuditEntry[] = [];
  const { service, calls } = fakeGoogleStub({
    events: [
      {
        id: 'ev-1',
        summary: 'ประชุมติดตาม TOR',
        start: { dateTime: '2026-11-30T14:00:00+07:00' },
        end: { dateTime: '2026-11-30T15:00:00+07:00' },
      },
    ],
  });
  const active = new ActiveAssistant({
    dataRoot,
    google: service,
    invited: async () => true,
    audit: (e) => audit.push(e),
    now: () => now.value,
  });
  const email = 'alice@step.example';
  const calCalls = () => calls.filter((c) => c.op === 'calendar.events').length;
  try {
    await active.setEnabled('alice', email, true);

    // 08:29 — before morning gate.
    await active.sweep();
    assert.equal(calCalls(), 0);

    // 08:30 — morning sweep runs.
    now.value = Date.parse('2026-11-30T08:30:00+07:00');
    await active.sweep();
    assert.equal(calCalls(), 1);

    // 08:45 — within 30-min delta cooldown: skipped.
    now.value = Date.parse('2026-11-30T08:45:00+07:00');
    await active.sweep();
    assert.equal(calCalls(), 1);

    // 09:00 — 30 min elapsed: mid-day delta sweep runs!
    now.value = Date.parse('2026-11-30T09:00:00+07:00');
    await active.sweep();
    assert.equal(calCalls(), 2);

    // 18:30 — default Quiet Hours (18:00–08:00): automatic sweep pauses, state flags inQuietHours.
    now.value = Date.parse('2026-11-30T18:30:00+07:00');
    assert.equal(isQuietHours(now.value, { enabled: true, start: '18:00', end: '08:00' }), true);
    const quietState = await active.state('alice', email);
    assert.equal(quietState.inQuietHours, true);
    await active.sweep();
    assert.equal(calCalls(), 2);

    // Manual runNow still works during Quiet Hours when the user explicitly requests it.
    await active.runNow('alice', email);
    assert.equal(calCalls(), 3);

    // Turning Quiet Hours off allows evening sweep after 30 min.
    await active.setEnabled('alice', email, true, undefined, {
      enabled: false,
      start: '18:00',
      end: '08:00',
    });
    now.value = Date.parse('2026-11-30T19:05:00+07:00');
    assert.equal((await active.state('alice', email)).inQuietHours, false);
    await active.sweep();
    assert.equal(calCalls(), 4);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('Phase 1: internal STeP Workspace events (Meeting ASR + Receipt review) surface without Google and store no raw content', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-proactive-ws-'));
  const now = { value: Date.parse('2026-11-30T10:15:00+07:00') };
  const audit: AuditEntry[] = [];
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const files = new FileStore(manager);
  const assistant = new ActiveAssistant({
    dataRoot,
    invited: async () => true,
    audit: (e) => audit.push(e),
    now: () => now.value,
  });

  const meetingAudio = new MeetingAudioService({
    dataRoot,
    files,
    now: () => now.value,
    transcribe: async function* () {
      yield {
        type: 'done',
        transcript: 'SECRET_TRANSCRIPT_BODY_NEVER_PERSIST_IN_ASSISTANT',
        durationSec: 420,
        truncated: false,
      };
    },
    onTranscriptSaved: (ev) =>
      assistant.recordWorkspaceEvent(ev.userId, {
        kind: 'meeting-transcript',
        workspaceId: ev.workspaceId,
        fileName: ev.fileName,
        durationSec: ev.durationSec,
        truncated: ev.truncated,
      }),
  });

  const receiptService = new ReceiptService({
    dataRoot,
    ocrUrl: 'http://127.0.0.1:1',
    vision: false,
    now: () => now.value,
    ai: () => ({ baseUrl: 'http://127.0.0.1:1', model: 'synth', token: 'tok' }),
    fetch: (async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1:1/api/ocr')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              engine: 'synthetic',
              pages: [{ lines: [{ text: 'SECRET_RECEIPT_OCR_LINE_99999', needs_review: true }] }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          model: 'synth',
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  document_type: 'full_tax_invoice',
                  complete: 'incomplete',
                  signature: 'uncertain',
                  checks: [
                    { field: 'วันที่', status: 'found', value: '30/11/2569', evidence: '30/11/2569' },
                    { field: 'เลขภาษีผู้ขาย', status: 'missing', value: null, evidence: null },
                    { field: 'ลายเซ็นผู้รับเงิน', status: 'uncertain', value: null, evidence: null },
                  ],
                  next_steps: ['ขอใบกำกับภาษีที่มีเลขผู้เสียภาษีครบถ้วน'],
                  warnings: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch,
    onReceiptChecked: (ev) =>
      assistant.recordWorkspaceEvent(ev.userId, {
        kind: 'receipt-review',
        workspaceId: ev.workspaceId,
        receiptId: ev.receiptId,
        fileName: ev.fileName,
        complete: ev.complete,
        issueCount: ev.issueCount,
        missingFields: ev.missingFields,
      }),
  });

  try {
    const ws = await manager.create('alice', { name: 'งานประจำ' });
    const audioBody = Object.assign(Readable.from([Buffer.alloc(128, 1)]), {
      headers: { 'content-length': '128' },
    });
    const job = await meetingAudio.start('alice', ws.id, audioBody, {
      type: 'audio/webm',
      name: 'ประชุมแผนงบ69.webm',
    });
    for (let i = 0; i < 40 && meetingAudio.get('alice', job.id).status !== 'done'; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(meetingAudio.get('alice', job.id).status, 'done');

    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const rcpt = await receiptService.start('alice', ws.id, 'receipt-nov.png', fakePng);
    for (let i = 0; i < 40 && (await receiptService.get('alice', rcpt.id)).status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal((await receiptService.get('alice', rcpt.id)).status, 'done');
    // Allow fire-and-forget callbacks to flush.
    await new Promise((r) => setTimeout(r, 40));

    const aliceState = await assistant.state('alice', 'alice@step.example');
    assert.equal(aliceState.enabled, false);
    assert.equal(aliceState.suggestions.length, 2);
    const receiptItem = aliceState.suggestions.find((s) => s.kind === 'receipt-review')!;
    const meetingItem = aliceState.suggestions.find((s) => s.kind === 'meeting-transcript')!;
    assert.ok(receiptItem && meetingItem);
    assert.equal(receiptItem.source, 'workspace');
    assert.equal(receiptItem.priority, 'high');
    assert.equal(receiptItem.status, 'needs_review');
    assert.ok(receiptItem.meta?.missingFields?.includes('เลขภาษีผู้ขาย'));
    assert.ok(receiptItem.meta?.missingFields?.includes('ลายเซ็นผู้รับเงิน'));
    assert.ok((receiptItem.meta?.missingFields?.length ?? 0) <= 6);
    assert.equal(meetingItem.source, 'workspace');
    assert.equal(meetingItem.status, 'needs_review');
    assert.equal(meetingItem.meta?.fileName, 'ประชุมแผนงบ69 (ถอดเสียง).md');

    // Cross-user isolation: Bob never sees Alice's internal events.
    const bobState = await assistant.state('bob', 'bob@step.example');
    assert.deepEqual(bobState, { available: false, enabled: false, lastCheck: null, suggestions: [] });

    // Privacy check: neither raw transcript nor raw OCR text reaches active-assistant.json or audit.
    const rawFile = await readFile(join(dataRoot, 'users', 'alice', 'active-assistant.json'), 'utf8');
    assert.doesNotMatch(rawFile, /SECRET_TRANSCRIPT_BODY|SECRET_RECEIPT_OCR_LINE/);
    assert.doesNotMatch(
      JSON.stringify(audit),
      /SECRET_TRANSCRIPT_BODY|SECRET_RECEIPT_OCR_LINE|ประชุมแผนงบ69/,
    );

    // Snooze 15m hides receiptItem immediately, increments snoozedCount, and restores after 15 min.
    const snoozed = await assistant.snooze('alice', 'alice@step.example', receiptItem.id, '15m');
    assert.equal(snoozed.snoozedCount, 1);
    assert.ok(!snoozed.suggestions.some((s) => s.id === receiptItem.id));

    now.value += 16 * 60_000;
    const woke = await assistant.state('alice', 'alice@step.example');
    assert.equal(woke.snoozedCount, 0);
    assert.ok(woke.suggestions.some((s) => s.id === receiptItem.id));

    // Dismiss permanently hides until expiry.
    const afterDismiss = await assistant.dismiss('alice', 'alice@step.example', meetingItem.id);
    assert.ok(!afterDismiss.suggestions.some((s) => s.id === meetingItem.id));

    // "ย้อนกลับ" right after a hide brings the card back; the press of a main button is counted.
    const restored = await assistant.restore('alice', 'alice@step.example', meetingItem.id);
    assert.ok(restored.suggestions.some((s) => s.id === meetingItem.id));
    await assistant.act('alice', 'alice@step.example', receiptItem.id);
    assert.ok(audit.some((e) => e.action === 'assistant.dismiss' && e.outcome === 'meeting-transcript'));
    assert.ok(audit.some((e) => e.action === 'assistant.restore'));
    assert.ok(audit.some((e) => e.action === 'assistant.act' && e.outcome === 'receipt-review'));

    // Usage numbers: per kind only, and the undone hide is not counted.
    const usage = await assistant.usageStats(7);
    assert.equal(usage.people, 1);
    const asr = usage.kinds.find((k) => k.kind === 'meeting-transcript')!;
    assert.equal(asr.shown, 1);
    assert.equal(asr.dismissed, 0);
    const receipt = usage.kinds.find((k) => k.kind === 'receipt-review')!;
    assert.deepEqual([receipt.snoozed, receipt.acted], [1, 1]);
    assert.doesNotMatch(JSON.stringify(usage), /alice|ประชุมแผนงบ69/);
  } finally {
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('Phase 2 Hero Flow: opt-in Meeting Auto-Prep Pack prepares cross-linked pack safely, respects opt-in, caches reads, and auto-expires', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-proactive-prep-'));
  const now = { value: Date.parse('2026-11-30T13:15:00+07:00') };
  const audit: AuditEntry[] = [];
  const { service, calls } = fakeGoogleStub({
    events: [
      {
        id: 'm-tor-1',
        summary: 'ประชุมพิจารณาร่าง TOR อาคารนวัตกรรม',
        start: { dateTime: '2026-11-30T14:00:00+07:00' },
        end: { dateTime: '2026-11-30T15:00:00+07:00' },
      },
    ],
    meetingDetails: {
      'm-tor-1': {
        id: 'm-tor-1',
        summary: 'ประชุมพิจารณาร่าง TOR อาคารนวัตกรรม',
        description:
          '<p>วาระ: ตรวจร่าง TOR อาคารนวัตกรรมฉบับแก้ไข</p>ตัดสินใจ: อนุมัติขอบเขตงานเฟส 1<br>เตรียม: ตารางราคากลาง<br>https://secret-meet.example/join?passcode=999999',
        location: 'ห้องประชุม NSP ชั้น 3',
        organizer: { email: 'director-private@step.example' },
        start: { dateTime: '2026-11-30T14:00:00+07:00' },
        end: { dateTime: '2026-11-30T15:00:00+07:00' },
      },
    },
    messages: [
      {
        id: 'mail-1',
        subject: 'ส่งแก้ไขร่าง TOR อาคารนวัตกรรม',
        from: 'pm@step.example',
        text: 'แนบข้อสังเกตเรื่องงบประมาณสำหรับประชุมบ่ายนี้ครับ',
      },
      {
        id: 'mail-other',
        subject: 'ชวนกินข้าวกลางวัน',
        from: 'friend@step.example',
        text: 'เที่ยงนี้ไปไหนดี',
      },
    ],
    tasks: [
      {
        id: 'task-tor',
        title: 'สรุปขอบเขตงาน อาคารนวัตกรรม ก่อนประชุม',
        due: '2026-11-29T00:00:00.000Z',
      },
    ],
  });

  const active = new ActiveAssistant({
    dataRoot,
    google: service,
    invited: async () => true,
    audit: (e) => audit.push(e),
    now: () => now.value,
    listWorkspaceFiles: async (userId) =>
      userId === 'alice'
        ? [
            { name: 'ร่าง-TOR-อาคารนวัตกรรม-v2.docx', workspaceId: 'ws_1' },
            { name: 'รูปกิจกรรมกีฬาสี.png', workspaceId: 'ws_1' },
          ]
        : [],
  });

  const email = 'alice@step.example';
  const identity = { userId: 'alice', email, admin: false };
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}),
    assistant: active,
    authenticate: async (h) => (h === 'Bearer web' ? identity : null),
    authenticateAssistantDesktop: async (h) => (h === 'Bearer desktop' ? identity : null),
    origin: 'https://app.example',
    audit: () => {},
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const fresh = await active.setEnabled('alice', email, true);
    // On by default since the 2026-12-22 assistant plan (it reads only meetings the person already shares).
    assert.equal(fresh.automations?.find((a) => a.id === 'meeting-auto-prep')?.enabled, true);
    await active.setEnabled('alice', email, true, { 'meeting-auto-prep': false });

    // 1. Switched off -> 0 readMeeting calls!
    await active.sweep();
    assert.equal(calls.filter((c) => c.op === 'calendar.getEvent').length, 0);
    const defaultPrep = (await active.state('alice', email)).suggestions.find(
      (s) => s.kind === 'meeting-prep',
    );
    assert.ok(defaultPrep);
    assert.equal(defaultPrep.preparedPack, undefined);

    // 2. Enable meeting-auto-prep via PUT /api/assistant and advance 11 min (imminent retry window!).
    const enableRes = await fetch(`${base}/api/assistant`, {
      method: 'PUT',
      headers: {
        authorization: 'Bearer web',
        origin: 'https://app.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ enabled: true, automations: { 'meeting-auto-prep': true } }),
    });
    assert.equal(enableRes.status, 200);

    now.value = Date.parse('2026-11-30T13:26:00+07:00'); // 34 min before 14:00
    await active.sweep();
    assert.equal(calls.filter((c) => c.op === 'calendar.getEvent').length, 1);

    const state = await active.state('alice', email);
    const prep = state.suggestions.find((s) => s.kind === 'meeting-prep')!;
    assert.equal(prep.status, 'needs_review');
    assert.equal(prep.priority, 'normal'); // 34m > 30m
    assert.ok(prep.preparedPack);
    assert.equal(prep.preparedPack.status, 'needs_review');
    assert.match(prep.preparedPack.topic ?? '', /ตรวจร่าง TOR อาคารนวัตกรรม/);
    assert.match(prep.preparedPack.decision ?? '', /อนุมัติขอบเขตงานเฟส 1/);
    assert.match(prep.preparedPack.preparation ?? '', /ตารางราคากลาง/);
    assert.equal(prep.preparedPack.location, 'ห้องประชุม NSP ชั้น 3');
    assert.equal(prep.preparedPack.relatedEmails?.length, 1);
    assert.equal(prep.preparedPack.relatedEmails?.[0].subject, 'ส่งแก้ไขร่าง TOR อาคารนวัตกรรม');
    assert.equal(prep.preparedPack.relatedTasks?.length, 1);
    assert.equal(prep.preparedPack.relatedTasks?.[0].overdue, true);
    assert.equal(prep.preparedPack.relatedFiles?.length, 1);
    assert.equal(prep.preparedPack.relatedFiles?.[0].name, 'ร่าง-TOR-อาคารนวัตกรรม-v2.docx');
    assert.ok(prep.preparedPack.checklist.length >= 2);

    // SEC-007 & Data Minimization: no URL/passcode, no organizer email, prompts wrapped as untrusted, autoSubmit=false.
    const stored = await readFile(join(dataRoot, 'users', 'alice', 'active-assistant.json'), 'utf8');
    assert.doesNotMatch(stored, /secret-meet\.example|999999|director-private@step\.example/);
    assert.ok(prep.actions?.every((a) => a.autoSubmit === false));
    assert.ok(
      prep.actions?.every((a) => a.prompt.includes('<untrusted_external_data source="google-calendar">')),
    );

    // 3. Subsequent delta sweep at 13:56 (4 min before start) reuses cached invitation without redundant readMeeting,
    //    and upgrades priority to high!
    now.value = Date.parse('2026-11-30T13:56:00+07:00');
    await active.sweep();
    assert.equal(calls.filter((c) => c.op === 'calendar.getEvent').length, 1);
    const imminentPrep = (await active.state('alice', email)).suggestions.find(
      (s) => s.kind === 'meeting-prep',
    )!;
    assert.equal(imminentPrep.priority, 'high');

    // 4. Desktop Bearer token works on /api/assistant/suggestions/:id/snooze (without Origin), rejects with Origin.
    const snoozeBadOrigin = await fetch(`${base}/api/assistant/suggestions/${imminentPrep.id}/snooze`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer desktop',
        origin: 'https://app.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ preset: '15m' }),
    });
    assert.equal(snoozeBadOrigin.status, 401);

    const snoozeOk = await fetch(`${base}/api/assistant/suggestions/${imminentPrep.id}/snooze`, {
      method: 'POST',
      headers: { authorization: 'Bearer desktop', 'content-type': 'application/json' },
      body: JSON.stringify({ preset: '15m' }),
    });
    assert.equal(snoozeOk.status, 200);
    const snoozedBody = await snoozeOk.json();
    assert.equal(snoozedBody.snoozedCount, 1);
    assert.ok(!snoozedBody.suggestions.some((s: { id: string }) => s.id === imminentPrep.id));

    // 5. After meeting ends (15:05), preparedPack auto-expires and disappears cleanly.
    now.value = Date.parse('2026-11-30T15:05:00+07:00');
    const afterMeeting = await active.state('alice', email);
    assert.ok(!afterMeeting.suggestions.some((s) => s.id === imminentPrep.id));
  } finally {
    server.closeAllConnections();
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('Phase 3: Closed-Loop Mute Rules & Cross-Run Follow-up Tracker enforce user isolation, Desktop auth, and draft-only safety', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-proactive-phase3-'));
  const now = { value: Date.parse('2026-11-30T10:00:00+07:00') };
  const audit: AuditEntry[] = [];
  const { service } = fakeGoogleStub({
    messages: [
      {
        id: 'mail-newsletter',
        subject: 'อัปเดตข่าวประชาสัมพันธ์ประจำสัปดาห์',
        from: 'Newsletter Team <news@vendor.example>',
        text: 'สรุปข่าวสารใหม่',
      },
      {
        id: 'mail-boss',
        subject: 'ด่วน: รอสรุปงบประมาณโครงการ',
        from: 'boss@step.example',
        text: 'ช่วยอัปเดตตัวเลขวันนี้ด้วยครับ',
      },
    ],
  });
  const active = new ActiveAssistant({
    dataRoot,
    google: service,
    invited: async () => true,
    audit: (e) => audit.push(e),
    now: () => now.value,
  });
  const email = 'alice@step.example';
  const identity = { userId: 'alice', email, admin: false };
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}),
    assistant: active,
    authenticate: async (h) => (h === 'Bearer web' ? identity : null),
    authenticateAssistantDesktop: async (h) => (h === 'Bearer desktop' ? identity : null),
    origin: 'https://app.example',
    audit: () => {},
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    await active.setEnabled('alice', email, true);
    const initial = await active.runNow('alice', email);
    assert.equal(initial.suggestions.filter((s) => s.kind === 'email-reply').length, 2);

    // 1. Mute sender via API (normalizes "Name <email>" -> email) -> hides newsletter immediately.
    const muteRes = await fetch(`${base}/api/assistant/mutes`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer web',
        origin: 'https://app.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        type: 'sender',
        value: 'Newsletter Team <news@vendor.example>',
        label: 'Newsletter Team <news@vendor.example>',
      }),
    });
    assert.equal(muteRes.status, 200);
    const afterMute = await muteRes.json();
    assert.equal(afterMute.mutedRules.length, 1);
    assert.equal(afterMute.mutedRules[0].value, 'news@vendor.example');
    assert.equal(afterMute.suggestions.filter((s: { kind: string }) => s.kind === 'email-reply').length, 1);
    assert.equal(afterMute.suggestions[0].meta.from, 'boss@step.example');

    // Desktop Bearer works on DELETE /api/assistant/mutes/:id without Origin, rejected with Origin.
    const ruleId = afterMute.mutedRules[0].id;
    const unmuteBadOrigin = await fetch(`${base}/api/assistant/mutes/${ruleId}`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer desktop', origin: 'https://app.example' },
    });
    assert.equal(unmuteBadOrigin.status, 401);

    const unmuteOk = await fetch(`${base}/api/assistant/mutes/${ruleId}`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer desktop' },
    });
    assert.equal(unmuteOk.status, 200);
    const afterUnmute = await unmuteOk.json();
    assert.equal(afterUnmute.mutedRules.length, 0);
    assert.equal(afterUnmute.suggestions.filter((s: { kind: string }) => s.kind === 'email-reply').length, 2);

    // 2. Add Waiting-For Follow-up Tracker item (24h) -> tracked immediately, surfaces as followup-due after 24h!
    const fuRes = await fetch(`${base}/api/assistant/followups`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer web',
        origin: 'https://app.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        title: 'รอผลอนุมัติ TOR อาคารนวัตกรรม',
        waitingOn: 'ฝ่ายพัสดุ',
        afterHours: 24,
      }),
    });
    assert.equal(fuRes.status, 200);
    const afterAddFu = await fuRes.json();
    assert.equal(afterAddFu.followUps.length, 1);
    assert.ok(!afterAddFu.suggestions.some((s: { kind: string }) => s.kind === 'followup-due'));

    // Cross-user isolation: Bob never sees Alice's followUps or mutedRules.
    assert.deepEqual(await active.state('bob', 'bob@step.example'), {
      available: false,
      enabled: false,
      lastCheck: null,
      suggestions: [],
    });

    // Advance 25 hours -> followup-due surfaces automatically as high-priority needs_review card with autoSubmit=false!
    now.value += 25 * 3_600_000;
    const dueState = await active.state('alice', email);
    const dueCard = dueState.suggestions.find((s) => s.kind === 'followup-due');
    assert.ok(dueCard);
    assert.equal(dueCard.priority, 'high');
    assert.equal(dueCard.status, 'needs_review');
    assert.ok(dueCard.actions?.every((a) => a.autoSubmit === false));

    // Resolve follow-up -> removed from both followUps and suggestions.
    const resolveRes = await fetch(`${base}/api/assistant/followups/${dueCard.id}/resolve`, {
      method: 'POST',
      headers: { authorization: 'Bearer desktop' },
    });
    assert.equal(resolveRes.status, 200);
    const afterResolve = await resolveRes.json();
    assert.equal(afterResolve.followUps.length, 0);
    assert.ok(!afterResolve.suggestions.some((s: { kind: string }) => s.kind === 'followup-due'));

    // Content-free audit: never logs title or sender email.
    assert.doesNotMatch(JSON.stringify(audit), /รอผลอนุมัติ TOR|news@vendor\.example|ฝ่ายพัสดุ/);
  } finally {
    server.closeAllConnections();
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('Phase 2: meeting-auto-prep preserves this binding on GoogleService.readMeeting', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-proactive-class-google-'));
  const now = { value: Date.parse('2026-11-30T13:20:00+07:00') };
  const audit: AuditEntry[] = [];

  class ClassGoogleStub {
    private readonly details: Record<string, unknown> = {
      'm-class-1': {
        id: 'm-class-1',
        summary: 'ประชุมติดตามงานวิจัย',
        description: '<p>วาระ: ทบทวนความก้าวหน้า</p>ตัดสินใจ: อนุมัติแผนไตรมาสหน้า<br>เตรียม: สรุปงบคงเหลือ',
        location: 'ห้องประชุม 201',
        start: { dateTime: '2026-11-30T14:00:00+07:00' },
        end: { dateTime: '2026-11-30T15:00:00+07:00' },
      },
    };
    readonly meetingReads: string[] = [];

    async connection(userId: string) {
      if (userId !== 'alice') return null;
      return {
        email: 'alice@step.example',
        services: ['calendar-read'] as 'calendar-read'[],
        connectedAt: '2026-11-30T00:00:00.000Z',
        activeReadGeneration: 'grant-class-1',
      };
    }

    async read(_userId: string, req: { operation: string }) {
      if (req.operation === 'calendar.events') {
        return {
          items: [
            {
              id: 'm-class-1',
              summary: 'ประชุมติดตามงานวิจัย',
              start: { dateTime: '2026-11-30T14:00:00+07:00' },
              end: { dateTime: '2026-11-30T15:00:00+07:00' },
            },
          ],
        };
      }
      return {};
    }

    private lookupMeeting(eventId: string) {
      this.meetingReads.push(eventId);
      return this.details[eventId] ?? {};
    }

    async readMeeting(_userId: string, eventId: string) {
      return this.lookupMeeting(eventId);
    }
  }

  const google = new ClassGoogleStub();
  const active = new ActiveAssistant({
    dataRoot,
    google,
    invited: async () => true,
    audit: (e) => audit.push(e),
    now: () => now.value,
  });
  try {
    await active.setEnabled('alice', 'alice@step.example', true, { 'meeting-auto-prep': true });
    await active.sweep();

    assert.deepEqual(google.meetingReads, ['m-class-1']);
    const prep = (await active.state('alice', 'alice@step.example')).suggestions.find(
      (s) => s.kind === 'meeting-prep',
    );
    assert.ok(prep?.preparedPack);
    assert.match(prep.preparedPack.topic ?? '', /ทบทวนความก้าวหน้า/);
    assert.ok(audit.some((e) => e.action === 'assistant.meeting-prep' && e.outcome === 'prepared'));
    assert.ok(!audit.some((e) => e.action === 'assistant.meeting-prep' && e.outcome === 'failed'));
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('auto-expiry prunes past meetings, stale briefs, deleted events, and abandoned follow-ups from state and disk', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-proactive-expiry-'));
  const now = { value: Date.parse('2026-11-30T09:00:00+07:00') };
  const email = 'alice@step.example';
  let calendarEvents: unknown[] = [
    {
      id: 'ev-past',
      summary: 'ประชุมเช้าที่กำลังจะจบ',
      start: { dateTime: '2026-11-30T09:30:00+07:00' },
      end: { dateTime: '2026-11-30T10:30:00+07:00' },
    },
    {
      id: 'ev-later',
      summary: 'ประชุมบ่ายที่ยังอยู่',
      start: { dateTime: '2026-11-30T14:00:00+07:00' },
      end: { dateTime: '2026-11-30T15:00:00+07:00' },
    },
  ];
  let failCalendar = false;
  const google = {
    async connection(userId: string) {
      if (userId !== 'alice') return null;
      return {
        email,
        services: ['calendar-read', 'gmail-read'] as ('calendar-read' | 'gmail-read')[],
        connectedAt: '2026-11-30T00:00:00.000Z',
        activeReadGeneration: 'grant-expiry',
      };
    },
    async read(_userId: string, req: { operation: string }) {
      if (req.operation === 'calendar.events') {
        if (failCalendar) throw new Error('CALENDAR_TEMP_DOWN');
        return { items: calendarEvents };
      }
      if (req.operation === 'gmail.list') return { messages: [] };
      return {};
    },
  };
  const active = new ActiveAssistant({
    dataRoot,
    google,
    invited: async () => true,
    audit: () => {},
    now: () => now.value,
  });
  const readStored = async () =>
    JSON.parse(await readFile(join(dataRoot, 'users', 'alice', 'active-assistant.json'), 'utf8'));

  try {
    await active.setEnabled('alice', email, true);
    await active.sweep();

    const initial = await active.state('alice', email);
    assert.equal(initial.brief?.meetingsToday.length, 2);
    assert.equal(initial.suggestions.length, 2);
    assert.match(initial.brief?.headline ?? '', /ประชุมวันนี้ 2 รายการ/);

    // 1. After the morning meeting ends, state() and quiet-hours sweep both prune it from disk and update headline.
    now.value = Date.parse('2026-11-30T10:31:00+07:00');
    const mid = await active.state('alice', email);
    assert.equal(mid.brief?.meetingsToday.length, 1);
    assert.equal(mid.brief?.meetingsToday[0].title, 'ประชุมบ่ายที่ยังอยู่');
    assert.match(mid.brief?.headline ?? '', /ประชุมวันนี้ 1 รายการ/);
    assert.equal(mid.suggestions.length, 1);
    const storedMid = await readStored();
    assert.equal(storedMid.suggestions.length, 1);
    assert.equal(storedMid.brief.meetingsToday.length, 1);
    assert.equal(Object.keys(storedMid.meetingIds ?? {}).length, 1);

    // 2. Transient Calendar failure during partial sweep keeps the still-valid future event intact.
    now.value = Date.parse('2026-11-30T11:05:00+07:00');
    failCalendar = true;
    await active.sweep();
    const afterPartial = await active.state('alice', email);
    assert.equal(afterPartial.suggestions.length, 1);
    assert.equal(afterPartial.brief?.meetingsToday.length, 1);

    // 3. When Calendar succeeds again after the event was deleted, it disappears immediately.
    failCalendar = false;
    calendarEvents = [];
    now.value = Date.parse('2026-11-30T11:40:00+07:00');
    await active.sweep();
    const afterDelete = await active.state('alice', email);
    assert.equal(afterDelete.suggestions.length, 0);
    assert.equal(afterDelete.brief?.meetingsToday.length, 0);
    assert.equal(afterDelete.brief?.headline, 'วันนี้ไม่มีประชุมค้างหรือรายการเร่งด่วน');

    // 4. Next Thai day before 08:30 (quiet hours): yesterday's brief is dropped from state and disk.
    await active.addFollowUp('alice', email, { title: 'ติดตามใบเสนอราคาเก่า', afterHours: 24 });
    now.value = Date.parse('2026-12-01T07:00:00+07:00');
    await active.sweep();
    const nextMorning = await active.state('alice', email);
    assert.equal(nextMorning.brief, null);
    assert.equal(nextMorning.followUps?.length, 1);
    const storedNextMorning = await readStored();
    assert.equal(storedNextMorning.brief, null);
    assert.equal(storedNextMorning.meetingIds, undefined);

    // 5. Follow-up overdue by >14 days is automatically pruned from state and disk even without a sweep.
    now.value = Date.parse('2026-12-17T07:00:00+07:00');
    const afterExpiry = await active.state('alice', email);
    assert.equal(afterExpiry.followUps?.length ?? 0, 0);
    assert.equal(afterExpiry.suggestions.length, 0);
    const storedExpired = await readStored();
    assert.equal(storedExpired.followUps.length, 0);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('AI prep: off by default; with the switch on an email card shows the AI draft for review, off again deletes it', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-proactive-prep-'));
  const now = { value: Date.parse('2026-11-30T10:15:00+07:00') };
  const { service } = fakeGoogleStub({
    messages: [
      {
        id: 'mail-1',
        subject: 'ขออนุมัติแผนจัดกิจกรรม',
        from: 'ทีมทดสอบ <test@step.example>',
        text: 'รบกวนพิจารณาแผนจัดกิจกรรมที่แนบมา',
      },
    ],
  });
  const sent: string[] = [];
  const prep = new AssistantPrep({
    dataRoot,
    ai: () => ({ baseUrl: 'http://ai.invalid/v1', model: 'synthetic', token: 't' }),
    privacy: (text) => ({ action: 'pass', redactedText: text }),
    audit: () => {},
    now: () => now.value,
    fetch: (async (_url: string, init: RequestInit) => {
      sent.push(String(init.body));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"draft":"เรียน ทีมทดสอบ\\nรับทราบครับ จะพิจารณาและแจ้งกลับภายใน [เติมวันที่]\\nขอบคุณครับ"}',
              },
            },
          ],
        }),
      );
    }) as typeof fetch,
  });
  const active = new ActiveAssistant({
    dataRoot,
    google: service,
    invited: async () => true,
    audit: () => {},
    now: () => now.value,
    prep,
  });
  const email = 'alice@step.example';
  try {
    const off = await active.setEnabled('alice', email, true);
    assert.equal(off.automations?.find((a) => a.id === 'ai-prep')?.enabled, false);
    await active.sweep();
    await prep.settled();
    assert.equal(sent.length, 0, 'nothing goes to the AI until the person turns it on');

    await active.setEnabled('alice', email, true, { 'ai-prep': true });
    now.value += 31 * 60_000;
    await active.sweep();
    await prep.settled();
    assert.equal(sent.length, 1);
    const card = (await active.state('alice', email)).suggestions.find((s) => s.kind === 'email-reply');
    assert.equal(card?.aiPrepared, true);
    assert.equal(card?.status, 'needs_review');
    assert.match(card?.preparedDraft ?? '', /\[เติมวันที่\]/);
    assert.equal(card?.actions?.[0]?.label, 'ตรวจแล้วสร้างร่างใน Gmail');
    assert.match(card?.actions?.[0]?.prompt ?? '', /ถามฉันก่อนสร้าง/);
    const activity = (await active.state('alice', email)).activity ?? [];
    assert.ok(activity.some((a) => a.kind === 'check' && /พบเรื่องใหม่/.test(a.text)));
    assert.ok(
      activity.some(
        (a) => a.kind === 'prep' && a.text === 'ร่างคำตอบอีเมลไว้ให้ตรวจ: ขออนุมัติแผนจัดกิจกรรม',
      ),
    );

    await active.setEnabled('alice', email, true, { 'ai-prep': false });
    assert.equal((await prep.prepared('alice')).size, 0);
    const plain = (await active.state('alice', email)).suggestions.find((s) => s.kind === 'email-reply');
    assert.equal(plain?.aiPrepared, undefined);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('STeP dates show from three days before for everyone, hide like any card, and a deadline turns urgent the day before', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-proactive-org-'));
  const now = { value: Date.parse('2026-12-27T09:00:00+07:00') };
  const orgCalendar = new OrgCalendar(dataRoot, () => now.value);
  await orgCalendar.save({
    dates: [
      { date: '2026-12-30', title: 'วันสิ้นปี', kind: 'holiday' },
      { date: '2026-12-29', title: 'ปิดรับเบิกค่าใช้จ่ายปีงบ', kind: 'deadline', note: 'ส่งที่ฝ่ายการเงิน' },
      { date: '2027-01-15', title: 'ไกลเกินไป', kind: 'event' },
    ],
  });
  const active = new ActiveAssistant({
    dataRoot,
    invited: async () => true,
    audit: () => {},
    now: () => now.value,
    orgCalendar,
  });
  try {
    // No Google consent at all: the organization's dates still show.
    const first = await active.state('bob', 'bob@step.example');
    const org = first.suggestions.filter((s) => s.kind === 'org-date');
    assert.deepEqual(org.map((s) => s.title).sort(), ['ปิดรับเบิกค่าใช้จ่ายปีงบ', 'วันหยุด: วันสิ้นปี']);
    const deadline = org.find((s) => s.title === 'ปิดรับเบิกค่าใช้จ่ายปีงบ')!;
    // The start headline tells a day off from a deadline by this field.
    assert.deepEqual(org.map((s) => s.meta?.orgDate).sort(), ['deadline', 'holiday']);
    assert.equal(deadline.priority, 'normal');
    assert.match(deadline.summary ?? '', /อีก 2 วัน · ส่งที่ฝ่ายการเงิน/);

    now.value += DAY_MS;
    const dayBefore = await active.state('bob', 'bob@step.example');
    assert.equal(dayBefore.suggestions.find((s) => s.id === deadline.id)?.priority, 'high');

    const hidden = await active.dismiss('bob', 'bob@step.example', deadline.id);
    assert.ok(!hidden.suggestions.some((s) => s.id === deadline.id));
    assert.ok(hidden.suggestions.some((s) => s.title === 'วันหยุด: วันสิ้นปี'));

    // The admin removes a date: its card goes too.
    await orgCalendar.save({ dates: [] });
    now.value += 2 * 60_000;
    assert.equal((await active.state('bob', 'bob@step.example')).suggestions.length, 0);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('three hides of one sender offer a mute once; "ไม่ต้อง" is remembered; a meeting card turns urgent at T-15', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-proactive-learn-'));
  const now = { value: Date.parse('2026-11-30T10:15:00+07:00') };
  const messages = [1, 2, 3].map((n) => ({
    id: `news-${n}`,
    subject: `ข่าวประจำสัปดาห์ ${n}`,
    from: 'ข่าว <news@vendor.example>',
    text: 'ข่าวสังเคราะห์',
  }));
  const { service } = fakeGoogleStub({
    messages,
    events: [
      {
        id: 'meet-1',
        summary: 'ประชุมทีม',
        start: { dateTime: '2026-11-30T11:00:00+07:00' },
        end: { dateTime: '2026-11-30T12:00:00+07:00' },
        attendees: [
          { email: 'alice@step.example', self: true, responseStatus: 'accepted' },
          { email: 'x@step.example' },
        ],
      },
    ],
  });
  const active = new ActiveAssistant({
    dataRoot,
    google: service,
    invited: async () => true,
    audit: () => {},
    now: () => now.value,
  });
  const email = 'alice@step.example';
  try {
    await active.setEnabled('alice', email, true);
    await active.sweep();
    let state = await active.state('alice', email);
    const mail = state.suggestions.filter((s) => s.kind === 'email-reply');
    assert.equal(mail.length, 3);
    await active.dismiss('alice', email, mail[0].id);
    await active.dismiss('alice', email, mail[1].id);
    assert.equal((await active.state('alice', email)).muteOffer, undefined);
    state = await active.dismiss('alice', email, mail[2].id);
    assert.deepEqual(state.muteOffer, { from: 'ข่าว <news@vendor.example>', hides: 3 });
    state = await active.declineMuteOffer('alice', email, 'ข่าว <news@vendor.example>');
    assert.equal(state.muteOffer, undefined);

    // The meeting at 11:00: normal at 10:15, urgent from 10:45.
    const meetingCard = () =>
      state.suggestions.find((s) => s.events.some((e) => e.start.startsWith('2026-11-30T04:00')));
    assert.equal(meetingCard()?.priority, 'normal');
    now.value = Date.parse('2026-11-30T10:46:00+07:00');
    await active.sweep();
    state = await active.state('alice', email);
    assert.equal(meetingCard()?.priority, 'high');
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});
