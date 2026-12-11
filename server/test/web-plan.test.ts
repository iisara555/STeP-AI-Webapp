import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../harness/desktop/electron/store.ts';
import type { Harness } from '../../harness/desktop/electron/service.ts';
import type { WorkPlan } from '../../harness/desktop/src/types.ts';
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
  return { store, session, host, asked, told, signal: new AbortController().signal };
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
