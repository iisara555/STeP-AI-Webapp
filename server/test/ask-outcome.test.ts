import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answeredStatus, planCompletionCode } from '../src/workspace/ask-outcome.ts';

test('a clarifying question from Desktop’s router is an answer the person replies to, not a failed run', () => {
  assert.equal(answeredStatus({ status: 'waiting', clarification: true }), 'review');
  assert.equal(answeredStatus({ status: 'review' }), 'review');
  // Waiting for anything else (a permission, a paused long task) still is not an answer.
  assert.equal(answeredStatus({ status: 'waiting' }), 'waiting');
  assert.equal(answeredStatus({ status: 'error', clarification: true }), 'error');
});

test('B3: only an executed, approved, nonempty and completed checklist qualifies as done', () => {
  const session = (statuses: string[], status: string) => ({
    workPlan: { approvedAt: '2026-12-10T00:00:00Z', tasks: statuses.map((status) => ({ status })) },
    longTask: { status },
  });
  assert.equal(planCompletionCode(session(['done', 'done'], 'completed'), true), undefined);
  assert.equal(planCompletionCode(session(['done', 'todo'], 'budget'), true), 'LONG_TASK_BUDGET');
  assert.equal(planCompletionCode(session(['done', 'doing'], 'paused'), true), 'PLAN_INCOMPLETE');
  assert.equal(planCompletionCode(session(['done', 'blocked'], 'blocked'), true), 'PLAN_BLOCKED');
  assert.equal(planCompletionCode(session(['done'], 'paused'), true), 'PLAN_INCOMPLETE');
  assert.equal(planCompletionCode(session([], 'completed'), true), 'PLAN_INCOMPLETE');
  assert.equal(planCompletionCode({}, true), 'PLAN_INCOMPLETE');
  assert.equal(planCompletionCode({ workPlan: { tasks: [{ status: 'done' }] } }, true), 'PLAN_INCOMPLETE');
  assert.equal(planCompletionCode(session(['todo'], 'paused'), false), undefined);
});
