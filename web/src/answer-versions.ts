// "ตอบใหม่" on the web asks again with a turn that starts with REVISE_PREFIX (as Desktop does). In the transcript
// such a turn and the answer it replaced fold into the new answer, which keeps ‹ 2/2 › to look back at the others.

/** Desktop's request to answer again (desktop/electron/memory.ts REVISE_REQUEST). */
export const REVISE_PREFIX = 'แก้คำตอบก่อนหน้าตามนี้:';

/** Desktop's request to answer again, as the composer sends it. */
export const reviseRequest = (note: string, answer: string, latest: boolean) => {
  const first = (answer.split('\n').find((line) => line.trim()) || '').trim().slice(0, 80);
  return `${REVISE_PREFIX} ${note}` + (latest || !first ? '' : `\n(คำตอบที่ขึ้นต้นว่า “${first}”)`);
};

/** What a revise turn asked for, in one short line ("ยาวไป, ใช้ภาษาทางการ"). */
export const reviseNote = (body: string) =>
  body.slice(REVISE_PREFIX.length).split('\n')[0]!.trim().slice(0, 120);

export type AnswerVersions = {
  /** Turns drawn only as an earlier version of a later answer: replaced answers and their revise turns. */
  hidden: Set<number>;
  /** The newest answer of each chain, with every version's index in order (oldest first). */
  groups: Map<number, number[]>;
  /** For a version that came from a revise turn: what that turn asked for. */
  notes: Map<number, string>;
};

export function answerVersions(messages: readonly { role: string; body: string }[]): AnswerVersions {
  const hidden = new Set<number>();
  const groups = new Map<number, number[]>();
  const notes = new Map<number, string>();
  for (let i = 1; i < messages.length - 1; i++) {
    const turn = messages[i]!;
    if (turn.role !== 'user' || !turn.body.startsWith(REVISE_PREFIX)) continue;
    if (messages[i - 1]!.role !== 'assistant' || messages[i + 1]!.role !== 'assistant') continue;
    const chain = groups.get(i - 1) ?? [i - 1];
    groups.delete(i - 1);
    chain.push(i + 1);
    groups.set(i + 1, chain);
    hidden.add(i - 1);
    hidden.add(i);
    notes.set(i + 1, reviseNote(turn.body));
  }
  return { hidden, groups, notes };
}
