import type { SourceReading } from '../../harness/desktop/src/evidence-reading.ts';

/**
 * What the Gateway says about one file of a claim case. Besides the Harness reasons, `queued` means the file still
 * waits for the OCR behind other people's files; asking again joins the same reading. `busy` means the OCR queue was
 * full or ran out of time: the file is fine, try again later.
 */
export type PacketReading = Omit<SourceReading, 'reason'> & {
  reason?: SourceReading['reason'] | 'queued' | 'busy';
};

/** What staff read under a file the OCR could not take now. */
export const PACKET_READ_BUSY = 'ระบบอ่านไฟล์มีคิวเต็ม ลองอ่านใหม่ภายหลัง หรือเลือกประเภทเองได้เลย';

/** The Gateway keeps a queued reading up to 15 minutes; the web asks again until then. */
export const PACKET_READ_GIVE_UP_MS = 15 * 60_000;
const PACKET_READ_AGAIN_MS = 10_000;

/**
 * Asks for a file's reading, and asks again while it is queued, so a long OCR queue no longer drops it. Stops at
 * `giveUpMs`, or when `stillWanted` says the person left the case; a failed request ends it too (null).
 */
export async function readPacketSource(
  ask: () => Promise<PacketReading>,
  options: {
    stillWanted?: () => boolean;
    giveUpMs?: number;
    againMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {},
): Promise<PacketReading | null> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const until = now() + (options.giveUpMs ?? PACKET_READ_GIVE_UP_MS);
  for (;;) {
    const found = await ask().catch(() => null);
    if (found?.reason !== 'queued') return found;
    if (now() >= until || options.stillWanted?.() === false) return null;
    await sleep(options.againMs ?? PACKET_READ_AGAIN_MS);
    if (options.stillWanted?.() === false) return null;
  }
}
