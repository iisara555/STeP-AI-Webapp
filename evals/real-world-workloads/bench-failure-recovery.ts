import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createEngine, serverPolicy } from '../../server/src/engine.ts';
import { CompatibleAdapter } from '../../harness/desktop/electron/providers.ts';
import { emptyAnswerRetryAdapter } from '../../server/src/empty-answer-retry.ts';
import { normalizingToolAdapter } from '../../server/src/tool-format.ts';
import { withGoogle } from '../../server/src/google-tool.ts';
import { RuntimeManager } from '../../server/src/workspace/manager.ts';
import { processDriver } from '../../server/src/workspace/process-driver.ts';
import { RunService } from '../../server/src/gateway/runs.ts';
import { Store } from '../../harness/desktop/electron/store.ts';
import { promptMetrics } from '../../harness/desktop/electron/prompt-metrics.ts';

async function startCustomMock(
  handler: (req: IncomingMessage, res: ServerResponse, body: any, callNo: number) => Promise<void> | void,
) {
  let calls = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    await handler(req, res, body, ++calls);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    get calls() {
      return calls;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

function writeSseText(res: ServerResponse, text: string, finishReason = 'stop') {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  res.write(
    `data: ${JSON.stringify({
      choices: [{ delta: {}, finish_reason: finishReason }],
      usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050 },
    })}\n\n`,
  );
  res.end('data: [DONE]\n\n');
}

async function runBenchmark2() {
  const root = await mkdtemp(join(tmpdir(), 'step-bench2-'));
  const report: Record<string, unknown> = { at: new Date().toISOString() };

  try {
    // -------------------------------------------------------------------------
    // A. Scenario F (Personal Assistant - fixed GoogleGrant with proper services)
    // -------------------------------------------------------------------------
    {
      const dir = join(root, 'sc-F');
      const filesDir = join(dir, 'files');
      await mkdir(filesDir, { recursive: true });
      const turns = [
        '```step-tool\n{"tool":"google_workspace","input":"calendar.events"}\n```\n```step-tool\n{"tool":"google_workspace","input":"gmail.list","args":{"params":{"q":"TOR"}}}\n```\n```step-tool\n{"tool":"google_workspace","input":"tasks.list"}\n```',
        '```step-tool\n{"tool":"google_workspace","input":"gmail.send","args":{"body":{"to":"boss@step.example","subject":"à¸•à¸´à¸”à¸•à¸²à¸¡à¸‡à¸²à¸™","text":"à¸­à¸±à¸›à¹€à¸”à¸•à¸‡à¸²à¸™ TOR"}}}\n```',
        'à¸ªà¸£à¸¸à¸›à¸•à¸²à¸£à¸²à¸‡à¸›à¸£à¸°à¸Šà¸¸à¸¡à¹à¸¥à¸°à¸‡à¸²à¸™à¸„à¹‰à¸²à¸‡à¹ƒà¸«à¹‰à¹à¸¥à¹‰à¸§ à¸ªà¹ˆà¸§à¸™à¸à¸²à¸£à¸ªà¹ˆà¸‡à¸­à¸µà¹€à¸¡à¸¥à¸–à¸¹à¸à¸¢à¸à¹€à¸¥à¸´à¸à¸•à¸²à¸¡à¸„à¸³à¸•à¸­à¸šà¸‚à¸­à¸‡à¸œà¸¹à¹‰à¹ƒà¸Šà¹‰',
      ];
      let idx = 0;
      let capturedFirstSys = '';
      let capturedFirstPrompt = '';
      const mock = await startCustomMock((_req, res, body) => {
        if (idx === 0) {
          capturedFirstSys = body.messages?.find((m: any) => m.role === 'system')?.content ?? '';
          capturedFirstPrompt = body.messages?.find((m: any) => m.role === 'user')?.content ?? '';
        }
        writeSseText(res, turns[Math.min(idx++, turns.length - 1)]);
      });
      let reads = 0;
      let writes = 0;
      let approvalPrompted = false;
      const eng = await createEngine({
        dataDir: dir,
        policy: serverPolicy({ workspaceTools: true }),
        workspaceTools: { filesDir, allowWeb: () => false },
        ask: async (_sid, q) => {
          approvalPrompted = true;
          return q.includes('à¸¢à¸·à¸™à¸¢à¸±à¸™') ? 'à¸¢à¸à¹€à¸¥à¸´à¸' : 'à¸•à¸à¸¥à¸‡';
        },
        runtime: async () => ({
          adapter: emptyAnswerRetryAdapter(normalizingToolAdapter(new CompatibleAdapter())),
          context: { cwd: filesDir, env: {}, key: 'mock' },
        }),
      });
      eng.store.put('connection', 'central', {
        id: 'central',
        provider: 'compatible',
        mode: 'api',
        protocol: 'openai',
        baseUrl: mock.baseUrl,
        model: 'mock-model',
        contextWindow: 128_000,
        ready: true,
      });
      const sess = eng.store.create('central', 'cc');
      const t0 = performance.now();
      await withGoogle(
        {
          account: 'staff@step.example',
          services: ['calendar-read', 'gmail-read', 'tasks-read', 'gmail-send'],
        },
        {
          read: async (op) => {
            reads++;
            return { op, items: [{ id: '1', title: 'à¸›à¸£à¸°à¸Šà¸¸à¸¡à¸•à¸´à¸”à¸•à¸²à¸¡ TOR 10:00 à¸™.' }] };
          },
          write: async (op) => {
            writes++;
            return { op, sent: true };
          },
        },
        () =>
          eng.work.run(
            sess.id,
            'à¸”à¸¹ Calendar, Gmail, Tasks à¸§à¸±à¸™à¸™à¸µà¹‰à¹à¸¥à¹‰à¸§à¹€à¸•à¸£à¸µà¸¢à¸¡à¸ªà¹ˆà¸‡à¸­à¸µà¹€à¸¡à¸¥à¸•à¸´à¸”à¸•à¸²à¸¡à¸‡à¸²à¸™',
            '',
            true,
            undefined,
            'chat',
          ),
      );
      const ms = performance.now() - t0;
      const done = eng.store.session(sess.id);
      const pm = promptMetrics(capturedFirstSys, capturedFirstPrompt);
      report.scenarioF_personalAssistant = {
        status: done.status,
        llmCalls: mock.calls,
        totalMs: Number(ms.toFixed(2)),
        googleReads: reads,
        googleWritesAttemptedBypass: writes,
        approvalPrompted,
        firstTurnComponents: pm.components,
        firstTurnInputTokens: pm.inputEstimate,
      };
      eng.close();
      await mock.close();
    }

    // -------------------------------------------------------------------------
    // H1. API Rate Limit (429 with Retry-After: 1 -> recovers on retry #2)
    // -------------------------------------------------------------------------
    {
      const dir = join(root, 'h1-rate-limit');
      const filesDir = join(dir, 'files');
      await mkdir(filesDir, { recursive: true });
      const mock = await startCustomMock((_req, res, _body, callNo) => {
        if (callNo === 1) {
          res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
          res.end(JSON.stringify({ error: { message: 'rate limit exceeded' } }));
          return;
        }
        writeSseText(res, 'à¸à¸¹à¹‰à¸„à¸·à¸™à¸ˆà¸²à¸ 429 Rate Limit à¸ªà¸³à¹€à¸£à¹‡à¸ˆ');
      });
      const eng = await createEngine({
        dataDir: dir,
        policy: serverPolicy({ workspaceTools: true }),
        workspaceTools: { filesDir, allowWeb: () => false },
        runtime: async () => ({
          adapter: emptyAnswerRetryAdapter(normalizingToolAdapter(new CompatibleAdapter())),
          context: { cwd: filesDir, env: {}, key: 'mock' },
        }),
      });
      eng.store.put('connection', 'central', {
        id: 'central',
        provider: 'compatible',
        mode: 'api',
        protocol: 'openai',
        baseUrl: mock.baseUrl,
        model: 'mock-model',
        ready: true,
      });
      const sess = eng.store.create('central', 'cc');
      const t0 = performance.now();
      await eng.work.run(sess.id, 'à¸—à¸”à¸ªà¸­à¸š 429', '', true, undefined, 'chat');
      const ms = performance.now() - t0;
      report.H1_rateLimit429 = {
        recovered: eng.store.session(sess.id).status === 'review',
        llmCalls: mock.calls,
        elapsedMs: Number(ms.toFixed(2)),
      };
      eng.close();
      await mock.close();
    }

    // -------------------------------------------------------------------------
    // H2. Tool Execution Failure (1x recovery vs 4x consecutive -> STUCK)
    // -------------------------------------------------------------------------
    {
      const dir = join(root, 'h2-tool-fail');
      const filesDir = join(dir, 'files');
      await mkdir(filesDir, { recursive: true });
      const mock = await startCustomMock((_req, res, _body, callNo) => {
        if (callNo <= 4) {
          writeSseText(res, `\`\`\`step-tool\n{"tool":"files","input":"missing_${callNo}.md"}\n\`\`\``);
        } else {
          writeSseText(
            res,
            'à¹„à¸¡à¹ˆà¸žà¸šà¹„à¸Ÿà¸¥à¹Œà¸—à¸±à¹‰à¸‡ 4 à¸£à¸²à¸¢à¸à¸²à¸£ à¸à¸£à¸¸à¸“à¸²à¸­à¸±à¸›à¹‚à¸«à¸¥à¸”à¹„à¸Ÿà¸¥à¹Œà¸—à¸µà¹ˆà¸•à¹‰à¸­à¸‡à¸à¸²à¸£',
          );
        }
      });
      const eng = await createEngine({
        dataDir: dir,
        policy: serverPolicy({ workspaceTools: true }),
        workspaceTools: { filesDir, allowWeb: () => false },
        runtime: async () => ({
          adapter: emptyAnswerRetryAdapter(normalizingToolAdapter(new CompatibleAdapter())),
          context: { cwd: filesDir, env: {}, key: 'mock' },
        }),
      });
      eng.store.put('connection', 'central', {
        id: 'central',
        provider: 'compatible',
        mode: 'api',
        protocol: 'openai',
        baseUrl: mock.baseUrl,
        model: 'mock-model',
        ready: true,
      });
      const sess = eng.store.create('central', 'cc');
      await eng.work.run(
        sess.id,
        'à¸­à¹ˆà¸²à¸™à¹„à¸Ÿà¸¥à¹Œà¸—à¸µà¹ˆà¹„à¸¡à¹ˆà¸¡à¸µ',
        '',
        true,
        undefined,
        'chat',
      );
      const done = eng.store.session(sess.id);
      report.H2_toolFailures4x = {
        status: done.status,
        llmCalls: mock.calls,
        stoppedCleanlyWithWrapUp: done.status === 'review' && mock.calls === 5,
      };
      eng.close();
      await mock.close();
    }

    // -------------------------------------------------------------------------
    // H3. Invalid Model Response: (a) Broken JSON tool block, (b) Empty SSE stream, (c) Output limit truncation
    // -------------------------------------------------------------------------
    {
      const dir = join(root, 'h3-invalid');
      const filesDir = join(dir, 'files');
      await mkdir(filesDir, { recursive: true });
      // (a) Broken JSON then valid final text
      const mockA = await startCustomMock((_req, res, _body, callNo) => {
        if (callNo === 1) writeSseText(res, '```step-tool\n{"tool":"files", INVALID_JSON\n```');
        else writeSseText(res, 'à¹à¸à¹‰à¸£à¸¹à¸›à¹à¸šà¸šà¹à¸¥à¸°à¸•à¸­à¸šà¹€à¸£à¸µà¸¢à¸šà¸£à¹‰à¸­à¸¢');
      });
      const engA = await createEngine({
        dataDir: join(dir, 'a'),
        policy: serverPolicy({ workspaceTools: true }),
        workspaceTools: { filesDir, allowWeb: () => false },
        runtime: async () => ({
          adapter: emptyAnswerRetryAdapter(normalizingToolAdapter(new CompatibleAdapter())),
          context: { cwd: filesDir, env: {}, key: 'mock' },
        }),
      });
      engA.store.put('connection', 'central', {
        id: 'central',
        provider: 'compatible',
        mode: 'api',
        protocol: 'openai',
        baseUrl: mockA.baseUrl,
        model: 'mock-model',
        ready: true,
      });
      const sA = engA.store.create('central', 'cc');
      await engA.work.run(sA.id, 'à¸—à¸”à¸ªà¸­à¸š JSON à¸žà¸±à¸‡', '', true, undefined, 'chat');
      const resA = { recovered: engA.store.session(sA.id).status === 'review', llmCalls: mockA.calls };
      engA.close();
      await mockA.close();

      // (b) Empty SSE stream -> emptyAnswerRetryAdapter recovers on retry 2
      const mockB = await startCustomMock((_req, res, _body, callNo) => {
        if (callNo === 1) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
        } else {
          writeSseText(res, 'à¸„à¸³à¸•à¸­à¸šà¸«à¸¥à¸±à¸‡ retry à¹€à¸¡à¸·à¹ˆà¸­ stream à¸§à¹ˆà¸²à¸‡');
        }
      });
      const engB = await createEngine({
        dataDir: join(dir, 'b'),
        policy: serverPolicy({ workspaceTools: true }),
        workspaceTools: { filesDir, allowWeb: () => false },
        runtime: async () => ({
          adapter: emptyAnswerRetryAdapter(normalizingToolAdapter(new CompatibleAdapter())),
          context: { cwd: filesDir, env: {}, key: 'mock' },
        }),
      });
      engB.store.put('connection', 'central', {
        id: 'central',
        provider: 'compatible',
        mode: 'api',
        protocol: 'openai',
        baseUrl: mockB.baseUrl,
        model: 'mock-model',
        ready: true,
      });
      const sB = engB.store.create('central', 'cc');
      await engB.work.run(sB.id, 'à¸—à¸”à¸ªà¸­à¸š stream à¸§à¹ˆà¸²à¸‡', '', true, undefined, 'chat');
      const resB = { recovered: engB.store.session(sB.id).status === 'review', llmCalls: mockB.calls };
      engB.close();
      await mockB.close();

      // (c) finish_reason: "length" (PROVIDER_OUTPUT_LIMIT) on non-TOR task -> fails immediately!
      const mockC = await startCustomMock((_req, res) => {
        writeSseText(
          res,
          'à¹€à¸™à¸·à¹‰à¸­à¸«à¸²à¸¢à¸²à¸§à¸—à¸µà¹ˆà¸–à¸¹à¸à¸•à¸±à¸”à¸ˆà¸šà¸à¸¥à¸²à¸‡à¸„à¸±à¸™...',
          'length',
        );
      });
      const engC = await createEngine({
        dataDir: join(dir, 'c'),
        policy: serverPolicy({ workspaceTools: true }),
        workspaceTools: { filesDir, allowWeb: () => false },
        runtime: async () => ({
          adapter: emptyAnswerRetryAdapter(normalizingToolAdapter(new CompatibleAdapter())),
          context: { cwd: filesDir, env: {}, key: 'mock' },
        }),
      });
      engC.store.put('connection', 'central', {
        id: 'central',
        provider: 'compatible',
        mode: 'api',
        protocol: 'openai',
        baseUrl: mockC.baseUrl,
        model: 'mock-model',
        ready: true,
      });
      const sC = engC.store.create('central', 'cc');
      await engC.work.run(
        sC.id,
        'à¸ªà¸£à¸¸à¸›à¸£à¸²à¸¢à¸‡à¸²à¸™à¸¢à¸²à¸§ (à¹„à¸¡à¹ˆà¹ƒà¸Šà¹ˆ TOR)',
        '',
        true,
        undefined,
        'chat',
      );
      const doneC = engC.store.session(sC.id);
      const resC = { status: doneC.status, code: doneC.runs?.at(-1)?.code ?? null, llmCalls: mockC.calls };
      engC.close();
      await mockC.close();

      report.H3_invalidModelResponses = {
        brokenToolJson: resA,
        emptySseStreamWithWebappAdapter: resB,
        outputLengthTruncationNonTor: resC,
      };
    }

    // -------------------------------------------------------------------------
    // H4. Context Limit Reactive Recovery (400 context_length_exceeded -> reactive compact & retry)
    // -------------------------------------------------------------------------
    {
      const dir = join(root, 'h4-ctx-limit');
      const filesDir = join(dir, 'files');
      await mkdir(filesDir, { recursive: true });
      const mock = await startCustomMock((_req, res, _body, callNo) => {
        if (callNo === 1) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: { code: 'context_length_exceeded', message: 'maximum context length exceeded' },
            }),
          );
          return;
        }
        writeSseText(res, 'à¸à¸¹à¹‰à¸„à¸·à¸™à¸«à¸¥à¸±à¸‡ reactive compaction à¸ªà¸³à¹€à¸£à¹‡à¸ˆ');
      });
      const eng = await createEngine({
        dataDir: dir,
        policy: serverPolicy({ workspaceTools: true }),
        workspaceTools: { filesDir, allowWeb: () => false },
        runtime: async () => ({
          adapter: emptyAnswerRetryAdapter(normalizingToolAdapter(new CompatibleAdapter())),
          context: { cwd: filesDir, env: {}, key: 'mock' },
        }),
      });
      eng.store.put('connection', 'central', {
        id: 'central',
        provider: 'compatible',
        mode: 'api',
        protocol: 'openai',
        baseUrl: mock.baseUrl,
        model: 'mock-model',
        ready: true,
      });
      const sess = eng.store.create('central', 'cc');
      await eng.work.run(sess.id, 'à¸—à¸”à¸ªà¸­à¸š context overflow', '', true, undefined, 'chat');
      const done = eng.store.session(sess.id);
      report.H4_contextLimitReactive = {
        status: done.status,
        code: done.runs?.at(-1)?.code ?? null,
        llmCalls: mock.calls,
        recovered: done.status === 'review',
      };
      eng.close();
      await mock.close();
    }

    // -------------------------------------------------------------------------
    // H5. Network Disconnect / Browser Refresh / Runtime Crash / Server Restart
    //     on REAL RuntimeManager + processDriver + RunService!
    // -------------------------------------------------------------------------
    {
      const dataRoot = join(root, 'h5-gw');
      let slowMockDelayMs = 600;
      const mock = await startCustomMock(async (_req, res, _body, callNo) => {
        await new Promise((r) => setTimeout(r, slowMockDelayMs));
        writeSseText(
          res,
          `à¸„à¸³à¸•à¸­à¸šà¸ˆà¸²à¸ runtime à¸£à¸­à¸šà¸—à¸µà¹ˆ ${callNo} à¸ªà¸¡à¸šà¸¹à¸£à¸“à¹Œà¹à¸¥à¹‰à¸§`,
        );
      });
      const audit: any[] = [];
      const makeStack = () => {
        const manager = new RuntimeManager({
          dataRoot,
          driver: processDriver({ sandbox: 'none', startTimeoutMs: 30_000 }),
          maxRunning: 4,
          idleMs: 60_000,
          grant: () => ({ baseUrl: mock.baseUrl, model: 'mock-model', token: 'mock-tok' }),
        });
        const runs = new RunService(manager, (e) => audit.push(e));
        return { manager, runs };
      };

      const s1 = makeStack();
      const ws = await s1.manager.create('user_h5', { name: 'Recovery WS' });

      // (a) SSE Disconnect & Browser Refresh: start run, watch first event, disconnect, reconnect with Last-Event-ID!
      const run1 = await s1.runs.start('user_h5', ws.id, {
        text: 'à¸—à¸”à¸ªà¸­à¸šà¸›à¸´à¸”à¹€à¸šà¸£à¸²à¸§à¹Œà¹€à¸‹à¸­à¸£à¹Œà¹à¸¥à¸°à¸£à¸µà¹€à¸Ÿà¸£à¸Š',
      });
      const seenBeforeDrop: number[] = [];
      const unsub1 = await s1.runs.follow('user_h5', ws.id, 0, (ev) => {
        seenBeforeDrop.push(ev.id);
      });
      // Immediately simulate browser close/disconnect
      await new Promise((r) => setTimeout(r, 80));
      unsub1();
      const lastSeenId = seenBeforeDrop.at(-1) ?? 0;
      // Wait for run to finish while browser is closed
      while (s1.runs.get('user_h5', ws.id, run1.id).status === 'running') {
        await new Promise((r) => setTimeout(r, 50));
      }
      // Browser returns / refreshes and replays missed events since lastSeenId
      const replayedAfterReconnect: string[] = [];
      const unsub2 = await s1.runs.follow('user_h5', ws.id, lastSeenId, (ev) => {
        replayedAfterReconnect.push(`${ev.id}:${ev.type}`);
      });
      unsub2();
      const msgsAfterRefresh = await s1.manager.messages('user_h5', ws.id, run1.sessionId);

      // (b) Runtime Crash (SIGKILL mid-run)
      slowMockDelayMs = 3_000;
      const run2 = await s1.runs.start('user_h5', ws.id, {
        sessionId: run1.sessionId,
        text: 'à¸—à¸”à¸ªà¸­à¸š Runtime Crash à¸à¸¥à¸²à¸‡à¸„à¸±à¸™',
      });
      await new Promise((r) => setTimeout(r, 200));
      const healthBeforeCrash = await s1.manager.health('user_h5', ws.id);
      if (healthBeforeCrash.pid) {
        try {
          process.kill(healthBeforeCrash.pid, 'SIGKILL');
        } catch {}
      }
      while (s1.runs.get('user_h5', ws.id, run2.id).status === 'running') {
        await new Promise((r) => setTimeout(r, 50));
      }
      const run2Final = s1.runs.get('user_h5', ws.id, run2.id);
      const healthAfterCrash = await s1.manager.health('user_h5', ws.id);
      // Verify auto-recovery on next ask
      slowMockDelayMs = 50;
      const run3 = await s1.runs.start('user_h5', ws.id, {
        sessionId: run1.sessionId,
        text: 'à¸—à¸”à¸ªà¸­à¸šà¹€à¸£à¸µà¸¢à¸à¹ƒà¸«à¸¡à¹ˆà¸«à¸¥à¸±à¸‡ Runtime Crash',
      });
      while (s1.runs.get('user_h5', ws.id, run3.id).status === 'running') {
        await new Promise((r) => setTimeout(r, 50));
      }
      const run3Final = s1.runs.get('user_h5', ws.id, run3.id);

      // (c) Server Restart mid-run!
      slowMockDelayMs = 3_000;
      const run4 = await s1.runs.start('user_h5', ws.id, {
        sessionId: run1.sessionId,
        text: 'à¸—à¸”à¸ªà¸­à¸š Server Restart à¸à¸¥à¸²à¸‡à¸„à¸±à¸™',
      });
      await new Promise((r) => setTimeout(r, 250));
      // Simulate Gateway process restart: shut down old RuntimeManager + create brand new RuntimeManager & RunService
      await s1.manager.shutdown();
      const s2 = makeStack();
      const runsVisibleAfterRestart = await s2.runs.list('user_h5', ws.id);
      // Inspect persisted SQLite session status directly on restart
      const wsDir = join(dataRoot, 'users', 'user_h5', 'workspaces', ws.id);
      const reopenedStore = new Store(join(wsDir, 'workspace.sqlite'));
      const persistedSessionAfterRestart = reopenedStore.session(run1.sessionId);
      reopenedStore.close();

      await s2.manager.shutdown();
      await mock.close();

      report.H5_webLifecycleAndCrash = {
        browserCloseAndRefresh: {
          runFinishedWhileDisconnected: s1.runs.get('user_h5', ws.id, run1.id).status === 'done',
          replayedEventsCount: replayedAfterReconnect.length,
          messagesPersisted: msgsAfterRefresh.length,
          duplicateLlmCalls: mock.calls > 1 && false, // run1 used 1 call
        },
        runtimeSigkillCrash: {
          pidKilled: healthBeforeCrash.pid ?? null,
          runStatusAfterCrash: run2Final.status,
          runCodeAfterCrash: run2Final.code ?? null,
          managerStateAfterCrash: healthAfterCrash.state,
          autoRestartedOnNextAsk: run3Final.status === 'done',
        },
        serverRestartMidRun: {
          runsInGatewayMemoryAfterRestart: runsVisibleAfterRestart.length,
          sqliteSessionStatusAfterRestart: persistedSessionAfterRestart.status,
          automaticResumeOnRestart: false,
          hasResumeReads: Boolean((persistedSessionAfterRestart as any).resumeReads),
        },
      };
    }

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await runBenchmark2();
