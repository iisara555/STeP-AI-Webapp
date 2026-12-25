import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { OnboardingStore } from '../src/gateway/onboarding.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

// The first-time tour shows once per person: the Gateway keeps who has seen which version, with the account rather
// than in one browser, so a new phone or a cleared browser does not show it again.
const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  bob: { userId: 'bob', email: 'bob@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

async function withGateway(
  fn: (
    call: (who: string, path: string, init?: RequestInit) => Promise<Response>,
    dataRoot: string,
  ) => Promise<void>,
  keepsRecord = true,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-onboarding-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}, DEFAULT_QUOTAS),
    authenticate,
    audit: () => {},
    origin: 'https://step.example',
    heartbeatMs: 60_000,
    ...(keepsRecord ? { onboarding: new OnboardingStore(dataRoot) } : {}),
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
    await fn(call, dataRoot);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

const put = (body: unknown): RequestInit => ({ method: 'PUT', body: JSON.stringify(body) });

test('each person sees the tour once: the Gateway keeps the version they saw, for them alone', async () => {
  await withGateway(async (call, dataRoot) => {
    assert.deepEqual(await (await call('alice', '/api/onboarding')).json(), { tour: 0 });
    assert.equal((await call('nobody', '/api/onboarding')).status, 401);

    const seen = await call('alice', '/api/onboarding', put({ tour: 2 }));
    assert.equal(seen.status, 200);
    assert.deepEqual(await seen.json(), { tour: 2 });
    assert.deepEqual(await (await call('alice', '/api/onboarding')).json(), { tour: 2 });
    // Someone else has not seen it because Alice has.
    assert.deepEqual(await (await call('bob', '/api/onboarding')).json(), { tour: 0 });

    // An old tab finishing an older tour never brings a newer one back.
    assert.deepEqual(await (await call('alice', '/api/onboarding', put({ tour: 1 }))).json(), { tour: 2 });

    // One private file in the person's own folder, outside every Workspace.
    const file = join(dataRoot, 'users', 'alice', 'onboarding.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const stored = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(stored.tour.version, 2);
    assert.match(stored.tour.at, /^\d{4}-\d\d-\d\dT/);
  });
});

test('the tour record takes only a version number, and a damaged file reads as never seen', async () => {
  await withGateway(async (call, dataRoot) => {
    for (const body of [
      {},
      { tour: 0 },
      { tour: 1.5 },
      { tour: '1' },
      { tour: 1, extra: true },
      { tour: 5000 },
    ])
      assert.equal((await call('alice', '/api/onboarding', put(body))).status, 400, JSON.stringify(body));
    assert.deepEqual(await (await call('alice', '/api/onboarding')).json(), { tour: 0 });

    await call('bob', '/api/onboarding', put({ tour: 1 }));
    await writeFile(join(dataRoot, 'users', 'bob', 'onboarding.json'), '{"tour":"x"}');
    assert.deepEqual(await (await call('bob', '/api/onboarding')).json(), { tour: 0 });
  });
});

test('a Gateway that keeps no record says so, and the web then never opens the tour by itself', async () => {
  await withGateway(async (call) => {
    assert.deepEqual(await (await call('alice', '/api/onboarding')).json(), { tour: null });
    assert.equal((await call('alice', '/api/onboarding', put({ tour: 1 }))).status, 404);
    assert.deepEqual(await (await call('alice', '/api/onboarding/setup')).json(), { setup: null });
    assert.equal((await call('alice', '/api/onboarding/setup', put({ setup: 1 }))).status, 404);
  }, false);
});

test('first-time setup wizard status is isolated per user, monotonic, and validated', async () => {
  await withGateway(async (call, dataRoot) => {
    assert.deepEqual(await (await call('alice', '/api/onboarding/setup')).json(), { setup: 0 });
    assert.equal((await call('nobody', '/api/onboarding/setup')).status, 401);

    const saved = await call('alice', '/api/onboarding/setup', put({ setup: 2 }));
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { setup: 2 });
    assert.deepEqual(await (await call('alice', '/api/onboarding/setup')).json(), { setup: 2 });
    assert.deepEqual(await (await call('bob', '/api/onboarding/setup')).json(), { setup: 0 });
    // An older version never downgrades a newer version, and tour status remains independent.
    assert.deepEqual(await (await call('alice', '/api/onboarding/setup', put({ setup: 1 }))).json(), {
      setup: 2,
    });
    assert.deepEqual(await (await call('alice', '/api/onboarding')).json(), { tour: 0 });

    for (const bad of [{}, { setup: 0 }, { setup: 1.5 }, { setup: '1' }, { setup: 1, extra: true }]) {
      assert.equal((await call('alice', '/api/onboarding/setup', put(bad))).status, 400, JSON.stringify(bad));
    }

    const stored = JSON.parse(await readFile(join(dataRoot, 'users', 'alice', 'onboarding.json'), 'utf8'));
    assert.equal(stored.setup.version, 2);
    assert.match(stored.setup.at, /^\d{4}-\d\d-\d\dT/);
  });
});

test('"มีอะไรใหม่" remembers the newest note each person saw: per user, monotonic, validated', async () => {
  await withGateway(async (call, dataRoot) => {
    assert.deepEqual(await (await call('alice', '/api/onboarding/whats-new')).json(), { whatsNew: 0 });
    assert.equal((await call('nobody', '/api/onboarding/whats-new')).status, 401);

    const saved = await call('alice', '/api/onboarding/whats-new', put({ whatsNew: 3 }));
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { whatsNew: 3 });
    assert.deepEqual(await (await call('bob', '/api/onboarding/whats-new')).json(), { whatsNew: 0 });
    // An old tab that still holds fewer notes never takes the dot back.
    assert.deepEqual(await (await call('alice', '/api/onboarding/whats-new', put({ whatsNew: 2 }))).json(), {
      whatsNew: 3,
    });
    // The tour and setup records are untouched.
    assert.deepEqual(await (await call('alice', '/api/onboarding')).json(), { tour: 0 });
    assert.deepEqual(await (await call('alice', '/api/onboarding/setup')).json(), { setup: 0 });

    for (const bad of [{}, { whatsNew: 0 }, { whatsNew: 1.5 }, { whatsNew: '1' }, { whatsNew: 1, x: 1 }]) {
      assert.equal(
        (await call('alice', '/api/onboarding/whats-new', put(bad))).status,
        400,
        JSON.stringify(bad),
      );
    }
    const stored = JSON.parse(await readFile(join(dataRoot, 'users', 'alice', 'onboarding.json'), 'utf8'));
    assert.equal(stored.whatsNew.version, 3);
  });
});

test('a Gateway that keeps no "มีอะไรใหม่" record says so', async () => {
  await withGateway(async (call) => {
    assert.deepEqual(await (await call('alice', '/api/onboarding/whats-new')).json(), { whatsNew: null });
    assert.equal((await call('alice', '/api/onboarding/whats-new', put({ whatsNew: 1 }))).status, 404);
  }, false);
});
