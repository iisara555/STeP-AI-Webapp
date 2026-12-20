import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import { createGateway } from '../src/gateway/http.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { WebVault } from '../src/gateway/vault.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

// Settings → ความเป็นส่วนตัว → Vault over HTTP: each person reaches only their own Vault, and no route ever answers
// with a password, a user name or an authenticator key.
const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  bob: { userId: 'bob', email: 'bob@step.example', admin: true },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

async function withGateway(
  fn: (ctx: {
    json: (
      who: string,
      path: string,
      method?: string,
      body?: unknown,
    ) => Promise<{ status: number; body: any }>;
    audit: AuditEntry[];
  }) => Promise<void>,
  withVault = true,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-gw-vault-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const audit: AuditEntry[] = [];
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}, DEFAULT_QUOTAS),
    authenticate,
    audit: (entry) => audit.push(entry),
    origin: 'https://step.example',
    heartbeatMs: 60_000,
    ...(withVault ? { vault: new WebVault(dataRoot) } : {}),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const json = async (who: string, path: string, method = 'GET', body?: unknown) => {
    const res = await fetch(url + path, {
      method,
      headers: {
        authorization: `Bearer ${who}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  try {
    await fn({ json, audit });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

test('no Vault configured: Settings shows nothing to do', async () => {
  await withGateway(async ({ json }) => {
    assert.deepEqual((await json('alice', '/api/vault')).body, { enabled: false });
    assert.equal((await json('alice', '/api/vault/setup', 'POST', { pin: '246810' })).status, 404);
  }, false);
});

test('a person sets up, saves, locks and deletes their own Vault; no secret comes back', async () => {
  await withGateway(async ({ json, audit }) => {
    assert.equal((await json('nobody', '/api/vault')).status, 401);
    assert.deepEqual((await json('alice', '/api/vault')).body, {
      enabled: true,
      setUp: false,
      unlocked: false,
      entries: [],
    });
    assert.equal((await json('alice', '/api/vault/setup', 'POST', { pin: '12' })).status, 400);
    assert.equal((await json('alice', '/api/vault/setup', 'POST', { pin: '246810' })).body.unlocked, true);

    const saved = await json('alice', '/api/vault/entries', 'POST', {
      origin: 'https://shop.example/login',
      username: 'alice.s',
      password: 'Pw-synthetic-9',
      otpSecret: 'JBSWY3DPEHPK3PXP',
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.entries[0].origin, 'https://shop.example');
    const text = JSON.stringify(saved.body);
    for (const secret of ['alice.s', 'Pw-synthetic-9', 'JBSWY3DPEHPK3PXP']) assert.ok(!text.includes(secret));
    assert.equal(
      (
        await json('alice', '/api/vault/entries', 'POST', {
          origin: 'http://shop.example',
          username: 'a',
          password: 'b',
        })
      ).status,
      400,
    );

    // Bob (even an administrator) sees his own empty Vault, not Alice's, and cannot delete her entry.
    assert.deepEqual((await json('bob', '/api/vault')).body.entries, []);
    const id = saved.body.entries[0].id;
    assert.equal((await json('bob', `/api/vault/entries/${id}`, 'DELETE')).status, 404);

    assert.equal((await json('alice', '/api/vault/lock', 'POST', {})).body.unlocked, false);
    assert.equal(
      (
        await json('alice', '/api/vault/entries', 'POST', {
          origin: 'https://b.example',
          username: 'a',
          password: 'b',
        })
      ).status,
      423,
      'locked: saving needs the PIN first',
    );
    assert.equal((await json('alice', '/api/vault/unlock', 'POST', { pin: '000000' })).status, 403);
    assert.equal((await json('alice', '/api/vault/unlock', 'POST', { pin: '246810' })).body.unlocked, true);
    assert.equal(
      (await json('alice', '/api/vault/pin', 'POST', { pin: '246810', newPin: '13572468' })).status,
      200,
    );
    assert.equal((await json('alice', `/api/vault/entries/${id}`, 'DELETE')).body.entries.length, 0);
    assert.deepEqual((await json('alice', '/api/vault', 'DELETE')).body, {
      enabled: true,
      setUp: false,
      unlocked: false,
      entries: [],
    });
    assert.deepEqual(
      audit.filter((a) => a.actor === 'alice').map((a) => a.action),
      ['vault.setup', 'vault.save', 'vault.lock', 'vault.unlock', 'vault.pin', 'vault.remove', 'vault.reset'],
    );
  });
});
