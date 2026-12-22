import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorView } from '../../packages/harness-core/src/index.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { QuotaStore } from '../src/gateway/quota-store.ts';
import { bangkokDay } from '../src/gateway/thai-time.ts';
import { DEFAULT_QUOTAS, GatewayError, RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'alice', email: 'alice@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

async function withGateway(
  fn: (ctx: {
    url: string;
    call: (who: string, path: string, init?: RequestInit) => Promise<Response>;
    runtime: ReturnType<typeof heldDriver>;
    runs: RunService;
    quotaStore: QuotaStore;
    server: ReturnType<typeof createGateway>;
  }) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-drain-'));
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const quotaStore = new QuotaStore(join(dataRoot, 'quotas.sqlite'));
  const audit: AuditEntry[] = [];
  const runs = new RunService(manager, (e) => audit.push(e), DEFAULT_QUOTAS, Date.now, quotaStore);
  const server = createGateway({
    manager,
    runs,
    authenticate,
    audit: (e) => audit.push(e),
    origin: 'https://step.example',
    heartbeatMs: 60_000,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, path: string, init: RequestInit = {}) =>
    fetch(url + path, {
      ...init,
      headers: {
        authorization: `Bearer ${who}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers as Record<string, string>),
      },
    });
  try {
    await fn({ url, call, runtime, runs, quotaStore, server });
  } finally {
    server.closeStreams();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    quotaStore.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

test('healthz reports 200 before drain and 503 with Retry-After after beginDrain', async () => {
  await withGateway(async ({ url, server }) => {
    const ok = await fetch(`${url}/healthz`);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true });

    server.beginDrain();

    const draining = await fetch(`${url}/healthz`);
    assert.equal(draining.status, 503);
    assert.equal(draining.headers.get('retry-after'), '5');
    assert.deepEqual(await draining.json(), { ok: false, draining: true });
  });
});

test('in-flight runs finish cleanly while new runs fail with 503 GATEWAY_DRAINING without charging quota', async () => {
  await withGateway(async ({ url, call, runtime, runs, quotaStore, server }) => {
    const wsRes = await call('alice', '/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name: 'งานทดสอบ' }),
    });
    assert.equal(wsRes.status, 200);
    const { id: workspaceId } = (await wsRes.json()) as { id: string };

    const streamRes = await fetch(`${url}/api/workspaces/${workspaceId}/events`, {
      headers: { authorization: 'Bearer alice' },
    });
    assert.equal(streamRes.status, 200);
    const reader = streamRes.body!.pipeThrough(new TextDecoderStream()).getReader();

    const started = await call('alice', `/api/workspaces/${workspaceId}/runs`, {
      method: 'POST',
      body: JSON.stringify({ text: 'งานก่อน drain' }),
    });
    assert.equal(started.status, 202);
    const run = (await started.json()) as { id: string; sessionId: string };
    const deadline = Date.now() + 3_000;
    while (runtime.asks.length === 0 && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 15));
    }
    assert.equal(runtime.asks.length, 1);
    const day = bangkokDay();
    assert.equal(quotaStore.used('alice', day), 1);

    server.beginDrain();

    const rejected = await call('alice', `/api/workspaces/${workspaceId}/runs`, {
      method: 'POST',
      body: JSON.stringify({ text: 'งานระหว่าง drain' }),
    });
    assert.equal(rejected.status, 503);
    assert.equal(rejected.headers.get('retry-after'), '5');
    assert.deepEqual(await rejected.json(), { code: 'GATEWAY_DRAINING' });
    assert.equal(quotaStore.used('alice', day), 1);
    assert.equal(runs.stats().active, 1);

    // Timeout while the held run is still active returns false cleanly.
    assert.equal(await runs.waitForIdle(25), false);

    // Releasing the active run completes it, delivers the SSE event, and resolves waitForIdle(true).
    const idlePromise = runs.waitForIdle(5_000);
    runtime.answer(run.sessionId, 'คำตอบสำเร็จ');
    assert.equal(await idlePromise, true);
    assert.equal(runs.stats().active, 0);

    let received = '';
    while (!received.includes('"status":"done"')) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value;
    }
    assert.match(received, /"status":"done"/);
    assert.match(received, /คำตอบสำเร็จ/);

    // Closing SSE streams sends retry guidance and clean EOF.
    server.closeStreams();
    let tail = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      tail += value;
    }
    assert.match(tail, /retry: 2000/);
  });
});

test('new SSE streams return 503 when draining with no active runs, and reserveDaily refuses without charging quota', async () => {
  await withGateway(async ({ url, call, runs, quotaStore, server }) => {
    const wsRes = await call('alice', '/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name: 'งานทดสอบ SSE' }),
    });
    assert.equal(wsRes.status, 200);
    const { id: workspaceId } = (await wsRes.json()) as { id: string };

    server.beginDrain();

    const sse = await fetch(`${url}/api/workspaces/${workspaceId}/events`, {
      headers: { authorization: 'Bearer alice' },
    });
    assert.equal(sse.status, 503);
    assert.equal(sse.headers.get('retry-after'), '5');
    assert.deepEqual(await sse.json(), { code: 'GATEWAY_DRAINING' });

    const day = bangkokDay();
    assert.throws(
      () => runs.reserveDaily('alice', 'alice@step.example'),
      (err: unknown) => err instanceof GatewayError && err.code === 'GATEWAY_DRAINING',
    );
    assert.equal(quotaStore.used('alice', day), 0);

    const view = errorView('GATEWAY_DRAINING');
    assert.equal(view.retry, true);
    assert.match(view.title, /อัปเดต/);
  });
});
