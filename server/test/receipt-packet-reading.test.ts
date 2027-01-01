// Synthetic tests: why reading a claim file found nothing. A full OCR queue or a timeout says "busy" (try again later),
// never "no text on the file" or "OCR not running". No real OCR or AI is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReceiptPacketService } from '../src/gateway/receipt-packets.ts';
import { SidecarQueue } from '../src/gateway/sidecar-queue.ts';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=',
  'base64',
);
// Enough of a PDF for the packet to take it; its text is stubbed below as empty, like a scan.
const SCANNED_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);

async function readOne(
  options: {
    http?: typeof fetch;
    ocrQueue?: SidecarQueue;
    ocrUrl?: string | null;
    readReplyMs?: number;
  },
  file: { name: string; bytes: Buffer } = { name: 'ใบเสร็จ.png', bytes: VALID_PNG },
) {
  const root = mkdtempSync(join(tmpdir(), 'packet-reading-'));
  try {
    const service = new ReceiptPacketService({
      dataRoot: root,
      ...(options.ocrUrl === null ? {} : { ocrUrl: options.ocrUrl ?? 'http://127.0.0.1:8766' }),
      ...(options.ocrQueue ? { ocrQueue: options.ocrQueue } : {}),
      ...(options.readReplyMs ? { readReplyMs: options.readReplyMs } : {}),
      http: options.http ?? (async () => Response.json({ ok: true, result: { text: '' } })),
      docPrivacy: async () => ({ redactedText: '' }),
    });
    const created = await service.create('usr_a');
    const { packet } = await service.addSources('usr_a', created.id, created.revision, [file]);
    return await service.readSource('usr_a', packet.id, packet.documents[0].id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const busy = { kind: null, via: 'none', reason: 'busy' };

test('a full OCR queue answers busy, and the OCR is not called', async () => {
  const queue = new SidecarQueue({ maxConcurrent: 1, maxQueued: 0 });
  let release!: () => void;
  const held = queue.run(() => new Promise<void>((done) => (release = done)));
  let calls = 0;
  const reading = await readOne({
    ocrQueue: queue,
    http: async () => {
      calls += 1;
      return Response.json({ ok: true, result: { text: 'ใบเสร็จรับเงิน' } });
    },
  });
  assert.deepEqual(reading, busy);
  assert.equal(calls, 0);
  release();
  await held;
});

test('a wait in the OCR queue that runs out answers busy', async () => {
  const queue = new SidecarQueue({ maxConcurrent: 1, maxQueued: 2, waitMs: 10, backgroundWaitMs: 30 });
  let release!: () => void;
  const held = queue.run(() => new Promise<void>((done) => (release = done)));
  assert.deepEqual(await readOne({ ocrQueue: queue, readReplyMs: 500 }), busy);
  release();
  await held;
});

test('an OCR reading that runs out of time answers busy, for a picture and for a scanned PDF', async () => {
  const timedOut = async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  assert.deepEqual(await readOne({ http: timedOut }), busy);
  assert.deepEqual(await readOne({ http: timedOut }, { name: 'สแกน.pdf', bytes: SCANNED_PDF }), busy);
});

test('an OCR that says it is overloaded answers busy', async () => {
  for (const status of [429, 503])
    assert.deepEqual(await readOne({ http: async () => Response.json({ ok: false }, { status }) }), busy);
});

test('the other reasons stay as they were', async () => {
  const unreachable = async () => {
    throw new TypeError('fetch failed');
  };
  // OCR not running: a picture says so; a scan says no text.
  assert.deepEqual(await readOne({ http: unreachable }), { kind: null, via: 'none', reason: 'ocr-off' });
  assert.deepEqual(await readOne({ http: unreachable }, { name: 'สแกน.pdf', bytes: SCANNED_PDF }), {
    kind: null,
    via: 'none',
    reason: 'no-text',
  });
  // No OCR configured.
  assert.deepEqual(await readOne({ ocrUrl: null }), { kind: null, via: 'none', reason: 'ocr-off' });
  // The OCR read the file and found nothing.
  assert.deepEqual(await readOne({}), { kind: null, via: 'none', reason: 'no-text' });
  // Any other OCR failure is not busy.
  assert.deepEqual(await readOne({ http: async () => Response.json({ ok: false }, { status: 500 }) }), {
    kind: null,
    via: 'none',
    reason: 'no-text',
  });
  // And a reading still sorts the file.
  assert.deepEqual(
    await readOne({ http: async () => Response.json({ ok: true, result: { text: 'ใบเสร็จรับเงิน' } }) }),
    { kind: 'receipt', cue: 'ใบเสร็จรับเงิน', via: 'ocr' },
  );
});
