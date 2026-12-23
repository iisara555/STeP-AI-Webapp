import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiGatewayConfig } from '../src/ai-proxy/config.ts';
import { internalTokens } from '../src/ai-proxy/internal-token.ts';
import { UsageLedger } from '../src/ai-proxy/ledger.ts';
import { createAiProxy } from '../src/ai-proxy/proxy.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import { FileStore } from '../src/gateway/files.ts';
import { createGateway } from '../src/gateway/http.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAE0lEQVR4nGP4z8CAFWBifMRAEQEAP8gECfQ3l9MAAAAASUVORK5CYII=';

const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'g1001', email: 'alice@step.example', admin: false },
  bob: { userId: 'g1002', email: 'bob@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

async function withImageGateway(
  upstreamHandler: (body: any) => Response,
  fn: (ctx: {
    call: (who: string, path: string, init?: RequestInit) => Promise<Response>;
    manager: RuntimeManager;
    files: FileStore;
    audits: AuditEntry[];
    upstreamCalls: number[];
  }) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-gw-img-'));
  const upstreamCalls: number[] = [];
  const openRouter = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    upstreamCalls.push(1);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    const reply = upstreamHandler(body);
    res.writeHead(reply.status, Object.fromEntries(reply.headers.entries()));
    res.end(Buffer.from(await reply.arrayBuffer()));
  });
  await new Promise<void>((done) => openRouter.listen(0, '127.0.0.1', done));
  const openRouterUrl = `http://127.0.0.1:${(openRouter.address() as AddressInfo).port}`;

  const tokens = internalTokens('synthetic-gateway-images-secret-at-least-32-chars');
  const ledger = new UsageLedger(dataRoot);
  const config = AiGatewayConfig.parse({
    models: [
      {
        id: 'step-chat',
        label: 'งานทั่วไป',
        upstream: 'deepseek/deepseek-v4.1-flash-1017',
        price: { input: 0.1, output: 0.3 },
        default: true,
      },
    ],
    imageModels: [
      {
        id: 'step-image',
        label: 'Google Nano Banana 3 · ทดสอบ (ZDR)',
        upstream: 'google/gemini-nano-banana-3',
        pricePerImageUsd: 0.04,
        default: true,
        providers: ['google-vertex'],
      },
    ],
    budget: { orgMonthlyUsd: 50, userMonthlyUsd: 10, userMonthlyImages: 3 },
  });
  const ai = createAiProxy({
    authenticate: async () => null,
    internal: tokens,
    invited: () => new Set(['alice@step.example', 'bob@step.example']),
    key: 'sk-or-v1-synthetic',
    upstream: openRouterUrl,
    config: async () => config,
    ledger,
  });
  await new Promise<void>((done) => ai.listen(0, '127.0.0.1', done));
  const aiUrl = `http://127.0.0.1:${(ai.address() as AddressInfo).port}/v1`;

  const audits: AuditEntry[] = [];
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const files = new FileStore(manager);
  const gateway = createGateway({
    manager,
    runs: new RunService(manager, (e) => audits.push(e), DEFAULT_QUOTAS),
    files,
    authenticate,
    audit: (e) => audits.push(e),
    origin: 'https://step.example',
    heartbeatMs: 60_000,
    organizationAi: {
      baseUrl: aiUrl,
      model: 'step-chat',
      userToken: (who) => tokens.sign(who, 60_000),
      adminToken: (who) => tokens.signAdmin(who),
    },
  });
  await new Promise<void>((done) => gateway.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  const call = (who: string, path: string, init: RequestInit = {}) =>
    fetch(url + path, {
      ...init,
      headers: {
        ...(who ? { authorization: `Bearer ${who}` } : {}),
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
  try {
    await fn({ call, manager, files, audits, upstreamCalls });
  } finally {
    gateway.closeAllConnections();
    ai.closeAllConnections();
    openRouter.closeAllConnections();
    await Promise.all([
      new Promise((d) => gateway.close(d)),
      new Promise((d) => ai.close(d)),
      new Promise((d) => openRouter.close(d)),
      manager.shutdown(),
    ]);
    await rm(dataRoot, { recursive: true, force: true });
  }
}

test('GET /api/ai-efforts gives the thinking levels of the chat model, and none when they are not known', async () => {
  const catalog = () =>
    Response.json({
      data: [
        {
          id: 'deepseek/deepseek-v4.1-flash-1017',
          name: 'Synthetic',
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          pricing: { prompt: '0.0000001', completion: '0.0000003' },
          reasoning: { supported_efforts: ['max', 'high', 'low'], default_effort: 'high' },
        },
      ],
    });
  const read = async (call: (who: string, path: string) => Promise<Response>) =>
    (await call('alice', '/api/ai-efforts')).json();
  await withImageGateway(catalog, async ({ call }) => {
    assert.equal((await call('', '/api/ai-efforts')).status, 401);
    assert.deepEqual(await read(call), { efforts: ['low', 'high', 'max'], default: 'high' });
  });
  await withImageGateway(
    () => new Response('{}', { status: 503 }),
    async ({ call }) => assert.deepEqual(await read(call), { efforts: [], default: null }),
  );
});

test('GET /api/images/models and POST /api/images/generate enforce auth, privacy, workspace isolation, and quota', async () => {
  let mode: 'ok' | 'bad-bytes' = 'ok';
  await withImageGateway(
    (body) => {
      assert.equal(body.model, 'google/gemini-nano-banana-3');
      assert.deepEqual(body.provider, { zdr: true, only: ['google-vertex'] });
      assert.equal(body.n, 1);
      if (mode === 'bad-bytes') {
        return Response.json({
          data: [{ b64_json: Buffer.from('<svg>not-png</svg>').toString('base64') }],
        });
      }
      return Response.json({ data: [{ b64_json: PNG_B64 }] });
    },
    async ({ call, manager, files, audits, upstreamCalls }) => {
      assert.equal((await call('', '/api/images/models')).status, 401);
      assert.equal(
        (
          await call('nobody', '/api/images/generate', {
            method: 'POST',
            body: JSON.stringify({ prompt: 'yellow sun' }),
          })
        ).status,
        401,
      );

      const modelsRes = await call('alice', '/api/images/models');
      assert.equal(modelsRes.status, 200);
      assert.deepEqual(await modelsRes.json(), {
        enabled: true,
        models: [{ id: 'step-image', name: 'Google Nano Banana 3 · ทดสอบ (ZDR)' }],
        quota: { used: 0, limit: 3 },
      });

      // Privacy Gate blocks PII/secrets before touching upstream OpenRouter.
      const beforePii = upstreamCalls.length;
      const piiRes = await call('alice', '/api/images/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt: 'Banner with token access_token=ghp_supersecret123456' }),
      });
      assert.equal(piiRes.status, 400);
      assert.equal((await piiRes.json()).code, 'PRIVACY_REVIEW_REQUIRED');
      assert.equal(upstreamCalls.length, beforePii);

      // Cross-user workspace save is refused BEFORE calling OpenRouter.
      const bobWs = await manager.create('g1002', { name: 'Bob Private' });
      const crossWs = await call('alice', '/api/images/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt: 'Minimal icon', workspaceId: bobWs.id }),
      });
      assert.equal(crossWs.status, 404);
      assert.equal(upstreamCalls.length, beforePii);

      // Non-PNG/JPEG/WEBP bytes returned from upstream are rejected with 502.
      mode = 'bad-bytes';
      const badRes = await call('alice', '/api/images/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt: 'Minimal yellow icon' }),
      });
      assert.equal(badRes.status, 502);
      assert.equal((await badRes.json()).code, 'IMAGE_GENERATION_FAILED');
      mode = 'ok';

      // Valid generation saves into Alice's own Workspace when workspaceId is provided.
      const aliceWs = await manager.create('g1001', { name: 'Alice Studio' });
      const secretMarker = 'UNIQUE_PROMPT_MARKER_NEVER_LOGGED';
      const gen1 = await call('alice', '/api/images/generate', {
        method: 'POST',
        body: JSON.stringify({
          prompt: `Minimal icon ${secretMarker}`,
          model: 'step-image',
          aspectRatio: '16:9',
          workspaceId: aliceWs.id,
        }),
      });
      assert.equal(gen1.status, 200);
      const gen1Json = await gen1.json();
      assert.equal(gen1Json.model, 'step-image');
      assert.equal(gen1Json.mime, 'image/png');
      assert.ok(gen1Json.dataUrl.startsWith('data:image/png;base64,'));
      assert.match(gen1Json.fileName, /^generated-image-.*\.png$/);
      const listed = await files.list('g1001', aliceWs.id);
      assert.ok(listed.some((f) => f.name === gen1Json.fileName));

      // Audit entries never leak prompt text.
      assert.ok(!JSON.stringify(audits).includes(secretMarker));
      assert.ok(
        audits.some((a) => a.action === 'image.generate' && a.outcome === 'ok' && a.code === 'step-image'),
      );

      // Second image succeeds (reaches monthly limit of 3 including the rejected upstream call), next returns 429 IMAGE_QUOTA_EXCEEDED.
      const gen2 = await call('alice', '/api/images/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt: 'Second icon' }),
      });
      assert.equal(gen2.status, 200);
      const gen3 = await call('alice', '/api/images/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt: 'Third icon' }),
      });
      assert.equal(gen3.status, 429);
      assert.equal((await gen3.json()).code, 'IMAGE_QUOTA_EXCEEDED');
    },
  );
});
