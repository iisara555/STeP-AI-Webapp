import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cleanSpeech, youtubeId, type NoteBody } from '../../packages/harness-core/src/ai-note.ts';
import { AiNotes } from '../src/gateway/ai-notes.ts';
import { publicCaptions } from '../src/gateway/note-captions.ts';
import { speakerPieces } from '../src/meeting-asr/service.ts';

import { randomUUID } from 'node:crypto';
import { NoteTaskExports, noteTaskConfirmation } from '../src/gateway/note-tasks.ts';
import { RunStore } from '../src/gateway/run-store.ts';
import { GatewayError } from '../src/gateway/runs.ts';
import { cloudGoogleInvocation } from '../src/google-reads.ts';

const note: NoteBody = {
  title: 'เตรียมสไลด์',
  original: 'ส่งสไลด์วันศุกร์',
  summary: '',
  mode: 'minutes',
  source: 'text',
  tasks: [],
};
const grant = () => ({ baseUrl: 'https://model.invalid/v1', model: 'synthetic' });
test('Tasks only copies explicitly selected saved rows, checks ownership, revision, policy, privacy and prevents replay', async (t) => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'notes-'));
  const journal = new RunStore(join(dataRoot, 'runs.sqlite'));
  t.after(async () => {
    journal.close();
    await rm(dataRoot, { recursive: true, force: true });
  });
  const notes = new AiNotes({
    dataRoot,
    ai: grant,
    reserve: () => assert.fail(),
    privacy: (text) =>
      text.includes('private') ? { action: 'review' } : { action: 'pass', redactedText: text },
  });
  const tasks = ['เตรียมสไลด์', 'อ่านเอกสาร', 'ตรวจไฟล์', 'private', 'ปิดงาน', 'ส่งข่าว'].map((name, i) => ({
    key: randomUUID(),
    name,
    owner: 'มิน',
    due: 'วันศุกร์',
    done: i === 4,
  }));
  const draft = { ...note, tasks, original: 'private original' };
  const id = randomUUID();
  const saved = await notes.save('alice', draft, undefined, id);
  assert.equal(saved.id, id);
  await assert.rejects(notes.save('alice', draft, undefined, id), /NOTE_CONFLICT/);
  assert.deepEqual(await notes.checklists('bob'), []);
  assert.equal('original' in (await notes.checklists('alice'))[0], false);
  let enabled = true,
    email = 'alice@example.invalid',
    refuse = false,
    scope = true;
  const writes: unknown[] = [];
  const service = () =>
    new NoteTaskExports(
      notes,
      {
        state: async () => ({ status: 'ready', services: scope ? ['tasks'] : ['tasks-read'], email }),
        read: async (who, req) => {
          assert.equal(who, 'alice');
          assert.equal(cloudGoogleInvocation(req).method, 'GET');
          return { items: [{ id: 'target', title: 'Project' }] };
        },
        write: async (who, req) => {
          assert.equal(who, 'alice');
          const invocation = cloudGoogleInvocation(req);
          assert.match(invocation.url, /\/lists\/target\/tasks$/);
          writes.push(invocation.body);
          if (refuse) throw new GatewayError('GOOGLE_RATE_LIMIT');
          if (writes.length === 2) throw new Error('network lost');
          return { id: 'created' };
        },
      },
      journal,
      () => enabled,
      () => {},
    );
  const api = service();
  let revision = saved.revision;
  const preview = () => api.preview('alice', id, revision);
  const request = (token: string, ...indexes: number[]) => ({
    token,
    confirmed: true as const,
    listId: 'target',
    keys: indexes.map((i) => tasks[i].key),
  });
  const attempt = async (...indexes: number[]) =>
    api.confirm('alice', request((await preview()).token, ...indexes));
  await assert.rejects(api.preview('bob', id, revision), /NOT_FOUND/);
  scope = false;
  await assert.rejects(preview(), /GOOGLE_SCOPE_MISSING/);
  scope = true;
  const first = await preview();
  assert.equal(first.items.length, 5);
  assert.equal(
    noteTaskConfirmation.safeParse({ ...request(first.token, 0), confirmed: false }).success,
    false,
  );
  assert.equal(
    noteTaskConfirmation.safeParse({ ...request(first.token, 0), title: 'replace' }).success,
    false,
  );
  await assert.rejects(api.confirm('bob', request(first.token, 0)), /NOTE_CONFLICT/);
  await assert.rejects(
    api.confirm('alice', { ...request(first.token, 0), listId: 'other' }),
    /INVALID_INPUT/,
  );
  await assert.rejects(attempt(0, 0), /INVALID_INPUT/);
  await assert.rejects(attempt(4), /INVALID_INPUT/);
  await assert.rejects(attempt(0, 3), /PRIVACY_REVIEW_REQUIRED/);
  const stale = await preview();
  revision = (await notes.save('alice', draft, saved)).revision;
  await assert.rejects(api.confirm('alice', request(stale.token, 1)), /NOTE_CONFLICT/);
  const policy = await preview();
  enabled = false;
  await assert.rejects(api.confirm('alice', request(policy.token, 1)), /GOOGLE_WRITE_DISABLED/);
  enabled = true;
  const account = await preview();
  email = 'other@example.invalid';
  await assert.rejects(api.confirm('alice', request(account.token, 1)), /GOOGLE_NOT_CONNECTED/);
  email = 'alice@example.invalid';
  assert.deepEqual(writes, []);
  const selection = request((await preview()).token, 1, 2, 0);
  assert.deepEqual(await api.confirm('alice', selection), {
    [tasks[1].key]: 'confirmed',
    [tasks[2].key]: 'uncertain',
  });
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], { title: 'อ่านเอกสาร', notes: 'ผู้รับผิดชอบ · มิน\nกำหนดส่ง · วันศุกร์' });
  await assert.rejects(api.confirm('alice', selection), /NOTE_CONFLICT/);
  const fresh = await service().preview('alice', id, revision);
  assert.deepEqual(
    fresh.items.map((i) => i.state),
    [undefined, 'confirmed', 'uncertain', undefined, undefined],
  );
  await assert.rejects(attempt(1), /INVALID_INPUT/);
  await assert.rejects(attempt(2), /INVALID_INPUT/);
  assert.equal(writes.length, 2);
  refuse = true;
  await assert.rejects(attempt(0), /GOOGLE_RATE_LIMIT/);
  refuse = false;
  assert.deepEqual(await attempt(0), { [tasks[0].key]: 'confirmed' });
});

test('notes are private to an account and stale edits and deletes cannot clobber a later revision', async (t) => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'notes-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const notes = new AiNotes({
    dataRoot,
    ai: grant,
    reserve: () => assert.fail(),
    privacy: () => assert.fail(),
  });
  const first = await notes.save('alice', note);
  assert.deepEqual(await notes.list('bob'), []);
  await assert.rejects(notes.get('bob', first.id), /NOT_FOUND/);
  await assert.rejects(notes.save('bob', note, first), /NOT_FOUND/);
  await assert.rejects(notes.remove('bob', first.id, 1), /NOT_FOUND/);
  const updated = await notes.save('alice', { ...note, title: 'ใหม่' }, first);
  await assert.rejects(notes.save('alice', note, first), /NOTE_CONFLICT/);
  await assert.rejects(notes.remove('alice', first.id, 1), /NOTE_CONFLICT/);
  assert.deepEqual(await notes.get('alice', first.id), updated);
  await notes.remove('alice', updated.id, updated.revision);
  assert.deepEqual(await notes.list('alice'), []);
});
test('privacy gate runs before AI and quota; only reviewed text and supported assignments survive', async () => {
  let charges = 0,
    sent = '';
  const tasks = [
    { name: 'ส่งไฟล์', owner: 'ฟ้า', due: 'วันศุกร์' },
    { name: 'อ่านไฟล์', owner: 'เมฆ', due: 'พรุ่งนี้' },
  ];
  const notes = new AiNotes({
    dataRoot: tmpdir(),
    ai: grant,
    reserve: () => charges++,
    privacy: (text) =>
      text === 'blocked'
        ? { action: 'review' }
        : { action: 'auto-mask', redactedText: text.replace('private', '***') },
    fetch: async (_url, init) => {
      sent = String(init?.body);
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ title: 'ไฟล์', summary: 'ส่งไฟล์', tasks }) } }],
      });
    },
  });
  await assert.rejects(notes.analyze('alice', 'blocked', 'study'), /PRIVACY_REVIEW_REQUIRED/);
  assert.equal(charges, 0);
  assert.equal(sent, '');
  const result = await notes.analyze('alice', 'ฟ้า ส่งไฟล์ private วันศุกร์ อ่านไฟล์', 'minutes');
  assert.equal(charges, 1);
  assert.doesNotMatch(sent, /private/);
  assert.match(sent, /\*\*\*/);
  assert.deepEqual(result.tasks, [tasks[0], { name: 'อ่านไฟล์', owner: '', due: '' }]);
});
test('speaker fallback and filler cleanup preserve Thai words, English and timestamps', () => {
  const windows = [{ start: 0, end: 32000 }];
  assert.deepEqual(speakerPieces(windows, null), windows);
  assert.deepEqual(speakerPieces(windows, [[0, -1, 1]]), windows);
  assert.deepEqual(
    speakerPieces(windows, [
      [0, 17500, 1],
      [14500, 32000, 2],
    ]),
    [
      { start: 0, end: 16000, speaker: 1 },
      { start: 16000, end: 32000, speaker: 2 },
    ],
  );
  assert.equal(cleanSpeech('[00:01] เอ่อ อ่า อ่าน roadmap um อ่าง'), '[00:01] อ่าน roadmap อ่าง');
  assert.equal(cleanSpeech('เอ่อวันนี้ อ่าช่วยอ่านอีเมล น้ำเอ่อล้น'), 'วันนี้ ช่วยอ่านอีเมล น้ำเอ่อล้น');
});
test('public captions handle nested track names and never follow a foreign or mismatched URL', async () => {
  const id = 'video123456';
  const base = 'https://www.youtube.com/api/timedtext?v=' + id;
  assert.equal(youtubeId('https://youtu.be/' + id + '?t=1'), id);
  assert.equal(youtubeId('https://youtube.com.fake.invalid/watch?v=' + id), undefined);
  for (const baseUrl of [
    base,
    'https://foreign.invalid/api/timedtext?v=' + id,
    base + '&v=different01',
    base + 'x',
  ]) {
    let calls = 0;
    const receive = publicCaptions(id, async (url, init) => {
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.credentials, 'omit');
      if (++calls === 1)
        return Response.json({
          captionTracks: [{ baseUrl, name: { runs: [{ text: 'Thai "]' }] }, languageCode: 'th' }],
        });
      assert.equal(String(url), base + '&fmt=json3');
      return Response.json({ events: [{ segs: [{ utf8: 'เนื้อหา' }] }] });
    });
    if (baseUrl === base) assert.deepEqual(await receive, { original: 'เนื้อหา' });
    else {
      await assert.rejects(receive, /NOTE_NO_CAPTIONS/);
      assert.equal(calls, 1);
    }
  }
});
