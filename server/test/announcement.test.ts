import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnnouncementStore } from '../src/gateway/announcement.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import { createGateway } from '../src/gateway/http.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

// The organization's announcement bar: an administrator writes it, every signed-in employee reads it between its
// Thai start and end days, and nobody else can write it. Synthetic accounts only.
const PEOPLE: Record<string, Identity> = {
  admin: { userId: 'u-admin', email: 'Admin@step.example', admin: true },
  staff: { userId: 'u-staff', email: 'staff@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

test('AnnouncementStore shows an announcement only within its Thai days and stores it privately', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-announcement-'));
  try {
    // 2026-12-23 23:30 in Bangkok is still 16:30 UTC.
    const clock = { now: Date.parse('2026-12-23T16:30:00Z') };
    const store = new AnnouncementStore(dir, () => clock.now);
    assert.equal(await store.active(), null);

    const saved = await store.save(
      { title: 'สัปดาห์นี้ลองโมเดลใหม่ได้เต็มที่', startsOn: '2026-12-24', endsOn: '2026-12-31' },
      'Admin@Step.Example',
    );
    assert.equal(saved.updatedBy, 'admin@step.example');
    assert.equal(saved.message, '');
    assert.equal((await stat(join(dir, 'announcement.json'))).mode & 0o777, 0o600);
    assert.equal(await store.active(), null, 'not before its first day (Thai time)');

    clock.now = Date.parse('2026-12-23T17:00:00Z'); // 00:00 on 24 Dec in Bangkok
    assert.deepEqual(await new AnnouncementStore(dir, () => clock.now).active(), {
      id: saved.id,
      title: 'สัปดาห์นี้ลองโมเดลใหม่ได้เต็มที่',
      message: '',
      endsOn: '2026-12-31',
    });

    clock.now = Date.parse('2026-12-31T17:00:00Z'); // 1 Jan in Bangkok
    assert.equal(await new AnnouncementStore(dir, () => clock.now).active(), null, 'gone after its last day');

    const again = await store.save(
      { title: 'อีกเรื่อง', startsOn: '2027-01-01', endsOn: '2027-01-01' },
      'a@b.c',
    );
    assert.notEqual(again.id, saved.id, 'a new announcement shows again to people who closed the old one');

    await assert.rejects(() =>
      store.save({ title: '', startsOn: '2027-01-01', endsOn: '2027-01-02' }, 'a@b.c'),
    );
    await assert.rejects(() =>
      store.save({ title: 'x', startsOn: '2027-01-05', endsOn: '2027-01-02' }, 'a@b.c'),
    );
    await assert.rejects(() =>
      store.save({ title: 'x'.repeat(81), startsOn: '2027-01-01', endsOn: '2027-01-02' }, 'a@b.c'),
    );

    await store.clear();
    assert.equal(await store.get(), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Only an administrator writes the announcement; every employee reads it while it runs', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-announcement-gw-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const audit: AuditEntry[] = [];
  const now = Date.parse('2026-12-23T03:00:00Z');
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}, DEFAULT_QUOTAS),
    authenticate,
    audit: (entry) => audit.push(entry),
    origin: 'https://step.example',
    heartbeatMs: 60_000,
    announcement: new AnnouncementStore(dataRoot, () => now),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, path: string, init: RequestInit = {}) =>
    fetch(url + path, {
      ...init,
      headers: {
        ...(who ? { authorization: `Bearer ${who}` } : {}),
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
  const body = JSON.stringify({
    title: 'สัปดาห์นี้ลองโมเดลใหม่ได้เต็มที่',
    message: 'ใช้ได้ทุกคนถึงวันศุกร์',
    startsOn: '2026-12-23',
    endsOn: '2026-12-27',
  });
  try {
    assert.deepEqual(await (await call('staff', '/api/announcement')).json(), { announcement: null });
    assert.equal((await call('', '/api/announcement')).status, 401);

    for (const method of ['GET', 'PUT', 'DELETE'])
      assert.equal(
        (await call('staff', '/api/admin/announcement', { method, ...(method === 'PUT' ? { body } : {}) }))
          .status,
        403,
        `staff ${method}`,
      );

    const bad = await call('admin', '/api/admin/announcement', {
      method: 'PUT',
      body: JSON.stringify({ title: 'x', startsOn: '2026-12-27', endsOn: '2026-12-23' }),
    });
    assert.equal(bad.status, 400);
    const extra = await call('admin', '/api/admin/announcement', {
      method: 'PUT',
      body: JSON.stringify({ ...JSON.parse(body), html: '<b>x</b>' }),
    });
    assert.equal(extra.status, 400, 'unknown fields are refused');

    const put = await call('admin', '/api/admin/announcement', { method: 'PUT', body });
    assert.equal(put.status, 200);
    const saved = (await put.json()).announcement;
    assert.equal(saved.updatedBy, 'admin@step.example');

    const seen = (await (await call('staff', '/api/announcement')).json()).announcement;
    assert.deepEqual(seen, {
      id: saved.id,
      title: 'สัปดาห์นี้ลองโมเดลใหม่ได้เต็มที่',
      message: 'ใช้ได้ทุกคนถึงวันศุกร์',
      endsOn: '2026-12-27',
    });
    assert.equal('updatedBy' in seen, false, 'employees do not see who wrote it');

    assert.equal((await call('admin', '/api/admin/announcement', { method: 'DELETE' })).status, 200);
    assert.deepEqual(await (await call('staff', '/api/announcement')).json(), { announcement: null });
    assert.deepEqual(
      audit.filter((e) => e.action === 'admin.announcement').map((e) => e.outcome),
      ['saved', 'cleared'],
    );
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
