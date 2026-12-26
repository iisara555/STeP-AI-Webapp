import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatePrivacyGate } from '../../harness/src/modules/privacy/index.js';
import { createEngine, serverPolicy, type Runtime } from '../src/engine.ts';
import { GoogleService } from '../src/gateway/google.ts';
import { MorningBriefService } from '../src/gateway/morning-brief.ts';
import { withGoogle } from '../src/google-tool.ts';
import { parseOrgEmailDomains, wrapOrgEmailPrivacy } from '../src/org-email-privacy.ts';
import { calendarBodyAlias } from '../src/workspace-tools.ts';

const CLIENT = 'synthetic-client.apps.googleusercontent.com';
const KEY = Buffer.alloc(32, 9);
const jwt = (claims: object) =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');

test('wrapOrgEmailPrivacy keeps official @step.cmu.ac.th emails unredacted while masking personal PII', () => {
  const gate = wrapOrgEmailPrivacy(evaluatePrivacyGate, parseOrgEmailDomains('step.cmu.ac.th'));
  const sample =
    'ติดต่อ adchanapong@step.cmu.ac.th หรือ borinya@STEP.CMU.AC.TH แต่ห้ามหลุด personal@gmail.com, student@cmu.ac.th, 081-234-5678 หรือเลขบัตร 1-2345-67890-12-3';
  const res = gate(sample);
  assert.match(res.redactedText, /adchanapong@step\.cmu\.ac\.th/);
  assert.match(res.redactedText, /borinya@STEP\.CMU\.AC\.TH/);
  assert.doesNotMatch(res.redactedText, /personal@gmail\.com/);
  assert.doesNotMatch(res.redactedText, /student@cmu\.ac\.th/);
  assert.doesNotMatch(res.redactedText, /081-234-5678/);
  assert.doesNotMatch(res.redactedText, /1-2345-67890-12-3/);
});

test('createEngine tool loop keeps @step.cmu.ac.th work emails and prompts per write for Google Workspace (ADR 0002)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-org-email-google-'));
  const files = join(dir, 'files');
  await mkdir(files, { recursive: true });

  const asks: { question: string; options: string[] }[] = [];
  const nextDecisions = ['ยืนยันดำเนินการ', 'ยกเลิก', 'ยืนยันดำเนินการ'];
  const writes: { operation: string; params?: Record<string, unknown>; body?: Record<string, unknown> }[] =
    [];

  const runtime: Runtime = async () => ({
    adapter: {
      run: async (prompt: string, _conn: unknown, context: any) => {
        if (!context.system?.includes('Tools in this Cloud Workspace')) return 'ตอบปกติ';
        const resultsCount = (prompt.match(/<tool_results>/g) || []).length;
        if (resultsCount === 0) {
          return '```step-tool\n{"tool":"reference","input":"step-teams-directory"}\n```';
        }
        if (resultsCount === 1) {
          return '```step-tool\n{"tool":"google_workspace","input":"calendar.createEvent","args":{"params":{"calendarId":"primary"},"body":{"summary":"ประชุมทีม CC","start":"2026-12-05T10:00:00+07:00","end":"2026-12-05T11:00:00+07:00","attendees":["adchanapong@step.cmu.ac.th"],"description":"วาระ: ทบทวนแผน"}}}\n```';
        }
        if (resultsCount === 2) {
          return '```step-tool\n{"tool":"google_workspace","input":"calendar.updateEvent","args":{"params":{"calendarId":"primary","eventId":"evt1"},"body":{"summary":"ประชุมเลื่อนเวลา"}}}\n```';
        }
        if (resultsCount === 3) {
          return '```step-tool\n{"tool":"google_workspace","input":"tasks.create","args":{"params":{"tasklistId":"tl1"},"body":{"title":"ติดตามงานนัดประชุม"}}}\n```';
        }
        assert.match(prompt, /GOOGLE_WRITE_CANCELLED/);
        assert.match(prompt, /evt_created/);
        assert.match(prompt, /task_created/);
        return 'สร้างนัดหมายให้ adchanapong@step.cmu.ac.th เรียบร้อยและเว้นการแก้ไขตามที่ยกเลิก';
      },
    } as any,
    context: { cwd: files, env: {} },
  });

  const engine = await createEngine({
    dataDir: dir,
    runtime,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files },
    publicSearch: async () => '',
    ask: async (_sessionId, question, options) => {
      asks.push({ question, options });
      return nextDecisions.shift() ?? 'ยกเลิก';
    },
  });
  engine.store.put('connection', 'central', {
    id: 'central',
    provider: 'compatible',
    mode: 'api',
    ready: true,
  });

  try {
    const session = engine.store.create('central', 'cc');
    await withGoogle(
      { account: 'alice@step.cmu.ac.th', services: ['calendar', 'tasks'] },
      {
        read: async () => ({ items: [] }),
        write: async (operation, params, body) => {
          writes.push({ operation, params, body });
          return { id: operation.startsWith('calendar') ? 'evt_created' : 'task_created' };
        },
      },
      () =>
        engine.work.run(
          session.id,
          'ช่วยนัดประชุมกับหัวหน้าทีม CC (adchanapong@step.cmu.ac.th)',
          '',
          true,
          undefined,
          'chat',
        ),
    );

    const done = engine.store.session(session.id);
    assert.equal(done.status, 'review');
    assert.match(done.messages.at(-1)?.text || '', /adchanapong@step\.cmu\.ac\.th/);
    assert.equal(asks.length, 3, 'Every external write must prompt individually (ADR 0002)');
    assert.match(asks[0].question, /adchanapong@step\.cmu\.ac\.th/);
    assert.equal(writes.length, 2, 'Cancelled second write must not execute');
    assert.equal(writes[0].operation, 'calendar.createEvent');
    // Google's own field name `description` reaches the tool as its `text` (web 2026-12-05).
    assert.equal(writes[0].body?.text, 'วาระ: ทบทวนแผน');
    assert.ok(!('description' in (writes[0].body ?? {})));
    assert.equal(writes[1].operation, 'tasks.create');

    // Scheduled / read-only Google IO (without write callback) must refuse external writes.
    const readOnlySession = engine.store.create('central', 'cc');
    await withGoogle(
      { account: 'alice@step.cmu.ac.th', services: ['calendar'] },
      async () => ({ items: [] }),
      () =>
        engine.work.run(readOnlySession.id, 'ลองสร้างนัด without write handler', '', true, undefined, 'chat'),
    );
    assert.equal(writes.length, 2);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('GoogleService.write executes calendar/tasks/gmail/docs writes, validates scopes, and allows MorningBrief with calendar write service', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-google-write-svc-'));
  const requests: { url: string; method: string; body?: string }[] = [];
  const grantedScopes = [
    'openid',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/tasks',
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/documents',
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/presentations',
  ].join(' ');

  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? String(init.body) : undefined;
    requests.push({ url, method, body });
    const json = (status: number, data: unknown) =>
      new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (url === 'https://oauth2.googleapis.com/token') {
      return json(200, {
        access_token: 'access-write-1',
        refresh_token: 'refresh-write-1',
        expires_in: 3600,
        scope: grantedScopes,
        id_token: jwt({ aud: CLIENT, email: 'alice@step.cmu.ac.th', email_verified: true }),
      });
    }
    if (method === 'DELETE') return new Response(null, { status: 204 });
    return json(200, { id: 'ok-1', items: [] });
  }) as typeof fetch;

  const service = new GoogleService({
    dataRoot: dir,
    clientId: CLIENT,
    clientSecret: 'synthetic-secret',
    redirectUri: 'https://example.test/api/google/callback',
    tokenKey: KEY,
    audit: () => {},
    fetch: fetcher,
  });

  try {
    // 1. Connect read-only first and ensure writes are blocked cleanly.
    const ro = await service.begin('u1', 'alice@step.cmu.ac.th', ['calendar-read']);
    const roState = new URL(ro.url).searchParams.get('state')!;
    await service.callback(new URLSearchParams({ state: roState, code: 'c1' }));
    await assert.rejects(
      () =>
        service.write('u1', {
          operation: 'calendar.createEvent',
          params: { calendarId: 'primary' },
          body: {
            summary: 'ไม่ได้รับสิทธิ์เขียน',
            start: '2026-12-05T10:00:00+07:00',
            end: '2026-12-05T11:00:00+07:00',
          },
        }),
      /GOOGLE_SCOPE_MISSING/,
    );

    // 2. Connect with full write services.
    const rw = await service.begin('u1', 'alice@step.cmu.ac.th', [
      'calendar',
      'tasks',
      'gmail-draft',
      'drive',
    ]);
    const rwState = new URL(rw.url).searchParams.get('state')!;
    await service.callback(new URLSearchParams({ state: rwState, code: 'c2' }));

    // MorningBrief works with 'calendar' & 'tasks' (broader than *-read).
    const brief = new MorningBriefService({ dataRoot: dir, google: service, audit: () => {} });
    const briefState = await brief.run('u1', false);
    assert.equal(briefState.available, true);
    assert.equal(briefState.tasks, true);

    await service.write('u1', {
      operation: 'calendar.createEvent',
      params: { calendarId: 'primary' },
      body: {
        summary: 'นัดประชุม STeP',
        start: '2026-12-05T09:00:00+07:00',
        end: '2026-12-05T10:00:00+07:00',
        attendees: ['adchanapong@step.cmu.ac.th'],
      },
    });
    const createdCall = requests.at(-1)!;
    assert.equal(createdCall.method, 'POST');
    assert.match(createdCall.url, /\/calendar\/v3\/calendars\/primary\/events\?sendUpdates=all$/);
    assert.match(createdCall.body || '', /adchanapong@step\.cmu\.ac\.th/);

    await service.write('u1', {
      operation: 'calendar.updateEvent',
      params: { calendarId: 'primary', eventId: 'evt123' },
      body: { summary: 'แก้ไขหัวข้อ', start: '2026-12-05T13:00:00+07:00', end: '2026-12-05T14:00:00+07:00' },
    });
    assert.equal(requests.at(-1)!.method, 'PATCH');
    assert.match(requests.at(-1)!.url, /\/events\/evt123\?sendUpdates=all$/);

    const delRes = await service.write('u1', {
      operation: 'calendar.deleteEvent',
      params: { calendarId: 'primary', eventId: 'evt123' },
    });
    assert.deepEqual(delRes, { ok: true });
    assert.equal(requests.at(-1)!.method, 'DELETE');

    await service.write('u1', {
      operation: 'tasks.update',
      params: { tasklistId: 'tl1', taskId: 'tk1' },
      body: { title: 'อัปเดตงาน', status: 'completed' },
    });
    assert.equal(requests.at(-1)!.method, 'PATCH');
    assert.match(requests.at(-1)!.url, /\/lists\/tl1\/tasks\/tk1$/);

    await service.write('u1', {
      operation: 'gmail.draft',
      body: { to: ['adchanapong@step.cmu.ac.th'], subject: 'นัดหมาย', text: 'รายละเอียดนัดประชุม' },
    });
    assert.equal(requests.at(-1)!.method, 'POST');
    assert.match(requests.at(-1)!.url, /\/gmail\/v1\/users\/me\/drafts$/);

    await service.write('u1', {
      operation: 'docs.create',
      body: { title: 'สรุปประชุม' },
    });
    assert.equal(requests.at(-1)!.method, 'POST');
    assert.match(requests.at(-1)!.url, /docs\.googleapis\.com\/v1\/documents$/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('calendarBodyAlias renames description to text for calendar create/update only', () => {
  assert.deepEqual(calendarBodyAlias('calendar.createEvent', { summary: 'ก', description: 'ข' }), {
    summary: 'ก',
    text: 'ข',
  });
  assert.deepEqual(calendarBodyAlias('calendar.updateEvent', { description: 'ข' }), { text: 'ข' });
  // An explicit text wins; other operations are untouched and still fail their own validation.
  assert.deepEqual(calendarBodyAlias('calendar.createEvent', { text: 'ก', description: 'ข' }), {
    text: 'ก',
    description: 'ข',
  });
  assert.deepEqual(calendarBodyAlias('tasks.create', { description: 'ข' }), { description: 'ข' });
  assert.equal(calendarBodyAlias('calendar.createEvent', undefined), undefined);
});

test('respondToInvite changes only the person’s own attendee entry and tells the organizer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-google-rsvp-'));
  const requests: { url: string; method: string; body?: string }[] = [];
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    requests.push({ url, method, ...(init?.body ? { body: String(init.body) } : {}) });
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url === 'https://oauth2.googleapis.com/token')
      return json({
        access_token: 'access-rsvp',
        refresh_token: 'refresh-rsvp',
        expires_in: 3600,
        scope: [
          'openid',
          'https://www.googleapis.com/auth/userinfo.email',
          'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
          'https://www.googleapis.com/auth/calendar.events',
        ].join(' '),
        id_token: jwt({ aud: CLIENT, email: 'alice@step.cmu.ac.th', email_verified: true }),
      });
    if (method === 'GET')
      return json({
        status: 'confirmed',
        attendees: [
          { email: 'organizer@step.cmu.ac.th', organizer: true, responseStatus: 'accepted' },
          { email: 'alice@step.cmu.ac.th', self: true, responseStatus: 'needsAction', comment: 'x' },
          { email: 'bob@step.cmu.ac.th', responseStatus: 'tentative' },
        ],
      });
    return json({ id: 'evt1' });
  }) as typeof fetch;
  const service = new GoogleService({
    dataRoot: dir,
    clientId: CLIENT,
    clientSecret: 'synthetic-secret',
    redirectUri: 'https://example.test/api/google/callback',
    tokenKey: KEY,
    audit: () => {},
    fetch: fetcher,
  });
  try {
    const begin = await service.begin('u1', 'alice@step.cmu.ac.th', ['calendar']);
    await service.callback(
      new URLSearchParams({ state: new URL(begin.url).searchParams.get('state')!, code: 'c' }),
    );
    await assert.rejects(service.respondToInvite('u1', '../x', 'accepted'), /INVALID_INPUT/);
    await service.respondToInvite('u1', 'evt1', 'accepted');
    const patch = requests.at(-1)!;
    assert.equal(patch.method, 'PATCH');
    assert.match(patch.url, /\/calendars\/primary\/events\/evt1\?sendUpdates=all/);
    assert.deepEqual(JSON.parse(patch.body!), {
      attendees: [
        { email: 'organizer@step.cmu.ac.th', organizer: true, responseStatus: 'accepted' },
        { email: 'alice@step.cmu.ac.th', self: true, responseStatus: 'accepted', comment: 'x' },
        { email: 'bob@step.cmu.ac.th', responseStatus: 'tentative' },
      ],
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
