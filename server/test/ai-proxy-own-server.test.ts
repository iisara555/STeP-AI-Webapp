import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Authenticator } from '../src/gateway/auth.ts';
import { AiGatewayConfig, configFile } from '../src/ai-proxy/config.ts';
import { monthOf, UsageLedger } from '../src/ai-proxy/ledger.ts';
import { createAiProxy } from '../src/ai-proxy/proxy.ts';

// A trial model on the organization's own OpenAI-compatible server (e.g. Ollama on Colab behind a tunnel), next to
// OpenRouter. Synthetic people and two fake servers; nothing leaves the machine.
const NOW = Date.UTC(2026, 11, 5, 6, 0, 0);
const OWNER = { userId: 'g2001', email: 'owner@step.example', admin: true };
const STAFF = { userId: 'g2002', email: 'staff@step.example', admin: false };
const people: Record<string, typeof OWNER> = { owner: OWNER, staff: STAFF };
const authenticate: Authenticator = async (header) =>
  people[/^Bearer (\w+)$/.exec(header ?? '')?.[1] ?? ''] ?? null;
const OWN_KEY = 'colab-synthetic-key-123456';

type Seen = { path: string; authorization?: string; body: any };
type Reply = (seen: Seen, res: ServerResponse) => void;

async function fakeServer(reply: Reply) {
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

const answer =
  (text: string, usage: Record<string, number> = { prompt_tokens: 50, completion_tokens: 10 }): Reply =>
  (_seen, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(
      `data: ${JSON.stringify({ id: 'chatcmpl-1', choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\n`,
    );
    res.write(`data: ${JSON.stringify({ id: 'chatcmpl-1', choices: [], usage })}\n\n`);
    res.end('data: [DONE]\n\n');
  };

function settings(dir: string, extra: Record<string, unknown> = {}) {
  return {
    models: [
      {
        id: 'step-chat',
        label: 'งานทั่วไป',
        upstream: 'deepseek/deepseek-v4.1-flash',
        price: { input: 0.1, output: 0.3 },
        default: true,
      },
      {
        id: 'step-colab',
        label: 'Qwen 9B (ทดลอง)',
        upstream: 'qwen3.5:9b',
        price: { input: 0, output: 0 },
        maxOutputTokens: 4096,
        endpoint: {
          baseUrlFile: join(dir, 'colab-url'),
          keyFile: join(dir, 'colab-key'),
          connectTimeoutSeconds: 5,
          reasoningEffort: 'none',
        },
        allowUsers: ['Owner@step.example'],
        fallback: 'step-chat',
        vision: false,
        ...extra,
      },
    ],
    budget: { orgMonthlyUsd: 50, userMonthlyUsd: 3 },
  };
}

async function setup(own: Reply, options: { url?: (ownUrl: string) => string | undefined } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ai-own-'));
  const settingsPath = join(dir, 'ai-gateway.json');
  await writeFile(settingsPath, JSON.stringify(settings(dir)));
  const openRouter = await fakeServer(answer('จาก OpenRouter'));
  const colab = await fakeServer(own);
  const url = options.url ? options.url(colab.url) : `${colab.url}/v1`;
  if (url !== undefined) await writeFile(join(dir, 'colab-url'), url + '\n');
  await writeFile(join(dir, 'colab-key'), OWN_KEY + '\n');
  await chmod(join(dir, 'colab-key'), 0o600);
  const ledger = new UsageLedger(dir);
  const proxy = createAiProxy({
    key: 'sk-or-v1-synthetic-organization-key',
    authenticate,
    invited: () => new Set(Object.values(people).map((p) => p.email)),
    config: configFile(settingsPath),
    ledger,
    upstream: openRouter.url,
    now: () => NOW,
    settleDelaysMs: [10],
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const call = (path: string, who: string, body?: unknown) =>
    fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const close = async () => {
    await new Promise((resolve) => proxy.close(resolve));
    await new Promise((resolve) => (openRouter.server as Server).close(resolve));
    (colab.server as Server).closeAllConnections();
    await new Promise((resolve) => (colab.server as Server).close(resolve));
    await rm(dir, { recursive: true, force: true });
  };
  return { dir, openRouter, colab, ledger, call, close };
}

const ask = (model = 'step-colab') => ({
  model,
  stream: true,
  reasoning: { effort: 'high' },
  messages: [{ role: 'user', content: 'สวัสดี' }],
});

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out');
}

test('a trial model on the own server is listed and usable only for the people it is open to', async () => {
  const t = await setup(answer('จาก Colab'));
  try {
    const mine = await (await t.call('/v1/models', 'owner')).json();
    assert.deepEqual(
      mine.data.map((m: any) => m.id),
      ['step-chat', 'step-colab'],
    );
    assert.doesNotMatch(JSON.stringify(mine), /qwen|trycloudflare|colab-url/);
    const theirs = await (await t.call('/v1/models', 'staff')).json();
    assert.deepEqual(
      theirs.data.map((m: any) => m.id),
      ['step-chat'],
    );
    const refused = await t.call('/v1/chat/completions', 'staff', ask());
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).error.code, 'model_not_allowed');
    assert.equal(t.colab.seen.length, 0);
    assert.equal(t.openRouter.seen.length, 0);
  } finally {
    await t.close();
  }
});

test('the own server gets its own key and plain OpenAI fields; nothing goes to OpenRouter and it costs nothing', async () => {
  const t = await setup(answer('จาก Colab'));
  try {
    const response = await t.call('/v1/chat/completions', 'owner', ask());
    assert.equal(response.status, 200);
    assert.match(await response.text(), /จาก Colab/);
    assert.equal(t.colab.seen.length, 1);
    const [sent] = t.colab.seen;
    assert.equal(sent.path, '/v1/chat/completions');
    assert.equal(sent.authorization, `Bearer ${OWN_KEY}`);
    assert.equal(sent.body.model, 'qwen3.5:9b');
    assert.equal(sent.body.reasoning_effort, 'none');
    assert.equal(sent.body.max_tokens, 4096);
    for (const field of ['provider', 'usage', 'user', 'reasoning'])
      assert.equal(sent.body[field], undefined, field);
    assert.equal(t.openRouter.seen.length, 0, 'no OpenRouter call, not even a cost lookup');
    const totals = await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 1,
    );
    assert.equal(totals.org.usd, 0);
  } finally {
    await t.close();
  }
});

test('a cost lookup is never sent to OpenRouter for a stream from the own server that reports no usage', async () => {
  const t = await setup((_seen, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(
      `data: ${JSON.stringify({ id: 'chatcmpl-9', choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  });
  try {
    assert.match(await (await t.call('/v1/chat/completions', 'owner', ask())).text(), /ok/);
    await until(
      () => t.ledger.totals(monthOf(NOW)),
      (v) => v.org.requests === 1,
    );
    assert.equal(t.openRouter.seen.length, 0);
  } finally {
    await t.close();
  }
});

test('Colab asleep or the tunnel gone: the request falls back to step-chat once', async () => {
  const t = await setup((_seen, res) => {
    res.writeHead(530, { 'content-type': 'text/plain' });
    res.end('error code: 1033');
  });
  try {
    const response = await t.call('/v1/chat/completions', 'owner', ask());
    assert.equal(response.status, 200);
    assert.match(await response.text(), /จาก OpenRouter/);
    assert.equal(t.colab.seen.length, 1);
    assert.deepEqual(
      t.openRouter.seen.map((s) => s.body.model),
      ['deepseek/deepseek-v4.1-flash'],
    );
    assert.equal(t.openRouter.seen[0].body.provider.zdr, true, 'the stand-in keeps the OpenRouter rules');
  } finally {
    await t.close();
  }
});

test('no address yet, a plain-http address elsewhere or one with a password also fall back', async () => {
  for (const url of [
    () => undefined,
    () => 'http://203.0.113.9/v1',
    () => 'https://user:pw@example.test/v1',
  ]) {
    const t = await setup(answer('จาก Colab'), { url });
    try {
      const response = await t.call('/v1/chat/completions', 'owner', ask());
      assert.match(await response.text(), /จาก OpenRouter/);
      assert.equal(t.colab.seen.length, 0);
    } finally {
      await t.close();
    }
  }
});

test('a new tunnel address in the file is used on the next request without a restart', async () => {
  const t = await setup(answer('ตัวเก่า'));
  const fresh = await fakeServer(answer('ตัวใหม่'));
  try {
    assert.match(await (await t.call('/v1/chat/completions', 'owner', ask())).text(), /ตัวเก่า/);
    await writeFile(join(t.dir, 'colab-url'), `${fresh.url}/v1/\n`);
    assert.match(await (await t.call('/v1/chat/completions', 'owner', ask())).text(), /ตัวใหม่/);
    assert.equal(fresh.seen[0].path, '/v1/chat/completions');
  } finally {
    await new Promise((resolve) => (fresh.server as Server).close(resolve));
    await t.close();
  }
});

test('a key file others can read is not used, and the request falls back', async () => {
  const t = await setup(answer('จาก Colab'));
  try {
    await chmod(join(t.dir, 'colab-key'), 0o644);
    assert.match(await (await t.call('/v1/chat/completions', 'owner', ask())).text(), /จาก OpenRouter/);
    assert.equal(t.colab.seen.length, 0);
  } finally {
    await t.close();
  }
});

test('settings keep the default model and the picture reader open to everyone, and check own model names', () => {
  const dir = '/tmp/x';
  assert.equal(AiGatewayConfig.safeParse(settings(dir)).success, true);
  assert.equal(AiGatewayConfig.safeParse(settings(dir, { default: true })).success, false);
  assert.equal(AiGatewayConfig.safeParse(settings(dir, { upstream: 'qwen 9b' })).success, false);
  assert.equal(
    AiGatewayConfig.safeParse({ ...settings(dir), routes: { images: 'step-colab' } }).success,
    false,
  );
  // Without `endpoint`, the upstream must still be an OpenRouter id.
  const plain = settings(dir);
  delete (plain.models[1] as Record<string, unknown>).endpoint;
  assert.equal(AiGatewayConfig.safeParse(plain).success, false);
});
