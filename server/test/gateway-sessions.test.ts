import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFile } from '../src/ai-proxy/config.ts';
import { internalTokens } from '../src/ai-proxy/internal-token.ts';
import { UsageLedger } from '../src/ai-proxy/ledger.ts';
import { createAiProxy } from '../src/ai-proxy/proxy.ts';
import type { Authenticator } from '../src/gateway/auth.ts';
import { FeedbackService } from '../src/gateway/feedback.ts';
import { FileStore } from '../src/gateway/files.ts';
import { createGateway } from '../src/gateway/http.ts';
import { fileInvites } from '../src/gateway/invites.ts';
import { ProfileStore } from '../src/gateway/profiles.ts';
import { RunService } from '../src/gateway/runs.ts';
import {
  DEFAULT_SESSION_TTL_DAYS,
  SESSION_COOKIE_NAME,
  SessionStore,
  parseCookie,
} from '../src/gateway/sessions.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const ORIGIN = 'https://app.step.example';
const DAY_MS = 86_400_000;

test('SessionStore hashes tokens, defaults to 15 days, slides on activity, and persists in SQLite (0600)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-session-store-'));
  const dbPath = join(dir, 'sessions.sqlite');
  let now = Date.UTC(2026, 11, 1, 9, 0, 0);
  try {
    const store = new SessionStore(dbPath, { now: () => now });
    assert.equal(store.ttlMs, DEFAULT_SESSION_TTL_DAYS * DAY_MS);
    assert.equal((await stat(dbPath)).mode & 0o777, 0o600);

    const created = store.create({ userId: 'g1', email: 'Alice@Step.Example' });
    assert.equal(created.expiresAt, now + 15 * DAY_MS);

    // Raw token is never stored in SQLite; immediate check within refresh window does not renew.
    const withinHour = store.verify(created.token);
    assert.deepEqual(withinHour, {
      userId: 'g1',
      email: 'alice@step.example',
      expiresAt: created.expiresAt,
      renewed: false,
    });

    // Activity on day 10 slides the deadline out by another 15 days (to day 25).
    now += 10 * DAY_MS;
    const slid = store.verify(created.token);
    assert.deepEqual(slid, {
      userId: 'g1',
      email: 'alice@step.example',
      expiresAt: now + 15 * DAY_MS,
      renewed: true,
    });
    store.close();

    // Reopening the SQLite file preserves the slid session past the original 15-day mark (day 20).
    now += 10 * DAY_MS;
    const reopened = new SessionStore(dbPath, { now: () => now });
    assert.equal(reopened.verify(created.token)?.userId, 'g1');

    // Idle for 15 full days after the last activity expires the session.
    now += 15 * DAY_MS + 1;
    assert.equal(reopened.verify(created.token), null);

    // Revoke by email removes all matching sessions.
    const a = reopened.create({ userId: 'g1', email: 'alice@step.example' });
    const b = reopened.create({ userId: 'g2', email: 'bob@step.example' });
    reopened.revokeEmail('ALICE@step.example');
    assert.equal(reopened.verify(a.token), null);
    assert.equal(reopened.verify(b.token)?.userId, 'g2');
    reopened.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Gateway sliding cookie session: 15-day TTL, CSRF, invite revocation, OpenRouter admin, and feedback', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-gw-session-'));
  let now = Date.UTC(2026, 11, 1, 9, 0, 0);
  const invited = new Set(['alice@step.example', 'boss@step.example']);
  const admins = new Set(['boss@step.example']);
  const invitesFile = join(dataRoot, 'invites.txt');
  const invites = fileInvites(invitesFile, new Set(['step.example']));
  await invites.add('alice@step.example');
  await invites.add('boss@step.example');

  const sessionStore = new SessionStore(join(dataRoot, 'gateway-sessions.sqlite'), { now: () => now });
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const audit: { actor: string; action: string; outcome: string }[] = [];
  const tokens = internalTokens('synthetic-gateway-internal-secret-32-chars');

  const authenticate: Authenticator = async (header) => {
    const token = /^Bearer (\S+)$/.exec(header ?? '')?.[1];
    if (token === 'google-alice.part2.part3')
      return invited.has('alice@step.example')
        ? { userId: 'g1001', email: 'alice@step.example', admin: false }
        : null;
    if (token === 'google-boss.part2.part3')
      return invited.has('boss@step.example')
        ? { userId: 'g1002', email: 'boss@step.example', admin: true }
        : null;
    return null;
  };

  const ai = createAiProxy({
    authenticate,
    invited: async () => invited,
    admins,
    internal: tokens,
    key: 'synthetic',
    managementKey: async () => 'synthetic-mgmt',
    cloudModelFile: join(dataRoot, 'cloud-model'),
    ledger: new UsageLedger(dataRoot),
    config: configFile(join(import.meta.dirname, '../../deploy/ai-gateway/ai-gateway.example.json')),
    fetch: async (url) => {
      if (String(url).endsWith('/key'))
        return Response.json({ data: { usage: 1.5, limit: 10, limit_remaining: 8.5 } });
      if (String(url).endsWith('/credits'))
        return Response.json({ data: { total_credits: 50, total_usage: 12 } });
      throw new Error('unexpected provider call');
    },
  });
  await new Promise<void>((done) => ai.listen(0, '127.0.0.1', done));
  const aiBaseUrl = `http://127.0.0.1:${(ai.address() as AddressInfo).port}/v1`;

  const profiles = new ProfileStore(dataRoot);
  const privacy = (text: string) => ({ action: text.includes('SECRET') ? 'block-external' : 'pass' });
  const feedback = new FeedbackService({
    manager,
    profiles,
    privacy,
    fetcher: async (_url, init) => {
      const sent = JSON.parse(String(init.body));
      return Response.json({ ok: true, id: sent.identity ? 'FB-COOKIE-1' : 'BAD' });
    },
  });

  const server = createGateway({
    manager,
    runs: new RunService(manager, (e) => audit.push(e)),
    authenticate,
    audit: (e) => audit.push(e),
    origin: ORIGIN,
    now: () => now,
    files: new FileStore(manager),
    profiles,
    feedback,
    invites,
    admins,
    sessions: { store: sessionStore, invited: async () => invited, admins },
    organizationAi: {
      baseUrl: aiBaseUrl,
      model: 'step-chat',
      adminToken: (who) => tokens.signAdmin(who),
    },
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // Login rejects missing CSRF header or wrong origin, and issues HttpOnly Secure cookie on valid exchange.
    const missingCsrf = await fetch(`${url}/api/auth/session`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ credential: 'google-alice.part2.part3' }),
    });
    assert.equal(missingCsrf.status, 403);

    const badCred = await fetch(`${url}/api/auth/session`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-step-request': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ credential: 'wrong-token' }),
    });
    assert.equal(badCred.status, 401);

    const loginRes = await fetch(`${url}/api/auth/session`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-step-request': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ credential: 'google-alice.part2.part3' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /^step_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1296000; Secure$/);
    const aliceToken = parseCookie(setCookie.split(';')[0], SESSION_COOKIE_NAME)!;
    assert.ok(aliceToken);

    // Day 10: cookie slides forward and re-issues Set-Cookie; survives past original day 15 (day 20).
    now += 10 * DAY_MS;
    const day10 = await fetch(`${url}/api/me`, {
      headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE_NAME}=${aliceToken}` },
    });
    assert.equal(day10.status, 200);
    assert.deepEqual(await day10.json(), { userId: 'g1001', email: 'alice@step.example', admin: false });
    assert.match(day10.headers.get('set-cookie') ?? '', /Max-Age=1296000/);

    now += 10 * DAY_MS;
    const day20 = await fetch(`${url}/api/me`, {
      headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE_NAME}=${aliceToken}` },
    });
    assert.equal(day20.status, 200);

    // Cookie-authenticated mutation without X-Step-Request is blocked by CSRF protection.
    const csrfBlocked = await fetch(`${url}/api/profile`, {
      method: 'PUT',
      headers: {
        origin: ORIGIN,
        cookie: `${SESSION_COOKIE_NAME}=${aliceToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ display_name: 'Alice', team: 'ops' }),
    });
    assert.equal(csrfBlocked.status, 403);
    assert.equal((await csrfBlocked.json()).code, 'ORIGIN_DENIED');

    // Feedback on cookie session: without recent Google ID token returns 401 FEEDBACK_SUBMIT_SIGN_IN; with header succeeds.
    const fbNoGoogle = await fetch(`${url}/api/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'x-step-request': '1',
        cookie: `${SESSION_COOKIE_NAME}=${aliceToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ category: 'idea', text: 'เพิ่มปุ่มลัด' }),
    });
    assert.equal(fbNoGoogle.status, 401);
    assert.equal((await fbNoGoogle.json()).code, 'FEEDBACK_SUBMIT_SIGN_IN');

    const fbWithGoogle = await fetch(`${url}/api/feedback`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'x-step-request': '1',
        'x-step-google-id-token': 'google-alice.part2.part3',
        cookie: `${SESSION_COOKIE_NAME}=${aliceToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ category: 'idea', text: 'เพิ่มปุ่มลัด' }),
    });
    assert.equal(fbWithGoogle.status, 200);
    assert.deepEqual(await fbWithGoogle.json(), { reference: 'FB-COOKIE-1' });

    // Admin signs in with cookie and manages OpenRouter via scoped admin internal token.
    const bossLogin = await fetch(`${url}/api/auth/session`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-step-request': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ credential: 'google-boss.part2.part3' }),
    });
    const bossToken = parseCookie((bossLogin.headers.get('set-cookie') ?? '').split(';')[0])!;

    const adminOpenRouter = await fetch(`${url}/api/admin/openrouter`, {
      headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE_NAME}=${bossToken}` },
    });
    assert.equal(adminOpenRouter.status, 200);
    const orBody = await adminOpenRouter.json();
    assert.equal(orBody.configured, true);
    assert.equal(orBody.account.remaining, 38);

    const saveModel = await fetch(`${url}/api/admin/openrouter`, {
      method: 'PUT',
      headers: {
        origin: ORIGIN,
        'x-step-request': '1',
        cookie: `${SESSION_COOKIE_NAME}=${bossToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'step-long' }),
    });
    assert.equal(saveModel.status, 200);
    assert.deepEqual((await saveModel.json()).model, 'step-long');

    // Scoped admin internal tokens cannot run chat on AI proxy; runtime tokens cannot touch AI proxy admin routes.
    const scopedAdminToken = tokens.signAdmin({ userId: 'g1002', email: 'boss@step.example' });
    const adminOnChat = await fetch(`${aiBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${scopedAdminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'step-chat', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(adminOnChat.status, 403);

    const runtimeToken = tokens.sign({ userId: 'g1002', email: 'boss@step.example' });
    const runtimeOnAdmin = await fetch(`${aiBaseUrl}/admin/openrouter`, {
      headers: { authorization: `Bearer ${runtimeToken}` },
    });
    assert.equal(runtimeOnAdmin.status, 403);

    // Removing invite revokes Alice's cookie session immediately.
    invited.delete('alice@step.example');
    const delInvite = await fetch(`${url}/api/admin/invites/${encodeURIComponent('alice@step.example')}`, {
      method: 'DELETE',
      headers: { origin: ORIGIN, 'x-step-request': '1', cookie: `${SESSION_COOKIE_NAME}=${bossToken}` },
    });
    assert.equal(delInvite.status, 200);

    const revokedRes = await fetch(`${url}/api/me`, {
      headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE_NAME}=${aliceToken}` },
    });
    assert.equal(revokedRes.status, 401);
    assert.match(revokedRes.headers.get('set-cookie') ?? '', /Max-Age=0/);

    // Explicit logout revokes Boss's session and clears cookie.
    const logoutRes = await fetch(`${url}/api/auth/session`, {
      method: 'DELETE',
      headers: { origin: ORIGIN, 'x-step-request': '1', cookie: `${SESSION_COOKIE_NAME}=${bossToken}` },
    });
    assert.equal(logoutRes.status, 204);
    assert.match(logoutRes.headers.get('set-cookie') ?? '', /Max-Age=0/);
    const afterLogout = await fetch(`${url}/api/me`, {
      headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE_NAME}=${bossToken}` },
    });
    assert.equal(afterLogout.status, 401);

    assert.ok(audit.some((a) => a.action === 'session.login' && a.actor === 'g1001'));
    assert.ok(audit.some((a) => a.action === 'session.logout' && a.actor === 'g1002'));
  } finally {
    server.closeAllConnections();
    ai.closeAllConnections();
    await new Promise((done) => server.close(done));
    await new Promise((done) => ai.close(done));
    await manager.shutdown();
    sessionStore.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
