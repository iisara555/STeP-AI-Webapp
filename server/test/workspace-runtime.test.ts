import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile, symlink } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceError, type RuntimeDriver } from '../src/workspace/contract.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import {
  DEFAULT_RUNTIME_LIMITS,
  isolatedRuntimeArgs,
  probeRuntimeSandbox,
  processDriver,
  runtimeEnv,
  runtimeLauncher,
  runtimeSandboxConfig,
  systemdScopeArgs,
} from '../src/workspace/process-driver.ts';
import { saveRecord, workspacePaths } from '../src/workspace/storage.ts';

const code = (expected: string) => (error: unknown) =>
  error instanceof WorkspaceError && error.code === expected;

async function withManager(
  fn: (manager: RuntimeManager, dataRoot: string) => Promise<void>,
  options: Partial<ConstructorParameters<typeof RuntimeManager>[0]> = {},
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-workspaces-'));
  const manager = new RuntimeManager({ dataRoot, driver: processDriver(), ...options });
  try {
    await fn(manager, dataRoot);
  } finally {
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

/** Starts instantly and records what it was given; for policy tests that do not need a real process. */
function fakeDriver() {
  const started: string[] = [];
  const driver: RuntimeDriver = {
    async start(spec) {
      started.push(spec.workspaceId);
      let exit: (code: number | null) => void = () => {};
      return {
        health: async () => ({ ok: true, workspaceId: spec.workspaceId }),
        call: async () => {
          throw new Error('UNUSED');
        },
        stop: async () => exit(0),
        onExit: (listener) => void (exit = listener),
      };
    },
  };
  return { driver, started };
}

test('two users have separate private Workspaces and cannot reach each other’s', async () => {
  await withManager(async (manager, dataRoot) => {
    const a = await manager.create('alice', { name: 'โครงการ A' });
    const b = await manager.create('bob', { name: 'โครงการ B' });
    assert.deepEqual(
      (await manager.list('alice')).map((w) => w.id),
      [a.id],
    );
    assert.deepEqual(
      (await manager.list('bob')).map((w) => w.id),
      [b.id],
    );
    for (const call of [
      () => manager.get('bob', a.id),
      () => manager.start('bob', a.id),
      () => manager.stop('bob', a.id),
      () => manager.health('bob', a.id),
      () => manager.touch('bob', a.id),
    ])
      await assert.rejects(call, code('WORKSPACE_NOT_FOUND'));

    // ADR 0001 §2 layout, private to the service user at every level a user id appears.
    const paths = workspacePaths(dataRoot, 'alice', a.id);
    assert.equal(paths.dir, join(dataRoot, 'users', 'alice', 'workspaces', a.id));
    for (const dir of [
      join(dataRoot, 'users', 'alice'),
      join(dataRoot, 'users', 'alice', 'workspaces'),
      paths.dir,
      paths.filesDir,
      join(paths.dir, 'snapshots'),
    ])
      assert.equal((await stat(dir)).mode & 0o077, 0, dir);
  });
});

test('ids that could leave the data root are refused before any file is touched', async () => {
  await withManager(async (manager) => {
    for (const user of ['..', '../bob', '.hidden', 'a/b', '', 'x'.repeat(65)])
      await assert.rejects(() => manager.create(user, { name: 'x' }), code('INVALID_ID'), user);
    for (const id of ['../ws_x', 'ws_' + '0'.repeat(31), 'ws_' + 'g'.repeat(32)])
      await assert.rejects(() => manager.get('alice', id), code('INVALID_ID'), id);
    await assert.rejects(() => manager.create('alice', { name: '   ' }), code('INVALID_NAME'));
  });
});

test('a runtime is its own process in its own folder and inherits no secrets', async () => {
  process.env.STEP_AI_KEY = 'synthetic-secret';
  try {
    await withManager(async (manager, dataRoot) => {
      const a = await manager.create('alice', { name: 'A' });
      const b = await manager.create('bob', { name: 'B' });
      assert.equal((await manager.start('alice', a.id)).state, 'running');
      assert.equal((await manager.start('bob', b.id)).state, 'running');
      const ha = await manager.health('alice', a.id);
      const hb = await manager.health('bob', b.id);
      assert.equal(ha.ok, true);
      assert.equal(ha.workspaceId, a.id);
      assert.notEqual(ha.pid, process.pid);
      assert.notEqual(ha.pid, hb.pid);
      assert.equal(ha.cwd, workspacePaths(dataRoot, 'alice', a.id).filesDir);
      assert.equal(hb.cwd, workspacePaths(dataRoot, 'bob', b.id).filesDir);
      const env = runtimeEnv(workspacePaths(dataRoot, 'alice', a.id));
      assert.equal(env.STEP_AI_KEY, undefined);
      assert.deepEqual(Object.keys(env).sort(), [
        'LANG',
        'NODE_ENV',
        'PATH',
        'STEP_WORKSPACE_DIR',
        'STEP_WORKSPACE_ID',
      ]);
    });
  } finally {
    delete process.env.STEP_AI_KEY;
  }
});

test('stop keeps the data and start resumes the same Workspace in a new process', async () => {
  await withManager(async (manager, dataRoot) => {
    const w = await manager.create('alice', { name: 'A' });
    const first = (await manager.start('alice', w.id), await manager.health('alice', w.id));
    const file = join(workspacePaths(dataRoot, 'alice', w.id).filesDir, 'note.txt');
    await writeFile(file, 'ร่างที่ทำค้างไว้');
    assert.equal((await manager.stop('alice', w.id)).state, 'stopped');
    assert.equal((await manager.health('alice', w.id)).ok, false);

    await manager.start('alice', w.id);
    const second = await manager.health('alice', w.id);
    assert.equal(second.ok, true);
    assert.notEqual(second.pid, first.pid);
    assert.equal(await readFile(file, 'utf8'), 'ร่างที่ทำค้างไว้');
  });
});

test('a crashed runtime is reported as failed and can be started again', async () => {
  await withManager(async (manager) => {
    const w = await manager.create('alice', { name: 'A' });
    await manager.start('alice', w.id);
    const { pid } = await manager.health('alice', w.id);
    process.kill(pid!, 'SIGKILL');
    for (let i = 0; i < 100 && (await manager.get('alice', w.id)).state !== 'failed'; i++)
      await new Promise((done) => setTimeout(done, 20));
    const failed = await manager.get('alice', w.id);
    assert.equal(failed.state, 'failed');
    assert.equal(failed.error, 'RUNTIME_EXITED');

    assert.equal((await manager.start('alice', w.id)).state, 'running');
    assert.equal((await manager.health('alice', w.id)).ok, true);
  });
});

test('the shared server stops idle runtimes after their last activity', async () => {
  let clock = 0;
  const { driver, started } = fakeDriver();
  await withManager(
    async (manager) => {
      const a = await manager.create('alice', { name: 'A' });
      const b = await manager.create('bob', { name: 'B' });
      await manager.start('alice', a.id);
      await manager.start('alice', a.id); // already running: no second runtime
      assert.deepEqual(started, [a.id]);
      clock = 10 * 60_000;
      assert.deepEqual(await manager.sweepIdle(), [], 'not idle long enough');
      clock = 31 * 60_000;
      assert.deepEqual(await manager.sweepIdle(), [a.id]);
      assert.equal((await manager.get('alice', a.id)).state, 'stopped');
      assert.equal((await manager.start('bob', b.id)).state, 'running');

      clock = 40 * 60_000;
      await manager.touch('bob', b.id);
      clock = 65 * 60_000;
      assert.deepEqual(await manager.sweepIdle(), [], 'activity resets the idle timer');
    },
    { driver, maxRunning: 1, idleMs: 30 * 60_000, now: () => clock },
  );
});

test('with little memory left a new runtime takes an idle one’s place or waits, and the first always starts', async () => {
  let room = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const { driver } = fakeDriver();
  const start = driver.start.bind(driver);
  driver.start = async (spec) => {
    const handle = await start(spec);
    handle.call = async () => (await held, {} as never);
    return handle;
  };
  await withManager(
    async (manager) => {
      const [a, b, c] = await Promise.all(['A', 'B', 'C'].map((name) => manager.create('alice', { name })));
      await manager.start('alice', a.id);
      assert.equal(manager.stats().running, 1, 'nothing of ours to stop: one may start');
      await manager.start('alice', b.id);
      assert.equal((await manager.get('alice', a.id)).state, 'stopped', 'the idle one gave its place');
      const busy = manager.newConversation('alice', b.id);
      for (let i = 0; i < 100 && !manager.stats().busy; i++) await new Promise((done) => setTimeout(done, 5));
      await assert.rejects(() => manager.start('alice', c.id), code('RUNTIME_CAPACITY'));
      room = true;
      await manager.start('alice', c.id);
      assert.equal(manager.stats().running, 2);
      assert.equal(manager.stats().memoryHolds, 2);
      release();
      await busy;
    },
    { driver, maxRunning: 10, memoryRoom: () => room },
  );
});

test('at capacity the least recently used free slot is reclaimed without interrupting an active call', async () => {
  let clock = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let entered!: () => void;
  const inFlight = new Promise<void>((resolve) => (entered = resolve));
  const { driver } = fakeDriver();
  const start = driver.start.bind(driver);
  driver.start = async (spec) => {
    const handle = await start(spec);
    handle.call = async () => {
      entered();
      await held;
      return {} as never;
    };
    return handle;
  };
  await withManager(
    async (manager) => {
      const a = await manager.create('alice', { name: 'A' });
      const b = await manager.create('bob', { name: 'B' });
      const c = await manager.create('carol', { name: 'C' });
      const d = await manager.create('dan', { name: 'D' });
      const e = await manager.create('eve', { name: 'E' });
      const calls = [manager.newConversation('alice', a.id)];
      try {
        await inFlight;
        clock++;
        await manager.start('bob', b.id);
        clock++;
        await manager.start('carol', c.id);
        clock++;
        await manager.start('dan', d.id);
        assert.equal((await manager.get('alice', a.id)).state, 'running');
        assert.equal((await manager.get('bob', b.id)).state, 'stopped');
        assert.equal((await manager.get('carol', c.id)).state, 'running');
        assert.equal(manager.stats().running, 3);

        calls.push(manager.newConversation('carol', c.id), manager.newConversation('dan', d.id));
        for (let i = 0; i < 100 && manager.stats().busy < 3; i++)
          await new Promise((done) => setTimeout(done, 10));
        assert.equal(manager.stats().busy, 3);
        await assert.rejects(() => manager.start('eve', e.id), code('RUNTIME_CAPACITY'));
      } finally {
        release();
        await Promise.all(calls);
      }
    },
    { driver, maxRunning: 3, now: () => clock },
  );
});

test('a request waits for a stopping runtime before starting its replacement', async () => {
  let release!: () => void;
  let stopping!: () => void;
  const stopped = new Promise<void>((resolve) => (release = resolve));
  const beganStopping = new Promise<void>((resolve) => (stopping = resolve));
  let starts = 0;
  const driver: RuntimeDriver = {
    async start(spec) {
      starts++;
      let exit: (code: number | null) => void = () => {};
      return {
        health: async () => ({ ok: true, workspaceId: spec.workspaceId }),
        call: async () => ({}) as never,
        async stop() {
          stopping();
          await stopped;
          exit(0);
        },
        onExit: (listener) => {
          exit = listener;
        },
      };
    },
  };
  await withManager(
    async (manager) => {
      const workspace = await manager.create('alice', { name: 'A' });
      await manager.start('alice', workspace.id);
      const stop = manager.stop('alice', workspace.id);
      await beganStopping;
      const restart = manager.start('alice', workspace.id);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(starts, 1);
      release();
      await stop;
      assert.equal((await restart).state, 'running');
      assert.equal(starts, 2);
    },
    { driver },
  );
});

test('concurrent activity updates do not collide on the workspace metadata file', async () => {
  const { driver } = fakeDriver();
  await withManager(
    async (manager) => {
      const workspace = await manager.create('alice', { name: 'A' });
      await manager.start('alice', workspace.id);
      await Promise.all(Array.from({ length: 20 }, () => manager.touch('alice', workspace.id)));
      assert.equal((await manager.get('alice', workspace.id)).state, 'running');
    },
    { driver },
  );
});

test('isolated runtime cannot read another workspace or connect to the host loopback', async () => {
  await withManager(async (manager, root) => {
    const a = await manager.create('alice', { name: 'A' });
    const b = await manager.create('bob', { name: 'B' });
    const first = workspacePaths(root, 'alice', a.id);
    const other = workspacePaths(root, 'bob', b.id);
    const secret = join(other.filesDir, 'private.txt');
    await writeFile(secret, 'synthetic private data');
    await writeFile(join(first.filesDir, 'own.txt'), 'own');
    await symlink(secret, join(first.filesDir, 'link'));
    const listener = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const port = (listener.address() as { port: number }).port;
    try {
      const script = `const fs=require('node:fs'); const net=require('node:net'); const check=p=>{try{fs.readFileSync(p);return true}catch{return false}}; const socket=net.connect(${port},'127.0.0.1'); socket.setTimeout(1000); socket.on('connect',()=>{console.log(JSON.stringify({own:check('own.txt'),other:check(${JSON.stringify(secret)}),link:check('link'),network:true}));socket.destroy()});socket.on('error',()=>console.log(JSON.stringify({own:check('own.txt'),other:check(${JSON.stringify(secret)}),link:check('link'),network:false})));socket.on('timeout',()=>{socket.destroy();process.exit(2)});`;
      const child = spawn('/usr/bin/bwrap', [...isolatedRuntimeArgs(first), '-e', script], {
        cwd: first.filesDir,
        env: runtimeEnv(first),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '',
        error = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (error += chunk));
      const status = await new Promise<number | null>((resolve) => child.on('exit', resolve));
      assert.equal(status, 0, error);
      assert.deepEqual(JSON.parse(output), { own: true, other: false, link: false, network: false });
    } finally {
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
  });
});

test('runtime sandbox settings are read strictly and default to none', () => {
  assert.deepEqual(runtimeSandboxConfig({}), { sandbox: 'none', limits: DEFAULT_RUNTIME_LIMITS });
  assert.deepEqual(
    runtimeSandboxConfig({
      STEP_RUNTIME_SANDBOX: 'systemd',
      STEP_RUNTIME_MEMORY_MAX: '768M',
      STEP_RUNTIME_CPU_QUOTA: '150%',
      STEP_RUNTIME_TASKS_MAX: '128',
    }),
    { sandbox: 'systemd', limits: { memoryMax: '768M', cpuQuota: '150%', tasksMax: 128 } },
  );
  for (const env of [
    { STEP_RUNTIME_SANDBOX: 'docker' },
    { STEP_RUNTIME_MEMORY_MAX: '1G; rm -rf /' },
    { STEP_RUNTIME_MEMORY_MAX: '0' },
    { STEP_RUNTIME_CPU_QUOTA: '2' },
    { STEP_RUNTIME_TASKS_MAX: '8' },
  ])
    assert.throws(() => runtimeSandboxConfig(env));
});

test('the systemd sandbox wraps Bubblewrap in a limited scope and hides the service bus from the runtime', () => {
  const spec = workspacePaths('/data', 'alice', `ws_${'a'.repeat(32)}`);
  const scope = systemdScopeArgs(spec, { memoryMax: '1G', cpuQuota: '200%', tasksMax: 256 });
  assert.deepEqual(scope.slice(0, 4), ['--user', '--scope', '--quiet', '--collect']);
  assert.match(scope[4]!, /^--unit=step-runtime-ws_a{21}-[0-9a-f]{8}$/);
  for (const property of ['MemoryMax=1G', 'MemorySwapMax=0', 'CPUQuota=200%', 'TasksMax=256'])
    assert.ok(scope.includes(property), property);
  assert.deepEqual(scope.slice(-2), ['--', '/usr/bin/bwrap']);
  const launch = runtimeLauncher(spec, 'systemd');
  assert.equal(launch.execPath, '/usr/bin/systemd-run');
  const bwrap = launch.args.slice(launch.args.indexOf('/usr/bin/bwrap') + 1);
  assert.ok(bwrap.includes('--share-net'));
  for (const name of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'])
    assert.ok(bwrap.join(' ').includes(`--unsetenv ${name}`), name);
  assert.deepEqual(runtimeLauncher(spec, 'none'), { args: [], env: {} });
  assert.equal(runtimeLauncher(spec, 'bwrap').execPath, '/usr/bin/bwrap');
  assert.ok(!isolatedRuntimeArgs(spec).includes('--share-net'));
});

test('a sandboxed runtime reaches the host loopback but not another workspace or the Gateway process', async () => {
  await withManager(async (manager, root) => {
    const a = await manager.create('alice', { name: 'A' });
    const b = await manager.create('bob', { name: 'B' });
    const first = workspacePaths(root, 'alice', a.id);
    const other = workspacePaths(root, 'bob', b.id);
    const secret = join(other.filesDir, 'private.txt');
    await writeFile(secret, 'synthetic private data');
    await writeFile(join(first.filesDir, 'own.txt'), 'own');
    await symlink(secret, join(first.filesDir, 'link'));
    const listener = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const port = (listener.address() as { port: number }).port;
    try {
      // This test process plays the Gateway: its environment must stay out of reach of the runtime.
      const script = `const fs=require('node:fs'); const net=require('node:net'); const check=p=>{try{fs.readFileSync(p);return true}catch{return false}}; const pids=fs.readdirSync('/proc').filter(n=>/^[0-9]+$/.test(n)); const result=network=>console.log(JSON.stringify({own:check('own.txt'),other:check(${JSON.stringify(secret)}),link:check('link'),gateway:check('/proc/${process.pid}/environ')&&${process.pid}>8,fewPids:pids.length<=8,network})); const socket=net.connect(${port},'127.0.0.1'); socket.setTimeout(1000); socket.on('connect',()=>{result(true);socket.destroy()}); socket.on('error',()=>result(false)); socket.on('timeout',()=>{socket.destroy();process.exit(2)});`;
      const launch = runtimeLauncher(first, 'bwrap');
      const child = spawn(launch.execPath!, [...launch.args, '-e', script], {
        cwd: first.filesDir,
        env: runtimeEnv(first),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '',
        error = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (error += chunk));
      const status = await new Promise<number | null>((resolve) => child.on('exit', resolve));
      assert.equal(status, 0, error);
      assert.deepEqual(JSON.parse(output), {
        own: true,
        other: false,
        link: false,
        gateway: false,
        fewPids: true,
        network: true,
      });
    } finally {
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
  });
});

test('the real runtime answers through a loopback AI endpoint from inside the Bubblewrap sandbox', async () => {
  assert.deepEqual(probeRuntimeSandbox('bwrap'), { ok: true });
  // Stands for the organization's AI gateway on 127.0.0.1; nothing leaves the machine.
  const requests: string[] = [];
  const provider = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    if (chunks.length) requests.push(Buffer.concat(chunks).toString('utf8'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'คำตอบจาก sandbox' } }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
  try {
    await withManager(
      async (manager) => {
        const w = await manager.create('alice', { name: 'A' });
        const health = await manager.start('alice', w.id).then(() => manager.health('alice', w.id));
        assert.equal(health.ok, true);
        const instructions = 'SYNTHETIC_PERSONAL_WORKFLOW ให้เสนอชื่อสองแบบ';
        const answer = await manager.ask('alice', w.id, {
          text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย',
          personalSkill: { title: 'ขั้นตอนส่วนตัว', instructions },
        });
        assert.equal(answer.status, 'review');
        assert.ok(requests.some((body) => body.includes('<personal_skill>') && body.includes(instructions)));
        requests.length = 0;
        const followup = await manager.ask('alice', w.id, {
          sessionId: answer.sessionId,
          text: 'ช่วยตั้งชื่อโครงการอ่านหนังสือ',
        });
        assert.equal(followup.status, 'review');
        assert.ok(
          requests.length > 0 && requests.every((body) => !body.includes('SYNTHETIC_PERSONAL_WORKFLOW')),
        );
      },
      {
        driver: processDriver({ sandbox: 'bwrap' }),
        grant: () => ({ baseUrl, model: 'synthetic', token: 'synthetic-token' }),
      },
    );
  } finally {
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
});

const userSystemd =
  spawnSync('/usr/bin/systemd-run', ['--user', '--scope', '--quiet', '--', '/bin/true'], { timeout: 10_000 })
    .status === 0;

test(
  'the real runtime starts inside a limited systemd scope',
  {
    skip: userSystemd
      ? false
      : 'ไม่มี systemd --user ในเครื่องนี้ (ตรวจบน ik-node-01 ด้วย probe ตอนเปิด Gateway)',
  },
  async () => {
    assert.deepEqual(probeRuntimeSandbox('systemd'), { ok: true });
    await withManager(
      async (manager) => {
        const w = await manager.create('alice', { name: 'A' });
        await manager.start('alice', w.id);
        assert.equal((await manager.health('alice', w.id)).ok, true);
      },
      { driver: processDriver({ sandbox: 'systemd' }) },
    );
  },
);

test('an isolated runtime crash is reported and the next request resumes its conversation', async () => {
  let pid = 0;
  const sandbox = processDriver({ isolated: true });
  const driver: RuntimeDriver = {
    async start(spec) {
      const handle = await sandbox.start(spec);
      pid = handle.pid!;
      return handle;
    },
  };
  await withManager(
    async (manager) => {
      const w = await manager.create('alice', { name: 'A' });
      const first = await manager.ask('alice', w.id, { text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย' });
      assert.equal(first.status, 'review');
      const oldPid = pid;
      process.kill(oldPid, 'SIGKILL');
      for (let i = 0; i < 100 && (await manager.get('alice', w.id)).state !== 'failed'; i++)
        await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal((await manager.get('alice', w.id)).state, 'failed');
      const next = await manager.ask('alice', w.id, { text: 'ขออีกสามชื่อ', sessionId: first.sessionId });
      assert.equal(next.status, 'review');
      assert.equal(next.sessionId, first.sessionId);
      assert.notEqual(pid, oldPid);
    },
    { driver, grant: () => ({ baseUrl: 'http://127.0.0.1:1/v1', model: 'synthetic' }) },
  );
});
test('overlapping updates of one Workspace record do not fail each other', async () => {
  await withManager(async (manager, dataRoot) => {
    const w = await manager.create('alice', { name: 'พร้อมกัน' });
    const record = {
      id: w.id,
      ownerId: w.ownerId,
      name: w.name,
      createdAt: w.createdAt,
      lastActiveAt: w.lastActiveAt,
    };
    // The Gateway touches a Workspace from several requests at once (a run finishing while the chat reads it).
    await Promise.all(Array.from({ length: 25 }, () => saveRecord(dataRoot, { ...record })));
    // Reopening a chat reads messages, the draft and the workspace list while
    // the last-active timestamp is being flushed on the same record.
    for (let i = 0; i < 10; i++) {
      await Promise.all([
        saveRecord(dataRoot, { ...record }),
        ...Array.from({ length: 8 }, async () => {
          assert.equal((await manager.get('alice', w.id)).name, record.name);
        }),
      ]);
    }
    assert.equal((await manager.get('alice', w.id)).name, 'พร้อมกัน');
  });
});

test('A1: explicitly managed production refuses plain and unbounded sandbox runtimes', () => {
  for (const sandbox of [undefined, 'none', 'bwrap']) {
    assert.throws(
      () => runtimeSandboxConfig({ STEP_RUNTIME_SANDBOX: sandbox, STEP_REQUIRE_RUNTIME_SANDBOX: '1' }),
      /PRODUCTION_RUNTIME_SANDBOX_REQUIRED/,
    );
  }
  assert.equal(
    runtimeSandboxConfig({ STEP_RUNTIME_SANDBOX: 'systemd', STEP_REQUIRE_RUNTIME_SANDBOX: '1' }).sandbox,
    'systemd',
  );
  assert.throws(() => runtimeSandboxConfig({ STEP_REQUIRE_RUNTIME_SANDBOX: 'yes' }));
  assert.equal(runtimeSandboxConfig({}).sandbox, 'none');
});

test('concurrent IPC calls on one processDriver runtime do not emit MaxListenersExceededWarning and reject on exit', async () => {
  const warnings: string[] = [];
  const onWarning = (w: Error) => {
    warnings.push(`${w.name}:${w.message}`);
  };
  process.on('warning', onWarning);
  try {
    await withManager(async (manager) => {
      const w = await manager.create('alice', { name: 'IPC พร้อมกัน' });
      assert.equal((await manager.start('alice', w.id)).state, 'running');
      const results = await Promise.all(Array.from({ length: 20 }, () => manager.health('alice', w.id)));
      assert.equal(results.length, 20);
      for (const h of results) {
        assert.equal(h.ok, true);
        assert.equal(h.workspaceId, w.id);
      }
      assert.deepEqual(
        warnings.filter((w) => w.includes('MaxListenersExceededWarning')),
        [],
      );
    });

    const dataRoot = await mkdtemp(join(tmpdir(), 'step-ipc-exit-'));
    let markEntered!: () => void;
    const providerEntered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const slowProvider = createHttpServer((_req, _res) => {
      markEntered();
      // Hold open until runtime is killed so `ask` remains pending in IPC.
    });
    await new Promise<void>((resolve) => slowProvider.listen(0, '127.0.0.1', resolve));
    const providerPort = (slowProvider.address() as { port: number }).port;
    const driver = processDriver();
    let handle: Awaited<ReturnType<typeof driver.start>> | undefined;
    try {
      const dir = join(dataRoot, 'ws');
      const filesDir = join(dir, 'files');
      await mkdir(filesDir, { recursive: true });
      handle = await driver.start({
        workspaceId: 'ws_00000000000000000000000000000001',
        ownerId: 'alice',
        dir,
        filesDir,
      });
      await handle.call('connect', {
        baseUrl: `http://127.0.0.1:${providerPort}/v1`,
        model: 'synthetic',
      });
      const conv = await handle.call('newConversation', {});
      const askSettled = handle
        .call('ask', {
          sessionId: conv.sessionId,
          text: 'ทดสอบยกเลิกเมื่อโปรเซสจบ',
        })
        .then(
          (value) => ({ status: 'fulfilled' as const, value }),
          (reason: unknown) => ({ status: 'rejected' as const, reason }),
        );
      await providerEntered;
      const pendingCalls = Promise.allSettled(
        Array.from({ length: 14 }, () => handle!.call('conversations', {})),
      );
      if (handle.pid) process.kill(handle.pid, 'SIGKILL');
      const askResult = await askSettled;
      assert.equal(askResult.status, 'rejected');
      assert.equal((askResult.reason as { code?: string })?.code, 'RUNTIME_EXITED');
      const callResults = await pendingCalls;
      for (const item of callResults) {
        if (item.status === 'rejected') {
          const codeValue = (item.reason as { code?: string })?.code;
          assert.ok(
            codeValue === 'RUNTIME_EXITED' || codeValue === 'RUNTIME_NOT_RUNNING',
            `Unexpected error code: ${String(item.reason)}`,
          );
        }
      }
      assert.deepEqual(
        warnings.filter((w) => w.includes('MaxListenersExceededWarning')),
        [],
      );
    } finally {
      await handle?.stop().catch(() => {});
      slowProvider.closeAllConnections();
      await new Promise<void>((resolve) => slowProvider.close(() => resolve()));
      await rm(dataRoot, { recursive: true, force: true });
    }
  } finally {
    process.off('warning', onWarning);
  }
});
