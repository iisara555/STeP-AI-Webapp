// Sign-in limits behind the local proxy (docs/performance/BOTTLENECK_ANALYSIS.md, B-05). Every request reaches the
// Gateway from nginx on loopback, so limits kept per socket address were shared by all staff: fifteen bad credentials
// from anyone locked everyone out of signing in for a minute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../src/gateway/http.ts';
import { RunService } from '../src/gateway/runs.ts';
import { SessionStore } from '../src/gateway/sessions.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const ORIGIN = 'https://app.step.example';

async function gateway(trustProxy: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'step-auth-rate-'));
  const sessions = new SessionStore(join(dir, 'sessions.sqlite'));
  const manager = new RuntimeManager({ dataRoot: dir, driver: heldDriver().driver });
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}),
    origin: ORIGIN,
    audit: () => {},
    trustProxy,
    authenticate: async (h) =>
      h === 'Bearer alice-id' ? { userId: 'g1001', email: 'alice@step.example', admin: false } : null,
    sessions: { store: sessions, invited: () => new Set(['alice@step.example']), secure: false },
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const signIn = (credential: string, forwardedFor?: string) =>
    fetch(`${base}/api/auth/session`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'x-step-request': '1',
        'content-type': 'application/json',
        ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
      },
      body: JSON.stringify({ credential }),
    });
  return {
    signIn,
    close: async () => {
      server.closeAllConnections();
      server.close();
      sessions.close();
      await manager.shutdown();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('bad credentials from one address are limited, but a valid sign-in from the same address still works', async () => {
  const g = await gateway(false);
  try {
    let limited = false;
    for (let i = 0; i < 20 && !limited; i++) limited = (await g.signIn('bad')).status === 429;
    assert.equal(limited, true, 'repeated bad credentials are answered RATE_LIMITED');
    // The person next to the attacker (same office NAT, same proxy) signs in normally.
    assert.equal((await g.signIn('alice-id')).status, 200);
  } finally {
    await g.close();
  }
});

test('behind a trusted local proxy, limits are kept per forwarded address', async () => {
  const g = await gateway(true);
  try {
    for (let i = 0; i < 16; i++) await g.signIn('bad', '203.0.113.9');
    assert.equal((await g.signIn('bad', '203.0.113.9')).status, 429);
    // Another address behind the same proxy is not affected by the first one's failures.
    assert.equal((await g.signIn('bad', '198.51.100.7')).status, 401);
    // The proxy appends the address it saw last: a client-supplied first entry cannot pick someone else's bucket.
    assert.equal((await g.signIn('bad', '198.51.100.7, 203.0.113.9')).status, 429);
  } finally {
    await g.close();
  }
});
