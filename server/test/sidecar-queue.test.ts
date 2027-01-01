// Synthetic tests for SidecarQueue bounded FIFO backpressure and shared OCR serialization across services.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiNotes } from '../src/gateway/ai-notes.ts';
import { PACKET_OCR_TIMEOUT_MS, ReceiptPacketService } from '../src/gateway/receipt-packets.ts';
import { ReceiptService } from '../src/gateway/receipts.ts';
import { GatewayError } from '../src/gateway/runs.ts';
import { SIDECAR_BACKGROUND_WAIT_MS, SidecarQueue } from '../src/gateway/sidecar-queue.ts';
import { PACKET_READ_GIVE_UP_MS } from '../../web/src/packet-reading.ts';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=',
  'base64',
);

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

test('SidecarQueue keeps background work waiting past the interactive limit, within the same queue bound', async () => {
  // 1 worker, 3 waiting places: interactive callers give up after 40 ms, background work after 1 s.
  const queue = new SidecarQueue({ maxConcurrent: 1, maxQueued: 3, waitMs: 40, backgroundWaitMs: 1_000 });
  const slot = deferred<void>();
  const order: string[] = [];
  const running = queue.run(async () => {
    await slot.promise;
    order.push('first');
  });
  const interactive = queue.run(async () => order.push('interactive'));
  const packetA = queue.run(async () => order.push('background-a'), { background: true });
  const packetB = queue.run(async () => order.push('background-b'), { background: true });

  // More work than workers and places: the queue stays bounded for background work too.
  await assert.rejects(
    () => queue.run(async () => 'over', { background: true }),
    (err: unknown) => err instanceof GatewayError && err.code === 'OCR_BUSY',
  );

  // Past the interactive limit: only the interactive caller gave up.
  await assert.rejects(
    () => interactive,
    (err: unknown) => err instanceof GatewayError && err.code === 'OCR_BUSY',
  );
  await new Promise((done) => setTimeout(done, 120));
  assert.equal(queue.stats().queued, 2, 'background work is still waiting after 3× the interactive limit');
  assert.equal(queue.stats().timedOut, 1);

  slot.resolve();
  await running;
  await packetA;
  await packetB;
  assert.deepEqual(order, ['first', 'background-a', 'background-b']);
  assert.equal(queue.stats().active, 0);
});

test('SidecarQueue still ends a background wait at its own limit', async () => {
  const queue = new SidecarQueue({ maxConcurrent: 1, maxQueued: 2, waitMs: 20, backgroundWaitMs: 80 });
  const slot = deferred<void>();
  const running = queue.run(() => slot.promise);
  const started = Date.now();
  await assert.rejects(
    () => queue.run(async () => 'late', { background: true }),
    (err: unknown) => err instanceof GatewayError && err.code === 'OCR_BUSY',
  );
  assert.ok(Date.now() - started >= 70, 'background work waited its own limit, not the interactive one');
  slot.resolve();
  await running;
});

test('SidecarQueue never lets background work wait less than an interactive caller', async () => {
  const queue = new SidecarQueue({ maxConcurrent: 1, maxQueued: 1, waitMs: 60, backgroundWaitMs: 10 });
  const slot = deferred<void>();
  const running = queue.run(() => slot.promise);
  const waiting = queue.run(async () => 'read', { background: true });
  await new Promise((done) => setTimeout(done, 30));
  slot.resolve();
  await running;
  assert.equal(await waiting, 'read');
});

test('ReceiptService waits for the OCR as background work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocr-queue-receipt-'));
  try {
    const queue = new SidecarQueue({ maxConcurrent: 1, maxQueued: 2, waitMs: 20, backgroundWaitMs: 2_000 });
    const slot = deferred<void>();
    const held = queue.run(() => slot.promise);
    let ocrCalls = 0;
    const receipts = new ReceiptService({
      dataRoot: root,
      ocrUrl: 'http://127.0.0.1:8766',
      ocrQueue: queue,
      vision: false,
      ai: () => ({ baseUrl: 'http://127.0.0.1:9', model: 'synthetic', token: 'synthetic' }),
      fetch: async (url) => {
        if (String(url).includes('/api/ocr')) {
          ocrCalls += 1;
          return Response.json({ ok: true, result: { text: '' } });
        }
        return Response.json({ error: 'unused' }, { status: 500 });
      },
    });
    const check = await receipts.start('usr_a', 'ws_a', 'ใบเสร็จ.png', Buffer.from(VALID_PNG));
    await new Promise((done) => setTimeout(done, 120));
    // Six times the interactive limit: the check still waits its turn instead of failing unread.
    assert.equal((await receipts.get('usr_a', check.id)).status, 'running');
    assert.equal(queue.stats().queued, 1);
    slot.resolve();
    await held;
    for (let i = 0; i < 50 && (await receipts.get('usr_a', check.id)).status === 'running'; i += 1)
      await new Promise((done) => setTimeout(done, 20));
    assert.equal(ocrCalls, 1, 'the OCR read the receipt once its turn came');
    assert.notEqual((await receipts.get('usr_a', check.id)).code, 'OCR_BUSY');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('A claim file queued for the OCR answers queued, keeps its place, and is read on the next ask', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ocr-queue-packet-'));
  try {
    const queue = new SidecarQueue({ maxConcurrent: 1, maxQueued: 2, waitMs: 20, backgroundWaitMs: 2_000 });
    const slot = deferred<void>();
    const held = queue.run(() => slot.promise);
    let ocrCalls = 0;
    const service = new ReceiptPacketService({
      dataRoot: root,
      ocrUrl: 'http://127.0.0.1:8766',
      ocrQueue: queue,
      readReplyMs: 30,
      http: async () => {
        ocrCalls += 1;
        return Response.json({ ok: true, result: { text: 'ใบเสร็จรับเงิน\nร้านสังเคราะห์' } });
      },
    });
    const created = await service.create('usr_a');
    const { packet } = await service.addSources('usr_a', created.id, created.revision, [
      { name: 'ใบเสร็จ.png', bytes: VALID_PNG },
    ]);
    const sourceId = packet.documents[0].id;

    assert.deepEqual(await service.readSource('usr_a', packet.id, sourceId), {
      kind: null,
      via: 'none',
      reason: 'queued',
    });
    await new Promise((done) => setTimeout(done, 80));
    // Asking again joins the same waiting reading instead of queueing the file twice.
    assert.equal((await service.readSource('usr_a', packet.id, sourceId)).reason, 'queued');
    assert.equal(queue.stats().queued, 1);
    // Someone else cannot reach the reading.
    await assert.rejects(() => service.readSource('usr_b', packet.id, sourceId));

    slot.resolve();
    await held;
    await new Promise((done) => setTimeout(done, 20));
    const read = await service.readSource('usr_a', packet.id, sourceId);
    assert.equal(read.via, 'ocr');
    assert.equal(read.kind, 'receipt');
    assert.equal(ocrCalls, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the web keeps asking for a claim file at least as long as the Gateway may queue and read it', () => {
  // A file may wait the whole background limit and then take the whole OCR read time.
  assert.ok(PACKET_READ_GIVE_UP_MS >= SIDECAR_BACKGROUND_WAIT_MS + PACKET_OCR_TIMEOUT_MS);
});
