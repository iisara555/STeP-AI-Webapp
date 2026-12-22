import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { FileStore } from '../src/gateway/files.ts';
import { fileInvites } from '../src/gateway/invites.ts';
import { QuotaStore } from '../src/gateway/quota-store.ts';
import { Presence } from '../src/gateway/presence.ts';
import { PhotoCache, googlePhotoUrl } from '../src/gateway/photos.ts';
import { systemStatus } from '../src/gateway/system-status.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { bangkokDay } from '../src/gateway/thai-time.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'g1', email: 'alice@step.example', admin: false },
  root: { userId: 'g9', email: 'root@step.example', admin: true },
};

async function withMembers(
  fn: (g: {
    call: (who: string, path: string, init?: RequestInit) => Promise<Response>;
    invitesFile: string;
    accounts: QuotaStore;
    audit: AuditEntry[];
    clock: { now: number };
    photoAsks: string[];
  }) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-members-'));
  const invitesFile = join(dataRoot, 'invites.txt');
  await writeFile(invitesFile, 'root@step.example\nalice@step.example\nbob@step.example\n', { mode: 0o600 });
  const invites = fileInvites(invitesFile, new Set(['step.example']));
  const accounts = new QuotaStore(':memory:');
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const audit: AuditEntry[] = [];
  const record = (entry: AuditEntry) => void audit.push(entry);
  const clock = { now: Date.now() };
  const photoAsks: string[] = [];
  // The same rule as main.ts: only invited people get an identity.
  const authenticate: Authenticator = async (header) => {
    const who = PEOPLE[header?.replace(/^Bearer /, '') ?? ''];
    return who && (await invites.list()).has(who.email) ? who : null;
  };
  const server = createGateway({
    manager,
    runs: new RunService(manager, record, DEFAULT_QUOTAS, Date.now, accounts),
    authenticate,
    audit: record,
    heartbeatMs: 60_000,
    files: new FileStore(manager, { fileBytes: 1024, userBytes: 4096 }),
    accounts,
    presence: new Presence(() => clock.now),
    photos: {
      get: async (url: string) => {
        photoAsks.push(url);
        return url.endsWith('/broken') ? null : 'data:image/jpeg;base64,AAAA';
      },
    },
    invites,
    admins: new Set(['root@step.example']),
    system: async () => ({
      disk: { freeBytes: 500, totalBytes: 1000 },
      ai: { reachable: true, ms: 12, model: 'test-model' },
      ocr: { reachable: false },
    }),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, path: string, init: RequestInit = {}) =>
    fetch(url + path, {
      ...init,
      headers: {
        authorization: `Bearer ${who}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
  try {
    await fn({ call, invitesFile, accounts, audit, clock, photoAsks });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    accounts.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

test('each person sees their own counts against their limits', async () => {
  await withMembers(async ({ call }) => {
    const created = await call('alice', '/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name: 'งาน' }),
    });
    const { id } = (await created.json()) as { id: string };
    const upload = await call('alice', `/api/workspaces/${id}/files?name=a.txt`, {
      method: 'POST',
      body: 'สวัสดี',
    });
    assert.equal(upload.status, 201);
    const usage = (await (await call('alice', '/api/usage')).json()) as any;
    assert.equal(usage.files.usedBytes, Buffer.byteLength('สวัสดี'));
    assert.equal(usage.files.limitBytes, 4096);
    assert.deepEqual(usage.runs, {
      today: 0,
      perDay: DEFAULT_QUOTAS.runsPerUserPerDay,
      active: 0,
      activeLimit: DEFAULT_QUOTAS.activeRunsPerUser,
    });
    assert.deepEqual(usage.workspaces, { count: 1, limit: DEFAULT_QUOTAS.workspacesPerUser });
  });
});

test('only an administrator sees members and changes invites', async () => {
  await withMembers(async ({ call }) => {
    assert.equal((await call('alice', '/api/admin/members')).status, 403);
    assert.equal((await call('alice', '/api/admin/openrouter')).status, 403);
    assert.equal(
      (
        await call('alice', '/api/admin/openrouter', {
          method: 'PUT',
          body: JSON.stringify({ model: 'step-long' }),
        })
      ).status,
      403,
    );
    assert.deepEqual(await (await call('root', '/api/admin/openrouter')).json(), { configured: false });
    const add = await call('alice', '/api/admin/invites', {
      method: 'POST',
      body: JSON.stringify({ email: 'carol@step.example' }),
    });
    assert.equal(add.status, 403);
    assert.equal(
      (await call('alice', '/api/admin/invites/bob%40step.example', { method: 'DELETE' })).status,
      403,
    );
  });
});

test('the member list shows counts by email, and nothing for someone not signed in yet', async () => {
  await withMembers(async ({ call, accounts }) => {
    const today = bangkokDay();
    accounts.seen('g1', 'alice@step.example', `${today}T01:00:00.000Z`);
    accounts.reserve('g1', today, 300);
    accounts.reserve('g1', today, 300);
    const body = (await (await call('root', '/api/admin/members')).json()) as any;
    assert.equal(body.editable, true);
    assert.deepEqual(
      body.members.map((m: any) => m.email),
      ['alice@step.example', 'bob@step.example', 'root@step.example'],
    );
    const alice = body.members[0];
    assert.equal(alice.runs.today, 2);
    assert.equal(alice.runsRecent, 2);
    assert.equal(alice.files.usedBytes, 0);
    assert.equal(alice.lastSeen, `${today}T01:00:00.000Z`);
    assert.equal(body.members[1].runs, undefined);
    assert.equal(body.members[2].admin, true);
    assert.equal(body.members[2].you, true);
    // Counts only: no Workspace or file names anywhere in the answer.
    assert.doesNotMatch(JSON.stringify(body), /"name"/);
  });
});

test('invites are added and removed in the shared file, which keeps its other lines and private mode', async () => {
  await withMembers(async ({ call, invitesFile, audit }) => {
    const add = (email: string) =>
      call('root', '/api/admin/invites', { method: 'POST', body: JSON.stringify({ email }) });
    assert.equal((await add('Carol@STEP.example ')).status, 200);
    assert.equal((await add('carol@step.example')).status, 200);
    assert.equal(
      await readFile(invitesFile, 'utf8'),
      'root@step.example\nalice@step.example\nbob@step.example\ncarol@step.example\n',
    );
    assert.equal((await add('eve@gmail.com')).status, 400);
    assert.equal((await add('not an email')).status, 400);

    assert.equal(
      (await call('root', '/api/admin/invites/bob%40step.example', { method: 'DELETE' })).status,
      200,
    );
    assert.equal(
      await readFile(invitesFile, 'utf8'),
      'root@step.example\nalice@step.example\ncarol@step.example\n',
    );
    assert.equal((await stat(invitesFile)).mode & 0o777, 0o600);
    // An administrator, the caller included, cannot be removed from the page.
    assert.equal(
      (await call('root', '/api/admin/invites/root%40step.example', { method: 'DELETE' })).status,
      409,
    );
    assert.deepEqual(
      audit.filter((e) => e.action.startsWith('invite.')).map((e) => e.action),
      ['invite.add', 'invite.add', 'invite.remove'],
    );
    // Removing someone signs them out on their next request.
    assert.equal(
      (await call('root', '/api/admin/invites/alice%40step.example', { method: 'DELETE' })).status,
      200,
    );
    assert.equal((await call('alice', '/api/usage')).status, 401);
  });
});

test('the administrator overview counts people and shows machine checks, without any email', async () => {
  await withMembers(async ({ call, accounts }) => {
    const today = bangkokDay();
    accounts.seen('g1', 'alice@step.example', `${today}T01:00:00.000Z`);
    accounts.seen('g7', 'bob@step.example', '2026-01-01T01:00:00.000Z');
    assert.equal((await call('alice', '/api/admin/health')).status, 403);
    const text = await (await call('root', '/api/admin/health')).text();
    const body = JSON.parse(text);
    assert.deepEqual(body.people, { invited: 3, signedIn: 2, activeToday: 1, aiActiveToday: 0 });
    assert.equal(body.system.ai.model, 'test-model');
    assert.equal(body.system.ocr.reachable, false);
    assert.doesNotMatch(text, /@step\.example/);
  });
});

test('machine checks: any HTTP answer is reachable, no answer is down, and no key is sent', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-status-'));
  const asked: { url: string; headers?: HeadersInit }[] = [];
  try {
    const check = systemStatus({
      dataRoot,
      aiBaseUrl: 'http://127.0.0.1:1/v1/',
      aiModel: 'qwen',
      ocrUrl: 'http://127.0.0.1:2',
      fetcher: (async (url: string, init?: RequestInit) => {
        asked.push({ url, headers: init?.headers });
        if (url.includes(':2/')) throw new TypeError('fetch failed');
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
    });
    const status = await check();
    assert.equal(status.ai.reachable, true);
    assert.equal(status.ai.model, 'qwen');
    assert.deepEqual(status.ocr, { reachable: false });
    assert.ok(status.disk && status.disk.totalBytes > 0 && status.disk.freeBytes <= status.disk.totalBytes);
    assert.deepEqual(
      asked.map((a) => a.url),
      ['http://127.0.0.1:1/v1/models', 'http://127.0.0.1:2/'],
    );
    assert.ok(asked.every((a) => a.headers === undefined));
    assert.equal(
      (
        await systemStatus({
          dataRoot,
          aiBaseUrl: 'http://x',
          aiModel: 'm',
          fetcher: (async () => new Response('')) as typeof fetch,
        })()
      ).ocr,
      null,
    );
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

const PHOTO = 'https://lh3.googleusercontent.com/a/ACg8ocSynthetic=s96-c';

test('members see only current online display names and their own marker', async () => {
  await withMembers(async ({ call, accounts, clock, invitesFile }) => {
    accounts.profile('g1', 'alice@step.example', new Date(clock.now).toISOString(), {
      name: 'อลิซ ทดสอบ',
      picture: PHOTO,
    });
    assert.equal((await call('anonymous', '/api/presence')).status, 401);
    await call('root', '/api/presence');
    const response = await call('alice', '/api/presence');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      ok: true,
      people: [
        { name: 'อลิซ ทดสอบ', you: true },
        { name: 'root', you: false },
      ],
    });
    await call('alice', '/api/presence');
    clock.now += 3 * 60_000 + 1;
    assert.deepEqual(await (await call('alice', '/api/presence')).json(), {
      ok: true,
      people: [{ name: 'อลิซ ทดสอบ', you: true }],
    });
    await writeFile(invitesFile, 'root@step.example\n');
    assert.deepEqual(await (await call('root', '/api/presence')).json(), {
      ok: true,
      people: [{ name: 'root', you: true }],
    });
  });
});

test('the administrator sees who has the app open now, with their Google name and photo', async () => {
  await withMembers(async ({ call, accounts, clock, photoAsks }) => {
    const today = new Date().toISOString().slice(0, 10);
    accounts.profile('g1', 'alice@step.example', `${today}T01:00:00.000Z`, {
      name: 'อลิซ ทดสอบ',
      picture: PHOTO,
    });
    assert.equal((await call('alice', '/api/presence')).status, 200);
    assert.equal((await call('alice', '/api/admin/online')).status, 403);
    assert.equal((await call('alice', '/api/admin/photos/g1')).status, 403);
    const online = (await (await call('root', '/api/admin/online')).json()) as any;
    assert.deepEqual(online.people, [
      { email: 'alice@step.example', you: false, id: 'g1', name: 'อลิซ ทดสอบ', photo: true },
      { email: 'root@step.example', you: true, id: 'g9' },
    ]);
    // The photo address itself never reaches the page; the page asks for the picture by id.
    assert.doesNotMatch(JSON.stringify(online), /googleusercontent/);
    const photo = (await (await call('root', '/api/admin/photos/g1')).json()) as any;
    assert.equal(photo.src, 'data:image/jpeg;base64,AAAA');
    assert.deepEqual(photoAsks, [PHOTO]);
    assert.equal((await call('root', '/api/admin/photos/g9')).status, 404);
    assert.equal((await call('root', '/api/admin/photos/..%2Fetc')).status, 404);

    const members = (await (await call('root', '/api/admin/members')).json()) as any;
    assert.equal(members.members[0].name, 'อลิซ ทดสอบ');
    assert.equal(members.members[0].photo, true);

    // Three quiet minutes later only the person still asking counts.
    clock.now += 3 * 60_000 + 1;
    const later = (await (await call('root', '/api/admin/online')).json()) as any;
    assert.deepEqual(
      later.people.map((p: any) => p.email),
      ['root@step.example'],
    );
  });
});

test('a sign-in keeps the Google name and photo; older account files gain the columns', async () => {
  const accounts = new QuotaStore(':memory:');
  try {
    accounts.seen('g1', 'alice@step.example', '2026-12-05T01:00:00.000Z');
    assert.equal(accounts.accounts('2026-12-05', 1)[0].picture, undefined);
    accounts.profile('g1', 'alice@step.example', '2026-12-05T02:00:00.000Z', {
      name: 'Alice',
      picture: PHOTO,
    });
    accounts.seen('g1', 'alice@step.example', '2026-12-05T03:00:00.000Z');
    const [alice] = accounts.accounts('2026-12-05', 1);
    assert.equal(alice.name, 'Alice');
    assert.equal(alice.picture, PHOTO);
    assert.equal(alice.lastSeen, '2026-12-05T03:00:00.000Z');
  } finally {
    accounts.close();
  }
});

test('photos come only from Google, small, as data: URLs, and a failure is remembered as none', async () => {
  assert.equal(googlePhotoUrl(PHOTO), PHOTO);
  for (const bad of [
    'http://lh3.googleusercontent.com/a/x',
    'https://evil.example/a.jpg',
    'https://lh3.googleusercontent.com.evil.example/a',
    'https://lh3.googleusercontent.com/a/x?y=1',
    42,
  ])
    assert.equal(googlePhotoUrl(bad), undefined, String(bad));
  const asked: string[] = [];
  let fail = false;
  const cache = new PhotoCache((async (url: string) => {
    asked.push(url);
    if (fail) throw new TypeError('fetch failed');
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
  }) as typeof fetch);
  assert.equal(await cache.get(PHOTO), 'data:image/jpeg;base64,AQID');
  assert.equal(await cache.get(PHOTO), 'data:image/jpeg;base64,AQID');
  assert.deepEqual(asked, ['https://lh3.googleusercontent.com/a/ACg8ocSynthetic=s96-c']);
  assert.equal(await cache.get('https://evil.example/a.jpg'), null);
  fail = true;
  assert.equal(await cache.get('https://lh3.googleusercontent.com/a/other'), null);
  const html = new PhotoCache(
    (async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })) as typeof fetch,
  );
  assert.equal(await html.get(PHOTO), null);
});
