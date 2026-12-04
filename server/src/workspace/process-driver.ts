// Development driver: optionally runs the synthetic trial inside Linux namespaces with restricted mounts.
// The default is unsandboxed for CLI tests; the gateway opts into the sandbox and never falls back.
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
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
    // The organization's search front, only when it is a loopback address (docs/web-search.md).
    ...(localSearchUrl(process.env.STEP_WEB_SEARCH_URL)
      ? { STEP_WEB_SEARCH_URL: localSearchUrl(process.env.STEP_WEB_SEARCH_URL)! }
      : {}),
    ...(localSearchUrl(process.env.STEP_BROWSER_URL)
      ? { STEP_BROWSER_URL: localSearchUrl(process.env.STEP_BROWSER_URL)! }
      : {}),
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

/** Namespace mounts for the synthetic-only sandbox. Missing prerequisites fail closed. */
export function isolatedRuntimeArgs(spec: RuntimeSpec): string[] {
  const appRoot = resolve(import.meta.dirname, '../../..');
  const nodeDir = dirname(process.execPath);
  const binds = [
    '/usr',
    '/lib',
    '/lib64',
    '/bin',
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
    '--unshare-user',
    '--disable-userns',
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

export function processDriver({ startTimeoutMs = 30_000, isolated = false } = {}): RuntimeDriver {
  return {
    async start(spec) {
      const child = fork(ENTRY, [], {
        cwd: spec.filesDir,
        env: { ...runtimeEnv(spec), ...(isolated ? { STEP_SYNTHETIC_PROVIDER: '1' } : {}) },
        ...(isolated ? { execPath: '/usr/bin/bwrap' } : {}),
        execArgv: [...(isolated ? isolatedRuntimeArgs(spec) : []), '--import', TSX, '--import', REGISTER],
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        serialization: 'json',
      });
      await ready(child, startTimeoutMs);
      let nonce = 0;
      const exited = new Promise<number | null>((done) => child.once('exit', (code) => done(code)));
      const request = (method: string, params: unknown, timeoutMs?: number) =>
        new Promise<unknown>((done, fail) => {
          const id = ++nonce;
          if (!child.connected) return fail(new WorkspaceError('RUNTIME_NOT_RUNNING'));
          const timer = timeoutMs
            ? setTimeout(() => finish(new Error('RUNTIME_CALL_TIMEOUT')), timeoutMs)
            : undefined;
          const onMessage = (message: RuntimeReply) => {
            if (message.type !== 'result' || message.nonce !== id) return;
            if (message.ok) finish(undefined, message.result);
            else finish(Object.assign(new Error(message.code), { code: message.code }));
          };
          const onExit = () => finish(new WorkspaceError('RUNTIME_EXITED'));
          const finish = (error?: Error, result?: unknown) => {
            clearTimeout(timer);
            child.off('message', onMessage);
            child.off('exit', onExit);
            if (error) fail(error);
            else done(result);
          };
          child.on('message', onMessage);
          child.once('exit', onExit);
          child.send({ type: 'call', nonce: id, method, params } satisfies RuntimeRequest);
        });
      const eventListeners = new Set<(event: RuntimeEvent) => void>();
      let host: HostHandler | undefined;
      child.on('message', (message: RuntimeReply) => {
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
