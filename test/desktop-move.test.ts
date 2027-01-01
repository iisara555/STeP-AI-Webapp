// The file STeP Desktop saves for "ย้ายไปใช้บนเว็บ", read in the browser and sent in batches. Synthetic text only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../web/src/host.ts';
import { chatBatches, moveFromDesktop, readDesktopFile } from '../web/src/desktop-move.ts';

const chat = (n: number, text = 'สวัสดี') => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  title: `งาน ${n}`,
  messages: [{ role: 'user', text }],
});
const file = (more: object = {}) =>
  JSON.stringify({
    format: 'step-desktop-move',
    version: 1,
    chats: [chat(1), chat(2)],
    memories: [{ title: 'สไตล์', body: 'ทางการ' }],
    skills: [
      { name: 'a.md', text: 'A' },
      { name: 'b.md', text: 'B' },
      { name: 'c.md', text: 'C' },
    ],
    ...more,
  });

test('only a Desktop move file is read; a newer format says so instead of moving half of it', () => {
  const read = readDesktopFile(file());
  assert.deepEqual([read.chats.length, read.memories.length, read.skills.length], [2, 1, 3]);
  assert.throws(() => readDesktopFile('{'), /DESKTOP_FILE_INVALID/);
  assert.throws(() => readDesktopFile('{"schema_version":1,"messages":[]}'), /DESKTOP_FILE_INVALID/);
  assert.throws(() => readDesktopFile(file({ version: 2 })), /DESKTOP_FILE_NEWER/);
  assert.deepEqual(readDesktopFile(file({ memories: undefined, skills: 'x' })).skills, []);
});

test('chats go in batches the Gateway accepts, and one that can never fit is set aside', () => {
  const many = Array.from({ length: 45 }, (_, n) => chat(n));
  assert.deepEqual(
    chatBatches(many).batches.map((b) => b.length),
    [20, 20, 5],
  );
  const big = 'ก'.repeat(200_000); // 600 kB in UTF-8
  const split = chatBatches([chat(1, big), chat(2, big), chat(3, big), chat(4, 'ก'.repeat(700_000))]);
  assert.deepEqual(
    split.batches.map((b) => b.length),
    [2, 1],
  );
  assert.equal(split.tooLarge, 1);
});

test('a move reports what came over, what was already here and what was refused, and sends only what was chosen', async () => {
  const calls: [string, any][] = [];
  const host = {
    async call(action: string, input: any) {
      calls.push([action, input]);
      if (action === 'desktop.chats') return { imported: 1, skipped: 1 };
      if (action === 'desktop.memories') return { imported: 1, skipped: 0, refused: 0 };
      if (input.text === 'B') throw new ApiError('PERSONAL_SKILL_EXISTS');
      if (input.text === 'C') throw new ApiError('PERSONAL_SKILL_PRIVATE_TEXT');
      return {};
    },
  };
  const steps: number[] = [];
  const all = await moveFromDesktop(
    host as any,
    readDesktopFile(file()),
    { chats: true, memories: true, skills: true },
    (done) => steps.push(done),
  );
  assert.deepEqual(all, {
    chats: { imported: 1, skipped: 1, refused: 0 },
    memories: { imported: 1, skipped: 0, refused: 0 },
    skills: { imported: 1, skipped: 1, refused: 1 },
  });
  assert.equal(steps.at(-1), 1);
  calls.length = 0;
  await moveFromDesktop(host as any, readDesktopFile(file()), {
    chats: false,
    memories: true,
    skills: false,
  });
  assert.deepEqual(
    calls.map(([action]) => action),
    ['desktop.memories'],
  );
});

test('one chat the Gateway refuses does not hold back the others in its batch', async () => {
  const host = {
    async call(_action: string, { chats }: any) {
      if (chats.some((c: any) => c.title === 'งาน 2')) throw new ApiError('INVALID_INPUT');
      return { imported: chats.length, skipped: 0 };
    },
  };
  const { chats } = await moveFromDesktop(
    host as any,
    readDesktopFile(file({ chats: [chat(1), chat(2), chat(3)] })),
    { chats: true, memories: false, skills: false },
  );
  assert.deepEqual(chats, { imported: 2, skipped: 0, refused: 1 });
});

test('a lost connection stops the move with its error, so the person can send the file again', async () => {
  const host = {
    call: async () => {
      throw new ApiError('NETWORK_ERROR');
    },
  };
  await assert.rejects(
    moveFromDesktop(host as any, readDesktopFile(file()), { chats: true, memories: true, skills: true }),
    /NETWORK_ERROR/,
  );
});
