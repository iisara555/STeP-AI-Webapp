// One Workspace = one Node process. Unsandboxed by default for CLI tests. `isolated` runs the synthetic trial with no
// network; `sandbox` runs the real runtime inside Bubblewrap (own mount, PID, IPC, user namespaces) and, with
// 'systemd', inside its own systemd scope with memory, CPU and task limits. A sandbox that cannot start fails closed.
import { fork, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import {
  WorkspaceError,
  type HostHandler,
  type RuntimeCalls,
  type RuntimeDriver,
  type RuntimeEvent,
  type RuntimeHealth,
  type RuntimeSpec,
} from './contract.ts';
import { localSearchUrl } from '../web-search/local-url.ts';

const ENTRY = fileURLToPath(new URL('./runtime-main.ts', import.meta.url));
const TSX = import.meta.resolve('tsx');
// The engine's providers.ts imports the Copilot SDK statically; register.mjs stands in for it (see ../register.mjs).
const REGISTER = new URL('../register.mjs', import.meta.url).href;

/**
 * Only what a runtime needs to find itself. Provider keys, Supabase secrets and the manager's own environment are
 * never inherited; a runtime receives short-lived, scoped tokens from the Gateway instead (ADR 0001 §2).
 */
export function runtimeEnv(spec: RuntimeSpec): Record<string, string> {
  return {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    NODE_ENV: 'production',
    STEP_WORKSPACE_ID: spec.workspaceId,
    STEP_WORKSPACE_DIR: spec.dir,
    ...(spec.knowledgeDir ? { STEP_KNOWLEDGE_DIR: spec.knowledgeDir } : {}),
    ...(process.env.STEP_ORG_EMAIL_DOMAINS
      ? { STEP_ORG_EMAIL_DOMAINS: process.env.STEP_ORG_EMAIL_DOMAINS }
      : {}),
    // The one switch an operator sets on the Gateway that the runtime must see: 0 turns the Workspace tool loop off.
    ...(process.env.STEP_WORKSPACE_TOOLS === '0' ? { STEP_WORKSPACE_TOOLS: '0' } : {}),
    // 0 stops the Skill selection's "which work do you mean" question (engine.ts serverPolicy).
    ...(process.env.STEP_CHAT_CLARIFICATION === '0' ? { STEP_CHAT_CLARIFICATION: '0' } : {}),
    // The organization's search front, only when it is a loopback address (docs/web-search.md).
    ...(localSearchUrl(process.env.STEP_WEB_SEARCH_URL)
      ? { STEP_WEB_SEARCH_URL: localSearchUrl(process.env.STEP_WEB_SEARCH_URL)! }
      : {}),
    ...(localSearchUrl(process.env.STEP_BROWSER_URL)
      ? { STEP_BROWSER_URL: localSearchUrl(process.env.STEP_BROWSER_URL)! }
      : {}),
    // ffmpeg and the Thai font for media_create videos (workspace/slideshow.ts); unset = the system ones.
    ...Object.fromEntries(
      (['STEP_FFMPEG', 'STEP_MEDIA_FONT_DIR', 'STEP_MEDIA_FONT'] as const)
        .filter((key) => process.env[key] !== undefined)
        .map((key) => [key, process.env[key]!]),
    ),
    // Which web hosts the AI may open (web-scope.ts); unset keeps the built-in organization defaults.
    ...Object.fromEntries(
      (['STEP_WEB_BLOCK_DOMAINS', 'STEP_WEB_BLOCK_RANGES', 'STEP_WEB_ALLOW_HOSTS'] as const)
        .filter((key) => process.env[key] !== undefined)
        .map((key) => [key, process.env[key]!]),
    ),
  };
}

/** The private channel between Manager and runtime: one request, one reply with the same nonce. */
export type RuntimeRequest =
  | { type: 'call'; nonce: number; method: string; params: unknown }
  /** The Manager's answer to the runtime's own request (`host` below). */
  | { type: 'response'; nonce: number; ok: true; result: unknown }
  | { type: 'response'; nonce: number; ok: false; code: string };
export type RuntimeReply =
  | { type: 'ready' }
  | { type: 'event'; event: RuntimeEvent }
  | { type: 'result'; nonce: number; ok: true; result: unknown }
  | { type: 'result'; nonce: number; ok: false; code: string }
  /** A request the runtime makes of the Manager during a run (HostCalls in contract.ts). */
  | { type: 'host'; nonce: number; method: string; params: unknown };

const BWRAP = '/usr/bin/bwrap';
const SYSTEMD_RUN = '/usr/bin/systemd-run';
/** Only what systemd-run needs to reach the user's service manager; Bubblewrap removes them before the runtime. */
const SYSTEMD_ENV = ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'] as const;

/** none = a plain child process (development); bwrap = namespaces only; systemd = namespaces + a limited scope. */
export type RuntimeSandbox = 'none' | 'bwrap' | 'systemd';
export type RuntimeLimits = {
  /** systemd MemoryMax, e.g. 1G. The runtime is killed alone when it goes past it; swap is off. */
  memoryMax: string;
  /** systemd CPUQuota, e.g. 200% = two cores. */
  cpuQuota: string;
  tasksMax: number;
};
export const DEFAULT_RUNTIME_LIMITS: RuntimeLimits = { memoryMax: '1G', cpuQuota: '200%', tasksMax: 256 };

/** STEP_RUNTIME_SANDBOX and STEP_RUNTIME_* as the Gateway reads them; anything malformed is refused, not guessed. */
export function runtimeSandboxConfig(env: Record<string, string | undefined>) {
  const sandbox = (env.STEP_RUNTIME_SANDBOX || 'none').trim();
  if (sandbox !== 'none' && sandbox !== 'bwrap' && sandbox !== 'systemd')
    throw new Error('STEP_RUNTIME_SANDBOX ต้องเป็น none, bwrap หรือ systemd');
  // Explicit production contract: never silently start an unsandboxed workspace.
  const required = env.STEP_REQUIRE_RUNTIME_SANDBOX;
  if (required !== undefined && required !== '0' && required !== '1')
    throw new Error('STEP_REQUIRE_RUNTIME_SANDBOX ต้องเป็น 0 หรือ 1');
  if (required === '1' && sandbox !== 'systemd') throw new Error('PRODUCTION_RUNTIME_SANDBOX_REQUIRED');
  const memoryMax = (env.STEP_RUNTIME_MEMORY_MAX || DEFAULT_RUNTIME_LIMITS.memoryMax).trim();
  const cpuQuota = (env.STEP_RUNTIME_CPU_QUOTA || DEFAULT_RUNTIME_LIMITS.cpuQuota).trim();
  const tasksMax = Number(env.STEP_RUNTIME_TASKS_MAX || DEFAULT_RUNTIME_LIMITS.tasksMax);
  if (!/^[1-9][0-9]{0,5}[KMG]?$/.test(memoryMax))
    throw new Error('STEP_RUNTIME_MEMORY_MAX เช่น 1G หรือ 768M');
  if (!/^[1-9][0-9]{0,4}%$/.test(cpuQuota)) throw new Error('STEP_RUNTIME_CPU_QUOTA เช่น 200%');
  if (!Number.isSafeInteger(tasksMax) || tasksMax < 32 || tasksMax > 4096)
    throw new Error('STEP_RUNTIME_TASKS_MAX ต้องอยู่ระหว่าง 32 ถึง 4096');
  return { sandbox: sandbox as RuntimeSandbox, limits: { memoryMax, cpuQuota, tasksMax } };
}

const NETWORK_RO_BINDS = ['/etc/resolv.conf', '/etc/hosts', '/etc/nsswitch.conf', '/etc/ssl/certs'] as const;

/**
 * Bubblewrap mounts for one runtime: system and app code read-only, its own Workspace folder writable, nothing else
 * of the data root, no /home. Its own PID namespace hides the Gateway, so /proc/<gateway>/environ is out of reach.
 * `shareNet` keeps the host network, which the real runtime needs for the loopback AI gateway and search front;
 * without it the runtime has no network at all (synthetic trial).
 */
export function isolatedRuntimeArgs(spec: RuntimeSpec, { shareNet = false } = {}): string[] {
  const appRoot = resolve(import.meta.dirname, '../../..');
  const nodeDir = dirname(process.execPath);
  const binds = [
    '/usr',
    '/lib',
    ...(existsSync('/lib64') ? ['/lib64'] : []),
    '/bin',
    ...(shareNet ? NETWORK_RO_BINDS.filter((path) => existsSync(path)) : []),
    nodeDir,
    resolve(appRoot, 'node_modules'),
    resolve(appRoot, 'server/src'),
    resolve(appRoot, 'server/package.json'),
    resolve(appRoot, 'package.json'),
    resolve(appRoot, 'harness'),
    ...(spec.knowledgeDir && existsSync(spec.knowledgeDir) ? [spec.knowledgeDir] : []),
  ];
  return [
    '--unshare-all',
    ...(shareNet ? ['--share-net'] : []),
    '--unshare-user',
    '--disable-userns',
    ...SYSTEMD_ENV.flatMap((name) => ['--unsetenv', name]),
    '--die-with-parent',
    '--new-session',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    ...binds.flatMap((path) => ['--ro-bind', path, path]),
    '--bind',
    spec.dir,
    spec.dir,
    '--chdir',
    spec.filesDir,
    '--',
    process.execPath,
  ];
}

/** A transient scope per runtime, so one runaway Workspace is killed alone instead of the whole Gateway. */
export function systemdScopeArgs(spec: Pick<RuntimeSpec, 'workspaceId'>, limits: RuntimeLimits): string[] {
  const name = spec.workspaceId.replace(/[^A-Za-z0-9_]/g, '').slice(0, 24) || 'runtime';
  return [
    '--user',
    '--scope',
    '--quiet',
    '--collect',
    `--unit=step-runtime-${name}-${randomUUID().slice(0, 8)}`,
    '-p',
    `MemoryMax=${limits.memoryMax}`,
    '-p',
    'MemorySwapMax=0',
    '-p',
    `CPUQuota=${limits.cpuQuota}`,
    '-p',
    `TasksMax=${limits.tasksMax}`,
    '--',
    BWRAP,
  ];
}

/** How to launch the runtime's Node: the program to run and the arguments that come before Node's own. */
export function runtimeLauncher(
  spec: RuntimeSpec,
  sandbox: RuntimeSandbox,
  limits: RuntimeLimits = DEFAULT_RUNTIME_LIMITS,
): { execPath?: string; args: string[]; env: Record<string, string> } {
  if (sandbox === 'none') return { args: [], env: {} };
  const bwrap = isolatedRuntimeArgs(spec, { shareNet: true });
  if (sandbox === 'bwrap') return { execPath: BWRAP, args: bwrap, env: {} };
  const env: Record<string, string> = {};
  for (const name of SYSTEMD_ENV) if (process.env[name]) env[name] = process.env[name]!;
  return { execPath: SYSTEMD_RUN, args: [...systemdScopeArgs(spec, limits), ...bwrap], env };
}

/**
 * Starts a throwaway sandbox once, before the Gateway accepts requests: a sandbox that is asked for and cannot start
 * stops the Gateway instead of running Workspaces unprotected. Also checks the Gateway itself is out of sight.
 */
export function probeRuntimeSandbox(
  sandbox: RuntimeSandbox,
  limits: RuntimeLimits = DEFAULT_RUNTIME_LIMITS,
): { ok: true } | { ok: false; detail: string } {
  if (sandbox === 'none') return { ok: true };
  // The probe's own folder is bound; a marker next to it stands for another user's Workspace and must stay unseen.
  const base = mkdtempSync(join(tmpdir(), 'step-sandbox-probe-'));
  const dir = join(base, 'ws');
  const marker = join(base, 'other.txt');
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(marker, 'synthetic');
  const spec: RuntimeSpec = { workspaceId: 'ws_probe', ownerId: 'probe', dir, filesDir: dir };
  try {
    const launch = runtimeLauncher(spec, sandbox, limits);
    // Exit 3 = the sandbox started but leaks: another folder is visible, or so are the host's processes.
    const script = `const fs=require('node:fs');const pids=fs.readdirSync('/proc').filter(n=>/^[0-9]+$/.test(n)).length;process.exit(fs.existsSync(${JSON.stringify(marker)})||pids>8?3:0)`;
    const result = spawnSync(launch.execPath!, [...launch.args, '-e', script], {
      cwd: dir,
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', ...launch.env },
      encoding: 'utf8',
      timeout: 20_000,
    });
    if (result.status === 0) return { ok: true };
    if (result.status === 3) return { ok: false, detail: 'SANDBOX_NOT_ISOLATED' };
    return {
      ok: false,
      detail: (result.error?.message || result.stderr || `exit ${result.status}`).trim().slice(0, 300),
    };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

export function processDriver({
  startTimeoutMs = 30_000,
  isolated = false,
  sandbox = 'none' as RuntimeSandbox,
  limits = DEFAULT_RUNTIME_LIMITS,
} = {}): RuntimeDriver {
  return {
    async start(spec) {
      // `isolated` (synthetic trial, no network) wins over `sandbox` (real runtime, host network).
      const launch = isolated
        ? { execPath: BWRAP, args: isolatedRuntimeArgs(spec), env: { STEP_SYNTHETIC_PROVIDER: '1' } }
        : runtimeLauncher(spec, sandbox, limits);
      const child = fork(ENTRY, [], {
        cwd: spec.filesDir,
        env: { ...runtimeEnv(spec), ...launch.env },
        ...(launch.execPath ? { execPath: launch.execPath } : {}),
        execArgv: [...launch.args, '--import', TSX, '--import', REGISTER],
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        serialization: 'json',
      });
      await ready(child, startTimeoutMs);
      let nonce = 0;
      const pending = new Map<number, (error?: Error, result?: unknown) => void>();
      const exited = new Promise<number | null>((done) => child.once('exit', (code) => done(code)));
      void exited.then(() => {
        for (const [id, finish] of pending) {
          pending.delete(id);
          finish(new WorkspaceError('RUNTIME_EXITED'));
        }
      });
      const request = (method: string, params: unknown, timeoutMs?: number) =>
        new Promise<unknown>((done, fail) => {
          if (!child.connected || child.exitCode !== null || child.signalCode !== null)
            return fail(new WorkspaceError('RUNTIME_NOT_RUNNING'));
          const id = ++nonce;
          let settled = false;
          const timer = timeoutMs
            ? setTimeout(() => finish(new Error('RUNTIME_CALL_TIMEOUT')), timeoutMs)
            : undefined;
          const finish = (error?: Error, result?: unknown) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            pending.delete(id);
            if (error) fail(error);
            else done(result);
          };
          pending.set(id, finish);
          try {
            child.send({ type: 'call', nonce: id, method, params } satisfies RuntimeRequest, (error) => {
              if (error) finish(new WorkspaceError('RUNTIME_NOT_RUNNING'));
            });
          } catch {
            finish(new WorkspaceError('RUNTIME_NOT_RUNNING'));
          }
        });
      const eventListeners = new Set<(event: RuntimeEvent) => void>();
      let host: HostHandler | undefined;
      child.on('message', (message: RuntimeReply) => {
        if (message.type === 'result') {
          const finish = pending.get(message.nonce);
          if (!finish) return;
          if (message.ok) finish(undefined, message.result);
          else finish(Object.assign(new Error(message.code), { code: message.code }));
          return;
        }
        if (message.type === 'event') for (const listener of eventListeners) listener(message.event);
        if (message.type !== 'host' || !Number.isSafeInteger(message.nonce)) return;
        const answer = (reply: RuntimeRequest) => child.connected && child.send(reply);
        void (
          host ? host(message.method, message.params) : Promise.reject(new Error('TOOL_UNAVAILABLE'))
        ).then(
          (result) => answer({ type: 'response', nonce: message.nonce, ok: true, result }),
          (error) => {
            // Only a code goes back, as on the other direction.
            const code = String((error as { code?: unknown })?.code ?? (error as Error)?.message ?? '');
            answer({
              type: 'response',
              nonce: message.nonce,
              ok: false,
              code: /^[A-Z][A-Z0-9_]{2,63}$/.test(code) ? code : 'RUNTIME_CALL_FAILED',
            });
          },
        );
      });
      return {
        pid: child.pid,
        onExit: (listener) => void exited.then(listener),
        onEvent: (listener) => void eventListeners.add(listener),
        serve: (handler) => void (host = handler),
        health: (timeoutMs = 2_000) =>
          (request('health', {}, timeoutMs) as Promise<RuntimeHealth>).catch(() => ({
            ok: false,
            workspaceId: spec.workspaceId,
          })),
        call: <M extends keyof RuntimeCalls>(method: M, params: RuntimeCalls[M]['params']) =>
          request(method, params) as Promise<RuntimeCalls[M]['result']>,
        async stop() {
          if (child.exitCode !== null || child.signalCode !== null) return;
          const kill = setTimeout(() => child.kill('SIGKILL'), 5_000);
          if (child.connected) child.disconnect();
          else child.kill('SIGTERM');
          await exited;
          clearTimeout(kill);
        },
      };
    },
  };
}

function ready(child: ChildProcess, timeoutMs: number) {
  return new Promise<void>((done, fail) => {
    const failed = () => {
      cleanup();
      child.kill('SIGKILL');
      fail(new WorkspaceError('RUNTIME_START_FAILED'));
    };
    const timer = setTimeout(failed, timeoutMs);
    const onMessage = (message: RuntimeReply) => {
      if (message.type !== 'ready') return;
      cleanup();
      done();
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', failed);
      child.off('error', failed);
    };
    child.on('message', onMessage);
    child.once('exit', failed);
    child.once('error', failed);
  });
}
