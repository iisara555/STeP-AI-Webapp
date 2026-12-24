import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { GatewayError, RunService } from '../src/gateway/runs.ts';
import { SCHEDULE_APPROVE, SCHEDULE_DELETE, scheduleHost } from '../src/gateway/schedule-host.ts';
import { ScheduleService } from '../src/gateway/schedules.ts';
import { createEngine } from '../src/engine.ts';
import { workspaceInstructions, workspaceToolsHost } from '../src/workspace-tools.ts';
import { HostCalls } from '../src/workspace/contract.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { scheduleParams } from '../src/workspace/schedule-tool.ts';
import { heldDriver } from './support/held-driver.ts';

const WS = 'ws_' + '1'.repeat(32);
const OTHER_WS = 'ws_' + '2'.repeat(32);
const USER = 'user-a';
const EMAIL = 'a@step.example';
const SESSION = 'session-1';
const RUN = 'run-live';
/** Thursday 24 Dec 2026, 08:00 in Thailand. */
const NOW = Date.UTC(2026, 11, 24, 1, 0);

/** A ScheduleService on a temporary folder, a live run in SESSION, and a card the test answers. */
async function setup(options: { privacyBlocks?: string; answer?: boolean; live?: boolean } = {}) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-schedule-chat-'));
  const audit: AuditEntry[] = [];
  const cards: { question: string; options: string[]; approveValue: string; digest: string }[] = [];
  const schedules = new ScheduleService({
    dataRoot,
    runs: {
      start: async () => {
        throw new GatewayError('NOT_USED');
      },
      get: () => {
        throw new GatewayError('NOT_USED');
      },
      cancel: () => {},
    },
    workspace: async (_actor, id) => {
      if (id !== WS && id !== OTHER_WS) throw new GatewayError('WORKSPACE_NOT_FOUND');
    },
    privacy: (text) =>
      options.privacyBlocks && text.includes(options.privacyBlocks)
        ? { action: 'review', containsPersonalData: true, redactedText: text }
        : { action: 'pass', containsPersonalData: false, redactedText: text },
    invited: async () => true,
    remember: () => {},
    audit: (entry) => audit.push(entry),
    now: () => NOW,
    tickMs: 3_600_000,
  });
  const state = { answer: options.answer ?? true, live: options.live ?? true };
  const host = scheduleHost({
    schedules,
    runs: {
      browserRun: (actor, workspaceId, sessionId) =>
        state.live && actor === USER && workspaceId === WS && sessionId === SESSION ? RUN : undefined,
      confirmHostAction: async (_actor, _ws, _session, runId, input) => {
        assert.equal(runId, RUN);
        cards.push(input);
        return state.answer;
      },
    },
    email: (userId) => (userId === USER ? EMAIL : undefined),
    audit: (entry) => audit.push(entry),
    now: () => NOW,
  });
  const call = (params: Record<string, unknown>) => host(USER, WS, { sessionId: SESSION, ...params });
  return { dataRoot, schedules, host, call, cards, audit, state };
}

const weekdays = { repeat: 'weekdays', time: '08:30', days: [] };

test('a task the employee confirms is saved as the งานตั้งเวลา page saves it, in Thai time', async () => {
  const t = await setup();
  try {
    const result: any = await t.call({
      action: 'create',
      name: 'สรุปงานเช้า',
      query: 'ร่างรายการงานที่ต้องทำวันนี้จากงานค้างของฉัน',
      choice: weekdays,
    });
    assert.equal(result.saved, true);
    assert.equal(result.task.when, 'วันทำงาน (จ.–ศ.) เวลา 08:30 น.');
    assert.match(result.task.nextRun, /24 ธ\.ค\. 08:30 น\.$/);
    assert.equal(result.task.inThisWorkspace, true);
    // The card came from the Gateway, with what will be saved and what each run does.
    assert.equal(t.cards.length, 1);
    assert.deepEqual(t.cards[0].options, [SCHEDULE_APPROVE, 'ไม่ต้อง']);
    assert.match(t.cards[0].question, /^ตั้งงานตั้งเวลานี้ไหม\nชื่อ: สรุปงานเช้า\nเวลา: วันทำงาน/);
    assert.match(t.cards[0].question, /ไม่ส่งหรือบันทึกอะไรออกไปเอง/);
    const { tasks } = await t.schedules.list(USER);
    assert.equal(tasks.length, 1);
    // 08:30 in Thailand is 01:30 UTC, whatever zone the server runs in.
    assert.equal(tasks[0].schedule, '30 1 * * 1,2,3,4,5');
    assert.equal(tasks[0].workspaceId, WS);
    assert.ok(t.audit.some((e) => e.action === 'schedule.ai_create' && e.outcome === 'saved'));
    assert.ok(t.audit.some((e) => e.action === 'schedule.create'));
  } finally {
    await rm(t.dataRoot, { recursive: true, force: true });
  }
});

test('an early Thai morning moves the cron day back, as the page does', async () => {
  const t = await setup();
  try {
    await t.call({
      action: 'create',
      name: 'เตรียมประชุมวันจันทร์',
      query: 'ร่างวาระประชุมทีม',
      choice: { repeat: 'days', time: '06:00', days: [1] },
    });
    assert.equal((await t.schedules.list(USER)).tasks[0].schedule, '0 23 * * 0');
  } finally {
    await rm(t.dataRoot, { recursive: true, force: true });
  }
});

test('nothing is saved when the employee says no, and no card is shown for what save would refuse', async () => {
  const no = await setup({ answer: false });
  try {
    const result: any = await no.call({
      action: 'create',
      name: 'สรุปงาน',
      query: 'ร่างสรุปงาน',
      choice: weekdays,
    });
    assert.deepEqual(result, { saved: false });
    assert.equal((await no.schedules.list(USER)).tasks.length, 0);
    assert.ok(no.audit.some((e) => e.action === 'schedule.ai_create' && e.outcome === 'cancelled'));
  } finally {
    await rm(no.dataRoot, { recursive: true, force: true });
  }
  const privacy = await setup({ privacyBlocks: 'นายสมมุติ' });
  try {
    await assert.rejects(
      privacy.call({
        action: 'create',
        name: 'โทรหานายสมมุติ',
        query: 'ร่างข้อความ',
        choice: weekdays,
      }),
      (error: GatewayError) => error.code === 'PRIVACY_REVIEW_REQUIRED',
    );
    assert.equal(privacy.cards.length, 0);
  } finally {
    await rm(privacy.dataRoot, { recursive: true, force: true });
  }
});

test('only a live run of the conversation may change schedules; a scheduled draft may only list them', async () => {
  const t = await setup({ live: false });
  try {
    await assert.rejects(
      t.call({ action: 'create', name: 'งาน', query: 'ร่าง', choice: weekdays }),
      (error: GatewayError) => error.code === 'SCHEDULE_NEEDS_EMPLOYEE',
    );
    assert.equal(t.cards.length, 0);
    assert.deepEqual(await t.call({ action: 'list' }), { tasks: [] });
    // Someone else's Workspace or conversation has no live run of this person's either.
    t.state.live = true;
    await assert.rejects(
      t.host(USER, OTHER_WS, {
        action: 'create',
        sessionId: SESSION,
        name: 'งาน',
        query: 'ร่าง',
        choice: weekdays,
      }),
      (error: GatewayError) => error.code === 'SCHEDULE_NEEDS_EMPLOYEE',
    );
    await assert.rejects(
      t.host(USER, WS, { action: 'run' }),
      (error: GatewayError) => error.code === 'INVALID_INPUT',
    );
  } finally {
    await rm(t.dataRoot, { recursive: true, force: true });
  }
});

test('update keeps what was not named, pauses and resumes; delete asks with its own button', async () => {
  const t = await setup();
  try {
    const created: any = await t.call({
      action: 'create',
      name: 'สรุปงาน',
      query: 'ร่างสรุปงานประจำวัน',
      choice: weekdays,
    });
    const id = created.task.id;
    const paused: any = await t.call({ action: 'update', id, enabled: false });
    assert.equal(paused.task.enabled, false);
    assert.equal(paused.task.nextRun, undefined);
    assert.match(t.cards.at(-1)!.question, /^แก้งานตั้งเวลานี้ไหม/);
    assert.match(t.cards.at(-1)!.question, /\(หยุดไว้\)/);
    const moved: any = await t.call({
      action: 'update',
      id,
      enabled: true,
      choice: { repeat: 'days', time: '16:00', days: [5] },
    });
    assert.equal(moved.task.when, 'ทุก ศ. เวลา 16:00 น.');
    assert.equal(moved.task.name, 'สรุปงาน');
    const [task] = (await t.schedules.list(USER)).tasks;
    assert.equal(task.query, 'ร่างสรุปงานประจำวัน');
    assert.equal(task.schedule, '0 9 * * 5');

    const listed: any = await t.call({ action: 'list' });
    assert.equal(listed.tasks.length, 1);
    assert.equal(listed.tasks[0].id, id);

    const removed: any = await t.call({ action: 'delete', id });
    assert.deepEqual(removed, { saved: true, deleted: true, name: 'สรุปงาน' });
    assert.deepEqual(t.cards.at(-1)!.options, [SCHEDULE_DELETE, 'ไม่ต้อง']);
    assert.equal((await t.schedules.list(USER)).tasks.length, 0);
    await assert.rejects(
      t.call({ action: 'delete', id }),
      (error: GatewayError) => error.code === 'SCHEDULE_NOT_FOUND',
    );
  } finally {
    await rm(t.dataRoot, { recursive: true, force: true });
  }
});

test('the AI request is shaped into the host call the Gateway parses again', () => {
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const create = scheduleParams(
    {
      input: 'สรุปงาน',
      content: 'ร่างสรุปงาน',
      args: { action: 'create', days: ['1', 3], time: '8.30' },
    },
    SESSION,
  );
  assert.deepEqual(create, {
    action: 'create',
    sessionId: SESSION,
    name: 'สรุปงาน',
    query: 'ร่างสรุปงาน',
    choice: { repeat: 'days', time: '8:30', days: [1, 3] },
  });
  assert.ok(HostCalls.schedule.safeParse(create).success);
  // The id in input (a common slip) is the id, not a new name.
  assert.deepEqual(scheduleParams({ input: id, args: { action: 'update', enabled: false } }, SESSION), {
    action: 'update',
    sessionId: SESSION,
    id,
    enabled: false,
  });
  assert.deepEqual(scheduleParams({ input: '', args: {} }, SESSION), { action: 'list', sessionId: SESSION });
  for (const bad of [
    { input: 'x', content: 'y', args: { action: 'create' } },
    { input: 'x', content: 'y', args: { action: 'create', repeat: 'days', time: '08:00' } },
    { input: 'x', content: 'y', args: { action: 'create', time: '25:00' } },
    { input: '', content: 'y', args: { action: 'create', time: '08:00' } },
    { input: '', args: { action: 'update', id } },
    { input: 'x', args: { action: 'delete', id: 'not-an-id' } },
    { input: 'x', args: { action: 'run' } },
  ])
    assert.throws(() => scheduleParams(bad, SESSION), /INVALID_INPUT/, JSON.stringify(bad));
});

test('the Workspace tool passes the request to the Gateway, at most 3 changes a run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-schedule-tool-'));
  try {
    const engine = await createEngine({
      dataDir: dir,
      runtime: async () => ({}) as any,
      publicSearch: async () => '',
    });
    const sent: Record<string, unknown>[] = [];
    const controller = new AbortController();
    const host = workspaceToolsHost(
      {
        query: 'q',
        request: 'q',
        sessionId: SESSION,
        team: 'cc',
        connection: {} as any,
        contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
        signal: controller.signal,
        cancel() {},
        activity() {},
        search: async () => '',
      },
      engine.harness,
      {
        filesDir: join(dir, 'files'),
        privacy: (text) => ({ action: 'pass', redactedText: text }),
        scheduleHost: async (params) => {
          sent.push(params);
          return { saved: true };
        },
      },
    );
    const create = {
      tool: 'schedule' as any,
      input: 'สรุปงาน',
      content: 'ร่างสรุปงาน',
      args: { action: 'create', repeat: 'daily', time: '07:00' },
    };
    assert.equal(host.readOnly({ tool: 'schedule' as any, input: '' }), true);
    assert.equal(host.readOnly(create), false);
    for (let i = 0; i < 3; i++)
      assert.deepEqual(await host.execute(create, controller.signal), { saved: true });
    await assert.rejects(host.execute(create, controller.signal), /TOOL_OUTPUT_LIMIT/);
    // Listing is not a change.
    await host.execute({ tool: 'schedule' as any, input: '' }, controller.signal);
    assert.equal(sent.length, 4);
    assert.deepEqual(sent[0], {
      action: 'create',
      sessionId: SESSION,
      name: 'สรุปงาน',
      query: 'ร่างสรุปงาน',
      choice: { repeat: 'daily', time: '07:00', days: [] },
    });
    assert.deepEqual(sent[3], { action: 'list', sessionId: SESSION });

    const without = workspaceToolsHost(
      {
        query: 'q',
        request: 'q',
        sessionId: SESSION,
        team: 'cc',
        connection: {} as any,
        contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
        signal: controller.signal,
        cancel() {},
        activity() {},
        search: async () => '',
      },
      engine.harness,
      { filesDir: join(dir, 'files'), privacy: (text) => ({ action: 'pass', redactedText: text }) },
    );
    await assert.rejects(without.execute(create, controller.signal), /TOOL_UNAVAILABLE/);
    const privacy = (text: string) => ({ action: 'pass', redactedText: text }) as any;
    assert.match(
      workspaceInstructions(join(dir, 'files'), privacy, { schedules: true }),
      /Scheduled tasks \(schedule\) are LIVE/,
    );
    assert.doesNotMatch(workspaceInstructions(join(dir, 'files'), privacy), /schedule\)/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('through the Gateway: the runtime asks, the employee confirms on their own card, the page lists it', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-schedule-gateway-'));
  const driver = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: driver.driver });
  const audit: AuditEntry[] = [];
  const runs = new RunService(manager, (entry) => audit.push(entry));
  const schedules = new ScheduleService({
    dataRoot,
    runs,
    workspace: (actor, id) => manager.get(actor, id),
    privacy: (text) => ({ action: 'pass', containsPersonalData: false, redactedText: text }),
    invited: async () => true,
    remember: () => {},
    audit: (entry) => audit.push(entry),
    tickMs: 3_600_000,
  });
  await schedules.start();
  const tokens: Record<string, Identity> = {
    alice: { userId: 'g1001', email: 'alice@step.example', admin: false },
    bob: { userId: 'g1002', email: 'bob@step.example', admin: false },
  };
  const server = createGateway({
    manager,
    runs,
    schedules,
    audit: (entry) => audit.push(entry),
    authenticate: async (header) => tokens[(header ?? '').replace(/^Bearer /, '')] ?? null,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const waitFor = async <T>(read: () => Promise<T> | T, done: (value: T) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const value = await read();
      if (done(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('timed out');
  };
  try {
    const ws = await (await call('alice', 'POST', '/api/workspaces', { name: 'งาน' })).json();
    const run = await (
      await call('alice', 'POST', `/api/workspaces/${ws.id}/runs`, { text: 'สรุปงานให้ทุกเช้าวันทำงาน' })
    ).json();
    await waitFor(
      () => driver.asks.length,
      (n) => n >= 1,
    );
    const asked = driver.host('schedule', {
      action: 'create',
      sessionId: run.sessionId,
      name: 'สรุปงานเช้า',
      query: 'ร่างรายการงานที่ต้องทำวันนี้',
      choice: { repeat: 'weekdays', time: '08:30', days: [] },
    });
    const questions = await waitFor(
      async () =>
        (await (await call('alice', 'GET', `/api/workspaces/${ws.id}/questions`)).json()) as {
          id: string;
          question: string;
        }[],
      (list) => list.length === 1,
    );
    assert.match(questions[0].question, /ตั้งงานตั้งเวลานี้ไหม/);
    assert.deepEqual((await (await call('alice', 'GET', '/api/schedules')).json()).tasks, []);
    // Someone else cannot answer it.
    const bob = await call('bob', 'POST', `/api/workspaces/${ws.id}/questions/${questions[0].id}`, {
      sessionId: run.sessionId,
      answer: SCHEDULE_APPROVE,
    });
    assert.equal(bob.status, 404);
    const answered = await call('alice', 'POST', `/api/workspaces/${ws.id}/questions/${questions[0].id}`, {
      sessionId: run.sessionId,
      answer: SCHEDULE_APPROVE,
    });
    assert.equal(answered.status, 200);
    const result: any = await asked;
    assert.equal(result.saved, true);
    const { tasks } = await (await call('alice', 'GET', '/api/schedules')).json();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].name, 'สรุปงานเช้า');
    assert.equal(tasks[0].workspaceId, ws.id);
    assert.deepEqual((await (await call('bob', 'GET', '/api/schedules')).json()).tasks, []);
    // Another conversation of hers has no live run, so nothing can be changed from it.
    await assert.rejects(
      driver.host('schedule', { action: 'delete', sessionId: 'c999', id: tasks[0].id }) as Promise<unknown>,
      { code: 'SCHEDULE_NEEDS_EMPLOYEE' },
    );
  } finally {
    server.closeAllConnections();
    server.close();
    await schedules.stop();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
