import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { crc32, deflateSync } from 'node:zlib';
import { join } from 'node:path';
import { createEngine, serverPolicy } from '../src/engine.ts';
import { workspaceInstructions } from '../src/workspace-tools.ts';
import { makeSpeech, isMp3 } from '../src/workspace/media-client.ts';
import { captionsAss, findFfmpeg, findThaiFont, wrapThai } from '../src/workspace/slideshow.ts';
import { pictureKind } from '../src/workspace-media.ts';

// Synthetic pictures and sound only; no AI service is called (speech and pictures are fakes).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAE0lEQVR4nGP4z8CAFWBifMRAEQEAP8gECfQ3l9MAAAAASUVORK5CYII=',
  'base64',
);
/** An MPEG audio frame header followed by silence: enough for isMp3, not for a player. */
const FAKE_MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(400)]);
/** A real, decodable w×h PNG of one colour. */
function solidPng(w: number, h: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.from([0, ...Array.from({ length: w }, () => [40, 120, 200]).flat()]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const pass = (text: string) => ({ action: 'pass', redactedText: text }) as any;

async function workspace(options: Record<string, unknown>) {
  const dir = await mkdtemp(join(tmpdir(), 'step-media-tool-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files, ...options },
    publicSearch: async () => '',
  });
  const controller = new AbortController();
  const host = await engine.harness.tools!({
    query: 'ทำเสียงและวิดีโอ',
    sessionId: 's1',
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    cancel() {},
    activity() {},
    search: async () => '',
  });
  const run = (request: Record<string, unknown>) => host.execute(request as any, controller.signal) as any;
  const close = async () => {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  };
  return { files, run, close };
}

test('image_generate edits Workspace pictures: they go as data URLs, the original stays, other files are refused', async () => {
  const seen: any[] = [];
  const t = await workspace({
    generateImage: async (req: any) => {
      seen.push(req);
      return { model: 'step-image', b64_json: PNG.toString('base64') };
    },
  });
  try {
    await writeFile(join(t.files, 'โปสเตอร์.png'), PNG);
    await writeFile(join(t.files, 'notes.txt'), 'synthetic');
    await writeFile(join(t.files, 'fake.png'), 'not a picture');
    const res = await t.run({
      tool: 'image_generate',
      input: 'Change the background to light blue',
      args: { images: ['โปสเตอร์.png'] },
    });
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].images, [`data:image/png;base64,${PNG.toString('base64')}`]);
    assert.notEqual(res.path, 'โปสเตอร์.png');
    assert.deepEqual(await readFile(join(t.files, 'โปสเตอร์.png')), PNG, 'the original is not replaced');
    for (const images of [
      ['notes.txt'],
      ['fake.png'],
      ['../outside.png'],
      ['a.png', 'b.png', 'c.png', 'd.png'],
      5,
    ])
      await assert.rejects(() => t.run({ tool: 'image_generate', input: 'Edit', args: { images } }));
    assert.equal(seen.length, 1, 'nothing is sent for a refused picture');
  } finally {
    await t.close();
  }
});

test('media_create speech: privacy checked text goes to the speech model, the MP3 is kept and linked', async () => {
  const seen: any[] = [];
  const t = await workspace({
    makeSpeech: async (req: any) => {
      seen.push(req);
      return { model: 'step-speech', bytes: FAKE_MP3 };
    },
  });
  try {
    await assert.rejects(
      () =>
        t.run({
          tool: 'media_create',
          input: '',
          content: 'ติดต่อ access_token=secret123456',
          args: { kind: 'speech' },
        }),
      /PRIVACY_REVIEW_REQUIRED/,
    );
    await assert.rejects(
      () => t.run({ tool: 'media_create', input: '', content: 'ก'.repeat(4001), args: { kind: 'speech' } }),
      /INVALID_INPUT/,
    );
    await assert.rejects(
      () => t.run({ tool: 'media_create', input: 'สวัสดี', args: { kind: 'speech', voice: 'bad;voice' } }),
      /INVALID_INPUT/,
    );
    assert.equal(seen.length, 0);
    const res = await t.run({
      tool: 'media_create',
      input: '',
      content: 'ขอเชิญบุคลากรร่วมประชุมประจำเดือน',
      args: { kind: 'speech', voice: 'th-TH-Premwadee' },
    });
    assert.deepEqual(seen[0], { text: 'ขอเชิญบุคลากรร่วมประชุมประจำเดือน', voice: 'th-TH-Premwadee' });
    assert.match(res.path, /^speech-[a-f0-9]{6}\.mp3$/);
    assert.equal(res.markdown, `[เสียงพูด](step-file://${encodeURIComponent(res.path)})`);
    assert.deepEqual(await readFile(join(t.files, res.path)), FAKE_MP3);
  } finally {
    await t.close();
  }
  const off = await workspace({});
  try {
    await assert.rejects(
      () => off.run({ tool: 'media_create', input: 'สวัสดี', args: { kind: 'speech' } }),
      /SPEECH_DISABLED/,
    );
    await assert.rejects(
      () => off.run({ tool: 'media_create', input: '', args: { kind: 'video', captions: ['หัวเรื่อง'] } }),
      /VIDEO_DISABLED/,
    );
  } finally {
    await off.close();
  }
});

test('the AI is told about media_create only when speech or video is on', () => {
  const dir = tmpdir();
  assert.match(workspaceInstructions(dir, pass, { mediaEnabled: true }), /media_create\(args\.kind=speech/);
  assert.match(workspaceInstructions(dir, pass, {}), /Speech and video \(media_create\) are unavailable/);
  assert.match(
    workspaceInstructions(dir, pass, {}),
    /args\.images=optional \[up to 3 Workspace picture paths\]/,
  );
});

test('the speech client maps the gateway answers and keeps only MP3 bytes', async () => {
  const grant = { baseUrl: 'http://127.0.0.1:9/v1/', token: 'synthetic' } as any;
  const calls: any[] = [];
  const reply = (status: number, body: BodyInit, headers: Record<string, string> = {}) =>
    (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(body, { status, headers });
    }) as unknown as typeof fetch;
  const signal = new AbortController().signal;
  const made = await makeSpeech(
    grant,
    { text: 'สวัสดี', voice: 'v1' },
    signal,
    reply(200, FAKE_MP3, { 'x-step-model': 'step-speech' }),
  );
  assert.equal(calls[0].url, 'http://127.0.0.1:9/v1/audio/speech');
  assert.deepEqual(calls[0].body, { input: 'สวัสดี', voice: 'v1' });
  assert.equal(made.model, 'step-speech');
  assert.ok(isMp3(made.bytes));
  for (const [status, code] of [
    [403, /SPEECH_DISABLED/],
    [429, /SPEECH_QUOTA_EXCEEDED/],
    [400, /MODEL_NOT_ALLOWED/],
    [502, /SPEECH_FAILED/],
  ] as const)
    await assert.rejects(() => makeSpeech(grant, { text: 'ก' }, signal, reply(status, '{}')), code);
  await assert.rejects(
    () => makeSpeech(grant, { text: 'ก' }, signal, reply(200, '<html>not audio</html>')),
    /SPEECH_FAILED/,
  );
});

test('Thai captions wrap at word boundaries and stay inside the ASS file', () => {
  const lines = wrapThai('ขอเชิญบุคลากรทุกท่านเข้าร่วมประชุมประจำเดือนธันวาคมที่ห้องประชุมใหญ่', 20);
  assert.ok(lines.length >= 2 && lines.length <= 3, JSON.stringify(lines));
  assert.equal(lines.join('').replace(/…$/, '').length > 20, true);
  for (const line of lines) assert.ok(!/^\s|\s$/.test(line));
  const ass = captionsAss(
    [{ caption: 'หัวเรื่อง {\\b1}' }, { picture: { bytes: PNG, ext: '.png' }, caption: 'ใต้ภาพ' }, {}],
    4,
    [1280, 720],
    'Loma',
  );
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:04\.00,Card,,0,0,0,,หัวเรื่อง b1/);
  assert.match(ass, /Dialogue: 0,0:00:04\.00,0:00:08\.00,Under,,0,0,0,,ใต้ภาพ/);
  assert.equal(ass.match(/^Dialogue/gm)?.length, 2);
  assert.equal(pictureKind(PNG), '.png');
  assert.equal(pictureKind(Buffer.from('GIF89a')), undefined);
});

const ffmpeg = findFfmpeg();
test(
  'media_create video: pictures, title cards and the voice-over become one MP4 made on this server',
  { skip: ffmpeg ? false : 'no ffmpeg on this machine' },
  async () => {
    const t = await workspace({ media: { ffmpeg: ffmpeg!, ...findThaiFont() } });
    try {
      await writeFile(join(t.files, 'ภาพ1.png'), solidPng(32, 24));
      await writeFile(join(t.files, 'เสีย.png'), PNG.subarray(0, 60));
      const started = Date.now();
      await assert.rejects(
        () => t.run({ tool: 'media_create', input: '', args: { kind: 'video', images: ['เสีย.png'] } }),
        /ATTACH_UNSUPPORTED/,
      );
      assert.ok(Date.now() - started < 15_000, 'a broken picture fails at once, not at the time limit');
      await assert.rejects(
        () => t.run({ tool: 'media_create', input: '', args: { kind: 'video', images: ['notes.md'] } }),
        /ATTACH_UNSUPPORTED/,
      );
      await assert.rejects(
        () =>
          t.run({ tool: 'media_create', input: '', args: { kind: 'video', captions: ['ก'], seconds: 31 } }),
        /INVALID_INPUT/,
      );
      await assert.rejects(
        () =>
          t.run({
            tool: 'media_create',
            input: '',
            args: { kind: 'video', captions: Array(11).fill('ยาวเกิน'), seconds: 20 },
          }),
        /VIDEO_TOO_LONG/,
      );
      const res = await t.run({
        tool: 'media_create',
        input: '',
        args: {
          kind: 'video',
          images: ['', 'ภาพ1.png'],
          captions: ['ประชุมประจำเดือน', 'ห้องประชุมใหญ่ ชั้น 2'],
          seconds: 1,
          aspect_ratio: '9:16',
        },
      });
      assert.match(res.path, /^video-[a-f0-9]{6}\.mp4$/);
      assert.equal(res.seconds, 2);
      assert.equal(res.size, '720x1280');
      assert.equal(res.markdown, `[วิดีโอ](step-file://${encodeURIComponent(res.path)})`);
      const mp4 = await readFile(join(t.files, res.path));
      assert.equal(mp4.subarray(4, 8).toString('latin1'), 'ftyp');
      // With a voice-over and no seconds given, the slides share its length.
      spawnSync(ffmpeg!, [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=f=440:d=3',
        join(t.files, 'เสียง.mp3'),
      ]);
      const voiced = await t.run({
        tool: 'media_create',
        input: '',
        args: { kind: 'video', images: ['ภาพ1.png'], captions: ['ก', 'ข'], audio: 'เสียง.mp3' },
      });
      assert.equal(voiced.seconds, 3);
      await assert.rejects(
        () =>
          t.run({
            tool: 'media_create',
            input: '',
            args: { kind: 'video', captions: ['ก'], audio: 'ภาพ1.png' },
          }),
        /ATTACH_UNSUPPORTED/,
      );
    } finally {
      await t.close();
    }
  },
);
