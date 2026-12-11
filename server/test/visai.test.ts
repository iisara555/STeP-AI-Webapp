import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  VISAI_MODEL,
  VISAI_MODEL_FILES,
  VISAI_RUNTIME_FILES,
  VisaiWorker,
  verifyVisai,
} from '../src/meeting-asr/visai.ts';

/** A stand-in for visai_runner.py with the same stdin/stdout protocol; it counts its own starts. */
const FAKE = `
const fs = require('node:fs');
const [starts, mode] = process.argv.slice(2);
fs.appendFileSync(starts, 'x');
process.stderr.write('loading notes go to stderr\\n');
if (mode === 'die') process.exit(3);
process.stdout.write(JSON.stringify({ ready: true }) + '\\n');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\\n')) >= 0) {
    const { paths } = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    if (mode === 'hang') continue;
    const texts = paths.map((p) => 'อ่าน ' + p.split('/').pop());
    process.stdout.write(JSON.stringify({ texts: mode === 'short' ? texts.slice(1) : texts }) + '\\n');
  }
});
`;

async function fixture(mode = 'ok') {
  const dir = await mkdtemp(join(tmpdir(), 'visai-test-'));
  const script = join(dir, 'fake.cjs');
  const starts = join(dir, 'starts');
  await writeFile(script, FAKE);
  await writeFile(starts, '');
  const worker = new VisaiWorker({ python: process.execPath, args: [script, starts, mode] }, 200);
  return { dir, worker, starts: async () => (await readFile(starts, 'utf8')).length };
}

test('VISAI worker loads the model once and answers each reading in order', async () => {
  const { dir, worker, starts } = await fixture();
  try {
    const signal = new AbortController().signal;
    const [a, b] = await Promise.all([
      worker.read(['/tmp/0.wav', '/tmp/1.wav'], signal),
      worker.read(['/tmp/2.wav'], signal),
    ]);
    assert.deepEqual(a, ['อ่าน 0.wav', 'อ่าน 1.wav']);
    assert.deepEqual(b, ['อ่าน 2.wav']);
    assert.equal(await starts(), 1);
    // Idle past the limit: the model is let go, and the next reading loads it again.
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.deepEqual(await worker.read(['/tmp/3.wav'], signal), ['อ่าน 3.wav']);
    assert.equal(await starts(), 2);
  } finally {
    worker.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('VISAI worker fails closed on a crash or a wrong answer, and recovers', async () => {
  for (const mode of ['die', 'short']) {
    const { dir, worker } = await fixture(mode);
    try {
      await assert.rejects(worker.read(['/tmp/0.wav', '/tmp/1.wav'], new AbortController().signal), {
        message: 'AUDIO_TRANSCRIPTION_FAILED',
      });
    } finally {
      worker.stop();
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('VISAI worker stops reading when the recording is cancelled', async () => {
  const { dir, worker, starts } = await fixture('hang');
  try {
    const controller = new AbortController();
    const reading = worker.read(['/tmp/0.wav'], controller.signal);
    setTimeout(() => controller.abort(), 300);
    await assert.rejects(reading, { message: 'CANCELLED' });
    assert.equal(await starts(), 1);
  } finally {
    worker.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('VISAI install pins every model graph and runtime file', async () => {
  for (const [path, sha256, bytes] of [...VISAI_MODEL_FILES, ...VISAI_RUNTIME_FILES]) {
    assert.match(sha256, /^[a-f0-9]{64}$/, path);
    assert.ok(bytes > 0, path);
  }
  // Beam search needs the top-k decoder graphs; the greedy (argmax) ones are not downloaded.
  const names = VISAI_MODEL_FILES.map(([path]) => path);
  assert.ok(names.includes('dec_prefill_topk.fp32.onnx') && names.includes('dec_lean_topk.fp32.onnx'));
  assert.ok(!names.some((name) => name.includes('argmax')));
  const root = await mkdtemp(join(tmpdir(), 'visai-root-'));
  try {
    await assert.rejects(verifyVisai(root), { message: 'WHISPER_CHECKSUM_FAILED' });
    const [path, , bytes] = VISAI_MODEL_FILES[0];
    await mkdir(join(root, VISAI_MODEL, 'model'), { recursive: true });
    await writeFile(join(root, VISAI_MODEL, 'model', path), Buffer.alloc(bytes));
    await assert.rejects(verifyVisai(root), { message: 'WHISPER_CHECKSUM_FAILED' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
