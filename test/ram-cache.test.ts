import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatViewCache, InFlightMap, RamCache, FileCache } from '../web/src/ram-cache.ts';

test('RamCache enforces maxEntries LRU eviction and TTL freshness', async () => {
  const cache = new RamCache<string>({ maxEntries: 2, ttlMs: 50 });
  cache.set('a', 'one');
  cache.set('b', 'two');
  assert.equal(cache.size, 2);

  // Access 'a' so 'b' becomes least-recently-used.
  assert.deepEqual(cache.get('a'), { value: 'one', fresh: true });
  assert.equal(cache.peekFresh('a'), 'one');

  cache.set('c', 'three');
  assert.equal(cache.size, 2);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a')?.value, 'one');
  assert.equal(cache.get('c')?.value, 'three');

  // Wait past TTL -> get still returns stale value with fresh: false; peekFresh returns undefined.
  await new Promise((r) => setTimeout(r, 70));
  assert.deepEqual(cache.get('c'), { value: 'three', fresh: false });
  assert.equal(cache.peekFresh('c'), undefined);

  cache.set('prefix:1', 'x');
  cache.set('prefix:2', 'y');
  cache.deletePrefix('prefix:');
  assert.equal(cache.get('prefix:1'), undefined);
  assert.equal(cache.get('prefix:2'), undefined);

  cache.clear();
  assert.equal(cache.size, 0);
});

test('InFlightMap deduplicates concurrent calls and cleans up on reject', async () => {
  const inflight = new InFlightMap();
  let calls = 0;
  let resolveFirst!: (val: string) => void;
  const first = () =>
    new Promise<string>((resolve) => {
      calls++;
      resolveFirst = resolve;
    });

  const p1 = inflight.dedupe('k', first);
  const p2 = inflight.dedupe('k', first);
  assert.equal(p1, p2);
  assert.equal(calls, 1);
  assert.equal(inflight.size, 1);

  resolveFirst('ok');
  assert.equal(await p1, 'ok');
  assert.equal(await p2, 'ok');
  assert.equal(inflight.size, 0);

  await assert.rejects(
    inflight.dedupe('err', async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(inflight.size, 0);
});

test('FileCache drops the least recently used file past its size and forgets a replaced one', () => {
  const file = (size: number) => new Blob([new Uint8Array(size)]);
  const cache = new FileCache(100);
  cache.set('a', file(40));
  cache.set('b', file(40));
  assert.equal(cache.get('a')?.size, 40);
  cache.set('c', file(40));
  assert.equal(cache.get('b'), undefined, 'b was used longest ago');
  assert.ok(cache.get('a') && cache.get('c'));
  cache.set('huge', file(101));
  assert.equal(cache.get('huge'), undefined);
  assert.ok(cache.get('a') && cache.get('c'), 'a file too big to keep pushes nothing out');
  cache.verify('a', 40);
  assert.ok(cache.get('a'));
  cache.verify('a', 41);
  assert.equal(cache.get('a'), undefined);
  cache.clear();
  assert.equal(cache.get('c'), undefined);
});

test('signing out or switching account forgets what a form prepared and nobody sent', () => {
  const cache = createChatViewCache<unknown, { text: string }>();
  cache.handoffs.set('task', { text: 'synthetic letter' });
  cache.clear();
  assert.equal(cache.handoffs.size, 0);
});
