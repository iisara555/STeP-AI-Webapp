import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POOPEY_MODEL, POOPEY_MODEL_FILES, verifyPoopey } from '../src/meeting-asr/poopey.ts';
import { asrServer } from '../src/meeting-asr/service.ts';

const RUNNER_PATH = join(dirname(fileURLToPath(import.meta.url)), '../src/meeting-asr/poopey_runner.py');

function pythonCommand(): string | null {
  for (const bin of ['python3', 'python']) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Try next binary name.
    }
  }
  return null;
}

test('PoopeyASR install pins INT8 ONNX model files and config with SHA-256', async () => {
  assert.equal(POOPEY_MODEL, 'paxa-poopeyasr-50m-int8');
  for (const [path, sha256, bytes] of POOPEY_MODEL_FILES) {
    assert.match(sha256, /^[a-f0-9]{64}$/, path);
    assert.ok(bytes > 0, path);
  }
  const names = POOPEY_MODEL_FILES.map(([path]) => path);
  assert.ok(names.includes('config.json'));
  assert.ok(names.includes('front.fp32.onnx'));
  assert.ok(names.includes('pos.fp32.onnx'));
  assert.ok(names.includes('cut.fp32.onnx'));
  assert.ok(names.includes('frame_encoder.int8.onnx'));
  assert.ok(names.includes('syllable_reader.int8.onnx'));
  assert.ok(!names.some((name) => name.includes('.int4.onnx')));
  assert.ok(!names.includes('frame_encoder.fp32.onnx'));
  assert.ok(!names.includes('syllable_reader.fp32.onnx'));

  const root = await mkdtemp(join(tmpdir(), 'poopey-root-'));
  try {
    await assert.rejects(verifyPoopey(root), { message: 'WHISPER_CHECKSUM_FAILED' });
    const [path, , bytes] = POOPEY_MODEL_FILES[0];
    await mkdir(join(root, POOPEY_MODEL, 'model'), { recursive: true });
    await writeFile(join(root, POOPEY_MODEL, 'model', path), Buffer.alloc(bytes));
    await assert.rejects(verifyPoopey(root), { message: 'WHISPER_CHECKSUM_FAILED' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('asrServer reports the configured ASR model on GET /health when provided', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'poopey-health-'));
  const server: Server = asrServer({
    read: async (pieces) => pieces.map(() => ''),
    workDir,
    model: POOPEY_MODEL,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      busy: false,
      model: POOPEY_MODEL,
      models: [POOPEY_MODEL],
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(workDir, { recursive: true, force: true });
  }
});

test('poopey_runner.py parses cleanly under Python py_compile', (t) => {
  const py = pythonCommand();
  if (!py) return t.skip('python not installed in test environment');
  execFileSync(py, ['-m', 'py_compile', RUNNER_PATH], { stdio: 'pipe' });
});
