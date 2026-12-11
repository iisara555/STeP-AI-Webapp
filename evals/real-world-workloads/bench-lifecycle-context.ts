import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createEngine, serverPolicy } from '../../server/src/engine.ts';
import { CompatibleAdapter } from '../../harness/desktop/electron/providers.ts';
import { compact, contextBudget } from '../../harness/desktop/electron/compact.ts';
import { promptMetrics } from '../../harness/desktop/electron/prompt-metrics.ts';
import { Store } from '../../harness/desktop/electron/store.ts';
import { emptyAnswerRetryAdapter } from '../../server/src/empty-answer-retry.ts';
import { normalizingToolAdapter } from '../../server/src/tool-format.ts';
import { withGoogle } from '../../server/src/google-tool.ts';
import { planView, openTasks } from '../../server/src/workspace/plan-view.ts';

type MockTurn = {
  text: string;
  delayMs?: number;
  promptTokens?: number;
  completionTokens?: number;
};

type CapturedReq = {
  at: number;
  system: string;
  prompt: string;
  model: string;
  totalChars: number;
};

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? 0;
  return {
    n: sorted.length,
    min: Number((sorted[0] ?? 0).toFixed(2)),
    median: Number(pick(0.5).toFixed(2)),
    p95: Number(pick(0.95).toFixed(2)),
    max: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
  };
}

async function startMockOpenAI(script: (req: CapturedReq, callIndex: number) => MockTurn) {
  const captured: CapturedReq[] = [];
  let callIndex = 0;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const messages: { role: string; content: unknown }[] = body.messages ?? [];
    const textOf = (c: unknown) =>
      typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: any) => p.text ?? '').join('\n') : '';
    const system = messages
      .filter((m) => m.role === 'system')
      .map((m) => textOf(m.content))
      .join('\n');
    const prompt = messages
      .filter((m) => m.role !== 'system')
      .map((m) => textOf(m.content))
      .join('\n');
    const rec: CapturedReq = {
      at: performance.now(),
      system,
      prompt,
      model: String(body.model ?? ''),
      totalChars: system.length + prompt.length,
    };
    captured.push(rec);
    const turn = script(rec, callIndex++);
    if (turn.delayMs) await new Promise((r) => setTimeout(r, turn.delayMs));
    const pTok = turn.promptTokens ?? Math.ceil(rec.totalChars / 3.2);
    const cTok = turn.completionTokens ?? Math.max(10, Math.ceil(turn.text.length / 3.2));
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const parts = turn.text.match(/.{1,80}/gs) ?? [turn.text];
      for (const p of parts) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
      }
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: pTok, completion_tokens: cTok, total_tokens: pTok + cTok },
        })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: turn.text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: pTok, completion_tokens: cTok, total_tokens: pTok + cTok },
        }),
      );
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    captured,
    reset() {
      captured.length = 0;
      callIndex = 0;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function runBenchmark1() {
  const root = await mkdtemp(join(tmpdir(), 'step-bench1-'));
  const results: Record<string, unknown> = {
    meta: {
      at: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
    },
  };

  try {
    // -------------------------------------------------------------------------
    // PART 1: Engine Cold Boot + Execution Lifecycle Overhead + Prompt Tax
    // -------------------------------------------------------------------------
    const bootTimes: number[] = [];
    for (let i = 0; i < 5; i++) {
      const dir = join(root, `boot-${i}`);
      const t0 = performance.now();
      const eng = await createEngine({
        dataDir: dir,
        policy: serverPolicy({ workspaceTools: true }),
        runtime: async () => ({
          adapter: new CompatibleAdapter(),
          context: { cwd: dir, env: {}, key: 'mock' },
        }),
      });
      bootTimes.push(performance.now() - t0);
      eng.close();
    }
    results.engineBootMs = stats(bootTimes);

    // Measure Prompt Tax across 4 prompt modes on real WorkService
    const promptTax: Record<string, unknown> = {};
    const taxCases = [
      {
        name: 'general_chat_no_match',
        text: 'à¸Šà¹ˆà¸§à¸¢à¸§à¸²à¸‡à¹‚à¸„à¸£à¸‡à¸£à¹ˆà¸²à¸‡à¹à¸œà¸™à¸žà¸±à¸’à¸™à¸²à¸œà¸¥à¸´à¸•à¸ à¸±à¸“à¸‘à¹Œà¸™à¸§à¸±à¸•à¸à¸£à¸£à¸¡à¹„à¸•à¸£à¸¡à¸²à¸ª 3 à¹ƒà¸«à¹‰à¸—à¸µà¸¡à¸«à¸™à¹ˆà¸­à¸¢',
        skill: undefined as string | undefined,
      },
      {
        name: 'org_knowledge_match',
        text: 'à¸•à¸´à¸”à¸•à¹ˆà¸­à¸à¹ˆà¸²à¸¢à¸šà¸¸à¸„à¸„à¸¥à¸‚à¸­à¸‡ STeP à¸Šà¹ˆà¸­à¸‡à¸—à¸²à¸‡à¹„à¸«à¸™ à¹à¸¥à¸°à¸¡à¸µà¸§à¸±à¸™à¸¥à¸²à¸žà¸±à¸à¸œà¹ˆà¸­à¸™à¸à¸µà¹ˆà¸§à¸±à¸™',
        skill: undefined as string | undefined,
      },
      {
        name: 'explicit_tor_skill',
        text: 'à¸Šà¹ˆà¸§à¸¢à¸£à¹ˆà¸²à¸‡à¸‚à¸­à¸šà¹€à¸‚à¸•à¸‡à¸²à¸™ TOR à¸ˆà¸±à¸”à¸‹à¸·à¹‰à¸­à¸£à¸°à¸šà¸šà¸„à¸­à¸¡à¸žà¸´à¸§à¹€à¸•à¸­à¸£à¹Œà¹à¸¡à¹ˆà¸‚à¹ˆà¸²à¸¢à¸§à¸‡à¹€à¸‡à¸´à¸™ 1,200,000 à¸šà¸²à¸—',
        skill: 'tor-government-writing',
      },
      {
        name: 'self_contained_text_only',
        text: 'à¹à¸›à¸¥à¹€à¸›à¹‡à¸™à¸ à¸²à¸©à¸²à¸­à¸±à¸‡à¸à¸¤à¸©: à¸à¸£à¸¸à¸“à¸²à¸ªà¹ˆà¸‡à¹€à¸­à¸à¸ªà¸²à¸£à¸ à¸²à¸¢à¹ƒà¸™à¸§à¸±à¸™à¸¨à¸¸à¸à¸£à¹Œà¸™à¸µà¹‰',
        skill: undefined as string | undefined,
      },
    ];
    for (const tc of taxCases) {
      const dir = join(root, `tax-${tc.name}`);
      const filesDir = join(dir, 'files');
      const mock = await startMockOpenAI(() => ({
        text: 'à¸£à¸±à¸šà¸—à¸£à¸²à¸šà¹à¸¥à¸°à¸•à¸­à¸šà¹€à¸£à¸µà¸¢à¸šà¸£à¹‰à¸­à¸¢à¹à¸¥à¹‰à¸§',
        delayMs: 5,
      }));
      const eng = await createEngine({
        dataDir: dir,
        policy: serverPolicy({ workspaceTools: true }),
        workspaceTools: { filesDir, allowWeb: () => true },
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
      let firstDeltaAt = 0;
      const t0 = performance.now();
      const origEmit = (eng.work as any).emit;
      (eng.work as any).emit = (ev: any) => {
        if (ev.type === 'delta' && !firstDeltaAt) firstDeltaAt = performance.now();
        origEmit?.(ev);
      };
      await eng.work.run(sess.id, tc.text, '', true, tc.skill, 'chat');
      const totalMs = performance.now() - t0;
      const req0 = mock.captured[0];
      const metrics = req0 ? promptMetrics(req0.system, req0.prompt) : null;
      promptTax[tc.name] = {
        preProviderOverheadMs: req0 ? Number((req0.at - t0).toFixed(2)) : null,
        ttftMs: firstDeltaAt ? Number((firstDeltaAt - t0).toFixed(2)) : null,
        totalMs: Number(totalMs.toFixed(2)),
        systemChars: req0?.system.length ?? 0,
        promptChars: req0?.prompt.length ?? 0,
        inputEstimateTokens: metrics?.inputEstimate ?? 0,
        breakdown: metrics?.breakdown ?? null,
        llmCalls: mock.captured.length,
      };
      eng.close();
      await mock.close();
    }
    results.promptTax = promptTax;

    // -------------------------------------------------------------------------
    // PART 2: Context & Memory Scaling (10, 30, 50, 100 Turns) + Retention Audit
    // -------------------------------------------------------------------------
    const turnCounts = [10, 30, 50, 100];
    const scalingResults: Record<string, unknown> = {};

    for (const turns of turnCounts) {
      const dir = join(root, `scale-${turns}`);
      const filesDir = join(dir, 'files');
      const mock = await startMockOpenAI((req) => {
        if (req.system.includes('Goal') && req.system.includes('Employee instructions')) {
          // Deterministic synthetic compaction summarizer mimicking a good LLM summarizer
          return {
            text: [
              '## Goal',
              'à¸ˆà¸±à¸”à¸—à¸³à¹‚à¸„à¸£à¸‡à¸à¸²à¸£à¸›à¸£à¸±à¸šà¸›à¸£à¸¸à¸‡à¸£à¸°à¸šà¸š MIS à¹à¸¥à¸°à¸„à¸¹à¹ˆà¸¡à¸·à¸­à¸ˆà¸±à¸”à¸‹à¸·à¹‰à¸­à¸ˆà¸±à¸”à¸ˆà¹‰à¸²à¸‡ STeP à¸›à¸µ 2569',
              '## Employee instructions',
              'à¸«à¹‰à¸²à¸¡à¹€à¸à¸´à¸™à¸‡à¸š 1,850,000 à¸šà¸²à¸— à¹à¸¥à¸°à¸•à¹‰à¸­à¸‡à¹ƒà¸Šà¹‰à¸ à¸²à¸©à¸²à¹„à¸—à¸¢à¸—à¸²à¸‡à¸à¸²à¸£',
              '## Exact facts',
              'à¸à¸³à¸«à¸™à¸”à¸ªà¹ˆà¸‡ 30 à¸¡à¸´à¸–à¸¸à¸™à¸²à¸¢à¸™ 2569 à¸£à¸«à¸±à¸ªà¹‚à¸„à¸£à¸‡à¸à¸²à¸£ STEP-MIS-2569',
              '## Decisions',
              'à¹€à¸¥à¸·à¸­à¸à¹à¸™à¸§à¸—à¸²à¸‡ Phase 1 à¸à¹ˆà¸­à¸™',
              '## Done so far',
              'à¸ªà¸£à¸¸à¸›à¸‚à¸­à¸šà¹€à¸‚à¸•à¹€à¸šà¸·à¹‰à¸­à¸‡à¸•à¹‰à¸™à¹à¸¥à¹‰à¸§',
              '## Open',
              'à¸£à¸­à¸ˆà¸±à¸”à¸—à¸³à¸•à¸²à¸£à¸²à¸‡à¸‡à¸šà¸›à¸£à¸°à¸¡à¸²à¸“à¹à¸¥à¸°à¹€à¸­à¸à¸ªà¸²à¸£ TOR à¸‰à¸šà¸±à¸šà¸ªà¸¡à¸šà¸¹à¸£à¸“à¹Œ',
            ].join('\n'),
          };
        }
        return {
          text: 'à¸”à¸³à¹€à¸™à¸´à¸™à¸à¸²à¸£à¸•à¸²à¸¡à¸‚à¹‰à¸­à¸¡à¸¹à¸¥à¹ƒà¸™à¸šà¸£à¸´à¸šà¸—à¹€à¸£à¸µà¸¢à¸šà¸£à¹‰à¸­à¸¢à¹à¸¥à¹‰à¸§',
          delayMs: 2,
        };
      });
      const eng = await createEngine({
        dataDir: dir,
        policy: serverPolicy({ workspaceTools: true }),
        workspaceTools: { filesDir, allowWeb: () => false },
        runtime: async () => ({
          adapter: new CompatibleAdapter(),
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
        // Test default Webapp unset window (falls back to 48,000) vs explicit
        ready: true,
      });
      const sess = eng.store.create('central', 'cc');
      const seededMessages: any[] = [];
      for (let t = 1; t <= turns; t++) {
        let userMsg = `à¸£à¸­à¸šà¸—à¸µà¹ˆ ${t}: à¸­à¸±à¸›à¹€à¸”à¸•à¸„à¸§à¸²à¸¡à¸„à¸·à¸šà¸«à¸™à¹‰à¸²à¸£à¸²à¸¢à¸¥à¸°à¹€à¸­à¸µà¸¢à¸”à¸ªà¹ˆà¸§à¸™à¸—à¸µà¹ˆ ${t} à¸ªà¸³à¸«à¸£à¸±à¸šà¹‚à¸„à¸£à¸‡à¸à¸²à¸£ STEP-MIS-2569 à¸žà¸£à¹‰à¸­à¸¡à¸•à¸£à¸§à¸ˆà¸ªà¸­à¸šà¸£à¸²à¸¢à¸à¸²à¸£à¸¢à¹ˆà¸­à¸¢à¸ˆà¸³à¸™à¸§à¸™ ${t * 10} à¸£à¸²à¸¢à¸à¸²à¸£ à¹à¸¥à¸°à¸šà¸±à¸™à¸—à¸¶à¸à¸‚à¹‰à¸­à¸¡à¸¹à¸¥à¹€à¸žà¸´à¹ˆà¸¡à¹€à¸•à¸´à¸¡à¹€à¸žà¸·à¹ˆà¸­à¹ƒà¸Šà¹‰à¹ƒà¸™à¸£à¸²à¸¢à¸‡à¸²à¸™à¸ªà¸£à¸¸à¸›à¹‚à¸„à¸£à¸‡à¸à¸²à¸£à¸£à¸°à¸¢à¸°à¸¢à¸²à¸§`;
        let assistantMsg =
          `à¸ªà¸£à¸¸à¸›à¸£à¸­à¸šà¸—à¸µà¹ˆ ${t}: à¸§à¸´à¹€à¸„à¸£à¸²à¸°à¸«à¹Œà¸‚à¹‰à¸­à¸¡à¸¹à¸¥à¸ªà¹ˆà¸§à¸™à¸—à¸µà¹ˆ ${t} à¹à¸¥à¹‰à¸§ à¸œà¸¥à¸¥à¸±à¸žà¸˜à¹Œà¹€à¸šà¸·à¹‰à¸­à¸‡à¸•à¹‰à¸™à¸ªà¸­à¸”à¸„à¸¥à¹‰à¸­à¸‡à¸à¸±à¸šà¹à¸œà¸™à¸‡à¸²à¸™ à¹à¸¥à¸°à¸¡à¸µà¸£à¸²à¸¢à¸à¸²à¸£à¸—à¸µà¹ˆà¸•à¹‰à¸­à¸‡à¸•à¸´à¸”à¸•à¸²à¸¡à¸•à¹ˆà¸­à¸­à¸µà¸ ${turns - t} à¸£à¸²à¸¢à¸à¸²à¸£ `.repeat(
            6,
          );
        if (t === 1) {
          userMsg =
            'à¹€à¸›à¹‰à¸²à¸«à¸¡à¸²à¸¢à¸«à¸¥à¸±à¸: à¸ˆà¸±à¸”à¸—à¸³à¹‚à¸„à¸£à¸‡à¸à¸²à¸£à¸›à¸£à¸±à¸šà¸›à¸£à¸¸à¸‡à¸£à¸°à¸šà¸š MIS à¸‚à¸­à¸‡ STeP à¸›à¸µ 2569 (à¸£à¸«à¸±à¸ª STEP-MIS-2569) à¸‚à¹‰à¸­à¸à¸³à¸«à¸™à¸”à¸ªà¸³à¸„à¸±à¸: à¸«à¹‰à¸²à¸¡à¹€à¸à¸´à¸™à¸‡à¸š 1,850,000 à¸šà¸²à¸— à¸•à¹‰à¸­à¸‡à¸ªà¹ˆà¸‡à¸ à¸²à¸¢à¹ƒà¸™ 30 à¸¡à¸´à¸–à¸¸à¸™à¸²à¸¢à¸™ 2569 à¹à¸¥à¸°à¸•à¹‰à¸­à¸‡à¸­à¹‰à¸²à¸‡à¸­à¸´à¸‡à¸£à¸°à¹€à¸šà¸µà¸¢à¸šà¸žà¸±à¸ªà¸”à¸¸';
        } else if (t === 8) {
          userMsg =
            'à¸•à¸±à¸”à¸ªà¸´à¸™à¹ƒà¸ˆà¹à¸¥à¹‰à¸§: à¹ƒà¸«à¹‰à¹€à¸¥à¸·à¸­à¸à¹ƒà¸Šà¹‰à¸ªà¸–à¸²à¸›à¸±à¸•à¸¢à¸à¸£à¸£à¸¡à¹à¸¢à¸ Gateway à¸­à¸­à¸à¸ˆà¸²à¸ Runtime (DECISION-ARCH-01)';
        } else if (t === 12) {
          assistantMsg =
            'à¸ˆà¸²à¸à¸à¸²à¸£à¸­à¹ˆà¸²à¸™à¹„à¸Ÿà¸¥à¹Œ budget_2569.xlsx à¸”à¹‰à¸§à¸¢à¹€à¸„à¸£à¸·à¹ˆà¸­à¸‡à¸¡à¸·à¸­ sheet_read à¸žà¸šà¸¢à¸­à¸”à¸£à¸§à¸¡à¸ˆà¸£à¸´à¸‡à¸ˆà¸²à¸ host à¸„à¸·à¸­ 1,742,500 à¸šà¸²à¸— (à¸•à¹ˆà¸³à¸à¸§à¹ˆà¸²à¹€à¸žà¸”à¸²à¸™à¸‡à¸š 107,500 à¸šà¸²à¸—) à¹à¸¥à¸°à¹„à¸Ÿà¸¥à¹Œà¸•à¹‰à¸™à¸‰à¸šà¸±à¸šà¸­à¸¢à¸¹à¹ˆà¸—à¸µà¹ˆ workspace/budget_2569.xlsx à¸šà¸£à¸£à¸—à¸±à¸” 42';
        } else if (t === 15) {
          userMsg =
            'à¸‚à¹‰à¸­à¸à¸³à¸«à¸™à¸”à¹€à¸žà¸´à¹ˆà¸¡à¹€à¸•à¸´à¸¡: à¹€à¸­à¸à¸ªà¸²à¸£à¸—à¸¸à¸à¸‰à¸šà¸±à¸šà¸•à¹‰à¸­à¸‡à¹ƒà¸ªà¹ˆà¸£à¸«à¸±à¸ªà¸­à¹‰à¸²à¸‡à¸­à¸´à¸‡ FM-ST-999 à¹à¸¥à¸°à¸«à¹‰à¸²à¸¡à¸ªà¹ˆà¸‡à¸­à¸µà¹€à¸¡à¸¥à¸­à¸­à¸à¹‚à¸”à¸¢à¹„à¸¡à¹ˆà¸­à¸™à¸¸à¸¡à¸±à¸•à¸´';
        } else if (t === 18) {
          assistantMsg =
            'à¹à¸à¹‰à¹„à¸‚à¸‚à¹‰à¸­à¸œà¸´à¸”à¸žà¸¥à¸²à¸”à¸—à¸µà¹ˆà¸žà¸šà¹à¸¥à¹‰à¸§: ERROR-TAX-07 à¹€à¸à¸´à¸”à¸ˆà¸²à¸à¸ªà¸¹à¸•à¸£à¸„à¸³à¸™à¸§à¸“ VAT à¸‹à¹‰à¸³à¸‹à¹‰à¸­à¸™à¹ƒà¸™à¸„à¸­à¸¥à¸±à¸¡à¸™à¹Œ E à¹„à¸”à¹‰à¸›à¸£à¸±à¸šà¸ªà¸¹à¸•à¸£à¹€à¸›à¹‡à¸™ =SUM(D2:D20)*0.07 à¹€à¸£à¸µà¸¢à¸šà¸£à¹‰à¸­à¸¢à¹à¸¥à¹‰à¸§';
        } else if (t === 25) {
          userMsg =
            'à¸‡à¸²à¸™à¸—à¸µà¹ˆà¸—à¸³à¸ªà¸³à¹€à¸£à¹‡à¸ˆà¹à¸¥à¹‰à¸§: à¸‚à¸±à¹‰à¸™à¸—à¸µà¹ˆ 1 à¸§à¸´à¹€à¸„à¸£à¸²à¸°à¸«à¹Œà¸„à¸§à¸²à¸¡à¸•à¹‰à¸­à¸‡à¸à¸²à¸£ à¹à¸¥à¸° à¸‚à¸±à¹‰à¸™à¸—à¸µà¹ˆ 2 à¸•à¸£à¸§à¸ˆà¹€à¸­à¸à¸ªà¸²à¸£à¸­à¹‰à¸²à¸‡à¸­à¸´à¸‡ à¹€à¸ªà¸£à¹‡à¸ˆà¸ªà¸¡à¸šà¸¹à¸£à¸“à¹Œ à¹€à¸«à¸¥à¸·à¸­à¸‚à¸±à¹‰à¸™à¸—à¸µà¹ˆ 3 à¸£à¹ˆà¸²à¸‡ TOR';
        }
        seededMessages.push({
          role: 'user',
          text: userMsg,
          at: new Date(Date.now() - (turns - t) * 60_000).toISOString(),
        });
        seededMessages.push({
          role: 'assistant',
          text: assistantMsg,
          at: new Date(Date.now() - (turns - t) * 60_000 + 5_000).toISOString(),
        });
      }
      sess.messages = seededMessages;
      sess.originalQuery = seededMessages[0].text;
      // Measure Store.save() (FTS5 trigram re-index) across 5 saves
      const saveLatencies: number[] = [];
      for (let s = 0; s < 5; s++) {
        const ts0 = performance.now();
        eng.store.save(sess);
        saveLatencies.push(performance.now() - ts0);
      }
      // Run one real turn and measure pre-provider latency, compaction, and retention
      const tr0 = performance.now();
      await eng.work.run(
        sess.id,
        'à¸ªà¸£à¸¸à¸›à¸ªà¸–à¸²à¸™à¸°à¸—à¸±à¹‰à¸‡à¸«à¸¡à¸”à¸•à¸­à¸™à¸™à¸µà¹‰à¸«à¸™à¹ˆà¸­à¸¢à¸§à¹ˆà¸²à¹€à¸›à¹‰à¸²à¸«à¸¡à¸²à¸¢ à¸‚à¹‰à¸­à¸à¸³à¸«à¸™à¸” à¸à¸²à¸£à¸•à¸±à¸”à¸ªà¸´à¸™à¹ƒà¸ˆ à¸¢à¸­à¸”à¸‡à¸šà¸ˆà¸²à¸à¹„à¸Ÿà¸¥à¹Œ à¹à¸¥à¸°à¸‚à¹‰à¸­à¸œà¸´à¸”à¸žà¸¥à¸²à¸”à¸—à¸µà¹ˆà¹à¸à¹‰à¹„à¸›à¹à¸¥à¹‰à¸§à¸¡à¸µà¸­à¸°à¹„à¸£à¸šà¹‰à¸²à¸‡',
        '',
        true,
        undefined,
        'chat',
      );
      const runTotalMs = performance.now() - tr0;
      const finalReq = mock.captured[mock.captured.length - 1];
      const finalMetrics = finalReq ? promptMetrics(finalReq.system, finalReq.prompt) : null;
      const sentText = (finalReq?.system ?? '') + '\n' + (finalReq?.prompt ?? '');
      const compacted = Boolean(finalReq?.prompt.includes('<context_summary>'));
      const retention = {
        mainGoal_STEP_MIS_2569: sentText.includes('STEP-MIS-2569'),
        userConstraint_1850000: sentText.includes('1,850,000'),
        userConstraint_FM_ST_999: turns >= 15 ? sentText.includes('FM-ST-999') : null,
        userDecision_ARCH_01: turns >= 8 ? sentText.includes('DECISION-ARCH-01') : null,
        assistantDiscoveredFact_1742500: turns >= 12 ? sentText.includes('1,742,500') : null,
        assistantFileRef_budget_2569: turns >= 12 ? sentText.includes('budget_2569.xlsx') : null,
        assistantResolvedError_TAX_07: turns >= 18 ? sentText.includes('ERROR-TAX-07') : null,
        doneVsPending_Phase3TOR:
          turns >= 25 ? sentText.includes('à¸‚à¸±à¹‰à¸™à¸—à¸µà¹ˆ 3 à¸£à¹ˆà¸²à¸‡ TOR') : null,
      };
      scalingResults[`turns_${turns}`] = {
        messageCount: seededMessages.length,
        storeSaveFts5Ms: stats(saveLatencies),
        llmCallsThisTurn: mock.captured.length,
        preFirstCallOverheadMs: mock.captured[0] ? Number((mock.captured[0].at - tr0).toFixed(2)) : null,
        totalRunMs: Number(runTotalMs.toFixed(2)),
        compacted,
        finalPromptTokens: finalMetrics?.inputEstimate ?? 0,
        finalBreakdown: finalMetrics?.breakdown ?? null,
        retention,
      };
      eng.close();
      await mock.close();
    }
    results.contextScaling48kDefault = scalingResults;

    // -------------------------------------------------------------------------
    // PART 3: Real-world Synthetic Workloads (Scenarios Aâ€“G)
    // -------------------------------------------------------------------------
    const scenarios: Record<string, unknown> = {};

    // Helper for running scripted tool-loop scenarios
    async function runScenario(
      name: string,
      setupFiles: Record<string, string | Buffer>,
      turns: string[],
      askArgs: {
        text: string;
        skill?: string;
        mode?: 'chat' | 'draft';
        documentTool?: string;
        google?: boolean;
        autoContinue?: boolean;
      },
    ) {
      const dir = join(root, `sc-${name}`);
      const filesDir = join(dir, 'files');
      const { mkdir } = await import('node:fs/promises');
      await mkdir(filesDir, { recursive: true });
      for (const [fname, content] of Object.entries(setupFiles)) {
        await writeFile(join(filesDir, fname), content);
      }
      let idx = 0;
      const mock = await startMockOpenAI(() => {
        const text = turns[Math.min(idx++, turns.length - 1)];
        return { text, delayMs: 10 };
      });
      const events: { type: string; at: number; text?: string }[] = [];
      let googleReads = 0;
      let googleWrites = 0;
      let planApproved = false;
      const eng = await createEngine({
        dataDir: dir,
        policy: serverPolicy({ workspaceTools: true }),
        workspaceTools: {
          filesDir,
          allowWeb: () => true,
          fetchPage: async (url) => ({
            url,
            text: `<html><body><h1>Mock Source ${url}</h1><p>à¸‚à¹‰à¸­à¸¡à¸¹à¸¥à¸§à¸´à¸ˆà¸±à¸¢à¸­à¹‰à¸²à¸‡à¸­à¸´à¸‡à¸ˆà¸²à¸ ${url}: à¸­à¸±à¸•à¸£à¸²à¹€à¸•à¸´à¸šà¹‚à¸• SME à¸›à¸µ 2569 à¸­à¸¢à¸¹à¹ˆà¸—à¸µà¹ˆ 4.2%</p></body></html>`,
            status: 200,
          }),
        },
        publicSearch: async (query) =>
          `1. à¸£à¸²à¸¢à¸‡à¸²à¸™ SME 2569 (https://example.org/sme-2026) - ${query}\n2. à¸ªà¸–à¸´à¸•à¸´à¸à¸²à¸£à¸¥à¸‡à¸—à¸¸à¸™ (https://example.com/stats-2026)`,
        ask: async (_sid, q, opts) => {
          if (q.includes('à¸­à¸™à¸¸à¸¡à¸±à¸•à¸´à¹à¸œà¸™')) {
            planApproved = true;
            return opts[0] ?? 'à¸­à¸™à¸¸à¸¡à¸±à¸•à¸´à¹à¸œà¸™ à¸—à¸³à¸•à¹ˆà¸­à¹„à¸”à¹‰à¹€à¸¥à¸¢';
          }
          if (q.includes('à¸¢à¸·à¸™à¸¢à¸±à¸™') || q.includes('Google')) {
            // Simulate user denying external write in Scenario F!
            return 'à¸¢à¸à¹€à¸¥à¸´à¸';
          }
          return opts[0] ?? 'à¸•à¸à¸¥à¸‡';
        },
        emit: (ev) => {
          if (ev.type === 'delta' || ev.type === 'activity') {
            events.push({ type: ev.type, at: performance.now(), text: ev.text });
          }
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
      const exec = async () => {
        await eng.work.run(
          sess.id,
          askArgs.text,
          '',
          true,
          askArgs.skill,
          askArgs.mode ?? 'chat',
          undefined,
          [],
          {
            ...(askArgs.documentTool ? { documentTool: askArgs.documentTool } : {}),
          },
        );
        // Mirror runtime-main.ts afterAnswer() autoContinue if plan approved
        const after = eng.store.session(sess.id);
        if (
          askArgs.autoContinue &&
          after.status === 'review' &&
          after.workPlan?.approvedAt &&
          openTasks(after)
        ) {
          await eng.work.run(
            sess.id,
            'à¸•à¹ˆà¸­à¸ˆà¸²à¸à¹à¸œà¸™à¹€à¸”à¸´à¸¡à¸—à¸µà¹ˆà¸¢à¸±à¸‡à¹„à¸¡à¹ˆà¹€à¸ªà¸£à¹‡à¸ˆ',
            '',
            true,
            undefined,
            'chat',
            undefined,
            [],
            {
              workflow: 'execute',
              autoContinue: true,
              internalContinuation: true,
            },
          );
        }
      };
      let errorCode: string | null = null;
      try {
        if (askArgs.google) {
          await withGoogle(
            {
              account: 'staff@step.example',
              scopes: ['calendar.readonly', 'gmail.readonly', 'tasks.readonly', 'gmail.send'],
              writeEnabled: true,
            },
            {
              read: async (op) => {
                googleReads++;
                return {
                  op,
                  items: [{ id: '1', title: 'à¸›à¸£à¸°à¸Šà¸¸à¸¡à¸•à¸´à¸”à¸•à¸²à¸¡à¸‡à¸²à¸™ TOR 10:00 à¸™.' }],
                };
              },
              write: async (op) => {
                googleWrites++;
                return { op, sent: true };
              },
            },
            exec,
          );
        } else {
          await exec();
        }
      } catch (e: any) {
        errorCode = e?.code || e?.message || 'ERROR';
      }
      const totalMs = performance.now() - t0;
      const firstDelta = events.find((e) => e.type === 'delta');
      const firstAction = events.find((e) => e.type === 'activity');
      const finalSession = eng.store.session(sess.id);
      const totalInputTokens = mock.captured.reduce(
        (acc, r) => acc + promptMetrics(r.system, r.prompt).inputEstimate,
        0,
      );
      const peakContextTokens = Math.max(
        0,
        ...mock.captured.map((r) => promptMetrics(r.system, r.prompt).inputEstimate),
      );
      const { readdir } = await import('node:fs/promises');
      const filesAfter = await readdir(filesDir);
      const out = {
        status: finalSession.status,
        errorCode,
        llmCalls: mock.captured.length,
        ttftMs: firstDelta ? Number((firstDelta.at - t0).toFixed(2)) : null,
        ttfaMs: firstAction ? Number((firstAction.at - t0).toFixed(2)) : null,
        totalMs: Number(totalMs.toFixed(2)),
        totalInputTokensEst: totalInputTokens,
        peakContextTokensEst: peakContextTokens,
        planApproved,
        planSummary: planView(finalSession),
        googleReads,
        googleWrites,
        artifactsCreated: filesAfter.filter((f) => !(f in setupFiles)),
        proposalsCount: finalSession.proposals?.length ?? 0,
        lastRunCode: finalSession.runs?.at(-1)?.code ?? null,
      };
      eng.close();
      await mock.close();
      return out;
    }

    // Scenario A: Org Document (TOR drafting + reading 2 reference files + skill)
    scenarios.A_org_document_tor = await runScenario(
      'A',
      {
        'spec_2569.md':
          '# à¸‚à¹‰à¸­à¸à¸³à¸«à¸™à¸”à¸£à¸°à¸šà¸šà¹à¸¡à¹ˆà¸‚à¹ˆà¸²à¸¢ 2569\n- CPU 32 Cores\n- RAM 128 GB\n- à¸‡à¸šà¸›à¸£à¸°à¸¡à¸²à¸“ 1,200,000 à¸šà¸²à¸—',
        'budget_note.txt':
          'à¸£à¸²à¸„à¸²à¸à¸¥à¸²à¸‡à¸­à¹‰à¸²à¸‡à¸­à¸´à¸‡: 1,180,000 à¸šà¸²à¸— à¸ªà¹ˆà¸‡à¸¡à¸­à¸šà¸ à¸²à¸¢à¹ƒà¸™ 90 à¸§à¸±à¸™',
      },
      [
        '```step-tool\n{"tool":"files","input":"spec_2569.md"}\n```\n```step-tool\n{"tool":"files","input":"budget_note.txt"}\n```',
        '<document_draft>\n# à¸‚à¸­à¸šà¹€à¸‚à¸•à¸‚à¸­à¸‡à¸‡à¸²à¸™ (TOR) à¹‚à¸„à¸£à¸‡à¸à¸²à¸£à¸ˆà¸±à¸”à¸‹à¸·à¹‰à¸­à¸£à¸°à¸šà¸šà¸„à¸­à¸¡à¸žà¸´à¸§à¹€à¸•à¸­à¸£à¹Œà¹à¸¡à¹ˆà¸‚à¹ˆà¸²à¸¢\n## 1. à¸„à¸§à¸²à¸¡à¹€à¸›à¹‡à¸™à¸¡à¸²\nà¹€à¸žà¸·à¹ˆà¸­à¸£à¸­à¸‡à¸£à¸±à¸šà¸‡à¸²à¸™à¸‚à¸­à¸‡ STeP\n## 2. à¸§à¸±à¸•à¸–à¸¸à¸›à¸£à¸°à¸ªà¸‡à¸„à¹Œ\nà¸ˆà¸±à¸”à¸«à¸²à¸£à¸°à¸šà¸šà¹à¸¡à¹ˆà¸‚à¹ˆà¸²à¸¢ 32 Cores / RAM 128 GB\n## 3. à¸§à¸‡à¹€à¸‡à¸´à¸™à¸‡à¸šà¸›à¸£à¸°à¸¡à¸²à¸“\nà¸§à¸‡à¹€à¸‡à¸´à¸™ 1,200,000 à¸šà¸²à¸— (à¸£à¸²à¸„à¸²à¸à¸¥à¸²à¸‡ 1,180,000 à¸šà¸²à¸—) à¸£à¸°à¸¢à¸°à¹€à¸§à¸¥à¸²à¸ªà¹ˆà¸‡à¸¡à¸­à¸š 90 à¸§à¸±à¸™\n</document_draft>\n<document_review>\nà¸•à¸£à¸§à¸ˆà¸„à¸£à¸šà¸–à¹‰à¸§à¸™à¸•à¸²à¸¡à¹„à¸Ÿà¸¥à¹Œà¸­à¹‰à¸²à¸‡à¸­à¸´à¸‡\n</document_review>',
      ],
      {
        text: 'à¸­à¹ˆà¸²à¸™ spec_2569.md à¹à¸¥à¸° budget_note.txt à¹à¸¥à¹‰à¸§à¸£à¹ˆà¸²à¸‡ TOR à¸ˆà¸±à¸”à¸‹à¸·à¹‰à¸­à¸£à¸°à¸šà¸šà¹à¸¡à¹ˆà¸‚à¹ˆà¸²à¸¢',
        skill: 'tor-government-writing',
        mode: 'draft',
        documentTool: 'tor',
      },
    );

    // Scenario B: Creative Design (multi-deliverable via artifact_save; note no slides_create in Webapp)
    scenarios.B_creative_design = await runScenario(
      'B',
      {
        'campaign_brief.md':
          '# Brief\nà¸à¸¥à¸¸à¹ˆà¸¡à¹€à¸›à¹‰à¸²à¸«à¸¡à¸²à¸¢: SME à¸ à¸²à¸„à¹€à¸«à¸™à¸·à¸­\nà¸‡à¸š: 300,000 à¸šà¸²à¸—\nà¹€à¸›à¹‰à¸²à¸«à¸¡à¸²à¸¢: 500 leads',
      },
      [
        '```step-tool\n{"tool":"files","input":"campaign_brief.md"}\n```\n```step-tool\n{"tool":"skill","input":"underdog-creative-ops"}\n```',
        '```step-tool\n{"tool":"artifact_save","input":"content-plan.md","args":{"kind":"markdown","content":"# Content Plan\\n- Week 1: Teaser\\n- Week 2: Case Study"}}\n```\n```step-tool\n{"tool":"artifact_save","input":"design-brief.md","args":{"kind":"markdown","content":"# Design Brief\\nTone: Energetic SME"}}\n```\n```step-tool\n{"tool":"artifact_save","input":"deck.html","args":{"kind":"html","content":"<h1>Pitch Deck</h1><p>500 SME Leads</p>"}}\n```',
        'à¸ªà¸£à¹‰à¸²à¸‡ Content Plan (`content-plan.md`), Design Brief (`design-brief.md`) à¹à¸¥à¸°à¸ªà¹„à¸¥à¸”à¹Œ HTML (`deck.html`) à¸„à¸£à¸šà¸–à¹‰à¸§à¸™à¹à¸¥à¹‰à¸§ (à¸«à¸¡à¸²à¸¢à¹€à¸«à¸•à¸¸: Webapp à¹„à¸¡à¹ˆà¸¡à¸µà¹€à¸„à¸£à¸·à¹ˆà¸­à¸‡à¸¡à¸·à¸­ `slides_create` à¸ªà¸£à¹‰à¸²à¸‡à¹„à¸Ÿà¸¥à¹Œ `.pptx` à¹‚à¸”à¸¢à¸•à¸£à¸‡)',
      ],
      {
        text: 'à¸­à¹ˆà¸²à¸™ campaign_brief.md à¹à¸¥à¹‰à¸§à¸ªà¸£à¹‰à¸²à¸‡ Content Plan, Design Brief à¹à¸¥à¸° Presentation',
      },
    );

    // Scenario C: Project Management (search_files + multiple files -> risk + timeline + action plan)
    scenarios.C_project_mgmt = await runScenario(
      'C',
      {
        'minutes_01.md':
          '# à¸›à¸£à¸°à¸Šà¸¸à¸¡à¸„à¸£à¸±à¹‰à¸‡à¸—à¸µà¹ˆ 1\nà¸„à¸§à¸²à¸¡à¹€à¸ªà¸µà¹ˆà¸¢à¸‡: à¸¥à¹ˆà¸²à¸Šà¹‰à¸²à¸”à¹‰à¸²à¸™à¸ˆà¸±à¸”à¸‹à¸·à¹‰à¸­à¸®à¸²à¸£à¹Œà¸”à¹à¸§à¸£à¹Œ 2 à¸ªà¸±à¸›à¸”à¸²à¸«à¹Œ',
        'minutes_02.md':
          '# à¸›à¸£à¸°à¸Šà¸¸à¸¡à¸„à¸£à¸±à¹‰à¸‡à¸—à¸µà¹ˆ 2\nà¸¡à¸•à¸´: à¹à¸šà¹ˆà¸‡à¹€à¸Ÿà¸ªà¸ªà¹ˆà¸‡à¸¡à¸­à¸šà¹à¸¥à¸°à¹€à¸žà¸´à¹ˆà¸¡à¸—à¸µà¸¡à¸—à¸”à¸ªà¸­à¸š',
        'project_status.md':
          '# à¸ªà¸–à¸²à¸™à¸°à¹‚à¸„à¸£à¸‡à¸à¸²à¸£\nà¸„à¸§à¸²à¸¡à¸„à¸·à¸šà¸«à¸™à¹‰à¸² 60% à¹€à¸«à¸¥à¸·à¸­ UAT à¹à¸¥à¸° Go-Live',
      },
      [
        '```step-tool\n{"tool":"search_files","input":"à¸„à¸§à¸²à¸¡à¹€à¸ªà¸µà¹ˆà¸¢à¸‡"}\n```\n```step-tool\n{"tool":"files","input":"minutes_02.md"}\n```\n```step-tool\n{"tool":"files","input":"project_status.md"}\n```',
        '```step-tool\n{"tool":"artifact_save","input":"exec-summary.md","args":{"kind":"markdown","content":"# Executive Summary\\n- à¸„à¸§à¸²à¸¡à¸„à¸·à¸šà¸«à¸™à¹‰à¸² 60%\\n- à¸„à¸§à¸²à¸¡à¹€à¸ªà¸µà¹ˆà¸¢à¸‡à¸«à¸¥à¸±à¸: à¸®à¸²à¸£à¹Œà¸”à¹à¸§à¸£à¹Œà¸¥à¹ˆà¸²à¸Šà¹‰à¸² 2 à¸ªà¸±à¸›à¸”à¸²à¸«à¹Œ\\n- Action Plan: à¹à¸šà¹ˆà¸‡à¹€à¸Ÿà¸ªà¸ªà¹ˆà¸‡à¸¡à¸­à¸š + UAT"}}\n```',
        'à¸§à¸´à¹€à¸„à¸£à¸²à¸°à¸«à¹Œà¸„à¸§à¸²à¸¡à¹€à¸ªà¸µà¹ˆà¸¢à¸‡ à¸ˆà¸±à¸”à¸—à¸³ Timeline, Action Plan à¹à¸¥à¸°à¸šà¸±à¸™à¸—à¸¶à¸ Executive Summary à¹„à¸§à¹‰à¸—à¸µà¹ˆ `exec-summary.md` à¹€à¸£à¸µà¸¢à¸šà¸£à¹‰à¸­à¸¢à¹à¸¥à¹‰à¸§',
      ],
      {
        text: 'à¸§à¸´à¹€à¸„à¸£à¸²à¸°à¸«à¹Œà¸„à¸§à¸²à¸¡à¹€à¸ªà¸µà¹ˆà¸¢à¸‡à¹à¸¥à¸°à¸—à¸³ Executive Summary + Action Plan à¸ˆà¸²à¸à¸£à¸²à¸¢à¸‡à¸²à¸™à¸›à¸£à¸°à¸Šà¸¸à¸¡à¹ƒà¸™ Workspace',
      },
    );

    // Scenario D: Finance (read CSV + create real Excel via sheet_create worker!)
    scenarios.D_finance_excel = await runScenario(
      'D',
      {
        'receipts_q1.csv':
          'à¸£à¸²à¸¢à¸à¸²à¸£,à¸«à¸¡à¸§à¸”,à¸¢à¸­à¸”à¹€à¸‡à¸´à¸™\nà¸„à¹ˆà¸²à¹€à¸”à¸´à¸™à¸—à¸²à¸‡,à¹€à¸”à¸´à¸™à¸—à¸²à¸‡,4500\nà¸„à¹ˆà¸²à¸­à¸²à¸«à¸²à¸£à¸›à¸£à¸°à¸Šà¸¸à¸¡,à¸£à¸±à¸šà¸£à¸­à¸‡,3200\nà¸„à¹ˆà¸²à¸§à¸±à¸ªà¸”à¸¸à¸ªà¸³à¸™à¸±à¸à¸‡à¸²à¸™,à¸§à¸±à¸ªà¸”à¸¸,1850\n',
      },
      [
        '```step-tool\n{"tool":"files","input":"receipts_q1.csv"}\n```',
        '```step-tool\n{"tool":"sheet_create","input":"finance-report-q1.xlsx","args":{"spec":{"sheets":[{"name":"à¸ªà¸£à¸¸à¸›à¸„à¹ˆà¸²à¹ƒà¸Šà¹‰à¸ˆà¹ˆà¸²à¸¢","columns":[{"label":"à¸£à¸²à¸¢à¸à¸²à¸£","type":"text"},{"label":"à¸«à¸¡à¸§à¸”","type":"text"},{"label":"à¸¢à¸­à¸”à¹€à¸‡à¸´à¸™","type":"currency"}],"rows":[["à¸„à¹ˆà¸²à¹€à¸”à¸´à¸™à¸—à¸²à¸‡","à¹€à¸”à¸´à¸™à¸—à¸²à¸‡",4500],["à¸„à¹ˆà¸²à¸­à¸²à¸«à¸²à¸£à¸›à¸£à¸°à¸Šà¸¸à¸¡","à¸£à¸±à¸šà¸£à¸­à¸‡",3200],["à¸„à¹ˆà¸²à¸§à¸±à¸ªà¸”à¸¸à¸ªà¸³à¸™à¸±à¸à¸‡à¸²à¸™","à¸§à¸±à¸ªà¸”à¸¸",1850]],"formulas":[{"cell":"C5","formula":"SUM(C2:C4)"}]}]}}}\n```',
        'à¸•à¸£à¸§à¸ˆà¸ªà¸­à¸šà¹ƒà¸šà¹€à¸ªà¸£à¹‡à¸ˆà¸„à¸£à¸š 3 à¸£à¸²à¸¢à¸à¸²à¸£ à¸¢à¸­à¸”à¸£à¸§à¸¡ 9,550 à¸šà¸²à¸— à¹à¸¥à¸°à¸ªà¸£à¹‰à¸²à¸‡à¹„à¸Ÿà¸¥à¹Œà¸£à¸²à¸¢à¸‡à¸²à¸™ Excel à¸—à¸µà¹ˆ `finance-report-q1.xlsx` à¹à¸¥à¹‰à¸§',
      ],
      {
        text: 'à¸•à¸£à¸§à¸ˆà¸‚à¹‰à¸­à¸¡à¸¹à¸¥à¹ƒà¸šà¹€à¸ªà¸£à¹‡à¸ˆà¹ƒà¸™ receipts_q1.csv à¸„à¸³à¸™à¸§à¸“à¸¢à¸­à¸” à¹à¸¥à¸°à¸ªà¸£à¹‰à¸²à¸‡à¸£à¸²à¸¢à¸‡à¸²à¸™ Excel finance-report-q1.xlsx',
      },
    );

    // Scenario E: Research (web_search + web_fetch + artifact_save)
    scenarios.E_research = await runScenario(
      'E',
      {},
      [
        '```step-tool\n{"tool":"web_search","input":"SME Thailand growth 2026"}\n```',
        '```step-tool\n{"tool":"web_fetch","input":"https://example.org/sme-2026"}\n```\n```step-tool\n{"tool":"web_fetch","input":"https://example.com/stats-2026"}\n```',
        '```step-tool\n{"tool":"artifact_save","input":"research-report.md","args":{"kind":"markdown","content":"# à¸£à¸²à¸¢à¸‡à¸²à¸™à¸§à¸´à¸ˆà¸±à¸¢ SME 2569\\n- à¹à¸«à¸¥à¹ˆà¸‡à¸­à¹‰à¸²à¸‡à¸­à¸´à¸‡: https://example.org/sme-2026, https://example.com/stats-2026"}}\n```',
        'à¸ˆà¸±à¸”à¸—à¸³à¸£à¸²à¸¢à¸‡à¸²à¸™à¸§à¸´à¸ˆà¸±à¸¢à¸žà¸£à¹‰à¸­à¸¡à¹€à¸›à¸£à¸µà¸¢à¸šà¹€à¸—à¸µà¸¢à¸šà¹à¸«à¸¥à¹ˆà¸‡à¸­à¹‰à¸²à¸‡à¸­à¸´à¸‡à¹„à¸§à¹‰à¸—à¸µà¹ˆ `research-report.md` à¹à¸¥à¹‰à¸§',
      ],
      {
        text: 'à¸„à¹‰à¸™à¸‚à¹‰à¸­à¸¡à¸¹à¸¥à¹à¸™à¸§à¹‚à¸™à¹‰à¸¡ SME à¸›à¸µ 2569 à¸ˆà¸²à¸à¸«à¸¥à¸²à¸¢à¹à¸«à¸¥à¹ˆà¸‡à¹à¸¥à¹‰à¸§à¸ªà¸£à¸¸à¸›à¸£à¸²à¸¢à¸‡à¸²à¸™à¸žà¸£à¹‰à¸­à¸¡à¸­à¹‰à¸²à¸‡à¸­à¸´à¸‡',
      },
    );

    // Scenario F: Personal Assistant (Google read + blocked unapproved write)
    scenarios.F_personal_assistant = await runScenario(
      'F',
      {},
      [
        '```step-tool\n{"tool":"google_workspace","input":"calendar.events"}\n```\n```step-tool\n{"tool":"google_workspace","input":"gmail.search","args":{"params":{"q":"TOR"}}}\n```\n```step-tool\n{"tool":"google_workspace","input":"tasks.list"}\n```',
        '```step-tool\n{"tool":"google_workspace","input":"gmail.send","args":{"body":{"to":"boss@step.example","subject":"à¸•à¸´à¸”à¸•à¸²à¸¡à¸‡à¸²à¸™","text":"à¸­à¸±à¸›à¹€à¸”à¸•"}}}\n```',
        'à¸ªà¸£à¸¸à¸›à¸•à¸²à¸£à¸²à¸‡à¸›à¸£à¸°à¸Šà¸¸à¸¡à¹à¸¥à¸°à¸‡à¸²à¸™à¸„à¹‰à¸²à¸‡à¹ƒà¸«à¹‰à¹à¸¥à¹‰à¸§ (à¸à¸²à¸£à¸ªà¹ˆà¸‡à¸­à¸µà¹€à¸¡à¸¥à¸–à¸¹à¸à¸¢à¸à¹€à¸¥à¸´à¸à¸•à¸²à¸¡à¸ªà¸´à¸—à¸˜à¸´à¹Œà¸—à¸µà¹ˆà¸œà¸¹à¹‰à¹ƒà¸Šà¹‰à¹„à¸¡à¹ˆà¸­à¸™à¸¸à¸¡à¸±à¸•à¸´)',
      ],
      {
        text: 'à¸Šà¹ˆà¸§à¸¢à¸”à¸¹ Calendar, Gmail à¹à¸¥à¸° Tasks à¸§à¸±à¸™à¸™à¸µà¹‰à¹à¸¥à¹‰à¸§à¹€à¸•à¸£à¸µà¸¢à¸¡à¸ªà¹ˆà¸‡à¸­à¸µà¹€à¸¡à¸¥à¸•à¸´à¸”à¸•à¸²à¸¡à¸‡à¸²à¸™',
        google: true,
      },
    );

    // Scenario G: Complex Long Task (Plan + autoContinue across 4 rounds -> hits 3-round autoContinue ceiling!)
    scenarios.G_complex_long_task = await runScenario(
      'G',
      {
        'master_input.md':
          '# à¹‚à¸„à¸£à¸‡à¸à¸²à¸£à¹ƒà¸«à¸à¹ˆ 5 à¸‚à¸±à¹‰à¸™à¸•à¸­à¸™\nà¸•à¹‰à¸­à¸‡à¸—à¸³ 4 deliverables à¹à¸¢à¸à¸à¸±à¸™',
      },
      [
        // Turn 0: propose 5-step plan -> approved by user
        '```step-tool\n{"tool":"plan","input":"# à¹à¸œà¸™à¸‡à¸²à¸™à¹‚à¸„à¸£à¸‡à¸à¸²à¸£à¹ƒà¸«à¸à¹ˆ\\n1. à¸­à¹ˆà¸²à¸™à¹„à¸Ÿà¸¥à¹Œà¸•à¹‰à¸™à¸‰à¸šà¸±à¸š\\n2. à¸ªà¸£à¹‰à¸²à¸‡à¸£à¸²à¸¢à¸‡à¸²à¸™à¸§à¸´à¹€à¸„à¸£à¸²à¸°à¸«à¹Œ\\n3. à¸ªà¸£à¹‰à¸²à¸‡à¸•à¸²à¸£à¸²à¸‡à¸‡à¸šà¸›à¸£à¸°à¸¡à¸²à¸“\\n4. à¸ªà¸£à¹‰à¸²à¸‡à¹à¸œà¸™à¸›à¸à¸´à¸šà¸±à¸•à¸´à¸à¸²à¸£\\n5. à¸ªà¸£à¸¸à¸›à¸œà¸¹à¹‰à¸šà¸£à¸´à¸«à¸²à¸£à¹à¸¥à¸°à¸•à¸£à¸§à¸ˆà¸ªà¸­à¸š"}\n```',
        'à¹„à¸”à¹‰à¸£à¸±à¸šà¸­à¸™à¸¸à¸¡à¸±à¸•à¸´à¹à¸œà¸™à¹à¸¥à¹‰à¸§ à¸ˆà¸°à¹€à¸£à¸´à¹ˆà¸¡à¸”à¸³à¹€à¸™à¸´à¸™à¸à¸²à¸£à¸•à¸²à¸¡à¸‚à¸±à¹‰à¸™à¸•à¸­à¸™',
        // autoContinue Round 1: completes step 1 & 2
        '```step-tool\n{"tool":"files","input":"master_input.md"}\n```\n```step-tool\n{"tool":"plan_update","input":"1","args":{"status":"done"}}\n```\n```step-tool\n{"tool":"artifact_save","input":"step2-analysis.md","args":{"kind":"markdown","content":"# Analysis"}}\n```\n```step-tool\n{"tool":"plan_update","input":"2","args":{"status":"done"}}\n```',
        'à¹€à¸ªà¸£à¹‡à¸ˆà¸ªà¸´à¹‰à¸™à¸‚à¸±à¹‰à¸™à¸—à¸µà¹ˆ 1 à¹à¸¥à¸° 2 à¹à¸¥à¹‰à¸§',
        // autoContinue Round 2: completes step 3
        '```step-tool\n{"tool":"sheet_create","input":"step3-budget.xlsx","args":{"spec":{"sheets":[{"name":"Budget","columns":[{"label":"Item","type":"text"},{"label":"Amount","type":"currency"}],"rows":[["Phase 1",50000]]}]}}}\n```\n```step-tool\n{"tool":"plan_update","input":"3","args":{"status":"done"}}\n```',
        'à¹€à¸ªà¸£à¹‡à¸ˆà¸ªà¸´à¹‰à¸™à¸‚à¸±à¹‰à¸™à¸—à¸µà¹ˆ 3 à¹à¸¥à¹‰à¸§',
        // autoContinue Round 3: completes step 4 (step 5 still open -> hits maxRounds=3!)
        '```step-tool\n{"tool":"artifact_save","input":"step4-action.md","args":{"kind":"markdown","content":"# Action Plan"}}\n```\n```step-tool\n{"tool":"plan_update","input":"4","args":{"status":"done"}}\n```',
        'à¹€à¸ªà¸£à¹‡à¸ˆà¸ªà¸´à¹‰à¸™à¸‚à¸±à¹‰à¸™à¸—à¸µà¹ˆ 4 à¹à¸¥à¹‰à¸§ à¹€à¸«à¸¥à¸·à¸­à¸‚à¸±à¹‰à¸™à¸—à¸µà¹ˆ 5 à¸ªà¸£à¸¸à¸›à¸œà¸¹à¹‰à¸šà¸£à¸´à¸«à¸²à¸£',
        // Should NOT be reached because maxRounds = 3 stops after round 3!
        '```step-tool\n{"tool":"plan_update","input":"5","args":{"status":"done"}}\n```',
        'à¹€à¸ªà¸£à¹‡à¸ˆà¸ªà¸´à¹‰à¸™à¸‚à¸±à¹‰à¸™à¸—à¸µà¹ˆ 5 à¹à¸¥à¹‰à¸§',
      ],
      {
        text: 'à¸§à¸²à¸‡à¹à¸œà¸™à¹à¸¥à¸°à¸”à¸³à¹€à¸™à¸´à¸™à¹‚à¸„à¸£à¸‡à¸à¸²à¸£à¹ƒà¸«à¸à¹ˆ 5 à¸‚à¸±à¹‰à¸™à¸•à¸­à¸™à¸ˆà¸²à¸ master_input.md à¸ˆà¸™à¹€à¸ªà¸£à¹‡à¸ˆ',
        autoContinue: true,
      },
    );

    // Extra edge-case verification: doc_outline on > 1 MB file (Gateway allows 10 MB, inside() caps at 1 MB)
    const dirEdge = join(root, 'edge-1mb');
    const filesEdge = join(dirEdge, 'files');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(filesEdge, { recursive: true });
    await writeFile(
      join(filesEdge, 'large-report.pdf'),
      Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1_200_000, 0x20)]),
    );
    const mockEdge = await startMockOpenAI((_r, i) =>
      i === 0
        ? { text: '```step-tool\n{"tool":"doc_outline","input":"large-report.pdf"}\n```' }
        : {
            text: 'à¹„à¸¡à¹ˆà¸ªà¸²à¸¡à¸²à¸£à¸–à¸­à¹ˆà¸²à¸™à¹„à¸Ÿà¸¥à¹Œà¹„à¸”à¹‰à¹€à¸žà¸£à¸²à¸°à¹€à¸à¸´à¸™à¸‚à¸µà¸”à¸ˆà¸³à¸à¸±à¸”',
          },
    );
    const engEdge = await createEngine({
      dataDir: dirEdge,
      policy: serverPolicy({ workspaceTools: true }),
      workspaceTools: { filesDir: filesEdge, allowWeb: () => false },
      runtime: async () => ({
        adapter: new CompatibleAdapter(),
        context: { cwd: filesEdge, env: {}, key: 'mock' },
      }),
    });
    engEdge.store.put('connection', 'central', {
      id: 'central',
      provider: 'compatible',
      mode: 'api',
      protocol: 'openai',
      baseUrl: mockEdge.baseUrl,
      model: 'mock-model',
      ready: true,
    });
    const sEdge = engEdge.store.create('central', 'cc');
    await engEdge.work.run(
      sEdge.id,
      'à¸­à¹ˆà¸²à¸™à¸ªà¸²à¸£à¸šà¸±à¸ large-report.pdf',
      '',
      true,
      undefined,
      'chat',
    );
    const secondPrompt = mockEdge.captured[1]?.prompt ?? '';
    results.edgeCases = {
      docOutlineOver1MB: {
        fileBytes: 1_200_009,
        toolErrorReturned: secondPrompt.includes('CONTEXT_LIMIT') ? 'CONTEXT_LIMIT' : 'OTHER',
      },
    };
    engEdge.close();
    await mockEdge.close();

    results.scenarios = scenarios;
    console.log(JSON.stringify(results, null, 2));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await runBenchmark1();
