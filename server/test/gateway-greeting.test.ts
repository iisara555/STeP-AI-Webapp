import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatePrivacyGate } from '../../harness/src/modules/privacy/index.js';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';
import { GREETING_TRIES_PER_DAY, GreetingService } from '../src/gateway/greetings.ts';
import { createGateway } from '../src/gateway/http.ts';
import { MemoryStore } from '../src/gateway/memories.ts';
import { ProfileStore } from '../src/gateway/profiles.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import type { ProviderGrant } from '../src/workspace/contract.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

// The start page headline changes with use, as on Desktop: the organization's AI writes five lines a day from the
// person's own memories, only after their OK, through the privacy gate, and the fixed text stays on any failure.
const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'alice', email: 'alice.somchai@step.example', admin: false },
  bob: { userId: 'bob', email: 'bob@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;
const GOOD = [
  'วันนี้อยากเริ่มจากงานไหนก่อนดี',
  'มีอะไรให้ช่วยคิดต่อไหม',
  'พร้อมช่วยร่างเอกสารให้เสมอ',
  'ลองเล่าโจทย์วันนี้ให้ฟังหน่อย',
  'เริ่มงานแรกของวันด้วยกันไหม',
];

type Sent = { url: string; auth: string | null; body: any };

async function withGateway(
  fn: (ctx: {
    call: (who: string, path: string, init?: RequestInit) => Promise<Response>;
    json: (who: string, path: string, init?: RequestInit) => Promise<any>;
    sent: Sent[];
    audit: AuditEntry[];
    memories: MemoryStore;
    greetings: GreetingService;
    reply: { lines: string[]; status: number };
    clock: { now: number };
    dataRoot: string;
  }) => Promise<void>,
  configured = true,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-greeting-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const sent: Sent[] = [];
  const audit: AuditEntry[] = [];
  const reply = { lines: GOOD, status: 200 };
  const clock = { now: Date.parse('2026-12-12T03:00:00Z') };
  const memories = new MemoryStore(dataRoot);
  const greetings = new GreetingService({
    dataRoot,
    memories,
    profiles: new ProfileStore(dataRoot),
    ai: (ownerId) =>
      ({ baseUrl: 'http://ai.test/v1', model: 'step-chat', token: `tok-${ownerId}` }) as ProviderGrant,
    privacy: (text) => evaluatePrivacyGate(text),
    audit: (entry) => audit.push(entry),
    now: () => clock.now,
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({
        url,
        auth: new Headers(init.headers).get('authorization'),
        body: JSON.parse(String(init.body)),
      });
      return new Response(
        JSON.stringify({
          choices: [
            { message: { content: '```json\n' + JSON.stringify({ headlines: reply.lines }) + '\n```' } },
          ],
        }),
        { status: reply.status },
      );
    }) as typeof fetch,
  });
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}, DEFAULT_QUOTAS),
    authenticate,
    audit: () => {},
    origin: 'https://step.example',
    heartbeatMs: 60_000,
    memories,
    ...(configured ? { greetings } : {}),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (who: string, path: string, init: RequestInit = {}) =>
    fetch(url + path, {
      ...init,
      headers: {
        authorization: `Bearer ${who}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
  const json = async (who: string, path: string, init?: RequestInit) => (await call(who, path, init)).json();
  try {
    await fn({ call, json, sent, audit, memories, greetings, reply, clock, dataRoot });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

const put = (body: unknown): RequestInit => ({ method: 'PUT', body: JSON.stringify(body) });
const remember = (memories: MemoryStore, who: string, body = 'ชอบคำตอบสั้น เป็นข้อ ๆ') =>
  memories.save(who, { title: 'รูปแบบคำตอบ', body, kind: 'preference' });

test('nothing to personalise or no OK yet: the fixed text, no question without memories, and no AI call', async () => {
  await withGateway(async ({ json, call, sent, memories, greetings }) => {
    assert.equal((await call('nobody', '/api/greeting')).status, 401);
    assert.deepEqual(await json('alice', '/api/greeting'), { headline: null, ask: false, on: null });
    await remember(memories, 'alice');
    // Memories but no answer yet: the one-line question shows.
    assert.deepEqual(await json('alice', '/api/greeting'), { headline: null, ask: true, on: null });
    assert.deepEqual(await json('alice', '/api/greeting/consent'), { available: true, on: null });
    // No.
    assert.deepEqual(await json('alice', '/api/greeting', put({ on: false })), { on: false });
    assert.deepEqual(await json('alice', '/api/greeting'), { headline: null, ask: false, on: false });
    await greetings.settled();
    assert.equal(sent.length, 0);
  });
});

test('after the OK: one AI call a day, the person token, masked memories only, then a new line each visit', async () => {
  await withGateway(async ({ json, sent, audit, memories, greetings, clock, dataRoot }) => {
    await remember(memories, 'alice', 'ชอบคำตอบสั้น โทร 081-234-5678 ได้');
    await json('alice', '/api/greeting', put({ on: true }));
    // The first visit shows the fixed text and starts the batch in the background.
    assert.deepEqual(await json('alice', '/api/greeting'), { headline: null, ask: false, on: true });
    await greetings.settled();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'http://ai.test/v1/chat/completions');
    assert.equal(sent[0].auth, 'Bearer tok-alice');
    const prompt = JSON.stringify(sent[0].body.messages);
    assert.match(prompt, /ชอบคำตอบสั้น/);
    // The phone number is masked by the privacy gate, and the email never leaves.
    assert.doesNotMatch(prompt, /081-234-5678|2345678/);
    assert.doesNotMatch(prompt, /alice|somchai|step\.example/i);

    const shown = new Set<string>();
    let previous = '';
    for (let i = 0; i < 5; i++) {
      const { headline } = await json('alice', '/api/greeting');
      assert.ok(GOOD.includes(headline), headline);
      assert.notEqual(headline, previous);
      previous = headline;
      shown.add(headline);
    }
    assert.equal(shown.size, 5);
    await greetings.settled();
    assert.equal(sent.length, 1, 'one call a day');

    // A new Thai day writes a new batch once.
    clock.now += 24 * 3600_000;
    await json('alice', '/api/greeting');
    await greetings.settled();
    assert.equal(sent.length, 2);

    const file = join(dataRoot, 'users', 'alice', 'greeting.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    // The audit says what happened, never the memory or a headline.
    assert.deepEqual(
      audit.map((a) => [a.action, a.outcome]),
      [
        ['greeting.consent', 'on'],
        ['greeting.generate', 'written'],
        ['greeting.generate', 'written'],
      ],
    );
    assert.doesNotMatch(JSON.stringify(audit), /ชอบ|วันนี้/);
    // Someone else sees nothing of Alice's.
    assert.deepEqual(await json('bob', '/api/greeting'), { headline: null, ask: false, on: null });
  });
});

test('a batch with an unsafe line is dropped, failures keep the fixed text, and tries are capped per day', async () => {
  await withGateway(async ({ json, sent, memories, greetings, reply }) => {
    await remember(memories, 'alice');
    await json('alice', '/api/greeting', put({ on: true }));
    // A name from the account, a URL, English and Markdown each fail Desktop's checks.
    for (const bad of ['สวัสดีคุณ alice.somchai', 'ดูที่ https://x.test', 'Hello there']) {
      reply.lines = [...GOOD.slice(0, 4), bad];
      await json('alice', '/api/greeting');
      await greetings.settled();
      assert.deepEqual(await json('alice', '/api/greeting'), { headline: null, ask: false, on: true }, bad);
      await greetings.settled();
      // A changed memory makes a new context, so the next loop tries again (up to the daily cap).
      await remember(memories, 'alice', `ชอบตาราง ${bad.length}`);
    }
    assert.equal(sent.length, GREETING_TRIES_PER_DAY);
    reply.lines = GOOD;
    reply.status = 500;
    assert.deepEqual(await json('alice', '/api/greeting'), { headline: null, ask: false, on: true });
  });
});

test('saying no later forgets the written headlines; a server without it offers no switch', async () => {
  await withGateway(async ({ json, call, memories, greetings, dataRoot }) => {
    await remember(memories, 'alice');
    await json('alice', '/api/greeting', put({ on: true }));
    await json('alice', '/api/greeting');
    await greetings.settled();
    assert.ok((await json('alice', '/api/greeting')).headline);
    await json('alice', '/api/greeting', put({ on: false }));
    assert.deepEqual(await json('alice', '/api/greeting'), { headline: null, ask: false, on: false });
    const stored = JSON.parse(await readFile(join(dataRoot, 'users', 'alice', 'greeting.json'), 'utf8'));
    assert.equal(stored.batch, undefined);
    for (const body of [{}, { on: 'yes' }, { on: true, extra: 1 }])
      assert.equal((await call('alice', '/api/greeting', put(body))).status, 400, JSON.stringify(body));
  });
  await withGateway(async ({ json, call }) => {
    assert.deepEqual(await json('alice', '/api/greeting'), { headline: null, ask: false, on: null });
    assert.deepEqual(await json('alice', '/api/greeting/consent'), { available: false, on: null });
    assert.equal((await call('alice', '/api/greeting', put({ on: true }))).status, 404);
  }, false);
});
