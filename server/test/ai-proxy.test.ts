import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Authenticator } from '../src/gateway/auth.ts';
import { AiGatewayConfig, configFile } from '../src/ai-proxy/config.ts';
import { internalTokens } from '../src/ai-proxy/internal-token.ts';
import { monthOf, UsageLedger } from '../src/ai-proxy/ledger.ts';
import { createAiProxy } from '../src/ai-proxy/proxy.ts';
import { chatFeature, continuesTool, ToolNames } from '../src/ai-proxy/usage-kind.ts';
import { compatibleRun } from '../../harness/src/modules/providers/compatible.js';

// Synthetic people, departments and a fake OpenRouter; nothing leaves the machine.
const NOW = Date.UTC(2026, 10, 18, 6, 0, 0);
const KEY = 'sk-or-v1-synthetic-organization-key';
const STAFF = { userId: 'g1001', email: 'staff@step.example', admin: false };
const OTHER = { userId: 'g1002', email: 'other@step.example', admin: false };
const ADMIN = { userId: 'g1003', email: 'admin@step.example', admin: true };
const people: Record<string, typeof STAFF> = { staff: STAFF, other: OTHER, admin: ADMIN };

const SETTINGS = AiGatewayConfig.parse({
  models: [
    {
      id: 'step-long',
      label: 'งานยาว',
      upstream: 'anthropic/claude-sonnet-5.5',
      price: { input: 2, output: 10 },
      maxOutputTokens: 32000,
    },
    {
      id: 'step-chat',
      label: 'งานทั่วไป',
      upstream: 'anthropic/claude-haiku-5.5',
      price: { input: 0.1, output: 0.5 },
      maxOutputTokens: 8192,
      contextWindow: 128_000,
      default: true,
    },
  ],
  providers: ['google-vertex', 'amazon-bedrock'],
  budget: { orgMonthlyUsd: 100, userMonthlyUsd: 3, thbPerUsd: 33 },
  departments: [
    { id: 'it', name: 'งานไอที', monthlyUsd: 10, userMonthlyUsd: 5, members: ['staff@step.example'] },
  ],
});

const authenticate: Authenticator = async (header) =>
  people[/^Bearer (\w+)$/.exec(header ?? '')?.[1] ?? ''] ?? null;

type Seen = { path: string; authorization?: string; body: any };

async function fakeOpenRouter(reply: (seen: Seen, res: import('node:http').ServerResponse) => void) {
  const seen: Seen[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const entry = {
      path: req.url ?? '',
      authorization: req.headers.authorization,
      body: text ? JSON.parse(text) : undefined,
    };
    seen.push(entry);
    reply(entry, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const streamReply =
  (cost = 0.0123) =>
  (seen: Seen, res: import('node:http').ServerResponse) => {
    if (seen.path.startsWith('/generation')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({ data: { total_cost: 0.0042, tokens_prompt: 900, tokens_completion: 12 } }),
      );
    }
    if (!seen.body?.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          id: 'gen-1',
          choices: [{ message: { role: 'assistant', content: 'สวัสดี' } }],
          usage: { prompt_tokens: 1000, completion_tokens: 20, cost },
        }),
      );
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': OPENROUTER PROCESSING\n\n');
    res.write(`data: ${JSON.stringify({ id: 'gen-2', choices: [{ delta: { content: 'สวัส' } }] })}\n\n`);
    res.write(
      `data: ${JSON.stringify({ id: 'gen-2', choices: [{ delta: { content: 'ดี' }, finish_reason: 'stop' }] })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({ id: 'gen-2', choices: [], usage: { prompt_tokens: 2000, completion_tokens: 40, cost } })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  };

async function setup(
  reply = streamReply(),
  options: {
    settings?: unknown;
    internalSecret?: string;
    key?: () => Promise<string | undefined>;
    freeTrialKey?: () => Promise<string | undefined>;
    streamQuietMs?: { firstMs: number; nextMs: number };
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'ai-proxy-'));
  const settingsPath = join(dir, 'ai-gateway.json');
  await writeFile(settingsPath, JSON.stringify(options.settings ?? SETTINGS));
  const upstream = await fakeOpenRouter(reply);
  const invited = new Set(Object.values(people).map((p) => p.email));
  const ledger = new UsageLedger(dir);
  const internal = options.internalSecret ? internalTokens(options.internalSecret, () => NOW) : undefined;
  const proxy = createAiProxy({
    key: options.key ?? KEY,
    freeTrialKey: options.freeTrialKey,
    cloudModelFile: join(dir, 'cloud-model'),
    routingFile: join(dir, 'ai-routing.json'),
    teamsFile: join(dir, 'ai-teams.json'),
    budgetFile: join(dir, 'ai-budget.json'),
    managementKey: async () => 'synthetic-billing',
    authenticate,
    invited: () => invited,
    config: configFile(settingsPath),
    ledger,
    upstream: upstream.url,
    now: () => NOW,
    settleDelaysMs: [10],
    ...(options.streamQuietMs ? { streamQuietMs: options.streamQuietMs } : {}),
    ...(internal ? { internal } : {}),
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const call = (path: string, who: string | undefined, body?: unknown, init: RequestInit = {}) =>
    fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      ...init,
      headers: {
        ...(who ? { authorization: `Bearer ${who}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(init.headers as Record<string, string> | undefined),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const close = async () => {
    await new Promise((resolve) => proxy.close(resolve));
    await new Promise((resolve) => (upstream.server as Server).close(resolve));
    // Usage is recorded after the answer has reached the client (and after settleDelaysMs for cost), so a write into
    // ai-usage can still land while the folder is removed: retry instead of failing on ENOTEMPTY.
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  };
  return { dir, settingsPath, upstream, ledger, invited, internal, call, close };
}

const ask = (model = 'step-chat', extra: Record<string, unknown> = {}) => ({
  model,
  stream: true,
  messages: [
    { role: 'system', content: 'ตอบเป็นภาษาไทย' },
    { role: 'user', content: 'สวัสดี' },
  ],
  ...extra,
});

test('only an approved admin trial can send the configured synthetic prompt on a separate key', async () => {
  const path = '/v1/admin/openrouter/free-trial';
  const freeTrial = {
    upstream: 'example/trial:free',
    syntheticPrompt: 'แต่งประโยคภาษาไทยเกี่ยวกับดาวเคราะห์สมมติ',
  };
  const consent = { consent: true };
  const trialKey = 'synthetic-trial-key';
  let requestPrice = '0.5';
  const t = await setup(
    (seen, res) => {
      if (seen.path === '/models') {
        return res.end(
          JSON.stringify({
            data: [
              {
                id: freeTrial.upstream,
                name: 'Trial',
                pricing: { prompt: '0', completion: '0', request: requestPrice },
                architecture: { input_modalities: ['text'], output_modalities: ['text'] },
              },
            ],
          }),
        );
      }
      return streamReply(0)(seen, res);
    },
    { settings: { ...SETTINGS, freeTrial }, freeTrialKey: async () => trialKey },
  );
  const setTrial = (trial: typeof freeTrial & { approved: boolean }) =>
    writeFile(t.settingsPath, JSON.stringify({ ...SETTINGS, freeTrial: trial }));
  try {
    assert.equal((await t.call(path, 'admin', consent)).status, 403);
    await setTrial({ ...freeTrial, approved: true });
    assert.equal((await t.call(path, 'staff', consent)).status, 403);
    assert.equal((await t.call(path, 'admin', {})).status, 400);
    assert.equal((await t.call(path, 'admin', { ...consent, prompt: 'private text' })).status, 400);
    assert.equal((await t.call('/v1/chat/completions', 'admin', ask(freeTrial.upstream))).status, 400);
    assert.equal(t.upstream.seen.length, 0);
    assert.equal((await t.call(path, 'admin', consent)).status, 400);
    assert.deepEqual(
      t.upstream.seen.map((seen) => seen.path),
      ['/models'],
    );
    requestPrice = '0';
    const result = await t.call(path, 'admin', consent);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), {
      text: 'สวัสดี',
      usage: { prompt_tokens: 1000, completion_tokens: 20, cost: 0 },
      data_policy: 'free-may-train',
    });
    assert.deepEqual(t.upstream.seen.at(-1), {
      path: '/chat/completions',
      authorization: 'Bearer ' + trialKey,
      body: {
        model: freeTrial.upstream,
        messages: [{ role: 'user', content: freeTrial.syntheticPrompt }],
        max_tokens: 1024,
        stream: false,
        provider: {
          data_collection: 'allow',
          allow_fallbacks: false,
          max_price: { prompt: 0, completion: 0, request: 0, image: 0 },
        },
      },
    });
    const normal = await t.call('/v1/chat/completions', 'staff', ask('step-chat', { stream: false }));
    assert.equal(normal.status, 200);
    assert.equal(t.upstream.seen.at(-1)?.authorization, 'Bearer ' + KEY);
    assert.equal(t.upstream.seen.at(-1)?.body.provider.zdr, true);
    assert.equal(t.upstream.seen.at(-1)?.body.provider.data_collection, 'deny');
    await setTrial({ ...freeTrial, approved: false });
    assert.equal((await t.call(path, 'admin', consent)).status, 403);
  } finally {
    await t.close();
  }
});

test('an approved trial without a separate key cannot use the normal gateway key', async () => {
  const t = await setup(streamReply(), {
    settings: {
      ...SETTINGS,
      freeTrial: { approved: true, upstream: 'example/trial:free', syntheticPrompt: 'ข้อมูลสมมติ' },
    },
  });
  try {
    const result = await t.call('/v1/admin/openrouter/free-trial', 'admin', { consent: true });
    assert.equal(result.status, 503);
    assert.equal((await result.json()).error.code, 'free_trial_not_ready');
    assert.equal(t.upstream.seen.length, 0);
  } finally {
    await t.close();
  }
});

test('nativeToolLoop is listed as native_tool_loop only beside native tool calls, and tool messages pass through', async () => {
  const settings = {
    ...SETTINGS,
    models: SETTINGS.models.map((m) =>
      m.id === 'step-chat'
        ? { ...m, nativeTools: true, nativeToolLoop: true }
        : { ...m, nativeToolLoop: true },
    ),
  };
  const t = await setup(streamReply(), { settings });
  try {
    const listed = (await (await t.call('/v1/models', 'staff')).json()).data;
    assert.deepEqual(
      listed.map((m: any) => [m.id, m.native_tool_calls, m.native_tool_loop]),
      [
        ['step-chat', true, true],
        ['step-long', undefined, undefined],
      ],
    );
    const messages = [
      { role: 'user', content: 'งาน' },
      {
        role: 'assistant',
        content: null,
        reasoning: 'ต้องอ่านไฟล์',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'files', arguments: '{"input":"a.md"}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
    ];
    const reply = await t.call('/v1/chat/completions', 'staff', {
      model: 'step-chat',
      stream: true,
      messages,
      tool_choice: 'none',
    });
    assert.equal(reply.status, 200);
    await reply.text();
    const sent = t.upstream.seen.find((s) => s.path.endsWith('/chat/completions'))!.body;
    assert.deepEqual(sent.messages, messages);
    assert.equal(sent.tool_choice, 'none');
  } finally {
    await t.close();
  }
});

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out');
}

test('a model set to nativeTools is listed for native tool calls, and several calls in one reply reach the app', async () => {
  const settings = {
    ...SETTINGS,
    models: SETTINGS.models.map((m) => (m.id === 'step-chat' ? { ...m, nativeTools: true } : m)),
  };
  const call = (index: number, tool: string, input: string) => ({
    index,
    id: `call-${index}`,
    type: 'function',
    function: { name: 'step_tool', arguments: JSON.stringify({ tool, input }) },
  });
  const parallel = (seen: Seen, res: import('node:http').ServerResponse) => {
    if (seen.path.startsWith('/generation')) return streamReply()(seen, res);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(
      `data: ${JSON.stringify({ id: 'gen-p', choices: [{ delta: { tool_calls: [call(0, 'reference', 'hr-welfare'), call(1, 'skill', 'step-tor')] } }] })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({ id: 'gen-p', choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  };
  const t = await setup(parallel, { settings });
  try {
    const listed = (await (await t.call('/v1/models', 'staff')).json()).data;
    assert.deepEqual(
      listed.map((m: any) => [m.id, m.native_tool_calls, m.supports_tools]),
      [
        ['step-chat', true, true],
        ['step-long', undefined, undefined],
      ],
    );
    const tools = [{ type: 'function', function: { name: 'step_tool', parameters: { type: 'object' } } }];
    const answer = await (
      await t.call('/v1/chat/completions', 'staff', ask('step-chat', { tools, parallel_tool_calls: true }))
    ).text();
    const sent = t.upstream.seen.find((s) => s.path.endsWith('/chat/completions'))!.body;
    assert.deepEqual(sent.tools, tools);
    assert.equal(sent.parallel_tool_calls, true);
    // Both calls of the one reply reach the app unchanged; a reply of only tool calls is not an empty answer.
    assert.match(answer, /"index":0[\s\S]*"index":1/);
    assert.equal(t.upstream.seen.filter((s) => s.path.endsWith('/chat/completions')).length, 1);
    assert.ok(
      !AiGatewayConfig.safeParse({ ...SETTINGS, models: [{ ...SETTINGS.models[0], nativeTools: 'yes' }] })
        .success,
    );
  } finally {
    await t.close();
  }
});

test('staff see the organization models by their STeP names, default first, never the upstream ids', async () => {
  const t = await setup();
  try {
    const response = await t.call('/v1/models', 'staff');
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(
      body.data.map((m: any) => [m.id, m.name]),
      [
        ['step-chat', 'งานทั่วไป'],
        ['step-long', 'งานยาว'],
      ],
    );
    // Each model's answer limit, so Desktop does not cut long drafts at its 8,192-token default.
    assert.deepEqual(
      body.data.map((m: any) => [m.max_completion_tokens, m.top_provider.max_completion_tokens]),
      [
        [8192, 8192],
        [32000, 32000],
      ],
    );
    // The context window an administrator set, so Desktop keeps long chats within it; none = the app's own default.
    assert.deepEqual(
      body.data.map((m: any) => [m.context_length, m.top_provider.context_length]),
      [
        [128_000, 128_000],
        [undefined, undefined],
      ],
    );
    assert.doesNotMatch(JSON.stringify(body), /anthropic|sonnet|haiku/);
    // Also served under /ai for a shared host name.
    assert.equal((await t.call('/ai/v1/models', 'staff')).status, 200);
  } finally {
    await t.close();
  }
});

test('a streamed answer passes through unchanged and the organization key, model, ZDR and caps are applied upstream', async () => {
  const t = await setup();
  try {
    const response = await t.call(
      '/v1/chat/completions',
      'staff',
      ask('step-chat', {
        max_tokens: 50_000,
        provider: { zdr: false },
        models: ['openai/gpt-x'],
        plugins: [{ id: 'web' }],
      }),
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    const text = await response.text();
    assert.match(text, /สวัส/);
    assert.match(text, /\[DONE\]/);
    const sent = t.upstream.seen[0];
    assert.equal(sent.path, '/chat/completions');
    assert.equal(sent.authorization, `Bearer ${KEY}`);
    assert.equal(sent.body.model, 'anthropic/claude-haiku-5.5');
    assert.equal(sent.body.max_tokens, 8192, 'clamped to the model cap');
    assert.deepEqual(sent.body.provider, {
      zdr: true,
      data_collection: 'deny',
      only: ['google-vertex', 'amazon-bedrock'],
    });
    assert.equal(sent.body.models, undefined, 'a client cannot add fallback models');
    assert.equal(sent.body.plugins, undefined, 'a client cannot turn on web plugins');
    assert.deepEqual(sent.body.stream_options, { include_usage: true });
    assert.match(sent.body.user, /^[0-9a-f]{32}$/);
    assert.doesNotMatch(JSON.stringify(sent.body), /staff@|g1001/);

    const totals = await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 1,
    );
    assert.equal(totals.org.usd, 0.0123);
    assert.equal(totals.departments.get('it')?.usd, 0.0123);
    // The totals count the request before its line is appended to the month's file, so wait for the line.
    const line = JSON.parse(
      await until(
        async () =>
          (await readFile(join(t.dir, 'ai-usage', `${monthOf(NOW)}.jsonl`), 'utf8').catch(() => '')).trim(),
        (text) => text.length > 0,
      ),
    );
    assert.equal(line.email, 'staff@step.example');
    assert.equal(line.inputTokens, 2000);
    assert.equal(line.costSource, 'provider');
    assert.doesNotMatch(JSON.stringify(line), /สวัส|ตอบเป็น/, 'no prompt or answer text in the usage file');
  } finally {
    await t.close();
  }
});

test('a non-streamed answer is recorded too, and a missing cost is estimated from the price list', async () => {
  const t = await setup((seen, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 1_000_000, completion_tokens: 0 },
      }),
    );
  });
  try {
    const response = await t.call('/v1/chat/completions', 'other', ask('step-long', { stream: false }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).choices[0].message.content, 'ok');
    const totals = await t.ledger.totals(monthOf(NOW));
    assert.equal(totals.users.get('g1002')?.usd, 2, '1M input tokens at $2');
    assert.ok(totals.departments.has('unassigned'));
  } finally {
    await t.close();
  }
});

test('people without an organization sign-in, or asking for another model, are refused before OpenRouter is called', async () => {
  const t = await setup();
  try {
    assert.equal((await t.call('/v1/chat/completions', undefined, ask())).status, 401);
    assert.equal((await t.call('/v1/chat/completions', 'stranger', ask())).status, 401);
    const wrong = await t.call('/v1/chat/completions', 'staff', ask('anthropic/claude-sonnet-5.5'));
    assert.equal(wrong.status, 400);
    assert.equal((await wrong.json()).error.code, 'model_not_allowed');
    const browser = await t.call('/v1/models', 'staff', undefined, {
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(browser.status, 403);
    assert.equal(t.upstream.seen.length, 0);
  } finally {
    await t.close();
  }
});

test('monthly caps stop a person, then a department, then the organization, with a quota error Desktop understands', async () => {
  const t = await setup();
  try {
    const record = (userId: string, email: string, department: string, costUsd: number) =>
      t.ledger.record({
        at: new Date(NOW).toISOString(),
        userId,
        email,
        department,
        model: 'step-chat',
        upstream: 'x/y',
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        costUsd,
        costSource: 'provider',
        outcome: 'ok',
      });
    await record('g1002', 'other@step.example', 'unassigned', 3); // the default per-person cap is $3
    const person = await t.call('/v1/chat/completions', 'other', ask());
    assert.equal(person.status, 429);
    assert.equal((await person.json()).error.code, 'quota_exceeded');

    // staff's own cap is $5 (department override), but the IT department as a whole is capped at $10.
    await record('g9999', 'it-someone@step.example', 'it', 10);
    const department = await t.call('/v1/chat/completions', 'staff', ask());
    assert.equal(department.status, 429);
    assert.match((await department.json()).error.message, /งานไอที/);

    await record('g9998', 'big@step.example', 'unassigned', 90);
    const org = await t.call('/v1/chat/completions', 'admin', ask());
    assert.equal(org.status, 429);
    assert.match((await org.json()).error.message, /องค์กร/);
    assert.equal(t.upstream.seen.length, 0);
  } finally {
    await t.close();
  }
});

test('test accounts spend from their own budget, and neither budget stops the other', async () => {
  const settings = structuredClone(SETTINGS) as any;
  settings.budget.orgMonthlyUsd = 5;
  settings.budget.testing = { monthlyUsd: 4, users: ['Other@STeP.example'] };
  const t = await setup(streamReply(0), { settings });
  try {
    const record = (userId: string, email: string, costUsd: number) =>
      t.ledger.record({
        at: new Date(NOW).toISOString(),
        userId,
        email,
        department: 'unassigned',
        model: 'step-chat',
        upstream: 'x/y',
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        costUsd,
        costSource: 'provider',
        outcome: 'ok',
      });
    const status = async (who: string) => {
      const response = await t.call('/v1/chat/completions', who, ask());
      return { code: response.status, text: await response.text() };
    };
    // More than one person's $3 cap and most of the organization's $5, all of it by tests.
    await record('g1002', 'other@step.example', 3.9);
    assert.equal((await status('other')).code, 200, 'the test budget replaces the per-person cap');
    await record('g1001', 'staff@step.example', 2);
    assert.equal((await status('staff')).code, 200, 'test spending is not counted against staff');

    const report = await (await t.call('/v1/admin/usage', 'admin')).json();
    assert.equal(report.org.spentUsd, 2);
    assert.deepEqual(report.testing, { spentUsd: 3.9, spentThb: 129, capUsd: 4 });
    assert.equal(report.users.find((u: any) => u.email === 'other@step.example').capUsd, 4);
    const mine = await (await t.call('/v1/usage', 'other')).json();
    assert.deepEqual([mine.spentUsd, mine.capUsd], [3.9, 4]);

    await record('g1002', 'other@step.example', 0.2);
    const stopped = await status('other');
    assert.equal(stopped.code, 429);
    assert.match(stopped.text, /งบทดสอบ/);
    assert.equal((await status('staff')).code, 200);

    await record('g1003', 'admin@step.example', 3);
    assert.match((await status('staff')).text, /งบ AI ขององค์กร/);
  } finally {
    await t.close();
  }
});

test('OpenRouter running out of credit reaches Desktop as a quota error, not a sign-in problem', async () => {
  const t = await setup((seen, res) => {
    res.writeHead(402, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 402, message: 'Insufficient credits' } }));
  });
  try {
    const response = await t.call('/v1/chat/completions', 'staff', ask());
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error.code, 'credit_balance_exhausted');
  } finally {
    await t.close();
  }
});

test('a too-long prompt comes back as context_length_exceeded', async () => {
  const t = await setup((seen, res) => {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: { code: 400, message: "This endpoint's maximum context length is 1000000 tokens" },
      }),
    );
  });
  try {
    const response = await t.call('/v1/chat/completions', 'staff', ask());
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'context_length_exceeded');
  } finally {
    await t.close();
  }
});

test('a stream cut short is still charged with the figure OpenRouter reports for the generation', async () => {
  const t = await setup((seen, res) => {
    if (seen.path.startsWith('/generation')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({ data: { total_cost: 0.0042, tokens_prompt: 900, tokens_completion: 12 } }),
      );
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: 'gen-cut', choices: [{ delta: { content: 'ครึ่ง' } }] })}\n\n`);
    // the connection drops without usage or [DONE]
    setTimeout(() => res.destroy(), 20);
  });
  try {
    const response = await t.call('/v1/chat/completions', 'staff', ask());
    await response.text().catch(() => '');
    const totals = await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 1,
    );
    assert.equal(totals.org.usd, 0.0042);
    assert.ok(t.upstream.seen.some((s) => s.path === '/generation?id=gen-cut'));
  } finally {
    await t.close();
  }
});

test('people see their own month; only administrators see the department and per-person report', async () => {
  const t = await setup();
  try {
    await (await t.call('/v1/chat/completions', 'staff', ask())).text();
    await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 1,
    );
    const mine = await (await t.call('/v1/usage', 'staff')).json();
    assert.deepEqual(mine, {
      month: '2026-11',
      spentUsd: 0.0123,
      capUsd: 5,
      requests: 1,
      images: 0,
      imageCap: 0,
      thbPerUsd: 33,
      spentThb: 0,
    });
    assert.equal((await t.call('/v1/admin/usage', 'staff')).status, 403);
    const report = await (await t.call('/v1/admin/usage?month=2026-11', 'admin')).json();
    assert.equal(report.org.capUsd, 100);
    assert.deepEqual(
      report.departments.map((d: any) => [d.name, d.spentUsd, d.capUsd]),
      [['งานไอที', 0.0123, 10]],
    );
    assert.deepEqual(report.users[0], {
      email: 'staff@step.example',
      department: 'งานไอที',
      spentUsd: 0.0123,
      spentThb: 0,
      capUsd: 5,
      requests: 1,
      inputTokens: 2000,
      outputTokens: 40,
      images: 0,
      topFeature: 'แชต',
    });
    assert.deepEqual(
      report.features.map((f: any) => [f.id, f.name, f.requests]),
      [['chat', 'แชต', 1]],
    );
    assert.deepEqual(report.sources.desktop, { requests: 1, spentUsd: 0.0123, spentThb: 0 });
  } finally {
    await t.close();
  }
});

test('usage survives a restart: totals are rebuilt from the month file', async () => {
  const t = await setup();
  try {
    await (await t.call('/v1/chat/completions', 'staff', ask())).text();
    await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 1,
    );
    const fresh = await new UsageLedger(t.dir).totals(monthOf(NOW));
    assert.equal(fresh.users.get('g1001')?.usd, 0.0123);
    assert.equal(fresh.departments.get('it')?.requests, 1);
  } finally {
    await t.close();
  }
});

test('Cloud Workspace runtimes use a signed token in their owner name, revoked when the owner is uninvited', async () => {
  const t = await setup(streamReply(), { internalSecret: 'x'.repeat(40) });
  try {
    const token = t.internal!.sign({ userId: 'g1002', email: 'other@step.example' });
    assert.equal((await t.call('/v1/models', token)).status, 200);
    const forged = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
    assert.equal((await t.call('/v1/models', forged)).status, 401);
    const response = await t.call('/v1/chat/completions', token, ask());
    await response.text();
    await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.users.get('g1002')?.requests === 1,
    );
    t.invited.delete('other@step.example');
    assert.equal((await t.call('/v1/models', token)).status, 401);
    const expired = internalTokens('x'.repeat(40), () => NOW - 8 * 86_400_000).sign({
      userId: 'g1001',
      email: 'staff@step.example',
    });
    assert.equal((await t.call('/v1/models', expired)).status, 401);
  } finally {
    await t.close();
  }
});

test('a test account reaches its budget with a signed token only, without an invitation', async () => {
  const settings = structuredClone(SETTINGS) as any;
  settings.budget.testing = { monthlyUsd: 4, users: ['eval@step.invalid'] };
  const t = await setup(streamReply(), { settings, internalSecret: 'x'.repeat(40) });
  const sign = internalTokens('x'.repeat(40), () => NOW);
  try {
    const eva = { userId: 'g9001', email: 'eval@step.invalid' };
    assert.equal((await t.call('/v1/chat/completions', sign.sign(eva), ask())).status, 200);
    assert.equal((await t.call('/v1/models', sign.signAdmin(eva))).status, 401, 'never as an administrator');
    const stranger = sign.sign({ userId: 'g9002', email: 'nobody@step.invalid' });
    assert.equal((await t.call('/v1/models', stranger)).status, 401);
    await writeFile(t.settingsPath, JSON.stringify(SETTINGS));
    assert.equal((await t.call('/v1/models', sign.sign(eva))).status, 401, 'off the list, no access');
  } finally {
    await t.close();
  }
});

test('a broken settings file fails closed: no request goes to OpenRouter', async () => {
  const t = await setup();
  try {
    await writeFile(t.settingsPath, JSON.stringify({ ...SETTINGS, budget: { orgMonthlyUsd: -1 } }));
    const response = await t.call('/v1/chat/completions', 'staff', ask());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'ai_config_invalid');
    assert.equal(t.upstream.seen.length, 0);
  } finally {
    await t.close();
  }
});

test('settings reject a person in two departments and duplicate model names', () => {
  const twice = {
    ...SETTINGS,
    departments: [
      { id: 'a', name: 'A', monthlyUsd: 1, members: ['x@step.example'] },
      { id: 'b', name: 'B', monthlyUsd: 1, members: ['X@step.example'] },
    ],
  };
  assert.equal(AiGatewayConfig.safeParse(twice).success, false);
  assert.equal(
    AiGatewayConfig.safeParse({ ...SETTINGS, models: [SETTINGS.models[0], SETTINGS.models[0]] }).success,
    false,
  );
});

const ROUTED = AiGatewayConfig.parse({
  models: [
    {
      id: 'step-chat',
      label: 'งานทั่วไป',
      upstream: 'deepseek/deepseek-v4.1-flash',
      price: { input: 0.051, output: 0.203 },
      default: true,
      providers: ['deepinfra', 'novita'],
      quantizations: ['fp8'],
      fallback: 'step-backup',
    },
    {
      id: 'step-vision',
      label: 'อ่านภาพและใบเสร็จ',
      upstream: 'google/gemini-3.8-flash',
      price: { input: 0.825, output: 4.125 },
    },
    {
      id: 'step-backup',
      label: 'สำรอง',
      upstream: 'anthropic/claude-haiku-5.5',
      price: { input: 0.1, output: 0.5 },
    },
    {
      id: 'step-long',
      label: 'เอกสารทางการ',
      upstream: 'anthropic/claude-sonnet-5.5',
      price: { input: 2, output: 10 },
    },
  ],
  providers: ['google-vertex', 'amazon-bedrock'],
  routes: { images: 'step-vision' },
  budget: { orgMonthlyUsd: 100, userMonthlyUsd: 3 },
});

const picture = (model = 'step-chat') =>
  ask(model, {
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'อ่านใบเสร็จนี้' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
        ],
      },
    ],
  });

test('task routing: text goes to the default model on its own FP8 providers, a picture to the image model', async () => {
  const t = await setup(streamReply(), { settings: ROUTED });
  try {
    for (const body of [ask(), picture(), picture('step-long')])
      assert.equal(
        (await (await t.call('/v1/chat/completions', 'staff', body)).text()).includes('[DONE]'),
        true,
      );
    const [text, image, chosen] = t.upstream.seen.map((s) => s.body);
    assert.equal(text.model, 'deepseek/deepseek-v4.1-flash');
    assert.deepEqual(text.provider, {
      zdr: true,
      data_collection: 'deny',
      only: ['deepinfra', 'novita'],
      quantizations: ['fp8'],
    });
    assert.equal(image.model, 'google/gemini-3.8-flash');
    assert.deepEqual(image.provider.only, ['google-vertex', 'amazon-bedrock']);
    assert.equal(image.provider.quantizations, undefined);
    assert.equal(chosen.model, 'anthropic/claude-sonnet-5.5', 'a model picked on purpose is kept');
    const totals = await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 3,
    );
    assert.equal(totals.org.requests, 3);
    // The totals count a request before its line is appended to the month's file, so wait for the third line.
    const lines = await until(
      async () =>
        (await readFile(join(t.dir, 'ai-usage', `${monthOf(NOW)}.jsonl`), 'utf8').catch(() => ''))
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l).model),
      (models) => models.length === 3,
    );
    assert.deepEqual(lines.sort(), ['step-chat', 'step-long', 'step-vision']);
  } finally {
    await t.close();
  }
});

test('a picture sent to a model marked vision: false goes to the reader; Desktop sees which models take pictures', async () => {
  const settings = JSON.parse(JSON.stringify(ROUTED));
  settings.models.find((m: any) => m.id === 'step-vision').vision = true;
  settings.models.find((m: any) => m.id === 'step-long').vision = false;
  const t = await setup(streamReply(), { settings });
  try {
    for (const body of [picture('step-long'), ask('step-long'), picture('step-vision')])
      assert.equal(
        (await (await t.call('/v1/chat/completions', 'staff', body)).text()).includes('[DONE]'),
        true,
      );
    assert.deepEqual(
      t.upstream.seen.map((s) => s.body.model),
      ['google/gemini-3.8-flash', 'anthropic/claude-sonnet-5.5', 'google/gemini-3.8-flash'],
    );
    const listed = (await (await t.call('/v1/models', 'staff')).json()).data;
    const inputs = Object.fromEntries(listed.map((m: any) => [m.id, m.architecture?.input_modalities]));
    assert.deepEqual(inputs, {
      'step-chat': ['text', 'image', 'file'],
      'step-vision': ['text', 'image', 'file'],
      'step-backup': undefined,
      'step-long': ['text', 'image', 'file'],
    });
  } finally {
    await t.close();
  }
});

test('without a reader, a model marked vision: false is listed as text only', async () => {
  const settings = JSON.parse(JSON.stringify(ROUTED));
  delete settings.routes;
  settings.models.find((m: any) => m.id === 'step-long').vision = false;
  const t = await setup(streamReply(), { settings });
  try {
    const listed = (await (await t.call('/v1/models', 'staff')).json()).data;
    assert.deepEqual(listed.find((m: any) => m.id === 'step-long').architecture.input_modalities, ['text']);
    assert.equal(listed.find((m: any) => m.id === 'step-chat').architecture, undefined);
  } finally {
    await t.close();
  }
});

test('when the default model has no provider up, the stand-in answers once; a credit error is never retried', async () => {
  let credit = false;
  const t = await setup(
    (seen, res) => {
      if (credit) {
        res.writeHead(402, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { code: 402, message: 'Insufficient credits' } }));
      }
      if (seen.body?.model === 'deepseek/deepseek-v4.1-flash') {
        res.writeHead(503, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { code: 503, message: 'No instances available' } }));
      }
      streamReply()(seen, res);
    },
    { settings: ROUTED },
  );
  try {
    const response = await t.call('/v1/chat/completions', 'staff', ask());
    assert.equal(response.status, 200);
    assert.match(await response.text(), /สวัส/);
    assert.deepEqual(
      t.upstream.seen.map((s) => s.body.model),
      ['deepseek/deepseek-v4.1-flash', 'anthropic/claude-haiku-5.5'],
    );
    assert.deepEqual(t.upstream.seen[1].body.provider.only, ['google-vertex', 'amazon-bedrock']);

    credit = true;
    const refused = await t.call('/v1/chat/completions', 'staff', ask());
    assert.equal(refused.status, 429);
    assert.equal((await refused.json()).error.code, 'credit_balance_exhausted');
    assert.equal(t.upstream.seen.length, 3, 'no second call after a credit error');
  } finally {
    await t.close();
  }
});

test('settings reject a route or fallback that names no model', () => {
  const base = JSON.parse(JSON.stringify(ROUTED));
  assert.throws(() => AiGatewayConfig.parse({ ...base, routes: { images: 'step-missing' } }));
  const blind = JSON.parse(JSON.stringify(ROUTED));
  blind.models.find((m: any) => m.id === 'step-vision').vision = false;
  assert.throws(() => AiGatewayConfig.parse(blind), /reads pictures/);
  base.models[0].fallback = 'step-chat';
  assert.throws(() => AiGatewayConfig.parse(base));
});

test('installed before the key exists: AI requests wait with ai_not_ready, then work once the key is in place', async () => {
  let key: string | undefined;
  const t = await setup(streamReply(), { key: async () => key });
  try {
    assert.deepEqual(await (await t.call('/healthz', undefined)).json(), { ok: true, ready: false });
    const waiting = await t.call('/v1/chat/completions', 'staff', ask());
    assert.equal(waiting.status, 503);
    assert.equal((await waiting.json()).error.code, 'ai_not_ready');
    assert.equal(
      (await t.call('/v1/chat/completions', 'stranger', ask())).status,
      401,
      'sign-in is still checked first',
    );
    assert.equal(t.upstream.seen.length, 0);

    key = KEY;
    assert.deepEqual(await (await t.call('/healthz', undefined)).json(), { ok: true, ready: true });
    const response = await t.call('/v1/chat/completions', 'staff', ask());
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(t.upstream.seen[0].authorization, `Bearer ${KEY}`);
  } finally {
    await t.close();
  }
});

const PICTURE = Buffer.from('synthetic picture bytes').toString('base64');
const WITH_IMAGES = {
  ...SETTINGS,
  imageModels: [
    {
      id: 'step-image',
      label: 'สร้างรูป',
      upstream: 'openai/gpt-image-2.5-sunburst',
      pricePerImageUsd: 0.05,
      default: true,
      providers: ['openai'],
    },
  ],
  budget: { ...SETTINGS.budget, userMonthlyImages: 2 },
};
const pictureReply =
  (cost: number | null = 0.04) =>
  (seen: Seen, res: import('node:http').ServerResponse) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(
      JSON.stringify({
        created: 1_790_000_000,
        data: [{ b64_json: PICTURE, media_type: 'image/png' }],
        ...(cost === null ? {} : { usage: { prompt_tokens: 12, completion_tokens: 4000, cost } }),
        provider: 'OpenAI',
      }),
    );
  };

test('pictures go through the Images API with the organization key, ZDR, one picture and the STeP model name', async () => {
  const t = await setup(pictureReply(), { settings: WITH_IMAGES });
  try {
    const models = (await (await t.call('/v1/images/models', 'staff')).json()) as any;
    assert.deepEqual(
      models.data.map((m: { id: string }) => m.id),
      ['step-image'],
    );
    const response = await t.call('/ai/v1/images', 'staff', {
      prompt: 'ต้นไม้สีเขียว',
      aspect_ratio: '1:1',
      n: 1,
      provider: { zdr: false },
      model: 'step-image',
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as any;
    assert.deepEqual(body, {
      created: 1_790_000_000,
      model: 'step-image',
      data: [{ b64_json: PICTURE, media_type: 'image/png' }],
    });
    const sent = t.upstream.seen[0];
    assert.equal(sent.path, '/images');
    assert.equal(sent.authorization, `Bearer ${KEY}`);
    assert.equal(sent.body.model, 'openai/gpt-image-2.5-sunburst');
    assert.equal(sent.body.n, 1);
    assert.equal(sent.body.response_format, 'b64_json');
    assert.equal(sent.body.aspect_ratio, '1:1');
    assert.deepEqual(sent.body.provider, { zdr: true, only: ['openai'] });
    assert.match(sent.body.user, /^[a-f0-9]{32}$/);
    const totals = await t.ledger.totals(monthOf(NOW));
    assert.equal(totals.users.get(STAFF.userId)?.usd, 0.04);
    assert.equal(totals.users.get(STAFF.userId)?.images, 1);
    const mine = (await (await t.call('/v1/usage', 'staff')).json()) as any;
    assert.equal(mine.images, 1);
    assert.equal(mine.imageCap, 2);
  } finally {
    await t.close();
  }
});

test('pictures stop at the monthly picture count; an unknown cost uses the settings price', async () => {
  const t = await setup(pictureReply(null), { settings: WITH_IMAGES });
  try {
    for (let i = 0; i < 2; i++)
      assert.equal((await t.call('/v1/images', 'other', { prompt: 'ภูเขา' })).status, 200);
    const third = await t.call('/v1/images', 'other', { prompt: 'ภูเขา' });
    assert.equal(third.status, 429);
    assert.equal(((await third.json()) as any).error.code, 'quota_exceeded');
    assert.equal(t.upstream.seen.length, 2);
    const totals = await t.ledger.totals(monthOf(NOW));
    assert.equal(totals.users.get(OTHER.userId)?.usd, 0.1, '2 pictures at the $0.05 settings price');
  } finally {
    await t.close();
  }
});

test('picture requests are refused without picture models, for another model, more than one picture or no prompt', async () => {
  const off = await setup(pictureReply());
  try {
    const response = await off.call('/v1/images', 'staff', { prompt: 'ต้นไม้' });
    assert.equal(response.status, 403);
    assert.equal(((await response.json()) as any).error.code, 'images_disabled');
    assert.deepEqual(((await (await off.call('/v1/images/models', 'staff')).json()) as any).data, []);
  } finally {
    await off.close();
  }
  const t = await setup(pictureReply(), { settings: WITH_IMAGES });
  try {
    for (const body of [
      { prompt: 'ต้นไม้', model: 'openai/gpt-image-2' },
      { prompt: 'ต้นไม้', model: 'step-chat' },
      { prompt: 'ต้นไม้', n: 4 },
      { prompt: '' },
      {},
    ])
      assert.equal((await t.call('/v1/images', 'staff', body)).status, 400, JSON.stringify(body));
    assert.equal((await t.call('/v1/images', undefined, { prompt: 'ต้นไม้' })).status, 401);
    assert.equal(t.upstream.seen.length, 0);
  } finally {
    await t.close();
  }
});

test('a picture model with no Zero Data Retention provider says so, and a failed picture costs nothing', async () => {
  const t = await setup(
    (_seen, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { code: 404, message: 'No endpoint found for model' } }));
    },
    { settings: WITH_IMAGES },
  );
  try {
    const response = await t.call('/v1/images', 'staff', { prompt: 'ต้นไม้' });
    assert.equal(response.status, 502);
    assert.equal(((await response.json()) as any).error.code, 'image_unavailable');
    const totals = await t.ledger.totals(monthOf(NOW));
    assert.equal(totals.users.get(STAFF.userId)?.usd, 0);
    assert.equal(totals.users.get(STAFF.userId)?.images, 0);
  } finally {
    await t.close();
  }
});

test('settings reject an image model that reuses a text model name', () => {
  assert.throws(() =>
    AiGatewayConfig.parse({
      ...WITH_IMAGES,
      imageModels: [{ ...WITH_IMAGES.imageModels[0], id: 'step-chat' }],
    }),
  );
});

test('only admins see provider balances and change the persistent Cloud model', async () => {
  const t = await setup(
    (seen, res) => {
      if (seen.path === '/key')
        return res.end(
          JSON.stringify({ data: { usage: 6, limit: 20, limit_remaining: 14, label: 'private' } }),
        );
      if (seen.path === '/credits')
        return res.end(JSON.stringify({ data: { total_credits: 100, total_usage: 25.25 } }));
      if (seen.path === '/models') return res.end(JSON.stringify({ data: [] }));
      return streamReply()(seen, res);
    },
    { internalSecret: 'synthetic-cloud-runtime-token-secret' },
  );
  const path = '/v1/admin/openrouter';
  const token = t.internal!.sign(STAFF);
  try {
    for (const who of ['staff', token]) {
      assert.equal((await t.call(path, who)).status, 403);
      assert.equal((await t.call(path, who, { model: 'step-long' }, { method: 'PUT' })).status, 403);
    }
    assert.equal(t.upstream.seen.length, 0);
    const view = await (await t.call(path, 'admin')).json();
    assert.deepEqual(view.key, { used: 6, limit: 20, remaining: 14 });
    assert.deepEqual(view.account, { used: 25.25, remaining: 74.75 });
    assert.equal(t.upstream.seen.find((s) => s.path === '/key')?.authorization, 'Bearer ' + KEY);
    assert.equal(
      t.upstream.seen.find((s) => s.path === '/credits')?.authorization,
      'Bearer synthetic-billing',
    );
    assert.doesNotMatch(JSON.stringify(view), /private|synthetic-billing|sk-or-/);
    assert.equal((await t.call(path, 'admin', { model: 'anything' }, { method: 'PUT' })).status, 400);
    assert.equal((await t.call(path, 'admin', { model: 'step-long' }, { method: 'PUT' })).status, 200);
    assert.equal((await (await t.call(path, 'admin')).json()).model, 'step-long');
    assert.equal((await readFile(join(t.dir, 'cloud-model'), 'utf8')).trim(), 'step-long');
    for (const [who, model] of [
      [token, SETTINGS.models[0].upstream],
      ['staff', SETTINGS.models[1].upstream],
    ]) {
      assert.equal(
        (await t.call('/v1/chat/completions', who, ask('step-chat', { stream: false }))).status,
        200,
      );
      assert.equal(t.upstream.seen.at(-1)?.body.model, model);
    }
    assert.equal((await t.call(path, 'admin', { model: null }, { method: 'PUT' })).status, 200);
    assert.equal((await (await t.call(path, 'admin')).json()).model, null);
  } finally {
    await t.close();
  }
});

test('the admin catalog exposes live text models and sets one for Workspace only', async () => {
  const id = 'synthetic-provider/' + 'synthetic-chat-'.repeat(4);
  const row = {
    name: 'Synthetic Chat',
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    pricing: { prompt: '0.000001', completion: '0.000002' },
    top_provider: { max_completion_tokens: 4096 },
  };
  const fallback = { ...SETTINGS, budget: { ...SETTINGS.budget, orgMonthlyUsd: 0 } };
  const t = await setup(
    (seen, res) => {
      if (seen.path === '/models')
        return res.end(
          JSON.stringify({
            data: [
              { ...row, id },
              {
                ...row,
                id: 'synthetic/vision-only',
                architecture: { ...row.architecture, output_modalities: ['image'] },
              },
              { ...row, id: 'synthetic/no-price', pricing: { ...row.pricing, prompt: '-1' } },
            ],
          }),
        );
      if (seen.path === '/key' || seen.path === '/credits') return res.end('{}');
      return streamReply()(seen, res);
    },
    { internalSecret: 'synthetic-cloud-runtime-token-secret', settings: SETTINGS },
  );
  const path = '/v1/admin/openrouter';
  const choose = (model: string | null) => t.call(path, 'admin', { model }, { method: 'PUT' });
  const askPath = '/v1/chat/completions';
  try {
    const view = await (await t.call(path, 'admin')).json();
    assert.deepEqual(view.catalog, [{ id, label: row.name, upstream: id, price: { input: 1, output: 2 } }]);
    assert.equal(t.upstream.seen.find((s) => s.path === '/models')?.authorization, 'Bearer ' + KEY);
    assert.equal((await choose('synthetic/unknown')).status, 400);
    assert.equal((await choose(id)).status, 200);
    assert.equal((await readFile(join(t.dir, 'cloud-model'), 'utf8')).trim(), id);
    assert.equal((await (await t.call(path, 'admin')).json()).model, id);
    const runtime = t.internal!.sign(STAFF);
    const message = ask('step-chat', { stream: false, max_tokens: 9000 });
    assert.equal((await t.call(askPath, runtime, message)).status, 200);
    assert.equal(t.upstream.seen.at(-1)?.body.model, id);
    assert.equal(t.upstream.seen.at(-1)?.body.max_tokens, 4096);
    assert.deepEqual(t.upstream.seen.at(-1)?.body.provider, {
      zdr: true,
      data_collection: 'deny',
      only: SETTINGS.providers,
    });
    // A model asked for on purpose (the document model for official documents) is kept over the Workspace model.
    assert.equal((await t.call(askPath, runtime, ask('step-long', { stream: false }))).status, 200);
    assert.equal(t.upstream.seen.at(-1)?.body.model, SETTINGS.models[0].upstream);
    assert.equal((await t.call(askPath, 'staff', message)).status, 200);
    assert.equal(t.upstream.seen.at(-1)?.body.model, SETTINGS.models[1].upstream);
    assert.equal((await t.call(askPath, 'staff', ask(id))).status, 400);
    assert.equal(t.upstream.seen.filter((s) => s.path === '/models').length, 1);
    await writeFile(t.settingsPath, JSON.stringify(fallback));
    assert.equal((await t.call(askPath, runtime, message)).status, 429);
    assert.equal((await choose(null)).status, 200);
  } finally {
    await t.close();
  }
});

test("a catalog model standing in for a staff model answers up to that model's limit, not a fixed 8,192", async () => {
  const row = (id: string, max: number | null) => ({
    id,
    name: id,
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
    pricing: { prompt: '0.000004', completion: '0.00002' },
    top_provider: { max_completion_tokens: max },
  });
  const [chat, long] = [SETTINGS.models[1], SETTINGS.models[0]];
  const settings = { ...SETTINGS, models: [long, { ...chat, maxOutputTokens: 20_000 }] };
  const t = await setup(
    (seen, res) => {
      if (seen.path === '/models')
        return res.end(
          JSON.stringify({
            data: [
              row('synthetic/big', 128_000),
              row('synthetic/small', 4096),
              row('synthetic/unknown', null),
            ],
          }),
        );
      return streamReply()(seen, res);
    },
    { internalSecret: 'synthetic-cloud-runtime-token-secret', settings },
  );
  const runtime = t.internal!.sign(STAFF);
  const sent = async (model: string, extra: Record<string, unknown> = {}) => {
    const response = await t.call('/v1/chat/completions', runtime, ask(model, extra));
    assert.equal(response.status, 200);
    await response.text();
    const { model: upstream, max_tokens } = t.upstream.seen
      .filter((s) => s.path === '/chat/completions')
      .at(-1)!.body;
    return [upstream, max_tokens];
  };
  const route = (id: string) =>
    writeFile(
      join(t.dir, 'ai-routing.json'),
      JSON.stringify({ chatModel: id, documentModel: id, visionModel: null }),
    );
  try {
    await route('synthetic/big');
    assert.deepEqual(await sent('step-chat', { max_tokens: 32_000 }), ['synthetic/big', 20_000]);
    assert.deepEqual(await sent('step-long', { max_tokens: 32_000 }), ['synthetic/big', 32_000]);
    // A smaller ask is still honored, and so is the picked model's own smaller limit.
    assert.deepEqual(await sent('step-long', { max_tokens: 500 }), ['synthetic/big', 500]);
    await route('synthetic/small');
    assert.deepEqual(await sent('step-long', { max_tokens: 32_000 }), ['synthetic/small', 4096]);
    // OpenRouter gives no limit: stay at the careful default.
    await route('synthetic/unknown');
    assert.deepEqual(await sent('step-long', { max_tokens: 32_000 }), ['synthetic/unknown', 8192]);
    // A model from the settings file keeps its own limit wherever it is used.
    await route('step-long');
    assert.deepEqual(await sent('step-chat', { max_tokens: 32_000 }), [long.upstream, 32_000]);
  } finally {
    await t.close();
  }
});

test('the web is told the thinking levels of the model behind a STeP name, and a request keeps to them', async () => {
  const row = (id: string, reasoning?: unknown) => ({
    id,
    name: id,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    pricing: { prompt: '0.000001', completion: '0.000002' },
    ...(reasoning === undefined ? {} : { reasoning }),
  });
  const [long, chat] = SETTINGS.models;
  const t = await setup(
    (seen, res) => {
      if (seen.path === '/models')
        return res.end(
          JSON.stringify({
            data: [
              row(chat.upstream, {
                supported_efforts: ['high', 'medium', 'low', 'minimal'],
                default_effort: 'medium',
              }),
              row(long.upstream),
              row('synthetic/all', { supported_efforts: null, default_effort: 'high', mandatory: true }),
              row('synthetic/two', { supported_efforts: ['max', 'high'] }),
              row('synthetic/odd', { supported_efforts: 'high' }),
            ],
          }),
        );
      return streamReply()(seen, res);
    },
    { internalSecret: 'synthetic-cloud-runtime-token-secret' },
  );
  const runtime = t.internal!.sign(STAFF);
  const levels = async (who: string) =>
    Object.fromEntries(
      (await (await t.call('/v1/models', who)).json()).data.map((m: any) => [m.id, m.reasoning]),
    );
  const sent = async (reasoning: unknown, model = 'step-chat') => {
    const response = await t.call('/v1/chat/completions', runtime, ask(model, { reasoning }));
    assert.equal(response.status, 200);
    await response.text();
    return t.upstream.seen.filter((s) => s.path === '/chat/completions').at(-1)!.body.reasoning;
  };
  const route = (chatModel: string) =>
    writeFile(join(t.dir, 'ai-routing.json'), JSON.stringify({ chatModel }));
  try {
    // A request that arrives before anyone opened the choice still knows the levels.
    assert.deepEqual(await sent({ effort: 'max' }), { effort: 'high' });
    assert.deepEqual(await levels(runtime), {
      'step-chat': { supported_efforts: ['low', 'medium', 'high'], default_effort: 'medium' },
      'step-long': undefined,
    });
    assert.deepEqual(await levels('staff'), { 'step-chat': undefined, 'step-long': undefined }, 'Desktop');
    assert.deepEqual(await sent({ effort: 'low' }), { effort: 'low' });
    assert.equal(
      await sent({ effort: 'high' }, 'step-long'),
      undefined,
      'a model without levels is not asked',
    );
    await route('synthetic/all');
    assert.deepEqual((await levels(runtime))['step-chat'], {
      supported_efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      default_effort: 'high',
    });
    assert.deepEqual(await sent({ effort: 'max' }), { effort: 'max' });
    assert.deepEqual(await sent({ enabled: false }), { effort: 'low' }, 'it refuses to stop thinking');
    await route('synthetic/two');
    assert.deepEqual(await sent({ effort: 'xhigh' }), { effort: 'high' });
    assert.deepEqual(await sent({ effort: 'low' }), { effort: 'high' });
    assert.deepEqual(await sent({ enabled: false }), { enabled: false });
    await route('synthetic/odd');
    assert.equal((await levels(runtime))['step-chat'], undefined);
  } finally {
    await t.close();
  }
});

test('an unavailable account balance leaves an unlimited key visible', async () => {
  const t = await setup((seen, res) => {
    if (seen.path === '/key')
      return res.end(JSON.stringify({ data: { usage: 0, limit: null, limit_remaining: null } }));
    res.writeHead(403);
    res.end();
  });
  try {
    const view = await (await t.call('/v1/admin/openrouter', 'admin')).json();
    assert.equal(view.account, null);
    assert.deepEqual(view.key, { used: 0, limit: null, remaining: null });
  } finally {
    await t.close();
  }
});

/** A fake OpenRouter whose streamed answers are reasoning only for the first `empty` chat calls. */
const emptyThenAnswer = (empty: number) => (seen: Seen, res: import('node:http').ServerResponse) => {
  if (seen.path.startsWith('/generation')) {
    res.writeHead(404);
    return res.end();
  }
  const chats = emptyCalls.get(res.req.socket.localPort ?? 0) ?? 0;
  emptyCalls.set(res.req.socket.localPort ?? 0, chats + 1);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const id = `gen-${chats + 1}`;
  if (chats < empty) {
    res.write(`data: ${JSON.stringify({ id, choices: [{ delta: { reasoning: 'คิดอยู่' } }] })}\n\n`);
    res.write(
      `data: ${JSON.stringify({ id, choices: [{ delta: { content: '' }, finish_reason: 'stop' }] })}\n\n`,
    );
  } else {
    res.write(`data: ${JSON.stringify({ id, choices: [{ delta: { content: 'ระยะทาง ' } }] })}\n\n`);
    res.write(
      `data: ${JSON.stringify({ id, choices: [{ delta: { content: '5 กม.' }, finish_reason: 'stop' }] })}\n\n`,
    );
  }
  res.write(
    `data: ${JSON.stringify({ id, choices: [], usage: { prompt_tokens: 1000, completion_tokens: 50, cost: 0.001 } })}\n\n`,
  );
  res.end('data: [DONE]\n\n');
};
const emptyCalls = new Map<number, number>();

test('an answer that is only reasoning is asked again with reasoning off, behind the same stream', async () => {
  const t = await setup(emptyThenAnswer(1));
  try {
    const response = await t.call('/v1/chat/completions', 'staff', ask('step-chat'));
    assert.equal(response.status, 200);
    const text = await response.text();
    const chats = t.upstream.seen.filter((s) => s.path === '/chat/completions');
    assert.equal(chats.length, 2);
    assert.equal(chats[0].body.reasoning, undefined);
    assert.deepEqual(chats[1].body.reasoning, { enabled: false });
    assert.equal(chats[1].body.model, chats[0].body.model);
    // The first stream's end is held back: one finish, one [DONE], and the answer from the second call.
    assert.match(text, /คิดอยู่/);
    assert.match(text, /5 กม\./);
    assert.equal(text.match(/\[DONE\]/g)?.length, 1);
    assert.equal(text.match(/finish_reason":"stop"/g)?.length, 1);
    const totals = await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 2,
    );
    assert.equal(totals.org.usd, 0.002, 'both calls are billed and counted');
  } finally {
    await t.close();
  }
});

test('an empty answer after tool results with tools off is asked again with words that say to answer', async () => {
  const settings = structuredClone(SETTINGS) as any;
  settings.models.find((m: any) => m.id === 'step-chat').emptyAnswerFallback = 'step-long';
  const t = await setup(emptyThenAnswer(2), { settings });
  try {
    const messages = [
      { role: 'user', content: 'เริ่มที่ขั้นตอนอะไร' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'step_tool', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'ผลอ่านเอกสาร' },
    ];
    const body = { ...ask('step-chat'), messages, tool_choice: 'none' };
    assert.match(await (await t.call('/v1/chat/completions', 'staff', body)).text(), /5 กม\./);
    const chats = t.upstream.seen.filter((s) => s.path === '/chat/completions').map((s) => s.body);
    assert.equal(chats.length, 3);
    assert.equal(chats[0].messages[2].content, 'ผลอ่านเอกสาร', 'the first request goes as it came');
    for (const again of chats.slice(1)) {
      assert.match(JSON.stringify(again.messages[2].content), /ผลอ่านเอกสาร.*write the answer now/);
      assert.notDeepEqual(again.reasoning, { enabled: false });
    }
    assert.equal(chats[2].model, 'anthropic/claude-sonnet-5.5');
  } finally {
    await t.close();
  }
});

test('a model that answers empty twice hands the request to its emptyAnswerFallback', async () => {
  const settings = structuredClone(SETTINGS) as any;
  settings.models.find((m: any) => m.id === 'step-chat').emptyAnswerFallback = 'step-long';
  const t = await setup(emptyThenAnswer(2), { settings });
  try {
    const text = await (await t.call('/v1/chat/completions', 'staff', ask('step-chat'))).text();
    const chats = t.upstream.seen.filter((s) => s.path === '/chat/completions');
    assert.deepEqual(
      chats.map((c) => c.body.model),
      ['anthropic/claude-haiku-5.5', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'],
    );
    assert.equal(chats[2].body.reasoning, undefined, 'the stand-in is asked as the client asked');
    assert.match(text, /5 กม\./);
    assert.equal(text.match(/\[DONE\]/g)?.length, 1);
  } finally {
    await t.close();
  }
});

test('without a stand-in, an answer still empty after the retry ends the stream as the model ended it', async () => {
  const t = await setup(emptyThenAnswer(5));
  try {
    const text = await (await t.call('/v1/chat/completions', 'staff', ask('step-chat'))).text();
    assert.equal(t.upstream.seen.filter((s) => s.path === '/chat/completions').length, 2);
    assert.doesNotMatch(text, /5 กม\./);
    assert.equal(text.match(/\[DONE\]/g)?.length, 1);
    assert.equal(text.match(/finish_reason":"stop"/g)?.length, 1);
  } finally {
    await t.close();
  }
});

test('emptyAnswerFallback must name another model', () => {
  const settings = structuredClone(SETTINGS) as any;
  settings.models[1].emptyAnswerFallback = 'step-chat';
  assert.throws(() => AiGatewayConfig.parse(settings), /emptyAnswerFallback/);
});

test('the engine reads the recovered stream as one answer', async () => {
  const t = await setup(emptyThenAnswer(1));
  try {
    const answer = await compatibleRun(
      'จาก step ไปหอประชุม',
      { baseUrl: 'http://127.0.0.1/v1', model: 'step-chat' },
      { key: 'staff', emit: () => {} },
      (async (_url: string, init: RequestInit) =>
        t.call('/v1/chat/completions', 'staff', JSON.parse(String(init.body)), {
          signal: init.signal ?? null,
        })) as unknown as typeof fetch,
    );
    assert.equal(answer, 'ระยะทาง 5 กม.');
  } finally {
    await t.close();
  }
});

/**
 * A fake OpenRouter whose first `failing` chat streams break inside a 200 response with an error event, the way
 * OpenRouter reports a provider failure after streaming has started. `afterText` sends some answer text first.
 */
const errorThenAnswer =
  (failing: number, afterText = false) =>
  (seen: Seen, res: import('node:http').ServerResponse) => {
    if (seen.path.startsWith('/generation')) {
      res.writeHead(404);
      return res.end();
    }
    const port = res.req.socket.localPort ?? 0;
    const chats = errorCalls.get(port) ?? 0;
    errorCalls.set(port, chats + 1);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const id = `gen-${chats + 1}`;
    if (chats < failing) {
      res.write(`data: ${JSON.stringify({ id, choices: [{ delta: { reasoning: 'คิดอยู่' } }] })}\n\n`);
      if (afterText)
        res.write(`data: ${JSON.stringify({ id, choices: [{ delta: { content: 'ระยะ' } }] })}\n\n`);
      res.write(
        `data: ${JSON.stringify({ id, error: { code: 502, message: 'Provider returned error' }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] })}\n\n`,
      );
      return res.end('data: [DONE]\n\n');
    }
    res.write(`data: ${JSON.stringify({ id, choices: [{ delta: { content: 'ระยะทาง ' } }] })}\n\n`);
    res.write(
      `data: ${JSON.stringify({ id, choices: [{ delta: { content: '5 กม.' }, finish_reason: 'stop' }] })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({ id, choices: [], usage: { prompt_tokens: 1000, completion_tokens: 50, cost: 0.001 } })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  };
const errorCalls = new Map<number, number>();

test('a provider error inside the stream before any answer is asked again behind the same stream and logged', async () => {
  const t = await setup(errorThenAnswer(1));
  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    const text = await (await t.call('/v1/chat/completions', 'staff', ask('step-chat'))).text();
    const chats = t.upstream.seen.filter((s) => s.path === '/chat/completions');
    assert.equal(chats.length, 2);
    assert.equal(chats[1].body.model, chats[0].body.model);
    assert.equal(chats[1].body.reasoning, undefined, 'asked again as the client asked');
    assert.doesNotMatch(text, /"error":\{/, 'the held error never reaches the client');
    assert.match(text, /5 กม\./);
    assert.equal(text.match(/\[DONE\]/g)?.length, 1);
    assert.ok(logged.some((l) => l[0] === 'ai stream error' && l[2] === '502' && l[3] === 'before-answer'));
    const entries = await until(
      async () =>
        (await readFile(join(t.dir, 'ai-usage', `${monthOf(NOW)}.jsonl`), 'utf8').catch(() => ''))
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l)),
      (v) => v.length === 2,
    );
    assert.deepEqual(entries.map((e) => e.outcome).sort(), ['error', 'ok']);
  } finally {
    console.error = original;
    await t.close();
  }
});

test('a provider error that keeps coming goes to the stand-in, then reaches the client as it came', async () => {
  const settings = structuredClone(SETTINGS) as any;
  settings.models.find((m: any) => m.id === 'step-chat').fallback = 'step-long';
  const t = await setup(errorThenAnswer(2), { settings });
  try {
    const text = await (await t.call('/v1/chat/completions', 'staff', ask('step-chat'))).text();
    const chats = t.upstream.seen.filter((s) => s.path === '/chat/completions');
    assert.deepEqual(
      chats.map((c) => c.body.model),
      ['anthropic/claude-haiku-5.5', 'anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'],
    );
    assert.match(text, /5 กม\./);
  } finally {
    await t.close();
  }
  const u = await setup(errorThenAnswer(5));
  try {
    const text = await (await u.call('/v1/chat/completions', 'staff', ask('step-chat'))).text();
    assert.equal(u.upstream.seen.filter((s) => s.path === '/chat/completions').length, 2);
    assert.equal(text.match(/"error":\{/g)?.length, 1, 'only the last error goes out');
    assert.equal(text.match(/\[DONE\]/g)?.length, 1);
  } finally {
    await u.close();
  }
});

test('a provider error after the answer has started is passed on, not retried', async () => {
  const t = await setup(errorThenAnswer(1, true));
  try {
    const text = await (await t.call('/v1/chat/completions', 'staff', ask('step-chat'))).text();
    assert.equal(t.upstream.seen.filter((s) => s.path === '/chat/completions').length, 1);
    assert.match(text, /"error":\{/);
    assert.doesNotMatch(text, /5 กม\./);
  } finally {
    await t.close();
  }
});

/** A provider that stops sending but keeps the connection open, with only OpenRouter's comment lines still coming. */
const goesSilent = (failing: number, afterText: boolean) => {
  let chats = 0;
  return (seen: Seen, res: import('node:http').ServerResponse) => {
    if (seen.path.startsWith('/generation')) {
      res.writeHead(404);
      return res.end();
    }
    if (chats++ >= failing) return streamReply()(seen, res);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(
      `data: ${JSON.stringify({ choices: [{ delta: afterText ? { content: 'ระยะ' } : { reasoning: 'คิดอยู่' } }] })}\n\n`,
    );
    const alive = setInterval(() => res.write(': OPENROUTER PROCESSING\n\n'), 20);
    res.on('close', () => clearInterval(alive));
  };
};

test('a provider that goes silent before the answer is asked again behind the same stream', async () => {
  const t = await setup(goesSilent(1, false), { streamQuietMs: { firstMs: 1_000, nextMs: 150 } });
  try {
    const text = await (await t.call('/v1/chat/completions', 'staff', ask())).text();
    assert.equal(t.upstream.seen.filter((s) => s.path === '/chat/completions').length, 2);
    assert.match(text, /สวัส/);
    assert.equal(text.match(/\[DONE\]/g)?.length, 1);
  } finally {
    await t.close();
  }
});

test('a provider that goes silent in the middle of an answer ends the stream unfinished, for the engine to retry', async () => {
  const t = await setup(goesSilent(1, true), { streamQuietMs: { firstMs: 1_000, nextMs: 150 } });
  try {
    const text = await (await t.call('/v1/chat/completions', 'staff', ask())).text();
    assert.equal(t.upstream.seen.filter((s) => s.path === '/chat/completions').length, 1);
    assert.match(text, /ระยะ/);
    assert.doesNotMatch(text, /\[DONE\]/);
  } finally {
    await t.close();
  }
});

test('the engine reads a stream recovered from a provider error as one answer', async () => {
  const t = await setup(errorThenAnswer(1));
  try {
    const answer = await compatibleRun(
      'จาก step ไปหอประชุม',
      { baseUrl: 'http://127.0.0.1/v1', model: 'step-chat' },
      { key: 'staff', emit: () => {} },
      (async (_url: string, init: RequestInit) =>
        t.call('/v1/chat/completions', 'staff', JSON.parse(String(init.body)), {
          signal: init.signal ?? null,
        })) as unknown as typeof fetch,
    );
    assert.equal(answer, 'ระยะทาง 5 กม.');
  } finally {
    await t.close();
  }
});

test('each request is tagged with its kind of work, the tools its answer asked for and the app that sent it', async () => {
  const toolAnswer = (seen: Seen, res: import('node:http').ServerResponse) => {
    if (seen.path.startsWith('/generation')) return streamReply()(seen, res);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    // The fence arrives split across deltas, as a real stream does.
    for (const piece of ['กำลังค้นข้อมูล\n```step-', 'tool\n{"tool":"web_', 'search","input":"ปฏิทิน"}\n```'])
      res.write(`data: ${JSON.stringify({ id: 'gen-3', choices: [{ delta: { content: piece } }] })}\n\n`);
    res.write(
      `data: ${JSON.stringify({ id: 'gen-3', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  };
  const t = await setup(toolAnswer, { internalSecret: 'y'.repeat(40) });
  try {
    await (await t.call('/v1/chat/completions', 'staff', ask())).text();
    await (await t.call('/v1/chat/completions', 'staff', ask('step-long'))).text();
    const picture = {
      role: 'user',
      content: [
        { type: 'text', text: 'ใบเสร็จ' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      ],
    };
    await (await t.call('/v1/chat/completions', 'staff', ask('step-chat', { messages: [picture] }))).text();
    const web = t.internal!.sign({ userId: 'g1002', email: 'other@step.example' });
    const toolTurn = { role: 'user', content: '<tool_results>\n[web_search] ...\n</tool_results>' };
    await (await t.call('/v1/chat/completions', web, ask('step-chat', { messages: [toolTurn] }))).text();
    const totals = await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 4,
    );
    // The totals count a request just before its line reaches the file.
    const lines = await until(
      async () =>
        (await readFile(join(t.dir, 'ai-usage', `${monthOf(NOW)}.jsonl`), 'utf8'))
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      (v) => v.length === 4,
    );
    assert.deepEqual(lines.map((l) => [l.feature, l.source, l.toolStep ?? false, l.tools ?? []]).sort(), [
      ['chat', 'desktop', false, ['web_search']],
      ['chat', 'web', true, ['web_search']],
      ['document', 'desktop', false, ['web_search']],
      ['file', 'desktop', false, ['web_search']],
    ]);
    // Only the kind and tool names are written: no prompt or answer text.
    const raw = await readFile(join(t.dir, 'ai-usage', `${monthOf(NOW)}.jsonl`), 'utf8');
    assert.ok(!raw.includes('ปฏิทิน') && !raw.includes('ใบเสร็จ') && !raw.includes('กำลังค้น'));
    assert.equal(totals.tools.get('web_search'), 4);
    const report = await (await t.call('/v1/admin/usage', 'admin')).json();
    assert.deepEqual(
      report.features.map((f: any) => [f.id, f.requests, f.toolSteps]),
      [
        ['chat', 2, 1],
        ['document', 1, 0],
        ['file', 1, 0],
      ],
    );
    assert.deepEqual(report.tools, [{ name: 'web_search', calls: 4 }]);
    assert.equal(report.sources.web.requests, 1);
    assert.equal(report.sources.desktop.requests, 3);
  } finally {
    await t.close();
  }
});

test('administrators set teams from the web; the report follows who is in each team now, caps carry over', async () => {
  const t = await setup();
  try {
    await (await t.call('/v1/chat/completions', 'other', ask())).text();
    await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 1,
    );
    let report = await (await t.call('/v1/admin/usage', 'admin')).json();
    assert.equal(report.teams.editable, true);
    assert.deepEqual(
      report.departments.map((d: any) => [d.id, d.requests]),
      [
        ['unassigned', 1],
        ['it', 0],
      ],
    );
    const put = (who: string, body: unknown) => t.call('/v1/admin/teams', who, body, { method: 'PUT' });
    const teams = {
      teams: [
        { id: 'it', name: 'งานไอที', members: ['staff@step.example'] },
        { name: 'งานการเงิน', members: ['OTHER@step.example'] },
      ],
    };
    assert.equal((await put('staff', teams)).status, 403);
    const twice = {
      teams: [
        { name: 'ก', members: ['staff@step.example'] },
        { name: 'ข', members: ['staff@step.example'] },
      ],
    };
    const refused = await put('admin', twice);
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).error.message, 'หนึ่งคนอยู่ได้ทีมเดียว');
    const saved = await (await put('admin', teams)).json();
    const finance = saved.teams.find((x: any) => x.name === 'งานการเงิน');
    assert.match(finance.id, /^t-[0-9a-f]{8}$/);
    assert.deepEqual(finance.members, ['other@step.example']);
    report = await (await t.call('/v1/admin/usage', 'admin')).json();
    // What other@ used before the team existed now shows under the new team.
    assert.deepEqual(
      report.departments.map((d: any) => [d.name, d.requests, d.people, d.capUsd, d.features[0]?.name]),
      [
        ['งานการเงิน', 1, 1, undefined, 'แชต'],
        ['งานไอที', 0, 0, 10, undefined],
      ],
    );
    assert.equal(report.users[0].department, 'งานการเงิน');
    // The settings file's cap for งานไอที still applies to its members.
    const mine = await (await t.call('/v1/usage', 'staff')).json();
    assert.equal(mine.capUsd, 5);
  } finally {
    await t.close();
  }
});

test('an administrator sets the monthly budget on the web: it replaces the settings file, up to the ceiling', async () => {
  const t = await setup(streamReply(), {
    settings: { ...SETTINGS, budget: { ...SETTINGS.budget, orgMonthlyUsd: 5, orgMonthlyMaxUsd: 20 } },
  });
  try {
    const put = (who: string, body: unknown) => t.call('/v1/admin/budget', who, body, { method: 'PUT' });
    const org = async () => (await (await t.call('/v1/admin/usage', 'admin')).json()).org;
    assert.deepEqual((await org()).budget, {
      editable: true,
      userCapUsd: 3,
      ceilingUsd: 20,
      thbPerUsd: 33,
    });
    assert.equal((await org()).capUsd, 5);
    await t.ledger.record({
      at: new Date(NOW).toISOString(),
      userId: 'g1',
      email: 'someone@step.example',
      department: 'unassigned',
      model: 'step-chat',
      upstream: 'synthetic',
      inputTokens: 1,
      outputTokens: 1,
      cachedTokens: 0,
      costUsd: 5,
      costSource: 'provider',
      outcome: 'ok',
    });
    assert.equal((await t.call('/v1/chat/completions', 'other', ask())).status, 429, 'the $5 is used up');
    assert.equal((await put('staff', { orgMonthlyUsd: 10, userMonthlyUsd: 3 })).status, 403);
    for (const bad of [0, -1, 21, '10', null])
      assert.equal((await put('admin', { orgMonthlyUsd: bad, userMonthlyUsd: 3 })).status, 400, String(bad));
    assert.equal((await put('admin', { orgMonthlyUsd: 10, userMonthlyUsd: 0 })).status, 400);
    assert.equal((await org()).capUsd, 5, 'a refused budget changes nothing');
    const saved = await put('admin', { orgMonthlyUsd: 10, userMonthlyUsd: 4 });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).orgMonthlyUsd, 10);
    assert.equal((await stat(join(t.dir, 'ai-budget.json'))).mode & 0o777, 0o600);
    assert.equal((await org()).capUsd, 10);
    assert.equal((await (await t.call('/v1/usage', 'other')).json()).capUsd, 4, 'each person’s cap too');
    const answered = await t.call('/v1/chat/completions', 'other', ask());
    assert.equal(answered.status, 200, 'the new budget counts at once');
    await answered.text();
    // Lowering the ceiling on the server holds a budget set before it.
    await writeFile(
      t.settingsPath,
      JSON.stringify({ ...SETTINGS, budget: { ...SETTINGS.budget, orgMonthlyUsd: 5, orgMonthlyMaxUsd: 8 } }),
    );
    assert.deepEqual([(await org()).capUsd, (await org()).budget.ceilingUsd], [8, 8]);
    // Without a ceiling nothing here stands in the way of a bigger budget later.
    await writeFile(t.settingsPath, JSON.stringify(SETTINGS));
    assert.equal((await put('admin', { orgMonthlyUsd: 2_500, userMonthlyUsd: 100 })).status, 200);
    assert.deepEqual([(await org()).capUsd, (await org()).budget.ceilingUsd], [2_500, undefined]);
    // A damaged file falls back to the settings file instead of stopping AI for everyone.
    await writeFile(join(t.dir, 'ai-budget.json'), '{"orgMonthlyUsd":');
    assert.equal((await org()).capUsd, SETTINGS.budget.orgMonthlyUsd);
  } finally {
    await t.close();
  }
});

test('a team people picked themselves counts in the report until an administrator sets one, and never moves a cap', async () => {
  const t = await setup();
  try {
    await (await t.call('/v1/chat/completions', 'other', ask())).text();
    await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 1,
    );
    const usage = (who: string, body: unknown) => t.call('/v1/admin/usage', who, body, { method: 'POST' });
    const picked = (id: string, name: string, ...members: string[]) => ({
      chosenTeams: [{ id, name, members }],
    });
    assert.equal((await usage('staff', picked('afp', 'บัญชี', 'other@step.example'))).status, 403);
    assert.equal((await usage('admin', { month: '2026-13' })).status, 400);
    const rows = async (body: unknown) => {
      const report = await (await usage('admin', body)).json();
      assert.equal(report.users[0].capUsd, 3, 'งานไอที has its own $5 cap; picking it does not give it');
      return [
        report.users[0].department,
        report.departments
          .filter((d: any) => d.requests)
          .map((d: any) => [d.id, d.people, d.features[0].name]),
      ];
    };
    assert.deepEqual(await rows({}), ['ไม่ระบุทีม', [['unassigned', 1, 'แชต']]]);
    assert.deepEqual(await rows(picked('afp', 'บัญชี', 'OTHER@step.example')), [
      'บัญชี',
      [['afp', 1, 'แชต']],
    ]);
    // The same team by name under an administrator's own id is one team, not two.
    assert.deepEqual(await rows(picked('tech', 'งานไอที', 'other@step.example')), [
      'งานไอที',
      [['it', 1, 'แชต']],
    ]);
    const saved = await t.call(
      '/v1/admin/teams',
      'admin',
      { teams: [{ name: 'งานพัสดุ', members: ['other@step.example'] }] },
      { method: 'PUT' },
    );
    assert.equal(saved.status, 200);
    const [name] = await rows(picked('afp', 'บัญชี', 'other@step.example'));
    assert.equal(name, 'งานพัสดุ');
  } finally {
    await t.close();
  }
});

test('tool names come from step-tool fences and native step_tool calls, never anything else of the answer', () => {
  const names = new ToolNames();
  names.addText(
    'ดูให้ครับ\n```step-tool\n{"tool":"reference","input":"x"}\n```\n```step-tool\n{"tool":"bad name!"}\n```',
  );
  names.addToolCalls([{ index: 0, function: { name: 'step_tool', arguments: '{"tool":"google_' } }]);
  names.addToolCalls([{ index: 0, function: { arguments: 'workspace","input":""}' } }]);
  assert.deepEqual(names.names(), ['reference', 'google_workspace']);
  assert.equal(chatFeature('step-long', false), 'document');
  assert.equal(chatFeature('step-long', true), 'file');
  assert.equal(chatFeature('step-chat', false), 'chat');
  assert.equal(continuesTool([{ role: 'tool', content: '' }]), true);
  assert.equal(continuesTool([{ role: 'user', content: 'สวัสดี' }]), false);
});

test('prompt cache is the standard: a session id per conversation, and Claude caches only a continued conversation', async () => {
  const settings = {
    ...SETTINGS,
    models: [
      ...SETTINGS.models,
      {
        id: 'step-open',
        label: 'โมเดลเปิด',
        upstream: 'deepseek/deepseek-v4.1-flash-1214',
        price: { input: 0.1, output: 0.3 },
      },
      {
        id: 'step-explicit',
        label: 'cache เมื่อสั่ง',
        upstream: 'example/explicit-cache-model',
        price: { input: 0.4, output: 1.2, cachedInput: 0.04, cacheWrite: 0.5 },
      },
      {
        id: 'step-plain',
        label: 'ไม่ใช้ cache',
        upstream: 'anthropic/claude-haiku-5.5',
        price: { input: 0.1, output: 0.5 },
        promptCache: 'off',
      },
    ],
  };
  const t = await setup(streamReply(), { settings });
  try {
    const later = [
      { role: 'system', content: 'ตอบเป็นภาษาไทย' },
      { role: 'user', content: 'สวัสดี' },
      { role: 'assistant', content: 'สวัสดีครับ' },
      { role: 'user', content: 'ต่อเลย' },
    ];
    for (const body of [
      ask('step-chat'),
      ask('step-chat', { messages: later }),
      ask('step-open', { messages: later }),
      ask('step-plain', { messages: later }),
      ask('step-explicit', { messages: later }),
      ask('step-chat', {
        messages: [
          {
            role: 'system',
            content: [{ type: 'text', text: 'ตอบเป็นภาษาไทย', cache_control: { type: 'ephemeral' } }],
          },
          ...later.slice(1),
        ],
      }),
    ])
      assert.equal((await t.call('/v1/chat/completions', 'staff', body)).status, 200);
    const [first, next, open, plain, explicit, marked] = t.upstream.seen
      .filter((s) => s.path === '/chat/completions')
      .map((s) => s.body);
    assert.match(first.session_id, /^[0-9a-f]{32}$/);
    assert.equal(next.session_id, first.session_id, 'the same chat keeps its id as it grows');
    assert.equal(first.cache_control, undefined, 'a one-off Claude request pays no cache write');
    assert.deepEqual(next.cache_control, { type: 'ephemeral' });
    assert.match(open.session_id, /^[0-9a-f]{32}$/);
    assert.notEqual(open.session_id, next.session_id, 'another model is another session');
    assert.equal(open.cache_control, undefined, 'DeepSeek caches by itself');
    assert.equal(plain.session_id, undefined);
    assert.equal(plain.cache_control, undefined);
    assert.deepEqual(
      explicit.cache_control,
      { type: 'ephemeral' },
      'a cache write above input = cache on request',
    );
    assert.equal(marked.cache_control, undefined, 'a client that marked its own breakpoints keeps them');
    assert.doesNotMatch(JSON.stringify(first), /staff@|g1001/);

    // Another person asking the same thing gets another session.
    assert.equal((await t.call('/v1/chat/completions', 'other', ask('step-chat'))).status, 200);
    assert.notEqual(t.upstream.seen.at(-1)?.body.session_id, first.session_id);
  } finally {
    await t.close();
  }
});

test('cache reads, writes and the estimated saving are kept in the ledger and the admin report', async () => {
  const cached = (_seen: Seen, res: import('node:http').ServerResponse) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(
      JSON.stringify({
        id: 'gen-c',
        choices: [{ message: { role: 'assistant', content: 'สวัสดี' } }],
        usage: {
          prompt_tokens: 10_000,
          completion_tokens: 100,
          cost: 0.0004,
          prompt_tokens_details: { cached_tokens: 8_000, cache_write_tokens: 1_000 },
        },
      }),
    );
  };
  const settings = {
    ...SETTINGS,
    models: SETTINGS.models.map((m) =>
      m.id === 'step-chat'
        ? { ...m, price: { input: 0.1, output: 0.5, cachedInput: 0.01, cacheWrite: 0.125 } }
        : m,
    ),
  };
  const t = await setup(cached, { settings });
  try {
    assert.equal(
      (await t.call('/v1/chat/completions', 'staff', ask('step-chat', { stream: false }))).status,
      200,
    );
    const totals = await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 1,
    );
    assert.equal(totals.org.cachedTokens, 8_000);
    assert.equal(totals.org.cacheWriteTokens, 1_000);
    // 8,000 × (0.1 − 0.01) − 1,000 × (0.125 − 0.1), per million tokens.
    assert.equal(totals.org.cacheSavedUsd, 0.000695);
    assert.equal(totals.org.usd, 0.0004, "OpenRouter's own cost stays the bill");
    const report = await (await t.call('/v1/admin/usage', 'admin')).json();
    assert.deepEqual(report.org.cache, {
      inputTokens: 10_000,
      cachedTokens: 8_000,
      cacheWriteTokens: 1_000,
      savedUsd: 0.000695,
      savedThb: 0,
    });
  } finally {
    await t.close();
  }
});

test('a picture to edit goes upstream as input_references; web addresses and other kinds are refused', async () => {
  const t = await setup(pictureReply(), { settings: WITH_IMAGES });
  try {
    const source = `data:image/png;base64,${PICTURE}`;
    const ok = await t.call('/v1/images', 'staff', {
      prompt: 'เปลี่ยนพื้นหลังเป็นสีฟ้า',
      input_references: [{ type: 'image_url', image_url: { url: source } }],
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(t.upstream.seen[0].body.input_references, [
      { type: 'image_url', image_url: { url: source } },
    ]);
    assert.deepEqual(t.upstream.seen[0].body.provider, { zdr: true, only: ['openai'] });
    for (const input_references of [
      [{ type: 'image_url', image_url: { url: 'https://example.org/a.png' } }],
      [{ type: 'image_url', image_url: { url: 'data:image/svg+xml;base64,PHN2Zz4=' } }],
      [],
      Array(4).fill({ type: 'image_url', image_url: { url: source } }),
      'data:image/png;base64,AAAA',
    ])
      assert.equal(
        (await t.call('/v1/images', 'staff', { prompt: 'แก้รูป', input_references })).status,
        400,
        JSON.stringify(input_references).slice(0, 80),
      );
    assert.equal(t.upstream.seen.length, 1);
  } finally {
    await t.close();
  }
});

const WITH_SPEECH = {
  ...SETTINGS,
  speechModels: [
    {
      id: 'step-speech',
      label: 'เสียงพูด',
      upstream: 'inworld/inworld-tts-2',
      voice: 'th-voice-a',
      voices: ['th-voice-b'],
      pricePer1kCharsUsd: 0.02,
      default: true,
      providers: ['inworld'],
    },
  ],
  budget: { ...SETTINGS.budget, userMonthlySpeechChars: 30 },
};
const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(200)]);
const speechReply = (_seen: Seen, res: import('node:http').ServerResponse) => {
  res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': String(MP3.length) });
  return res.end(MP3);
};

test('speech goes to the speech API with ZDR, the STeP voice list and a price per character; the month caps characters', async () => {
  const t = await setup(speechReply, { settings: WITH_SPEECH });
  try {
    const models = (await (await t.call('/v1/audio/models', 'staff')).json()) as any;
    assert.deepEqual(models.data, [
      {
        id: 'step-speech',
        name: 'เสียงพูด',
        object: 'model',
        owned_by: 'step',
        voices: ['th-voice-a', 'th-voice-b'],
      },
    ]);
    const text = 'ขอเชิญประชุมประจำเดือนธันวาคม';
    const response = await t.call('/v1/audio/speech', 'staff', { input: text, voice: 'th-voice-b' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'audio/mpeg');
    assert.equal(response.headers.get('x-step-model'), 'step-speech');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), MP3);
    const sent = t.upstream.seen[0];
    assert.equal(sent.path, '/audio/speech');
    assert.equal(sent.authorization, `Bearer ${KEY}`);
    assert.equal(sent.body.model, 'inworld/inworld-tts-2');
    assert.equal(sent.body.voice, 'th-voice-b');
    assert.equal(sent.body.response_format, 'mp3');
    assert.deepEqual(sent.body.provider, { zdr: true, data_collection: 'deny', only: ['inworld'] });
    const totals = await t.ledger.totals(monthOf(NOW));
    assert.equal(totals.users.get(STAFF.userId)?.speechChars, text.length);
    assert.equal(totals.users.get(STAFF.userId)?.usd, Math.round(text.length * 20) / 1_000_000);
    assert.equal(totals.features.get('speech')?.requests, 1);
    const over = await t.call('/v1/audio/speech', 'staff', { input: 'อีกสามคำ' });
    assert.equal(over.status, 429);
    assert.equal(((await over.json()) as any).error.code, 'quota_exceeded');
    for (const body of [
      { input: '' },
      { input: 'ก'.repeat(4001) },
      { input: 'สวัสดี', voice: 'someone-else' },
      { input: 'สวัสดี', model: 'step-chat' },
    ])
      assert.equal(
        (await t.call('/v1/audio/speech', 'other', body)).status,
        400,
        JSON.stringify(body).slice(0, 60),
      );
    assert.equal(t.upstream.seen.length, 1);
  } finally {
    await t.close();
  }
  const off = await setup(speechReply);
  try {
    const response = await off.call('/v1/audio/speech', 'staff', { input: 'สวัสดี' });
    assert.equal(response.status, 403);
    assert.equal(((await response.json()) as any).error.code, 'speech_disabled');
  } finally {
    await off.close();
  }
});

test('speech with no Zero Data Retention provider says so; a JSON answer is not kept as sound and costs nothing', async () => {
  for (const [status, type, code] of [
    [404, 'application/json', 'speech_unavailable'],
    [200, 'application/json', 'upstream_invalid'],
  ] as const) {
    const t = await setup(
      (_seen, res) => {
        res.writeHead(status, { 'content-type': type });
        return res.end(JSON.stringify({ error: { code: status, message: 'No endpoint found' } }));
      },
      { settings: WITH_SPEECH },
    );
    try {
      const response = await t.call('/v1/audio/speech', 'staff', { input: 'สวัสดี' });
      assert.equal(response.status, 502);
      assert.equal(((await response.json()) as any).error.code, code);
      const totals = await t.ledger.totals(monthOf(NOW));
      assert.equal(totals.users.get(STAFF.userId)?.usd, 0);
      assert.equal(totals.users.get(STAFF.userId)?.speechChars, 0);
    } finally {
      await t.close();
    }
  }
});

test('a person sees what answers them now: real model name, picture reader, stand-in, levels and own month', async () => {
  const settings = {
    ...SETTINGS,
    models: [
      { ...SETTINGS.models[0] },
      { ...SETTINGS.models[1], fallback: 'step-long', vision: false },
      {
        id: 'step-read',
        label: 'อ่านรูป',
        upstream: 'google/gemini-3.5-flash',
        price: { input: 0.3, output: 2.5 },
        vision: true,
      },
    ],
    routes: { images: 'step-read' },
  };
  const catalog = (id: string, name: string, reasoning?: unknown) => ({
    id,
    name,
    pricing: { prompt: '0.0000001', completion: '0.0000005' },
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
    ...(reasoning ? { reasoning } : {}),
  });
  const t = await setup(
    (seen, res) => {
      if (seen.path === '/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify({
            data: [
              catalog('anthropic/claude-haiku-5.5', 'Anthropic: Claude Haiku 5.5', {
                supported_efforts: ['low', 'medium', 'high'],
                default_effort: 'medium',
              }),
              catalog('anthropic/claude-sonnet-5.5', 'Anthropic: Claude Sonnet 5.5'),
              catalog('google/gemini-3.5-flash', 'Google: Gemini 3.5 Flash'),
              catalog('deepseek/deepseek-v4.1-flash', 'DeepSeek: DeepSeek V4.1 Flash'),
            ],
          }),
        );
      }
      return streamReply()(seen, res);
    },
    { settings, internalSecret: 'synthetic-cloud-runtime-token-secret' },
  );
  try {
    const mine = (await (await t.call('/v1/status?model=step-chat', 'staff')).json()) as any;
    assert.deepEqual(mine.model, {
      id: 'step-chat',
      label: 'งานทั่วไป',
      name: 'Anthropic: Claude Haiku 5.5',
      upstream: 'anthropic/claude-haiku-5.5',
      maxOutputTokens: 8192,
      contextWindow: 128_000,
    });
    assert.deepEqual(mine.pictures, {
      name: 'Google: Gemini 3.5 Flash',
      upstream: 'google/gemini-3.5-flash',
    });
    assert.deepEqual(mine.fallback, {
      name: 'Anthropic: Claude Sonnet 5.5',
      upstream: 'anthropic/claude-sonnet-5.5',
    });
    assert.deepEqual(mine.thinking, { levels: ['low', 'medium', 'high'], default: 'medium' });
    assert.equal(mine.usage.capUsd, 5);
    assert.equal(mine.usage.month, '2026-11');

    // The document model answers for itself; an unknown name falls back to the organization's default.
    const long = (await (await t.call('/v1/status?model=step-long', 'staff')).json()) as any;
    assert.equal(long.model.name, 'Anthropic: Claude Sonnet 5.5');
    assert.equal(long.fallback, null);
    const unknown = (await (await t.call('/v1/status?model=nope', 'staff')).json()) as any;
    assert.equal(unknown.model.id, 'step-chat');

    // An administrator's Workspace model (a catalog pick) is what a Workspace person is told answers them.
    await writeFile(
      join(t.dir, 'ai-routing.json'),
      JSON.stringify({ chatModel: 'deepseek/deepseek-v4.1-flash', documentModel: null, visionModel: null }),
    );
    const cloud = t.internal!.sign(STAFF);
    const routed = (await (await t.call('/v1/status?model=step-chat', cloud)).json()) as any;
    assert.equal(routed.model.name, 'DeepSeek: DeepSeek V4.1 Flash');
    assert.equal(routed.model.id, 'step-chat');
    assert.equal((await t.call('/v1/status', undefined)).status, 401);
  } finally {
    await t.close();
  }
});

test('OpenRouter credits fall back to runtime key and write-only key rotation verifies before atomic save', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-proxy-key-rot-'));
  const settingsPath = join(dir, 'ai-gateway.json');
  const keyPath = join(dir, 'openrouter-key');
  const initialKey = 'sk-or-v1-synthetic-initial-key-1111';
  const rotatedKey = 'sk-or-v1-synthetic-rotated-key-9999';
  await writeFile(settingsPath, JSON.stringify(SETTINGS));
  await writeFile(keyPath, initialKey + '\n', { mode: 0o600 });

  const upstream = await fakeOpenRouter((seen, res) => {
    if (seen.path === '/key') {
      if (seen.authorization === `Bearer ${initialKey}` || seen.authorization === `Bearer ${rotatedKey}`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ data: { usage: 4.99, limit: 10, limit_remaining: 5.01 } }));
      }
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { code: 401, message: 'Invalid API key' } }));
    }
    if (seen.path === '/credits') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: { total_credits: 5, total_usage: 5 } }));
    }
    if (seen.path === '/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [] }));
    }
    return streamReply()(seen, res);
  });

  const invited = new Set(Object.values(people).map((p) => p.email));
  const proxy = createAiProxy({
    key: async () => (await readFile(keyPath, 'utf8').catch(() => '')).trim() || undefined,
    openRouterKeyFile: keyPath,
    cloudModelFile: join(dir, 'cloud-model'),
    routingFile: join(dir, 'ai-routing.json'),
    authenticate,
    invited: () => invited,
    config: configFile(settingsPath),
    ledger: new UsageLedger(dir),
    upstream: upstream.url,
    now: () => NOW,
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const call = (path: string, who: string, body?: unknown, method?: string) =>
    fetch(base + path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        authorization: `Bearer ${who}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  try {
    // Without managementKey, /credits still loads via the regular OpenRouter runtime key and never leaks sk-or-.
    const before = (await (await call('/v1/admin/openrouter', 'admin')).json()) as any;
    assert.deepEqual(before.account, { used: 5, remaining: 0 });
    assert.equal(before.keyEditable, true);
    assert.equal(before.keyConfigured, true);
    assert.equal(before.keyHint, '••••1111');
    assert.doesNotMatch(JSON.stringify(before), /sk-or-|initial-key/);

    // Staff cannot rotate key; invalid format and 401 rejected keys leave the existing key file untouched.
    assert.equal(
      (await call('/v1/admin/openrouter/key', 'staff', { apiKey: rotatedKey }, 'PUT')).status,
      403,
    );
    assert.equal(
      (await call('/v1/admin/openrouter/key', 'admin', { apiKey: 'not-an-openrouter-key' }, 'PUT')).status,
      400,
    );
    assert.equal(
      (await call('/v1/admin/openrouter/key', 'admin', { apiKey: 'sk-or-v1-wrong-secret-0000' }, 'PUT'))
        .status,
      400,
    );
    assert.equal((await readFile(keyPath, 'utf8')).trim(), initialKey);

    // Valid new key is verified and takes effect immediately without restarting createAiProxy.
    const rotated = await call('/v1/admin/openrouter/key', 'admin', { apiKey: rotatedKey }, 'PUT');
    assert.equal(rotated.status, 200);
    const after = (await rotated.json()) as any;
    assert.equal(after.keyHint, '••••9999');
    assert.doesNotMatch(JSON.stringify(after), /sk-or-|rotated-key/);
    if (process.platform !== 'win32') {
      assert.equal((await stat(keyPath)).mode & 0o777, 0o600);
    }

    const chatRes = await call('/v1/chat/completions', 'staff', ask('step-chat', { stream: false }));
    assert.equal(chatRes.status, 200);
    assert.equal(upstream.seen.at(-1)?.authorization, `Bearer ${rotatedKey}`);
  } finally {
    await new Promise((resolve) => proxy.close(resolve));
    await new Promise((resolve) => (upstream.server as Server).close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('OpenCode Zen backup provider filters catalog, blocks SSRF, fails over on OpenRouter 402, and supports primary override', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-proxy-opencode-'));
  const settingsPath = join(dir, 'ai-gateway.json');
  await writeFile(settingsPath, JSON.stringify(SETTINGS));

  let openRouterStatus = 402;
  const openRouter = await fakeOpenRouter((seen, res) => {
    if (openRouterStatus === 402) {
      res.writeHead(402, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { code: 402, message: 'Insufficient credits' } }));
    }
    return streamReply()(seen, res);
  });

  const openCodeKey = 'oc-zen-synthetic-secret-key-a7f2';
  let openCodeStreamFails = false;
  let openCodeRefusesEffort = false;
  const openCode = await fakeOpenRouter((seen, res) => {
    if (seen.authorization !== `Bearer ${openCodeKey}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { code: 401, message: 'Bad key' } }));
    }
    if (openCodeRefusesEffort && seen.body?.reasoning_effort !== undefined) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({ error: { code: 400, message: 'Unrecognized request argument: reasoning_effort' } }),
      );
    }
    if (!seen.body?.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          id: 'oc-gen-1',
          model: seen.body?.model ?? 'deepseek-v4.1-flash',
          choices: [{ message: { role: 'assistant', content: 'ตอบจาก OpenCode Zen สำเร็จ' } }],
          usage: { prompt_tokens: 1000, completion_tokens: 500 },
        }),
      );
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (openCodeStreamFails) {
      res.write(
        `data: ${JSON.stringify({ id: 'oc-gen-3', error: { code: 502, message: 'Provider returned error' }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] })}\n\n`,
      );
      return res.end('data: [DONE]\n\n');
    }
    res.write(
      `data: ${JSON.stringify({
        id: 'oc-gen-2',
        choices: [{ delta: { reasoning_content: 'กำลังคิด', content: 'สวัสดีจาก ' } }],
      })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({
        id: 'oc-gen-2',
        choices: [{ delta: { content: 'OpenCode Zen' }, finish_reason: 'stop' }],
      })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({
        id: 'oc-gen-2',
        choices: [],
        usage: { prompt_tokens: 2000, completion_tokens: 1000 },
      })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  });

  const invited = new Set(Object.values(people).map((p) => p.email));
  const ledger = new UsageLedger(dir);
  const customFetch: typeof fetch = async (input, init) => {
    const target = String(input);
    if (target === 'https://opencode.ai/zen/v1/models') {
      return Response.json({
        data: [
          {
            id: 'deepseek-v4.1-flash',
            name: 'DeepSeek V4.1 Flash 1214',
            modalities: { input: ['text', 'image/jpeg', 'image/png'], output: ['text'] },
            limit: { context: 200000, output: 32000 },
            cost: { text: { input: { price: 0.12 }, output: { price: 0.48 } } },
            api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/openai/v1' } },
          },
          {
            id: 'gpt-5.4-responses-only',
            name: 'GPT-5.4 Responses Only',
            modalities: { input: ['text'], output: ['text'] },
            cost: { text: { input: { price: 2.5 }, output: { price: 10 } } },
            api: { responses: { base_url: 'https://opencode.ai/inference/openai/v1' } },
          },
          {
            id: 'glm-5-free',
            name: 'GLM-5 Free CLI Only',
            modalities: { input: ['text'], output: ['text'] },
            cost: { text: { input: { price: 0 }, output: { price: 0 } } },
            api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/openai/v1' } },
          },
        ],
      });
    }
    if (target.startsWith('https://opencode.ai/inference/openai/v1/')) {
      const subPath = target.slice('https://opencode.ai/inference/openai/v1'.length);
      return fetch(openCode.url + subPath, init);
    }
    return fetch(input, init);
  };

  const proxy = createAiProxy({
    key: KEY,
    providersFile: join(dir, 'ai-providers.json'),
    providerKeysDir: join(dir, 'ai-keys'),
    dnsLookup: async (host) => {
      if (host.endsWith('.internal')) return [{ address: '10.0.0.42' }];
      if (host.endsWith('.tailnet')) return [{ address: '100.64.1.9' }];
      return [{ address: '93.184.216.34' }];
    },
    fetch: customFetch,
    authenticate,
    invited: () => invited,
    config: configFile(settingsPath),
    ledger,
    upstream: openRouter.url,
    now: () => NOW,
    settleDelaysMs: [10],
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const call = (path: string, who: string, body?: unknown, method?: string) =>
    fetch(base + path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        authorization: `Bearer ${who}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  try {
    // 1. Live OpenCode Zen catalog filters out non-chat-completions and -free models.
    const catRes = await call('/v1/admin/providers?catalog=opencode-zen', 'admin');
    assert.equal(catRes.status, 200);
    const catBody = (await catRes.json()) as any;
    assert.deepEqual(
      catBody.catalog.map((m: any) => [m.id, m.vision, m.price.input, m.price.output]),
      [['deepseek-v4.1-flash', true, 0.12, 0.48]],
    );

    // 2. SSRF guard rejects plain http:// and private/Tailscale DNS rebinding hosts.
    for (const badUrl of [
      'http://opencode.ai/v1',
      'https://127.0.0.1/v1',
      'https://llm.internal/v1',
      'https://node.tailnet/v1',
    ]) {
      const blocked = await call(
        '/v1/admin/providers',
        'admin',
        {
          preset: 'custom',
          baseUrl: badUrl,
          enabled: true,
          chatModel: 'deepseek-v4.1-flash',
          apiKey: openCodeKey,
        },
        'PUT',
      );
      assert.equal(blocked.status, 400, badUrl);
    }

    // 3. Synthetic connection test succeeds with valid key and rejects wrong key before saving.
    const badProbe = await call('/v1/admin/providers/test', 'admin', {
      preset: 'opencode-zen',
      apiKey: 'wrong-opencode-key-0000',
      model: 'deepseek-v4.1-flash',
    });
    assert.equal(badProbe.status, 400);

    const okProbe = await call('/v1/admin/providers/test', 'admin', {
      preset: 'opencode-zen',
      apiKey: openCodeKey,
      model: 'deepseek-v4.1-flash',
    });
    assert.equal(okProbe.status, 200);
    assert.equal(((await okProbe.json()) as any).ok, true);

    // 4. Save OpenCode Zen in default auto-failover mode; GET masks key and never leaks secret.
    const saved = await call(
      '/v1/admin/providers',
      'admin',
      {
        preset: 'opencode-zen',
        enabled: true,
        chatModel: 'deepseek-v4.1-flash',
        documentModel: 'deepseek-v4.1-flash',
        visionModel: 'deepseek-v4.1-flash',
        price: { input: 0.12, output: 0.48 },
        apiKey: openCodeKey,
      },
      'PUT',
    );
    assert.equal(saved.status, 200);
    const view = await (await call('/v1/admin/providers', 'admin')).json();
    assert.equal(view.mode, 'failover');
    assert.equal(view.providers[0].id, 'opencode-zen');
    assert.equal(view.providers[0].keyConfigured, true);
    assert.equal(view.providers[0].keyHint, '••••a7f2');
    assert.doesNotMatch(JSON.stringify(view), /oc-zen-synthetic-secret/);
    assert.doesNotMatch(await readFile(join(dir, 'ai-providers.json'), 'utf8'), /oc-zen-synthetic-secret/);

    // 5. OpenRouter returns 402 (credits exhausted) -> automatic failover streams answer from OpenCode Zen!
    const streamRes = await call('/v1/chat/completions', 'staff', ask('step-chat', { stream: true }));
    assert.equal(streamRes.status, 200);
    const streamText = await streamRes.text();
    assert.match(streamText, /สวัสดีจาก /);
    assert.match(streamText, /OpenCode Zen/);
    assert.equal(openRouter.seen.length, 1);
    const ocReq = openCode.seen.at(-1)!;
    assert.equal(ocReq.body.model, 'deepseek-v4.1-flash');
    assert.equal(ocReq.body.provider, undefined, 'OpenRouter-only provider field is stripped');
    assert.equal(ocReq.body.usage, undefined, 'OpenRouter-only usage field is stripped');
    assert.deepEqual(ocReq.body.stream_options, { include_usage: true });

    await new Promise((r) => setTimeout(r, 30));
    const totals = await ledger.totals(monthOf(NOW));
    // 2000 input * $0.12/1M + 1000 output * $0.48/1M = $0.00024 + $0.00048 = $0.00072
    assert.equal(totals.users.get(STAFF.userId)?.usd, 0.00072);

    // 6. Primary override mode routes new requests directly to OpenCode Zen without hitting OpenRouter first.
    openRouterStatus = 200;
    const beforeOrCount = openRouter.seen.length;
    const modeRes = await call(
      '/v1/admin/providers',
      'admin',
      { mode: 'primary', primaryId: 'opencode-zen' },
      'PUT',
    );
    assert.equal(modeRes.status, 200);
    const directRes = await call('/v1/chat/completions', 'staff', ask('step-long', { stream: false }));
    assert.equal(directRes.status, 200);
    const directJson = (await directRes.json()) as any;
    assert.equal(directJson.choices[0].message.content, 'ตอบจาก OpenCode Zen สำเร็จ');
    assert.equal(
      openRouter.seen.length,
      beforeOrCount,
      'OpenRouter was not called first in primary override',
    );

    // 6b. The engine's light level (OpenRouter's reasoning field) reaches the backup as the standard reasoning_effort.
    const light = await call(
      '/v1/chat/completions',
      'staff',
      ask('step-chat', { stream: false, reasoning: { effort: 'low' } }),
    );
    assert.equal(light.status, 200);
    await light.json();
    assert.equal(openCode.seen.at(-1)!.body.reasoning_effort, 'low');
    assert.equal(
      openCode.seen.at(-1)!.body.reasoning,
      undefined,
      'OpenRouter-only reasoning field is stripped',
    );
    const high = await call(
      '/v1/chat/completions',
      'staff',
      ask('step-chat', { stream: false, reasoning: { effort: 'xhigh' } }),
    );
    await high.json();
    assert.equal(openCode.seen.at(-1)!.body.reasoning_effort, 'high');
    const off = await call(
      '/v1/chat/completions',
      'staff',
      ask('step-chat', { stream: false, reasoning: { enabled: false } }),
    );
    await off.json();
    assert.equal(openCode.seen.at(-1)!.body.reasoning_effort, undefined);

    // 6c. A backup that refuses reasoning_effort is asked once more without it, and the answer still comes back.
    openCodeRefusesEffort = true;
    const seenBefore = openCode.seen.length;
    const refused = await call(
      '/v1/chat/completions',
      'staff',
      ask('step-chat', { stream: false, reasoning: { effort: 'low' } }),
    );
    assert.equal(refused.status, 200);
    assert.equal(((await refused.json()) as any).choices[0].message.content, 'ตอบจาก OpenCode Zen สำเร็จ');
    assert.equal(openCode.seen.length, seenBefore + 2);
    assert.equal(openCode.seen.at(-1)!.body.reasoning_effort, undefined);
    assert.equal(openRouter.seen.length, beforeOrCount, 'OpenRouter still not called');
    openCodeRefusesEffort = false;

    // 7. Primary override whose stream fails before any answer: OpenRouter answers behind the same open stream.
    openCodeStreamFails = true;
    const recovered = await call('/v1/chat/completions', 'staff', ask('step-chat', { stream: true }));
    assert.equal(recovered.status, 200);
    const recoveredText = await recovered.text();
    assert.doesNotMatch(recoveredText, /"error":\{/, 'the held backup error never reaches the client');
    assert.equal(recoveredText.match(/\[DONE\]/g)?.length, 1);
    assert.equal(openRouter.seen.length, beforeOrCount + 1, 'OpenRouter took over after the backup failed');
  } finally {
    await new Promise((resolve) => proxy.close(resolve));
    await new Promise((resolve) => (openRouter.server as Server).close(resolve));
    await new Promise((resolve) => (openCode.server as Server).close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});
