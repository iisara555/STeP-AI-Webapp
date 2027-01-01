import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdminPolicyStore } from '../src/gateway/admin-policy.ts';
import { auditEntriesToCsv, fileAudit, readAuditEntries } from '../src/gateway/audit.ts';
import { systemStatus } from '../src/gateway/system-status.ts';
import { createGateway } from '../src/gateway/http.ts';
import { RunService } from '../src/gateway/runs.ts';
import { ProfileStore } from '../src/gateway/profiles.ts';
import { ReceiptService } from '../src/gateway/receipts.ts';
import { createAiProxy } from '../src/ai-proxy/proxy.ts';
import { UsageLedger } from '../src/ai-proxy/ledger.ts';
import type { AiGatewayConfig } from '../src/ai-proxy/config.ts';

test('AdminPolicyStore persists atomically (0600), enforces bounds, and overrides quotas per user', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-admin-policy-'));
  try {
    const store = new AdminPolicyStore(dir);
    assert.deepEqual(store.readSync().tools, {
      webBrowser: true,
      googleWrite: true,
      receiptVision: true,
      python: true,
    });

    await store.updateTools({ webBrowser: false, receiptVision: false }, 'Root@Step.Cmu.Ac.Th');
    await store.setUserQuota(
      'Alice@step.cmu.ac.th',
      { runsPerDay: 150, maxWorkspaces: 10 },
      'root@step.cmu.ac.th',
    );

    const info = await stat(store.file);
    assert.equal(info.mode & 0o777, 0o600);

    const reloaded = new AdminPolicyStore(dir);
    assert.equal(reloaded.readSync().tools.webBrowser, false);
    assert.equal(reloaded.readSync().tools.googleWrite, true);
    assert.equal(reloaded.readSync().tools.receiptVision, false);

    const base = { workspacesPerUser: 3, activeRunsPerUser: 2, runsPerUserPerDay: 40 };
    assert.deepEqual(reloaded.effectiveQuotas('alice@step.cmu.ac.th', base), {
      workspacesPerUser: 10,
      activeRunsPerUser: 2,
      runsPerUserPerDay: 150,
    });
    assert.deepEqual(reloaded.effectiveQuotas('bob@step.cmu.ac.th', base), base);

    await assert.rejects(() =>
      store.setUserQuota('alice@step.cmu.ac.th', { runsPerDay: 9999 }, 'root@step.cmu.ac.th'),
    );
    await reloaded.setUserQuota('alice@step.cmu.ac.th', null, 'root@step.cmu.ac.th');
    assert.deepEqual(reloaded.effectiveQuotas('alice@step.cmu.ac.th', base), base);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('readAuditEntries filters cleanly without leaking chat content and auditEntriesToCsv prevents formula injection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-admin-audit-'));
  try {
    const fixedNow = Date.parse('2026-12-04T10:00:00Z');
    const audit = fileAudit(dir, () => fixedNow);
    audit({ actor: 'user-a', action: 'run.start', outcome: 'accepted' });
    audit({
      actor: '=CMD("evil")',
      action: 'google.write',
      outcome: 'denied',
      code: 'GOOGLE_WRITE_DISABLED',
    });
    audit({ actor: 'admin-1', action: 'admin.policy.update', outcome: 'saved' });
    await new Promise((r) => setTimeout(r, 50));

    const all = await readAuditEntries(dir, { day: '2026-12-04' });
    assert.equal(all.entries.length, 3);
    assert.deepEqual(all.daysAvailable, ['2026-12-04']);

    const failures = await readAuditEntries(dir, { onlyFailures: true });
    assert.equal(failures.entries.length, 1);
    assert.equal(failures.entries[0].code, 'GOOGLE_WRITE_DISABLED');

    const byAction = await readAuditEntries(dir, { action: 'admin.policy' });
    assert.equal(byAction.entries.length, 1);

    const csv = auditEntriesToCsv(all.entries);
    assert.ok(csv.startsWith('\uFEFFat,actor,action,outcome,code,workspaceId,runId'));
    assert.match(csv, /"'=CMD\(""evil""\)"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('systemStatus probes webSearch, Chromium browser sidecar, and knowledge metadata', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-admin-status-'));
  try {
    const check = systemStatus({
      dataRoot: dir,
      aiBaseUrl: 'http://127.0.0.1:8788/v1',
      aiModel: 'step-chat',
      ocrUrl: 'http://127.0.0.1:8766',
      webSearchUrl: 'http://127.0.0.1:8890',
      browserUrl: 'http://127.0.0.1:8895',
      knowledge: () => ({ source: 'web-managed', version: 'org-2', documentCount: 36 }),
      fetcher: async (url) => {
        const u = String(url);
        if (u.includes(':8895/health'))
          return new Response(JSON.stringify({ ok: true, engine: 'chromium', active: 1 }), { status: 200 });
        if (u.includes(':8890')) return new Response('ok', { status: 200 });
        if (u.includes(':8766')) throw new Error('ECONNREFUSED');
        return new Response('unauthorized', { status: 401 });
      },
      now: () => 1000,
    });
    const res = await check();
    assert.equal(res.ai.reachable, true);
    assert.equal(res.ocr?.reachable, false);
    assert.equal(res.webSearch?.reachable, true);
    assert.deepEqual(res.browser, { reachable: true, ms: 0, engine: 'chromium', active: 1 });
    assert.deepEqual(res.knowledge, { source: 'web-managed', version: 'org-2', documentCount: 36 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Admin Phase 1 HTTP routes enforce adminOnly, proxy ai-proxy routing/usage, toggle googleWrite/allowVision/quotas, and export audit CSV', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-admin-e2e-'));
  const aiDir = join(dir, 'ai');
  const gwDir = join(dir, 'gw');
  await mkdir(aiDir, { recursive: true });
  await mkdir(gwDir, { recursive: true });

  // Fake OpenRouter upstream
  const upstreamCalls: any[] = [];
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const url = req.url ?? '/';
    if (url.endsWith('/key')) {
      const auth = req.headers.authorization ?? '';
      if (auth.includes('rejected')) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 401 } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { usage: 1, limit: 10, limit_remaining: 9 } }));
      return;
    }
    if (url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              id: 'openai/gpt-5',
              name: 'GPT-5',
              architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
              pricing: { prompt: '0.000001', completion: '0.000002' },
              top_provider: { max_completion_tokens: 8192 },
            },
          ],
        }),
      );
      return;
    }
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    upstreamCalls.push({ url, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'gen-1',
        choices: [{ message: { role: 'assistant', content: 'ok' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    );
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamUrl = `http://127.0.0.1:${(upstream.address() as any).port}/v1`;

  const config: AiGatewayConfig = {
    models: [
      {
        id: 'step-chat',
        label: 'STeP Chat',
        upstream: 'deepseek/chat',
        price: { input: 1, output: 2 },
        maxOutputTokens: 8192,
        default: true,
        vision: false,
      },
      {
        id: 'step-long',
        label: 'STeP Long',
        upstream: 'anthropic/sonnet',
        price: { input: 1, output: 2 },
        maxOutputTokens: 16384,
      },
      {
        id: 'step-read',
        label: 'STeP Read',
        upstream: 'anthropic/haiku',
        price: { input: 1, output: 2 },
        maxOutputTokens: 4096,
        vision: true,
      },
    ],
    imageModels: [],
    speechModels: [],
    routes: { images: 'step-read' },
    budget: {
      orgMonthlyUsd: 100,
      userMonthlyUsd: 10,
      userMonthlyImages: 10,
      userMonthlySpeechChars: 20_000,
      userConcurrency: 3,
      thbPerUsd: 34,
    },
    departments: [],
  };

  // Record usage in the same month as the Gateway's December 2026 reports.
  const now = () => Date.parse('2026-12-04T11:00:00Z');
  const orKeyFile = join(aiDir, 'openrouter-key');
  await writeFile(orKeyFile, 'sk-or-test-key-1234567890\n', { mode: 0o600 });
  const aiServer = createAiProxy({
    now,
    key: async () => (await readFile(orKeyFile, 'utf8').catch(() => '')).trim() || undefined,
    openRouterKeyFile: orKeyFile,
    cloudModelFile: join(aiDir, 'cloud-model'),
    routingFile: join(aiDir, 'ai-routing.json'),
    teamsFile: join(aiDir, 'ai-teams.json'),
    budgetFile: join(aiDir, 'ai-budget.json'),
    providersFile: join(aiDir, 'ai-providers.json'),
    providerKeysDir: join(aiDir, 'ai-keys'),
    allowLoopbackProviders: true,
    config: async () => config,
    invited: () => new Set(['admin@step.cmu.ac.th', 'staff@step.cmu.ac.th']),
    admins: new Set(['admin@step.cmu.ac.th']),
    ledger: new UsageLedger(aiDir),
    upstream: upstreamUrl,
    authenticate: async (auth) => {
      if (auth === 'Bearer admin') return { userId: 'u-admin', email: 'admin@step.cmu.ac.th', admin: true };
      if (auth === 'Bearer staff') return { userId: 'u-staff', email: 'staff@step.cmu.ac.th', admin: false };
      return null;
    },
  });
  await new Promise<void>((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  const aiUrl = `http://127.0.0.1:${(aiServer.address() as any).port}/v1`;

  const adminPolicy = new AdminPolicyStore(gwDir);
  const audit = fileAudit(gwDir, now);
  const baseQuotas = { workspacesPerUser: 1, activeRunsPerUser: 1, runsPerUserPerDay: 2 };
  const emails = new Map([
    ['u-admin', 'admin@step.cmu.ac.th'],
    ['u-staff', 'staff@step.cmu.ac.th'],
  ]);
  const wsList = new Map<string, any[]>();
  const fakeManager: any = {
    stats: () => ({ running: 1, starting: 0, failed: 0, max: 8, busy: 0 }),
    list: async (u: string) => wsList.get(u) ?? [],
    // The Gateway asks the manager to start a Workspace early when slots are free; a fake has nothing to start.
    prewarm: () => undefined,
    create: async (u: string, { name }: { name: string }) => {
      const ws = { id: `ws_${String((wsList.get(u)?.length ?? 0) + 1).padStart(32, '0')}`, name };
      wsList.set(u, [...(wsList.get(u) ?? []), ws]);
      return ws;
    },
    get: async (u: string, id: string) => (wsList.get(u) ?? []).find((w) => w.id === id) ?? { id, name: 'x' },
    host: undefined,
  };
  const runs = new RunService(fakeManager, audit, baseQuotas, now, undefined, (actor) =>
    adminPolicy.effectiveQuotas(emails.get(actor), baseQuotas),
  );
  const receipts = new ReceiptService({
    dataRoot: gwDir,
    vision: true,
    allowVision: () => adminPolicy.readSync().tools.receiptVision,
    ai: () => ({ baseUrl: aiUrl, model: 'step-chat', token: 'staff' }),
  });

  const profiles = new ProfileStore(gwDir);
  const gatewayOptions: Parameters<typeof createGateway>[0] = {
    manager: fakeManager,
    runs,
    receipts,
    audit,
    adminPolicy,
    auditRoot: gwDir,
    quotas: baseQuotas,
    organizationAi: { baseUrl: aiUrl, model: 'step-chat' },
    profiles,
    accounts: {
      accounts: () => [
        {
          userId: 'u-staff',
          email: 'staff@step.cmu.ac.th',
          lastSeen: '2026-12-04T11:00:00Z',
          runsToday: 1,
          runsRecent: 4,
        },
      ],
    },
    authenticate: async (auth) => {
      if (auth === 'Bearer admin') return { userId: 'u-admin', email: 'admin@step.cmu.ac.th', admin: true };
      if (auth === 'Bearer staff') return { userId: 'u-staff', email: 'staff@step.cmu.ac.th', admin: false };
      return null;
    },
    now,
  };
  const gw = createGateway(gatewayOptions);
  await new Promise<void>((resolve) => gw.listen(0, '127.0.0.1', resolve));
  const gwUrl = `http://127.0.0.1:${(gw.address() as any).port}`;

  const call = (path: string, token: string, init: RequestInit = {}) =>
    fetch(`${gwUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(init.headers || {}),
      },
    });

  try {
    // Non-admin blocked from every Admin endpoint
    for (const p of [
      '/api/admin/policy',
      '/api/admin/quotas',
      '/api/admin/usage',
      '/api/admin/routing',
      '/api/admin/audit',
    ]) {
      assert.equal((await call(p, 'staff')).status, 403);
    }

    // Policy update disables googleWrite & receiptVision live without restart
    assert.equal(receipts.available, true);
    const putPolicy = await call('/api/admin/policy', 'admin', {
      method: 'PUT',
      body: JSON.stringify({ googleWrite: false, receiptVision: false }),
    });
    assert.equal(putPolicy.status, 200);
    assert.equal((await putPolicy.json()).tools.googleWrite, false);
    assert.equal(receipts.available, false);
    await assert.rejects(
      () =>
        fakeManager.host('u-staff', 'ws_0', 'googleWrite', {
          sessionId: 's1',
          operation: 'tasks.insert',
          body: {},
        }),
      /GOOGLE_WRITE_DISABLED/,
    );

    // Per-user quota override allows second workspace for staff
    assert.equal(
      (await call('/api/workspaces', 'staff', { method: 'POST', body: JSON.stringify({ name: 'w1' }) }))
        .status,
      200,
    );
    assert.equal(
      (await call('/api/workspaces', 'staff', { method: 'POST', body: JSON.stringify({ name: 'w2' }) }))
        .status,
      429,
    );
    const setQuota = await call('/api/admin/quotas', 'admin', {
      method: 'PUT',
      body: JSON.stringify({ email: 'staff@step.cmu.ac.th', maxWorkspaces: 2, runsPerDay: 25 }),
    });
    assert.equal(setQuota.status, 200);
    assert.equal(
      (await call('/api/workspaces', 'staff', { method: 'POST', body: JSON.stringify({ name: 'w2' }) }))
        .status,
      200,
    );

    // Routing GET/PUT routes step-long dynamically to selected OpenRouter model
    const putRouting = await call('/api/admin/routing', 'admin', {
      method: 'PUT',
      body: JSON.stringify({ documentModel: 'openai/gpt-5' }),
    });
    assert.equal(putRouting.status, 200);
    const chatRes = await fetch(`${aiUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer staff', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'step-long', messages: [{ role: 'user', content: 'draft TOR' }] }),
    });
    assert.equal(chatRes.status, 200);
    assert.equal(upstreamCalls.at(-1).body.model, 'openai/gpt-5');

    // Usage analytics proxy returns org/users + accounts + overrides
    const usageRes = await call('/api/admin/usage?month=2026-12', 'admin');
    assert.equal(usageRes.status, 200);
    const usageBody = await usageRes.json();
    assert.equal(usageBody.configured, true);
    assert.equal(usageBody.userOverrides['staff@step.cmu.ac.th'].runsPerDay, 25);
    assert.equal(usageBody.accounts[0].email, 'staff@step.cmu.ac.th');
    assert.equal(usageBody.features[0].id, 'document');
    assert.equal(usageBody.teams.editable, true);

    // The team a person picked in their own profile is the team the page counts them under
    assert.deepEqual(usageBody.chosenTeams, {});
    await profiles.save('u-staff', { team: 'afp' });
    const picked = await (await call('/api/admin/usage?month=2026-12', 'admin')).json();
    assert.deepEqual(picked.chosenTeams, {
      'staff@step.cmu.ac.th': { id: 'afp', name: 'บัญชี การเงิน และจัดซื้อ' },
    });
    assert.deepEqual(
      picked.departments.map((d: any) => [d.id, d.name, d.people]),
      [['afp', 'บัญชี การเงิน และจัดซื้อ', 1]],
    );

    // An AI gateway from before that request still answers its plain report
    const older = createServer(async (req, res) => {
      if (req.method !== 'GET') return void res.writeHead(404).end('{}');
      const plain = await fetch(`${aiUrl}${req.url}`, {
        headers: { authorization: req.headers.authorization! },
      });
      res.writeHead(plain.status, { 'content-type': 'application/json' }).end(await plain.text());
    });
    await new Promise<void>((resolve) => older.listen(0, '127.0.0.1', resolve));
    const withOlder = createGateway({
      ...gatewayOptions,
      organizationAi: { baseUrl: `http://127.0.0.1:${(older.address() as any).port}`, model: 'step-chat' },
    });
    await new Promise<void>((resolve) => withOlder.listen(0, '127.0.0.1', resolve));
    try {
      const plain = await fetch(
        `http://127.0.0.1:${(withOlder.address() as any).port}/api/admin/usage?month=2026-12`,
        { headers: { authorization: 'Bearer admin' } },
      );
      assert.equal(plain.status, 200);
      assert.equal((await plain.json()).users[0].department, 'ไม่ระบุทีม');
    } finally {
      await new Promise((resolve) => withOlder.close(resolve));
      await new Promise((resolve) => older.close(resolve));
    }

    // Teams set on the admin page reach the AI gateway and win over the picked one; only administrators may set them
    const teams = JSON.stringify({ teams: [{ name: 'งานพัสดุ', members: ['staff@step.cmu.ac.th'] }] });
    assert.equal((await call('/api/admin/ai-teams', 'staff', { method: 'PUT', body: teams })).status, 403);
    const putTeams = await call('/api/admin/ai-teams', 'admin', { method: 'PUT', body: teams });
    assert.equal(putTeams.status, 200);
    const afterTeams = await (await call('/api/admin/usage?month=2026-12', 'admin')).json();
    assert.deepEqual(
      afterTeams.departments.map((d: any) => [d.name, d.people]),
      [['งานพัสดุ', 1]],
    );
    assert.equal(afterTeams.teams.list[0].members[0], 'staff@step.cmu.ac.th');

    // The monthly budget set on the admin page reaches the AI gateway; only administrators may set it
    const budget = (usd: number) => ({
      method: 'PUT',
      body: JSON.stringify({ orgMonthlyUsd: usd, userMonthlyUsd: 4 }),
    });
    assert.equal((await call('/api/admin/ai-budget', 'staff', budget(10))).status, 403);
    assert.equal((await call('/api/admin/ai-budget', 'admin', budget(100_001))).status, 400);
    assert.equal((await call('/api/admin/ai-budget', 'admin', budget(10))).status, 200);
    assert.equal((await (await call('/api/admin/usage?month=2026-12', 'admin')).json()).org.capUsd, 10);

    // OpenRouter key rotation & Backup AI providers (OpenCode Zen) enforce adminOnly and never leak secrets to audit
    const newOrKey = 'sk-or-v1-rotated-admin-test-key-8888';
    const secretBackupKey = 'oc-zen-gateway-secret-key-5544';
    assert.equal(
      (
        await call('/api/admin/openrouter/key', 'staff', {
          method: 'PUT',
          body: JSON.stringify({ apiKey: newOrKey }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call('/api/admin/openrouter/key', 'admin', {
          method: 'PUT',
          body: JSON.stringify({ apiKey: 'sk-or-v1-rejected-key-0000' }),
        })
      ).status,
      400,
    );
    const rotatedOr = await call('/api/admin/openrouter/key', 'admin', {
      method: 'PUT',
      body: JSON.stringify({ apiKey: newOrKey }),
    });
    assert.equal(rotatedOr.status, 200);
    assert.equal((await rotatedOr.json()).keyHint, '••••8888');

    assert.equal((await call('/api/admin/ai-providers', 'staff')).status, 403);
    const putProvider = await call('/api/admin/ai-providers', 'admin', {
      method: 'PUT',
      body: JSON.stringify({
        preset: 'opencode-zen',
        baseUrl: upstreamUrl,
        enabled: true,
        chatModel: 'deepseek-v4.1-flash',
        documentModel: 'deepseek-v4.1-flash',
        visionModel: 'deepseek-v4.1-flash',
        apiKey: secretBackupKey,
      }),
    });
    assert.equal(putProvider.status, 200);
    const providersJson = await putProvider.json();
    assert.equal(providersJson.providers[0].keyHint, '••••5544');
    assert.doesNotMatch(JSON.stringify(providersJson), /oc-zen-gateway-secret/);

    const testProvider = await call('/api/admin/ai-providers/test', 'admin', {
      method: 'POST',
      body: JSON.stringify({ id: 'opencode-zen' }),
    });
    assert.equal(testProvider.status, 200);
    assert.equal((await testProvider.json()).ok, true);

    // Audit viewer & CSV export
    await new Promise((r) => setTimeout(r, 50));
    const fullAuditText = JSON.stringify(await (await call('/api/admin/audit', 'admin')).json());
    assert.doesNotMatch(fullAuditText, /rotated-admin-test-key|oc-zen-gateway-secret/);
    assert.match(fullAuditText, /admin\.openrouter-key/);
    assert.match(fullAuditText, /admin\.ai-provider/);
    const budgetAudit = await (await call('/api/admin/audit?action=admin.ai-budget', 'admin')).json();
    assert.deepEqual(
      budgetAudit.entries.map((e: any) => e.outcome),
      ['org $10, person $4'],
    );
    const auditJson = await (await call('/api/admin/audit?action=admin.policy', 'admin')).json();
    assert.equal(auditJson.entries.length, 1);
    const csvRes = await call('/api/admin/audit?format=csv', 'admin');
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
    const csvBuf = Buffer.from(await csvRes.arrayBuffer());
    assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.ok(csvBuf.subarray(3).toString('utf8').startsWith('at,actor,action'));
  } finally {
    await new Promise<void>((r) => gw.close(() => r()));
    await new Promise<void>((r) => aiServer.close(() => r()));
    await new Promise<void>((r) => upstream.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});
