// Regression tests for usage metrics accuracy: Bangkok (+07:00) day/month boundaries, durable daily run stats
// across Gateway restarts, non-chat feature tracking, multi-userId email merging in AI Proxy reports, eval
// traffic separation, untagged source totals, and cached token reporting. Synthetic data only; no live AI calls.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAiProxy } from '../src/ai-proxy/proxy.ts';
import { UsageLedger, monthOf } from '../src/ai-proxy/ledger.ts';
import { QuotaStore } from '../src/gateway/quota-store.ts';
import { RunStore } from '../src/gateway/run-store.ts';
import { FeedbackStore } from '../src/gateway/feedback-store.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { createGateway } from '../src/gateway/http.ts';
import { bangkokDay, bangkokDayOfIso, bangkokDayUtcBounds, bangkokMonth } from '../src/gateway/thai-time.ts';
import type { RuntimeManager } from '../src/workspace/manager.ts';

test('Bangkok time helpers cut days and months at 00:00 ICT (+07:00)', () => {
  const beforeMidnightIct = Date.parse('2026-12-21T16:59:59.000Z'); // 23:59:59 ICT Dec 21
  const atMidnightIct = Date.parse('2026-12-21T17:00:00.000Z'); // 00:00:00 ICT Dec 22
  const earlyMorningIct = Date.parse('2026-12-21T23:37:20.000Z'); // 06:37:20 ICT Dec 22
  assert.equal(bangkokDay(beforeMidnightIct), '2026-12-21');
  assert.equal(bangkokDay(atMidnightIct), '2026-12-22');
  assert.equal(bangkokDayOfIso('2026-12-21T23:37:20.000Z'), '2026-12-22');
  assert.equal(bangkokDay(earlyMorningIct), '2026-12-22');
  assert.equal(bangkokMonth(Date.parse('2026-11-30T17:00:00.000Z')), '2026-12');
  assert.deepEqual(bangkokDayUtcBounds('2026-12-22'), {
    startIso: '2026-12-21T17:00:00.000Z',
    endIso: '2026-12-22T17:00:00.000Z',
  });
});

test('RunService persists daily stats, failure codes, feature counts, and AI active users across restarts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-usage-durable-'));
  try {
    const nowMs = Date.parse('2026-12-22T00:15:00.000Z'); // 07:15 ICT Dec 22
    const quotaPath = join(dir, 'quotas.sqlite');
    const runPath = join(dir, 'runs.sqlite');
    const manager = {
      get: async (_owner: string, id: string) => ({ id, name: 'ws' }),
      list: async () => [],
      newConversation: async () => ({ sessionId: 'sess-1' }),
      subscribe: async () => () => {},
      ask: async (_owner: string, _ws: string, input: { text: string }) => {
        if (input.text === 'fail') return { sessionId: 'sess-1', status: 'error', code: 'PROVIDER_BUSY' };
        return { sessionId: 'sess-1', status: 'review', answer: 'ok', sources: [] };
      },
      cancel: async () => {},
      stats: () => ({ running: 0, starting: 0, failed: 0, max: 4, busy: 0 }),
    } as unknown as RuntimeManager;

    const q1 = new QuotaStore(quotaPath);
    const r1 = new RunStore(runPath, () => nowMs);
    const s1 = new RunService(
      manager,
      () => {},
      DEFAULT_QUOTAS,
      () => nowMs,
      q1,
      undefined,
      r1,
    );
    await s1.start('alice', 'ws_1', { text: 'ok' });
    await s1.start('alice', 'ws_1', { text: 'fail' });
    await new Promise((r) => setTimeout(r, 30));
    s1.recordFeatureUsage('image', 'bob'); // Bob used image generation only (no chat run)
    s1.recordFeatureUsage('receipt', 'alice');
    s1.recordFeatureUsage('meeting', 'carol');
    q1.close();
    r1.close();

    // Simulate Gateway restart: brand-new RunService with empty RAM.
    const q2 = new QuotaStore(quotaPath);
    const r2 = new RunStore(runPath, () => nowMs);
    const s2 = new RunService(
      manager,
      () => {},
      DEFAULT_QUOTAS,
      () => nowMs,
      q2,
      undefined,
      r2,
    );
    const stats = s2.stats();
    assert.deepEqual(stats.today, { started: 2, done: 1, failed: 1, cancelled: 0 });
    assert.deepEqual(stats.failuresByCode, { PROVIDER_BUSY: 1 });
    assert.deepEqual(stats.featuresToday, { receipt: 1, image: 1, note: 0, meeting: 1 });
    assert.equal(s2.aiActiveToday(), 3); // alice + bob + carol
    q2.close();
    r2.close();

    // Upgrade seed path: existing runs in RunStore populate an empty QuotaStore once.
    const q3 = new QuotaStore(join(dir, 'quotas-fresh.sqlite'));
    const r3 = new RunStore(join(dir, 'runs-existing.sqlite'), () => nowMs);
    r3.recordStart('alice', {
      id: 'run_seed_1',
      workspaceId: 'ws_1',
      sessionId: 's1',
      status: 'running',
      startedAt: '2026-12-21T20:00:00.000Z', // 03:00 ICT Dec 22 (must count in Dec 22 ICT!)
    });
    r3.recordFinish('alice', {
      id: 'run_seed_1',
      workspaceId: 'ws_1',
      sessionId: 's1',
      status: 'done',
      startedAt: '2026-12-21T20:00:00.000Z',
      finishedAt: '2026-12-21T20:00:05.000Z',
    });
    r3.recordStart('alice', {
      id: 'run_prev_day',
      workspaceId: 'ws_1',
      sessionId: 's1',
      status: 'running',
      startedAt: '2026-12-21T16:30:00.000Z', // 23:30 ICT Dec 21 (must NOT count in Dec 22 ICT!)
    });
    r3.recordFinish('alice', {
      id: 'run_prev_day',
      workspaceId: 'ws_1',
      sessionId: 's1',
      status: 'done',
      startedAt: '2026-12-21T16:30:00.000Z',
      finishedAt: '2026-12-21T16:30:05.000Z',
    });
    const s3 = new RunService(
      manager,
      () => {},
      DEFAULT_QUOTAS,
      () => nowMs,
      q3,
      undefined,
      r3,
    );
    assert.deepEqual(s3.stats().today, { started: 1, done: 1, failed: 0, cancelled: 0 });
    q3.close();
    r3.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('FeedbackStore counts answer ratings on Bangkok calendar days', () => {
  const now = { value: Date.parse('2026-12-21T23:30:00.000Z') }; // 06:30 ICT Dec 22
  const store = new FeedbackStore(':memory:', () => now.value);
  try {
    store.recordRating({ userId: 'u1', workspaceId: 'ws', sessionId: 's1', index: 0 }, 'good');
    assert.deepEqual(store.ratingSummary('2026-12-22', 7).today, { good: 1, fix: 0 });
    assert.deepEqual(store.ratingSummary('2026-12-21', 7).today, { good: 0, fix: 0 });
  } finally {
    store.close();
  }
});

test('AI Proxy report merges duplicate emails, tracks eval separately, keeps unknown source, and reports cachedTokens', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-ai-usage-merge-'));
  try {
    const ledger = new UsageLedger(dir);
    const month = monthOf(Date.parse('2026-12-21T10:00:00.000Z'));
    // Same person across 3 userIds (mirrors production incident), plus one eval call and one legacy untagged source.
    await ledger.record({
      at: '2026-12-21T08:00:00.000Z',
      userId: 'g1001',
      email: 'alice@step.example',
      department: 'unassigned',
      model: 'step-chat',
      upstream: 'm/chat',
      inputTokens: 1000,
      outputTokens: 200,
      cachedTokens: 600,
      costUsd: 1.5,
      costSource: 'provider',
      outcome: 'ok',
      feature: 'chat',
      source: 'web',
    });
    await ledger.record({
      at: '2026-12-19T15:40:00.000Z',
      userId: 'g1001',
      email: 'alice@step.example',
      department: 'unassigned',
      model: 'step-eval-haiku',
      upstream: 'm/eval',
      inputTokens: 500,
      outputTokens: 100,
      cachedTokens: 0,
      costUsd: 0.25,
      costSource: 'provider',
      outcome: 'ok',
    });
    await ledger.record({
      at: '2026-12-17T10:00:00.000Z',
      userId: 'g9999',
      email: 'ALICE@step.example',
      department: 'unassigned',
      model: 'step-image',
      upstream: 'm/img',
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      costUsd: 0.04,
      costSource: 'provider',
      outcome: 'ok',
      images: 1,
    });
    await ledger.record({
      at: '2026-12-02T09:00:00.000Z',
      userId: 'g8888',
      email: 'alice@step.example',
      department: 'unassigned',
      model: 'step-chat',
      upstream: 'm/chat',
      inputTokens: 10,
      outputTokens: 5,
      cachedTokens: 0,
      costUsd: 0.0001,
      costSource: 'provider',
      outcome: 'ok',
    });
    await ledger.record({
      at: '2026-12-21T09:00:00.000Z',
      userId: 'g2002',
      email: 'bob@step.example',
      department: 'unassigned',
      model: 'step-chat',
      upstream: 'm/chat',
      inputTokens: 200,
      outputTokens: 50,
      cachedTokens: 100,
      costUsd: 0.1,
      costSource: 'provider',
      outcome: 'ok',
      feature: 'chat',
      source: 'desktop',
    });

    const settingsPath = join(dir, 'settings.json');
    await writeFile(
      settingsPath,
      JSON.stringify({
        budget: {
          orgMonthlyUsd: 50,
          userMonthlyUsd: 10,
          userConcurrency: 3,
          userMonthlyImages: 20,
          thbPerUsd: 33,
        },
        models: [
          {
            id: 'step-chat',
            label: 'Chat',
            upstream: 'm/chat',
            price: { input: 1, output: 2 },
            maxOutputTokens: 4096,
          },
        ],
        imageModels: [],
        departments: [],
      }),
    );

    const server = createAiProxy({
      authenticate: async (auth) =>
        auth === 'Bearer admin' ? { userId: 'admin', email: 'admin@step.example', admin: true } : null,
      invited: () => new Set(['admin@step.example', 'alice@step.example', 'bob@step.example']),
      config: async () => JSON.parse(await readFile(settingsPath, 'utf8')),
      ledger,
      key: 'sk-test-synthetic',
      now: () => Date.parse('2026-12-22T00:15:00.000Z'),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
      const res = await fetch(`${url}/v1/admin/usage?month=${month}`, {
        headers: { authorization: 'Bearer admin' },
      });
      assert.equal(res.status, 200);
      const report = (await res.json()) as any;
      assert.equal(report.org.requests, 5);
      assert.equal(report.org.spentUsd, 1.8901);
      assert.deepEqual(report.eval, { requests: 1, spentUsd: 0.25, spentThb: 8 });
      // Sources add up to org.requests (no dropped pre-tag requests).
      assert.equal(report.sources.web.requests, 1);
      assert.equal(report.sources.desktop.requests, 1);
      assert.equal(report.sources.unknown.requests, 3);
      // Merged by lowercase email: 2 unique people, not 4 userIds.
      assert.equal(report.users.length, 2);
      assert.equal(report.departments[0].people, 2);
      const alice = report.users.find((u: any) => u.email === 'alice@step.example');
      assert.equal(alice.requests, 4);
      assert.equal(alice.spentUsd, 1.7901);
      assert.equal(alice.cachedTokens, 600);
      assert.equal(alice.images, 1);
      assert.equal(
        report.users.reduce((s: number, u: any) => s + u.requests, 0),
        report.org.requests,
      );
    } finally {
      server.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Gateway /api/admin/health counts early-morning ICT visitors as activeToday and separates aiActiveToday', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-gw-health-bkk-'));
  const quotaStore = new QuotaStore(join(dir, 'quotas.sqlite'));
  const nowMs = Date.parse('2026-12-22T00:15:00.000Z'); // 07:15 ICT Dec 22
  try {
    // 1. User seen at 06:37 ICT Dec 22 (still Dec 21 in UTC!), no AI usage.
    quotaStore.seen('u1', 'early@step.example', '2026-12-21T23:37:20.000Z');
    // 2. User seen at 07:10 ICT Dec 22, WITH AI usage.
    quotaStore.seen('u2', 'active@step.example', '2026-12-22T00:10:00.000Z');
    quotaStore.reserve('u2', '2026-12-22', 100);
    // 3. User last seen Dec 21 23:00 ICT (must NOT count in Dec 22!).
    quotaStore.seen('u3', 'yesterday@step.example', '2026-12-21T16:00:00.000Z');

    const fakeManager = {
      stats: () => ({ running: 0, starting: 0, failed: 0, max: 4, busy: 0 }),
      list: async () => [],
    } as unknown as RuntimeManager;
    const runs = new RunService(
      fakeManager,
      () => {},
      DEFAULT_QUOTAS,
      () => nowMs,
      quotaStore,
    );
    const server = createGateway({
      manager: fakeManager,
      runs,
      audit: () => {},
      accounts: quotaStore,
      invites: {
        list: async () => new Set(['early@step.example', 'active@step.example', 'yesterday@step.example']),
        blocked: async () => false,
        add: async () => {},
        remove: async () => {},
      },
      authenticate: async (auth) =>
        auth === 'Bearer admin' ? { userId: 'u2', email: 'active@step.example', admin: true } : null,
      now: () => nowMs,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
      const res = await fetch(`${url}/api/admin/health`, {
        headers: { authorization: 'Bearer admin' },
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      assert.equal(body.people.activeToday, 2); // early (06:37 ICT) + active (07:10 ICT)
      assert.equal(body.people.aiActiveToday, 1); // only active ran AI
    } finally {
      server.close();
    }
  } finally {
    quotaStore.close();
    await rm(dir, { recursive: true, force: true });
  }
});
