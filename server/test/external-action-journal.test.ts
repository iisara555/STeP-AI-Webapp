import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../src/gateway/run-store.ts';
import { executeJournaledAction } from '../src/gateway/external-action-journal.ts';

const reviewRequired = /EXTERNAL_ACTION_REVIEW_REQUIRED/;
const unavailable = /EXTERNAL_ACTION_JOURNAL_UNAVAILABLE/;

const key = {
  ownerId: 'synthetic-alice',
  workspaceId: 'synthetic-ws',
  sessionId: 'synthetic-chat',
  runId: 'synthetic-run',
  digest: 'a'.repeat(64),
};

test('A4: restart blocks confirmed and ambiguous writes without crossing tenants', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-action-journal-'));
  let store = new RunStore(join(root, 'runs.sqlite'));
  let calls = 0;
  const send = async () => ++calls;
  try {
    assert.equal(await executeJournaledAction(store, key, send), 1);
    await assert.rejects(executeJournaledAction(store, key, send), reviewRequired);
    const pending = { ...key, digest: 'b'.repeat(64) };
    assert.equal(store.reserveExternalAction(pending), true);
    const failed = { ...key, digest: 'c'.repeat(64) };
    await assert.rejects(
      executeJournaledAction(store, failed, async () => {
        calls++;
        throw new Error('synthetic provider timeout');
      }),
      reviewRequired,
    );
    store.close();
    store = new RunStore(join(root, 'runs.sqlite'));
    for (const action of [key, pending, failed]) {
      const resumed = { ...action, runId: 'resumed-run' };
      await assert.rejects(executeJournaledAction(store, resumed, send), reviewRequired);
    }
    assert.equal(calls, 2);
    assert.equal(await executeJournaledAction(store, { ...key, ownerId: 'synthetic-bob' }, send), 3);
    store.close();
    await assert.rejects(executeJournaledAction(store, key, send), unavailable);
    assert.equal(calls, 3);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('A4: concurrent identical dispatch is reserved once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-action-race-'));
  const store = new RunStore(join(root, 'runs.sqlite'));
  let release!: () => void;
  try {
    const held = () => new Promise<void>((resolve) => (release = resolve));
    const first = executeJournaledAction(store, key, held);
    await assert.rejects(
      executeJournaledAction(store, key, async () => {}),
      reviewRequired,
    );
    release();
    await first;
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('A4: a write refused before reaching the provider keeps its error and may be tried again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-action-refused-'));
  const store = new RunStore(join(root, 'runs.sqlite'));
  const refused = (error: unknown) => error instanceof Error && error.message === 'GOOGLE_NOT_CONNECTED';
  let calls = 0;
  try {
    await assert.rejects(
      executeJournaledAction(
        store,
        key,
        async () => {
          calls++;
          throw new Error('GOOGLE_NOT_CONNECTED');
        },
        refused,
      ),
      /GOOGLE_NOT_CONNECTED/,
    );
    assert.equal(await executeJournaledAction(store, key, async () => ++calls, refused), 2);
    await assert.rejects(
      executeJournaledAction(store, key, async () => ++calls, refused),
      reviewRequired,
    );
    assert.equal(calls, 2);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
