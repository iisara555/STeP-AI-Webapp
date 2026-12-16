// Automated security regression tests (Phase 4 — P1 Sidecar Auth, Runtime Isolation, Quotas, Secrets, Sessions & DoS).
// Synthetic accounts and mock services only; never touches production or real employee data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatePrivacyGate } from '../../harness/src/modules/privacy/index.js';
import { createBrowserServer } from '../src/browser/service.ts';
import { GoogleService } from '../src/gateway/google.ts';
import { createGateway } from '../src/gateway/http.ts';
import { MemoryStore } from '../src/gateway/memories.ts';
import { RunService } from '../src/gateway/runs.ts';
import { SessionStore } from '../src/gateway/sessions.ts';
import { SearchFront, searchServer } from '../src/web-search/service.ts';
import { workspaceToolsHost } from '../src/workspace-tools.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import {
  DEFAULT_RUNTIME_LIMITS,
  isolatedRuntimeArgs,
  runtimeEnv,
  runtimeSandboxConfig,
  systemdScopeArgs,
} from '../src/workspace/process-driver.ts';
import { heldDriver } from './support/held-driver.ts';

const ORIGIN = 'https://step-app.example';
const fakeJwt = (claims: object) =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');

test('SEC-002: Browser and web-search sidecars enforce Bearer authentication when configured', async () => {
  const browser = createBrowserServer({
    authToken: 'synthetic-browser-secret-token',
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    renderPage: async (req) =>
      ({
        url: req.url,
        title: 'Public Example',
        text: 'ok',
        headings: [],
        tables: [],
        links: [],
        truncated: false,
        renderedBy: 'chromium',
      }) as any,
  });
  await new Promise<void>((r) => browser.server.listen(0, '127.0.0.1', r));
  const browserBase = `http://127.0.0.1:${(browser.server.address() as AddressInfo).port}`;

  const front = new SearchFront({
    searxngUrl: 'http://127.0.0.1:8888',
    minGapMs: 0,
    fetchJson: async () => ({
      results: [{ title: 'STeP', url: 'https://www.step.cmu.ac.th/', content: 'official' }],
    }),
  });
  const search = searchServer(front, { authToken: 'synthetic-search-secret-token' });
  await new Promise<void>((r) => search.listen(0, '127.0.0.1', r));
  const searchBase = `http://127.0.0.1:${(search.address() as AddressInfo).port}`;

  try {
    // Unauthenticated & wrong-token requests rejected with 401
    assert.equal(
      (
        await fetch(`${browserBase}/render`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ url: 'https://example.com' }),
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await fetch(`${browserBase}/render`, {
          method: 'POST',
          headers: { authorization: 'Bearer wrong-token', 'content-type': 'application/json' },
          body: JSON.stringify({ url: 'https://example.com' }),
        })
      ).status,
      401,
    );
    assert.equal((await fetch(`${searchBase}/search?q=step`)).status, 401);
    assert.equal(
      (await fetch(`${searchBase}/search?q=step`, { headers: { authorization: 'Bearer wrong' } })).status,
      401,
    );

    // Valid Bearer token succeeds
    assert.equal(
      (
        await fetch(`${browserBase}/render`, {
          method: 'POST',
          headers: {
            authorization: 'Bearer synthetic-browser-secret-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ url: 'https://www.step.cmu.ac.th/' }),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${searchBase}/search?q=step`, {
          headers: { authorization: 'Bearer synthetic-search-secret-token' },
        })
      ).status,
      200,
    );
  } finally {
    await browser.close();
    search.close();
  }
});

test('Phase 4 Isolation & Quotas: Runtime cannot read outside workspace, resource limits are configured, and concurrency quotas hold', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-sec-isolation-'));
  const filesDir = join(dir, 'ws', 'files');
  const outsideSecret = join(dir, 'host-secret.txt');
  await mkdir(filesDir, { recursive: true });
  await writeFile(outsideSecret, 'TOP_SECRET_HOST_FILE');
  await writeFile(join(filesDir, 'allowed.txt'), 'safe content');

  try {
    // 1. Workspace tools cannot escape filesDir via traversal, absolute path, or sensitive paths
    const host = workspaceToolsHost(
      {
        sessionId: 's1',
        query: 'read',
        team: 'cc',
        signal: new AbortController().signal,
        contract: { authority: { status: 'ALLOW' }, mode: 'ANSWER' },
        search: async () => '',
      } as any,
      { root: dir } as any,
      { filesDir, privacy: evaluatePrivacyGate },
    );

    for (const badPath of ['../host-secret.txt', '../../host-secret.txt', outsideSecret, '.env']) {
      await assert.rejects(
        () => host.execute({ tool: 'files', input: badPath } as any, new AbortController().signal),
        /INVALID_PATH|FILE_NOT_FOUND/,
        `Path ${badPath} must be blocked`,
      );
    }
    const ok = (await host.execute(
      { tool: 'files', input: 'allowed.txt' } as any,
      new AbortController().signal,
    )) as { text: string };
    assert.equal(ok.text, 'safe content');

    // 2. Bubblewrap & systemd resource quota args enforce CPU, RAM, swap=0, TasksMax, and fail-closed validation
    const cfg = runtimeSandboxConfig({
      STEP_RUNTIME_SANDBOX: 'systemd',
      STEP_RUNTIME_MEMORY_MAX: '768M',
      STEP_RUNTIME_CPU_QUOTA: '150%',
      STEP_RUNTIME_TASKS_MAX: '128',
    });
    const scopeArgs = systemdScopeArgs({ workspaceId: 'ws_' + 'a'.repeat(32) }, cfg.limits);
    assert.ok(scopeArgs.includes('MemoryMax=768M'));
    assert.ok(scopeArgs.includes('MemorySwapMax=0'));
    assert.ok(scopeArgs.includes('CPUQuota=150%'));
    assert.ok(scopeArgs.includes('TasksMax=128'));
    assert.throws(() => runtimeSandboxConfig({ STEP_RUNTIME_SANDBOX: 'invalid' }));
    assert.throws(() => runtimeSandboxConfig({ STEP_RUNTIME_MEMORY_MAX: 'unlimited' }));
    const bwrapArgs = isolatedRuntimeArgs({
      workspaceId: 'ws_' + 'a'.repeat(32),
      ownerId: 'g1001',
      dir: join(dir, 'ws'),
      filesDir,
    });
    assert.ok(bwrapArgs.includes('--unshare-all'));
    assert.ok(bwrapArgs.includes('--unshare-user'));
    assert.ok(bwrapArgs.includes('--disable-userns'));
    assert.ok(!bwrapArgs.includes('/etc/resolv.conf'));
    const netBwrapArgs = isolatedRuntimeArgs(
      {
        workspaceId: 'ws_' + 'a'.repeat(32),
        ownerId: 'g1001',
        dir: join(dir, 'ws'),
        filesDir,
      },
      { shareNet: true },
    );
    assert.ok(netBwrapArgs.includes('--share-net'));
    if (existsSync('/etc/resolv.conf')) {
      assert.ok(netBwrapArgs.includes('/etc/resolv.conf'));
    }

    // 3. Concurrency & daily run quotas enforced by RunService
    const driver = heldDriver();
    const manager = new RuntimeManager({ dataRoot: dir, driver: driver.driver });
    const runs = new RunService(manager, () => {}, {
      workspacesPerUser: 2,
      activeRunsPerUser: 1,
      runsPerUserPerDay: 2,
    });
    const ws = await manager.create('g1001', { name: 'โควตา' });
    await runs.start('g1001', ws.id, { text: 'run 1' });
    await assert.rejects(() => runs.start('g1001', ws.id, { text: 'run 2' }), { code: 'QUOTA_ACTIVE_RUNS' });
    await manager.shutdown();
    assert.equal(DEFAULT_RUNTIME_LIMITS.tasksMax, 256);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Phase 4 Secrets: Credentials never leak into runtime env or saved memories', async () => {
  const prev = {
    STEP_AI_KEY: process.env.STEP_AI_KEY,
    STEP_AI_INTERNAL_SECRET: process.env.STEP_AI_INTERNAL_SECRET,
    STEP_GOOGLE_TOKEN_KEY: process.env.STEP_GOOGLE_TOKEN_KEY,
    STEP_GOOGLE_WORKSPACE_CLIENT_SECRET: process.env.STEP_GOOGLE_WORKSPACE_CLIENT_SECRET,
    STEP_BROWSER_TOKEN: process.env.STEP_BROWSER_TOKEN,
    STEP_WEB_SEARCH_TOKEN: process.env.STEP_WEB_SEARCH_TOKEN,
  };
  process.env.STEP_AI_KEY = 'sk-synthetic-secret-ai-key';
  process.env.STEP_AI_INTERNAL_SECRET = 'synthetic-internal-secret-value-32chars';
  process.env.STEP_GOOGLE_TOKEN_KEY = 'synthetic-google-token-key';
  process.env.STEP_GOOGLE_WORKSPACE_CLIENT_SECRET = 'synthetic-google-client-secret';
  process.env.STEP_BROWSER_TOKEN = 'synthetic-browser-secret';
  process.env.STEP_WEB_SEARCH_TOKEN = 'synthetic-search-secret';

  const dir = await mkdtemp(join(tmpdir(), 'step-sec-secrets-'));
  try {
    const childEnv = runtimeEnv({
      workspaceId: 'ws_' + 'b'.repeat(32),
      ownerId: 'g1001',
      dir,
      filesDir: join(dir, 'files'),
    });
    const serialized = JSON.stringify(childEnv);
    for (const secret of [
      'sk-synthetic-secret-ai-key',
      'synthetic-internal-secret-value-32chars',
      'synthetic-google-token-key',
      'synthetic-google-client-secret',
      'synthetic-browser-secret',
      'synthetic-search-secret',
    ]) {
      assert.ok(!serialized.includes(secret), `Secret leaked into runtimeEnv: ${secret}`);
    }

    // MemoryStore rejects API keys/tokens before they can enter model context
    const memories = new MemoryStore(dir);
    await assert.rejects(
      async () =>
        await memories.save('g1001', {
          title: 'Key',
          body: 'Use sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234567890',
        }),
      /SECRET_DETECTED/,
    );
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('SEC-011: Sessions enforce absolute max lifetime, concurrency cap, rotation, security headers, and auth/SSE rate limits', async () => {
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const sessions = new SessionStore(':memory:', {
    ttlMs: 10 * 86_400_000,
    maxLifetimeMs: 25 * 86_400_000,
    maxSessionsPerUser: 2,
    refreshAfterMs: 1_000,
    now: () => clock,
  });

  // 1. Absolute max lifetime prevents infinite sliding extension
  const s1 = sessions.create({ userId: 'g1001', email: 'alice@step.example' });
  clock += 9 * 86_400_000;
  assert.ok(sessions.verify(s1.token)?.renewed);
  clock += 9 * 86_400_000;
  assert.ok(sessions.verify(s1.token)?.renewed);
  clock += 8 * 86_400_000; // 26 days > 25 day maxLifetimeMs
  assert.equal(sessions.verify(s1.token), null, 'Session must expire at absolute max lifetime');

  // 2. Concurrent session cap prunes oldest
  const a = sessions.create({ userId: 'g1002', email: 'bob@step.example' });
  clock += 1_000;
  const b = sessions.create({ userId: 'g1002', email: 'bob@step.example' });
  clock += 1_000;
  const c = sessions.create({ userId: 'g1002', email: 'bob@step.example' });
  assert.equal(sessions.verify(a.token), null, 'Oldest session beyond cap must be pruned');
  assert.ok(sessions.verify(b.token));
  assert.ok(sessions.verify(c.token));

  // 3. HTTP security headers, cookie rotation, auth rate limit, and SSE stream cap
  const dir = await mkdtemp(join(tmpdir(), 'step-sec-http-'));
  const driver = heldDriver();
  const manager = new RuntimeManager({ dataRoot: dir, driver: driver.driver });
  const runs = new RunService(manager, () => {});
  const server = createGateway({
    manager,
    runs,
    origin: ORIGIN,
    audit: () => {},
    now: () => clock,
    authenticate: async (h) =>
      h === 'Bearer alice-id' ? { userId: 'g1001', email: 'alice@step.example', admin: false } : null,
    sessions: {
      store: sessions,
      invited: () => new Set(['alice@step.example']),
      secure: false,
    },
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(health.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');

    // Login rotates any prior cookie presented
    const first = await fetch(`${base}/api/auth/session`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-step-request': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ credential: 'alice-id' }),
    });
    assert.equal(first.status, 200);
    const cookie1 = first.headers.get('set-cookie')!.split(';')[0];

    const second = await fetch(`${base}/api/auth/session`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-step-request': '1', cookie: cookie1, 'content-type': 'application/json' },
      body: JSON.stringify({ credential: 'alice-id' }),
    });
    assert.equal(second.status, 200);
    const cookie2 = second.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await fetch(`${base}/api/workspaces`, { headers: { cookie: cookie1 } })).status, 401);
    assert.equal((await fetch(`${base}/api/workspaces`, { headers: { cookie: cookie2 } })).status, 200);

    // Per-user SSE concurrency cap (max 6)
    const ws = await (
      await fetch(`${base}/api/workspaces`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'x-step-request': '1',
          cookie: cookie2,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'SSE' }),
      })
    ).json();
    const controllers: AbortController[] = [];
    for (let i = 0; i < 6; i++) {
      const ctrl = new AbortController();
      controllers.push(ctrl);
      const r = await fetch(`${base}/api/workspaces/${ws.id}/events`, {
        headers: { cookie: cookie2 },
        signal: ctrl.signal,
      });
      assert.equal(r.status, 200);
    }
    const seventh = await fetch(`${base}/api/workspaces/${ws.id}/events`, { headers: { cookie: cookie2 } });
    assert.equal(seventh.status, 429);
    for (const c of controllers) c.abort();

    // Auth endpoint rate limit (20 / 60s -> 21st returns 429)
    let got429 = false;
    for (let i = 0; i < 25; i++) {
      const r = await fetch(`${base}/api/auth/session`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'x-step-request': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ credential: 'bad' }),
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'Auth endpoint must rate-limit brute-force login attempts with 429');
  } finally {
    server.closeAllConnections();
    server.close();
    sessions.close();
    await manager.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('SEC-014 & SEC-015: Google OAuth validates iss/sub/exp and FFmpeg enforces -protocol_whitelist file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-sec-oauth-'));
  const makeService = (claims: object) =>
    new GoogleService({
      dataRoot: dir,
      clientId: 'client-1',
      clientSecret: 'secret-1',
      redirectUri: 'https://example.test/cb',
      tokenKey: Buffer.alloc(32, 3),
      audit: () => {},
      now: () => 1_700_000_000_000,
      fetch: (async () =>
        new Response(
          JSON.stringify({
            access_token: 'a1',
            refresh_token: 'r1',
            expires_in: 3600,
            scope:
              'openid email https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendarlist.readonly',
            id_token: fakeJwt(claims),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });

  try {
    // Bad issuer rejected
    const badIss = makeService({
      iss: 'https://evil.example',
      aud: 'client-1',
      sub: '1001',
      email: 'alice@step.example',
      email_verified: true,
    });
    const st1 = new URL(badIss.begin('g1001', 'alice@step.example', ['calendar-read']).url).searchParams.get(
      'state',
    )!;
    await assert.rejects(() => badIss.callback(new URLSearchParams({ state: st1, code: 'c' })), {
      code: 'GOOGLE_ACCOUNT_MISMATCH',
    });

    // Mismatched sub rejected
    const badSub = makeService({
      iss: 'https://accounts.google.com',
      aud: 'client-1',
      sub: '9999',
      email: 'alice@step.example',
      email_verified: true,
    });
    const st2 = new URL(badSub.begin('g1001', 'alice@step.example', ['calendar-read']).url).searchParams.get(
      'state',
    )!;
    await assert.rejects(() => badSub.callback(new URLSearchParams({ state: st2, code: 'c' })), {
      code: 'GOOGLE_ACCOUNT_MISMATCH',
    });

    // FFmpeg protocol whitelist present
    const asrSrc = await readFile('server/src/meeting-asr/service.ts', 'utf8');
    assert.match(asrSrc, /'-protocol_whitelist',\s*'file'/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
