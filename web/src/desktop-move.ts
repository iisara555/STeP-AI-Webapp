// "ย้ายงานจาก STeP Desktop": Desktop saves one file with a person's chats, memories and own Skills; this reads it in the
// browser and sends each part to the Gateway. Sending the same file again adds nothing twice, so a move that stopped
// half way is simply started again.
import type { Host } from './host.ts';

type DesktopChat = { id: string; title?: string; messages: unknown[]; draft?: unknown };
export type DesktopFile = {
  chats: DesktopChat[];
  memories: unknown[];
  skills: { name?: string; text: string }[];
};
export type MovePart = keyof DesktopFile;
export type MoveCounts = { imported: number; skipped: number; refused: number };
export type MoveResult = Partial<Record<MovePart, MoveCounts>>;

const FORMAT = 'step-desktop-move';
const VERSION = 1;
/** What one request may carry: IMPORT_CHATS_MAX on the Gateway, and room under its 2 MB body limit. */
const BATCH_CHATS = 20;
const BATCH_BYTES = 1_800_000;
const MEMORIES_PER_CALL = 200;
/** The Gateway read the item and will not keep it. Any other error stops the move. */
const REFUSED = new Set([
  'INVALID_INPUT',
  'BODY_TOO_LARGE',
  'PERSONAL_SKILL_PRIVATE_TEXT',
  'PERSONAL_SKILL_LIMIT',
]);
const codeOf = (error: unknown) => String((error as { code?: unknown } | null)?.code ?? '');

export function readDesktopFile(text: string): DesktopFile {
  let raw: Record<string, unknown> | null;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('DESKTOP_FILE_INVALID');
  }
  if (raw?.format !== FORMAT || typeof raw.version !== 'number') throw new Error('DESKTOP_FILE_INVALID');
  if (raw.version > VERSION) throw new Error('DESKTOP_FILE_NEWER');
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  return {
    chats: list(raw.chats).filter((c) => typeof c?.id === 'string' && Array.isArray(c.messages)),
    memories: list(raw.memories),
    skills: list(raw.skills).filter((s) => typeof s?.text === 'string'),
  };
}

export function chatBatches(chats: DesktopChat[]) {
  const batches: DesktopChat[][] = [];
  const encoder = new TextEncoder();
  let room = 0;
  let tooLarge = 0;
  for (const chat of chats) {
    const bytes = encoder.encode(JSON.stringify(chat)).length;
    if (bytes > BATCH_BYTES) {
      tooLarge++;
      continue;
    }
    const last = batches.at(-1);
    if (last && last.length < BATCH_CHATS && bytes <= room) last.push(chat);
    else {
      batches.push([chat]);
      room = BATCH_BYTES;
    }
    room -= bytes;
  }
  return { batches, tooLarge };
}

export async function moveFromDesktop(
  host: Pick<Host, 'call'>,
  file: DesktopFile,
  chosen: Record<MovePart, boolean>,
  onProgress: (done: number) => void = () => {},
): Promise<MoveResult> {
  const result: MoveResult = {};
  const { batches, tooLarge } = chatBatches(chosen.chats ? file.chats : []);
  const memories = chosen.memories ? file.memories : [];
  const skills = chosen.skills ? file.skills : [];
  const total = batches.length + Math.ceil(memories.length / MEMORIES_PER_CALL) + skills.length;
  let done = 0;
  const step = () => onProgress(++done / total);

  if (chosen.chats && file.chats.length) {
    const counts = (result.chats = { imported: 0, skipped: 0, refused: tooLarge });
    const send = async (chats: DesktopChat[]): Promise<void> => {
      try {
        const saved = await host.call<Omit<MoveCounts, 'refused'>>('desktop.chats', { chats });
        counts.imported += saved.imported;
        counts.skipped += saved.skipped;
      } catch (error) {
        if (!REFUSED.has(codeOf(error))) throw error;
        // One chat in the batch is the trouble: the rest still go, one at a time.
        if (chats.length === 1) counts.refused++;
        else for (const chat of chats) await send([chat]);
      }
    };
    for (const batch of batches) {
      await send(batch);
      step();
    }
  }
  if (memories.length) {
    const counts = (result.memories = { imported: 0, skipped: 0, refused: 0 });
    for (let at = 0; at < memories.length; at += MEMORIES_PER_CALL) {
      const saved = await host.call<MoveCounts>('desktop.memories', {
        memories: memories.slice(at, at + MEMORIES_PER_CALL),
      });
      for (const key of ['imported', 'skipped', 'refused'] as const) counts[key] += saved[key];
      step();
    }
  }
  if (skills.length) {
    const counts = (result.skills = { imported: 0, skipped: 0, refused: 0 });
    for (const skill of skills) {
      try {
        await host.call('skill.import', { text: skill.text, fileName: skill.name ?? '' });
        counts.imported++;
      } catch (error) {
        if (codeOf(error) === 'PERSONAL_SKILL_EXISTS') counts.skipped++;
        else if (REFUSED.has(codeOf(error))) counts.refused++;
        else throw error;
      }
      step();
    }
  }
  return result;
}
