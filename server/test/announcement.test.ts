// The staff announcement (docs/announcement.md): the administrator saves one card (a 16:9 picture, a headline and a
// short line) with a first and last Bangkok day; every signed-in person sees it on the start page in that window until
// they close it, and a changed card shows again to people who closed the old one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdminPolicyStore } from '../src/gateway/admin-policy.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { OnboardingStore } from '../src/gateway/onboarding.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const PEOPLE: Record<string, Identity> = {
  root: { userId: 'root', email: 'root@step.example', admin: true },
  alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  bob: { userId: 'bob', email: 'bob@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;
/** A tiny synthetic JPEG: start and end markers around filler bytes. */
const jpeg = (fill = 1) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(64).fill(fill), 0xff, 0xd9]);

type Call = (
  who: string,
  path: string,
  init?: RequestInit & { bytes?: Uint8Array<ArrayBuffer> },
) => Promise<Response>;

async function withGateway(
  fn: (
    call: Call,
    ctx: { dataRoot: string; setNow: (iso: string) => void; audit: AuditEntry[] },
  ) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-announcement-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  // 2026-12-23 10:00 in Bangkok.
  let now = Date.parse('2026-12-23T03:00:00Z');
  const audit: AuditEntry[] = [];
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}, DEFAULT_QUOTAS),
    authenticate,
    audit: (entry) => audit.push(entry),
    origin: 'https://step.example',
    heartbeatMs: 60_000,
    now: () => now,
    onboarding: new OnboardingStore(dataRoot, () => now),
    adminPolicy: new AdminPolicyStore(dataRoot),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call: Call = (who, path, init = {}) =>
    fetch(url + path, {
      ...init,
      body: init.bytes ?? init.body,
      headers: {
        authorization: `Bearer ${who}`,
        ...(init.bytes
          ? { 'content-type': 'application/octet-stream' }
          : init.body
            ? { 'content-type': 'application/json' }
            : {}),
      },
    });
  try {
    await fn(call, { dataRoot, setNow: (iso) => void (now = Date.parse(iso)), audit });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

const put = (body: unknown): RequestInit => ({ method: 'PUT', body: JSON.stringify(body) });
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const card = {
  headline: 'สัปดาห์นี้ลองโมเดลใหม่ได้',
  text: 'ใช้ได้ถึงวันศุกร์',
  from: '2026-12-23',
  until: '2026-12-27',
};
const shown = async (call: Call, who: string) =>
  ((await (await call(who, '/api/announcement')).json()) as { announcement: Record<string, unknown> | null })
    .announcement;

test('only an administrator sets the announcement; everyone signed in sees it between its days', async () => {
  await withGateway(async (call, { setNow, audit }) => {
    assert.equal(await shown(call, 'alice'), null);
    assert.equal((await call('nobody', '/api/announcement')).status, 401);
    assert.equal((await call('alice', '/api/admin/announcement')).status, 403);
    assert.equal((await call('alice', '/api/admin/announcement', put(card))).status, 403);
    assert.equal(
      (await call('alice', '/api/admin/announcement/image', { method: 'PUT', bytes: jpeg() })).status,
      403,
    );

    const saved = await call(
      'root',
      '/api/admin/announcement',
      put({ ...card, text: '  ใช้ได้\n ถึงวันศุกร์ ' }),
    );
    assert.equal(saved.status, 200);
    const admin = (await saved.json()) as { today: string; announcement: Record<string, unknown> };
    assert.equal(admin.today, '2026-12-23');
    assert.equal(admin.announcement.text, 'ใช้ได้ ถึงวันศุกร์');
    assert.equal(admin.announcement.image, null);
    assert.deepEqual(audit.at(-1), { actor: 'root', action: 'admin.announcement', outcome: 'saved' });

    const seen = await shown(call, 'alice');
    assert.deepEqual(Object.keys(seen ?? {}).sort(), ['headline', 'id', 'image', 'text']);
    assert.equal(seen?.headline, card.headline);

    // The last day (Bangkok time) still shows; the next day it is gone by itself, and before the first day too.
    setNow('2026-12-27T16:59:00Z');
    assert.ok(await shown(call, 'bob'));
    setNow('2026-12-27T17:00:00Z');
    assert.equal(await shown(call, 'bob'), null);
    setNow('2026-12-22T16:59:00Z');
    assert.equal(await shown(call, 'bob'), null);
  });
});

test('closing hides it for that person only, and a changed card shows again', async () => {
  await withGateway(async (call) => {
    await call('root', '/api/admin/announcement', put(card));
    const first = await shown(call, 'alice');
    assert.equal((await call('alice', '/api/announcement/dismiss', post({ id: first?.id }))).status, 200);
    assert.equal(await shown(call, 'alice'), null);
    assert.ok(await shown(call, 'bob'));

    // New dates only: still closed.
    await call('root', '/api/admin/announcement', put({ ...card, until: '2026-12-30' }));
    assert.equal(await shown(call, 'alice'), null);
    // New words: shows again.
    await call('root', '/api/admin/announcement', put({ ...card, headline: 'ต่อเวลาถึงสิ้นปี' }));
    assert.equal((await shown(call, 'alice'))?.headline, 'ต่อเวลาถึงสิ้นปี');

    for (const body of [{}, { id: 'x' }, { id: first?.id, extra: 1 }])
      assert.equal((await call('alice', '/api/announcement/dismiss', post(body))).status, 400);

    assert.equal((await call('root', '/api/admin/announcement', { method: 'DELETE' })).status, 200);
    assert.equal(await shown(call, 'bob'), null);
  });
});

test('the card is checked: a headline, short text, real days in order, no extra fields', async () => {
  await withGateway(async (call) => {
    for (const body of [
      { ...card, headline: '   ' },
      { ...card, headline: 'ก'.repeat(81) },
      { ...card, text: 'ก'.repeat(161) },
      { ...card, from: '2026-12-28' },
      { ...card, until: '2026-02-30' },
      { ...card, from: '23/12/2026' },
      { ...card, image: 'not-an-id' },
      { ...card, image: 'a'.repeat(32) },
      { ...card, link: 'https://example.com' },
    ])
      assert.equal(
        (await call('root', '/api/admin/announcement', put(body))).status,
        400,
        JSON.stringify(body),
      );
    assert.equal(await shown(call, 'alice'), null);
  });
});

test('the picture: JPEG only, kept privately, served only while it belongs to the saved card', async () => {
  await withGateway(async (call, { dataRoot }) => {
    assert.equal(
      (
        await call('root', '/api/admin/announcement/image', {
          method: 'PUT',
          bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]),
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await call('root', '/api/admin/announcement/image', {
          method: 'PUT',
          bytes: new Uint8Array(1_000_001),
        })
      ).status,
      413,
    );
    const up = await call('root', '/api/admin/announcement/image', { method: 'PUT', bytes: jpeg(1) });
    assert.equal(up.status, 200);
    const { image } = (await up.json()) as { image: string };
    assert.match(image, /^[a-f0-9]{32}$/);
    // Not part of a saved card yet: nobody can read it.
    assert.equal((await call('alice', `/api/announcement/image/${image}`)).status, 404);

    await call('root', '/api/admin/announcement', put({ ...card, image }));
    assert.equal((await shown(call, 'alice'))?.image, image);
    const served = await call('alice', `/api/announcement/image/${image}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), jpeg(1));
    const file = join(dataRoot, 'announcement', `${image}.jpg`);
    assert.equal((await stat(file)).mode & 0o777, 0o600);

    // A new picture replaces the old one on disk; the old one is no longer served.
    const second = (
      (await (
        await call('root', '/api/admin/announcement/image', { method: 'PUT', bytes: jpeg(2) })
      ).json()) as { image: string }
    ).image;
    await call('root', '/api/admin/announcement', put({ ...card, image: second }));
    assert.equal((await call('alice', `/api/announcement/image/${image}`)).status, 404);
    assert.deepEqual(await readdir(join(dataRoot, 'announcement')), [`${second}.jpg`]);

    // Removing the card removes its picture too.
    await call('root', '/api/admin/announcement', { method: 'DELETE' });
    assert.deepEqual(await readdir(join(dataRoot, 'announcement')), []);
    const policy = JSON.parse(await readFile(join(dataRoot, 'admin-policy.json'), 'utf8'));
    assert.equal(policy.announcement, null);
  });
});
