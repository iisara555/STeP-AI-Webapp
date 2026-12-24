import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProviderContext, TokenCount } from '../../harness/desktop/electron/providers.ts';
import type { Connection } from '../../harness/desktop/src/types.ts';
import { emptyAnswerRetryAdapter } from '../src/empty-answer-retry.ts';

const connection = { id: 'org', provider: 'compatible', model: 'step-chat' } as unknown as Connection;
function context(extra: Partial<ProviderContext> = {}) {
  const shown: string[] = [];
  const usage: TokenCount[] = [];
  let discarded = 0;
  const ctx: ProviderContext = {
    cwd: '/tmp',
    env: {},
    signal: new AbortController().signal,
    emit: (text) => shown.push(text),
    onUsage: (u) => usage.push(u),
    ...extra,
  };
  return {
    ctx,
    shown,
    usage,
    discarded: () => discarded,
    withDiscard: (c: ProviderContext) => ({ ...c, discard: (n: number) => void (discarded += n) }),
  };
}

test('a legacy empty answer is asked once more and the second answer is returned', async () => {
  let calls = 0;
  const { ctx, shown, usage } = context();
  const adapter = emptyAnswerRetryAdapter({
    async run(_prompt, _conn, c) {
      calls++;
      c.onUsage?.({ input: 100, output: 40, total: 140 });
      if (calls === 1) throw new Error('PROVIDER_STREAM_INCOMPLETE');
      c.emit('ระยะทางประมาณ 5 กม.');
      return 'ระยะทางประมาณ 5 กม.';
    },
  });
  assert.equal(await adapter.run('q', connection, ctx), 'ระยะทางประมาณ 5 กม.');
  assert.equal(calls, 2);
  assert.deepEqual(shown, ['ระยะทางประมาณ 5 กม.']);
  // Both attempts were billed, so the run reports both.
  assert.deepEqual(usage.at(-1), { input: 200, output: 80, total: 280 });
});

test('a second empty answer fails the run as before', async () => {
  let calls = 0;
  const { ctx } = context();
  const adapter = emptyAnswerRetryAdapter({
    async run() {
      calls++;
      throw new Error('PROVIDER_STREAM_INCOMPLETE');
    },
  });
  await assert.rejects(adapter.run('q', connection, ctx), /PROVIDER_STREAM_INCOMPLETE/);
  assert.equal(calls, 2);
});

test('other failures and cancelled runs are not retried', async () => {
  let calls = 0;
  const failing = emptyAnswerRetryAdapter({
    async run() {
      calls++;
      throw new Error('PROVIDER_BUSY');
    },
  });
  await assert.rejects(failing.run('q', connection, context().ctx), /PROVIDER_BUSY/);
  assert.equal(calls, 1);

  calls = 0;
  const stop = new AbortController();
  stop.abort();
  const cancelled = emptyAnswerRetryAdapter({
    async run() {
      calls++;
      throw new Error('PROVIDER_STREAM_INCOMPLETE');
    },
  });
  await assert.rejects(
    cancelled.run('q', connection, context({ signal: stop.signal }).ctx),
    /PROVIDER_STREAM_INCOMPLETE/,
  );
  assert.equal(calls, 1);
});

test('new Harness empty-response code retries once', async () => {
  let calls = 0;
  const { ctx } = context();
  const adapter = emptyAnswerRetryAdapter({
    async run() {
      if (++calls === 1) throw new Error('PROVIDER_EMPTY_RESPONSE');
      return 'ok';
    },
  });
  assert.equal(await adapter.run('q', connection, ctx), 'ok');
  assert.equal(calls, 2);
});

test('a partial stream is never silently replayed, even when discard is available', async () => {
  for (const discardAvailable of [false, true]) {
    for (const alreadyDiscarded of [false, true]) {
      let calls = 0;
      const t = context();
      const ctx = discardAvailable ? t.withDiscard(t.ctx) : t.ctx;
      const adapter = emptyAnswerRetryAdapter({
        async run(_p, _c, c) {
          calls++;
          c.emit('ครึ่งคำ');
          if (alreadyDiscarded) c.discard?.('ครึ่งคำ'.length);
          throw new Error('PROVIDER_STREAM_INCOMPLETE');
        },
      });
      await assert.rejects(adapter.run('q', connection, ctx), /PROVIDER_STREAM_INCOMPLETE/);
      assert.equal(calls, 1);
      assert.equal(t.discarded(), discardAvailable && alreadyDiscarded ? 'ครึ่งคำ'.length : 0);
    }
  }
});

test('an empty answer after native tool calls goes back to the engine instead of running the tools again', async () => {
  let calls = 0;
  let ran = 0;
  const { ctx } = context({ nativeToolCall: async () => (ran++, '{"ok":true}') });
  const adapter = emptyAnswerRetryAdapter({
    async run(_prompt, _conn, c) {
      calls++;
      await c.nativeToolCall!({ name: 'step_tool', arguments: '{}' }, c.signal);
      throw new Error('PROVIDER_EMPTY_RESPONSE');
    },
  });
  await assert.rejects(adapter.run('q', connection, ctx), /PROVIDER_EMPTY_RESPONSE/);
  assert.deepEqual([calls, ran], [1, 1]);
});
