import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { FeedbackStore } from '../src/gateway/feedback-store.ts';
import { FeedbackService } from '../src/gateway/feedback.ts';
import { createGateway } from '../src/gateway/http.ts';
import { ProfileStore } from '../src/gateway/profiles.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const PEOPLE: Record<string, Identity> = {
  plain: { userId: 'u_plain', email: 'plain@step.example', admin: false },
  'alice.signed-in.synthetic': { userId: 'u_alice', email: 'alice@step.example', admin: false },
  'bob.signed-in.synthetic': { userId: 'u_bob', email: 'bob@step.example', admin: false },
  'root.signed-in.synthetic': { userId: 'u_root', email: 'root@step.example', admin: true },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

async function until<T>(check: () => Promise<T | undefined>, ms = 3_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
}

async function withFeedbackGateway(
  fn: (ctx: {
    call: (who: string, path: string, init?: RequestInit) => Promise<Response>;
    runtime: ReturnType<typeof heldDriver>;
    audit: AuditEntry[];
    dbPath: string;
    setReply: (next: { status?: number; body: Record<string, unknown> }) => void;
    setNow: (ms: number) => void;
  }) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-feedback-'));
  let currentNow = Date.parse('2026-12-03T10:00:00.000Z');
  const now = () => currentNow;
  const dbPath = join(dataRoot, 'gateway-feedback.sqlite');
  const feedbackStore = new FeedbackStore(dbPath, now);
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const profiles = new ProfileStore(dataRoot);
  const audit: AuditEntry[] = [];
  const record = (entry: AuditEntry) => void audit.push(entry);
  let reply: { status?: number; body: Record<string, unknown> } = { body: { ok: true, id: 'FB-SYNTH-0001' } };
  const privacy = (text: string) => ({ action: /\d{13}/.test(text) ? 'block-external' : 'pass' });

  const server = createGateway({
    manager,
    runs: new RunService(manager, record, DEFAULT_QUOTAS, now),
    authenticate,
    audit: record,
    now,
    heartbeatMs: 60_000,
    profiles,
    feedbackStore,
    feedback: new FeedbackService({
      manager,
      profiles,
      store: feedbackStore,
      privacy,
      fetcher: async () => new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 }),
    }),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, path: string, init: RequestInit = {}) =>
    fetch(url + path, {
      ...init,
      headers: {
        authorization: `Bearer ${who}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers as Record<string, string>),
      },
    });
  try {
    await fn({
      call,
      runtime,
      audit,
      dbPath,
      setReply: (next) => {
        reply = next;
      },
      setNow: (ms) => {
        currentNow = ms;
      },
    });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    feedbackStore.close();
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

const ALICE = 'alice.signed-in.synthetic';
const BOB = 'bob.signed-in.synthetic';
const ROOT = 'root.signed-in.synthetic';
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const patch = (body: unknown): RequestInit => ({ method: 'PATCH', body: JSON.stringify(body) });
const put = (body: unknown): RequestInit => ({ method: 'PUT', body: JSON.stringify(body) });

test('admin feedback inbox mirrors accepted items, preserves anonymity, filters, updates, and guards permissions', async () => {
  await withFeedbackGateway(async ({ call, runtime, audit, dbPath, setReply, setNow }) => {
    if (process.platform !== 'win32') {
      assert.equal((await stat(dbPath)).mode & 0o777, 0o600);
    }

    // Non-admins cannot read or update feedback items.
    assert.equal((await call(ALICE, '/api/admin/feedback')).status, 403);
    assert.equal(
      (
        await call(
          ALICE,
          '/api/admin/feedback/00000000-0000-0000-0000-000000000000',
          patch({ status: 'reviewing' }),
        )
      ).status,
      403,
    );

    // Prepare one conversation with an assistant answer for Alice.
    await call(ALICE, '/api/profile', put({ display_name: 'อลิซ', team: 'cc' }));
    const ws = (await (await call(ALICE, '/api/workspaces', post({ name: 'งานทดสอบ' }))).json()).id as string;
    const { sessionId } = (await (
      await call(ALICE, `/api/workspaces/${ws}/runs`, post({ text: 'ถามทดสอบ' }))
    ).json()) as {
      sessionId: string;
    };
    await until(async () => (runtime.asks.length ? true : undefined));
    runtime.answer(sessionId, 'คำตอบสังเคราะห์ที่ต้องการตรวจ');
    await until(async () =>
      (await (await call(ALICE, `/api/workspaces/${ws}/conversations/${sessionId}/messages`)).json())
        .length === 2
        ? true
        : undefined,
    );

    // 1) Named feedback with attached AI answer + errorCode.
    setReply({ body: { ok: true, id: 'FB-NAMED-01' } });
    const namedRes = await call(
      ALICE,
      '/api/feedback',
      post({
        category: 'answer',
        text: 'คำตอบอ้างวันหยุดผิด',
        includeName: true,
        answer: { workspaceId: ws, sessionId, index: 1 },
        errorCode: 'PROVIDER_TIMEOUT',
      }),
    );
    assert.equal(namedRes.status, 200);

    // 2) Anonymous via includeName: false (even with populated profile).
    setNow(Date.parse('2026-12-03T10:01:00.000Z'));
    setReply({ body: { ok: true, id: 'FB-ANON-01' } });
    const anon1Res = await call(
      ALICE,
      '/api/feedback',
      post({
        category: 'idea',
        text: 'อยากให้คัดลอกตารางได้ง่ายขึ้น',
        includeName: false,
      }),
    );
    assert.equal(anon1Res.status, 200);

    // 3) Anonymous via empty profile display_name even if includeName: true (matches Code.gs rule).
    setNow(Date.parse('2026-12-03T10:02:00.000Z'));
    await call(BOB, '/api/profile', put({ display_name: '', team: 'hr' }));
    setReply({ body: { ok: true, id: 'FB-ANON-02' } });
    const anon2Res = await call(
      BOB,
      '/api/feedback',
      post({
        category: 'problem',
        text: 'หน้าจอแคบกดปุ่มลำบาก',
        includeName: true,
      }),
    );
    assert.equal(anon2Res.status, 200);

    // 4) Rejected submissions must NEVER be stored.
    assert.equal(
      (await call(ALICE, '/api/feedback', post({ category: 'problem', text: 'เลขบัตร 1234567890123' })))
        .status,
      422,
    );
    const nonJwtRes = await call('unknown', '/api/feedback', post({ category: 'idea', text: 'Unsigned' }));
    assert.deepEqual(
      [nonJwtRes.status, ((await nonJwtRes.json()) as { code?: string }).code],
      [401, 'UNAUTHENTICATED'],
    );
    setReply({ body: { ok: false, error: 'SENDER_LIMIT' } });
    assert.equal(
      (await call(ALICE, '/api/feedback', post({ category: 'idea', text: 'เกินโควตา' }))).status,
      429,
    );

    // Admin reads list and verifies fields and anonymity.
    const listRes = await call(ROOT, '/api/admin/feedback');
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as any;
    assert.equal(listBody.enabled, true);
    assert.deepEqual(listBody.counts, { total: 3, new: 3, reviewing: 0, resolved: 0, dismissed: 0 });
    assert.equal(listBody.items.length, 3);

    const [newest, middle, oldest] = listBody.items;
    assert.equal(newest.reference, 'FB-ANON-02');
    assert.equal(newest.senderName, '');
    assert.equal(newest.senderTeam, '');
    assert.equal(newest.senderEmail, '');
    assert.equal(middle.reference, 'FB-ANON-01');
    assert.equal(middle.senderName, '');
    assert.equal(middle.senderTeam, '');
    assert.equal(middle.senderEmail, '');

    assert.equal(oldest.reference, 'FB-NAMED-01');
    assert.equal(oldest.category, 'answer');
    assert.equal(oldest.text, 'คำตอบอ้างวันหยุดผิด');
    assert.equal(oldest.answer, 'คำตอบสังเคราะห์ที่ต้องการตรวจ');
    assert.equal(oldest.senderName, 'อลิซ');
    assert.equal(oldest.senderTeam, 'CC');
    assert.equal(oldest.senderEmail, 'alice@step.example');
    assert.equal(oldest.errorCode, 'PROVIDER_TIMEOUT');
    assert.equal(oldest.status, 'new');

    // Verify raw SQLite table has no bob email or userId stored for anonymous items, and schema has no user_id.
    const rawDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const cols = rawDb
        .prepare('PRAGMA table_info(feedback_items)')
        .all()
        .map((c: any) => String(c.name));
      assert.ok(!cols.includes('user_id') && !cols.includes('workspace_id') && !cols.includes('session_id'));
      const anonRows = rawDb
        .prepare("SELECT * FROM feedback_items WHERE reference IN ('FB-ANON-01', 'FB-ANON-02')")
        .all();
      const serializedAnon = JSON.stringify(anonRows);
      assert.doesNotMatch(serializedAnon, /bob@step\.example|alice@step\.example|u_bob|u_alice/);
    } finally {
      rawDb.close();
    }

    // Invalid filters return 400.
    assert.equal((await call(ROOT, '/api/admin/feedback?status=bogus')).status, 400);
    assert.equal((await call(ROOT, '/api/admin/feedback?category=bogus')).status, 400);
    assert.equal((await call(ROOT, '/api/admin/feedback?limit=999')).status, 400);

    // Filter by category while keeping total counts intact.
    const filteredIdea = (await (await call(ROOT, '/api/admin/feedback?category=idea')).json()) as any;
    assert.equal(filteredIdea.items.length, 1);
    assert.equal(filteredIdea.items[0].reference, 'FB-ANON-01');
    assert.equal(filteredIdea.counts.total, 3);

    // Triage update: validation, missing ID, valid update, and audit safety.
    assert.equal((await call(ROOT, `/api/admin/feedback/${oldest.id}`, patch({}))).status, 400);
    assert.equal(
      (
        await call(
          ROOT,
          '/api/admin/feedback/00000000-0000-0000-0000-000000000000',
          patch({ status: 'resolved' }),
        )
      ).status,
      404,
    );

    setNow(Date.parse('2026-12-03T10:05:00.000Z'));
    const updatedRes = await call(
      ROOT,
      `/api/admin/feedback/${oldest.id}`,
      patch({ status: 'resolved', adminNote: 'แก้คำตอบและอัปเดตเอกสารอ้างอิงแล้ว' }),
    );
    assert.equal(updatedRes.status, 200);
    const updated = (await updatedRes.json()) as any;
    assert.equal(updated.status, 'resolved');
    assert.equal(updated.adminNote, 'แก้คำตอบและอัปเดตเอกสารอ้างอิงแล้ว');
    assert.equal(updated.updatedBy, 'root@step.example');

    const resolvedOnly = (await (await call(ROOT, '/api/admin/feedback?status=resolved')).json()) as any;
    assert.equal(resolvedOnly.items.length, 1);
    assert.equal(resolvedOnly.items[0].id, oldest.id);
    assert.deepEqual(resolvedOnly.counts, { total: 3, new: 2, reviewing: 0, resolved: 1, dismissed: 0 });

    const updateAudits = audit.filter((e) => e.action === 'feedback.update');
    assert.equal(updateAudits.length, 1);
    assert.equal(updateAudits[0].outcome, 'resolved');
    assert.doesNotMatch(JSON.stringify(updateAudits), /แก้คำตอบ|วันหยุดผิด|อลิซ/);
  });
});

test('verified members deliver locally without a fresh Google token or when the intake rejects its audience', async () => {
  await withFeedbackGateway(async ({ call, audit, setReply }) => {
    const local = await call(
      'plain',
      '/api/feedback',
      post({ category: 'idea', text: 'Synthetic local report' }),
    );
    assert.equal(local.status, 200);
    const result = await local.json();
    assert.equal(result.delivery, 'local');
    assert.match(result.reference, /^FB-WEB-[0-9a-f-]{36}$/);

    await call(ALICE, '/api/profile', put({ display_name: 'Synthetic Alice', team: 'cc' }));
    setReply({ body: { ok: false, error: 'IDENTITY' } });
    const named = await call(
      ALICE,
      '/api/feedback',
      post({
        category: 'problem',
        text: 'Synthetic intake refusal',
        includeName: true,
      }),
    );
    assert.equal(named.status, 200);
    assert.equal((await named.json()).delivery, 'local');
    const inbox = await (await call(ROOT, '/api/admin/feedback')).json();
    assert.equal(inbox.counts.total, 2);
    const anonymous = inbox.items.find((item: any) => item.reference === result.reference);
    assert.deepEqual([anonymous.senderName, anonymous.senderTeam, anonymous.senderEmail], ['', '', '']);
    const identified = inbox.items.find((item: any) => item.senderName === 'Synthetic Alice');
    assert.equal(identified.senderEmail, 'alice@step.example');
    assert.equal(identified.senderTeam, 'CC');
    assert.doesNotMatch(JSON.stringify(audit), /Synthetic local report|Synthetic intake refusal/);

    // Privacy, ownership and upstream quota failures still fail rather than being accepted locally.
    assert.equal(
      (await call('plain', '/api/feedback', post({ category: 'idea', text: '1234567890123' }))).status,
      422,
    );
    const inaccessible = await call(
      'plain',
      '/api/feedback',
      post({
        category: 'answer',
        text: 'Synthetic attachment',
        answer: { workspaceId: 'ws_' + 'a'.repeat(32), sessionId: 'private', index: 1 },
      }),
    );
    assert.equal(inaccessible.status, 404);
    setReply({ body: { ok: false, error: 'LIMIT' } });
    assert.equal(
      (await call(ALICE, '/api/feedback', post({ category: 'idea', text: 'Synthetic quota' }))).status,
      429,
    );
    assert.equal((await (await call(ROOT, '/api/admin/feedback')).json()).counts.total, 2);
  });
});

test('local delivery keeps a persistent per-account daily limit without identifying anonymous reports', async () => {
  await withFeedbackGateway(async ({ call, dbPath, setNow }) => {
    for (let i = 0; i < 20; i++) {
      assert.equal(
        (await call('plain', '/api/feedback', post({ category: 'idea', text: `Synthetic report ${i}` })))
          .status,
        200,
      );
    }
    assert.equal(
      (await call('plain', '/api/feedback', post({ category: 'idea', text: 'Over limit' }))).status,
      429,
    );
    // The counter survives another connection; another member has their own quota.
    const reopened = new FeedbackStore(dbPath, () => Date.parse('2026-12-03T10:00:00Z'));
    try {
      assert.equal(reopened.takeSubmissionSlot('u_plain'), false);
    } finally {
      reopened.close();
    }
    assert.equal(
      (await call(BOB, '/api/feedback', post({ category: 'idea', text: 'Another member' }))).status,
      200,
    );
    const raw = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const counters = raw.prepare('SELECT * FROM feedback_daily_limits').all();
      assert.equal(counters.length, 2);
      assert.doesNotMatch(JSON.stringify(counters), /u_plain|u_bob|@step/);
    } finally {
      raw.close();
    }
    setNow(Date.parse('2026-12-04T00:00:00Z'));
    assert.equal(
      (await call('plain', '/api/feedback', post({ category: 'idea', text: 'Next day' }))).status,
      200,
    );
  });
});

test('local delivery never reports success if the admin inbox cannot be written', async () => {
  await withFeedbackGateway(async ({ call, dbPath }) => {
    const raw = new DatabaseSync(dbPath);
    try {
      raw.exec(
        "CREATE TRIGGER fail_feedback BEFORE INSERT ON feedback_items BEGIN SELECT RAISE(FAIL, 'Synthetic disk failure'); END;",
      );
    } finally {
      raw.close();
    }
    const response = await call(
      'plain',
      '/api/feedback',
      post({ category: 'problem', text: 'Synthetic write failure' }),
    );
    assert.equal(response.status, 502);
    assert.equal((await response.json()).code, 'FEEDBACK_SUBMIT_FAILED');
    assert.equal((await (await call(ROOT, '/api/admin/feedback')).json()).counts.total, 0);
  });
});

test('anonymized answer ratings aggregate without double-counting or identifying chat metadata', async () => {
  await withFeedbackGateway(async ({ call, runtime, dbPath, setNow }) => {
    const ws = (await (await call(ALICE, '/api/workspaces', post({ name: 'งานส่วนตัวมาก' }))).json())
      .id as string;
    const { sessionId } = (await (
      await call(ALICE, `/api/workspaces/${ws}/runs`, post({ text: 'ถาม 1' }))
    ).json()) as {
      sessionId: string;
    };
    await until(async () => (runtime.asks.length ? true : undefined));
    runtime.answer(sessionId, 'คำตอบที่ 1');
    await until(async () =>
      (await (await call(ALICE, `/api/workspaces/${ws}/conversations/${sessionId}/messages`)).json())
        .length === 2
        ? true
        : undefined,
    );

    // Day 1: two days earlier, Alice rates good, then Bob gets an answer too.
    setNow(Date.parse('2026-12-01T08:00:00.000Z'));
    assert.equal(
      (
        await call(
          ALICE,
          `/api/workspaces/${ws}/conversations/${sessionId}/messages/1/feedback`,
          put({ rating: 'good' }),
        )
      ).status,
      200,
    );

    // Day 3 (today): Alice flips the same message from 'good' to 'fix' -> should not double count!
    setNow(Date.parse('2026-12-03T10:00:00.000Z'));
    assert.equal(
      (
        await call(
          ALICE,
          `/api/workspaces/${ws}/conversations/${sessionId}/messages/1/feedback`,
          put({ rating: 'fix' }),
        )
      ).status,
      200,
    );

    // Bob creates another conversation and rates 'good' today.
    const bobWs = (await (await call(BOB, '/api/workspaces', post({ name: 'งานบ็อบ' }))).json()).id as string;
    const { sessionId: bobSession } = (await (
      await call(BOB, `/api/workspaces/${bobWs}/runs`, post({ text: 'ถามบ็อบ' }))
    ).json()) as { sessionId: string };
    await until(async () => (runtime.asks.length >= 2 ? true : undefined));
    runtime.answer(bobSession, 'คำตอบบ็อบ');
    await until(async () =>
      (await (await call(BOB, `/api/workspaces/${bobWs}/conversations/${bobSession}/messages`)).json())
        .length === 2
        ? true
        : undefined,
    );
    assert.equal(
      (
        await call(
          BOB,
          `/api/workspaces/${bobWs}/conversations/${bobSession}/messages/1/feedback`,
          put({ rating: 'good' }),
        )
      ).status,
      200,
    );

    let summary = ((await (await call(ROOT, '/api/admin/feedback')).json()) as any).ratings;
    assert.deepEqual(summary.today, { good: 1, fix: 1 });
    assert.deepEqual(summary.recent, { good: 1, fix: 1 });
    assert.deepEqual(summary.total, { good: 1, fix: 1 });

    // Clearing Bob's rating removes it cleanly from all aggregates.
    assert.equal(
      (
        await call(
          BOB,
          `/api/workspaces/${bobWs}/conversations/${bobSession}/messages/1/feedback`,
          put({ rating: null }),
        )
      ).status,
      200,
    );
    summary = ((await (await call(ROOT, '/api/admin/feedback')).json()) as any).ratings;
    assert.deepEqual(summary.today, { good: 0, fix: 1 });
    assert.deepEqual(summary.total, { good: 0, fix: 1 });

    // Raw DB rows must store only hashed message keys and never raw userId, workspaceId, or email.
    const rawDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const cols = rawDb
        .prepare('PRAGMA table_info(answer_ratings)')
        .all()
        .map((c: any) => String(c.name));
      assert.deepEqual(cols, ['message_key', 'rating', 'day', 'updated_at']);
      const rows = rawDb.prepare('SELECT * FROM answer_ratings').all() as Array<{
        message_key: string;
        rating: string;
      }>;
      assert.equal(rows.length, 1);
      assert.equal(
        rows[0].message_key,
        createHash('sha256').update(`u_alice\x00${ws}\x00${sessionId}\x001`).digest('hex'),
      );
      const ratingRows = JSON.stringify(rows);
      for (const secret of ['u_alice', 'u_bob', ws, bobWs, 'alice@step.example', 'bob@step.example']) {
        assert.ok(!ratingRows.includes(secret), secret);
      }
    } finally {
      rawDb.close();
    }
  });
});
