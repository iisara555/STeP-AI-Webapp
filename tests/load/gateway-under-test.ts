// The Gateway under load, in its own process so the load generator never shares its event loop. It is wired like
// server/src/gateway/main.ts (session cookies, invite list, run/quota/session stores on disk, file/memory/profile
// stores, audit file, runtime queue and idle policy, the same OS sandbox) with two differences: sign-in accepts only
// the synthetic credentials `load-<n>` (no Google), and AI goes to the loopback stub named by the parent.
//
// Started by tests/load/run.ts with fork(); it reports { url } once listening, then a resource sample every second.
import { mkdir, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import type { Authenticator } from '../../server/src/gateway/auth.ts';
import { fileAudit } from '../../server/src/gateway/audit.ts';
import { FileStore } from '../../server/src/gateway/files.ts';
import { createGateway } from '../../server/src/gateway/http.ts';
import { fileInvites } from '../../server/src/gateway/invites.ts';
import { MemoryStore } from '../../server/src/gateway/memories.ts';
import { PersonalSkillStore } from '../../server/src/gateway/personal-skills.ts';
import { Presence } from '../../server/src/gateway/presence.ts';
import { ProfileStore } from '../../server/src/gateway/profiles.ts';
import { QuotaStore } from '../../server/src/gateway/quota-store.ts';
import { RunStore } from '../../server/src/gateway/run-store.ts';
import { DEFAULT_QUOTAS, RunService } from '../../server/src/gateway/runs.ts';
import { SessionStore } from '../../server/src/gateway/sessions.ts';
import { skillLibrary } from '../../server/src/gateway/skills.ts';
import { RuntimeManager } from '../../server/src/workspace/manager.ts';
import {
  processDriver,
  type RuntimeLimits,
  type RuntimeSandbox,
} from '../../server/src/workspace/process-driver.ts';

export type GatewayConfig = {
  dataRoot: string;
  aiBaseUrl: string;
  origin: string;
  users: number;
  maxRunning: number;
  queueTimeoutMs: number;
  maxQueued: number;
  idleMs: number;
  /** Share (percent) of runtime slots below which opening the app starts the first Workspace; 0 = off. */
  prewarmPercent?: number;
  sandbox: RuntimeSandbox;
  limits: RuntimeLimits;
  activeRunsPerUser: number;
};

export type GatewaySample = {
  at: number;
  rss: number;
  heapUsed: number;
  /** CPU time of the Gateway process itself since the last sample, as a share of one core (100 = one full core). */
  cpuPercent: number;
  loopP50Ms: number;
  loopP99Ms: number;
  loopMaxMs: number;
  runtimes: { running: number; starting: number; busy: number; queued: number; max: number };
  runs: { active: number };
};

const config = JSON.parse(process.env.STEP_LOAD_GATEWAY_CONFIG ?? '{}') as GatewayConfig;
const { dataRoot } = config;
await mkdir(dataRoot, { recursive: true, mode: 0o700 });
const invitesFile = join(dataRoot, 'invites.txt');
await writeFile(
  invitesFile,
  Array.from({ length: config.users }, (_, i) => `load-${i + 1}@load-test.invalid\n`).join(''),
  { mode: 0o600 },
);
const invites = fileInvites(invitesFile, new Set(['load-test.invalid']));
const invited = () => invites.list();

const quotaStore = new QuotaStore(join(dataRoot, 'gateway-quotas.sqlite'));
const runStore = new RunStore(join(dataRoot, 'gateway-runs.sqlite'));
const sessionStore = new SessionStore(join(dataRoot, 'gateway-sessions.sqlite'));
const manager = new RuntimeManager({
  dataRoot,
  driver: processDriver({ sandbox: config.sandbox, limits: config.limits }),
  maxRunning: config.maxRunning,
  queueTimeoutMs: config.queueTimeoutMs,
  maxQueued: config.maxQueued,
  idleMs: config.idleMs,
  prewarmShare: (config.prewarmPercent ?? 80) / 100,
  grant: () => ({
    baseUrl: config.aiBaseUrl,
    model: 'load-test-stub',
    token: 'synthetic',
    contextWindow: 128_000,
  }),
});
const audit = fileAudit(dataRoot);
const quotas = { ...DEFAULT_QUOTAS, activeRunsPerUser: config.activeRunsPerUser, runsPerUserPerDay: 100_000 };
const runs = new RunService(manager, audit, quotas, Date.now, quotaStore, undefined, runStore);

// Synthetic accounts only: the credential "load-<n>" is user load-<n>, invited by the list above. Nothing else.
const authenticate: Authenticator = async (header) => {
  const id = /^Bearer (load-\d{1,5})$/.exec(header ?? '')?.[1];
  if (!id) return null;
  const email = `${id}@load-test.invalid`;
  return (await invited()).has(email) ? { userId: id, email, admin: false } : null;
};

const server = createGateway({
  externalActionJournal: runStore,
  manager,
  runs,
  audit,
  auditRoot: dataRoot,
  quotas,
  origin: config.origin,
  skills: skillLibrary(),
  personalSkills: new PersonalSkillStore(dataRoot),
  memories: new MemoryStore(dataRoot),
  profiles: new ProfileStore(dataRoot),
  files: new FileStore(manager),
  authenticate,
  sessions: { store: sessionStore, invited, secure: false },
  accounts: quotaStore,
  presence: new Presence(),
  invites,
});
const sweep = setInterval(() => void manager.sweepIdle().catch(() => {}), 60_000);

const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();
let lastCpu = process.cpuUsage();
let lastAt = Date.now();
const reporter = setInterval(() => {
  const cpu = process.cpuUsage();
  const now = Date.now();
  const used = cpu.user - lastCpu.user + (cpu.system - lastCpu.system);
  const sample: GatewaySample = {
    at: now,
    rss: process.memoryUsage().rss,
    heapUsed: process.memoryUsage().heapUsed,
    cpuPercent: Math.round((used / 1000 / Math.max(1, now - lastAt)) * 1000) / 10,
    loopP50Ms: Math.round(loop.percentile(50) / 1e4) / 100,
    loopP99Ms: Math.round(loop.percentile(99) / 1e4) / 100,
    loopMaxMs: Math.round(loop.max / 1e4) / 100,
    runtimes: manager.stats(),
    runs: { active: runs.stats().active },
  };
  lastCpu = cpu;
  lastAt = now;
  loop.reset();
  process.send?.({ type: 'sample', sample });
}, 1000);

/** Kills one of this Gateway's own runtime processes hard, as a crash would. Never touches other processes. */
function crashOneRuntime() {
  const children = (pid: number): number[] => {
    try {
      return execFileSync('ps', ['-o', 'pid=', '--ppid', String(pid)], { encoding: 'utf8' })
        .split('\n')
        .map((line) => Number(line.trim()))
        .filter((n) => n > 0);
    } catch {
      return [];
    }
  };
  const direct = children(process.pid).filter((pid) => {
    try {
      return !execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).includes(' ps ');
    } catch {
      return false;
    }
  });
  if (!direct.length) return false;
  const target = direct[Math.floor(Math.random() * direct.length)]!;
  const tree = [target];
  for (let i = 0; i < tree.length; i++) tree.push(...children(tree[i]!));
  for (const pid of tree.reverse()) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  return true;
}

process.on('message', (message: { type: string }) => {
  if (message.type === 'crash-runtime') process.send?.({ type: 'crashed', ok: crashOneRuntime() });
  if (message.type === 'stop') void shutdown();
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(reporter);
  clearInterval(sweep);
  server.closeAllConnections();
  server.close();
  await manager.shutdown().catch(() => {});
  sessionStore.close();
  quotaStore.close();
  runStore.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
process.on('disconnect', () => void shutdown());

server.listen(0, '127.0.0.1', () => {
  process.send?.({ type: 'ready', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
});
