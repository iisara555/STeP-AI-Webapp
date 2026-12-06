// Run on Linux under a systemd user session:
// node --import tsx --import ./server/src/register.mjs server/test/support/workspace-recovery-load.ts [seconds]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { FileStore } from '../../src/gateway/files.ts';
import { MeetingAudioService } from '../../src/gateway/meeting-audio.ts';
import { wavOf } from '../../src/meeting-asr/service.ts';
import { RuntimeManager } from '../../src/workspace/manager.ts';
import { processDriver } from '../../src/workspace/process-driver.ts';

const seconds = Number(process.argv[2] ?? 180);
assert.ok(Number.isInteger(seconds) && seconds >= 10 && seconds <= 1800);
const exec = promisify(execFile);
const tool = fileURLToPath(new URL('../../../scripts/backup-workspace-data.mjs', import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'step-recovery-load-'));
const dataRoot = join(temporary, 'data');
const transcript = 'ข้อความถอดเสียงสังเคราะห์';
const prompt = 'ช่วยคิดชื่องานสัมมนาทดสอบให้หน่อย';
const wav = wavOf(new Int16Array(16_000));
const maxRunning = 3;
const scopes = new Map<string, string>();
const driver = processDriver({ sandbox: 'systemd' });
let starts = 0;
let turns = 0;
let recordings = 0;
let peakRuntimeBytes = 0;
let peakScopes = 0;
let peakRss = process.memoryUsage().rss;
let samples = 0;

const provider = createServer(async (req, res) => {
  for await (const _chunk of req) {
    // Consume only synthetic test prompts.
  }
  await delay(100);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'คำตอบสังเคราะห์' } }] })}\n\n`);
  res.end('data: [DONE]\n\n');
});
await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
const baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;

function managerAt(root: string) {
  return new RuntimeManager({
    dataRoot: root,
    maxRunning,
    driver: {
      async start(spec) {
        const handle = await driver.start(spec);
        const group = (await readFile(`/proc/${handle.pid}/cgroup`, 'utf8')).trim().replace(/^0::/, '');
        assert.match(basename(group), /^step-runtime-ws_[a-f0-9]+-[a-f0-9]{8}\.scope$/);
        starts++;
        scopes.set(spec.workspaceId, group);
        handle.onExit(() => {
          if (scopes.get(spec.workspaceId) === group) scopes.delete(spec.workspaceId);
        });
        return handle;
      },
    },
    grant: () => ({ baseUrl, model: 'synthetic', token: 'synthetic-only' }),
  });
}

async function sample() {
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
  peakScopes = Math.max(peakScopes, scopes.size);
  const bytes = await Promise.all(
    [...scopes.values()].map((group) =>
      readFile(join('/sys/fs/cgroup', group, 'memory.current'), 'utf8').then(Number, (error) => {
        if (error.code === 'ENOENT') return 0; // The scope exited between listing and sampling.
        throw error;
      }),
    ),
  );
  peakRuntimeBytes = Math.max(
    peakRuntimeBytes,
    bytes.reduce((total, value) => total + value, 0),
  );
  samples++;
}

async function until<T>(read: () => T | Promise<T>, ready: (value: T) => boolean) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    assert.ok(Date.now() < deadline, 'timed out waiting for recovery');
    await delay(20);
  }
}

const manager = managerAt(dataRoot);
let restored: RuntimeManager | undefined;
try {
  const files = new FileStore(manager);
  const audio = new MeetingAudioService({
    dataRoot,
    files,
    transcribe: async function* (stream) {
      for await (const _chunk of stream) {
        // Read the actual bytes from the Gateway spool.
      }
      await delay(100);
      yield { type: 'done', durationSec: 1, truncated: false, transcript };
    },
  });
  const people = await Promise.all(
    Array.from({ length: 6 }, (_, i) => manager.create(`synthetic-${i}`, { name: `Synthetic ${i}` })),
  );
  const first = people[0];
  const initial = await manager.ask(first.ownerId, first.id, { text: prompt });
  assert.equal(initial.status, 'review');
  const initialMessages = await manager.messages(first.ownerId, first.id, initial.sessionId);
  assert.ok(initialMessages.length >= 2);
  const rssAtStart = process.memoryUsage().rss;
  let transcriptName = '';
  let crashRecovered = false;
  let wave = 0;
  const start = performance.now();
  while (performance.now() - start < seconds * 1000) {
    const group = wave++ % 2 ? people.slice(0, 3) : people.slice(3);
    const working = Promise.all(
      group.map(async (person) => {
        const job = await audio.start(person.ownerId, person.id, Readable.from([wav]), { type: 'audio/wav' });
        const [result, saved] = await Promise.all([
          manager.ask(person.ownerId, person.id, { text: prompt }),
          until(
            () => audio.get(person.ownerId, job.id),
            (current) => current.status === 'done' || current.status === 'failed',
          ),
        ]);
        assert.equal(result.status, 'review');
        assert.equal(saved.status, 'done', saved.code ?? 'Expected transcript to finish');
        if (person === first) transcriptName = saved.file!.name;
        turns++;
        recordings++;
      }),
    );
    for (let complete = false; !complete;) {
      await sample();
      complete = await Promise.race([working.then(() => true), delay(250, false)]);
    }
    if (!crashRecovered && performance.now() - start >= seconds * 500 && scopes.has(first.id)) {
      await exec('systemctl', ['--user', 'kill', '--signal=SIGKILL', basename(scopes.get(first.id)!)]);
      await until(
        () => manager.get(first.ownerId, first.id),
        (workspace) => workspace.state === 'failed',
      );
      const resume = await manager.ask(first.ownerId, first.id, {
        text: 'ขออีกสามชื่อ',
        sessionId: initial.sessionId,
      });
      assert.equal(resume.sessionId, initial.sessionId);
      assert.equal(resume.status, 'review');
      crashRecovered = true;
    }
  }
  const loadedSeconds = Math.round((performance.now() - start) / 1000);
  assert.ok(crashRecovered);
  assert.equal(peakScopes, maxRunning);
  assert.deepEqual(await readdir(join(dataRoot, 'meeting-audio')), []);

  // Simulate a recording in the spool during backup, then boot a manager on the restored copy.
  await writeFile(join(dataRoot, 'meeting-audio', 'in-flight.wav'), wav);
  const out = join(temporary, 'backup');
  const back = await exec(process.execPath, [tool, 'backup', '--data', dataRoot, '--out', out]);
  const { backup } = JSON.parse(back.stdout);
  const location = join(out, backup);
  const verified = await exec(process.execPath, [tool, 'verify', '--backup', location]);
  assert.equal(JSON.parse(verified.stdout).ok, true);
  const restore = join(temporary, 'restored');
  await mkdir(restore);
  await cp(join(location, 'data'), restore, { recursive: true });
  assert.ok(!(await readdir(restore)).includes('meeting-audio'));
  await manager.shutdown();
  assert.equal(scopes.size, 0);
  const rssAfterShutdown = process.memoryUsage().rss;
  restored = managerAt(restore);
  const messages = await restored.messages(first.ownerId, first.id, initial.sessionId);
  assert.deepEqual(messages.slice(0, initialMessages.length), initialMessages);
  assert.ok(messages.length > initialMessages.length);
  const restoredFile = join(await restored.filesDir(first.ownerId, first.id), transcriptName);
  assert.ok((await readFile(restoredFile, 'utf8')).includes(transcript));
  console.log(
    JSON.stringify({
      loadedSeconds,
      turns,
      recordings,
      starts,
      samples,
      peakScopes,
      rssAtStart,
      peakRss,
      rssAfterShutdown,
      peakRuntimeBytes,
      crashRecovered,
      restoreVerified: true,
    }),
  );
} finally {
  await manager.shutdown();
  await restored?.shutdown();
  provider.closeAllConnections();
  await new Promise<void>((done) => provider.close(() => done()));
  await rm(temporary, { recursive: true, force: true });
}
