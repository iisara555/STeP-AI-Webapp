import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { request, type Server } from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { PassThrough, Readable } from 'node:stream';
import { join } from 'node:path';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { FileStore } from '../src/gateway/files.ts';
import { audioExtension, MeetingAudioService, transcriptDocument } from '../src/gateway/meeting-audio.ts';
import { RunService, DEFAULT_QUOTAS } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import {
  asrServer,
  joinTranscript,
  pcmOf,
  resultsOf,
  segmentsOf,
  wavOf,
  type Converter,
  type Reader,
} from '../src/meeting-asr/service.ts';
import { normalizeThaiAsrText } from '../../harness/desktop/electron/local-whisper.ts';
import { heldDriver } from './support/held-driver.ts';

const RATE = 16_000;
const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  bob: { userId: 'bob', email: 'bob@step.example', admin: false },
  carol: { userId: 'carol', email: 'carol@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

/** Synthetic "speech": a tone for each `[seconds, loud]` part, near-silence between. Never a real recording. */
function tones(parts: [number, boolean][]) {
  const total = parts.reduce((sum, [s]) => sum + s, 0);
  const samples = new Int16Array(Math.round(total * RATE));
  let at = 0;
  let seed = 7;
  for (const [seconds, loud] of parts) {
    const n = Math.round(seconds * RATE);
    for (let i = 0; i < n; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const hiss = (seed % 41) - 20;
      samples[at + i] = loud ? Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / RATE)) + hiss : hiss;
    }
    at += n;
  }
  return samples;
}

test('pieces end in pauses and never run past 25 seconds', () => {
  // 70 s of talk in sentences of 6–9 s with half-second pauses, then 10 s of room noise.
  const parts: [number, boolean][] = [];
  let talk = 0;
  for (let i = 0; talk < 70; i++) {
    const s = 6 + (i % 4);
    parts.push([s, true], [0.5, false]);
    talk += s + 0.5;
  }
  parts.push([10, false]);
  const samples = tones(parts);
  const segments = segmentsOf(samples);
  assert.ok(segments.length >= 3);
  assert.equal(segments[0].start, 0);
  assert.equal(segments.at(-1)!.end, samples.length);
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (i > 0) assert.equal(s.start, segments[i - 1].end);
    assert.ok((s.end - s.start) / RATE <= 25.01, `piece ${i} is ${(s.end - s.start) / RATE}s`);
    if (i + 1 < segments.length) {
      // The cut is inside a pause: the samples around it are quiet.
      const around = samples.subarray(s.end - 800, s.end + 800);
      assert.ok(Math.max(...Array.from(around, Math.abs)) < 200, `cut ${i} is inside a tone`);
    }
  }
  const lastTalk = segments.filter((s) => !s.silent).at(-1)!;
  assert.ok(lastTalk.start / RATE < 72, 'room noise alone is a silent piece, not read');
});

test('a quiet recording has nothing to read', () => {
  assert.ok(segmentsOf(tones([[30, false]])).every((s) => s.silent));
  assert.deepEqual(segmentsOf(new Int16Array(0)), []);
});

test('WAV samples are found after any chunks ffmpeg or a phone puts first', () => {
  const samples = tones([[1, true]]);
  const plain = wavOf(samples);
  assert.deepEqual(pcmOf(plain), samples);
  const list = Buffer.alloc(8 + 10);
  list.write('LIST', 0, 'ascii');
  list.writeUInt32LE(10, 4);
  const withList = Buffer.concat([plain.subarray(0, 36), list, plain.subarray(36)]);
  withList.writeUInt32LE(withList.length - 8, 4);
  assert.deepEqual(pcmOf(withList), samples);
  const stereo = Buffer.from(plain);
  stereo.writeUInt16LE(2, 22);
  assert.equal(pcmOf(stereo), null);
  assert.equal(pcmOf(Buffer.from('not audio at all, just text here and more text')), null);
});

test('the transcript reads like Desktop: a time, then the words, a new paragraph every 2 minutes', () => {
  const text = joinTranscript([
    { start: 0, text: 'เปิดประชุม' },
    { start: 20 * RATE, text: ' วาระที่หนึ่ง ' },
    { start: 60 * RATE, text: '' },
    { start: 130 * RATE, text: 'วาระที่สอง' },
    { start: 3725 * RATE, text: 'ปิดประชุม' },
  ]);
  assert.equal(text, '[00:00]\nเปิดประชุม วาระที่หนึ่ง\n\n[02:10]\nวาระที่สอง\n\n[1:02:05]\nปิดประชุม');
});

test('sherpa-onnx results are read from stdout in file order and spelled as Desktop spells them', () => {
  // The paths go to stderr; only the JSON results are on stdout, one per file.
  const stdout = [
    '{"lang": "", "text": "ประชุมสํานักงาน", "timestamps": []}',
    '{"lang": "", "text": "  วาระ   ที่สอง ", "timestamps": []}',
    '',
  ].join('\n');
  assert.deepEqual(resultsOf(stdout, 2, normalizeThaiAsrText), ['ประชุมสำนักงาน', 'วาระ ที่สอง']);
  // A missing result or a cut line never shifts texts onto the wrong piece.
  assert.equal(resultsOf(stdout, 3, normalizeThaiAsrText), null);
  assert.equal(resultsOf('{"text": "ตัดกลาง', 1, normalizeThaiAsrText), null);
});

test('audio types and names map to what the transcriber is told', () => {
  assert.equal(audioExtension('audio/webm;codecs=opus'), 'webm');
  assert.equal(audioExtension('audio/mp4'), 'm4a');
  assert.equal(audioExtension('', 'ประชุม.MP3'), 'mp3');
  assert.equal(audioExtension('application/octet-stream', 'voice.m4a'), 'm4a');
  assert.throws(() => audioExtension('application/pdf', 'x.pdf'), /AUDIO_UNSUPPORTED/);
});

test('the saved transcript has Desktop’s header and asks for a check before use', () => {
  const doc = transcriptDocument({
    title: 'บันทึกเสียงประชุม-2026-12-05-1930',
    bytes: 3 * 1024 * 1024,
    durationSec: 3725,
    truncated: true,
    transcript: '[00:00]\nเปิดประชุม',
  });
  assert.match(doc, /^\[บทถอดความจากไฟล์เสียงประชุม: บันทึกเสียงประชุม-2026-12-05-1930\]/);
  assert.match(doc, /ขนาดไฟล์เสียง: 3\.0 MB/);
  assert.match(doc, /ระยะเวลาเสียง: 62:05 นาที \(ถอดเฉพาะชั่วโมงแรก\)/);
  assert.match(doc, /โปรดตรวจทาน/);
  assert.match(doc, /### เนื้อหาที่ถอดจากบันทึกเสียง\n\[00:00\]\nเปิดประชุม/);
});

// ---- The transcriber and the Gateway together, over a real Unix socket. ----

/** Stands in for ffmpeg: the "recording" bytes are a WAV already; anything else is not audio. */
const fakeConvert: Converter = async (input, output) => {
  const bytes = await readFile(input);
  if (bytes.toString('ascii', 0, 4) !== 'RIFF') throw new Error('AUDIO_FORMAT_INVALID');
  await writeFile(output, bytes);
};

function asrSocket(dir: string) {
  return process.platform === 'win32' ? '\\\\.\\pipe\\step-note-' + randomUUID() : join(dir, 'asr.sock');
}

async function withService(
  fn: (g: {
    call: (who: string, path: string, init?: RequestInit) => Promise<Response>;
    send: (who: string, ws: string, bytes: Uint8Array, query?: string) => Promise<Response>;
    workspace: (who: string) => Promise<string>;
    dataRoot: string;
    audit: AuditEntry[];
    pieces: number[];
    release: () => void;
    meetingAudio: MeetingAudioService;
  }) => Promise<void>,
  options: {
    minutesPerDay?: number;
    hold?: boolean;
    read?: Reader;
    queueLimit?: number;
    speakers?: () => Promise<unknown>;
  } = {},
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-meeting-'));
  const asrWork = await mkdtemp(join(tmpdir(), 'step-asr-'));
  const socket = asrSocket(dataRoot);
  const pieces: number[] = [];
  let release = () => {};
  const held = options.hold ? new Promise<void>((done) => (release = done)) : Promise.resolve();
  const read: Reader =
    options.read ??
    (async (wavs) => {
      await held;
      pieces.push(wavs.length);
      return wavs.map((w, i) => `ข้อความ ${i + 1} (${Math.round((w.length - 44) / 32000)} วินาที)`);
    });
  const asr: Server = asrServer({
    read,
    convert: fakeConvert,
    workDir: asrWork,
    batch: 2,
    speakers: options.speakers,
  });
  await new Promise<void>((done) => asr.listen(socket, done));
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const audit: AuditEntry[] = [];
  const record = (entry: AuditEntry) => void audit.push(entry);
  const runs = new RunService(manager, record, DEFAULT_QUOTAS);
  const files = new FileStore(manager);
  const meetingAudio = new MeetingAudioService({
    dataRoot,
    files,
    socket,
    audit: record,
    minutesPerDay: options.minutesPerDay,
    queueLimit: options.queueLimit,
  });
  const server = createGateway({
    manager,
    runs,
    authenticate,
    audit: record,
    heartbeatMs: 60_000,
    files,
    meetingAudio,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, path: string, init: RequestInit = {}) =>
    fetch(url + path, {
      ...init,
      headers: {
        authorization: `Bearer ${who}`,
        ...(typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}),
        ...(init.headers as Record<string, string>),
      },
    });
  const send = (who: string, ws: string, bytes: Uint8Array, query = 'type=audio%2Fwebm') =>
    call(who, `/api/workspaces/${ws}/meeting-audio?${query}`, {
      method: 'POST',
      body: bytes as Uint8Array<ArrayBuffer>,
      headers: { 'content-type': 'application/octet-stream' },
    });
  const workspace = async (who: string) =>
    (
      await (
        await call(who, '/api/workspaces', { method: 'POST', body: JSON.stringify({ name: 'งาน' }) })
      ).json()
    ).id as string;
  try {
    await fn({ call, send, workspace, dataRoot, audit, pieces, release: () => release(), meetingAudio });
  } finally {
    release();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    asr.closeAllConnections();
    await new Promise((done) => asr.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
    await rm(asrWork, { recursive: true, force: true });
  }
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const MEETING = wavOf(
  tones([
    [9, true],
    [0.6, false],
    [12, true],
    [0.6, false],
    [8, true],
    [0.6, false],
    [11, true],
    [3, false],
  ]),
);

test('a recording becomes a transcript file in the Workspace, and the recording is deleted', async () => {
  await withService(async ({ call, send, workspace, dataRoot, audit, pieces }) => {
    const ws = await workspace('alice');
    const status = await (await call('alice', '/api/meeting-audio/status')).json();
    assert.deepEqual(status, { available: true, minutesLeft: 240 });

    const started = await send('alice', ws, MEETING);
    assert.equal(started.status, 202);
    const job = await started.json();
    assert.match(job.id, /^aud_[0-9a-f]{32}$/);

    const done = await until(
      async () => (await call('alice', `/api/meeting-audio/${job.id}`)).json(),
      (j) => j.status !== 'queued' && j.status !== 'running',
    );
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(done.durationSec, 45);
    assert.equal(done.truncated, false);
    assert.match(done.file.name, /^ถอดเสียงประชุม-\d{4}-\d{2}-\d{2}-\d{4}\.md$/);
    assert.ok(pieces.length >= 2 && pieces.every((n) => n <= 2), 'read in batches of 2');

    const saved = await (
      await call('alice', `/api/workspaces/${ws}/files/${encodeURIComponent(done.file.name)}`)
    ).text();
    assert.match(saved, /^\[บทถอดความจากไฟล์เสียงประชุม: บันทึกเสียงประชุม-/);
    assert.match(saved, /ระยะเวลาเสียง: 0:45 นาที/);
    assert.match(saved, /\[00:00\]\nข้อความ 1/);

    // Nothing of the audio is kept, and the audit holds no words or file name.
    assert.deepEqual(await readdir(join(dataRoot, 'meeting-audio')), []);
    const outcomes = audit.filter((a) => a.action === 'meeting.transcribe').map((a) => a.outcome);
    assert.deepEqual(outcomes, ['queued', 'done']);
    assert.doesNotMatch(JSON.stringify(audit), /ข้อความ|ถอดเสียงประชุม-/);

    const after = await (await call('alice', '/api/meeting-audio/status')).json();
    assert.equal(after.minutesLeft, 239);
  });
});

test('a picked audio file keeps its own name for the transcript', async () => {
  await withService(async ({ call, send, workspace }) => {
    const ws = await workspace('alice');
    const job = await (
      await send(
        'alice',
        ws,
        MEETING,
        'type=audio%2Fx-m4a&name=' + encodeURIComponent('ประชุมทีม 5 ธ.ค..m4a'),
      )
    ).json();
    const done = await until(
      async () => (await call('alice', `/api/meeting-audio/${job.id}`)).json(),
      (j) => j.status === 'done' || j.status === 'failed',
    );
    assert.equal(done.file.name, 'ประชุมทีม 5 ธ.ค. (ถอดเสียง).md');
  });
});

test('AI Note returns timestamped speaker turns privately and removes the audio', async () => {
  await withService(
    async ({ call, send, workspace, dataRoot, audit }) => {
      const ws = await workspace('alice');
      const start = await send('alice', ws, wavOf(tones([[2, true]])), 'type=audio%2Fwav&mode=note');
      assert.equal(start.status, 202);
      const job = await start.json();
      const url = '/api/meeting-audio/' + job.id;
      const done = await until(
        async () => (await call('alice', url)).json(),
        (current) => current.status !== 'queued' && current.status !== 'running',
      );
      assert.equal(done.status, 'done');
      assert.match(done.text, /\[00:00\] ผู้พูด 1[\s\S]+\[00:01\] ผู้พูด 2/);
      assert.equal(done.file, undefined);
      assert.equal((await call('bob', url)).status, 404);
      assert.deepEqual(await readdir(join(dataRoot, 'meeting-audio')), []);
      assert.doesNotMatch(JSON.stringify(audit), /ข้อความ 1/);
    },
    {
      speakers: async () => [
        [0, 16000, 1],
        [16000, 32000, 2],
      ],
    },
  );
});

test('chat dictation returns text only to its owner and removes the recording', async () => {
  await withService(async ({ call, send, workspace, dataRoot, audit }) => {
    const ws = await workspace('alice');
    const query = 'type=audio%2Fwav&mode=dictation';
    const oversized = await send('alice', ws, Buffer.alloc(1_920_045), query);
    assert.equal((await oversized.json()).code, 'AUDIO_TOO_LARGE');
    const invalid = await send('alice', ws, Buffer.alloc(100), query);
    assert.equal((await invalid.json()).code, 'AUDIO_FORMAT_INVALID');

    const start = await send('alice', ws, wavOf(tones([[2, true]])), query);
    assert.equal(start.status, 202);
    const job = await start.json();
    const url = `/api/meeting-audio/${job.id}`;
    const done = await until(
      async () => (await call('alice', url)).json(),
      (current) => current.status !== 'queued' && current.status !== 'running',
    );
    assert.equal(done.status, 'done');
    assert.equal(done.text, 'ข้อความ 1 (2 วินาที)');
    assert.equal(done.file, undefined);
    assert.equal((await call('bob', url)).status, 404);
    assert.deepEqual(await readdir(join(dataRoot, 'meeting-audio')), []);
    assert.doesNotMatch(JSON.stringify(audit), /ข้อความ 1/);
  });
});

test('only the owner can see or cancel a recording, and one waits behind another', async () => {
  await withService(
    async ({ call, send, workspace, release, dataRoot }) => {
      const wsA = await workspace('alice');
      const wsB = await workspace('bob');
      const a = await (await send('alice', wsA, MEETING)).json();
      // Alice's second recording waits for her first.
      assert.equal((await send('alice', wsA, MEETING)).status, 409);
      // Bob cannot use Alice's Workspace, nor see her recording.
      assert.equal((await send('bob', wsA, MEETING)).status, 404);
      assert.equal((await call('bob', `/api/meeting-audio/${a.id}`)).status, 404);
      assert.equal((await call('bob', `/api/meeting-audio/${a.id}/cancel`, { method: 'POST' })).status, 404);

      const b = await (await send('bob', wsB, MEETING)).json();
      await until(
        async () => (await call('alice', `/api/meeting-audio/${a.id}`)).json(),
        (j) => j.status === 'running',
      );
      const waiting = await (await call('bob', `/api/meeting-audio/${b.id}`)).json();
      assert.equal(waiting.status, 'queued');
      assert.equal(waiting.ahead, 1);

      // Bob cancels while waiting: his recording is gone at once.
      const cancelled = await (
        await call('bob', `/api/meeting-audio/${b.id}/cancel`, { method: 'POST' })
      ).json();
      assert.equal(cancelled.status, 'cancelled');
      const left = await readdir(join(dataRoot, 'meeting-audio'));
      assert.equal(left.length, 1);
      release();
      await until(
        async () => (await call('alice', `/api/meeting-audio/${a.id}`)).json(),
        (j) => j.status === 'done',
      );
    },
    { hold: true },
  );
});

test('cancelling a recording being read stops the transcriber and deletes it', async () => {
  await withService(
    async ({ call, send, workspace, dataRoot }) => {
      const ws = await workspace('alice');
      const job = await (await send('alice', ws, MEETING)).json();
      await until(
        async () => (await call('alice', `/api/meeting-audio/${job.id}`)).json(),
        (j) => j.status === 'running',
      );
      await call('alice', `/api/meeting-audio/${job.id}/cancel`, { method: 'POST' });
      const done = await until(
        async () => (await call('alice', `/api/meeting-audio/${job.id}`)).json(),
        (j) => j.status !== 'running',
      );
      assert.equal(done.status, 'cancelled');
      assert.deepEqual(await readdir(join(dataRoot, 'meeting-audio')), []);
    },
    { hold: true },
  );
});

test('incomplete uploads reserve both their owner and a queue place, and a failed upload frees both', async () => {
  await withService(
    async ({ workspace, meetingAudio }) => {
      const alice = await workspace('alice');
      const bob = await workspace('bob');
      const audio = { type: 'audio/wav' };
      const upload = new PassThrough();
      const first = meetingAudio.start('alice', alice, upload, audio);
      try {
        await assert.rejects(
          meetingAudio.start('alice', alice, Readable.from([MEETING]), audio),
          /AUDIO_BUSY/,
        );
        await assert.rejects(
          meetingAudio.start('bob', bob, Readable.from([MEETING]), audio),
          /ASR_QUEUE_FULL/,
        );
      } finally {
        upload.end('short');
        await assert.rejects(first, /AUDIO_EMPTY/);
      }
      const retried = await meetingAudio.start('alice', alice, Readable.from([MEETING]), audio);
      await until(
        async () => meetingAudio.get('alice', retried.id),
        (j) => j.status === 'done',
      );
    },
    { queueLimit: 1 },
  );
});

test('cancelling a running recording keeps the next recording queued through ASR cleanup', async () => {
  let release!: () => void;
  const cleanup = new Promise<void>((resolve) => (release = resolve));
  let entered!: () => void;
  const firstRead = new Promise<void>((resolve) => (entered = resolve));
  let reads = 0;
  await withService(
    async ({ send, call, workspace, meetingAudio }) => {
      try {
        const a = await (await send('alice', await workspace('alice'), MEETING)).json();
        await firstRead;
        const b = await (await send('bob', await workspace('bob'), MEETING)).json();
        const c = await (await send('carol', await workspace('carol'), MEETING)).json();
        const cancelled = await Promise.all([
          meetingAudio.cancel('carol', c.id),
          meetingAudio.cancel('carol', c.id),
        ]);
        assert.ok(cancelled.every((job) => job.status === 'cancelled'));
        await call('alice', `/api/meeting-audio/${a.id}/cancel`, { method: 'POST' });
        await until(
          async () => meetingAudio.get('alice', a.id),
          (j) => j.status === 'cancelled',
        );
        // ASR still owns the previous request and answers the next POST with ASR_BUSY.
        await new Promise((resolve) => setTimeout(resolve, 350));
        assert.equal(meetingAudio.get('bob', b.id).status, 'running');
        release();
        const done = await until(
          async () => meetingAudio.get('bob', b.id),
          (j) => j.status === 'done' || j.status === 'failed',
        );
        assert.equal(done.status, 'done', done.code ?? 'Expected transcript to finish');
      } finally {
        release();
      }
    },
    {
      read: async (wavs) => {
        if (++reads === 1) {
          entered();
          await cleanup;
        }
        return wavs.map(() => 'ถอดเสียงทดสอบ');
      },
    },
  );
});

test('a file that is not audio, or silence, fails cleanly and leaves nothing behind', async () => {
  await withService(async ({ call, send, workspace, dataRoot }) => {
    const ws = await workspace('alice');
    assert.equal((await send('alice', ws, MEETING, 'type=application%2Fpdf')).status, 415);
    const bad = await (
      await send('alice', ws, new TextEncoder().encode('this is not a recording at all'))
    ).json();
    const failed = await until(
      async () => (await call('alice', `/api/meeting-audio/${bad.id}`)).json(),
      (j) => j.status === 'failed',
    );
    assert.equal(failed.code, 'AUDIO_FORMAT_INVALID');
    const quiet = await (await send('alice', ws, wavOf(tones([[20, false]])))).json();
    const empty = await until(
      async () => (await call('alice', `/api/meeting-audio/${quiet.id}`)).json(),
      (j) => j.status === 'failed',
    );
    assert.equal(empty.code, 'AUDIO_EMPTY');
    assert.deepEqual(await readdir(join(dataRoot, 'meeting-audio')), []);
  });
});

test('the daily minutes run out per person', async () => {
  await withService(
    async ({ call, send, workspace }) => {
      const ws = await workspace('alice');
      const job = await (await send('alice', ws, MEETING)).json();
      await until(
        async () => (await call('alice', `/api/meeting-audio/${job.id}`)).json(),
        (j) => j.status === 'done',
      );
      assert.equal((await (await call('alice', '/api/meeting-audio/status')).json()).minutesLeft, 0);
      assert.equal((await send('alice', ws, MEETING)).status, 429);
      const bobWs = await workspace('bob');
      assert.equal((await send('bob', bobWs, MEETING)).status, 202);
    },
    { minutesPerDay: 1 },
  );
});

test('without a transcriber the web is told recording is not offered', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-meeting-off-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}, DEFAULT_QUOTAS),
    authenticate,
    audit: () => {},
    heartbeatMs: 60_000,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const res = await fetch(url + '/api/meeting-audio/status', {
      headers: { authorization: 'Bearer alice' },
    });
    assert.deepEqual(await res.json(), { available: false, minutesLeft: 0 });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('the transcriber refuses a second recording while reading one, and one too large', async () => {
  const work = await mkdtemp(join(tmpdir(), 'step-asr-only-'));
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  const asr = asrServer({
    read: async (wavs) => (await held, wavs.map(() => 'x')),
    convert: fakeConvert,
    workDir: work,
    maxBytes: 4 * 1024 * 1024,
  });
  const socket = asrSocket(work);
  await new Promise<void>((done) => asr.listen(socket, done));
  const post = (bytes: Uint8Array) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        {
          socketPath: socket,
          path: '/transcribe',
          method: 'POST',
          agent: false,
          headers: { 'content-length': bytes.length },
        },
        async (res) => {
          let body = '';
          for await (const chunk of res) body += chunk;
          resolve({ status: res.statusCode ?? 0, body });
        },
      );
      req.on('error', reject);
      req.end(bytes);
    });
  try {
    const first = post(MEETING);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await post(MEETING)).status, 503);
    assert.equal((await post(new Uint8Array(5 * 1024 * 1024))).status, 413);
    release();
    const answer = await first;
    assert.equal(answer.status, 200);
    const lines = answer.body
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.equal(lines.at(-1).type, 'done');
    assert.ok(lines.slice(0, -1).every((l) => l.type === 'progress'));
    assert.equal(lines.at(-2).percent, 100);
    // Nothing of the recording stays in the transcriber's working folder.
    assert.deepEqual(
      (await readdir(work)).filter((n) => n !== 'asr.sock'),
      [],
    );
  } finally {
    release();
    asr.closeAllConnections();
    await new Promise((done) => asr.close(done));
    await rm(work, { recursive: true, force: true });
  }
});
