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

/**
 * How long the web keeps asking. On the Gateway a claim file may wait 15 minutes in the OCR queue
 * (SIDECAR_BACKGROUND_WAIT_MS) and then read up to 2 more (PACKET_OCR_TIMEOUT_MS): 18 minutes covers both.
 */
export const PACKET_READ_GIVE_UP_MS = 18 * 60_000;
const PACKET_READ_AGAIN_MS = 10_000;

/** What the web makes of a file still queued when it stops asking: busy, so staff get "อ่านใหม่". */
const GAVE_UP: PacketReading = { kind: null, via: 'none', reason: 'busy' };

/**
 * Asks for a file's reading, and asks again while it is queued, so a long OCR queue no longer drops it. At
 * `giveUpMs` it answers `busy` (try again later); when `stillWanted` says the person left the case, or a request
 * fails, it ends with null.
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
    if (options.stillWanted?.() === false) return null;
    if (now() >= until) return { ...GAVE_UP };
    await sleep(options.againMs ?? PACKET_READ_AGAIN_MS);
    if (options.stillWanted?.() === false) return null;
  }
}
