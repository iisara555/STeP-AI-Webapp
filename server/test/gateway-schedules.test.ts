import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as copy from '../../packages/harness-core/src/schedules.ts';
import * as engineCron from '../../harness/desktop/electron/cron-schedule.ts';
import * as engineSchedules from '../../harness/desktop/src/schedules.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { GatewayError, RunService, type Run } from '../src/gateway/runs.ts';
import { CATCH_UP_MS, ScheduleService, type ScheduleOptions } from '../src/gateway/schedules.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const WS = 'ws_' + '1'.repeat(32);
const PASS = (text: string) => ({ action: 'pass', containsPersonalData: false, redactedText: text });
const HOUR = 3600_000;
const tick = () => new Promise((done) => setTimeout(done, 5));

/** A Gateway stand-in that records what a schedule asked for and finishes runs when the test says so. */
function fakeRuns() {
  const started: { actor: string; workspaceId: string; input: unknown }[] = [];
  const status = new Map<string, Run>();
  let n = 0;
  return {
    started,
    status,
    fail: undefined as string | undefined,
    async start(actor: string, workspaceId: string, input: unknown): Promise<Run> {
      if (this.fail) throw new GatewayError(this.fail);
      started.push({ actor, workspaceId, input });
      const run: Run = {
        id: `run_${String(++n).padStart(32, '0')}`,
        workspaceId,
        sessionId: `s${n}`,
        status: 'running',
        startedAt: new Date(0).toISOString(),
      };
      status.set(run.id, run);
      return run;
    },
    get(_actor: string, _workspaceId: string, runId: string) {
      const run = status.get(runId);
      if (!run) throw new GatewayError('RUN_NOT_FOUND');
      return run;
    },
    cancel(_actor: string, _workspaceId: string, runId: string) {
      this.finish(runId, 'cancelled');
    },
    finish(runId: string, to: Run['status'], code?: string) {
      status.set(runId, { ...status.get(runId)!, status: to, ...(code ? { code } : {}) });
    },
  };
}

async function service(
  dataRoot: string,
  overrides: Partial<ScheduleOptions> & { clock?: { now: number } } = {},
) {
  const runs = fakeRuns();
  const audit: AuditEntry[] = [];
  const remembered = new Map<string, string>();
  const clock = overrides.clock ?? { now: Date.UTC(2026, 10, 30, 1, 0) };
  const schedules = new ScheduleService({
    dataRoot,
    runs,
    workspace: async (_actor, id) => {
      if (id !== WS) throw new GatewayError('WORKSPACE_NOT_FOUND');
    },
    privacy: PASS,
    invited: async (email) => email.endsWith('@step.example'),
    remember: (userId, email) => remembered.set(userId, email),
    audit: (entry) => audit.push(entry),
    now: () => clock.now,
    tickMs: 3_600_000,
    pollMs: 1,
    ...overrides,
  });
  return { schedules, runs, audit, remembered, clock };
}

const task = {
  name: 'สรุปงานเช้า',
  query: 'ร่างสรุปงานที่ต้องทำวันนี้',
  schedule: '30 1 * * 1-5',
  workspaceId: WS,
};

test('the schedule copy matches the pinned engine (Desktop v0.6.47)', () => {
  const now = Date.UTC(2026, 10, 29, 23, 59);
  for (const cron of [
    '0 1 * * *',
    '30 1 * * 1-5',
    '0 * * * *',
    '15 9 * * 0,6',
    '*/20 2-4 * * 3',
    '0 0 1 * *',
  ])
    assert.equal(copy.nextCron(cron, now), engineCron.nextCron(cron, now), cron);
  for (const bad of ['', '61 1 * * *', '* * *', 'a b c d e']) {
    assert.throws(() => engineCron.nextCron(bad, now), bad);
    assert.throws(() => copy.nextCron(bad, now), bad);
  }
  const day = new Date(now);
  for (const choice of [
    { repeat: 'daily', time: '08:30', days: [] },
    { repeat: 'weekdays', time: '07:00', days: [] },
    { repeat: 'days', time: '16:45', days: [1, 3, 5] },
    { repeat: 'hourly', time: '00:10', days: [] },
  ] as const) {
    const cron = copy.toCron({ ...choice, days: [...choice.days] }, day);
    assert.equal(cron, engineSchedules.toCron({ ...choice, days: [...choice.days] }, day));
    assert.deepEqual(copy.fromCron(cron, day), engineSchedules.fromCron(cron, day));
    assert.deepEqual(copy.describeSchedule(cron, day), engineSchedules.describeSchedule(cron, day));
  }
  assert.deepEqual(
    copy.SCHEDULE_TEMPLATES.map(({ id, name, query, choice }) => ({ id, name, query, choice })),
    engineSchedules.SCHEDULE_TEMPLATES.map(({ id, name, query, choice }) => ({ id, name, query, choice })),
  );
});

test('a task runs when its time comes, as a draft in a conversation named after it', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-schedules-'));
  try {
    const { schedules, runs, audit, remembered, clock } = await service(dataRoot);
    await schedules.start();
    const saved = await schedules.save('alice', 'alice@step.example', task);
    assert.equal(saved.nextAt, Date.UTC(2026, 10, 30, 1, 30));
    assert.equal('email' in saved, false, 'the owner email is never sent back');

    await schedules.tick();
    assert.equal(runs.started.length, 0, 'not yet');
    clock.now = Date.UTC(2026, 10, 30, 1, 30, 5);
    await schedules.tick();
    assert.deepEqual(runs.started, [
      { actor: 'alice', workspaceId: WS, input: { text: task.query, scheduled: { title: task.name } } },
    ]);
    assert.equal(remembered.get('alice'), 'alice@step.example');
    await schedules.tick();
    assert.equal(runs.started.length, 1, 'once per time');

    let { tasks, runs: history } = await schedules.list('alice');
    assert.equal(tasks[0].nextAt, Date.UTC(2026, 11, 1, 1, 30));
    assert.equal(history[0].status, 'running');
    runs.finish(history[0].runId!, 'done');
    for (let i = 0; i < 50 && history[0].status === 'running'; i++) {
      await tick();
      ({ runs: history } = await schedules.list('alice'));
    }
    assert.equal(history[0].status, 'review');
    assert.equal(history[0].sessionId, 's1');

    // The file sits outside every Workspace and only the service user can read it.
    const file = join(dataRoot, 'users', 'alice', 'schedules.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    // The audit says who and what happened, never the task's name or request.
    const logged = JSON.stringify(audit);
    assert.ok(!logged.includes(task.name) && !logged.includes(task.query) && !logged.includes('@'));
    assert.deepEqual(
      audit.map((e) => [e.action, e.outcome]),
      [
        ['schedule.create', 'saved'],
        ['schedule.run', 'started'],
      ],
    );
    assert.deepEqual(await schedules.list('bob'), { tasks: [], runs: [] }, 'one person never sees another’s');
    await schedules.stop();
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('saving checks the request for personal data, the time, the Workspace and the limit', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-schedules-'));
  try {
    const { schedules } = await service(dataRoot, {
      privacy: (text) => (text.includes('0812345678') ? { action: 'block' } : PASS(text)),
    });
    const code = (promise: Promise<unknown>) =>
      promise.then(
        () => 'ok',
        (error) => error.code ?? error.name,
      );
    assert.equal(
      await code(schedules.save('alice', 'a@step.example', { ...task, query: 'โทรหา 0812345678' })),
      'PRIVACY_REVIEW_REQUIRED',
    );
    assert.equal(
      await code(schedules.save('alice', 'a@step.example', { ...task, schedule: '99 * * * *' })),
      'CRON_INVALID',
    );
    assert.equal(
      await code(schedules.save('alice', 'a@step.example', { ...task, workspaceId: 'ws_' + '2'.repeat(32) })),
      'WORKSPACE_NOT_FOUND',
    );
    assert.equal(
      await code(
        schedules.save('alice', 'a@step.example', { ...task, id: '00000000-0000-4000-8000-000000000000' }),
      ),
      'SCHEDULE_NOT_FOUND',
    );
    for (let i = 0; i < 50; i++)
      await schedules.save('alice', 'a@step.example', { ...task, name: `งาน ${i}` });
    assert.equal(await code(schedules.save('alice', 'a@step.example', task)), 'SCHEDULE_LIMIT');
    const [first] = (await schedules.list('alice')).tasks;
    const edited = await schedules.save('alice', 'a@step.example', { ...task, id: first.id, enabled: false });
    assert.equal(edited.id, first.id);
    assert.equal(edited.enabled, false);
    await schedules.remove('alice', first.id);
    assert.equal((await schedules.list('alice')).tasks.length, 49);
    assert.equal(await code(schedules.remove('alice', first.id)), 'SCHEDULE_NOT_FOUND');
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('after a restart: a cut-off run is interrupted, a recent missed time runs once, an old one moves on', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-schedules-'));
  try {
    const clock = { now: Date.UTC(2026, 10, 30, 0, 0) };
    const before = await service(dataRoot, { clock });
    const old = await before.schedules.save('alice', 'alice@step.example', {
      ...task,
      name: 'เก่า',
      schedule: '0 1 * * *',
    });
    const recent = await before.schedules.save('alice', 'alice@step.example', {
      ...task,
      name: 'ล่าสุด',
      schedule: '0 2 * * *',
    });
    const cut = await before.schedules.save('alice', 'alice@step.example', {
      ...task,
      name: 'ค้าง',
      schedule: '0 3 * * *',
    });
    await before.schedules.runNow('alice', cut.id);
    await before.schedules.stop();

    // The Gateway was down from 00:00 until 13:30: 01:00 is 12.5 h ago, 02:00 11.5 h, 03:00 10.5 h.
    clock.now = Date.UTC(2026, 10, 30, 13, 30);
    assert.ok(clock.now - Date.UTC(2026, 10, 30, 1) > CATCH_UP_MS);
    const after = await service(dataRoot, { clock });
    await after.schedules.start();
    const { tasks, runs: history } = await after.schedules.list('alice');
    assert.equal(history[0].status, 'interrupted');
    const byId = new Map(tasks.map((t) => [t.id, t]));
    assert.equal(byId.get(old.id)!.nextAt, Date.UTC(2026, 11, 1, 1), 'over 12 hours: moves on');
    assert.equal(byId.get(cut.id)!.nextAt, Date.UTC(2026, 11, 1, 3), 'cut off: never replayed');
    assert.equal(byId.get(recent.id)!.nextAt, Date.UTC(2026, 10, 30, 2), 'within 12 hours: still due');
    await after.schedules.tick();
    assert.deepEqual(
      after.runs.started.map((s) => (s.input as { scheduled: { title: string } }).scheduled.title),
      ['ล่าสุด'],
    );
    await after.schedules.stop();
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('a person no longer invited, or a run the Gateway refuses, is recorded as an error with its code', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-schedules-'));
  try {
    const { schedules, runs } = await service(dataRoot);
    const left = await schedules.save('carol', 'carol@elsewhere.example', task);
    assert.equal((await schedules.runNow('carol', left.id)).code, 'INVITE_REQUIRED');
    assert.equal(runs.started.length, 0);
    const mine = await schedules.save('alice', 'alice@step.example', task);
    runs.fail = 'QUOTA_ACTIVE_RUNS';
    const refused = await schedules.runNow('alice', mine.id);
    assert.deepEqual([refused.status, refused.code], ['error', 'QUOTA_ACTIVE_RUNS']);
    runs.fail = undefined;
    const started = await schedules.runNow('alice', mine.id);
    assert.equal(started.status, 'running');
    await assert.rejects(schedules.runNow('alice', mine.id), { code: 'RUN_ALREADY_ACTIVE' });
    assert.equal((await schedules.list('alice')).tasks[0].running, true);
    runs.finish(started.runId!, 'failed', 'PROVIDER_ERROR');
    let history = (await schedules.list('alice')).runs;
    for (let i = 0; i < 50 && history[0].status === 'running'; i++) {
      await tick();
      history = (await schedules.list('alice')).runs;
    }
    assert.deepEqual([history[0].status, history[0].code], ['error', 'PROVIDER_ERROR']);
    const stored = await readFile(join(dataRoot, 'users', 'alice', 'schedules.json'), 'utf8');
    assert.equal(JSON.parse(stored).runs.length, 2);
    await schedules.stop();
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('stopping a run cancels it, and removing a task stops its run', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-schedules-'));
  try {
    const { schedules, runs } = await service(dataRoot);
    const saved = await schedules.save('alice', 'alice@step.example', task);
    await assert.rejects(schedules.cancel('alice', saved.id), { code: 'RUN_NOT_ACTIVE' });
    await assert.rejects(schedules.cancel('bob', saved.id), { code: 'SCHEDULE_NOT_FOUND' });
    const first = await schedules.runNow('alice', saved.id);
    await schedules.cancel('alice', saved.id);
    assert.equal(runs.status.get(first.runId!)!.status, 'cancelled');
    // The outcome is written just before the task stops counting as running: wait for both, not for one.
    let listed = await schedules.list('alice');
    for (let i = 0; i < 50 && (listed.runs[0].status === 'running' || listed.tasks[0].running); i++) {
      await tick();
      listed = await schedules.list('alice');
    }
    assert.equal(listed.runs[0].status, 'cancelled');
    assert.equal(listed.tasks[0].running, false);

    const second = await schedules.runNow('alice', saved.id);
    await schedules.remove('alice', saved.id);
    assert.equal(runs.status.get(second.runId!)!.status, 'cancelled');
    await schedules.stop();
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('the schedule routes reach only the caller’s own tasks, and a run starts a draft in their Workspace', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-schedules-http-'));
  const PEOPLE: Record<string, Identity> = {
    alice: { userId: 'alice', email: 'alice@step.example', admin: false },
    bob: { userId: 'bob', email: 'bob@step.example', admin: false },
  };
  const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;
  const held = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: held.driver });
  const audit = () => {};
  const runs = new RunService(manager, audit);
  const schedules = new ScheduleService({
    dataRoot,
    runs,
    workspace: (actor, id) => manager.get(actor, id),
    privacy: PASS,
    invited: async () => true,
    remember: () => {},
    audit,
    tickMs: HOUR,
    pollMs: 1,
  });
  await schedules.start();
  const server = createGateway({ manager, runs, authenticate, audit, schedules });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  try {
    const ws = await (await call('alice', 'POST', '/api/workspaces', { name: 'งานของฉัน' })).json();
    assert.equal(
      (await call('alice', 'POST', '/api/schedules', { ...task, workspaceId: 'ws_x' })).status,
      400,
    );
    assert.equal(
      (await call('bob', 'POST', '/api/schedules', { ...task, workspaceId: ws.id })).status,
      404,
      'not their Workspace',
    );
    const created = await call('alice', 'POST', '/api/schedules', { ...task, workspaceId: ws.id });
    assert.equal(created.status, 201);
    const saved = await created.json();
    assert.deepEqual((await (await call('bob', 'GET', '/api/schedules')).json()).tasks, []);
    assert.equal((await call('bob', 'POST', `/api/schedules/${saved.id}/run`)).status, 404);
    assert.equal((await call('bob', 'DELETE', `/api/schedules/${saved.id}`)).status, 404);

    const started = await call('alice', 'POST', `/api/schedules/${saved.id}/run`);
    assert.equal(started.status, 202);
    const record = await started.json();
    assert.equal(record.status, 'running', record.code);
    for (let i = 0; i < 100 && !held.asks.length; i++) await tick();
    assert.equal(held.asks[0].text, task.query);
    assert.deepEqual(held.asks[0].scheduled, { title: task.name });
    held.answer(record.sessionId, 'ร่างสรุป');
    let history = (await (await call('alice', 'GET', '/api/schedules')).json()).runs;
    for (let i = 0; i < 100 && history[0].status === 'running'; i++) {
      await tick();
      history = (await (await call('alice', 'GET', '/api/schedules')).json()).runs;
    }
    assert.equal(history[0].status, 'review');
    assert.equal((await call('alice', 'DELETE', `/api/schedules/${saved.id}`)).status, 204);
  } finally {
    await schedules.stop();
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('without a schedule service the routes answer an empty list and NOT_FOUND', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-schedules-none-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}),
    authenticate: async () => ({ userId: 'alice', email: 'alice@step.example', admin: false }),
    audit: () => {},
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.deepEqual(await (await fetch(base + '/api/schedules')).json(), { tasks: [], runs: [] });
    const saved = await fetch(base + '/api/schedules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...task }),
    });
    assert.equal(saved.status, 404);
  } finally {
    server.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('a time picked in a Bangkok browser runs at that Thai time on a server set to any time zone', async () => {
  const withZone = <T>(zone: string, run: () => T): T => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      return run();
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  };
  const monday = new Date(Date.UTC(2026, 11, 21, 0, 0)); // Mon 21 Dec 2026, 07:00 in Bangkok
  // The page turns 09:00 on weekdays (browser in Bangkok) into a UTC schedule.
  const cron = withZone('Asia/Bangkok', () =>
    copy.toCron({ repeat: 'weekdays', time: '09:00', days: [] }, monday),
  );
  assert.equal(cron, '0 2 * * 1,2,3,4,5');
  // The Gateway reads it in UTC whatever its own zone is: 02:00 UTC is 09:00 in Bangkok.
  for (const zone of ['UTC', 'Asia/Bangkok', 'America/New_York'])
    assert.equal(
      withZone(zone, (): number => copy.nextCron(cron, monday.getTime())),
      Date.UTC(2026, 11, 21, 2, 0),
      zone,
    );
  // 06:00 Monday in Bangkok is Sunday 23:00 UTC: the day moves with it, and reads back as Monday 06:00.
  const early = withZone('Asia/Bangkok', () =>
    copy.toCron({ repeat: 'days', time: '06:00', days: [1] }, monday),
  );
  assert.equal(early, '0 23 * * 0');
  assert.deepEqual(
    withZone('Asia/Bangkok', () => copy.fromCron(early, monday)),
    { repeat: 'days', time: '06:00', days: [1] },
  );
  // The saved task shows the next time the person expects.
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-schedules-'));
  try {
    const { schedules } = await service(dataRoot, { clock: { now: monday.getTime() } });
    const saved = await schedules.save('alice', 'alice@step.example', { ...task, schedule: cron });
    assert.equal(saved.nextAt, Date.UTC(2026, 11, 21, 2, 0));
    await schedules.stop();
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});
