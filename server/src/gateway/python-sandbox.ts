// The AI's Python on the web (docs/python-sandbox.md), as ChatGPT's and Claude's code tools: exact sums, large Excel or
// CSV files, and charts. The runtime asks through its host call `python`; the Gateway runs the code here, in a fresh
// Bubblewrap sandbox for each call: no network at all, none of the host's files (system libraries, the pinned Python
// and this folder's runner, read-only), its own PID namespace, a tmpfs working folder, and with `systemd` a scope with
// memory, CPU and task limits. The chosen Workspace files go in read-only; files the code leaves behind come back to the
// runtime, which saves them in the Workspace. A sandbox that cannot start, or leaks, keeps the tool off.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import type { z } from 'zod';
import { HostCalls, PYTHON_MAX_INPUT_BYTES } from '../workspace/contract.ts';
import type { Audit } from './audit.ts';
import { GatewayError } from './runs.ts';
import { bangkokDay } from './thai-time.ts';

export type PythonSandboxMode = 'off' | 'bwrap' | 'systemd';
export type PythonLimits = {
  /** systemd MemoryMax for one call; the tmpfs working folder counts against it too. */
  memoryMax: string;
  cpuQuota: string;
  tasksMax: number;
  /** Wall-clock limit of one call, in milliseconds. */
  timeoutMs: number;
  /** Size of the tmpfs working folder /work, in bytes. */
  workBytes: number;
};
export const DEFAULT_PYTHON_LIMITS: PythonLimits = {
  memoryMax: '1G',
  cpuQuota: '100%',
  tasksMax: 64,
  timeoutMs: 60_000,
  workBytes: 256 * 1024 * 1024,
};

/** What may come back: as runner.py keeps, checked again here. */
export const PYTHON_MAX_OUTPUT_FILES = 10;
export const PYTHON_MAX_OUTPUT_FILE_BYTES = 10 * 1024 * 1024;
export const PYTHON_MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
export const PYTHON_OUTPUT_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.svg',
  '.webp',
  '.pdf',
  '.csv',
  '.tsv',
  '.xlsx',
  '.json',
  '.txt',
  '.md',
  '.html',
]);
/** The code's printed text the AI reads back; more is cut with a note. */
const STDOUT_KEEP = 24_000;
const STDERR_KEEP = 8_000;
/** fd 3 carries base64 files: 20 MB of files is about 27 MB of text. */
const CHANNEL_MAX = 30 * 1024 * 1024;

export const PythonHostCall = HostCalls.python;
export type PythonHostCall = z.input<typeof PythonHostCall>;

export type PythonResult = {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  stdoutTruncated?: boolean;
  stderrTruncated?: boolean;
  files: { name: string; data: string }[];
  skipped: { name: string; reason: string }[];
};

/** STEP_PYTHON_* as the Gateway reads them; anything malformed is refused, not guessed. */
export function pythonSandboxConfig(env: Record<string, string | undefined>) {
  const mode = (env.STEP_PYTHON_SANDBOX || 'off').trim();
  if (mode !== 'off' && mode !== 'bwrap' && mode !== 'systemd')
    throw new Error('STEP_PYTHON_SANDBOX ต้องเป็น off, bwrap หรือ systemd');
  const home = (env.STEP_PYTHON_HOME || '').trim();
  if (mode !== 'off' && (!home || !isAbsolute(home)))
    throw new Error(
      'STEP_PYTHON_HOME ต้องเป็นที่อยู่เต็มของโฟลเดอร์ที่ติดตั้งด้วย deploy/python-sandbox/install.sh',
    );
  const memoryMax = (env.STEP_PYTHON_MEMORY_MAX || DEFAULT_PYTHON_LIMITS.memoryMax).trim();
  const cpuQuota = (env.STEP_PYTHON_CPU_QUOTA || DEFAULT_PYTHON_LIMITS.cpuQuota).trim();
  const tasksMax = Number(env.STEP_PYTHON_TASKS_MAX || DEFAULT_PYTHON_LIMITS.tasksMax);
  const timeoutSeconds = Number(env.STEP_PYTHON_TIMEOUT_SECONDS || DEFAULT_PYTHON_LIMITS.timeoutMs / 1000);
  const maxRunning = Number(env.STEP_PYTHON_MAX_RUNNING || 3);
  const runsPerDay = Number(env.STEP_PYTHON_RUNS_PER_DAY || 200);
  if (!/^[1-9][0-9]{0,5}[KMG]?$/.test(memoryMax)) throw new Error('STEP_PYTHON_MEMORY_MAX เช่น 1G หรือ 768M');
  if (!/^[1-9][0-9]{0,4}%$/.test(cpuQuota)) throw new Error('STEP_PYTHON_CPU_QUOTA เช่น 100%');
  if (!Number.isSafeInteger(tasksMax) || tasksMax < 16 || tasksMax > 1024)
    throw new Error('STEP_PYTHON_TASKS_MAX ต้องอยู่ระหว่าง 16 ถึง 1024');
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 300)
    throw new Error('STEP_PYTHON_TIMEOUT_SECONDS ต้องอยู่ระหว่าง 5 ถึง 300');
  if (!Number.isSafeInteger(maxRunning) || maxRunning < 1 || maxRunning > 32)
    throw new Error('STEP_PYTHON_MAX_RUNNING ต้องอยู่ระหว่าง 1 ถึง 32');
  if (!Number.isSafeInteger(runsPerDay) || runsPerDay < 1 || runsPerDay > 10_000)
    throw new Error('STEP_PYTHON_RUNS_PER_DAY ต้องอยู่ระหว่าง 1 ถึง 10000');
  return {
    mode: mode as PythonSandboxMode,
    home: home ? resolve(home) : '',
    maxRunning,
    runsPerDay,
    limits: { ...DEFAULT_PYTHON_LIMITS, memoryMax, cpuQuota, tasksMax, timeoutMs: timeoutSeconds * 1000 },
  };
}

const BWRAP = '/usr/bin/bwrap';
const SYSTEMD_RUN = '/usr/bin/systemd-run';
const SYSTEMCTL = '/usr/bin/systemctl';
const SYSTEMD_ENV = ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'] as const;
/** runner.py and matplotlibrc, mounted read-only at /opt/step. */
export const RUNNER_DIR = resolve(import.meta.dirname, 'python');

/** The Python of an install.sh folder, and every folder outside /usr it needs to be seen in the sandbox. */
export function pythonPaths(home: string) {
  const python = join(home, 'venv', 'bin', 'python');
  const real = existsSync(python) ? realpathSync(python) : python;
  // A venv's interpreter is a link to the base Python; that one's folder must be mounted too when it is not in /usr.
  const root = resolve(dirname(real), '..');
  const inside = (dir: string, parent: string) => dir === parent || dir.startsWith(parent + sep);
  return { python, extra: inside(root, '/usr') || inside(root, home) ? [] : [root] };
}

/**
 * Bubblewrap for one call: no network (no --share-net), a new user namespace that cannot make more, a clear
 * environment, a tmpfs /tmp and /work, system folders and the Python install read-only, the inputs read-only at /in.
 */
export function pythonSandboxArgs(options: {
  home: string;
  inputDir: string;
  workBytes: number;
  runnerDir?: string;
}): string[] {
  const { python, extra } = pythonPaths(options.home);
  const binds = [
    '/usr',
    '/lib',
    ...(existsSync('/lib64') ? ['/lib64'] : []),
    '/bin',
    ...['/etc/fonts', '/etc/ld.so.cache'].filter((path) => existsSync(path)),
    options.home,
    ...extra,
  ];
  const envs: [string, string][] = [
    ['HOME', '/tmp'],
    ['PATH', '/usr/bin:/bin'],
    ['LANG', 'C.UTF-8'],
    ['LC_ALL', 'C.UTF-8'],
    ['TZ', 'Asia/Bangkok'],
    ['PYTHONIOENCODING', 'utf-8'],
    ['PYTHONDONTWRITEBYTECODE', '1'],
    ['MPLBACKEND', 'Agg'],
    ['MPLCONFIGDIR', '/tmp/matplotlib'],
    ['MATPLOTLIBRC', '/opt/step/matplotlibrc'],
    ['XDG_CACHE_HOME', '/tmp/.cache'],
    ['OPENBLAS_NUM_THREADS', '1'],
    ['OMP_NUM_THREADS', '1'],
    ['MKL_NUM_THREADS', '1'],
  ];
  return [
    '--unshare-all',
    '--unshare-user',
    '--disable-userns',
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    ...envs.flatMap(([name, value]) => ['--setenv', name, value]),
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--size',
    String(64 * 1024 * 1024),
    '--tmpfs',
    '/tmp',
    ...binds.flatMap((path) => ['--ro-bind', path, path]),
    '--ro-bind',
    options.runnerDir ?? RUNNER_DIR,
    '/opt/step',
    ...(existsSync(join(options.home, 'mplcache'))
      ? ['--ro-bind', join(options.home, 'mplcache'), '/opt/step-env/mplcache']
      : []),
    '--ro-bind',
    options.inputDir,
    '/in',
    '--size',
    String(options.workBytes),
    '--tmpfs',
    '/work',
    '--chdir',
    '/work',
    '--',
    python,
    '-I',
    '-B',
    '/opt/step/runner.py',
  ];
}

export function pythonLaunch(
  mode: Exclude<PythonSandboxMode, 'off'>,
  options: { home: string; inputDir: string; limits: PythonLimits; runnerDir?: string },
) {
  const bwrap = pythonSandboxArgs({ ...options, workBytes: options.limits.workBytes });
  if (mode === 'bwrap') return { command: BWRAP, args: bwrap, env: {} as Record<string, string> };
  const unit = `step-python-${randomUUID().slice(0, 12)}`;
  const env: Record<string, string> = {};
  for (const name of SYSTEMD_ENV) if (process.env[name]) env[name] = process.env[name]!;
  return {
    command: SYSTEMD_RUN,
    unit,
    env,
    args: [
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      `--unit=${unit}`,
      '-p',
      `MemoryMax=${options.limits.memoryMax}`,
      '-p',
      'MemorySwapMax=0',
      '-p',
      `CPUQuota=${options.limits.cpuQuota}`,
      '-p',
      `TasksMax=${options.limits.tasksMax}`,
      '--',
      BWRAP,
      ...bwrap,
    ],
  };
}

/** Keeps the first `keep` characters of a stream and says whether more came. */
function collector(keepBytes: number) {
  const chunks: Buffer[] = [];
  let kept = 0;
  let more = false;
  return {
    push(chunk: Buffer) {
      if (kept >= keepBytes) return void (more = true);
      const room = keepBytes - kept;
      chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      if (chunk.length > room) more = true;
      kept += Math.min(chunk.length, room);
    },
    text: () =>
      Buffer.concat(chunks)
        .toString('utf8')
        .replace(/\uFFFD+$/, ''),
    get more() {
      return more;
    },
  };
}

/** A name runner.py sent back: inside /work, an allowed kind, no hidden or odd parts. */
export function safeOutputName(name: unknown): string | undefined {
  if (typeof name !== 'string' || !name || name.length > 200 || /[\0\\]/.test(name)) return undefined;
  if (isAbsolute(name)) return undefined;
  const parts = name.split('/');
  if (
    parts.length > 3 ||
    parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('.'))
  )
    return undefined;
  if (!PYTHON_OUTPUT_EXTENSIONS.has(extname(name).toLowerCase())) return undefined;
  return name;
}

/** Reads fd 3: JSON lines of files, then one status line. Everything is checked again; the code could write here. */
export function parseChannel(text: string) {
  const files: { name: string; data: string }[] = [];
  const skipped: { name: string; reason: string }[] = [];
  let total = 0;
  let status: number | undefined;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let item: unknown;
    try {
      item = JSON.parse(line);
    } catch {
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    if ('status' in entry) {
      if (typeof entry.status === 'number') status = entry.status;
      if (Array.isArray(entry.skipped))
        for (const s of entry.skipped.slice(0, 20))
          if (s && typeof s.name === 'string' && typeof s.reason === 'string')
            skipped.push({ name: s.name.slice(0, 200), reason: s.reason === 'kind' ? 'kind' : 'limit' });
      continue;
    }
    const name = safeOutputName(entry.name);
    if (!name || typeof entry.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(entry.data)) {
      if (typeof entry.name === 'string') skipped.push({ name: entry.name.slice(0, 200), reason: 'kind' });
      continue;
    }
    if (files.some((file) => file.name === name)) continue;
    const bytes = Math.floor((entry.data.length * 3) / 4);
    if (
      files.length >= PYTHON_MAX_OUTPUT_FILES ||
      bytes > PYTHON_MAX_OUTPUT_FILE_BYTES ||
      total + bytes > PYTHON_MAX_OUTPUT_BYTES
    ) {
      skipped.push({ name, reason: 'limit' });
      continue;
    }
    total += bytes;
    files.push({ name, data: entry.data });
  }
  return { files, skipped, status };
}

type Runner = (
  launch: { command: string; args: string[]; env: Record<string, string>; unit?: string },
  code: string,
  timeoutMs: number,
) => Promise<{
  exitCode: number | null;
  timedOut: boolean;
  stdout: ReturnType<typeof collector>;
  stderr: ReturnType<typeof collector>;
  channel: string;
  channelOverflow: boolean;
}>;

/** Starts the sandbox, writes the code to stdin, and kills it (and its systemd scope) at the time limit. */
export const spawnRunner: Runner = (launch, code, timeoutMs) =>
  new Promise((done, fail) => {
    const child = spawn(launch.command, launch.args, {
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', ...launch.env },
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      detached: false,
    });
    const stdout = collector(STDOUT_KEEP * 4);
    const stderr = collector(STDERR_KEEP * 4);
    const channel: Buffer[] = [];
    let channelBytes = 0;
    let channelOverflow = false;
    let timedOut = false;
    const kill = () => {
      child.kill('SIGKILL');
      if (launch.unit)
        spawnSync(SYSTEMCTL, ['--user', 'kill', '-s', 'KILL', launch.unit], {
          env: { PATH: '/usr/bin:/bin', ...launch.env },
          timeout: 5_000,
        });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    child.stdout!.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr!.on('data', (chunk: Buffer) => stderr.push(chunk));
    const fd3 = child.stdio[3] as NodeJS.ReadableStream;
    fd3.on('data', (chunk: Buffer) => {
      channelBytes += chunk.length;
      if (channelBytes > CHANNEL_MAX) {
        channelOverflow = true;
        kill();
        return;
      }
      channel.push(chunk);
    });
    fd3.on('error', () => {});
    child.stdin!.on('error', () => {});
    child.stdin!.end(code);
    child.once('error', (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.once('close', (exitCode) => {
      clearTimeout(timer);
      done({
        exitCode,
        timedOut,
        stdout,
        stderr,
        channel: Buffer.concat(channel).toString('utf8'),
        channelOverflow,
      });
    });
  });

/** Runs one call in a new sandbox: the inputs go in a private temporary folder that is removed afterwards. */
export async function runPython(
  mode: Exclude<PythonSandboxMode, 'off'>,
  options: {
    home: string;
    limits: PythonLimits;
    code: string;
    files: { name: string; data: Buffer }[];
    timeoutMs?: number;
    runner?: Runner;
    runnerDir?: string;
  },
): Promise<PythonResult> {
  const base = await mkdtemp(join(tmpdir(), 'step-python-'));
  const inputDir = join(base, 'in');
  await mkdir(inputDir, { mode: 0o700 });
  const started = Date.now();
  try {
    for (const file of options.files)
      await writeFile(join(inputDir, file.name), file.data, { mode: 0o400, flag: 'wx' });
    const launch = pythonLaunch(mode, {
      home: options.home,
      inputDir,
      limits: options.limits,
      ...(options.runnerDir ? { runnerDir: options.runnerDir } : {}),
    });
    const ran = await (options.runner ?? spawnRunner)(
      launch,
      options.code,
      Math.min(options.timeoutMs ?? options.limits.timeoutMs, options.limits.timeoutMs),
    );
    const parsed =
      ran.timedOut || ran.channelOverflow
        ? { files: [], skipped: [], status: undefined }
        : parseChannel(ran.channel);
    const stdout = ran.stdout.text();
    const stderr = ran.stderr.text();
    return {
      exitCode: ran.timedOut ? null : (parsed.status ?? ran.exitCode),
      timedOut: ran.timedOut,
      durationMs: Date.now() - started,
      stdout: stdout.slice(0, STDOUT_KEEP),
      stderr: (ran.channelOverflow ? 'ไฟล์ผลลัพธ์ใหญ่เกินกำหนด\n' : '') + stderr.slice(-STDERR_KEEP),
      ...(ran.stdout.more || stdout.length > STDOUT_KEEP ? { stdoutTruncated: true } : {}),
      ...(ran.stderr.more || stderr.length > STDERR_KEEP ? { stderrTruncated: true } : {}),
      files: parsed.files,
      skipped: parsed.skipped,
    };
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

/**
 * Python source defining host_files_seen(): true when the sandbox can see the marker file or anything under /home other
 * than the folders it was given on purpose. The install folder is mounted at its real path, so an install under /home
 * (install.sh's default ~/step-python-sandbox) shows /home/<user>/step-python-sandbox and the folders on the way to it;
 * those are expected. Any other name under /home, or under a folder on the way, counts as a leak.
 */
export function isolationCheck(marker: string, allowed: string[]): string {
  const given = allowed
    .map((path) => resolve(path))
    .filter((path) => path === '/home' || path.startsWith('/home/'));
  return `
def host_files_seen():
    if os.path.exists(${JSON.stringify(marker)}):
        return True
    given = ${JSON.stringify(given)}
    def seen(folder):
        for entry in os.scandir(folder):
            path = entry.path
            if path in given:
                continue
            if entry.is_dir(follow_symlinks=False) and any(g.startswith(path + '/') for g in given):
                if seen(path):
                    return True
                continue
            return True
        return False
    return os.path.isdir('/home') and '/home' not in given and seen('/home')
`;
}

/**
 * One throwaway call before the tool is offered: it must start, see no network, no host files and no host processes,
 * and import the pinned libraries. Exit 3 = it started but leaks. The Thai font is reported, not required.
 */
export async function probePythonSandbox(
  mode: Exclude<PythonSandboxMode, 'off'>,
  home: string,
  limits: PythonLimits = DEFAULT_PYTHON_LIMITS,
  runnerDir?: string,
): Promise<{ ok: true; thaiFont: string | null } | { ok: false; detail: string }> {
  const { python } = pythonPaths(home);
  if (!existsSync(python)) return { ok: false, detail: `ไม่พบ ${python}` };
  if (!existsSync(BWRAP)) return { ok: false, detail: 'ไม่พบ /usr/bin/bwrap' };
  const base = mkdtempSync(join(tmpdir(), 'step-python-probe-'));
  const marker = join(base, 'other.txt');
  writeFileSync(marker, 'synthetic');
  const code = `
import os, socket, sys
${isolationCheck(marker, [home, ...pythonPaths(home).extra])}
leak = host_files_seen()
pids = [n for n in os.listdir('/proc') if n.isdigit()]
net = False
for host in (('1.1.1.1', 53), ('127.0.0.1', 8787)):
    s = socket.socket(); s.settimeout(1)
    try:
        s.connect(host); net = True
    except OSError:
        pass
    finally:
        s.close()
if leak or net or len(pids) > 8:
    sys.exit(3)
import numpy, pandas, matplotlib, openpyxl
from matplotlib import font_manager
names = {f.name for f in font_manager.fontManager.ttflist}
thai = next((n for n in matplotlib.rcParams['font.sans-serif'] if n in names and n != 'DejaVu Sans'), '')
print('THAI_FONT=' + thai)
`;
  try {
    const result = await runPython(mode, {
      home,
      limits: { ...limits, timeoutMs: 60_000 },
      code,
      files: [],
      ...(runnerDir ? { runnerDir } : {}),
    });
    if (result.exitCode === 0) {
      const font = /THAI_FONT=(.*)/.exec(result.stdout)?.[1]?.trim();
      return { ok: true, thaiFont: font || null };
    }
    if (result.exitCode === 3) return { ok: false, detail: 'PYTHON_SANDBOX_NOT_ISOLATED' };
    return {
      ok: false,
      detail: (result.timedOut ? 'timeout' : result.stderr || `exit ${result.exitCode}`).trim().slice(-300),
    };
  } catch (error) {
    return { ok: false, detail: (error as Error).message.slice(0, 300) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

/**
 * The Gateway's side of host call `python`: the conversation must have a run going, the administrators' switch must be
 * on, the person must be under the day's limit, and at most `maxRunning` calls run at a time on this machine (one
 * person at most two). The code and files are not written to the audit log; only that a call ran and how it ended.
 */
export class PythonSandbox {
  private running = 0;
  private perUser = new Map<string, number>();
  private waiting: (() => void)[] = [];
  private used = new Map<string, number>();

  constructor(
    private options: {
      mode: Exclude<PythonSandboxMode, 'off'>;
      home: string;
      limits: PythonLimits;
      maxRunning: number;
      runsPerDay: number;
      audit: Audit;
      activeRun: (ownerId: string, workspaceId: string, sessionId: string) => string | undefined;
      policyAllows: () => boolean;
      now?: () => number;
      runner?: Runner;
      runnerDir?: string;
      queueTimeoutMs?: number;
    },
  ) {}

  /** Whether runtimes are told the tool is there; each call is still checked in host(). */
  enabled() {
    return this.options.policyAllows();
  }

  async host(ownerId: string, workspaceId: string, params: unknown): Promise<PythonResult> {
    const call = PythonHostCall.safeParse(params);
    if (!call.success) throw new GatewayError('INVALID_PYTHON_INPUT');
    const runId = this.options.activeRun(ownerId, workspaceId, call.data.sessionId);
    const deny = (code: string): never => {
      this.options.audit({
        actor: ownerId,
        action: 'python.run',
        workspaceId,
        ...(runId ? { runId } : {}),
        outcome: 'denied',
        code,
      });
      throw new GatewayError(code);
    };
    if (!runId) deny('PYTHON_NOT_ALLOWED');
    if (!this.options.policyAllows()) deny('PYTHON_DISABLED');
    const files: { name: string; data: Buffer }[] = [];
    let total = 0;
    for (const file of call.data.files) {
      if (files.some((f) => f.name === file.name)) deny('INVALID_PYTHON_INPUT');
      const data = Buffer.from(file.data, 'base64');
      total += data.length;
      if (total > PYTHON_MAX_INPUT_BYTES) deny('PYTHON_INPUT_LIMIT');
      files.push({ name: file.name, data });
    }
    const day = `${bangkokDay(this.options.now?.() ?? Date.now())}:${ownerId}`;
    if ((this.used.get(day) ?? 0) >= this.options.runsPerDay) deny('PYTHON_QUOTA_EXCEEDED');
    await this.slot(ownerId).catch(() => deny('PYTHON_BUSY'));
    this.used.set(day, (this.used.get(day) ?? 0) + 1);
    for (const key of this.used.keys()) if (!key.startsWith(day.slice(0, 10))) this.used.delete(key);
    try {
      const result = await runPython(this.options.mode, {
        home: this.options.home,
        limits: this.options.limits,
        code: call.data.code,
        files,
        ...(call.data.timeoutSeconds ? { timeoutMs: call.data.timeoutSeconds * 1000 } : {}),
        ...(this.options.runner ? { runner: this.options.runner } : {}),
        ...(this.options.runnerDir ? { runnerDir: this.options.runnerDir } : {}),
      });
      this.options.audit({
        actor: ownerId,
        action: 'python.run',
        workspaceId,
        runId,
        outcome: result.timedOut ? 'timeout' : result.exitCode === 0 ? 'done' : 'failed',
      });
      return result;
    } catch (error) {
      this.options.audit({
        actor: ownerId,
        action: 'python.run',
        workspaceId,
        runId,
        outcome: 'failed',
        code: 'PYTHON_START_FAILED',
      });
      throw new GatewayError('PYTHON_START_FAILED');
    } finally {
      this.release(ownerId);
    }
  }

  private free(ownerId: string) {
    return this.running < this.options.maxRunning && (this.perUser.get(ownerId) ?? 0) < 2;
  }

  private slot(ownerId: string) {
    const take = () => {
      this.running++;
      this.perUser.set(ownerId, (this.perUser.get(ownerId) ?? 0) + 1);
    };
    if (this.free(ownerId)) return Promise.resolve(take());
    return new Promise<void>((done, fail) => {
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== wake);
        fail(new Error('PYTHON_BUSY'));
      }, this.options.queueTimeoutMs ?? 30_000);
      const wake = () => {
        if (!this.free(ownerId)) return;
        this.waiting = this.waiting.filter((w) => w !== wake);
        clearTimeout(timer);
        take();
        done();
      };
      this.waiting.push(wake);
    });
  }

  private release(ownerId: string) {
    this.running--;
    const left = (this.perUser.get(ownerId) ?? 1) - 1;
    if (left > 0) this.perUser.set(ownerId, left);
    else this.perUser.delete(ownerId);
    for (const wake of [...this.waiting]) wake();
  }
}
