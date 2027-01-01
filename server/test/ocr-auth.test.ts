// The shared token between the Gateway and the Thai OCR (deploy/thai-ocr/step_ocr_auth.py). The OCR service is the
// real STeP Local Thai OCR handler from the pinned Harness; no OCR model runs here (none is installed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ocrToken, withOcrAuth } from '../src/sidecar-auth-config.ts';
import { ReceiptService } from '../src/gateway/receipts.ts';

const WRAPPER = new URL('../../deploy/thai-ocr/step_ocr_auth.py', import.meta.url).pathname;
const OCR_APP = new URL('../../harness/experiments/local-thai-ocr/', import.meta.url).pathname;
const TOKEN = 'synthetic-ocr-token-'.padEnd(48, 'x');
const python = spawnSync('python3', ['--version']).status === 0;

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

test('the OCR token is required in production whenever the OCR is set, and must be strong', () => {
  assert.equal(ocrToken({}), undefined);
  assert.equal(ocrToken({ STEP_OCR_URL: 'http://127.0.0.1:8766' }), undefined, 'development may run without');
  assert.throws(
    () => ocrToken({ NODE_ENV: 'production', STEP_OCR_URL: 'http://127.0.0.1:8766' }),
    /STEP_OCR_TOKEN_REQUIRED/,
  );
  assert.throws(
    () =>
      ocrToken({
        STEP_REQUIRE_SIDECAR_AUTH: '1',
        STEP_OCR_URL: 'http://127.0.0.1:8766',
        STEP_OCR_TOKEN: 'short',
      }),
    /STEP_OCR_TOKEN_REQUIRED/,
  );
  assert.throws(() => ocrToken({ STEP_OCR_TOKEN: 'short' }), /STEP_OCR_TOKEN_INVALID/);
  assert.equal(
    ocrToken({ NODE_ENV: 'production', STEP_OCR_URL: 'http://127.0.0.1:8766', STEP_OCR_TOKEN: ` ${TOKEN} ` }),
    TOKEN,
  );
  assert.equal(ocrToken({ NODE_ENV: 'production' }), undefined, 'no OCR, no token needed');
  assert.deepEqual(withOcrAuth({ a: '1' }, undefined), { a: '1' });
  assert.deepEqual(withOcrAuth({ a: '1' }, TOKEN), { a: '1', Authorization: `Bearer ${TOKEN}` });
});

test('the receipt check sends the OCR token (the Gateway’s long-wait request path)', async () => {
  const seen: (string | undefined)[] = [];
  const ocr = createHttpServer((req, res) => {
    seen.push(req.headers.authorization);
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { text: 'ใบเสร็จจำลอง' } }));
    });
  });
  await new Promise<void>((resolve) => ocr.listen(0, '127.0.0.1', resolve));
  const ocrUrl = `http://127.0.0.1:${(ocr.address() as { port: number }).port}`;
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-ocr-auth-'));
  try {
    for (const token of [TOKEN, undefined]) {
      const receipts = new ReceiptService({
        dataRoot,
        ocrUrl,
        ...(token ? { ocrToken: token } : {}),
        ai: () => ({ baseUrl: 'http://127.0.0.1:9/v1', model: 'step-chat', token: 't' }),
      });
      const result = await (
        receipts as unknown as { ocr: (b: Uint8Array, e: string) => Promise<unknown> }
      ).ocr(new Uint8Array([0xff, 0xd8, 0xff, 0xdb]), 'jpg');
      assert.deepEqual(result, { text: 'ใบเสร็จจำลอง' });
    }
    assert.deepEqual(seen, [`Bearer ${TOKEN}`, undefined]);
  } finally {
    await new Promise<void>((resolve) => ocr.close(() => resolve()));
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test(
  'the OCR front refuses every route but health without the shared token, and will not start without one',
  { skip: python ? false : 'ไม่มี python3 ในเครื่องนี้' },
  async () => {
    const missing = spawnSync('python3', ['-I', WRAPPER, '--port', '1', '--no-browser'], {
      env: { PATH: process.env.PATH, STEP_OCR_APP_DIR: OCR_APP, STEP_OCR_TOKEN: 'short' },
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /STEP_OCR_TOKEN_REQUIRED/);
    assert.ok(!missing.stderr.includes('short'), 'the token is never printed');

    const port = await freePort();
    const child = spawn(
      'python3',
      ['-I', WRAPPER, '--host', '127.0.0.1', '--port', String(port), '--no-browser'],
      {
        env: { PATH: process.env.PATH, STEP_OCR_APP_DIR: OCR_APP, STEP_OCR_TOKEN: TOKEN },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    child.stdout.on('data', (c) => (output += c));
    child.stderr.on('data', (c) => (output += c));
    const base = `http://127.0.0.1:${port}`;
    try {
      // Ready once the front answers; `/` needs the token, so the first answer is a refusal.
      let first: Response | undefined;
      for (let i = 0; i < 100 && !first; i++) {
        first = await fetch(`${base}/`).catch(() => undefined);
        if (!first) await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(first?.status, 401, output);
      // Health passes the front without a token. Its answer is the OCR's own (it needs Pillow, which CI may lack,
      // and then the OCR drops the connection), so only "not refused by the front" is checked.
      const health = await fetch(`${base}/api/health`).then(
        (r) => r.status,
        () => 'answered by the OCR itself',
      );
      assert.notEqual(health, 401);
      const auth = { authorization: `Bearer ${TOKEN}` };
      assert.equal((await fetch(`${base}/`, { headers: auth })).status, 200);
      const post = (headers: Record<string, string>) =>
        fetch(`${base}/api/ocr?filename=receipt.txt`, {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream', ...headers },
          body: new Uint8Array([1, 2, 3]),
        });
      const refused = await post({});
      assert.equal(refused.status, 401);
      assert.deepEqual(await refused.json(), { ok: false, error: 'unauthorized' });
      assert.equal((await post({ authorization: `Bearer ${TOKEN}x` })).status, 401);
      assert.equal((await post({ authorization: TOKEN })).status, 401);
      // With the token the OCR's own checks answer (here: the file type), not the front.
      assert.notEqual((await post(auth)).status, 401);
      assert.ok(!output.includes(TOKEN), 'the token is never logged');
    } finally {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    }
  },
);
