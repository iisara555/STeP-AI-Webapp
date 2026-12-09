import { Readable } from 'node:stream';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { RuntimeManager } from '../../server/src/workspace/manager.ts';
import { processDriver } from '../../server/src/workspace/process-driver.ts';
import { RunService } from '../../server/src/gateway/runs.ts';
import { QuotaStore } from '../../server/src/gateway/quota-store.ts';
import { SessionStore } from '../../server/src/gateway/sessions.ts';
import { FileStore } from '../../server/src/gateway/files.ts';

function stats(values: number[]) {
  if (!values.length) return { n: 0, min: 0, median: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? 0;
  return {
    n: sorted.length,
    min: Number(sorted[0].toFixed(1)),
    median: Number(pick(0.5).toFixed(1)),
    p95: Number(pick(0.95).toFixed(1)),
    max: Number(sorted[sorted.length - 1].toFixed(1)),
  };
}

async function startLatencyMock(streamDelayMs = 250) {
  let reqCount = 0;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    for await (const _ of req) {
      /* drain */
    }
    const id = ++reqCount;
    await new Promise((r) => setTimeout(r, streamDelayMs));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(
      `data: ${JSON.stringify({ choices: [{ delta: { content: `à¸„à¸³à¸•à¸­à¸šà¸ˆà¸³à¸¥à¸­à¸‡à¸ªà¸³à¸«à¸£à¸±à¸šà¹‚à¸«à¸¥à¸” #${id}` } }] })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({
        choices: [{ delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4000, completion_tokens: 40, total_tokens: 4040 },
      })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    get count() {
      return reqCount;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function getProcessRssMB(
  pids: number[],
): Promise<{ perPidMB: Record<number, number>; totalMB: number }> {
  if (!pids.length) return { perPidMB: {}, totalMB: 0 };
  const { execFileSync } = await import('node:child_process');
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id)=$($_.WorkingSet64)" }`,
      ],
      { encoding: 'utf8', timeout: 5_000 },
    );
    const perPidMB: Record<number, number> = {};
    let total = 0;
    for (const line of out.split(/\r?\n/)) {
      const [idStr, bytesStr] = line.trim().split('=');
      const id = Number(idStr);
      const mb = Number(bytesStr) / (1024 * 1024);
      if (Number.isFinite(id) && Number.isFinite(mb)) {
        perPidMB[id] = Number(mb.toFixed(1));
        total += mb;
      }
    }
    return { perPidMB, totalMB: Number(total.toFixed(1)) };
  } catch {
    return { perPidMB: {}, totalMB: 0 };
  }
}

async function runLoadWave(opts: {
  label: string;
  users: number;
  maxRunning: number;
  streamDelayMs: number;
  root: string;
  baseUrl: string;
}) {
  const dataRoot = join(opts.root, `wave-${opts.label}-${opts.users}u`);
  await mkdir(dataRoot, { recursive: true });
  const quotaStore = new QuotaStore(join(dataRoot, 'gateway-quotas.sqlite'));
  const sessionStore = new SessionStore(join(dataRoot, 'gateway-sessions.sqlite'));
  const manager = new RuntimeManager({
    dataRoot,
    driver: processDriver({ sandbox: 'none', startTimeoutMs: 30_000 }),
    maxRunning: opts.maxRunning,
    idleMs: 1_500, // short idle to also test sweepIdle()
    grant: () => ({ baseUrl: opts.baseUrl, model: 'mock-model', token: 'tok' }),
  });
  const files = new FileStore(manager);
  const runs = new RunService(manager, () => {}, undefined, Date.now, quotaStore);

  // Pre-create workspaces (does not spawn runtimes)
  const workspaces: { userId: string; wsId: string }[] = [];
  for (let i = 0; i < opts.users; i++) {
    const userId = `u_${String(i + 1).padStart(3, '0')}`;
    const ws = await manager.create(userId, { name: `WS ${i + 1}` });
    sessionStore.create({ userId, email: `${userId}@step.example` });
    workspaces.push({ userId, wsId: ws.id });
  }

  // Launch all users simultaneously (mixed: chat + file upload on every 3rd user)
  const tWave0 = performance.now();
  const latencies: number[] = [];
  const startLatencies: number[] = [];
  const errors: Record<string, number> = {};
  let succeeded = 0;
  let sseEventsReceived = 0;
  let uploadOk = 0;
  let peakRunning = 0;
  let peakBusy = 0;
  const seenPids = new Set<number>();

  const pollPeak = setInterval(() => {
    const st = manager.stats();
    if (st.running > peakRunning) peakRunning = st.running;
    if (st.busy > peakBusy) peakBusy = st.busy;
  }, 50);

  await Promise.all(
    workspaces.map(async ({ userId, wsId }, idx) => {
      const t0 = performance.now();
      try {
        // Every 3rd user also uploads a synthetic markdown file concurrently
        if (idx % 3 === 0) {
          const buf = Buffer.from(
            `# à¹€à¸­à¸à¸ªà¸²à¸£à¹‚à¸„à¸£à¸‡à¸à¸²à¸£ ${idx}\nà¹€à¸™à¸·à¹‰à¸­à¸«à¸²à¸ªà¸±à¸‡à¹€à¸„à¸£à¸²à¸°à¸«à¹Œà¸ªà¸³à¸«à¸£à¸±à¸šà¸—à¸”à¸ªà¸­à¸šà¹‚à¸«à¸¥à¸”à¸žà¸£à¹‰à¸­à¸¡à¸à¸±à¸™`,
            'utf8',
          );
          const stream = Readable.from([buf]) as any;
          stream.headers = { 'content-length': String(buf.length) };
          await files.save(userId, wsId, `brief-${idx}.md`, stream);
          uploadOk++;
        }
        const unsub = await runs.follow(userId, wsId, 0, () => {
          sseEventsReceived++;
        });
        const run = await runs.start(userId, wsId, {
          text:
            idx % 4 === 0
              ? 'à¸•à¸´à¸”à¸•à¹ˆà¸­à¸à¹ˆà¸²à¸¢à¸šà¸¸à¸„à¸„à¸¥à¸‚à¸­à¸‡ STeP à¸Šà¹ˆà¸­à¸‡à¸—à¸²à¸‡à¹„à¸«à¸™'
              : `à¸ªà¸£à¸¸à¸›à¹à¸œà¸™à¸‡à¸²à¸™à¹‚à¸„à¸£à¸‡à¸à¸²à¸£à¸Šà¸¸à¸”à¸—à¸µà¹ˆ ${idx + 1}`,
        });
        startLatencies.push(performance.now() - t0);
        while (runs.get(userId, wsId, run.id).status === 'running') {
          await new Promise((r) => setTimeout(r, 30));
        }
        unsub();
        const h = await manager.health(userId, wsId).catch(() => null);
        if (h?.pid) seenPids.add(h.pid);
        const final = runs.get(userId, wsId, run.id);
        if (final.status === 'done') {
          succeeded++;
          latencies.push(performance.now() - t0);
        } else {
          const code = final.code || final.status;
          errors[code] = (errors[code] ?? 0) + 1;
        }
      } catch (e: any) {
        const code = e?.code || e?.message || 'ERROR';
        errors[code] = (errors[code] ?? 0) + 1;
      }
    }),
  );

  clearInterval(pollPeak);
  const waveMs = performance.now() - tWave0;

  // Measure live RSS of active runtime processes before idle sweep
  const rss = await getProcessRssMB([...seenPids]);
  const statsBeforeSweep = manager.stats();

  // Wait > idleMs and verify sweepIdle() reclaims idle runtimes
  await new Promise((r) => setTimeout(r, 1_700));
  const swept = await manager.sweepIdle();
  const statsAfterSweep = manager.stats();

  await manager.shutdown();
  quotaStore.close();
  sessionStore.close();

  const rssVals = Object.values(rss.perPidMB);
  return {
    users: opts.users,
    maxRunning: opts.maxRunning,
    succeeded,
    failed: opts.users - succeeded,
    successRatePct: Number(((succeeded / opts.users) * 100).toFixed(1)),
    errors,
    uploadOk,
    sseEventsReceived,
    waveWallMs: Number(waveMs.toFixed(1)),
    startToAcceptedMs: stats(startLatencies),
    endToEndMs: stats(latencies),
    peakRunning,
    peakBusy,
    runtimeProcessesObserved: seenPids.size,
    rssPerRuntimeMB: stats(rssVals),
    totalRuntimeRssMB: rss.totalMB,
    gatewayHeapUsedMB: Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(1)),
    idleCleanup: {
      runningBeforeSweep: statsBeforeSweep.running,
      sweptCount: swept,
      runningAfterSweep: statsAfterSweep.running,
    },
  };
}

async function runBenchmark3() {
  const root = await mkdtemp(join(tmpdir(), 'step-bench3-'));
  const mock = await startLatencyMock(300);
  try {
    // 1. Measure Cold Runtime Startup Time (5 sequential cold spawns)
    const coldStarts: number[] = [];
    const warmCalls: number[] = [];
    const coldRoot = join(root, 'cold');
    const coldMgr = new RuntimeManager({
      dataRoot: coldRoot,
      driver: processDriver({ sandbox: 'none', startTimeoutMs: 30_000 }),
      maxRunning: 8,
      idleMs: 60_000,
      grant: () => ({ baseUrl: mock.baseUrl, model: 'mock-model', token: 'tok' }),
    });
    const coldPids: number[] = [];
    for (let i = 0; i < 5; i++) {
      const ws = await coldMgr.create(`cold_${i}`, { name: `Cold ${i}` });
      const t0 = performance.now();
      await coldMgr.start(`cold_${i}`, ws.id);
      coldStarts.push(performance.now() - t0);
      const h = await coldMgr.health(`cold_${i}`, ws.id);
      if (h.pid) coldPids.push(h.pid);
      const tw0 = performance.now();
      await coldMgr.conversations(`cold_${i}`, ws.id);
      warmCalls.push(performance.now() - tw0);
    }
    const coldRss = await getProcessRssMB(coldPids);
    await coldMgr.shutdown();

    // 2. Load waves under DEFAULT Gateway config (STEP_MAX_RUNNING = 8): 1, 5, 10, 20, 50 concurrent users
    const defaultConfigWaves = [];
    for (const u of [1, 5, 10, 20, 50]) {
      defaultConfigWaves.push(
        await runLoadWave({
          label: 'default8',
          users: u,
          maxRunning: 8,
          streamDelayMs: 300,
          root,
          baseUrl: mock.baseUrl,
        }),
      );
    }

    // 3. Load waves under RAISED maxRunning = 20 (testing 10 and 20 concurrent active runtimes)
    const raisedConfigWaves = [];
    for (const u of [10, 20]) {
      raisedConfigWaves.push(
        await runLoadWave({
          label: 'raised20',
          users: u,
          maxRunning: 20,
          streamDelayMs: 300,
          root,
          baseUrl: mock.baseUrl,
        }),
      );
    }

    console.log(
      JSON.stringify(
        {
          meta: {
            at: new Date().toISOString(),
            node: process.version,
            platform: process.platform,
            mockStreamDelayMs: 300,
          },
          coldRuntimeStartMs: stats(coldStarts),
          warmIpcCallMs: stats(warmCalls),
          coldRuntimeRssMB: stats(Object.values(coldRss.perPidMB)),
          defaultConfigWaves_maxRunning8: defaultConfigWaves,
          raisedConfigWaves_maxRunning20: raisedConfigWaves,
        },
        null,
        2,
      ),
    );
  } finally {
    await mock.close();
    await rm(root, { recursive: true, force: true });
  }
}

await runBenchmark3();
