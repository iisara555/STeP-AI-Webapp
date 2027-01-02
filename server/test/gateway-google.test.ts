import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { ActiveAssistant } from '../src/gateway/active-assistant.ts';
import { GoogleService, type CloudGoogleService } from '../src/gateway/google.ts';
import { GatewayError } from '../src/gateway/runs.ts';
import { createGateway } from '../src/gateway/http.ts';
import { MorningBriefService } from '../src/gateway/morning-brief.ts';
import { RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { RunStore } from '../src/gateway/run-store.ts';
import { heldDriver } from './support/held-driver.ts';

const CLIENT = 'synthetic-client.apps.googleusercontent.com';
const REFRESH = 'synthetic-refresh-token-never-real';
const KEY = Buffer.alloc(32, 7);
const jwt = (claims: object) =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');

/** Google, as far as the Gateway talks to it: token, revoke, Calendar and Tasks. All synthetic. */
function fakeGoogle(
  options: {
    email?: string;
    scope?: string;
    events?: unknown[];
    eventPages?: (query: URLSearchParams) => unknown;
  } = {},
) {
  const calls: { url: string; body?: string; authorization?: string }[] = [];
  const revoked: string[] = [];
  let refreshFails = false;
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? String(init.body) : undefined;
    const authorization = new Headers(init?.headers).get('authorization') ?? undefined;
    calls.push({ url, body, authorization });
    if (url === 'https://oauth2.googleapis.com/revoke') {
      revoked.push(new URLSearchParams(body).get('token') ?? '');
      return json(200, {});
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(body);
      if (form.get('grant_type') === 'refresh_token')
        return refreshFails
          ? json(400, { error: 'invalid_grant' })
          : json(200, { access_token: 'access-2', expires_in: 3600 });
      return json(200, {
        access_token: 'access-1',
        refresh_token: REFRESH,
        expires_in: 3600,
        scope:
          options.scope ??
          'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/tasks.readonly',
        id_token: jwt({
          aud: CLIENT,
          email: options.email ?? 'alice@step.example',
          email_verified: true,
        }),
      });
    }
    if (init?.method === 'POST' && url.startsWith('https://www.googleapis.com/calendar/v3/calendars/'))
      return json(200, { id: 'event_demo_1', htmlLink: 'https://calendar.example/event_demo_1' });
    if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events'))
      return json(200, options.eventPages?.(new URL(url).searchParams) ?? { items: options.events ?? [] });
    if (url.startsWith('https://tasks.googleapis.com/tasks/v1/users/@me/lists'))
      return json(200, { items: [{ id: 'list1', title: 'งานของฉัน' }] });
    if (url.startsWith('https://tasks.googleapis.com/tasks/v1/lists/list1/tasks'))
      return json(200, { items: [{ title: 'ส่งรายงาน (สังเคราะห์)', due: '2026-11-30T00:00:00.000Z' }] });
    return json(404, {});
  }) as typeof fetch;
  return {
    fetcher,
    calls,
    revoked,
    failRefresh() {
      refreshFails = true;
    },
  };
}

async function setup(google = fakeGoogle(), now = { value: Date.UTC(2026, 10, 30, 2, 30) }) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-google-'));
  const audit: AuditEntry[] = [];
  const service = new GoogleService({
    dataRoot,
    clientId: CLIENT,
    clientSecret: 'synthetic-secret',
    redirectUri: 'https://app.example/gateway/api/google/callback',
    tokenKey: KEY,
    audit: (entry) => audit.push(entry),
    fetch: google.fetcher,
    now: () => now.value,
  });
  const brief = new MorningBriefService({
    dataRoot,
    google: service,
    audit: (e) => audit.push(e),
    now: () => now.value,
  });
  return { dataRoot, service, brief, audit, google, now };
}

/** Connects alice as Google would after she agrees, returning the state from the consent URL. */
async function connect(
  service: GoogleService,
  services: readonly CloudGoogleService[] = ['calendar-read', 'tasks-read'],
) {
  const { url } = service.begin('alice', 'alice@step.example', [...services]);
  const state = new URL(url).searchParams.get('state')!;
  await service.callback(new URLSearchParams({ state, code: 'synthetic-code' }));
  return url;
}

test('Active checks this week without a client, catches conflicts across pages, and keeps choices on restart', async () => {
  const event = (id: string, from: string, to: string, extra = {}) => ({
    id,
    summary: `นัดทดสอบ ${id}`,
    description: 'synthetic calendar notes that must never be saved',
    start: { dateTime: `2026-12-01T${from}:00+07:00` },
    end: { dateTime: `2026-12-01T${to}:00+07:00` },
    ...extra,
  });
  const { dataRoot, service, google, now, audit } = await setup(
    fakeGoogle({
      eventPages: (query) =>
        query.get('pageToken')
          ? {
              items: [
                event('b', '10:30', '11:30', { attendees: [{ self: true, responseStatus: 'needsAction' }] }),
                event('touching', '11:30', '12:00'),
                event('transparent', '10:00', '11:30', { transparency: 'transparent' }),
                event('declined', '10:00', '11:30', {
                  attendees: [{ self: true, responseStatus: 'declined' }],
                }),
              ],
            }
          : { items: [event('a', '10:00', '11:00')], nextPageToken: 'page-2' },
    }),
    { value: Date.parse('2026-11-30T08:29:00+07:00') },
  );
  let invited = true;
  const options = {
    dataRoot,
    google: service,
    now: () => now.value,
    invited: async () => invited,
    audit: (e: AuditEntry) => audit.push(e),
  };
  const email = 'alice@step.example';
  const active = new ActiveAssistant(options);
  const calendarReads = () => google.calls.filter((call) => call.url.includes('/primary/events'));
  try {
    await connect(service);
    assert.equal((await active.state('alice', email)).enabled, false);
    await active.setEnabled('alice', email, true);
    await active.sweep();
    assert.equal(calendarReads().length, 0);
    now.value += 60_000;
    await Promise.all([active.sweep(), active.sweep()]);
    assert.deepEqual(
      calendarReads().map(({ url }) => new URL(url).searchParams.get('pageToken')),
      ['', 'page-2'],
    );
    const range = new URL(calendarReads()[0].url).searchParams;
    assert.match(range.get('fields')!, /nextPageToken/);
    assert.doesNotMatch(range.get('fields')!, /description|location/);
    assert.equal(range.get('timeMax'), '2026-12-07T01:30:00.000Z');
    assert.equal(range.get('singleEvents'), 'true');
    const [conflict, invitation] = (await active.state('alice', email)).suggestions;
    assert.equal(conflict.kind, 'overlap');
    assert.deepEqual(
      conflict.events.map((e) => e.title),
      ['นัดทดสอบ a', 'นัดทดสอบ b'],
    );
    assert.equal(invitation.kind, 'invitation');
    const restarted = new ActiveAssistant(options);
    await restarted.sweep();
    assert.equal(calendarReads().length, 2);
    assert.equal((await restarted.state('alice', email)).lastCheck?.outcome, 'complete');
    assert.deepEqual(await restarted.state('bob', 'bob@step.example'), {
      available: false,
      enabled: false,
      lastCheck: null,
      suggestions: [],
    });
    await restarted.dismiss('alice', email, conflict.id);
    assert.deepEqual((await active.state('alice', email)).suggestions, [invitation]);
    const file = await readFile(join(dataRoot, 'users', 'alice', 'active-assistant.json'), 'utf8');
    assert.doesNotMatch(file, /synthetic calendar notes|responseStatus|access-1|synthetic-refresh/);
    await service.control('alice', 'paused');
    await service.control('alice', 'ready');
    assert.equal((await active.state('alice', email)).enabled, false);
    await active.sweep();
    assert.equal(calendarReads().length, 2);
    await active.setEnabled('alice', email, true);
    invited = false;
    await active.sweep();
    invited = true;
    assert.equal((await active.state('alice', email)).enabled, false);
    assert.equal(calendarReads().length, 2);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('Active reports partial pagination and discards results if paused during a read', async () => {
  const { dataRoot } = await setup();
  const now = Date.parse('2026-11-30T08:31:00+07:00');
  let reads = 0;
  let stop: (() => Promise<unknown>) | undefined;
  const email = 'alice@step.example';
  const active = new ActiveAssistant({
    dataRoot,
    now: () => now,
    invited: async () => true,
    audit: () => {},
    google: {
      connection: async () => ({
        services: ['calendar-read'],
        email,
        connectedAt: 'grant',
        activeReadGeneration: 'grant',
      }),
      async read() {
        reads++;
        await stop?.();
        return { items: [], nextPageToken: 'same-token' };
      },
    },
  });
  try {
    await active.setEnabled('alice', email, true);
    await active.sweep();
    assert.equal(reads, 2);
    assert.equal((await active.state('alice', email)).lastCheck?.outcome, 'partial');
    await active.setEnabled('alice', email, false);
    await active.setEnabled('alice', email, true);
    stop = () => active.setEnabled('alice', email, false);
    await active.sweep();
    assert.equal(reads, 3);
    assert.deepEqual(await active.state('alice', email), {
      available: true,
      enabled: false,
      lastCheck: null,
      suggestions: [],
    });
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('connecting asks Google for read-only scopes with PKCE, and keeps the grant encrypted in the person’s file', async () => {
  const { dataRoot, service, google, audit } = await setup();
  try {
    const url = new URL(await connect(service));
    assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    const scope = url.searchParams.get('scope')!.split(' ');
    assert.deepEqual(scope, [
      'openid',
      'email',
      'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      'https://www.googleapis.com/auth/calendar.events.readonly',
      'https://www.googleapis.com/auth/tasks.readonly',
    ]);
    assert.ok(
      scope.every((s) => !/compose|send|modify|\/calendar$|\/drive$|\/tasks$/.test(s)),
      'nothing that writes',
    );
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('login_hint'), 'alice@step.example');
    const exchange = new URLSearchParams(google.calls.find((c) => c.url.endsWith('/token'))!.body);
    assert.equal(exchange.get('client_secret'), 'synthetic-secret');
    assert.ok(exchange.get('code_verifier')!.length >= 43);

    assert.deepEqual(await service.state('alice'), {
      status: 'ready',
      services: ['calendar-read', 'tasks-read'],
      email: 'alice@step.example',
    });
    const file = join(dataRoot, 'users', 'alice', 'google.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const raw = await readFile(file, 'utf8');
    assert.ok(!raw.includes(REFRESH) && !raw.includes('access-1'), 'no token in clear');
    assert.ok(!JSON.stringify(audit).includes(REFRESH));
    assert.deepEqual(await service.state('bob'), { status: 'none', services: [] });

    // A state is good once.
    const state = new URL(url).searchParams.get('state')!;
    await assert.rejects(service.callback(new URLSearchParams({ state, code: 'again' })), {
      code: 'GOOGLE_LOGIN_FAILED',
    });
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('another Google account than the signed-in one is refused and its grant revoked', async () => {
  const { dataRoot, service, google } = await setup(fakeGoogle({ email: 'someone@elsewhere.example' }));
  try {
    await assert.rejects(connect(service), { code: 'GOOGLE_ACCOUNT_MISMATCH' });
    assert.deepEqual(google.revoked, [REFRESH]);
    assert.equal((await service.state('alice')).status, 'none');
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('reads are Desktop’s read operations of granted services only; pause, expired grant and disconnect', async () => {
  const { dataRoot, service, google } = await setup();
  try {
    await assert.rejects(service.read('alice', { operation: 'tasks.lists', params: {} }), {
      code: 'GOOGLE_NOT_CONNECTED',
    });
    await connect(service);
    const lists = (await service.read('alice', { operation: 'tasks.lists', params: {} })) as {
      items: unknown[];
    };
    assert.equal(lists.items.length, 1);
    assert.equal(google.calls.at(-1)!.authorization, 'Bearer access-1');
    await assert.rejects(service.read('alice', { operation: 'gmail.list', params: {} }), {
      code: 'GOOGLE_SCOPE_MISSING',
    });
    await assert.rejects(service.read('alice', { operation: 'gmail.send', body: {} } as never), {
      code: 'GOOGLE_OPERATION_UNSUPPORTED',
    });
    await assert.rejects(service.read('alice', { operation: 'tasks.list', params: { tasklistId: '../x' } }), {
      code: 'INVALID_GOOGLE_INPUT',
    });

    await service.control('alice', 'paused');
    await assert.rejects(service.read('alice', { operation: 'tasks.lists', params: {} }), {
      code: 'GOOGLE_PAUSED',
    });
    await service.control('alice', 'ready');

    // A new process has no access token; the refresh token is refused at Google: connect again.
    const again = new GoogleService({
      dataRoot,
      clientId: CLIENT,
      clientSecret: 'synthetic-secret',
      redirectUri: 'https://app.example/gateway/api/google/callback',
      tokenKey: KEY,
      audit: () => {},
      fetch: google.fetcher,
    });
    google.failRefresh();
    await assert.rejects(again.read('alice', { operation: 'tasks.lists', params: {} }), {
      code: 'GOOGLE_REAUTH_REQUIRED',
    });
    assert.equal((await again.state('alice')).status, 'reauth_required');

    await again.control('alice', 'disconnect');
    assert.deepEqual(google.revoked, [REFRESH]);
    assert.equal((await again.state('alice')).status, 'none');
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('สรุปเช้านี้ reads today’s Calendar and Tasks after the OK and summarizes them as Desktop does', async () => {
  const events = [
    {
      summary: 'ประชุมทีม (สังเคราะห์)',
      start: { dateTime: '2026-11-30T10:00:00+07:00' },
      end: { dateTime: '2026-11-30T11:00:00+07:00' },
      hangoutLink: 'https://meet.google.com/abc-defg-hij',
    },
    {
      summary: 'นัดซ้อน (สังเคราะห์)',
      start: { dateTime: '2026-11-30T10:30:00+07:00' },
      end: { dateTime: '2026-11-30T11:30:00+07:00' },
    },
  ];
  // 08:30 in Thailand: before the default 09:00 the card is not due yet.
  const now = { value: Date.UTC(2026, 10, 30, 1, 30) };
  const { dataRoot, service, brief, audit } = await setup(fakeGoogle({ events }), now);
  try {
    assert.equal((await brief.state('alice')).available, false);
    await connect(service);
    let state = await brief.state('alice');
    assert.deepEqual([state.available, state.due, state.tasks, state.time], [true, false, true, '09:00']);
    now.value = Date.UTC(2026, 10, 30, 2, 5);
    state = await brief.state('alice');
    assert.equal(state.due, true);
    assert.equal(state.brief, undefined, 'nothing is read before the OK');

    state = await brief.run('alice', true);
    assert.equal(state.brief!.date, '2026-11-30');
    assert.deepEqual(
      state.brief!.events.map((e) => [e.title, e.conflict]),
      [
        ['ประชุมทีม (สังเคราะห์)', true],
        ['นัดซ้อน (สังเคราะห์)', true],
      ],
    );
    assert.equal(state.brief!.events[0].meet, 'https://meet.google.com/abc-defg-hij');
    assert.deepEqual(
      state.brief!.dueToday.map((t) => t.title),
      ['ส่งรายงาน (สังเคราะห์)'],
    );
    assert.equal(state.remembered, true);
    assert.ok(!JSON.stringify(audit).includes('ประชุม'), 'the audit never holds what was read');

    state = await brief.dismiss('alice');
    assert.deepEqual([state.due, state.brief], [false, undefined]);
    state = await brief.settings('alice', { time: '07:30', remembered: false });
    assert.deepEqual([state.time, state.remembered], ['07:30', false]);
    await assert.rejects(brief.run('bob', false), { code: 'GOOGLE_NOT_CONNECTED' });
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('the Google routes: connect URL, Google’s redirect back to the app, state and brief', async () => {
  const { dataRoot, service, brief } = await setup();
  const people: Record<string, Identity> = {
    alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  };
  const authenticate: Authenticator = async (h) => people[h?.replace(/^Bearer /, '') ?? ''] ?? null;
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const audit = () => {};
  const server = createGateway({
    manager,
    runs: new RunService(manager, audit),
    authenticate,
    audit,
    origin: 'https://app.example',
    google: service,
    morningBrief: brief,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { authorization: 'Bearer alice', 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  try {
    assert.deepEqual(await (await call('GET', '/api/google')).json(), {
      configured: true,
      status: 'none',
      services: [],
    });
    assert.equal((await call('POST', '/api/google/connect', { services: ['chat'] })).status, 400);
    const { url } = await (await call('POST', '/api/google/connect', { services: ['calendar-read'] })).json();
    const state = new URL(url).searchParams.get('state')!;

    // Google's redirect carries no credential; the browser lands back on the app's Google settings.
    const back = await fetch(`${base}/api/google/callback?state=${state}&code=synthetic`, {
      redirect: 'manual',
    });
    assert.equal(back.status, 303);
    assert.equal(back.headers.get('location'), 'https://app.example/settings?tab=google&google=connected');
    const bad = await fetch(`${base}/api/google/callback?state=forged&code=x`, { redirect: 'manual' });
    assert.equal(
      bad.headers.get('location'),
      'https://app.example/settings?tab=google&google=GOOGLE_LOGIN_FAILED',
    );

    assert.equal((await (await call('GET', '/api/google')).json()).status, 'ready');
    assert.equal((await (await call('POST', '/api/brief/run', {})).json()).brief.date, '2026-11-30');
    // Form answers need the permission that makes forms, and only a Google Forms link is looked at.
    const answers = (link: string) => call('POST', '/api/google/form-answers', { link });
    const form = await answers('https://docs.google.com/forms/d/e/synthetic/viewform');
    assert.deepEqual([form.status, (await form.json()).code], [409, 'GOOGLE_SCOPE_MISSING']);
    assert.equal((await answers('https://example.org/forms/d/e/synthetic/viewform')).status, 400);
    assert.equal((await call('PUT', '/api/brief', { time: '9am' })).status, 400);
    assert.equal((await call('PUT', '/api/google', { state: 'disconnect' })).status, 200);
    assert.equal((await call('POST', '/api/brief/run', {})).status, 409);
    assert.equal((await fetch(base + '/api/brief')).status, 401);
  } finally {
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('interactive runs use the owner’s saved scopes on demand and respect a paused connection', async () => {
  const { dataRoot, service, audit, google } = await setup();
  const people: Record<string, Identity> = {
    alice: { userId: 'alice', email: 'alice@step.example', admin: false },
    bob: { userId: 'bob', email: 'bob@step.example', admin: false },
  };
  const authenticate: Authenticator = async (h) => people[h?.replace(/^Bearer /, '') ?? ''] ?? null;
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const runs = new RunService(manager, (e) => audit.push(e));
  const server = createGateway({ manager, runs, authenticate, audit: (e) => audit.push(e), google: service });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const events = {
    calendarId: 'primary',
    timeMin: '2026-11-30T00:00:00+07:00',
    timeMax: '2026-11-30T23:59:59+07:00',
  };
  try {
    const ws = await (await call('alice', 'POST', '/api/workspaces', { name: 'งาน' })).json();
    // Not connected yet: asking for Google is refused before any run starts.
    assert.equal(
      (await call('alice', 'POST', `/api/workspaces/${ws.id}/runs`, { text: 'นัดวันนี้', useGoogle: true }))
        .status,
      409,
    );
    await connect(service, ['calendar-read']);

    const beforeAsk = google.calls.length;
    const allowed = await (
      await call('alice', 'POST', `/api/workspaces/${ws.id}/runs`, { text: 'วันนี้มีประชุมไหม' })
    ).json();
    while (runtime.asks.length < 1) await new Promise((done) => setTimeout(done, 5));
    assert.deepEqual(runtime.asks.at(-1)!.google, {
      account: 'alice@step.example',
      services: ['calendar-read'],
    });
    assert.equal(google.calls.length, beforeAsk, 'starting a run does not fetch Google data');
    const read = (sessionId: string, operation = 'calendar.events', params: unknown = events) =>
      runtime.host('googleRead', { sessionId, operation, params });
    assert.deepEqual(await read(allowed.sessionId), { items: [] });
    await assert.rejects(read(allowed.sessionId, 'gmail.list', {}), { code: 'GOOGLE_SCOPE_MISSING' });
    await assert.rejects(read(allowed.sessionId, 'calendar.createEvent', {}), {
      code: 'GOOGLE_OPERATION_UNSUPPORTED',
    });
    await assert.rejects(runtime.host('readFile', { path: '/etc/passwd' }), { code: 'TOOL_UNAVAILABLE' });
    await service.control('alice', 'paused');
    await assert.rejects(read(allowed.sessionId), { code: 'GOOGLE_PAUSED' });
    runtime.answer(allowed.sessionId, 'วันนี้ไม่มีนัด');
    // Wait for the run to finish, not for a fixed time: CI machines can be slower.
    while (runs.googleRun('alice', ws.id, allowed.sessionId))
      await new Promise((done) => setTimeout(done, 5));
    // Reads are tied to a running conversation.
    await assert.rejects(read(allowed.sessionId), { code: 'GOOGLE_NOT_ALLOWED' });

    // Ordinary chat still starts while the connection is paused.
    const plain = await (
      await call('alice', 'POST', `/api/workspaces/${ws.id}/runs`, {
        text: 'ทั่วไป',
        sessionId: allowed.sessionId,
      })
    ).json();
    while (runtime.asks.length < 2) await new Promise((done) => setTimeout(done, 5));
    assert.equal(runtime.asks.at(-1)!.google, undefined);
    await assert.rejects(read(plain.sessionId), { code: 'GOOGLE_NOT_ALLOWED' });
    runtime.answer(plain.sessionId, 'ตอบ');

    const reads = audit.filter((e) => e.action === 'google.read');
    assert.deepEqual(
      reads.map((e) => [e.outcome, e.code]),
      [
        ['read', undefined],
        ['failed', 'GOOGLE_SCOPE_MISSING'],
        ['failed', 'GOOGLE_OPERATION_UNSUPPORTED'],
        ['failed', 'GOOGLE_PAUSED'],
      ],
    );
    assert.ok(!JSON.stringify(audit).includes('primary'), 'no read details in the audit');
  } finally {
    server.closeAllConnections();
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('a Gmail message reaches the run as its decoded text, as on Desktop', async () => {
  const body = Buffer.from('สวัสดีครับ (สังเคราะห์)').toString('base64url');
  const google = fakeGoogle({
    scope:
      'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly',
  });
  const base = google.fetcher;
  google.fetcher = (async (input: string | URL, init?: RequestInit) =>
    String(input).startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/m1')
      ? new Response(
          JSON.stringify({
            id: 'm1',
            payload: {
              mimeType: 'text/plain',
              headers: [{ name: 'Subject', value: 'นัดประชุม' }],
              body: { data: body, size: 40 },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      : base(input, init)) as typeof fetch;
  const { dataRoot, service } = await setup(google);
  try {
    await connect(service, ['gmail-read']);
    const message = JSON.stringify(
      await service.read('alice', { operation: 'gmail.get', params: { messageId: 'm1' } }),
    );
    assert.match(message, /สวัสดีครับ \(สังเคราะห์\)/);
    assert.ok(!message.includes(body), 'no raw MIME data');
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('without Google configured the page says so', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-google-none-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}),
    authenticate: async () => ({ userId: 'alice', email: 'alice@step.example', admin: false }),
    audit: () => {},
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await (await fetch(base + '/api/google')).json()).configured, false);
    assert.equal((await fetch(base + '/api/brief')).status, 404);
    assert.equal((await fetch(base + '/api/assistant')).status, 404);
  } finally {
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('the Desktop audience is accepted only on Active assistant routes and shares the web account state', async () => {
  const { dataRoot, service, audit, now } = await setup();
  const identity = { userId: 'alice', email: 'alice@step.example', admin: false };
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const origin = 'https://app.example';
  const assistant = new ActiveAssistant({
    dataRoot,
    google: service,
    invited: async () => true,
    audit: (e) => audit.push(e),
    now: () => now.value,
  });
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}),
    assistant,
    authenticate: async (header) => (header === 'Bearer web' ? identity : null),
    authenticateAssistantDesktop: async (header) => (header === 'Bearer desktop' ? identity : null),
    origin,
    audit: () => {},
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await connect(service);
    const enabled = await fetch(base + '/api/assistant', {
      method: 'PUT',
      headers: { authorization: 'Bearer desktop', 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(enabled.status, 200);
    const fromWeb = await fetch(base + '/api/assistant', {
      headers: { authorization: 'Bearer web', origin },
    });
    assert.equal((await fromWeb.json()).enabled, true);
    assert.equal(
      (await fetch(base + '/api/assistant', { headers: { authorization: 'Bearer desktop', origin } })).status,
      401,
    );
    assert.equal(
      (await fetch(base + '/api/workspaces', { headers: { authorization: 'Bearer desktop' } })).status,
      401,
    );
  } finally {
    server.closeAllConnections();
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('a confirmed Calendar write from a run reaches Google; scheduled and finished runs cannot write', async () => {
  const scope =
    'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events';
  const { dataRoot, service, audit, google } = await setup(fakeGoogle({ scope }));
  const people: Record<string, Identity> = {
    alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  };
  const authenticate: Authenticator = async (h) => people[h?.replace(/^Bearer /, '') ?? ''] ?? null;
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const runs = new RunService(manager, (e) => audit.push(e));
  const server = createGateway({ manager, runs, authenticate, audit: (e) => audit.push(e), google: service });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const event = {
    operation: 'calendar.createEvent',
    params: { calendarId: 'calendar@step.example' },
    body: {
      summary: '(TA TB) แผนงานสังเคราะห์',
      start: '2026-12-08T14:00:00+07:00',
      end: '2026-12-08T15:00:00+07:00',
      attendees: ['ta@step.example'],
    },
  };
  try {
    await connect(service, ['calendar']);
    const ws = await (await call('alice', 'POST', '/api/workspaces', { name: 'งาน' })).json();
    const run = await (
      await call('alice', 'POST', `/api/workspaces/${ws.id}/runs`, { text: 'ลงปฏิทินองค์กรให้หน่อย' })
    ).json();
    while (runtime.asks.length < 1) await new Promise((done) => setTimeout(done, 5));
    const write = (sessionId: string, request: Record<string, unknown> = event) =>
      runtime.host('googleWrite', { sessionId, ...request });

    // SEC-001: Gateway enforces human confirmation before executing any external Google write.
    const pendingWrite = write(run.sessionId);
    let questions: { id: string; sessionId: string; question: string; options: string[] }[] = [];
    for (let i = 0; i < 40 && questions.length === 0; i++) {
      questions = await (await call('alice', 'GET', `/api/workspaces/${ws.id}/questions`)).json();
      if (!questions.length) await new Promise((done) => setTimeout(done, 5));
    }
    assert.equal(questions.length, 1);
    assert.match(questions[0].question, /แผนงานสังเคราะห์/);
    assert.match(questions[0].question, /ta@step\.example/);
    const confirmRes = await call('alice', 'POST', `/api/workspaces/${ws.id}/questions/${questions[0].id}`, {
      sessionId: run.sessionId,
      answer: 'ยืนยันดำเนินการ',
    });
    assert.equal(confirmRes.status, 200);
    assert.deepEqual(await pendingWrite, {
      id: 'event_demo_1',
      htmlLink: 'https://calendar.example/event_demo_1',
    });
    const posted = google.calls.find((c) => c.url.includes('/calendars/calendar%40step.example/events'));
    assert.ok(posted?.url.endsWith('?sendUpdates=all'));
    assert.equal(JSON.parse(posted!.body!).summary, '(TA TB) แผนงานสังเคราะห์');
    // A read operation sent as a write is refused.
    await assert.rejects(
      write(run.sessionId, {
        operation: 'calendar.events',
        params: {
          calendarId: 'primary',
          timeMin: '2026-12-08T00:00:00+07:00',
          timeMax: '2026-12-09T00:00:00+07:00',
        },
      }),
      { code: 'GOOGLE_OPERATION_UNSUPPORTED' },
    );
    runtime.answer(run.sessionId, 'ลงนัดแล้ว');
    while (runs.googleRun('alice', ws.id, run.sessionId)) await new Promise((done) => setTimeout(done, 5));
    // Writes are tied to a running conversation.
    await assert.rejects(write(run.sessionId), { code: 'GOOGLE_NOT_ALLOWED' });

    // Continuing a previous plan is read-only externally, even with a previously connected write scope.
    const continuation = await runs.start('alice', ws.id, {
      text: 'ทำต่อตามแผน',
      sessionId: run.sessionId,
      google: { account: 'alice@step.example', services: ['calendar'] },
      continuePlan: true,
    });
    assert.ok(runs.googleRun('alice', ws.id, continuation.sessionId));
    await assert.rejects(write(continuation.sessionId), { code: 'GOOGLE_NOT_ALLOWED' });
    runtime.answer(continuation.sessionId, 'ตรวจข้อมูลแล้ว');
    while (runs.googleRun('alice', ws.id, continuation.sessionId))
      await new Promise((done) => setTimeout(done, 5));

    // A scheduled run may read but never write: nobody is there to confirm.
    const scheduled = await runs.start('alice', ws.id, {
      text: 'สรุปนัดเช้านี้',
      google: { account: 'alice@step.example', services: ['calendar'] },
      scheduled: { title: 'สรุปนัดเช้านี้' },
    });
    assert.ok(runs.googleRun('alice', ws.id, scheduled.sessionId));
    await assert.rejects(write(scheduled.sessionId), { code: 'GOOGLE_NOT_ALLOWED' });

    assert.deepEqual(
      audit.filter((e) => e.action === 'google.write').map((e) => [e.outcome, e.code]),
      [
        ['written', undefined],
        ['failed', 'GOOGLE_OPERATION_UNSUPPORTED'],
      ],
    );
    assert.ok(!JSON.stringify(audit).includes('แผนงานสังเคราะห์'), 'no event details in the audit');
  } finally {
    server.closeAllConnections();
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('Active scans Calendar + Gmail + Tasks for brief and prepared suggestions, supports runNow, toggles, partial failures, and dismiss', async () => {
  const { dataRoot, service, audit } = await setup({
    fetcher: (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url === 'https://oauth2.googleapis.com/token') {
        return json(200, {
          access_token: 'access-1',
          refresh_token: REFRESH,
          expires_in: 3600,
          scope:
            'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/tasks.readonly',
          id_token: jwt({ aud: CLIENT, email: 'alice@step.example', email_verified: true }),
        });
      }
      if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events/m1?')) {
        return json(200, {
          id: 'm1',
          summary: 'ประชุมติดตามงาน STeP',
          description: '<p>วาระ จัดกิจกรรม</p>ตัดสินใจเลือกรอบ<br>เตรียมรายชื่อ<br>https://invalid.example',
          location: 'ห้อง 2',
          organizer: { email: 'private@example.test' },
          start: { dateTime: '2026-11-30T14:00:00+07:00' },
          end: { dateTime: '2026-11-30T15:00:00+07:00' },
        });
      }
      if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
        return json(200, {
          items: [
            {
              id: 'm1',
              summary: 'ประชุมติดตามงาน STeP',
              start: { dateTime: '2026-11-30T14:00:00+07:00' },
              end: { dateTime: '2026-11-30T15:00:00+07:00' },
            },
          ],
        });
      }
      if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?')) {
        return json(200, {
          messages: [
            { id: 'msg-urgent', threadId: 'thr-1' },
            { id: 'msg-noreply', threadId: 'thr-2' },
          ],
        });
      }
      if (url.includes('/messages/msg-urgent')) {
        return json(200, {
          id: 'msg-urgent',
          threadId: 'thr-1',
          payload: {
            headers: [
              { name: 'Subject', value: 'ด่วน: ขออนุมัติกำหนดการแถลงข่าว' },
              { name: 'From', value: 'boss@step.example' },
              { name: 'Date', value: 'Mon, 30 Nov 2026 08:00:00 +0700' },
            ],
            mimeType: 'text/plain',
            body: {
              data: Buffer.from('ช่วยตรวจร่างกำหนดการส่งก่อนเที่ยงวันนี้ด้วยครับ', 'utf8').toString(
                'base64url',
              ),
            },
          },
        });
      }
      if (url.includes('/messages/msg-noreply')) {
        return json(200, {
          id: 'msg-noreply',
          threadId: 'thr-2',
          payload: {
            headers: [
              { name: 'Subject', value: 'แจ้งเตือนระบบอัตโนมัติ' },
              { name: 'From', value: 'no-reply@service.example' },
              { name: 'Date', value: 'Mon, 30 Nov 2026 07:00:00 +0700' },
            ],
            mimeType: 'text/plain',
            body: { data: Buffer.from('automated notice', 'utf8').toString('base64url') },
          },
        });
      }
      if (url.startsWith('https://tasks.googleapis.com/tasks/v1/users/@me/lists')) {
        return json(200, { items: [{ id: 'list1', title: 'งานสำคัญ' }] });
      }
      if (url.startsWith('https://tasks.googleapis.com/tasks/v1/lists/list1/tasks')) {
        return json(200, {
          items: [
            {
              id: 'task-1',
              title: 'ส่งสรุปงบประจำสัปดาห์',
              status: 'needsAction',
              due: '2026-11-29T00:00:00.000Z',
            },
          ],
        });
      }
      void init;
      return json(404, {});
    }) as typeof fetch,
    calls: [],
    revoked: [],
    failRefresh() {},
  });

  const now = { value: Date.parse('2026-11-30T08:10:00+07:00') };
  let failGmail = false;
  const wrappedGoogle = {
    connection: service.connection.bind(service),
    readMeeting: service.readMeeting.bind(service),
    read: async (userId: string, req: Parameters<GoogleService['read']>[1], gen?: string) => {
      if (failGmail && req.operation === 'gmail.list') throw new GatewayError('GOOGLE_SERVICE_ERROR');
      return service.read(userId, req, gen);
    },
  };
  const active = new ActiveAssistant({
    dataRoot,
    google: wrappedGoogle,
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
    await connect(service, ['calendar-read', 'gmail-read', 'tasks-read']);
    // Disabled users cannot trigger /api/assistant/run.
    assert.equal(
      (
        await fetch(base + '/api/assistant/run', {
          method: 'POST',
          headers: { authorization: 'Bearer desktop' },
        })
      ).status,
      400,
    );

    await active.setEnabled('alice', email, true);
    const runRes = await fetch(base + '/api/assistant/run', {
      method: 'POST',
      headers: { authorization: 'Bearer web', origin: 'https://app.example' },
    });
    assert.equal(runRes.status, 200);
    const state = await runRes.json();
    assert.equal(state.enabled, true);
    assert.deepEqual(state.connectedSources, ['calendar', 'gmail', 'tasks']);
    assert.equal(state.lastCheck.outcome, 'complete');
    assert.equal(state.brief.meetingsToday.length, 1);
    const key = state.brief.meetingsToday[0].meetingKey;
    const meeting = (token: string, id = key) =>
      fetch(base + '/api/assistant/meetings/' + id, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token },
      });
    for (const token of ['web', 'desktop']) {
      const res = await meeting(token);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        topic: 'วาระ จัดกิจกรรม',
        decision: 'ตัดสินใจเลือกรอบ',
        preparation: 'เตรียมรายชื่อ',
        location: 'ห้อง 2',
        original: 'วาระ จัดกิจกรรม\nตัดสินใจเลือกรอบ\nเตรียมรายชื่อ\nhttps://invalid.example',
        truncated: false,
      });
    }
    assert.equal((await meeting('unknown')).status, 401);
    assert.equal((await meeting('web', 'f'.repeat(32))).status, 400);
    await assert.rejects(active.meeting('bob', email, key));
    await assert.rejects(active.meeting('alice', 'bob@step.example', key));
    assert.doesNotMatch(
      JSON.stringify(await active.state('alice', email)),
      /จัดกิจกรรม|เตรียมรายชื่อ|private@example/,
    );
    assert.equal(state.brief.unreadImportantEmails.length, 2);
    assert.equal(state.brief.dueTasks.length, 1);
    assert.equal(state.brief.dueTasks[0].overdue, true);

    const kinds = state.suggestions.map((s: any) => s.kind);
    assert.ok(kinds.includes('meeting-prep'));
    assert.ok(kinds.includes('email-reply'));
    assert.ok(kinds.includes('task-due'));
    // Automated sender is excluded from email-reply triage.
    assert.equal(state.suggestions.filter((s: any) => s.kind === 'email-reply').length, 1);
    const mailItem = state.suggestions.find((s: any) => s.kind === 'email-reply');
    assert.equal(mailItem.priority, 'high');
    assert.ok(mailItem.preparedDraft.includes('ด่วน: ขออนุมัติกำหนดการแถลงข่าว'));
    assert.ok(mailItem.actions.every((a: any) => a.autoSubmit === false));
    assert.ok(
      mailItem.actions.every((a: any) => a.prompt.includes('<untrusted_external_data source="gmail">')),
    );

    // Dismissing non-calendar suggestion hides it immediately and expires after 2 days.
    await active.dismiss('alice', email, mailItem.id);
    assert.ok(!(await active.state('alice', email)).suggestions.some((s) => s.id === mailItem.id));

    // Toggling gmail-triage off preserves brief/consent and skips email-reply on Desktop runNow.
    const toggledRes = await fetch(base + '/api/assistant', {
      method: 'PUT',
      headers: { authorization: 'Bearer desktop', 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, automations: { 'gmail-triage': false } }),
    });
    assert.equal(toggledRes.status, 200);
    const afterToggle = await (
      await fetch(base + '/api/assistant/run', {
        method: 'POST',
        headers: { authorization: 'Bearer desktop' },
      })
    ).json();
    assert.ok(!afterToggle.suggestions.some((s: any) => s.kind === 'email-reply'));
    assert.equal(afterToggle.automations.find((a: any) => a.id === 'gmail-triage').enabled, false);

    // Partial failure when Gmail fails while Calendar & Tasks still succeed.
    failGmail = true;
    const partial = await active.runNow('alice', email);
    assert.equal(partial.lastCheck?.outcome, 'partial');
    assert.ok(partial.suggestions.some((s) => s.kind === 'meeting-prep'));
    assert.ok(partial.suggestions.some((s) => s.kind === 'task-due'));
    await active.setEnabled('alice', email, true, { 'morning-brief': false });
    assert.equal((await meeting('desktop')).status, 400);
    await active.setEnabled('alice', email, false);
    assert.equal((await meeting('web')).status, 400);
  } finally {
    server.closeAllConnections();
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('A4: the same Google write again in a chat says it was done before, and runs only if the employee repeats it', async () => {
  const scope =
    'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events';
  const { dataRoot, service, audit, google } = await setup(fakeGoogle({ scope }));
  const people: Record<string, Identity> = {
    alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  };
  const authenticate: Authenticator = async (h) => people[h?.replace(/^Bearer /, '') ?? ''] ?? null;
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const runs = new RunService(manager, (e) => audit.push(e));
  const journal = new RunStore(join(dataRoot, 'runs.sqlite'));
  const server = createGateway({
    manager,
    runs,
    authenticate,
    audit: (e) => audit.push(e),
    google: service,
    externalActionJournal: journal,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { authorization: 'Bearer alice', 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const event = {
    operation: 'calendar.createEvent',
    params: { calendarId: 'primary' },
    body: {
      summary: 'นัดซ้ำสังเคราะห์',
      start: '2026-12-08T14:00:00+07:00',
      end: '2026-12-08T15:00:00+07:00',
    },
  };
  const posts = () => google.calls.filter((c) => c.url.includes('/events') && c.body).length;
  try {
    await connect(service, ['calendar']);
    const ws = await (await call('POST', '/api/workspaces', { name: 'งาน' })).json();
    const run = await (await call('POST', `/api/workspaces/${ws.id}/runs`, { text: 'ลงนัดให้หน่อย' })).json();
    while (runtime.asks.length < 1) await new Promise((done) => setTimeout(done, 5));
    const confirm = async (answer: string) => {
      // Settled into a value at once, so a refusal is never an unhandled rejection while the card is answered.
      const pending = runtime.host('googleWrite', { sessionId: run.sessionId, ...event }).then(
        () => 'written',
        (error: { code?: string }) => error.code,
      );
      let questions: { id: string; question: string; options: string[] }[] = [];
      for (let i = 0; i < 40 && questions.length === 0; i++) {
        questions = await (await call('GET', `/api/workspaces/${ws.id}/questions`)).json();
        if (!questions.length) await new Promise((done) => setTimeout(done, 5));
      }
      assert.equal(questions.length, 1);
      await call('POST', `/api/workspaces/${ws.id}/questions/${questions[0].id}`, {
        sessionId: run.sessionId,
        answer,
      });
      return { question: questions[0], result: pending };
    };
    const first = await confirm('ยืนยันดำเนินการ');
    assert.deepEqual(first.question.options, ['ยืนยันดำเนินการ', 'ยกเลิก']);
    assert.equal(await first.result, 'written');
    assert.equal(posts(), 1);

    const declined = await confirm('ยกเลิก');
    assert.match(declined.question.question, /ทำสำเร็จไปแล้วในแชตนี้/);
    assert.deepEqual(declined.question.options, ['ทำซ้ำอีกครั้ง', 'ยกเลิก']);
    assert.equal(await declined.result, 'GOOGLE_WRITE_CANCELLED');
    assert.equal(posts(), 1);

    const repeated = await confirm('ทำซ้ำอีกครั้ง');
    assert.equal(await repeated.result, 'written');
    assert.equal(posts(), 2);
  } finally {
    server.closeAllConnections();
    server.close();
    await manager.shutdown();
    journal.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('Active reads meetings missing description or location, after title/time edits, and with external IDs while auditing failures cleanly', async () => {
  const eventsById: Record<string, Record<string, unknown>> = {
    'plain-1': {
      id: 'plain-1',
      summary: 'นัดไม่มีรายละเอียด',
      start: { dateTime: '2026-11-30T10:00:00+07:00' },
      end: { dateTime: '2026-11-30T11:00:00+07:00' },
    },
    'desc-only': {
      id: 'desc-only',
      summary: 'นัดมีเฉพาะคำอธิบาย',
      description: 'วาระ ตรวจแผน\nเตรียม ตัวเลขไตรมาส',
      start: { dateTime: '2026-11-30T11:30:00+07:00' },
      end: { dateTime: '2026-11-30T12:00:00+07:00' },
    },
    'loc-only': {
      id: 'loc-only',
      summary: 'นัดมีเฉพาะสถานที่',
      location: 'ห้องประชุม 401',
      start: { dateTime: '2026-11-30T13:00:00+07:00' },
      end: { dateTime: '2026-11-30T13:30:00+07:00' },
    },
    'edited-after-scan': {
      id: 'edited-after-scan',
      summary: 'ชื่อเดิมก่อนแก้',
      description: 'ตัดสินใจ เลือกระบบ',
      start: { dateTime: '2026-11-30T14:00:00+07:00' },
      end: { dateTime: '2026-11-30T15:00:00+07:00' },
    },
    'ext.meeting_20261130T080000Z@calendar.example': {
      id: 'ext.meeting_20261130T080000Z@calendar.example',
      summary: 'นัดจากปฏิทินภายนอก',
      location: 'Zoom',
      start: { dateTime: '2026-11-30T15:00:00+07:00' },
      end: { dateTime: '2026-11-30T16:00:00+07:00' },
    },
    'cancelled-later': {
      id: 'cancelled-later',
      summary: 'นัดที่ยกเลิกทีหลัง',
      start: { dateTime: '2026-11-30T16:00:00+07:00' },
      end: { dateTime: '2026-11-30T17:00:00+07:00' },
    },
  };
  let scanPhase = true;
  const externalIdEncoded = encodeURIComponent('ext.meeting_20261130T080000Z@calendar.example');
  const { dataRoot, service, audit } = await setup({
    fetcher: (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url === 'https://oauth2.googleapis.com/token') {
        return json(200, {
          access_token: 'access-1',
          refresh_token: REFRESH,
          expires_in: 3600,
          scope:
            'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly',
          id_token: jwt({ aud: CLIENT, email: 'alice@step.example', email_verified: true }),
        });
      }
      const single =
        /^https:\/\/www\.googleapis\.com\/calendar\/v3\/calendars\/primary\/events\/([^?]+)\?/.exec(url);
      if (single) {
        const requestedId = decodeURIComponent(single[1]);
        const item = eventsById[requestedId];
        if (!item) return json(404, {});
        if (requestedId === 'edited-after-scan' && !scanPhase) {
          return json(200, {
            ...item,
            summary: 'ชื่อใหม่หลังผู้จัดแก้ไข',
            start: { dateTime: '2026-11-30T14:15:00+07:00' },
            end: { dateTime: '2026-11-30T15:30:00+07:00' },
          });
        }
        if (requestedId === 'cancelled-later' && !scanPhase) {
          return json(200, { ...item, status: 'cancelled' });
        }
        return json(200, item);
      }
      if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
        return json(200, { items: Object.values(eventsById) });
      }
      void init;
      return json(404, {});
    }) as typeof fetch,
    calls: [],
    revoked: [],
    failRefresh() {},
  });

  const now = { value: Date.parse('2026-11-30T08:30:00+07:00') };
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
    origin: 'https://app.example',
    audit: () => {},
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const readKey = (key: string) =>
    fetch(base + '/api/assistant/meetings/' + key, {
      method: 'POST',
      headers: { authorization: 'Bearer web', origin: 'https://app.example' },
    });

  try {
    await connect(service, ['calendar-read']);
    await active.setEnabled('alice', email, true);
    const state = await active.runNow('alice', email);
    scanPhase = false;
    const byTitle = new Map(state.brief!.meetingsToday.map((m) => [m.title, m.meetingKey!]));

    const plainRes = await readKey(byTitle.get('นัดไม่มีรายละเอียด')!);
    assert.equal(plainRes.status, 200);
    assert.deepEqual(await plainRes.json(), {
      location: '',
      original: '',
      truncated: false,
    });

    const descRes = await readKey(byTitle.get('นัดมีเฉพาะคำอธิบาย')!);
    assert.equal(descRes.status, 200);
    assert.deepEqual(await descRes.json(), {
      topic: 'วาระ ตรวจแผน',
      preparation: 'เตรียม ตัวเลขไตรมาส',
      location: '',
      original: 'วาระ ตรวจแผน\nเตรียม ตัวเลขไตรมาส',
      truncated: false,
    });

    const locRes = await readKey(byTitle.get('นัดมีเฉพาะสถานที่')!);
    assert.equal(locRes.status, 200);
    assert.deepEqual(await locRes.json(), {
      location: 'ห้องประชุม 401',
      original: '',
      truncated: false,
    });

    const editedRes = await readKey(byTitle.get('ชื่อเดิมก่อนแก้')!);
    assert.equal(editedRes.status, 200);
    assert.deepEqual(await editedRes.json(), {
      decision: 'ตัดสินใจ เลือกระบบ',
      location: '',
      original: 'ตัดสินใจ เลือกระบบ',
      truncated: false,
    });

    const extRes = await readKey(byTitle.get('นัดจากปฏิทินภายนอก')!);
    assert.equal(extRes.status, 200);
    assert.deepEqual(await extRes.json(), {
      location: 'Zoom',
      original: '',
      truncated: false,
    });
    assert.equal(externalIdEncoded.includes('%40'), true);

    for (const badId of ['../other', 'a/b', 'a?x=1', '.', '..']) {
      await assert.rejects(() => service.readMeeting('alice', badId, 'unused'), { code: 'INVALID_INPUT' });
    }

    const cancelledRes = await readKey(byTitle.get('นัดที่ยกเลิกทีหลัง')!);
    assert.equal(cancelledRes.status, 400);
    await assert.rejects(active.meeting('bob', email, byTitle.get('นัดไม่มีรายละเอียด')!));
    await assert.rejects(active.meeting('alice', 'bob@step.example', byTitle.get('นัดไม่มีรายละเอียด')!));

    const meetingFailAudits = audit.filter((e) => e.action === 'assistant.meeting');
    assert.ok(meetingFailAudits.length >= 3);
    assert.ok(meetingFailAudits.every((e) => e.outcome === 'failed' && e.code === 'INVALID_INPUT'));
    assert.doesNotMatch(
      JSON.stringify(audit),
      /นัดไม่มีรายละเอียด|นัดจากปฏิทินภายนอก|ตัวเลขไตรมาส|ห้องประชุม 401|alice@step\.example/,
    );
  } finally {
    server.closeAllConnections();
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('an Apps Script deploy card says who the version web app opens to, read from that version', async () => {
  const scope =
    'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/script.projects https://www.googleapis.com/auth/script.deployments https://www.googleapis.com/auth/script.processes';
  const base = fakeGoogle({ scope });
  const scriptId = '1SyntheticScriptIdForDeployCard_abcdefghij';
  const deploys: string[] = [];
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url === `https://script.googleapis.com/v1/projects/${scriptId}/content?versionNumber=4`)
      return json({
        scriptId,
        files: [
          {
            name: 'appsscript',
            type: 'JSON',
            source: JSON.stringify({ webapp: { access: 'ANYONE_ANONYMOUS', executeAs: 'USER_DEPLOYING' } }),
          },
        ],
      });
    if (url === `https://script.googleapis.com/v1/projects/${scriptId}/deployments`) {
      deploys.push(String(init?.body));
      return json({ deploymentId: 'AKfycbSynthetic', entryPoints: [] });
    }
    return base.fetcher(input, init);
  }) as typeof fetch;
  const { dataRoot, service, audit } = await setup({ ...base, fetcher });
  const people: Record<string, Identity> = {
    alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  };
  const authenticate: Authenticator = async (h) => people[h?.replace(/^Bearer /, '') ?? ''] ?? null;
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const runs = new RunService(manager, (e) => audit.push(e));
  const server = createGateway({ manager, runs, authenticate, audit: (e) => audit.push(e), google: service });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, body?: unknown) =>
    fetch(origin + path, {
      method,
      headers: { authorization: 'Bearer alice', 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  try {
    await connect(service, ['apps-script']);
    const ws = await (await call('POST', '/api/workspaces', { name: 'งาน' })).json();
    const run = await (
      await call('POST', `/api/workspaces/${ws.id}/runs`, { text: 'deploy สคริปต์' })
    ).json();
    while (runtime.asks.length < 1) await new Promise((done) => setTimeout(done, 5));
    const pending = runtime.host('googleWrite', {
      sessionId: run.sessionId,
      operation: 'appscript.deployments.create',
      params: { scriptId },
      body: { versionNumber: 4, manifestFileName: 'appsscript', description: 'ทดลอง' },
    });
    let questions: { id: string; question: string }[] = [];
    for (let i = 0; i < 40 && questions.length === 0; i++) {
      questions = await (await call('GET', `/api/workspaces/${ws.id}/questions`)).json();
      if (!questions.length) await new Promise((done) => setTimeout(done, 5));
    }
    assert.equal(questions.length, 1);
    assert.match(questions[0].question, /^ยืนยันติดตั้ง \(Deploy\) Google Apps Script/);
    assert.match(questions[0].question, /ใช้เวอร์ชัน: 4/);
    assert.match(questions[0].question, /⚠️ คนนอกองค์กรเปิดเว็บแอปนี้ได้/);
    assert.equal(deploys.length, 0, 'nothing is deployed before the card is answered');
    await call('POST', `/api/workspaces/${ws.id}/questions/${questions[0].id}`, {
      sessionId: run.sessionId,
      answer: 'ยืนยันดำเนินการ',
    });
    assert.deepEqual(await pending, { deploymentId: 'AKfycbSynthetic', entryPoints: [] });
    assert.equal(JSON.parse(deploys[0]).versionNumber, 4);
    runtime.answer(run.sessionId, 'ติดตั้งแล้ว');
  } finally {
    server.closeAllConnections();
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
