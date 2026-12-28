import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessSync, constants, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine, serverPolicy } from '../src/engine.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import {
  DEFAULT_PYTHON_LIMITS,
  isolationCheck,
  parseChannel,
  pythonLaunch,
  pythonSandboxArgs,
  pythonSandboxConfig,
  PythonSandbox,
  runPython,
  safeOutputName,
} from '../src/gateway/python-sandbox.ts';
import { PYTHON_INSTRUCTIONS } from '../src/workspace-tools.ts';

const b64 = (text: string) => Buffer.from(text).toString('base64');

/** An install.sh-shaped folder whose venv Python is the machine's own Python 3 (no packages needed for these tests). */
async function fakeHome() {
  const home = await mkdtemp(join(tmpdir(), 'step-python-home-'));
  await mkdir(join(home, 'venv', 'bin'), { recursive: true });
  await symlink(realpathSync('/usr/bin/python3'), join(home, 'venv', 'bin', 'python'));
  return home;
}

test('python sandbox config: off by default, malformed settings refused', () => {
  assert.equal(pythonSandboxConfig({}).mode, 'off');
  assert.throws(() => pythonSandboxConfig({ STEP_PYTHON_SANDBOX: 'docker' }), /STEP_PYTHON_SANDBOX/);
  assert.throws(() => pythonSandboxConfig({ STEP_PYTHON_SANDBOX: 'systemd' }), /STEP_PYTHON_HOME/);
  assert.throws(
    () => pythonSandboxConfig({ STEP_PYTHON_SANDBOX: 'systemd', STEP_PYTHON_HOME: 'relative/dir' }),
    /STEP_PYTHON_HOME/,
  );
  assert.throws(
    () =>
      pythonSandboxConfig({
        STEP_PYTHON_SANDBOX: 'systemd',
        STEP_PYTHON_HOME: '/srv/py',
        STEP_PYTHON_MEMORY_MAX: 'lots',
      }),
    /MEMORY_MAX/,
  );
  assert.throws(
    () =>
      pythonSandboxConfig({
        STEP_PYTHON_SANDBOX: 'systemd',
        STEP_PYTHON_HOME: '/srv/py',
        STEP_PYTHON_TIMEOUT_SECONDS: '900',
      }),
    /TIMEOUT/,
  );
  const config = pythonSandboxConfig({
    STEP_PYTHON_SANDBOX: 'systemd',
    STEP_PYTHON_HOME: '/srv/py',
    STEP_PYTHON_MEMORY_MAX: '768M',
    STEP_PYTHON_TIMEOUT_SECONDS: '90',
  });
  assert.equal(config.mode, 'systemd');
  assert.equal(config.limits.memoryMax, '768M');
  assert.equal(config.limits.timeoutMs, 90_000);
  assert.equal(config.maxRunning, 3);
});

test('python sandbox arguments: no network, no new namespaces, clear environment, inputs read-only', () => {
  const args = pythonSandboxArgs({
    home: '/srv/py',
    inputDir: '/tmp/in-1',
    workBytes: 1024,
    runnerDir: '/srv/runner',
  });
  const joined = args.join(' ');
  assert.ok(args.includes('--unshare-all'));
  assert.ok(!args.includes('--share-net'), 'the box must have no network');
  assert.ok(args.includes('--disable-userns'));
  assert.ok(args.includes('--clearenv'));
  assert.ok(args.includes('--die-with-parent'));
  assert.ok(joined.includes('--ro-bind /tmp/in-1 /in'));
  assert.ok(joined.includes('--ro-bind /srv/py /srv/py'));
  assert.ok(joined.includes('--size 1024 --tmpfs /work'));
  assert.ok(!/--bind (?!\/)/.test(joined) && !args.includes('--bind'), 'nothing of the host is writable');
  assert.ok(joined.includes('--ro-bind /srv/runner /opt/step'));
  assert.ok(!joined.includes('/home'), 'no home folders');
  assert.deepEqual(args.slice(-4), ['/srv/py/venv/bin/python', '-I', '-B', '/opt/step/runner.py']);
  const launch = pythonLaunch('systemd', {
    home: '/srv/py',
    inputDir: '/tmp/in-1',
    limits: DEFAULT_PYTHON_LIMITS,
  });
  assert.equal(launch.command, '/usr/bin/systemd-run');
  assert.ok(launch.args.includes('MemoryMax=1G'));
  assert.ok(launch.args.includes('MemorySwapMax=0'));
  assert.ok(launch.args.includes('TasksMax=64'));
  assert.match(launch.unit!, /^step-python-[0-9a-f-]{12}$/);
  assert.equal(launch.args[launch.args.indexOf('--') + 1], '/usr/bin/bwrap');
});

test('python sandbox output: only safe names and kinds within the limits come back', () => {
  for (const bad of [
    '../x.png',
    '/etc/x.png',
    '.hidden.png',
    'a/.b/c.png',
    'run.exe',
    'a\\b.png',
    'a/b/c/d.png',
  ])
    assert.equal(safeOutputName(bad), undefined, bad);
  assert.equal(safeOutputName('กราฟ/ยอด.png'), 'กราฟ/ยอด.png');
  const big = 'A'.repeat(14 * 1024 * 1024);
  const lines = [
    JSON.stringify({ name: 'chart.png', data: b64('png') }),
    JSON.stringify({ name: '../escape.csv', data: b64('x') }),
    JSON.stringify({ name: 'evil.sh', data: b64('x') }),
    JSON.stringify({ name: 'notbase64.csv', data: '%%%' }),
    JSON.stringify({ name: 'huge.csv', data: big }),
    'not json',
    JSON.stringify({ status: 0, skipped: [{ name: 'model.pkl', reason: 'kind' }] }),
  ];
  const parsed = parseChannel(lines.join('\n'));
  assert.deepEqual(
    parsed.files.map((f) => f.name),
    ['chart.png'],
  );
  assert.equal(parsed.status, 0);
  assert.deepEqual(
    parsed.skipped.map((s) => s.name),
    ['../escape.csv', 'evil.sh', 'notbase64.csv', 'huge.csv', 'model.pkl'],
  );
  const many = Array.from({ length: 14 }, (_, i) => JSON.stringify({ name: `f${i}.csv`, data: b64('1') }));
  assert.equal(parseChannel(many.join('\n')).files.length, 10);
});

function fakeRunner(seen: { code: string; launch: string[] }[], delayMs = 0) {
  return async (launch: { args: string[] }, code: string) => {
    seen.push({ code, launch: launch.args });
    if (delayMs) await new Promise((done) => setTimeout(done, delayMs));
    const text = (value: string) => ({ push() {}, text: () => value, more: false });
    return {
      exitCode: 0,
      timedOut: false,
      stdout: text('รวม 2000.75\n') as any,
      stderr: text('') as any,
      channel: [JSON.stringify({ name: 'chart.png', data: b64('png') }), JSON.stringify({ status: 0 })].join(
        '\n',
      ),
      channelOverflow: false,
    };
  };
}

test('python host call: needs a run, the switch and the day limit; the code never reaches the audit log', async () => {
  const audits: AuditEntry[] = [];
  const seen: { code: string; launch: string[] }[] = [];
  let allowed = true;
  let now = Date.parse('2026-12-24T03:00:00Z');
  const box = new PythonSandbox({
    mode: 'bwrap',
    home: '/srv/py',
    limits: DEFAULT_PYTHON_LIMITS,
    maxRunning: 2,
    runsPerDay: 2,
    audit: (entry) => audits.push(entry),
    activeRun: (owner, ws, session) =>
      owner === 'u1' && ws === 'ws1' && session === 's1' ? 'run-1' : undefined,
    policyAllows: () => allowed,
    now: () => now,
    runner: fakeRunner(seen) as any,
  });
  const call = {
    sessionId: 's1',
    code: 'print(1+1)  # secret-plan',
    files: [{ name: 'ยอด.csv', data: b64('a,b') }],
  };
  await assert.rejects(box.host('u1', 'ws1', { ...call, sessionId: 'other' }), /PYTHON_NOT_ALLOWED/);
  await assert.rejects(box.host('u2', 'ws1', call), /PYTHON_NOT_ALLOWED/);
  await assert.rejects(box.host('u1', 'ws1', { sessionId: 's1', code: '' }), /INVALID_PYTHON_INPUT/);
  await assert.rejects(
    box.host('u1', 'ws1', { ...call, files: [{ name: '../x.csv', data: b64('x') }] }),
    /INVALID_PYTHON_INPUT/,
  );
  allowed = false;
  await assert.rejects(box.host('u1', 'ws1', call), /PYTHON_DISABLED/);
  allowed = true;
  const result = await box.host('u1', 'ws1', call);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'รวม 2000.75\n');
  assert.deepEqual(
    result.files.map((f) => f.name),
    ['chart.png'],
  );
  assert.equal(seen[0].code, call.code);
  await box.host('u1', 'ws1', call);
  await assert.rejects(box.host('u1', 'ws1', call), /PYTHON_QUOTA_EXCEEDED/);
  now += 86_400_000; // a new Bangkok day
  await box.host('u1', 'ws1', call);
  assert.ok(audits.some((a) => a.outcome === 'done' && a.runId === 'run-1' && a.action === 'python.run'));
  assert.ok(audits.some((a) => a.code === 'PYTHON_DISABLED'));
  assert.ok(audits.some((a) => a.code === 'PYTHON_QUOTA_EXCEEDED'));
  assert.ok(!JSON.stringify(audits).includes('secret-plan'));
  assert.ok(!JSON.stringify(audits).includes('ยอด.csv'));
});

test('python host call: a full machine makes later calls wait, then gives up with PYTHON_BUSY', async () => {
  const seen: { code: string; launch: string[] }[] = [];
  const box = new PythonSandbox({
    mode: 'bwrap',
    home: '/srv/py',
    limits: DEFAULT_PYTHON_LIMITS,
    maxRunning: 1,
    runsPerDay: 50,
    audit: () => {},
    activeRun: () => 'run-1',
    policyAllows: () => true,
    runner: fakeRunner(seen, 150) as any,
    queueTimeoutMs: 40,
  });
  const call = { sessionId: 's1', code: 'print(1)' };
  const first = box.host('u1', 'ws1', call);
  await assert.rejects(box.host('u2', 'ws1', call), /PYTHON_BUSY/);
  await first;
  const patient = new PythonSandbox({
    mode: 'bwrap',
    home: '/srv/py',
    limits: DEFAULT_PYTHON_LIMITS,
    maxRunning: 1,
    runsPerDay: 50,
    audit: () => {},
    activeRun: () => 'run-1',
    policyAllows: () => true,
    runner: fakeRunner(seen, 30) as any,
    queueTimeoutMs: 2_000,
  });
  const results = await Promise.all([patient.host('u1', 'ws1', call), patient.host('u2', 'ws1', call)]);
  assert.deepEqual(
    results.map((r) => r.exitCode),
    [0, 0],
  );
});

test('python sandbox (real Bubblewrap): runs code, no network, no host files, read-only inputs, time limit', async () => {
  const home = await fakeHome();
  const outside = await mkdtemp(join(tmpdir(), 'step-python-other-'));
  const marker = join(outside, 'other-user.txt');
  await writeFile(marker, 'synthetic');
  try {
    const result = await runPython('bwrap', {
      home,
      limits: DEFAULT_PYTHON_LIMITS,
      files: [{ name: 'ยอด.csv', data: Buffer.from('ฝ่าย,ยอด\nการเงิน,1200.50\nบุคคล,800.25\n') }],
      code: `
import csv, os, socket
rows = list(csv.DictReader(open('ยอด.csv', encoding='utf-8')))
print('รวม', sum(float(r['ยอด']) for r in rows))
s = socket.socket(); s.settimeout(1)
try:
    s.connect(('1.1.1.1', 53)); print('NETWORK')
except OSError:
    print('no-network')
print('marker', os.path.exists(${JSON.stringify(marker)}))
print('home', os.path.exists('/home'))
try:
    open('/in/ยอด.csv', 'a').write('x'); print('INPUT-WRITABLE')
except OSError:
    print('input-read-only')
print('env', sorted(k for k in os.environ if 'TOKEN' in k or 'SECRET' in k or 'KEY' in k))
open('สรุป.csv', 'w', encoding='utf-8').write('ฝ่าย,ยอด\\n')
open('tool.sh', 'w').write('echo hi')
`,
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /รวม 2000\.75/);
    assert.match(result.stdout, /no-network/);
    assert.match(result.stdout, /marker False/);
    assert.match(result.stdout, /home False/);
    assert.match(result.stdout, /input-read-only/);
    assert.match(result.stdout, /env \[\]/);
    assert.deepEqual(
      result.files.map((f) => f.name),
      ['สรุป.csv'],
    );
    assert.equal(Buffer.from(result.files[0].data, 'base64').toString('utf8'), 'ฝ่าย,ยอด\n');
    assert.deepEqual(result.skipped, [{ name: 'tool.sh', reason: 'kind' }]);

    const failed = await runPython('bwrap', { home, limits: DEFAULT_PYTHON_LIMITS, files: [], code: '1/0' });
    assert.equal(failed.exitCode, 1);
    assert.match(failed.stderr, /ZeroDivisionError/);
    assert.doesNotMatch(failed.stderr, /runner\.py/);

    const started = Date.now();
    const looped = await runPython('bwrap', {
      home,
      limits: { ...DEFAULT_PYTHON_LIMITS, timeoutMs: 2_000 },
      files: [],
      code: 'print("start", flush=True)\nwhile True: pass',
    });
    assert.equal(looped.timedOut, true);
    assert.equal(looped.exitCode, null);
    assert.match(looped.stdout, /start/);
    assert.ok(Date.now() - started < 10_000);
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('sandbox tool: Workspace files go in by name, saved results come back as Workspace files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-python-tool-'));
  const files = join(dir, 'files');
  await mkdir(files);
  await writeFile(join(files, 'ยอด.csv'), 'ฝ่าย,ยอด\nการเงิน,1200.50\n');
  await writeFile(join(files, 'chart.png'), 'already here');
  const sent: Record<string, any>[] = [];
  let on = true;
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: {
      filesDir: files,
      allowWeb: () => false,
      python: () => on,
      pythonHost: async (params) => {
        sent.push(params);
        return {
          exitCode: 0,
          timedOut: false,
          stdout: 'รวม 1200.5\n',
          stderr: '',
          files: [
            { name: 'chart.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') },
            { name: 'สรุป.xlsx', data: b64('PK') },
            { name: 'run.sh', data: b64('echo') },
          ],
          skipped: [],
        };
      },
    },
  });
  const controller = new AbortController();
  const host = await engine.harness.tools!({
    query: 'สรุปยอด',
    sessionId: 'chat-py',
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    search: async () => '',
    cancel() {},
    activity() {},
  });
  try {
    assert.ok(engine.harness.toolInstructions!().includes(PYTHON_INSTRUCTIONS));
    const result: any = await host.execute(
      {
        tool: 'sandbox',
        input: 'รวมยอด',
        content: "import pandas as pd\nprint(pd.read_csv('ยอด.csv')['ยอด'].sum())",
        args: { files: ['ยอด.csv'] },
      },
      controller.signal,
    );
    assert.equal(sent[0].sessionId, 'chat-py');
    assert.equal(sent[0].code, "import pandas as pd\nprint(pd.read_csv('ยอด.csv')['ยอด'].sum())");
    assert.deepEqual(sent[0].files, [{ name: 'ยอด.csv', data: b64('ฝ่าย,ยอด\nการเงิน,1200.50\n') }]);
    assert.equal(result.stdout, 'รวม 1200.5\n');
    // A taken name is never replaced; a picture comes with its chat markdown; a script is not kept.
    assert.deepEqual(
      result.files.map((f: any) => f.path),
      ['chart (2).png', 'สรุป.xlsx'],
    );
    assert.equal(
      result.files[0].markdown,
      `![chart (2)](step-file://${encodeURIComponent('chart (2).png')})`,
    );
    assert.equal(result.files[1].markdown, undefined);
    assert.deepEqual(result.skipped, [{ name: 'run.sh', reason: 'kind' }]);
    assert.equal(await readFile(join(files, 'chart.png'), 'utf8'), 'already here');
    assert.equal(await readFile(join(files, 'chart (2).png'), 'latin1'), '\x89PNG');
    assert.equal(host.readOnly?.({ tool: 'sandbox', input: 'x' }), false);
    await assert.rejects(
      host.execute(
        { tool: 'sandbox', input: 'x', content: 'print(1)', args: { files: ['../etc/passwd'] } },
        controller.signal,
      ),
      /INVALID_PATH|FILE_NOT_FOUND/,
    );
    await assert.rejects(
      host.execute(
        { tool: 'sandbox', input: 'x', content: 'print(1)', args: { files: ['ไม่มี.csv'] } },
        controller.signal,
      ),
      /FILE_NOT_FOUND/,
    );
    for (let i = 0; i < 7; i++)
      await host.execute({ tool: 'sandbox', input: 'x', content: 'print(1)' }, controller.signal);
    await assert.rejects(
      host.execute({ tool: 'sandbox', input: 'x', content: 'print(1)' }, controller.signal),
      /TOOL_OUTPUT_LIMIT/,
    );
    on = false;
    assert.ok(!engine.harness.toolInstructions!().includes(PYTHON_INSTRUCTIONS));
    await assert.rejects(
      host.execute({ tool: 'sandbox', input: 'x', content: 'print(1)' }, controller.signal),
      /PYTHON_DISABLED/,
    );
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// Hosted runners can create a fixture under /home/runner but cannot write to /home itself.
// The probe still tests a real /home installation, including every ancestor and an unrelated sibling.
const probeBase = [homedir(), '/home'].find((dir) => {
  try {
    const real = realpathSync(dir);
    if (real !== '/home' && !real.startsWith('/home/')) return false;
    accessSync(real, constants.W_OK);
    return true;
  } catch {
    return false;
  }
});

test(
  'python sandbox isolation check (real Bubblewrap): an install under /home is expected, anything else there is a leak',
  { skip: !probeBase && 'needs a writable directory under /home' },
  async () => {
    const parent = await mkdtemp(join(probeBase!, 'step-python-probe-test-'));
    const home = join(parent, 'step-python-sandbox');
    await mkdir(join(home, 'venv', 'bin'), { recursive: true });
    await symlink(realpathSync('/usr/bin/python3'), join(home, 'venv', 'bin', 'python'));
    await writeFile(join(parent, 'secret.txt'), 'synthetic');
    const marker = join(tmpdir(), 'step-python-probe-absent.txt');
    const check = (allowed: string[]) =>
      runPython('bwrap', {
        home,
        limits: DEFAULT_PYTHON_LIMITS,
        files: [],
        code: `import os\n${isolationCheck(marker, allowed)}\nprint('LEAK' if host_files_seen() else 'CLEAN')`,
      });
    try {
      const own = await check([home]);
      assert.equal(own.exitCode, 0, own.stderr);
      assert.match(own.stdout, /CLEAN/, 'the install folder and the folders on the way to it are expected');
      const none = await check([]);
      assert.equal(none.exitCode, 0, none.stderr);
      assert.match(
        none.stdout,
        /LEAK/,
        'with nothing given, the install folder under /home counts as a leak',
      );
      const wider = await check([join(parent, 'elsewhere')]);
      assert.match(wider.stdout, /LEAK/, 'a folder on the way is not a licence to see what it holds');
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  },
);
