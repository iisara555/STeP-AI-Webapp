import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answeredStatus } from '../src/workspace/ask-outcome.ts';

test('a clarifying question from Desktop’s router is an answer the person replies to, not a failed run', () => {
  assert.equal(answeredStatus({ status: 'waiting', clarification: true }), 'review');
  assert.equal(answeredStatus({ status: 'review' }), 'review');
  // Waiting for anything else (a permission, a paused long task) still is not an answer.
  assert.equal(answeredStatus({ status: 'waiting' }), 'waiting');
  assert.equal(answeredStatus({ status: 'error', clarification: true }), 'error');
});
