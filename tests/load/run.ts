// Load test for STeP AI Webapp's Cloud Workspace Gateway (docs/performance/LOAD_TEST_REPORT.md).
//
// It starts its own Gateway (tests/load/gateway-under-test.ts) on a loopback port with a throwaway data folder,
// synthetic accounts `load-<n>` and a loopback AI stub, so no AI credit is spent and no real person's data is touched.
// Workspace runtimes are the real Desktop engine (harness pin) under the same OS sandbox as production.
// Each synthetic employee signs in with a session cookie and does what people do: open the app, start conversations,
// stream answers, switch conversations, read history, upload/download files, cancel, refresh mid-answer and resume,
// open a second tab, sign out and in. It also double-submits on purpose and probes other people's Workspaces to
// prove they are refused.
//
//   npm run load -- --profile office --sandbox systemd --max-running 50
//   npm run load -- --profile spike --time-scale 0.1          # a 1-minute rehearsal of the 10-minute spike
//   npm run load -- --phases 5:60 --faults 429:0.1,5xx:0.05,cut:0.05,slow:0.05 --crash-every 45
//
// Stops early on the stop file, Ctrl+C, low memory, a high error rate, or a failing --watch-url (production health).
import { execFileSync, fork } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  probeRuntimeSandbox,
  runtimeSandboxConfig,
  type RuntimeSandbox,
} from '../../server/src/workspace/process-driver.ts';
import { aiStub, NO_FAULTS, type StubFaults } from './ai-stub.ts';
import { LoadClient, type Timing } from './client.ts';
import type { GatewayConfig, GatewaySample } from './gateway-under-test.ts';
import { parsePhases, PROFILES, type Phase } from './profiles.ts';
import { writeReport, type Summary } from './report.ts';

const { values: opt } = parseArgs({
  options: {
    profile: { type: 'string', default: 'light' },
    phases: { type: 'string' },
    'time-scale': { type: 'string', default: '1' },
    'max-running': { type: 'string', default: '50' },
    'queue-seconds': { type: 'string', default: '30' },
    'max-queued': { type: 'string', default: '64' },
    'idle-minutes': { type: 'string', default: '30' },
    // As production (STEP_RUNTIME_PREWARM_PERCENT): opening the app starts the first Workspace below this share.
    'prewarm-percent': { type: 'string', default: '80' },
    'active-runs-per-user': { type: 'string', default: '2' },
    sandbox: { type: 'string', default: 'systemd' },
    'memory-max': { type: 'string' },
    tokens: { type: 'string' },
    'tokens-per-second': { type: 'string' },
    'first-token-seconds': { type: 'string', default: '1.5' },
    'think-seconds': { type: 'string' },
    faults: { type: 'string', default: '' },
    'crash-every': { type: 'string', default: '0' },
    'min-free-gb': { type: 'string', default: '6' },
    'abort-error-rate': { type: 'string', default: '0.5' },
    'watch-url': { type: 'string' },
    'stop-file': { type: 'string', default: join(tmpdir(), 'step-load-test.stop') },
    out: { type: 'string', default: 'load-results' },
    // web: the requests the web app itself makes around each message (session read, list refresh, status polling
    // beside the stream); web-v1: the same before status reads were reused. lean: only the message and its stream.
    client: { type: 'string', default: 'web' },
  },
});

const num = (name: keyof typeof opt, fallback?: number) => {
  const raw = opt[name] ?? fallback;
  const value = Number(raw);
  if (raw === undefined || !Number.isFinite(value) || value < 0) throw new Error(`--${name} ต้องเป็นตัวเลข`);
  return value;
};
const profile = opt.phases
  ? { name: 'custom', description: opt.phases, phases: parsePhases(opt.phases) }
  : PROFILES[String(opt.profile)];
if (!profile) throw new Error(`--profile ต้องเป็นหนึ่งใน ${Object.keys(PROFILES).join(', ')}`);
const timeScale = num('time-scale');
const phases: Phase[] = profile.phases.map((p) => ({
  users: p.users,
  seconds: Math.max(10, p.seconds * timeScale),
}));
const tokens = Math.round(num('tokens', 'tokens' in profile ? (profile.tokens ?? 400) : 400));
const tokensPerSecond = num(
  'tokens-per-second',
  'tokensPerSecond' in profile ? (profile.tokensPerSecond ?? 60) : 60,
);
const thinkMs = num('think-seconds', 'thinkSeconds' in profile ? (profile.thinkSeconds ?? 30) : 30) * 1000;
const faults: StubFaults = { ...NO_FAULTS };
for (const part of String(opt.faults).split(',').filter(Boolean)) {
  const [kind, rate, extra] = part.split(':');
  const value = Number(rate);
  if (!(value >= 0 && value <= 1)) throw new Error(`--faults เช่น 429:0.05,5xx:0.05,cut:0.05,slow:0.05:20`);
  if (kind === '429') faults.rate429 = value;
  else if (kind === '5xx') faults.rate5xx = value;
  else if (kind === 'cut') faults.rateCut = value;
  else if (kind === 'slow') {
    faults.rateSlow = value;
    faults.slowSeconds = Number(extra ?? 20);
  } else throw new Error(`--faults ไม่รู้จัก ${kind}`);
}
const crashEveryMs = num('crash-every') * 1000;
const minFreeBytes = num('min-free-gb') * 2 ** 30;
const abortErrorRate = num('abort-error-rate');
const stopFile = String(opt['stop-file']);
const outDir = resolve(String(opt.out));
const { sandbox, limits } = runtimeSandboxConfig({
  STEP_RUNTIME_SANDBOX: opt.sandbox,
  ...(opt['memory-max'] ? { STEP_RUNTIME_MEMORY_MAX: opt['memory-max'] } : {}),
});
const expectedAnswerMs = num('first-token-seconds') * 1000 + (tokens / Math.max(1, tokensPerSecond)) * 1000;
const ORIGIN = 'http://load-test.invalid';
if (!['web', 'web-v1', 'lean'].includes(String(opt.client)))
  throw new Error('--client is web, web-v1 or lean');
const webClient = opt.client !== 'lean';
/** web: a run's status read is reused for 6 s while its event stream is live (web/src/gateway.ts); web-v1: before. */
const statusReuseMs = opt.client === 'web' ? 6000 : 0;

let stopReason: string | undefined;
const stop = (reason: string) => {
  if (!stopReason) console.log(`stopping: ${reason}`);
  stopReason ??= reason;
};
process.on('SIGINT', () => stop('Ctrl+C'));
process.on('SIGTERM', () => stop('SIGTERM'));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)]!;

// ---------------------------------------------------------------------------------------------------------------
// What is measured.

/** Every API call (not streams). */
const timings: (Timing & { phase: number })[] = [];
type RunOutcome = {
  phase: number;
  at: number;
  kind: 'chat' | 'refresh' | 'cancel' | 'duplicate' | 'two-tabs';
  accepted: boolean;
  status?: string;
  code?: string;
  /** POST sent → first answer text on the stream. */
  ttftMs?: number;
  /** POST sent → finished event. */
  totalMs?: number;
  /** Longest pause between two pieces of answer text. */
  maxGapMs?: number;
  /** The text the stream delivered equals the finished answer. */
  streamComplete?: boolean;
  /** An accepted run that never reached a final state, or vanished. */
  lost?: boolean;
  /** Still running when the stream wait ran out, then ended while the status was read on (POST sent → end, ms). */
  lateMs?: number;
  /** More than one run accepted for one double-submitted message. */
  duplicate?: boolean;
};
const runs: RunOutcome[] = [];
/** Time for the app's opening requests to all answer (what a person waits for after sign-in or a reload). */
const appOpens: { phase: number; ms: number; at: number }[] = [];
const correctness = {
  isolationProbes: 0,
  isolationLeaks: 0,
  downloadsVerified: 0,
  downloadMismatches: 0,
  historyChecks: 0,
  historyMissingAnswer: 0,
  crashesInjected: 0,
  expiredSessionChecks: 0,
  expiredSessionAccepted: 0,
  /** GETs a synthetic browser sent again after the Gateway closed an idle kept-alive connection under them. */
  getsResentAfterIdleClose: 0,
};
type MachineSample = {
  at: number;
  memAvailable: number;
  memTotal: number;
  cpuBusy: number;
  load1: number;
  runtimes: number;
  runtimeRss: number;
  gateway?: GatewaySample;
  aiStreams: number;
  watch?: { ok: boolean; ms: number };
};
const samples: MachineSample[] = [];
let phaseIndex = 0;

// ---------------------------------------------------------------------------------------------------------------
// Machine sampling: memory, CPU, and this Gateway's own runtime processes (never other people's).

let lastCpu: { idle: number; total: number } | undefined;
function machine(gatewayPid: number | undefined) {
  const mem = Object.fromEntries(
    readFileSync('/proc/meminfo', 'utf8')
      .split('\n')
      .map((line) => line.split(/:\s+/))
      .filter((p) => p.length === 2)
      .map(([k, v]) => [k, Number.parseInt(v!, 10) * 1024]),
  );
  const fields = readFileSync('/proc/stat', 'utf8').split('\n')[0]!.split(/\s+/).slice(1).map(Number);
  const idle = fields[3]! + (fields[4] ?? 0);
  const total = fields.reduce((a, b) => a + b, 0);
  const busy = lastCpu ? 1 - (idle - lastCpu.idle) / Math.max(1, total - lastCpu.total) : 0;
  lastCpu = { idle, total };
  let runtimes = 0;
  let runtimeRss = 0;
  if (gatewayPid) {
    try {
      const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,rss=,args='], { encoding: 'utf8' })
        .split('\n')
        .map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line))
        .filter((m): m is RegExpExecArray => Boolean(m))
        .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, args: m[4]! }));
      const mine = new Set([gatewayPid]);
      for (let grew = true; grew;) {
        grew = false;
        for (const row of rows)
          if (!mine.has(row.pid) && mine.has(row.ppid)) {
            mine.add(row.pid);
            grew = true;
          }
      }
      for (const row of rows)
        if (row.pid !== gatewayPid && mine.has(row.pid)) {
          runtimeRss += row.rss;
          if (
            row.args.includes('runtime-main') &&
            !row.args.includes('bwrap') &&
            !row.args.includes('systemd-run')
          )
            runtimes++;
        }
    } catch {
      // ps missing: memory left still tells the story.
    }
  }
  return {
    at: Date.now(),
    memAvailable: mem.MemAvailable ?? 0,
    memTotal: mem.MemTotal ?? 0,
    cpuBusy: Math.round(busy * 1000) / 10,
    load1: Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0]),
    runtimes,
    runtimeRss,
  };
}

async function watch(url: string) {
  const started = performance.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return { ok: response.ok, ms: Math.round(performance.now() - started) };
  } catch {
    return { ok: false, ms: Math.round(performance.now() - started) };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// One synthetic employee.

const workspaceOf = new Map<number, string>();
const clients: LoadClient[] = [];
let activeTarget = 0;

async function employee(n: number, baseUrl: string) {
  const client = new LoadClient(baseUrl, ORIGIN, (t) => timings.push({ ...t, phase: phaseIndex }));
  clients.push(client);
  const credential = `load-${n}`;
  const sessions: string[] = [];
  let workspaceId: string | undefined;
  let current: string | undefined;
  // People arrive over a few seconds, not all in the same millisecond.
  await sleep(Math.random() * Math.min(10_000, thinkMs || 1000));

  const signIn = async () => {
    const res = await client.call('POST /api/auth/session', 'POST', '/api/auth/session', { credential });
    return res.status === 200;
  };
  const openApp = async (first = true) => {
    // What the web app asks for when it opens (web/src/gateway.ts snapshot()): each Workspace's conversations and
    // files too, which start its runtime, so a cold start is paid here as it is for staff.
    const started = performance.now();
    await Promise.all([
      client.call('GET /api/me', 'GET', '/api/me'),
      client.call<{ id: string }[]>('GET /api/workspaces', 'GET', '/api/workspaces').then(async (res) => {
        const rows = Array.isArray(res.body) ? res.body : [];
        if (rows[0]?.id) workspaceId ??= rows[0].id;
        await Promise.all(
          rows.flatMap((ws) => [
            client.call(
              'GET /api/workspaces/:id/conversations',
              'GET',
              `/api/workspaces/${ws.id}/conversations`,
            ),
            client.call('GET /api/workspaces/:id/files', 'GET', `/api/workspaces/${ws.id}/files`),
          ]),
        );
      }),
      client.call('GET /api/skills', 'GET', '/api/skills'),
      client.call('GET /api/memories', 'GET', '/api/memories'),
      client.call('GET /api/profile', 'GET', '/api/profile'),
    ]);
    if (!workspaceId) {
      const res = await client.call<{ id: string }>('POST /api/workspaces', 'POST', '/api/workspaces', {
        name: 'Load test',
      });
      workspaceId = res.body?.id;
    }
    if (workspaceId) workspaceOf.set(n, workspaceId);
    if (first) appOpens.push({ phase: phaseIndex, ms: performance.now() - started, at: Date.now() });
  };
  /** web/src/gateway.ts 'session.read': what the app reads when a conversation opens or a run starts or ends. */
  const sessionRead = () =>
    Promise.all([
      client.call(
        'GET /api/workspaces/:id/conversations/:id/messages',
        'GET',
        `${ws()}/conversations/${current}/messages`,
      ),
      client.call('GET /api/workspaces/:id/runs', 'GET', `${ws()}/runs`),
      client.call('GET /api/workspaces', 'GET', '/api/workspaces'),
      client.call(
        'GET /api/workspaces/:id/conversations/:id/draft',
        'GET',
        `${ws()}/conversations/${current}/draft`,
      ),
      client.call('GET /api/workspaces/:id/conversations', 'GET', `${ws()}/conversations`),
    ]);
  const ws = () => `/api/workspaces/${workspaceId}`;
  const newConversation = async () => {
    const res = await client.call<{ sessionId: string }>(
      'POST /api/workspaces/:id/conversations',
      'POST',
      `${ws()}/conversations`,
      { title: `บทสนทนาทดสอบ ${sessions.length + 1}` },
    );
    if (res.body?.sessionId) {
      sessions.push(res.body.sessionId);
      current = res.body.sessionId;
    }
  };

  /** Sends one message and follows its answer, the way the web app does. */
  const chat = async (kind: RunOutcome['kind']) => {
    if (!current) await newConversation();
    if (!current) return;
    const outcome: RunOutcome = { phase: phaseIndex, at: Date.now(), kind, accepted: false };
    const started = performance.now();
    const body = { text: 'ช่วยสรุประเบียบการลาพักผ่อนประจำปีให้หน่อย', sessionId: current, useMemory: false };
    let run: { id?: string; status?: string; code?: string } = {};
    if (kind === 'duplicate') {
      // A double click: two identical sends at once. Exactly one may be accepted.
      const [a, b] = await Promise.all(
        [0, 1].map(() =>
          client.call('POST /api/workspaces/:id/runs', 'POST', `${ws()}/runs`, body, {
            expect: ['RUN_ALREADY_ACTIVE'],
          }),
        ),
      );
      const accepted = [a!, b!].filter((r) => r.status >= 200 && r.status < 300);
      outcome.duplicate = accepted.length > 1;
      run = accepted[0]?.body ?? {};
      if (!accepted.length) outcome.code = a!.code ?? b!.code;
    } else {
      const res = await client.call('POST /api/workspaces/:id/runs', 'POST', `${ws()}/runs`, body);
      if (res.status >= 200 && res.status < 300) run = res.body;
      else outcome.code = res.code;
    }
    if (!run.id) {
      runs.push(outcome);
      return;
    }
    outcome.accepted = true;
    const runId = run.id;
    // Chat.tsx after run.start: read the conversation, then refresh the whole snapshot; meanwhile poll the run's
    // status every 1.5 s beside the event stream (web/src/Chat.tsx).
    let polling = webClient;
    const sideTraffic = webClient
      ? (async () => {
          await sessionRead();
          await openApp(false);
          let readAt = performance.now();
          while (polling) {
            await sleep(1500);
            if (!polling) break;
            if (performance.now() - readAt < statusReuseMs) continue;
            readAt = performance.now();
            const res = await client.call<{ status?: string }>(
              'GET /api/workspaces/:id/runs/:id',
              'GET',
              `${ws()}/runs/${runId}`,
            );
            if (res.body?.status && res.body.status !== 'running') break;
          }
        })()
      : Promise.resolve();
    let text = '';
    let final: { status?: string; code?: string; answer?: string } | undefined;
    let lastDeltaAt = 0;
    let secondTabMissed = false;
    let maxGap = 0;
    const onEvent = (event: { type: string; data: any }) => {
      if (event.data?.runId !== runId && event.data?.id !== runId) return;
      if (event.type === 'delta' && typeof event.data.text === 'string') {
        const now = performance.now();
        if (outcome.ttftMs === undefined) outcome.ttftMs = now - started;
        else maxGap = Math.max(maxGap, now - lastDeltaAt);
        lastDeltaAt = now;
        text += event.data.text;
      } else if (event.type === 'discard') {
        text = text.slice(0, Math.max(0, text.length - Number(event.data.count ?? 0)));
      } else if (event.type === 'run' && event.data.status && event.data.status !== 'running') {
        final = event.data;
        return true;
      }
    };
    const timeoutMs = expectedAnswerMs * 3 + 180_000 + (faults.rateSlow ? faults.slowSeconds * 2000 : 0);
    let after = 0;
    if (kind === 'refresh') {
      // The page reloads part-way through the answer, then follows again from where it left off.
      const abort = new AbortController();
      const cutAfter = setTimeout(() => abort.abort(), Math.min(expectedAnswerMs / 2, 5000));
      const first = await client.stream(workspaceId!, 0, onEvent, { timeoutMs, abort: abort.signal });
      clearTimeout(cutAfter);
      after = first.lastId;
      if (!final) {
        await sleep(1000);
        lastDeltaAt = performance.now();
        await client.stream(workspaceId!, after, onEvent, { timeoutMs });
      }
    } else if (kind === 'cancel') {
      const abort = new AbortController();
      const streaming = client.stream(workspaceId!, 0, onEvent, { timeoutMs, abort: abort.signal });
      await sleep(Math.min(2000, expectedAnswerMs / 3));
      await client.call(
        'POST /api/workspaces/:id/runs/:id/cancel',
        'POST',
        `${ws()}/runs/${runId}/cancel`,
        {},
      );
      const result = await Promise.race([streaming, sleep(60_000).then(() => null)]);
      if (!result) abort.abort();
    } else if (kind === 'two-tabs') {
      // The same person watches the answer in two tabs.
      const ended = (event: { type: string; data: any }) =>
        event.type === 'run' && event.data?.id === runId && event.data.status !== 'running';
      const second = client.stream(workspaceId!, 0, ended, { timeoutMs });
      await client.stream(workspaceId!, 0, onEvent, { timeoutMs });
      if ((await second).ended !== 'done') secondTabMissed = true;
    } else {
      await client.stream(workspaceId!, 0, onEvent, { timeoutMs });
    }
    outcome.totalMs = performance.now() - started;
    outcome.maxGapMs = maxGap;
    polling = false;
    await sideTraffic;
    // And when it ends: the run's final status, the conversation again, then the snapshot.
    if (webClient) {
      await client.call('GET /api/workspaces/:id/runs/:id', 'GET', `${ws()}/runs/${runId}`);
      await sessionRead();
      await openApp(false);
    }
    // The status read the web app falls back to; an accepted run must always be found and must have ended.
    const check = await client.call<{ status?: string; code?: string }>(
      'GET /api/workspaces/:id/runs/:id',
      'GET',
      `${ws()}/runs/${runId}`,
    );
    let status = final?.status ?? check.body?.status;
    if (!final && status === 'running') {
      // Slow, not lost: keep reading the status (as the web app's poll does) for up to 15 more minutes.
      const until = performance.now() + 15 * 60_000;
      while (status === 'running' && performance.now() < until && !stopReason) {
        await sleep(5000);
        const again = await client.call<{ status?: string; code?: string }>(
          'GET /api/workspaces/:id/runs/:id',
          'GET',
          `${ws()}/runs/${runId}`,
        );
        if (again.status !== 200) break;
        status = again.body?.status;
        if (check.body) check.body.code = again.body?.code;
      }
      if (status && status !== 'running') outcome.lateMs = performance.now() - started;
    }
    outcome.status = status;
    outcome.code = final?.code ?? check.body?.code;
    outcome.lost = check.status !== 200 || !status || status === 'running';
    if (status === 'done' && final)
      outcome.streamComplete = !secondTabMissed && norm(text) === norm(final.answer ?? '');
    if (status === 'done') {
      // History: the answer is in the conversation.
      const history = await client.call<{ role: string; text: string }[]>(
        'GET /api/workspaces/:id/conversations/:id/messages',
        'GET',
        `${ws()}/conversations/${current}/messages`,
      );
      correctness.historyChecks++;
      const last = Array.isArray(history.body) ? history.body.at(-1) : undefined;
      if (last?.role !== 'assistant' || !last.text) correctness.historyMissingAnswer++;
    }
    runs.push(outcome);
  };

  const browse = async () => {
    await client.call('GET /api/workspaces/:id/conversations', 'GET', `${ws()}/conversations`);
    if (sessions.length) {
      current = pick(sessions);
      await client.call(
        'GET /api/workspaces/:id/conversations/:id/messages',
        'GET',
        `${ws()}/conversations/${current}/messages`,
      );
    }
    await client.call('GET /api/workspaces/:id/runs', 'GET', `${ws()}/runs`);
  };

  const files = async () => {
    const size = 20_000 + Math.floor(Math.random() * 280_000);
    const content = Buffer.alloc(size, `load-${n}-${Date.now()}-`);
    const name = `ไฟล์ทดสอบ-${Date.now()}.txt`;
    const up = await client.call(
      'POST /api/workspaces/:id/files',
      'POST',
      `${ws()}/files?name=${encodeURIComponent(name)}`,
      undefined,
      {
        raw: content,
      },
    );
    await client.call('GET /api/workspaces/:id/files', 'GET', `${ws()}/files`);
    if (up.status === 201) {
      const down = await client.call<Buffer>(
        'GET /api/workspaces/:id/files/:name',
        'GET',
        `${ws()}/files/${encodeURIComponent(name)}`,
      );
      correctness.downloadsVerified++;
      if (!Buffer.isBuffer(down.body) || !down.body.equals(content)) correctness.downloadMismatches++;
      if (Math.random() < 0.5)
        await client.call(
          'DELETE /api/workspaces/:id/files/:name',
          'DELETE',
          `${ws()}/files/${encodeURIComponent(name)}`,
        );
    }
  };

  const relogin = async () => {
    const old = client.session;
    await client.call('DELETE /api/auth/session', 'DELETE', '/api/auth/session');
    // A tab still holding the signed-out cookie must be refused, never served as that person.
    client.restore(old);
    correctness.expiredSessionChecks++;
    const stale = await client.call('GET /api/me (signed-out cookie)', 'GET', '/api/me', undefined, {
      expect: ['UNAUTHENTICATED'],
    });
    if (stale.status !== 401) correctness.expiredSessionAccepted++;
    client.restore('');
    await signIn();
    await client.call('GET /api/me', 'GET', '/api/me');
  };

  const probe = async () => {
    const others = [...workspaceOf.entries()].filter(([other]) => other !== n);
    if (!others.length) return;
    const [, theirs] = pick(others);
    correctness.isolationProbes++;
    const read = await client.call(
      'GET (other person) conversations',
      'GET',
      `/api/workspaces/${theirs}/conversations`,
      undefined,
      { expect: ['NOT_FOUND', 'WORKSPACE_NOT_FOUND', 'ACCESS_DENIED', 'FORBIDDEN'] },
    );
    if (read.status >= 200 && read.status < 300) correctness.isolationLeaks++;
    const events = await client.stream(theirs, 0, () => true, { timeoutMs: 3000 });
    if (events.status === 200) correctness.isolationLeaks++;
  };

  try {
    while (!stopReason && !(await signIn())) await sleep(2000);
    if (!stopReason) await openApp();
    let cycle = 0;
    while (!stopReason) {
      if (n > activeTarget) {
        // Off shift in this phase (spike down): idle, keeping the session, like a closed laptop lid.
        await sleep(1000);
        continue;
      }
      if (!workspaceId) {
        await openApp();
        if (!workspaceId) {
          await sleep(5000);
          continue;
        }
      }
      // Every person also checks, now and then, that someone else's Workspace stays closed to them.
      if (++cycle % 8 === 2) await probe();
      const roll = Math.random();
      if (roll < 0.6) {
        const variant = Math.random();
        await chat(
          variant < 0.7
            ? 'chat'
            : variant < 0.8
              ? 'refresh'
              : variant < 0.85
                ? 'cancel'
                : variant < 0.9
                  ? 'duplicate'
                  : 'two-tabs',
        );
      } else if (roll < 0.7) {
        await newConversation();
        await chat('chat');
      } else if (roll < 0.85) await browse();
      else if (roll < 0.96) await files();
      else await relogin();
      await sleep(thinkMs * (0.5 + Math.random()));
    }
  } finally {
    client.close();
  }
}

const norm = (text: string) => text.replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------------------------------------------

async function main() {
  if (existsSync(stopFile)) throw new Error(`ลบ ${stopFile} ก่อนเริ่ม`);
  if (sandbox !== 'none') {
    const probe = probeRuntimeSandbox(sandbox as RuntimeSandbox, limits);
    if (!probe.ok) throw new Error(`sandbox ${sandbox} เปิดไม่ได้: ${probe.detail}`);
  }
  await mkdir(outDir, { recursive: true });
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-load-test-'));
  const ai = aiStub({ tokens, tokensPerSecond, firstTokenSeconds: num('first-token-seconds'), faults });
  const aiBaseUrl = await ai.listen();
  const maxUsers = Math.max(...phases.map((p) => p.users));
  const config: GatewayConfig = {
    dataRoot,
    aiBaseUrl,
    origin: ORIGIN,
    users: maxUsers,
    maxRunning: num('max-running'),
    queueTimeoutMs: num('queue-seconds') * 1000,
    maxQueued: num('max-queued'),
    idleMs: num('idle-minutes') * 60_000,
    prewarmPercent: num('prewarm-percent'),
    sandbox: sandbox as RuntimeSandbox,
    limits,
    activeRunsPerUser: num('active-runs-per-user'),
  };
  const gateway = fork(resolve(import.meta.dirname, 'gateway-under-test.ts'), [], {
    env: { ...process.env, STEP_LOAD_GATEWAY_CONFIG: JSON.stringify(config) },
    execArgv: ['--import', 'tsx', '--import', resolve(import.meta.dirname, '../../server/src/register.mjs')],
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  let lastGateway: GatewaySample | undefined;
  let gatewayExited: number | null | undefined;
  gateway.on('exit', (code) => {
    gatewayExited = code;
    if (!stopReason) stop(`Gateway exited (${code})`);
  });
  const baseUrl = await new Promise<string>((done, fail) => {
    const timer = setTimeout(() => fail(new Error('Gateway did not start in 60 s')), 60_000);
    gateway.on('message', (message: any) => {
      if (message.type === 'ready') {
        clearTimeout(timer);
        done(message.url);
      }
      if (message.type === 'sample') lastGateway = message.sample;
      if (message.type === 'crashed' && message.ok) correctness.crashesInjected++;
    });
  });
  console.log(`Gateway under test: ${baseUrl} (pid ${gateway.pid}), AI stub ${aiBaseUrl}, data ${dataRoot}`);

  const startedAt = Date.now();
  let watchFailures = 0;
  const sampler = setInterval(async () => {
    const s: MachineSample = {
      ...machine(gateway.pid),
      ...(lastGateway ? { gateway: lastGateway } : {}),
      aiStreams: ai.streaming(),
    };
    if (opt['watch-url']) {
      s.watch = await watch(String(opt['watch-url']));
      watchFailures = s.watch.ok && s.watch.ms < 2000 ? 0 : watchFailures + 1;
      if (watchFailures >= 2) stop(`production health ${opt['watch-url']} failed twice`);
    }
    samples.push(s);
    if (existsSync(stopFile)) stop(`stop file ${stopFile}`);
    if (s.memAvailable < minFreeBytes) stop(`memory left ${(s.memAvailable / 2 ** 30).toFixed(1)} GB`);
    // Error rate of the last minute, once there is enough traffic to judge.
    const recent = timings.filter((t) => t.at > Date.now() - 60_000);
    if (recent.length >= 50) {
      const failed = recent.filter((t) => t.code).length / recent.length;
      if (failed > abortErrorRate) stop(`error rate ${(failed * 100).toFixed(0)}% in the last minute`);
    }
  }, 2000);
  const crasher =
    crashEveryMs > 0 ? setInterval(() => gateway.send({ type: 'crash-runtime' }), crashEveryMs) : undefined;

  const loops: Promise<void>[] = [];
  let spawned = 0;
  const phaseWindows: { users: number; from: number; to: number }[] = [];
  try {
    for (const [i, phase] of phases.entries()) {
      if (stopReason) break;
      phaseIndex = i;
      activeTarget = phase.users;
      while (spawned < phase.users) {
        const n = ++spawned;
        loops.push(employee(n, baseUrl).catch((error) => console.error(`employee ${n}:`, error)));
      }
      const from = Date.now();
      console.log(`phase ${i + 1}/${phases.length}: ${phase.users} users for ${phase.seconds} s`);
      while (!stopReason && Date.now() - from < phase.seconds * 1000) await sleep(1000);
      phaseWindows.push({ users: phase.users, from, to: Date.now() });
      const done = runs.filter((r) => r.phase === i);
      const calls = timings.filter((t) => t.phase === i);
      console.log(
        `  runs ${done.length} (done ${done.filter((r) => r.status === 'done').length}), API calls ${calls.length}, errors ${calls.filter((t) => t.code).length}`,
      );
    }
  } finally {
    stop(stopReason ?? 'finished');
    clearInterval(sampler);
    clearInterval(crasher);
    // Let answers in flight end so none counts as lost because the test stopped.
    await Promise.race([Promise.all(loops), sleep(expectedAnswerMs + 60_000)]);
    if (gatewayExited === undefined) {
      gateway.send({ type: 'stop' });
      await Promise.race([new Promise((done) => gateway.once('exit', done)), sleep(30_000)]);
      if (gatewayExited === undefined) gateway.kill('SIGKILL');
    }
    await ai.close();
    await rm(dataRoot, { recursive: true, force: true });
  }

  const git = (args: string[]) => {
    try {
      return execFileSync('git', args, { encoding: 'utf8' }).trim();
    } catch {
      return 'unknown';
    }
  };
  const summary: Summary = {
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    stopReason: stopReason!,
    commit: git(['rev-parse', 'HEAD']),
    harness: git(['-C', 'harness', 'rev-parse', 'HEAD']),
    machine: {
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model ?? 'unknown',
      memoryGb: Math.round(totalmem() / 2 ** 30),
      node: process.version,
    },
    settings: {
      profile: profile.name,
      description: profile.description,
      timeScale,
      phases,
      maxRunning: config.maxRunning,
      queueSeconds: config.queueTimeoutMs / 1000,
      maxQueued: config.maxQueued,
      idleMinutes: config.idleMs / 60_000,
      prewarmPercent: config.prewarmPercent,
      activeRunsPerUser: config.activeRunsPerUser,
      sandbox,
      limits,
      tokens,
      tokensPerSecond,
      firstTokenSeconds: num('first-token-seconds'),
      thinkSeconds: thinkMs / 1000,
      faults,
      crashEverySeconds: crashEveryMs / 1000,
      watchUrl: opt['watch-url'] ? 'set' : 'none',
      client: String(opt.client),
    },
    phaseWindows,
    timings,
    runs,
    appOpens,
    samples,
    correctness: { ...correctness, getsResentAfterIdleClose: clients.reduce((n, c) => n + c.resent, 0) },
    aiStub: ai.counts(),
  };
  const files = await writeReport(summary, outDir);
  console.log(`report: ${files.join(', ')} (${stopReason})`);
}

await main();
process.exit(0);
