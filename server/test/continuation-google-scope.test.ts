import { test } from 'node:test';
import assert from 'node:assert/strict';
import { googleInstructions, googleOperations, type GoogleGrant } from '../src/google-tool.ts';

test('B2: resumed work advertises only previously authorized Google reads', () => {
  const grant: GoogleGrant = {
    account: 'synthetic@example.test',
    services: ['calendar', 'gmail-send', 'drive'],
  };
  const reads = googleOperations(grant, true);
  assert.ok(reads.some((op) => op.operation === 'calendar.events'));
  assert.ok(reads.some((op) => op.operation === 'docs.get'));
  assert.ok(reads.every((op) => !op.write));
  assert.ok(!reads.some((op) => op.operation === 'gmail.get'));
  assert.ok(googleOperations(grant).some((op) => op.write));
  const prompt = googleInstructions(grant, 0, true);
  assert.match(prompt, /Only read operations are enabled for this run/);
  assert.doesNotMatch(prompt, /calendar.createEvent/);
});
