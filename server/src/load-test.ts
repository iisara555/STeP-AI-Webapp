// Load test for the Cloud Workspace Gateway (docs/load-test.md). Runs its own Gateway on a loopback port with a
// throwaway data folder, synthetic accounts and a loopback AI stub that streams like the real model, so no AI credit
// is spent and no real person's data is touched. Workspace runtimes use the same sandbox as production.
//
//   npm run gateway:load-test -- --stages 10,20,50,100 --stage-seconds 120 --max-running 20 --sandbox systemd
//
// Stops early on the stop file, Ctrl+C, or when the machine runs low on memory; always removes its data folder.
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Authenticator } from './gateway/auth.ts';
import { createGateway } from './gateway/http.ts';
import { RunService } from './gateway/runs.ts';
import { RuntimeManager } from './workspace/manager.ts';
import {
  probeRuntimeSandbox,
  processDriver,
  runtimeSandboxConfig,
  type RuntimeSandbox,
} from './workspace/process-driver.ts';

const { values: opt } = parseArgs({
  options: {
    stages: { type: 'string', default: '10,20,50,100' },
    'stage-seconds': { type: 'string', default: '120' },
    'max-running': { type: 'string', default: '20' },
    sandbox: { type: 'string', default: 'systemd' },
    'memory-max': { type: 'string' },
    tokens: { type: 'string', default: '300' },
    'tokens-per-second': { type: 'string', default: '60' },
    'first-token-seconds': { type: 'string', default: '1.5' },
    'think-seconds': { type: 'string', default: '20' },
    'min-free-gb': { type: 'string', default: '6' },
    'stop-file': { type: 'string', default: join(tmpdir(), 'step-load-test.stop') },
    out: { type: 'string', default: 'load-test-report.json' },
  },
});
const num = (name: keyof typeof opt) => {
  const value = Number(opt[name]);
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} ต้องเป็นตัวเลข`);
  return value;
};
const stages = String(opt.stages)
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isSafeInteger(n) && n > 0)
  .sort((a, b) => a - b);
if (!stages.length || stages.at(-1)! > 500) throw new Error('--stages เช่น 10,20,50,100 (ไม่เกิน 500)');
const stageMs = num('stage-seconds') * 1000;
const tokens = Math.max(1, Math.round(num('tokens')));
const tokenGapMs = 1000 / Math.max(1, num('tokens-per-second'));
const firstTokenMs = num('first-token-seconds') * 1000;
const thinkMs = num('think-seconds') * 1000;
const minFreeBytes = num('min-free-gb') * 2 ** 30;
const stopFile = String(opt['stop-file']);
const { sandbox, limits } = runtimeSandboxConfig({
  STEP_RUNTIME_SANDBOX: opt.sandbox,
  ...(opt['memory-max'] ? { STEP_RUNTIME_MEMORY_MAX: opt['memory-max'] } : {}),
});

let stopReason: string | undefined;
const stop = (reason: string) => (stopReason ??= reason);
process.on('SIGINT', () => stop('Ctrl+C'));
process.on('SIGTERM', () => stop('SIGTERM'));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The AI stub: first token after a delay, then a steady stream, like the organization's model. */
function aiStub() {
  let streaming = 0;
  let peak = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req);
    streaming++;
    peak = Math.max(peak, streaming);
    try {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      await sleep(firstTokenMs);
      for (let i = 0; i < tokens && !res.destroyed; i++) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'คำ ' } }] })}\n\n`);
        await sleep(tokenGapMs);
      }
      res.end('data: [DONE]\n\n');
    } finally {
      streaming--;
    }
  });
  return {
    server,
    listen: () =>
      new Promise<string>((done) =>
        server.listen(0, '127.0.0.1', () =>
          done(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`),
        ),
      ),
    streaming: () => streaming,
    takePeak: () => {
      const value = peak;
      peak = streaming;
      return value;
    },
  };
}

/** Machine-wide numbers: memory left, CPU busy share since the last sample, and the runtimes' own memory. */
let lastCpu: { idle: number; total: number } | undefined;
function sample() {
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
  let runtimeRss = 0;
  let runtimes = 0;
  try {
    for (const line of execFileSync('ps', ['-eo', 'rss=,args='], { encoding: 'utf8' }).split('\n'))
      if (line.includes('runtime-main.ts') && !line.includes('bwrap')) {
        runtimes++;
        runtimeRss += Number.parseInt(line.trim(), 10) * 1024;
      }
  } catch {
    // ps missing: memory left still tells the story.
  }
  return {
    at: Date.now(),
    memAvailable: mem.MemAvailable ?? 0,
    cpuBusy: Math.round(busy * 1000) / 10,
    load1: Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0]),
    runtimes,
    runtimeRss,
    testRss: process.memoryUsage().rss,
  };
}

type Outcome = { stage: number; ms: number; ok: boolean; code?: string; queuedMs?: number };

async function main() {
  if (existsSync(stopFile)) throw new Error(`ลบ ${stopFile} ก่อนเริ่ม`);
  if (sandbox !== 'none') {
    const probe = probeRuntimeSandbox(sandbox as RuntimeSandbox, limits);
    if (!probe.ok) throw new Error(`sandbox ${sandbox} เปิดไม่ได้: ${probe.detail}`);
  }
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-load-test-'));
  const ai = aiStub();
  const baseUrl = await ai.listen();
  const manager = new RuntimeManager({
    dataRoot,
    driver: processDriver({ sandbox: sandbox as RuntimeSandbox, limits }),
    maxRunning: num('max-running'),
    grant: () => ({ baseUrl, model: 'load-test-stub', token: 'synthetic' }),
  });
  // Synthetic accounts only: "Bearer load-<n>" is user load-<n>; nothing else is accepted.
  const authenticate: Authenticator = async (header) => {
    const id = /^Bearer (load-\d{1,4})$/.exec(header ?? '')?.[1];
    return id ? { userId: id, email: `${id}@load-test.invalid`, admin: false } : null;
  };
  const gateway: Server = createGateway({
    manager,
    runs: new RunService(manager, () => {}),
    authenticate,
    audit: () => {},
  });
  await new Promise<void>((done) => gateway.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  const call = (user: string, path: string, init: RequestInit = {}) =>
    fetch(url + path, {
      ...init,
      headers: {
        authorization: `Bearer ${user}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });

  const outcomes: Outcome[] = [];
  const samples: ReturnType<typeof sample>[] = [];
  const stageReports: Record<string, unknown>[] = [];
  let stage = 0;
  let users = 0;
  const loops: Promise<void>[] = [];

  async function user(n: number) {
    const id = `load-${n}`;
    let workspaceId: string | undefined;
    let sessionId: string | undefined;
    // Spread the first questions over a few seconds, like people arriving.
    await sleep(Math.random() * Math.min(10_000, thinkMs || 1000));
    while (!stopReason) {
      const started = Date.now();
      const atStage = stage;
      try {
        if (!workspaceId) {
          const response = await call(id, '/api/workspaces', {
            method: 'POST',
            body: '{"name":"Load test"}',
          });
          const body = await response.json();
          if (!response.ok)
            throw Object.assign(new Error(), { code: body.code ?? `HTTP_${response.status}` });
          workspaceId = body.id;
        }
        const base = `/api/workspaces/${workspaceId}`;
        const response = await call(id, `${base}/runs`, {
          method: 'POST',
          body: JSON.stringify({
            text: 'ช่วยสรุประเบียบการลาพักผ่อนให้หน่อย',
            ...(sessionId ? { sessionId } : {}),
          }),
        });
        const run = await response.json();
        if (!response.ok) throw Object.assign(new Error(), { code: run.code ?? `HTTP_${response.status}` });
        sessionId = run.sessionId;
        let current = run;
        while (current.status === 'running' && !stopReason) {
          await sleep(500);
          current = await (await call(id, `${base}/runs/${run.id}`)).json();
        }
        outcomes.push({
          stage: atStage,
          ms: Date.now() - started,
          ok: current.status === 'done',
          ...(current.status === 'done' ? {} : { code: current.code ?? current.status }),
        });
      } catch (error) {
        outcomes.push({
          stage: atStage,
          ms: Date.now() - started,
          ok: false,
          code: (error as { code?: string }).code ?? 'CLIENT_ERROR',
        });
        await sleep(2000);
      }
      await sleep(thinkMs * (0.5 + Math.random()));
    }
  }

  const sampler = setInterval(() => {
    const s = sample();
    samples.push(s);
    if (existsSync(stopFile)) stop(`stop file ${stopFile}`);
    if (s.memAvailable < minFreeBytes) stop(`memory left ${(s.memAvailable / 2 ** 30).toFixed(1)} GB`);
  }, 2000);
  sample();

  const gb = (bytes: number) => Math.round((bytes / 2 ** 30) * 10) / 10;
  const pct = (list: number[], p: number) =>
    list.length ? list.sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(p * list.length))]! : null;
  try {
    for (const target of stages) {
      if (stopReason) break;
      stage = target;
      while (users < target) loops.push(user(++users));
      const from = Date.now();
      ai.takePeak();
      while (!stopReason && Date.now() - from < stageMs) await sleep(1000);
      const mine = outcomes.filter((o) => o.stage === target);
      const okMs = mine.filter((o) => o.ok).map((o) => o.ms);
      const codes: Record<string, number> = {};
      for (const o of mine) if (!o.ok) codes[o.code!] = (codes[o.code!] ?? 0) + 1;
      const window = samples.filter((s) => s.at >= from);
      const report = {
        users: target,
        runs: mine.length,
        ok: okMs.length,
        failed: mine.length - okMs.length,
        codes,
        answerSecondsP50: pct(okMs, 0.5) && Math.round(pct(okMs, 0.5)! / 100) / 10,
        answerSecondsP95: pct(okMs, 0.95) && Math.round(pct(okMs, 0.95)! / 100) / 10,
        peakAiStreams: ai.takePeak(),
        maxRuntimes: Math.max(0, ...window.map((s) => s.runtimes)),
        maxRuntimeMemoryGb: gb(Math.max(0, ...window.map((s) => s.runtimeRss))),
        minMemoryLeftGb: gb(Math.min(...window.map((s) => s.memAvailable))),
        maxCpuBusyPercent: Math.max(0, ...window.map((s) => s.cpuBusy)),
        maxLoad1: Math.max(0, ...window.map((s) => s.load1)),
        testProcessMemoryGb: gb(Math.max(0, ...window.map((s) => s.testRss))),
      };
      stageReports.push(report);
      console.log(JSON.stringify(report));
    }
  } finally {
    stop(stopReason ?? 'finished');
    clearInterval(sampler);
    await Promise.race([Promise.all(loops), sleep(30_000)]);
    gateway.closeAllConnections();
    await new Promise((done) => gateway.close(done));
    await manager.shutdown();
    ai.server.closeAllConnections();
    await new Promise((done) => ai.server.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  }
  const summary = {
    finishedAt: new Date().toISOString(),
    stopReason,
    settings: {
      stages,
      stageSeconds: stageMs / 1000,
      maxRunning: num('max-running'),
      sandbox,
      limits,
      tokens,
      tokensPerSecond: num('tokens-per-second'),
      firstTokenSeconds: firstTokenMs / 1000,
      thinkSeconds: thinkMs / 1000,
    },
    stages: stageReports,
  };
  await writeFile(String(opt.out), JSON.stringify(summary, null, 2));
  console.log(`report: ${opt.out} (${stopReason})`);
}

await main();
process.exit(0);
