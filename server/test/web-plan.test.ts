import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../harness/desktop/electron/store.ts';
import type { Harness } from '../../harness/desktop/electron/service.ts';
import type { WorkPlan } from '../../harness/desktop/src/types.ts';
import type { AskResult, RuntimeDriver, RuntimeEvent } from '../src/workspace/contract.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { createGateway } from '../src/gateway/http.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { PLAN_APPROVE, PLAN_REVISE, planQuestion, workspaceToolsHost } from '../src/workspace-tools.ts';
import { continuableTasks, openTasks, planView } from '../src/workspace/plan-view.ts';

// Phase 4 of the long-chat plan: on the web, an AI plan is approved on a question card, kept on the conversation as
// Desktop keeps session.workPlan, and its progress reaches the web's checklist; open tasks are carried on later.
async function setup(answer: string | null) {
  const dir = await mkdtemp(join(tmpdir(), 'step-web-plan-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const store = new Store(':memory:');
  store.put('connection', 'central', { id: 'central', provider: 'compatible', mode: 'api', ready: true });
  const session = store.create('central', 'cc');
  const asked: { question: string; options: string[] }[] = [];
  const told: WorkPlan[] = [];
  const harness = {
    root: dir,
    ask: async (_sid: string, question: string, options: string[]) => {
      asked.push({ question, options });
      return answer;
    },
  } as unknown as Harness;
  const scope = {
    sessionId: session.id,
    team: 'cc',
    signal: new AbortController().signal,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    activity: () => {},
  } as any;
  const host = workspaceToolsHost(scope, harness, {
    filesDir: files,
    privacy: (text) => ({ action: 'allow', redactedText: text, findings: [] }) as any,
    history: store,
    onPlan: (_sid, plan) => told.push(structuredClone(plan)),
  });
  return { store, session, host, asked, told, files, harness, scope, signal: new AbortController().signal };
}

const PLAN = '# ทำรายงานสรุปการอบรม\n1. อ่านเอกสารการอบรม\n2. สรุปประเด็นหลัก\n3. ร่างรายงาน';

test('an approved plan is kept on the conversation and its progress is reported', async () => {
  const t = await setup(PLAN_APPROVE);
  const planned: any = await t.host.execute({ tool: 'plan', input: PLAN }, t.signal);
  assert.equal(planned.approved, true);
  assert.deepEqual(t.asked[0].options, [PLAN_APPROVE, PLAN_REVISE]);
  assert.match(
    t.asked[0].question,
    /^อนุมัติแผนงานนี้ไหม\nเป้าหมาย: ทำรายงานสรุปการอบรม\n1\. อ่านเอกสารการอบรม/,
  );
  const kept = t.store.session(t.session.id).workPlan!;
  assert.equal(kept.tasks.length, 3);
  assert.ok(kept.approvedAt);
  assert.equal(t.told.length, 1);

  // A later run's tool host (a new one per run) still finds the plan, because it lives on the conversation.
  const updated: any = await t.host.execute(
    { tool: 'plan_update', input: '1', args: { status: 'done' }, content: 'อ่านครบ' },
    t.signal,
  );
  assert.equal(updated.remaining, 2);
  assert.equal(t.store.session(t.session.id).workPlan!.tasks[0].status, 'done');
  assert.equal(t.told.at(-1)!.tasks[0].note, 'อ่านครบ');

  const view = planView(t.store.session(t.session.id))!;
  assert.equal(view.goal, 'ทำรายงานสรุปการอบรม');
  assert.deepEqual(
    view.tasks.map((task) => task.status),
    ['done', 'todo', 'todo'],
  );
  assert.equal(openTasks(t.store.session(t.session.id)), true);
});

test('an interrupted plan reuses its own saved output across hosts without replacing other files', async () => {
  const t = await setup(PLAN_APPROVE);
  const tool = (body: string) => ({ tool: 'artifact_save' as const, input: 'report.md', content: body });
  const execution = () =>
    workspaceToolsHost({ ...t.scope, workflow: 'execute' }, t.harness, {
      filesDir: t.files,
      history: t.store,
      privacy: (text) => ({ action: 'allow', redactedText: text }),
    });
  try {
    await writeFile(join(t.files, 'report.md'), 'User file');
    await t.host.execute({ tool: 'plan', input: PLAN }, t.signal);
    const first = execution();
    await first.execute(tool('First deliverable'), t.signal);
    await first.execute(tool('Second deliverable'), t.signal);
    const resumed = execution();
    for (const [i, body] of ['First deliverable', 'Second deliverable'].entries()) {
      const path = `report (${i + 2}).md`;
      const result = (await resumed.execute(tool('Regenerated text'), t.signal)) as {
        path: string;
        bytes: number;
        recovered?: boolean;
      };
      assert.deepEqual([result.path, result.bytes, result.recovered], [path, Buffer.byteLength(body), true]);
      assert.equal(await readFile(join(t.files, path), 'utf8'), body);
    }
    assert.equal((await readdir(t.files)).length, 3);
    assert.equal(await readFile(join(t.files, 'report.md'), 'utf8'), 'User file');
    await resumed.execute({ tool: 'plan_update', input: '1', args: { status: 'done' } }, t.signal);
    const next = (await resumed.execute(tool('Third deliverable'), t.signal)) as { path: string };
    assert.equal(next.path, 'report (4).md');
    await writeFile(join(t.files, next.path), 'User changed file');
    await assert.rejects(execution().execute(tool('Retry'), t.signal), /PLAN_ARTIFACT_REVIEW_REQUIRED/);
    await rm(join(t.files, next.path));
    await assert.rejects(execution().execute(tool('Retry'), t.signal), /PLAN_ARTIFACT_REVIEW_REQUIRED/);
  } finally {
    t.store.close();
    await rm(join(t.files, '..'), { recursive: true, force: true });
  }
});

test('a plan the employee wants changed is not kept, and a dismissed card cancels', async () => {
  const revise = await setup(PLAN_REVISE);
  const answer: any = await revise.host.execute({ tool: 'plan', input: PLAN }, revise.signal);
  assert.equal(answer.approved, false);
  assert.equal(revise.store.session(revise.session.id).workPlan, undefined);
  assert.equal(revise.told.length, 0);
  const dismissed = await setup(null);
  await assert.rejects(dismissed.host.execute({ tool: 'plan', input: PLAN }, dismissed.signal), /CANCELLED/);
});

test('the approval question fits the question card and a conversation without a plan shows none', () => {
  const tasks = Array.from({ length: 20 }, (_, i) => ({ title: `ขั้นที่ ${i + 1} ` + 'ก'.repeat(120) }));
  const question = planQuestion({ goal: 'เป้าหมาย', tasks });
  assert.ok(question.length <= 1000, `${question.length} characters`);
  assert.match(question, /…อีก \d+ ขั้น$/);
  assert.equal(planView({}), null);
  assert.equal(openTasks({}), false);
  assert.deepEqual(
    planView({
      workPlan: { goal: '', tasks: [{ title: 'ก', status: 'done' }] },
      longTask: {
        status: 'budget',
        rounds: 3,
        maxRounds: 3,
        maxTokens: 50000,
        maxMs: 600000,
        startedAt: '',
        reason: 'budget',
      },
    })!.run,
    { status: 'budget', rounds: 3, maxRounds: 3, reason: 'budget' },
  );
});

test('a plan whose only open tasks are blocked can still be continued after the employee answers', () => {
  const plan = (statuses: string[]) => ({
    workPlan: { goal: 'g', approvedAt: 'x', tasks: statuses.map((status) => ({ title: 't', status })) },
  });
  assert.equal(openTasks(plan(['done', 'blocked']) as never), false);
  assert.equal(continuableTasks(plan(['done', 'blocked']) as never), true);
  assert.equal(continuableTasks(plan(['done', 'todo']) as never), true);
  assert.equal(continuableTasks(plan(['done', 'done']) as never), false);
});

test('explicit Plan Mode saves an unapproved draft plan without ask_user blocking and preserves step comments', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-web-plan-draft-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const store = new Store(':memory:');
  store.put('connection', 'central', { id: 'central', provider: 'compatible', mode: 'api', ready: true });
  const session = store.create('central', 'cc');
  let askCalls = 0;
  const harness = {
    root: dir,
    ask: async () => {
      askCalls++;
      return PLAN_APPROVE;
    },
  } as unknown as Harness;
  const host = workspaceToolsHost(
    {
      sessionId: session.id,
      team: 'cc',
      signal: new AbortController().signal,
      contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
      activity: () => {},
    } as any,
    harness,
    {
      filesDir: files,
      privacy: (text) => ({ action: 'allow', redactedText: text, findings: [] }) as any,
      history: store,
      inPlanWorkflow: () => true,
    },
  );
  const res: any = await host.execute({ tool: 'plan', input: PLAN }, new AbortController().signal);
  assert.equal(askCalls, 0);
  assert.equal(res.approved, false);
  assert.equal(res.draftSaved, true);
  const current = store.session(session.id);
  const saved = current.workPlan!;
  assert.equal(saved.approvedAt, undefined);
  assert.equal(saved.tasks.length, 3);
  saved.tasks[0].comment = 'เน้นสรุปประเด็นงบประมาณ';
  store.save(current);
  const view = planView(store.session(session.id))!;
  assert.equal(view.approvedAt, undefined);
  assert.equal(view.tasks[0].comment, 'เน้นสรุปประเด็นงบประมาณ');
});

test('Gateway forwards workflow=plan, supports step comments + approval, and isolates plans per user', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-gateway-plan-'));
  const asks: Record<string, unknown>[] = [];
  const storedPlans = new Map<string, any>();
  let seq = 0;
  const driver: RuntimeDriver = {
    async start() {
      const listeners = new Set<(e: RuntimeEvent) => void>();
      return {
        health: async () => ({ ok: true, workspaceId: '' }),
        onExit: () => {},
        onEvent: (l) => void listeners.add(l),
        stop: async () => {},
        call: (async (method: string, params: any): Promise<any> => {
          if (method === 'connect') return { ok: true };
          if (method === 'newConversation') return { sessionId: `p${++seq}` };
          if (method === 'plan') return storedPlans.get(params.sessionId) ?? null;
          if (method === 'commentPlanTask') {
            const p = storedPlans.get(params.sessionId);
            if (!p?.tasks?.[params.taskIndex]) throw new Error('PLAN_TASK_UNKNOWN');
            p.tasks[params.taskIndex].comment = params.comment;
            return p;
          }
          if (method === 'approvePlan') {
            const p = storedPlans.get(params.sessionId);
            if (!p?.tasks?.length) throw new Error('PLAN_REQUIRED');
            p.approvedAt = '2026-12-15T12:00:00.000Z';
            return p;
          }
          if (method === 'ask') {
            asks.push({ ...params });
            if (params.workflow === 'plan') {
              storedPlans.set(params.sessionId, {
                goal: 'วางแผนโครงการ',
                tasks: [{ title: 'ขั้นที่ 1', status: 'todo' }],
              });
            }
            return { sessionId: params.sessionId, status: 'review', answer: 'ok', sources: [] } as AskResult;
          }
          return [];
        }) as any,
      };
    },
  };
  const manager = new RuntimeManager({ dataRoot, driver });
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}, DEFAULT_QUOTAS),
    authenticate: async (authorization) => {
      const token = authorization?.replace(/^Bearer /, '');
      return token === 'alice'
        ? { userId: 'alice-synthetic', email: 'alice@example.test', admin: false }
        : token === 'bob'
          ? { userId: 'bob-synthetic', email: 'bob@example.test', admin: false }
          : null;
    },
    audit: () => {},
    quotas: DEFAULT_QUOTAS,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, path: string, init: RequestInit = {}) =>
    fetch(baseUrl + path, {
      ...init,
      headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json', ...init.headers },
    });
  try {
    const ws = await (
      await call('alice', '/api/workspaces', { method: 'POST', body: JSON.stringify({ name: 'A' }) })
    ).json();
    const conv = await (
      await call('alice', `/api/workspaces/${ws.id}/conversations`, { method: 'POST', body: '{}' })
    ).json();
    const runRes = await call('alice', `/api/workspaces/${ws.id}/runs`, {
      method: 'POST',
      body: JSON.stringify({ text: 'ช่วยวางแผนงานนี้', sessionId: conv.sessionId, workflow: 'plan' }),
    });
    assert.equal(runRes.status, 202);
    for (let i = 0; i < 30 && asks.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(asks[0]?.workflow, 'plan');

    const commentRes = await call(
      'alice',
      `/api/workspaces/${ws.id}/conversations/${conv.sessionId}/plan/tasks/0`,
      {
        method: 'PATCH',
        body: JSON.stringify({ comment: 'เพิ่มตัวชี้วัด' }),
      },
    );
    assert.equal(commentRes.status, 200);
    assert.equal((await commentRes.json()).plan.tasks[0].comment, 'เพิ่มตัวชี้วัด');

    // User B cannot comment on or approve User A's plan.
    const bobComment = await call(
      'bob',
      `/api/workspaces/${ws.id}/conversations/${conv.sessionId}/plan/tasks/0`,
      {
        method: 'PATCH',
        body: JSON.stringify({ comment: 'tamper' }),
      },
    );
    assert.equal(bobComment.status, 404);
    const bobApprove = await call(
      'bob',
      `/api/workspaces/${ws.id}/conversations/${conv.sessionId}/plan/approve`,
      {
        method: 'POST',
        body: '{}',
      },
    );
    assert.equal(bobApprove.status, 404);

    const approveRes = await call(
      'alice',
      `/api/workspaces/${ws.id}/conversations/${conv.sessionId}/plan/approve`,
      {
        method: 'POST',
        body: '{}',
      },
    );
    assert.equal(approveRes.status, 200);
    assert.ok((await approveRes.json()).plan.approvedAt);
  } finally {
    server.close();
  }
});
