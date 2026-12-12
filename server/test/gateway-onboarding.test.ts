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
  }, false);
});
