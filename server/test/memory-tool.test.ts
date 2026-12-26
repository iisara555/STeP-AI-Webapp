import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatePrivacyGate } from '../../harness/src/modules/privacy/index.js';
import { createEngine, serverPolicy, type Runtime } from '../src/engine.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import { createGateway } from '../src/gateway/http.ts';
import { MemoryStore } from '../src/gateway/memories.ts';
import { MEMORY_CHANGES_PER_RUN, MemoryTool, memoryAutoDefault } from '../src/gateway/memory-tool.ts';
import { RunService } from '../src/gateway/runs.ts';
import { workspaceInstructions, workspaceToolsHost } from '../src/workspace-tools.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

// The AI keeps each person's own memories during a chat (docs/memory-tool.md): it saves, edits and forgets them by
// host call `memory`, only in that person's own running chat with their switch on; the Gateway checks every change
// (privacy, passing task state, similar memories, limits), records it for undo, and the person can undo it.
const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  bob: { userId: 'bob', email: 'bob@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;
const wait = async (until: () => boolean) => {
  for (let i = 0; i < 400 && !until(); i++) await new Promise((done) => setTimeout(done, 5));
  assert.ok(until());
};

async function withGateway(
  fn: (ctx: {
    call: (who: string, method: string, path: string, body?: unknown) => Promise<Response>;
    runtime: ReturnType<typeof heldDriver>;
    memories: MemoryStore;
    audit: AuditEntry[];
    runs: RunService;
  }) => Promise<void>,
  defaultOn = true,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-memory-tool-'));
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const audit: AuditEntry[] = [];
  const runs = new RunService(manager, (e) => audit.push(e));
  const memories = new MemoryStore(dataRoot);
  const memoryTool = new MemoryTool({
    memories,
    dataRoot,
    privacy: (text) => evaluatePrivacyGate(text),
    defaultOn,
  });
  const server = createGateway({
    manager,
    runs,
    authenticate,
    audit: (e) => audit.push(e),
    memories,
    memoryTool,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  try {
    await fn({ call, runtime, memories, audit, runs });
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

async function memoryFixture(t: import('node:test').TestContext) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-memory-history-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  let time = Date.parse('2026-12-20T00:00:00Z');
  const now = () => time;
  const memories = new MemoryStore(dataRoot, now);
  const tool = new MemoryTool({ dataRoot, memories, now, defaultOn: true, privacy: evaluatePrivacyGate });
  const original = await memories.save('alice', {
    title: 'Report style',
    body: 'Summarize each report in bullet points',
    ttlDays: 1,
  });
  return {
    memories,
    tool,
    original,
    advance: (hours: number) => {
      time += hours * 3600000;
    },
  };
}

test('expired memories stay on the owner page but never reach AI by list, ID or similarity', async (t) => {
  const { memories, tool, original, advance } = await memoryFixture(t);
  advance(24);
  const args = { sessionId: 'chat', id: original.id };
  assert.deepEqual(await tool.run('alice', 'ws', 'r', { sessionId: 'chat', action: 'list' }), {
    memories: [],
  });
  for (const action of ['update', 'forget'] as const)
    await assert.rejects(tool.run('alice', 'ws', 'r', { ...args, action }), /MEMORY_NOT_FOUND/);
  const fresh = await tool.run('alice', 'ws', 'r', {
    sessionId: 'chat',
    action: 'save',
    title: original.title,
    text: 'Write a short introduction',
  });
  assert.equal(fresh.done, 'save');
  assert.equal((await memories.list('alice')).length, 2);
});

test('save with an existing ID cannot overwrite a manual preference or leave a destructive Undo', async (t) => {
  const { memories, tool, original } = await memoryFixture(t);
  await assert.rejects(
    tool.run('alice', 'ws', 'r', {
      sessionId: 'chat',
      action: 'save',
      id: original.id,
      title: 'Palette',
      text: 'Use magenta for headings',
    }),
    /INVALID_INPUT/,
  );
  assert.deepEqual(await memories.list('alice'), [original]);
  assert.deepEqual(await tool.changes('alice'), []);
});

test('undo forget keeps the original expiry and origin, even after expiry', async (t) => {
  const { memories, tool, original, advance } = await memoryFixture(t);
  await tool.run('alice', 'ws', 'r', { sessionId: 'chat', action: 'forget', id: original.id });
  advance(25);
  const [change] = await tool.changes('alice');
  await tool.undo('alice', change!.id);
  const [restored] = await memories.list('alice');
  assert.equal(restored?.expires_at, original.expires_at);
  assert.equal(restored?.origin, 'manual');
  assert.deepEqual(await memories.relevant('alice', original.title), []);
  assert.deepEqual(await tool.run('alice', 'ws', 'r', { sessionId: 'chat', action: 'list' }), {
    memories: [],
  });
});

test('the AI saves, edits and forgets the person own memories in their running chat, and each can be undone', async () => {
  await withGateway(async ({ call, runtime, memories, audit }) => {
    const ws = await (await call('alice', 'POST', '/api/workspaces', { name: 'งาน' })).json();
    const run = await (
      await call('alice', 'POST', `/api/workspaces/${ws.id}/runs`, {
        text: 'สรุปเป็นตารางเสมอนะ',
        useMemory: true,
      })
    ).json();
    await wait(() => runtime.asks.length === 1);
    // The switch is on by default, so the run is told it may keep memories.
    assert.equal(runtime.asks[0].memoryTool, true);
    const memory = (params: Record<string, unknown>) =>
      runtime.host('memory', { sessionId: run.sessionId, ...params }) as Promise<any>;

    const saved = await memory({
      action: 'save',
      title: 'รูปแบบสรุปงาน',
      text: 'ชอบให้สรุปเป็นตาราง แยกผู้รับผิดชอบและกำหนดส่ง',
    });
    assert.equal(saved.done, 'save');
    let rows = await memories.list('alice');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].origin, 'ai');
    assert.equal(rows[0].kind, 'preference');
    assert.ok(audit.some((e) => e.action === 'memory.create' && e.outcome === 'ai' && e.runId === run.id));
    // No title or text of a memory goes into the audit trail.
    assert.ok(!JSON.stringify(audit).includes('ตาราง'));

    // Saving the same thing again points at the saved one instead of keeping two.
    const again = await memory({
      action: 'save',
      title: 'รูปแบบสรุปงาน',
      text: 'สรุปเป็นตารางเสมอ',
    });
    assert.equal(again.saved, false);
    assert.equal(again.similar[0].id, saved.id);

    const listed = await memory({ action: 'list' });
    assert.deepEqual(
      listed.memories.map((m: any) => m.id),
      [saved.id],
    );

    const edited = await memory({ action: 'update', id: saved.id, text: 'ชอบให้สรุปเป็นข้อ ๆ สั้น ๆ' });
    assert.equal(edited.done, 'update');
    assert.equal((await memories.list('alice'))[0].body, 'ชอบให้สรุปเป็นข้อ ๆ สั้น ๆ');

    // The chat lists the changes of this conversation, newest first, by title only.
    const conversation = `/api/workspaces/${ws.id}/conversations/${run.sessionId}/memory-changes`;
    let changes = await (await call('alice', 'GET', conversation)).json();
    assert.deepEqual(
      changes.map((c: any) => [c.action, c.title, c.undone]),
      [
        ['update', 'รูปแบบสรุปงาน', false],
        ['save', 'รูปแบบสรุปงาน', false],
      ],
    );
    assert.ok(!JSON.stringify(changes).includes('ข้อ ๆ'));
    // Another person cannot see or undo them.
    assert.equal((await call('bob', 'GET', conversation)).status, 404);
    assert.equal((await call('bob', 'POST', `/api/memories/changes/${changes[0].id}/undo`)).status, 404);

    // Undo the edit: the text comes back as it was.
    const undone = await (await call('alice', 'POST', `/api/memories/changes/${changes[0].id}/undo`)).json();
    assert.equal(undone.undone, true);
    assert.equal((await memories.list('alice'))[0].body, 'ชอบให้สรุปเป็นตาราง แยกผู้รับผิดชอบและกำหนดส่ง');

    // Forget, then undo: the memory is back (with a new id), and undoing the first save then removes that one.
    await memory({ action: 'forget', id: saved.id });
    assert.equal((await memories.list('alice')).length, 0);
    changes = await (await call('alice', 'GET', conversation)).json();
    await call('alice', 'POST', `/api/memories/changes/${changes[0].id}/undo`);
    rows = await memories.list('alice');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, 'รูปแบบสรุปงาน');
    changes = await (await call('alice', 'GET', conversation)).json();
    const first = changes.find((c: any) => c.action === 'save');
    await call('alice', 'POST', `/api/memories/changes/${first.id}/undo`);
    assert.equal((await memories.list('alice')).length, 0);

    runtime.answer(run.sessionId, 'จำไว้แล้วครับ');
  });
});

test('the Gateway refuses personal data, passing task state, too many changes, and chats that are not running', async () => {
  await withGateway(async ({ call, runtime, memories }) => {
    const ws = await (await call('alice', 'POST', '/api/workspaces', { name: 'งาน' })).json();
    const run = await (
      await call('alice', 'POST', `/api/workspaces/${ws.id}/runs`, { text: 'ช่วยจำไว้', useMemory: true })
    ).json();
    await wait(() => runtime.asks.length === 1);
    const memory = (params: Record<string, unknown>) =>
      runtime.host('memory', { sessionId: run.sessionId, ...params }) as Promise<any>;
    await assert.rejects(
      memory({ action: 'save', title: 'ติดต่อ', text: 'โทรหาคุณสมชาย ใจดี ที่ 081-234-5678' }),
      { code: 'MEMORY_PRIVACY_BLOCKED' },
    );
    await assert.rejects(memory({ action: 'save', title: 'งาน', text: 'ตอนนี้กำลังทำรายงานบทที่ 2' }), {
      code: 'MEMORY_EPHEMERAL',
    });
    await assert.rejects(memory({ action: 'update', id: crypto.randomUUID(), text: 'x' }), {
      code: 'MEMORY_NOT_FOUND',
    });
    // Distinct memories (similar ones would be pointed at the saved one and not count).
    const styles = [
      'ตอบสั้นกระชับไม่เกินห้าบรรทัด',
      'เอกสารราชการใช้ฟอนต์ TH Sarabun New',
      'ทีมประชุมประจำสัปดาห์ทุกวันอังคาร',
      'อีเมลถึงภายนอกลงท้ายด้วยชื่อหน่วยงาน',
    ];
    for (const [i, text] of styles.slice(0, MEMORY_CHANGES_PER_RUN).entries())
      assert.equal((await memory({ action: 'save', title: `เรื่องที่ ${i + 1}`, text })).done, 'save');
    await assert.rejects(memory({ action: 'save', title: 'เรื่องที่ 4', text: styles[3] }), {
      code: 'MEMORY_TOOL_LIMIT',
    });
    assert.equal((await memories.list('alice')).length, MEMORY_CHANGES_PER_RUN);
    runtime.answer(run.sessionId, 'เสร็จแล้ว');
    // Once the answer is done, the chat is not running and nothing more may change.
    for (let i = 0; i < 100; i++) {
      try {
        await memory({ action: 'list' });
      } catch (error) {
        assert.equal((error as any).code, 'MEMORY_TOOL_OFF');
        return;
      }
      await new Promise((done) => setTimeout(done, 5));
    }
    assert.fail('a finished chat could still use the memory tool');
  });
});

test('a person who turns the switch off is not given the tool, and the AI cannot change their memories', async () => {
  await withGateway(async ({ call, runtime, memories }) => {
    assert.deepEqual(await (await call('alice', 'GET', '/api/memories/auto')).json(), {
      available: true,
      on: true,
    });
    const off = await call('alice', 'PUT', '/api/memories/auto', { on: false });
    assert.deepEqual(await off.json(), { available: true, on: false });
    const ws = await (await call('alice', 'POST', '/api/workspaces', { name: 'งาน' })).json();
    const run = await (
      await call('alice', 'POST', `/api/workspaces/${ws.id}/runs`, { text: 'จำไว้ด้วย', useMemory: true })
    ).json();
    await wait(() => runtime.asks.length === 1);
    assert.equal(runtime.asks[0].memoryTool, undefined);
    await assert.rejects(
      runtime.host('memory', { sessionId: run.sessionId, action: 'save', title: 'ก', text: 'ชอบตาราง' }),
      { code: 'MEMORY_TOOL_OFF' },
    );
    assert.equal((await memories.list('alice')).length, 0);
    // Bob's switch is his own.
    assert.equal((await (await call('bob', 'GET', '/api/memories/auto')).json()).on, true);
    runtime.answer(run.sessionId, 'รับทราบ');
  });
});

test('with STEP_MEMORY_AUTO=off everyone starts with the switch off until they turn it on', async () => {
  assert.equal(memoryAutoDefault(undefined), true);
  assert.equal(memoryAutoDefault('on'), true);
  assert.equal(memoryAutoDefault(' OFF '), false);
  await withGateway(async ({ call, runtime }) => {
    assert.equal((await (await call('alice', 'GET', '/api/memories/auto')).json()).on, false);
    const ws = await (await call('alice', 'POST', '/api/workspaces', { name: 'งาน' })).json();
    await call('alice', 'POST', `/api/workspaces/${ws.id}/runs`, { text: 'ก', useMemory: true });
    await wait(() => runtime.asks.length === 1);
    assert.equal(runtime.asks[0].memoryTool, undefined);
    await call('alice', 'PUT', '/api/memories/auto', { on: true });
    assert.equal((await (await call('alice', 'GET', '/api/memories/auto')).json()).on, true);
  }, false);
});

test('the runtime sends only a checked request, and never during a draft plan or with the tool off', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-memory-runtime-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const engine = await createEngine({ dataDir: dir, runtime: async () => ({}) as any });
  const controller = new AbortController();
  const sent: Record<string, unknown>[] = [];
  let on = true,
    planning = false;
  const host = workspaceToolsHost(
    {
      query: 'q',
      request: 'q',
      sessionId: 's1',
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
      filesDir: files,
      privacy: (text) => ({ action: 'pass', redactedText: text }),
      memoryTool: () => on,
      memoryHost: async (params) => {
        sent.push(params);
        return { done: params.action };
      },
      inPlanWorkflow: () => planning,
    },
  );
  const run = (input: string, args?: Record<string, unknown>, content?: string) =>
    host.execute(
      { tool: 'memory' as any, input, ...(args ? { args } : {}), ...(content ? { content } : {}) },
      controller.signal,
    );
  try {
    assert.equal(host.readOnly({ tool: 'memory' as any, input: 'list' }), true);
    assert.equal(host.readOnly({ tool: 'memory' as any, input: 'save' }), false);
    await run('save', { title: 'สไตล์', text: 'ชอบตาราง', kind: 'preference', extra: 'x' });
    await run('', { action: 'forget', id: 'abc' });
    await run('save', { title: 'สไตล์' }, 'ข้อความจาก content');
    assert.deepEqual(sent, [
      { sessionId: 's1', action: 'save', title: 'สไตล์', text: 'ชอบตาราง', kind: 'preference' },
      { sessionId: 's1', action: 'forget', id: 'abc' },
      { sessionId: 's1', action: 'save', title: 'สไตล์', text: 'ข้อความจาก content' },
    ]);
    await assert.rejects(run('save', { title: 'ไม่มีข้อความ' }), /INVALID_INPUT/);
    await assert.rejects(run('save', { id: 'abc', title: 'ก', text: 'ข' }), /INVALID_INPUT/);
    await assert.rejects(run('update', { text: 'ไม่มี id' }), /INVALID_INPUT/);
    await assert.rejects(run('remember', {}), /INVALID_INPUT/);
    await assert.rejects(run('save', { title: 'ก', text: 'ข', kind: 'secret' }), /INVALID_INPUT/);
    planning = true;
    await assert.rejects(run('save', { title: 'ก', text: 'ข' }), /PLAN_MODE_BLOCKED/);
    await run('list');
    planning = false;
    on = false;
    await assert.rejects(run('list'), /MEMORY_TOOL_OFF/);
    assert.equal(sent.length, 4);

    const live = workspaceInstructions(files, (text) => ({ action: 'pass', redactedText: text }), {
      memory: true,
    });
    assert.match(live, /Personal memory \(memory\) is LIVE/);
    const offText = workspaceInstructions(files, (text) => ({ action: 'pass', redactedText: text }), {});
    assert.match(offText, /Saving personal memories is off for this run/);
    assert.doesNotMatch(offText, /is LIVE: the employee's own private memories/);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a model that writes a memory tool request reaches the Gateway through the engine', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-memory-engine-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const sent: Record<string, unknown>[] = [];
  let toolsShown = '';
  const runtime: Runtime = async () => ({
    adapter: {
      run: async (prompt: string, _connection: unknown, context: any) => {
        if (!context.system?.includes('Tools in this Cloud Workspace')) return 'คำตอบทั่วไป';
        toolsShown = context.system;
        if (!prompt.includes('<tool_results>'))
          return (
            '```step-tool\n' +
            JSON.stringify({
              tool: 'memory',
              input: 'save',
              args: { title: 'รูปแบบสรุป', text: 'ชอบให้สรุปเป็นตาราง', kind: 'preference' },
            }) +
            '\n```'
          );
        return 'จำไว้แล้วว่าชอบสรุปเป็นตาราง';
      },
    } as any,
    context: { cwd: files, env: {} },
  });
  const engine = await createEngine({
    dataDir: dir,
    runtime,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: {
      filesDir: files,
      memoryTool: () => true,
      memoryHost: async (params) => {
        sent.push(params);
        return { done: 'save', id: 'm1', title: params.title };
      },
    },
  });
  engine.store.put('connection', 'central', {
    id: 'central',
    provider: 'compatible',
    mode: 'api',
    ready: true,
  });
  try {
    const session = engine.store.create('central', 'cc');
    await engine.work.run(session.id, 'ต่อไปสรุปเป็นตารางเสมอนะ', '', true, undefined, 'chat');
    assert.match(toolsShown, /Personal memory \(memory\) is LIVE/);
    assert.deepEqual(sent, [
      {
        sessionId: session.id,
        action: 'save',
        title: 'รูปแบบสรุป',
        text: 'ชอบให้สรุปเป็นตาราง',
        kind: 'preference',
      },
    ]);
    const answer = engine.store
      .session(session.id)
      .messages.filter((m) => m.role === 'assistant')
      .at(-1)?.text;
    assert.equal(answer, 'จำไว้แล้วว่าชอบสรุปเป็นตาราง');
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});
