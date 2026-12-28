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

test('A4: the state is known before asking, and a repeat the employee confirmed runs once more', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-action-repeat-'));
  const store = new RunStore(join(root, 'runs.sqlite'));
  let calls = 0;
  let release!: () => void;
  try {
    assert.equal(store.externalActionState(key), undefined);
    assert.equal(await executeJournaledAction(store, key, async () => ++calls), 1);
    assert.equal(store.externalActionState({ ...key, runId: 'other-run' } as never), 'confirmed');
    assert.equal(store.externalActionState({ ...key, sessionId: 'other-chat' }), undefined);
    const again = { ...key, runId: 'next-run' };
    await assert.rejects(
      executeJournaledAction(store, again, async () => ++calls),
      reviewRequired,
    );
    assert.equal(await executeJournaledAction(store, again, async () => ++calls, undefined, true), 2);
    // An attempt still in flight is never replaced, even by a confirmed repeat.
    const inFlight = executeJournaledAction(
      store,
      { ...key, runId: 'third-run' },
      () => new Promise<number>((resolve) => (release = () => resolve(++calls))),
      undefined,
      true,
    );
    assert.equal(store.externalActionState(key), 'pending');
    await assert.rejects(
      executeJournaledAction(store, { ...key, runId: 'fourth-run' }, async () => ++calls, undefined, true),
      reviewRequired,
    );
    release();
    assert.equal(await inFlight, 3);
    assert.equal(calls, 3);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a partially created form remembers the failed step across restarts and never creates a duplicate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-partial-form-'));
  const path = join(root, 'runs.sqlite');
  let store = new RunStore(path);
  try {
    for (const step of ['questions', 'publish', 'access'] as const) {
      const k = { ...key, digest: step };
      let calls = 0;
      const create = async () => {
        calls++;
        return { incomplete: step, editUrl: 'https://example.invalid/form/edit' };
      };
      const result = await executeJournaledAction(store, k, create, undefined, false, (r) => r.incomplete);
      assert.equal(result.editUrl, 'https://example.invalid/form/edit');
      store.close();
      store = new RunStore(path);
      assert.equal(store.externalActionState(k), 'partial');
      assert.equal(store.partialStep(k), step);
      await assert.rejects(executeJournaledAction(store, k, create, undefined, true), reviewRequired);
      assert.equal(calls, 1);
    }
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
