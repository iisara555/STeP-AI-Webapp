import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPacketSource, type PacketReading } from '../web/src/packet-reading.ts';

const queued: PacketReading = { kind: null, via: 'none', reason: 'queued' };

test('a claim file queued for the OCR is asked for again until it is read', async () => {
  const answers: PacketReading[] = [queued, queued, { kind: 'receipt', cue: 'ใบเสร็จรับเงิน', via: 'ocr' }];
  const waits: number[] = [];
  const found = await readPacketSource(async () => answers.shift()!, {
    againMs: 5,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  assert.deepEqual(found, { kind: 'receipt', cue: 'ใบเสร็จรับเงิน', via: 'ocr' });
  assert.deepEqual(waits, [5, 5]);
});

test('asking again stops at the give-up time, when the person leaves the case, or on a failed request', async () => {
  let clock = 0;
  let asks = 0;
  const late = await readPacketSource(
    async () => {
      asks += 1;
      return queued;
    },
    { giveUpMs: 30, againMs: 10, now: () => clock, sleep: async (ms) => void (clock += ms) },
  );
  assert.equal(late, null);
  assert.equal(asks, 4);

  let wanted = true;
  const left = await readPacketSource(async () => queued, {
    stillWanted: () => wanted,
    sleep: async () => {
      wanted = false;
    },
  });
  assert.equal(left, null);

  assert.equal(
    await readPacketSource(async () => {
      throw new Error('NETWORK_ERROR');
    }),
    null,
  );
  // A reading with nothing found is an answer, not a reason to ask again.
  assert.deepEqual(await readPacketSource(async () => ({ kind: null, via: 'none', reason: 'no-text' })), {
    kind: null,
    via: 'none',
    reason: 'no-text',
  });
});
