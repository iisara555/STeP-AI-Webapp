// The administrator chooses the meeting transcription model (docs/meeting-audio.md): the transcriber offers every
// installed model, the admin page lists them, and the choice applies to the next recording without a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdminPolicyStore } from '../src/gateway/admin-policy.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { FileStore } from '../src/gateway/files.ts';
import { createGateway } from '../src/gateway/http.ts';
import { MeetingAudioService } from '../src/gateway/meeting-audio.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { ASR_MODEL_HEADER, ASR_MODEL_IDS, ASR_MODELS } from '../src/meeting-asr/models.ts';
import { POOPEY_MODEL } from '../src/meeting-asr/poopey.ts';
import { asrServer, oneLoaded, wavOf, type Converter, type Reader } from '../src/meeting-asr/service.ts';
import { VISAI_MODEL } from '../src/meeting-asr/visai.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const RATE = 16_000;
const PEOPLE: Record<string, Identity> = {
  root: { userId: 'root', email: 'root@step.example', admin: true },
  alice: { userId: 'alice', email: 'alice@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

/** Ten seconds of a synthetic tone: never a real recording. */
const TONE = (() => {
  const samples = new Int16Array(10 * RATE);
  for (let i = 0; i < samples.length; i++)
    samples[i] = Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / RATE));
  return wavOf(samples);
})();

const fakeConvert: Converter = async (input, output) => {
  const bytes = await readFile(input);
  if (bytes.toString('ascii', 0, 4) !== 'RIFF') throw new Error('AUDIO_FORMAT_INVALID');
  await writeFile(output, bytes);
};

/** A reader that writes its own model name, so a transcript shows which model read it. */
const tagged =
  (name: string, used: string[]): Reader =>
  async (wavs) => {
    used.push(name);
    return wavs.map(() => `อ่านด้วย ${name}`);
  };

function socketPath(dir: string) {
  return process.platform === 'win32' ? '\\\\.\\pipe\\step-asr-' + randomUUID() : join(dir, 'asr.sock');
}

function rawHealth(socket: string) {
  return new Promise<unknown>((resolve, reject) => {
    request({ socketPath: socket, path: '/health' }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve(JSON.parse(body)));
    })
      .on('error', reject)
      .end();
  });
}

function rawTranscribe(socket: string, model?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      {
        socketPath: socket,
        path: '/transcribe',
        method: 'POST',
        headers: {
          'Content-Length': String(TONE.length),
          ...(model ? { [ASR_MODEL_HEADER]: model } : {}),
        },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end(TONE);
  });
}

async function withStack(
  fn: (s: {
    call: (who: string, path: string, init?: RequestInit) => Promise<Response>;
    record: (who: string) => Promise<{ status: string; text?: string; code?: string }>;
    used: string[];
    audit: AuditEntry[];
    policy: AdminPolicyStore;
    socket: string;
  }) => Promise<void>,
  installed: string[] = [VISAI_MODEL],
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-asr-choice-'));
  const asrWork = await mkdtemp(join(tmpdir(), 'step-asr-work-'));
  const socket = socketPath(dataRoot);
  const used: string[] = [];
  const asr: Server = asrServer({
    read: tagged(POOPEY_MODEL, used),
    others: Object.fromEntries(installed.map((id) => [id, tagged(id, used)])),
    model: POOPEY_MODEL,
    convert: fakeConvert,
    workDir: asrWork,
  });
  await new Promise<void>((done) => asr.listen(socket, done));
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const audit: AuditEntry[] = [];
  const log = (entry: AuditEntry) => void audit.push(entry);
  const policy = new AdminPolicyStore(dataRoot);
  const files = new FileStore(manager);
  const meetingAudio = new MeetingAudioService({
    dataRoot,
    files,
    socket,
    audit: log,
    model: () => policy.readSync().asr.model,
  });
  const server = createGateway({
    manager,
    runs: new RunService(manager, log, DEFAULT_QUOTAS),
    authenticate,
    audit: log,
    heartbeatMs: 60_000,
    files,
    meetingAudio,
    adminPolicy: policy,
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
  /** Dictation returns the text itself, which shows which model read it. */
  const record = async (who: string) => {
    const ws = (
      await (
        await call(who, '/api/workspaces', { method: 'POST', body: JSON.stringify({ name: 'งาน' }) })
      ).json()
    ).id;
    const started = await call(who, `/api/workspaces/${ws}/meeting-audio?type=audio%2Fwav&mode=dictation`, {
      method: 'POST',
      body: TONE as Uint8Array<ArrayBuffer>,
      headers: { 'content-type': 'application/octet-stream' },
    });
    assert.equal(started.status, 202, await started.clone().text());
    const { id } = await started.json();
    const end = Date.now() + 10_000;
    for (;;) {
      const job = await (await call(who, `/api/meeting-audio/${id}`)).json();
      if (job.status !== 'queued' && job.status !== 'running') return job;
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  try {
    await fn({ call, record, used, audit, policy, socket });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    asr.closeAllConnections();
    await new Promise((done) => asr.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
    await rm(asrWork, { recursive: true, force: true });
  }
}

test('the model list names the models the transcriber can load', () => {
  assert.deepEqual(
    ASR_MODELS.map((m) => m.id),
    [POOPEY_MODEL, VISAI_MODEL, 'typhoon-asr-realtime'],
  );
  assert.equal(ASR_MODEL_IDS.size, ASR_MODELS.length);
});

test('only one model stays loaded: reading with one lets the others go', async () => {
  const events: string[] = [];
  const model = (id: string) => ({
    read: async (wavs: Buffer[]) => (events.push(`read ${id}`), wavs.map(() => id)),
    release: () => void events.push(`release ${id}`),
  });
  const readers = oneLoaded(new Map([POOPEY_MODEL, VISAI_MODEL].map((id) => [id, model(id)])));
  const signal = new AbortController().signal;
  assert.deepEqual(await readers[VISAI_MODEL]([TONE], signal), [VISAI_MODEL]);
  assert.deepEqual(await readers[POOPEY_MODEL]([TONE], signal), [POOPEY_MODEL]);
  assert.deepEqual(events, [
    `release ${POOPEY_MODEL}`,
    `read ${VISAI_MODEL}`,
    `release ${VISAI_MODEL}`,
    `read ${POOPEY_MODEL}`,
  ]);
});

test('the transcriber offers every installed model and refuses one it does not have before any audio', async () => {
  await withStack(async ({ socket, used }) => {
    assert.deepEqual(await rawHealth(socket), {
      ok: true,
      busy: false,
      model: POOPEY_MODEL,
      models: [POOPEY_MODEL, VISAI_MODEL],
    });
    const chosen = await rawTranscribe(socket, VISAI_MODEL);
    assert.equal(chosen.status, 200);
    assert.match(chosen.body, new RegExp(`"model":"${VISAI_MODEL}"`));
    assert.deepEqual(used, [VISAI_MODEL]);

    const plain = await rawTranscribe(socket);
    assert.match(plain.body, new RegExp(`อ่านด้วย ${POOPEY_MODEL}`));

    for (const model of ['typhoon-asr-realtime', '__proto__', 'toString']) {
      const refused = await rawTranscribe(socket, model);
      assert.equal(refused.status, 400, model);
      assert.deepEqual(JSON.parse(refused.body), { code: 'ASR_MODEL_UNAVAILABLE' });
    }
    // A refused request never held the transcriber.
    assert.equal((await rawHealth(socket)) && (await rawTranscribe(socket)).status, 200);
  });
});

test('only an administrator sees and sets the model; it must be installed and applies to the next recording', async () => {
  await withStack(async ({ call, record, audit, policy }) => {
    assert.equal((await call('alice', '/api/admin/asr')).status, 403);
    assert.equal(
      (await call('alice', '/api/admin/asr', { method: 'PUT', body: JSON.stringify({ model: VISAI_MODEL }) }))
        .status,
      403,
    );

    const shown = await (await call('root', '/api/admin/asr')).json();
    assert.equal(shown.available, true);
    assert.equal(shown.reachable, true);
    assert.equal(shown.defaultModel, POOPEY_MODEL);
    assert.equal(shown.selected, null);
    assert.deepEqual(
      shown.models.map((m: { id: string; installed: boolean }) => [m.id, m.installed]),
      [
        [POOPEY_MODEL, true],
        [VISAI_MODEL, true],
        ['typhoon-asr-realtime', false],
      ],
    );

    assert.equal((await record('alice')).text, `อ่านด้วย ${POOPEY_MODEL}`);

    const missing = await call('root', '/api/admin/asr', {
      method: 'PUT',
      body: JSON.stringify({ model: 'typhoon-asr-realtime' }),
    });
    assert.equal(missing.status, 409);
    assert.equal((await missing.json()).code, 'ASR_MODEL_UNAVAILABLE');
    const unknown = await call('root', '/api/admin/asr', {
      method: 'PUT',
      body: JSON.stringify({ model: 'whisper-large' }),
    });
    assert.equal(unknown.status, 400);
    assert.equal(policy.readSync().asr.model, null);

    const saved = await call('root', '/api/admin/asr', {
      method: 'PUT',
      body: JSON.stringify({ model: VISAI_MODEL }),
    });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).selected, VISAI_MODEL);
    assert.equal((await record('alice')).text, `อ่านด้วย ${VISAI_MODEL}`);
    assert.ok(audit.some((a) => a.action === 'admin.asr.model' && a.outcome === 'saved'));

    await call('root', '/api/admin/asr', { method: 'PUT', body: JSON.stringify({ model: null }) });
    assert.equal((await record('alice')).text, `อ่านด้วย ${POOPEY_MODEL}`);
  });
});

test('a chosen model that is no longer installed falls back to the default instead of failing', async () => {
  await withStack(async ({ record, policy, used }) => {
    // As if VISAI's files were removed from the engine folder after the administrator chose it.
    await policy.setAsrModel(VISAI_MODEL, 'root@step.example');
    const job = await record('alice');
    assert.equal(job.status, 'done', JSON.stringify(job));
    assert.equal(job.text, `อ่านด้วย ${POOPEY_MODEL}`);
    assert.deepEqual(used, [POOPEY_MODEL]);
  }, []);
});

test('the choice is kept privately, and a policy file from before the choice existed still reads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-asr-policy-'));
  try {
    await writeFile(
      join(dir, 'admin-policy.json'),
      JSON.stringify({ tools: { webBrowser: false, googleWrite: true, receiptVision: true } }),
    );
    const store = new AdminPolicyStore(dir);
    assert.equal(store.readSync().asr.model, null);
    assert.equal(store.readSync().tools.webBrowser, false);
    await store.setAsrModel(VISAI_MODEL, 'Root@Step.Example');
    const again = new AdminPolicyStore(dir);
    assert.equal(again.readSync().asr.model, VISAI_MODEL);
    assert.equal(again.readSync().tools.webBrowser, false);
    assert.equal(again.readSync().updatedBy, 'root@step.example');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
