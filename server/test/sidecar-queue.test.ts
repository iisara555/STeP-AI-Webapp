// Synthetic tests for SidecarQueue bounded FIFO backpressure and shared OCR serialization across services.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiNotes } from '../src/gateway/ai-notes.ts';
import { GatewayError } from '../src/gateway/runs.ts';
import { SidecarQueue } from '../src/gateway/sidecar-queue.ts';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('SidecarQueue serializes FIFO up to maxConcurrent and rejects immediately when maxQueued is full', async () => {
  const queue = new SidecarQueue({ maxConcurrent: 1, maxQueued: 2, waitMs: 5_000, busyCode: 'OCR_BUSY' });
  const order: string[] = [];
  const d1 = deferred<void>();
  const d2 = deferred<void>();
  const d3 = deferred<void>();

  const p1 = queue.run(async () => {
    order.push('start-1');
    await d1.promise;
    order.push('end-1');
    return 1;
  });
  const p2 = queue.run(async () => {
    order.push('start-2');
    await d2.promise;
    order.push('end-2');
    return 2;
  });
  const p3 = queue.run(async () => {
    order.push('start-3');
    await d3.promise;
    order.push('end-3');
    return 3;
  });

  // 1 active + 2 queued: the 4th caller must fail fast with OCR_BUSY.
  await assert.rejects(
    () => queue.run(async () => 4),
    (err: unknown) => err instanceof GatewayError && err.code === 'OCR_BUSY',
  );
  assert.deepEqual(queue.stats(), {
    active: 1,
    queued: 2,
    maxConcurrent: 1,
    maxQueued: 2,
    rejected: 1,
    timedOut: 0,
  });

  d1.resolve();
  assert.equal(await p1, 1);
  d2.resolve();
  assert.equal(await p2, 2);
  d3.resolve();
  assert.equal(await p3, 3);

  assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3']);
  assert.equal(queue.stats().active, 0);
  assert.equal(queue.stats().queued, 0);
});

test('SidecarQueue times out queued waiters, honours AbortSignal, and recovers after task failure', async () => {
  const queue = new SidecarQueue({ maxConcurrent: 1, maxQueued: 4, waitMs: 40, busyCode: 'OCR_BUSY' });
  const hold = deferred<void>();

  const failing = queue.run(async () => {
    await hold.promise;
    throw new Error('upstream boom');
  });

  const controller = new AbortController();
  const aborted = queue.run(async () => 'never', controller.signal);
  controller.abort();
  await assert.rejects(
    () => aborted,
    (err: unknown) => err instanceof GatewayError && err.code === 'OCR_BUSY',
  );

  const timedOut = queue.run(async () => 'late');
  await assert.rejects(
    () => timedOut,
    (err: unknown) => err instanceof GatewayError && err.code === 'OCR_BUSY',
  );
  assert.equal(queue.stats().timedOut, 1);

  hold.resolve();
  await assert.rejects(() => failing, /upstream boom/);

  // Slot must be cleanly released after rejection.
  assert.equal(await queue.run(async () => 'recovered'), 'recovered');
  assert.equal(queue.stats().active, 0);
  assert.equal(queue.stats().queued, 0);
});

test('AiNotes shares the OCR SidecarQueue and surfaces OCR_BUSY when the queue is full', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocr-queue-'));
  try {
    const queue = new SidecarQueue({ maxConcurrent: 1, maxQueued: 0, waitMs: 5_000, busyCode: 'OCR_BUSY' });
    const inFlight = deferred<void>();
    const hold = queue.run(() => inFlight.promise);

    let fetchCalls = 0;
    const notes = new AiNotes({
      dataRoot: root,
      ocrUrl: 'http://127.0.0.1:8766',
      ocrQueue: queue,
      ai: () => ({ baseUrl: 'http://127.0.0.1:9', model: 'synthetic' }),
      reserve: () => {},
      privacy: (text) => ({ action: 'allow', redactedText: text }),
      fetch: async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ ok: true, result: { text: 'ข้อความสังเคราะห์' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    const fakePdf = Buffer.from('%PDF-1.4 synthetic');
    await assert.rejects(
      () => notes.extract('usr_a', fakePdf),
      (err: unknown) => err instanceof GatewayError && err.code === 'OCR_BUSY',
    );
    assert.equal(fetchCalls, 0, 'OCR HTTP request must not fire while queue rejects');

    inFlight.resolve();
    await hold;

    const extracted = await notes.extract('usr_a', fakePdf);
    assert.equal(extracted.original, 'ข้อความสังเคราะห์');
    assert.equal(fetchCalls, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
