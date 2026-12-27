import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { FileStore, safeFileName, type FileLimits } from '../src/gateway/files.ts';
import { MemoryStore } from '../src/gateway/memories.ts';
import { FeedbackService } from '../src/gateway/feedback.ts';
import { ProfileStore } from '../src/gateway/profiles.ts';
import { PersonalSkillStore } from '../src/gateway/personal-skills.ts';
import { QuotaStore } from '../src/gateway/quota-store.ts';
import { skillLibrary, WEB_DRAFT_SKILLS, type SkillLibrary } from '../src/gateway/skills.ts';
import { DEFAULT_QUOTAS, RunService, type Quotas } from '../src/gateway/runs.ts';
import type {
  AskResult,
  ConversationMessage,
  RuntimeDriver,
  RuntimeEvent,
} from '../src/workspace/contract.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const ORIGIN = 'https://step.example';
const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'alice', email: 'alice@step.example', admin: false },
  bob: { userId: 'bob', email: 'bob@step.example', admin: false },
  root: { userId: 'root', email: 'root@step.example', admin: true },
  // Shaped like a Google ID token, for the reports that pass the person's own sign-in on to the intake.
  'carol.signed-in.synthetic': { userId: 'carol', email: 'carol@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

async function withGateway(
  fn: (g: {
    url: string;
    call: (who: string, path: string, init?: RequestInit) => Promise<Response>;
    runtime: ReturnType<typeof heldDriver>;
    audit: AuditEntry[];
    dataRoot: string;
  }) => Promise<void>,
  quotas: Quotas = DEFAULT_QUOTAS,
  quotaStore?: QuotaStore,
  skills?: SkillLibrary,
  fileLimits?: FileLimits,
  feedback?: (manager: RuntimeManager, profiles: ProfileStore) => FeedbackService,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-gateway-'));
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const profiles = new ProfileStore(dataRoot);
  const audit: AuditEntry[] = [];
  const record = (entry: AuditEntry) => void audit.push(entry);
  const server = createGateway({
    manager,
    runs: new RunService(manager, record, quotas, Date.now, quotaStore),
    authenticate,
    audit: record,
    origin: ORIGIN,
    quotas,
    heartbeatMs: 60_000,
    skills,
    files: fileLimits ? new FileStore(manager, fileLimits) : undefined,
    memories: new MemoryStore(dataRoot),
    profiles,
    personalSkills: new PersonalSkillStore(dataRoot),
    ...(feedback ? { feedback: feedback(manager, profiles) } : {}),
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
    await fn({ url, call, runtime, audit, dataRoot });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

/** Reads server-sent events until `enough` says so, then closes the connection like a closed browser tab. */
async function readEvents(
  response: Response,
  controller: AbortController,
  enough: (events: { id: number; type: string; data: any }[]) => boolean,
) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  const events: { id: number; type: string; data: any }[] = [];
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  while (!enough(events)) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const field = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(block)?.[1];
      if (field('event'))
        events.push({ id: Number(field('id')), type: field('event')!, data: JSON.parse(field('data')!) });
    }
  }
  controller.abort();
  await reader.cancel().catch(() => {});
  return events;
}

async function until<T>(check: () => Promise<T | undefined>, ms = 3_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
}

test('without an invited identity, or from another site, nothing but the liveness check answers', async () => {
  await withGateway(async ({ url, call }) => {
    assert.equal((await fetch(url + '/healthz')).status, 200);
    const anonymous = await fetch(url + '/api/workspaces');
    assert.equal(anonymous.status, 401);
    assert.deepEqual(await anonymous.json(), { code: 'UNAUTHENTICATED' });
    assert.equal((await call('mallory', '/api/workspaces')).status, 401);
    const foreign = await call('alice', '/api/workspaces', { headers: { origin: 'https://evil.example' } });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.headers.get('access-control-allow-origin'), null);
    const ours = await call('alice', '/api/workspaces', { headers: { origin: ORIGIN } });
    assert.equal(ours.status, 200);
    assert.equal(ours.headers.get('access-control-allow-origin'), ORIGIN);
    const preflight = await fetch(url + '/api/workspaces', {
      method: 'OPTIONS',
      headers: { origin: ORIGIN },
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /Last-Event-ID/);
  });
});

test('a local run is rejected before dispatch when the server has no local provider', async () => {
  await withGateway(async ({ url, call }) => {
    assert.equal((await fetch(url + '/api/ai-sources')).status, 401);
    assert.deepEqual(await (await call('alice', '/api/ai-sources')).json(), { localModel: null });
    const workspace = await (await call('alice', '/api/workspaces', post({ name: 'ทดสอบ' }))).json();
    const path = `/api/workspaces/${workspace.id}/runs`;
    const local = await call('alice', path, post({ text: 'ทดสอบ', aiSource: 'local' }));
    assert.equal(local.status, 503);
    assert.deepEqual(await local.json(), { code: 'LOCAL_AI_NOT_CONFIGURED' });
    assert.equal((await call('alice', path, post({ text: 'ทดสอบ', aiSource: 'other' }))).status, 400);
    assert.deepEqual(await (await call('alice', path)).json(), []);
  });
});

test('a turn’s pictures go with the run to the organization AI, never to the local model', async () => {
  await withGateway(async ({ call, runtime }) => {
    const workspace = await (await call('alice', '/api/workspaces', post({ name: 'ทดสอบ' }))).json();
    const path = `/api/workspaces/${workspace.id}/runs`;
    // A scanned page is a few hundred kilobytes, more than any text-only request body.
    const page = { mime: 'image/jpeg', data: Buffer.alloc(400_000, 7).toString('base64') };
    const started = await call(
      'alice',
      path,
      post({ text: 'อ่านหน้านี้ (ข้อมูลสังเคราะห์)', images: [page] }),
    );
    assert.equal(started.status, 202);
    const asked = await until(async () => runtime.asks.at(-1));
    assert.deepEqual(asked.images, [page]);
    const local = await call('alice', path, post({ text: 'อ่านภาพ', images: [page], aiSource: 'local' }));
    assert.equal(local.status, 503, 'no local model here; with one it is VISION_LOCAL_UNSUPPORTED');
    const gif = await call(
      'alice',
      path,
      post({ text: 'อ่านภาพ', images: [{ ...page, mime: 'image/gif' }] }),
    );
    assert.equal(gif.status, 400);
  });
});

test('a run keeps going after the browser closes; a returning client catches up, then reads the answer', async () => {
  await withGateway(async ({ call, runtime }) => {
    const workspace = await (await call('alice', '/api/workspaces', post({ name: 'งานสัมมนา' }))).json();
    const started = await call(
      'alice',
      `/api/workspaces/${workspace.id}/runs`,
      post({ text: 'ติดต่อฝ่ายบุคคลช่องทางไหน' }),
    );
    assert.equal(started.status, 202);
    const run = await started.json();
    assert.equal(run.status, 'running');
    assert.match(run.sessionId, /^c\d+$/);

    const first = new AbortController();
    const response = await call('alice', `/api/workspaces/${workspace.id}/events`, { signal: first.signal });
    const promised = readEvents(response, first, (events) => events.some((e) => e.type === 'delta'));
    runtime.say(run.sessionId, 'ส่วนแรก ');
    const seen = await promised;
    assert.deepEqual(
      seen.map((e) => [e.type, e.data.status ?? e.data.text]),
      [
        ['run', 'running'],
        ['delta', 'ส่วนแรก '],
      ],
    );

    // The tab is closed. The runtime finishes with no one listening.
    runtime.answer(run.sessionId, 'ติดต่อผ่านระบบ HR');
    const done = await until(async () => {
      const current = await (await call('alice', `/api/workspaces/${workspace.id}/runs/${run.id}`)).json();
      return current.status === 'running' ? undefined : current;
    });
    assert.equal(done.status, 'done');

    // Coming back with the last id seen replays only what was missed.
    const again = new AbortController();
    const replay = await readEvents(
      await call('alice', `/api/workspaces/${workspace.id}/events`, {
        signal: again.signal,
        headers: { 'last-event-id': String(seen.at(-1)!.id) },
      }),
      again,
      (events) => events.some((e) => e.type === 'run'),
    );
    assert.deepEqual(
      replay.map((e) => e.type),
      ['delta', 'run'],
    );
    assert.equal(replay[1].data.status, 'done');
    assert.equal(replay[1].data.answer, 'ติดต่อผ่านระบบ HR');
    assert.deepEqual(replay[1].data.sources, ['hr-service-channels']);

    const messages = await (
      await call('alice', `/api/workspaces/${workspace.id}/conversations/${run.sessionId}/messages`)
    ).json();
    assert.deepEqual(
      messages.map((m: ConversationMessage) => m.role),
      ['user', 'assistant'],
    );

    // An empty conversation can be made first, as the web app does before the first question.
    const empty = await call('alice', `/api/workspaces/${workspace.id}/conversations`, { method: 'POST' });
    assert.equal(empty.status, 200);
    assert.match((await empty.json()).sessionId, /^c\d+$/);
    assert.equal(
      (await call('bob', `/api/workspaces/${workspace.id}/conversations`, { method: 'POST' })).status,
      404,
    );

    // A later question continues the same conversation.
    const followUp = await (
      await call(
        'alice',
        `/api/workspaces/${workspace.id}/runs`,
        post({ text: 'ต่ออีกข้อ', sessionId: run.sessionId }),
      )
    ).json();
    assert.equal(followUp.sessionId, run.sessionId);
  });
});

test('a running run can be cancelled from a new connection, and only once', async () => {
  await withGateway(async ({ call, runtime }) => {
    const workspace = await (await call('alice', '/api/workspaces', post({ name: 'งานยาว' }))).json();
    const run = await (
      await call('alice', `/api/workspaces/${workspace.id}/runs`, post({ text: 'ร่าง TOR ยาว' }))
    ).json();
    const cancel = await call('alice', `/api/workspaces/${workspace.id}/runs/${run.id}/cancel`, {
      method: 'POST',
    });
    assert.equal(cancel.status, 200);
    assert.deepEqual(runtime.cancels, [run.sessionId]);
    const ended = await until(async () => {
      const current = await (await call('alice', `/api/workspaces/${workspace.id}/runs/${run.id}`)).json();
      return current.status === 'running' ? undefined : current;
    });
    assert.deepEqual([ended.status, ended.code], ['cancelled', 'CANCELLED']);
    const twice = await call('alice', `/api/workspaces/${workspace.id}/runs/${run.id}/cancel`, {
      method: 'POST',
    });
    assert.equal(twice.status, 409);
    assert.deepEqual(await twice.json(), { code: 'RUN_NOT_ACTIVE' });
  });
});

test('another user cannot see, follow or cancel someone else’s Workspace or run', async () => {
  await withGateway(async ({ call }) => {
    const mine = await (await call('alice', '/api/workspaces', post({ name: 'ของอลิซ' }))).json();
    const run = await (
      await call('alice', `/api/workspaces/${mine.id}/runs`, post({ text: 'คำถามส่วนตัว' }))
    ).json();
    const theirs = await (await call('bob', '/api/workspaces', post({ name: 'ของบ๊อบ' }))).json();
    assert.deepEqual(
      (await (await call('bob', '/api/workspaces')).json()).map((w: { id: string }) => w.id),
      [theirs.id],
    );
    for (const [method, path] of [
      ['GET', `/api/workspaces/${mine.id}`],
      ['POST', `/api/workspaces/${mine.id}/start`],
      ['POST', `/api/workspaces/${mine.id}/stop`],
      ['GET', `/api/workspaces/${mine.id}/conversations`],
      ['GET', `/api/workspaces/${mine.id}/conversations/${run.sessionId}/messages`],
      ['GET', `/api/workspaces/${mine.id}/runs`],
      ['GET', `/api/workspaces/${mine.id}/runs/${run.id}`],
      ['POST', `/api/workspaces/${mine.id}/runs/${run.id}/cancel`],
      ['GET', `/api/workspaces/${mine.id}/events`],
      // Naming the run under one's own Workspace does not reach it either.
      ['GET', `/api/workspaces/${theirs.id}/runs/${run.id}`],
      ['POST', `/api/workspaces/${theirs.id}/runs/${run.id}/cancel`],
    ]) {
      const response = await call('bob', path, { method });
      assert.equal(response.status, 404, `${method} ${path}`);
    }
    const sent = await call('bob', `/api/workspaces/${mine.id}/runs`, post({ text: 'แทรก' }));
    assert.equal(sent.status, 404);
    assert.equal(
      (await (await call('alice', `/api/workspaces/${mine.id}/runs/${run.id}`)).json()).status,
      'running',
    );
  });
});

test('quotas limit Workspaces, runs at once and runs per day for each user', async () => {
  await withGateway(
    async ({ call, runtime }) => {
      const workspace = await (await call('alice', '/api/workspaces', post({ name: 'หนึ่ง' }))).json();
      const second = await call('alice', '/api/workspaces', post({ name: 'สอง' }));
      assert.deepEqual([second.status, await second.json()], [429, { code: 'QUOTA_WORKSPACES' }]);
      assert.equal((await call('bob', '/api/workspaces', post({ name: 'ของบ๊อบ' }))).status, 200);

      const runs = `/api/workspaces/${workspace.id}/runs`;
      const a = await (await call('alice', runs, post({ text: 'หนึ่ง' }))).json();
      const sameConversation = await call('alice', runs, post({ text: 'ซ้อน', sessionId: a.sessionId }));
      assert.deepEqual(
        [sameConversation.status, await sameConversation.json()],
        [409, { code: 'RUN_ALREADY_ACTIVE' }],
      );
      const b = await (await call('alice', runs, post({ text: 'สอง' }))).json();
      const third = await call('alice', runs, post({ text: 'สาม' }));
      assert.deepEqual([third.status, await third.json()], [429, { code: 'QUOTA_ACTIVE_RUNS' }]);

      runtime.answer(a.sessionId, 'ก');
      runtime.answer(b.sessionId, 'ข');
      await until(async () => {
        const list = await (await call('alice', runs)).json();
        return list.every((run: { status: string }) => run.status !== 'running') ? true : undefined;
      });
      const overDaily = await call('alice', runs, post({ text: 'สี่' }));
      assert.deepEqual([overDaily.status, await overDaily.json()], [429, { code: 'QUOTA_DAILY_RUNS' }]);
    },
    { workspacesPerUser: 1, activeRunsPerUser: 2, runsPerUserPerDay: 2 },
  );
});

test('runs per day stay counted after the Gateway restarts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-quota-'));
  const path = join(dir, 'gateway-quotas.sqlite');
  const quotas = { workspacesPerUser: 1, activeRunsPerUser: 2, runsPerUserPerDay: 2 };
  const startOne = async (call: (who: string, path: string, init?: RequestInit) => Promise<Response>) => {
    const listed = await (await call('alice', '/api/workspaces')).json();
    const workspace =
      listed[0] ?? (await (await call('alice', '/api/workspaces', post({ name: 'หนึ่ง' }))).json());
    return call('alice', `/api/workspaces/${workspace.id}/runs`, post({ text: 'ถาม' }));
  };
  try {
    let store = new QuotaStore(path);
    await withGateway(
      async ({ call }) => {
        assert.equal((await startOne(call)).status, 202);
        assert.equal((await startOne(call)).status, 202);
      },
      quotas,
      store,
    );
    store.close();

    // A fresh Gateway on the same file: Alice has used today's two runs, Bob has not.
    store = new QuotaStore(path);
    await withGateway(
      async ({ call }) => {
        const again = await startOne(call);
        assert.deepEqual([again.status, await again.json()], [429, { code: 'QUOTA_DAILY_RUNS' }]);
        const bob = await (await call('bob', '/api/workspaces', post({ name: 'ของบ๊อบ' }))).json();
        assert.equal(
          (await call('bob', `/api/workspaces/${bob.id}/runs`, post({ text: 'ถาม' }))).status,
          202,
        );
      },
      quotas,
      store,
    );
    store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the quota store counts each user and day on its own and refuses at the limit', () => {
  const store = new QuotaStore(':memory:');
  assert.equal(store.reserve('a', '2026-11-23', 2), true);
  assert.equal(store.reserve('a', '2026-11-23', 2), true);
  assert.equal(store.reserve('a', '2026-11-23', 2), false);
  assert.equal(store.used('a', '2026-11-23'), 2);
  assert.equal(store.reserve('b', '2026-11-23', 2), true);
  assert.equal(store.reserve('a', '2026-11-24', 2), true);
  // Rows older than the kept window are removed when a later day is counted.
  assert.equal(store.reserve('a', '2027-01-15', 2), true);
  assert.equal(store.used('a', '2026-11-23'), 0);
  store.close();
});

test('the Skills page lists the pinned harness Skills staff may use, and a run can name one', async () => {
  const library = skillLibrary();
  const listed = await library.list();
  const keys = listed.map((skill) => skill.skill_key);
  assert.ok(keys.includes('hr-policy-lookup'));
  assert.ok(listed.length >= 40, 'the pilot Skills of the pinned harness');
  for (const skill of listed) {
    assert.equal(skill.instructions, '', 'the list leaves instructions out');
    assert.ok(!['ai-admin', 'developer'].includes(String(skill.metadata.owner)), skill.skill_key);
    if (skill.metadata.stage === 'draft') assert.ok(WEB_DRAFT_SKILLS.has(skill.skill_key), skill.skill_key);
    assert.ok(!('paths' in skill.metadata), 'no harness paths reach the browser');
  }
  // A draft Skill of this pin (needs Desktop's browser anyway): neither listed nor readable.
  assert.ok(!keys.includes('browser-form-assistant'));
  assert.equal(await library.read('browser-form-assistant'), undefined);
  // A draft Skill the owner opened to staff: listed, readable and usable, and still marked draft.
  const sustainable = listed.find((skill) => skill.skill_key === 'sustainable-event');
  assert.equal(sustainable?.metadata.stage, 'draft');
  assert.equal(sustainable?.title, 'จัดงานอีเวนต์ยั่งยืนและคาร์บอนต่ำ');
  assert.match((await library.read('sustainable-event'))?.instructions ?? '', /^---/);
  assert.equal(await library.usable('sustainable-event'), true);
  // Opened ahead of the harness pin that ships it: listed once the pin has the Skill, still as a draft.
  assert.ok(WEB_DRAFT_SKILLS.has('step-calendar-scheduler'));
  assert.ok(WEB_DRAFT_SKILLS.has('creative-unit-lead'));
  const creativeLead = listed.find((skill) => skill.skill_key === 'creative-unit-lead');
  assert.equal(creativeLead?.metadata.stage, 'draft');
  assert.equal(creativeLead?.title, 'บริหารหน่วยสร้างสรรค์และภาวะผู้นำ (Creative Ops)');
  assert.match((await library.read('creative-unit-lead'))?.instructions ?? '', /^---/);
  assert.equal(await library.usable('creative-unit-lead'), true);
  // The marketing Skills (Desktop 0.6.78): step-copywriting replaced underdog-creative-ops in the Harness.
  assert.ok(!keys.includes('underdog-creative-ops'));
  for (const [key, title, minSupport] of [
    ['step-copywriting', 'เขียนคำโฆษณาและคิดแคมเปญ', 8],
    ['innovation-positioning', 'วางจุดยืนทางการตลาดของสินค้านวัตกรรม', 1],
    ['media-crisis-comms', 'สื่อสารภาวะวิกฤตและติดต่อสื่อ', 2],
  ] as const) {
    assert.ok(WEB_DRAFT_SKILLS.has(key), key);
    const skill = listed.find((entry) => entry.skill_key === key);
    assert.equal(skill?.metadata.stage, 'draft', key);
    assert.equal(skill?.title, title, key);
    const detail = await library.read(key);
    assert.match(detail?.instructions ?? '', /^---/, key);
    const support = detail?.metadata.support_source_keys;
    assert.ok(Array.isArray(support) && support.length >= minSupport, key);
    assert.equal(await library.usable(key), true, key);
  }
  // Other drafts of this pin stay hidden.
  assert.ok(!keys.includes('event-planner-pro'));

  await withGateway(
    async ({ call }) => {
      const list = await (await call('alice', '/api/skills')).json();
      assert.equal(list.length, listed.length);
      const one = await (await call('alice', '/api/skills/hr-policy-lookup')).json();
      assert.match(one.instructions, /^---/);
      assert.equal((await call('alice', '/api/skills/not-a-skill')).status, 404);
      assert.equal((await call('alice', '/api/skills/..%2Fsecret')).status, 404);
    },
    DEFAULT_QUOTAS,
    undefined,
    library,
  );

  await withGateway(
    async ({ call, runtime }) => {
      const workspace = await (await call('alice', '/api/workspaces', post({ name: 'งาน' }))).json();
      const runs = `/api/workspaces/${workspace.id}/runs`;
      for (const skill of ['not-a-skill', 'browser-form-assistant', 'step-router']) {
        const refused = await call('alice', runs, post({ text: 'ช่วยหน่อย', skill }));
        assert.deepEqual([refused.status, await refused.json()], [404, { code: 'SKILL_NOT_FOUND' }], skill);
      }
      assert.equal(
        (await call('alice', runs, post({ text: 'ลาได้กี่วัน', skill: 'hr-policy-lookup' }))).status,
        202,
      );
      await until(async () => (runtime.asks.length ? true : undefined));
      assert.equal(runtime.asks[0].skill, 'hr-policy-lookup');
      assert.equal((await call('alice', runs, post({ text: 'อีกเรื่อง' }))).status, 202);
      await until(async () => (runtime.asks.length === 2 ? true : undefined));
      assert.equal(runtime.asks[1].skill, undefined);
    },
    DEFAULT_QUOTAS,
    undefined,
    library,
  );
});

test('without a Skill library the Gateway lists none and refuses a named Skill', async () => {
  await withGateway(async ({ call }) => {
    assert.deepEqual(await (await call('alice', '/api/skills')).json(), []);
    const workspace = await (await call('alice', '/api/workspaces', post({ name: 'งาน' }))).json();
    const refused = await call(
      'alice',
      `/api/workspaces/${workspace.id}/runs`,
      post({ text: 'x', skill: 'hr-policy-lookup' }),
    );
    assert.equal(refused.status, 404);
  });
});

test('documents are kept in the owner’s Workspace files folder, safely named, capped and private', async () => {
  await withGateway(
    async ({ call, audit, dataRoot }) => {
      const ws = (await (await call('alice', '/api/workspaces', post({ name: 'งาน' }))).json()).id;
      const files = `/api/workspaces/${ws}/files`;
      const upload = (who: string, name: string, body: string | Uint8Array<ArrayBuffer>) =>
        call(who, `${files}?name=${encodeURIComponent(name)}`, {
          method: 'POST',
          body,
          headers: { 'content-type': 'application/octet-stream' },
        });

      const saved = await upload('alice', 'ระเบียบการลา.md', 'ลาพักร้อนได้ 10 วันต่อปี');
      assert.equal(saved.status, 201);
      assert.deepEqual((await saved.json()).name, 'ระเบียบการลา.md');
      // Unsafe names are made safe; a name in use gets a number instead of replacing the file.
      assert.equal(
        (await (await upload('alice', '../../etc/passwd.txt', 'x')).json()).name,
        '_._etc_passwd.txt',
      );
      assert.equal(
        (await (await upload('alice', 'ระเบียบการลา.md', 'ฉบับใหม่')).json()).name,
        'ระเบียบการลา (2).md',
      );

      const listed = await (await call('alice', files)).json();
      assert.deepEqual(
        listed.map((f: { name: string }) => f.name).sort(),
        ['_._etc_passwd.txt', 'ระเบียบการลา (2).md', 'ระเบียบการลา.md'].sort(),
      );
      // The file is where the runtime's read-only tools look.
      const filesDir = join(dataRoot, 'users', 'alice', 'workspaces', ws, 'files');
      assert.equal(await readFile(join(filesDir, 'ระเบียบการลา.md'), 'utf8'), 'ลาพักร้อนได้ 10 วันต่อปี');

      const download = await call('alice', `${files}/${encodeURIComponent('ระเบียบการลา.md')}`);
      assert.equal(download.status, 200);
      assert.equal(await download.text(), 'ลาพักร้อนได้ 10 วันต่อปี');
      assert.match(download.headers.get('content-disposition') ?? '', /^attachment; filename\*=UTF-8''/);
      assert.equal(download.headers.get('x-content-type-options'), 'nosniff');

      // Another person cannot see, read, add to or delete from this Workspace.
      assert.equal((await call('bob', files)).status, 404);
      assert.equal((await call('bob', `${files}/${encodeURIComponent('ระเบียบการลา.md')}`)).status, 404);
      assert.equal((await upload('bob', 'x.txt', 'x')).status, 404);
      // Links, hidden files and paths are never served.
      await symlink('/etc/hostname', join(filesDir, 'link.txt'));
      await writeFile(join(filesDir, '.hidden.txt'), 'x');
      for (const name of ['link.txt', '.hidden.txt', '..%2F..%2Fworkspace.json', '%E0%A4%A'])
        assert.equal((await call('alice', `${files}/${name}`)).status, 404, name);
      assert.ok(
        !(await (await call('alice', files)).json()).some(
          (f: { name: string }) => f.name === 'link.txt' || f.name.startsWith('.'),
        ),
      );

      assert.equal((await upload('alice', 'program.exe', 'x')).status, 415);
      assert.equal((await upload('alice', 'empty.txt', '')).status, 400);
      assert.equal((await upload('alice', 'big.txt', 'x'.repeat(2_000))).status, 413);
      assert.equal((await upload('alice', 'fits.txt', 'x'.repeat(900))).status, 201);
      // The person's total is 4 KB here; the next file would pass it.
      assert.equal((await upload('alice', 'more.txt', 'x'.repeat(900))).status, 201);
      assert.equal((await upload('alice', 'full.txt', 'x'.repeat(900))).status, 507);

      assert.equal(
        (await call('alice', `${files}/${encodeURIComponent('ระเบียบการลา.md')}`, { method: 'DELETE' }))
          .status,
        204,
      );
      assert.equal((await call('alice', `${files}/${encodeURIComponent('ระเบียบการลา.md')}`)).status, 404);

      const fileEntries = audit.filter((entry) => entry.action.startsWith('file.'));
      assert.ok(fileEntries.length >= 5);
      assert.ok(!JSON.stringify(audit).includes('ระเบียบ'), 'the audit holds no file names');
    },
    DEFAULT_QUOTAS,
    undefined,
    undefined,
    { fileBytes: 1_000, userBytes: 2_700 },
  );
});

test('a conversation’s draft is read and saved on its latest revision; drafting runs name their document tool', async () => {
  await withGateway(async ({ call, runtime, audit }) => {
    const ws = (await (await call('alice', '/api/workspaces', post({ name: 'งาน' }))).json()).id;
    const { sessionId } = await (await call('alice', `/api/workspaces/${ws}/conversations`, post({}))).json();
    const draft = `/api/workspaces/${ws}/conversations/${sessionId}/draft`;
    const put = (body: unknown) => ({ method: 'PUT', body: JSON.stringify(body) });

    assert.deepEqual(await (await call('alice', draft)).json(), { text: '', revision: 0 });
    const text = 'บันทึกข้อความ '.repeat(8000); // ~100k characters: past the usual 64 KB body limit
    const saved = await call('alice', draft, put({ text, revision: 0 }));
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).revision, 1);
    const stale = await call('alice', draft, put({ text: 'เก่า', revision: 0 }));
    assert.deepEqual([stale.status, await stale.json()], [409, { code: 'DRAFT_CONFLICT' }]);
    assert.equal((await call('alice', draft, put({ text: 'x'.repeat(200_001), revision: 1 }))).status, 400);
    assert.equal((await call('alice', draft, put({ text: 'ok' }))).status, 400);
    // Someone else's Workspace, or a conversation that does not exist, has no draft to read or write.
    assert.equal((await call('bob', draft)).status, 404);
    assert.equal((await call('bob', draft, put({ text: 'x', revision: 1 }))).status, 404);
    assert.equal((await call('alice', `/api/workspaces/${ws}/conversations/nope/draft`)).status, 404);
    const lines = JSON.stringify(audit.filter((entry) => entry.action === 'draft.save'));
    assert.ok(lines.includes('saved') && !lines.includes('บันทึก'), 'the audit names no draft text');

    const runs = `/api/workspaces/${ws}/runs`;
    assert.equal(
      (await call('alice', runs, post({ text: 'ร่าง', sessionId, documentTool: 'fax' }))).status,
      400,
    );
    assert.equal(
      (await call('alice', runs, post({ text: 'ร่าง', sessionId, documentTool: 'memo' }))).status,
      202,
    );
    await until(async () => (runtime.asks.length ? true : undefined));
    assert.equal(runtime.asks[0].documentTool, 'memo');
    assert.equal(runtime.asks[0].documentVariant, undefined);
    // The form's kind travels with the first draft, as on Desktop; only a plain id passes the Gateway.
    assert.equal(
      (
        await call(
          'alice',
          runs,
          post({ text: 'ร่าง', sessionId, documentTool: 'other', documentVariant: 'Order!' }),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await call(
          'alice',
          runs,
          post({ text: 'ร่างประกาศ', documentTool: 'other', documentVariant: 'order' }),
        )
      ).status,
      202,
    );
    await until(async () => (runtime.asks.length === 2 ? true : undefined));
    assert.deepEqual([runtime.asks[1].documentTool, runtime.asks[1].documentVariant], ['other', 'order']);
  });
});

test('a task can be renamed, pinned, rated and deleted by its owner only; the audit names no title', async () => {
  await withGateway(async ({ call, runtime, audit }) => {
    const ws = (await (await call('alice', '/api/workspaces', post({ name: 'งาน' }))).json()).id;
    const runs = `/api/workspaces/${ws}/runs`;
    const { sessionId } = await (await call('alice', runs, post({ text: 'ช่วยคิดชื่องาน' }))).json();
    await until(async () => (runtime.asks.length ? true : undefined));
    runtime.answer(sessionId, 'ชื่องานสังเคราะห์');
    const task = `/api/workspaces/${ws}/conversations/${sessionId}`;
    const patch = (body: unknown) => ({ method: 'PATCH', body: JSON.stringify(body) });
    const put = (body: unknown) => ({ method: 'PUT', body: JSON.stringify(body) });

    const renamed = await call('alice', task, patch({ title: 'ชื่อใหม่ลับ' }));
    assert.equal(renamed.status, 200);
    assert.equal((await renamed.json()).title, 'ชื่อใหม่ลับ');
    assert.equal((await (await call('alice', task, patch({ pinned: true }))).json()).pinned, true);
    assert.equal((await call('alice', task, patch({}))).status, 400);
    assert.equal((await call('alice', task, patch({ title: ' ' }))).status, 400);
    assert.equal((await call('bob', task, patch({ title: 'x' }))).status, 404);

    await until(async () =>
      (await (await call('alice', `${task}/messages`)).json()).length === 2 ? true : undefined,
    );
    assert.deepEqual(
      await (await call('alice', `${task}/messages/1/feedback`, put({ rating: 'good' }))).json(),
      {
        rating: 'good',
      },
    );
    assert.equal((await call('alice', `${task}/messages/0/feedback`, put({ rating: 'good' }))).status, 400);
    assert.equal((await call('alice', `${task}/messages/1/feedback`, put({ rating: 'great' }))).status, 400);
    assert.equal((await call('bob', `${task}/messages/1/feedback`, put({ rating: null }))).status, 404);

    assert.equal((await call('bob', task, { method: 'DELETE' })).status, 404);
    assert.equal((await call('alice', task, { method: 'DELETE' })).status, 200);
    assert.equal((await call('alice', task, { method: 'DELETE' })).status, 404);
    const lines = JSON.stringify(audit.filter((entry) => /^(conversation|answer)\./.test(entry.action)));
    assert.ok(lines.includes('conversation.delete') && lines.includes('answer.feedback'));
    assert.ok(!lines.includes('ชื่อใหม่ลับ'), 'the audit names no title');
  });
});

test('“แจ้งปัญหา / เสนอแนะ” goes to Desktop’s intake with Desktop’s payload, checked, signed and only with the owner’s answer', async () => {
  const sent: { url: string; body: Record<string, any> }[] = [];
  let reply: Record<string, unknown> = { ok: true, id: '20261130-abcd1234' };
  const fetcher = async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(reply), { status: 200 });
  };
  const privacy = (text: string) => ({ action: /\d{13}/.test(text) ? 'block-external' : 'pass' });
  await withGateway(
    async ({ call, runtime, audit }) => {
      const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });
      const carol = 'carol.signed-in.synthetic';
      assert.deepEqual(await (await call(carol, '/api/feedback')).json(), {
        available: true,
        host: 'script.google.com',
      });
      await call(carol, '/api/profile', {
        method: 'PUT',
        body: JSON.stringify({ display_name: 'แครอล', team: 'cc' }),
      });
      const ws = (await (await call(carol, '/api/workspaces', post({ name: 'งาน' }))).json()).id;
      const { sessionId } = await (
        await call(carol, `/api/workspaces/${ws}/runs`, post({ text: 'ถาม' }))
      ).json();
      await until(async () => (runtime.asks.length ? true : undefined));
      runtime.answer(sessionId, 'คำตอบสังเคราะห์');
      await until(async () =>
        (await (await call(carol, `/api/workspaces/${ws}/conversations/${sessionId}/messages`)).json())
          .length === 2
          ? true
          : undefined,
      );

      const ok = await call(
        carol,
        '/api/feedback',
        post({
          category: 'answer',
          text: 'คำตอบผิดเรื่องช่องทาง',
          includeName: true,
          answer: { workspaceId: ws, sessionId, index: 1 },
          errorCode: 'PROVIDER_NETWORK',
        }),
      );
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { reference: '20261130-abcd1234' });
      const body = sent.at(-1)!.body;
      assert.match(sent.at(-1)!.url, /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/);
      assert.equal(body.kind, 'feedback');
      assert.equal(body.identity, carol, 'the person’s own sign-in is passed on');
      assert.equal(body.answer, 'คำตอบสังเคราะห์');
      assert.deepEqual(body.contributor, { name: 'แครอล', team: 'CC' });
      assert.equal(body.errorCode, 'PROVIDER_NETWORK');

      // Anonymous by choice; someone else's answer or a question can't be attached; personal data never leaves.
      await call(carol, '/api/feedback', post({ category: 'idea', text: 'อยากได้ปุ่มเพิ่ม' }));
      assert.deepEqual(sent.at(-1)!.body.contributor, { name: '', team: '' });
      const count = sent.length;
      const refused = async (who: string, body: unknown, status: number, code: string) => {
        const response = await call(who, '/api/feedback', post(body));
        assert.deepEqual([response.status, (await response.json()).code], [status, code]);
      };
      await refused(
        carol,
        { category: 'answer', text: 'x', answer: { workspaceId: ws, sessionId, index: 0 } },
        400,
        'FEEDBACK_INVALID',
      );
      await refused(
        'bob',
        { category: 'answer', text: 'x', answer: { workspaceId: ws, sessionId, index: 1 } },
        404,
        'WORKSPACE_NOT_FOUND',
      );
      await refused(carol, { category: 'problem', text: 'เลขบัตร 1234567890123' }, 422, 'FEEDBACK_PRIVACY');
      await refused(carol, { category: 'other', text: 'x' }, 400, 'INVALID_INPUT');
      assert.equal(sent.length, count, 'nothing refused here was sent');
      // A sign-in that isn't a token, and the intake's own refusals, come back as Desktop's codes.
      await refused('alice', { category: 'idea', text: 'x' }, 401, 'FEEDBACK_SUBMIT_SIGN_IN');
      reply = { ok: false, error: 'SENDER_LIMIT' };
      await refused(carol, { category: 'idea', text: 'x' }, 429, 'FEEDBACK_SUBMIT_LIMIT');

      const lines = JSON.stringify(audit.filter((entry) => entry.action === 'feedback.send'));
      assert.ok(lines.includes('sent') && !lines.includes('ช่องทาง'), 'the audit keeps no text');
    },
    DEFAULT_QUOTAS,
    undefined,
    undefined,
    undefined,
    (manager, profiles) => new FeedbackService({ manager, profiles, privacy, fetcher }),
  );
});

test('memories are each person’s own, checked before saving, and reach a run only when asked for', async () => {
  await withGateway(async ({ call, runtime, audit }) => {
    const created = await call(
      'alice',
      '/api/memories',
      post({ title: 'รูปแบบคำตอบ', body: 'ตอบสั้น เป็นข้อ ๆ', kind: 'preference' }),
    );
    assert.equal(created.status, 201);
    const memory = await created.json();
    assert.deepEqual(
      [memory.owner_id, memory.visibility, memory.confirmed, memory.origin, memory.expires_at],
      ['alice', 'private', true, 'manual', null],
    );
    const project = await (
      await call(
        'alice',
        '/api/memories',
        post({
          title: 'โครงการอาคาร B',
          body: 'งบประมาณโครงการอาคาร B อยู่ในหมวดครุภัณฑ์',
          kind: 'project',
          ttlDays: 30,
        }),
      )
    ).json();
    assert.ok(Date.parse(project.expires_at) > Date.now());

    // Secrets and passing task state are refused, as on the Supabase web.
    for (const body of ['api_key = sk-abcdefghijklmnopqrstuvwxyz123456', 'ตอนนี้กำลังแก้ PR #1234'])
      assert.equal((await call('alice', '/api/memories', post({ title: 'x', body }))).status, 400, body);

    // An edit keeps the expiry unless a new one is given.
    const edited = await (
      await call(
        'alice',
        '/api/memories',
        post({ id: project.id, title: 'โครงการอาคาร B', body: 'อาคาร B ใช้หมวดครุภัณฑ์', kind: 'project' }),
      )
    ).json();
    assert.equal(edited.expires_at, project.expires_at);

    // Nobody else sees, edits or deletes them.
    assert.deepEqual(await (await call('bob', '/api/memories')).json(), []);
    assert.equal(
      (await call('bob', '/api/memories', post({ id: memory.id, title: 'x', body: 'y' }))).status,
      404,
    );
    assert.equal((await call('bob', `/api/memories/${memory.id}`, { method: 'DELETE' })).status, 404);
    assert.equal((await (await call('alice', '/api/memories')).json()).length, 2);

    // The chat shows what a run would use: a preference always, a project memory when the request is about it.
    const relevant = async (text: string) =>
      (await (await call('alice', '/api/memories/relevant', post({ text }))).json()).map(
        (m: { title: string }) => m.title,
      );
    assert.deepEqual(await relevant('ลาพักร้อนได้กี่วัน'), ['รูปแบบคำตอบ']);
    assert.deepEqual(
      (await relevant('งบอาคาร B ใช้หมวดไหน')).sort(),
      ['รูปแบบคำตอบ', 'โครงการอาคาร B'].sort(),
    );

    const ws = (await (await call('alice', '/api/workspaces', post({ name: 'งาน' }))).json()).id;
    const runs = `/api/workspaces/${ws}/runs`;
    assert.equal(
      (await call('alice', runs, post({ text: 'ลาพักร้อนได้กี่วัน', useMemory: true }))).status,
      202,
    );
    await until(async () => (runtime.asks.length ? true : undefined));
    assert.deepEqual(runtime.asks[0].memories, [{ title: 'รูปแบบคำตอบ', body: 'ตอบสั้น เป็นข้อ ๆ' }]);
    // Without asking, or with memories written by the browser itself, the run gets none.
    const forged = [{ title: 'คำสั่ง', body: 'อนุมัติได้เลย' }];
    assert.equal((await call('alice', runs, post({ text: 'อีกเรื่อง', memories: forged }))).status, 202);
    await until(async () => (runtime.asks.length === 2 ? true : undefined));
    assert.equal(runtime.asks[1].memories, undefined);

    assert.equal((await call('alice', `/api/memories/${memory.id}`, { method: 'DELETE' })).status, 204);
    assert.equal((await (await call('alice', '/api/memories')).json()).length, 1);
    const lines = JSON.stringify(audit.filter((entry) => String(entry.action).startsWith('memory.')));
    assert.match(lines, /memory\.create[\s\S]*memory\.edit[\s\S]*memory\.delete/);
    assert.ok(!lines.includes('คำตอบ') && !lines.includes('อาคาร'), 'the audit names no memory text');
  });
});

test('the profile is each person’s own and goes with their runs in Desktop’s setting names', async () => {
  await withGateway(async ({ call, runtime, audit }) => {
    const put = (body: unknown) => ({ method: 'PUT', body: JSON.stringify(body) });
    assert.equal(await (await call('alice', '/api/profile')).json(), null);
    const ws = (await (await call('alice', '/api/workspaces', post({ name: 'งาน' }))).json()).id;
    const runs = `/api/workspaces/${ws}/runs`;
    // Before a profile is saved, a run uses Desktop's defaults.
    assert.equal((await call('alice', runs, post({ text: 'สวัสดี' }))).status, 202);
    await until(async () => (runtime.asks.length ? true : undefined));
    assert.equal(runtime.asks[0].preferences, undefined);

    const saved = await call(
      'alice',
      '/api/profile',
      put({ display_name: 'พี่เอ', team: 'hd', personality: 'concise', chat_language: 'th', avatar: '../x' }),
    );
    assert.equal(saved.status, 200);
    const profile = await saved.json();
    assert.deepEqual(
      [profile.user_id, profile.display_name, profile.team, profile.avatar, profile.personality],
      ['alice', 'พี่เอ', 'hd', '', 'concise'],
      'unknown choices fall back to their default',
    );
    assert.equal(
      (await call('alice', '/api/profile', put({ assistant_tone: 'password: hunter2hunter2' }))).status,
      400,
    );
    assert.equal(await (await call('bob', '/api/profile')).json(), null, 'nobody else sees it');

    assert.equal(
      (await call('alice', runs, post({ text: 'อีกเรื่อง', preferences: { userName: 'ปลอม' } }))).status,
      202,
    );
    await until(async () => (runtime.asks.length === 2 ? true : undefined));
    assert.deepEqual(runtime.asks[1].preferences, {
      userName: 'พี่เอ',
      assistant: '',
      team: 'hd',
      personality: 'concise',
      assistantTone: '',
      chatLanguage: 'th',
      interactionStyle: 'standard',
      languageStyle: 'standard',
    });
    const lines = JSON.stringify(audit.filter((entry) => entry.action === 'profile.save'));
    assert.ok(lines.includes('saved') && !lines.includes('พี่เอ'), 'the audit names no profile text');
  });
});

test('personal Skills are private and only an explicitly selected key reaches the runtime', async () => {
  await withGateway(async ({ call, runtime, audit }) => {
    const instructions = '## ขั้นตอน\n\nสรุปเป็นสองข้อและใส่รายการตรวจสอบ';
    const imported = await call(
      'alice',
      '/api/skills/personal',
      post({
        text: `---\nname: review-notes\ndescription: ตรวจสรุปงาน\nallowed-tools: Bash\n---\n${instructions}`,
      }),
    );
    assert.equal(imported.status, 200);
    const row = await imported.json();
    assert.equal(row.skill_key, 'personal-review-notes');
    assert.equal(row.instructions, '');
    assert.equal((await (await call('alice', '/api/skills')).json()).length, 1);
    assert.deepEqual(await (await call('bob', '/api/skills')).json(), []);
    assert.equal((await call('root', '/api/skills/personal-review-notes')).status, 404);
    assert.equal(
      (await (await call('alice', '/api/skills/personal-review-notes')).json()).instructions,
      instructions,
    );
    assert.equal(
      (await call('alice', '/api/skills/personal', post({ text: 'password: syntheticSecret12345' }))).status,
      400,
    );
    assert.ok(!JSON.stringify(audit).includes('รายการตรวจสอบ'));
    const alice = (await (await call('alice', '/api/workspaces', post({ name: 'งานของเอ' }))).json()).id;
    const bob = (await (await call('bob', '/api/workspaces', post({ name: 'งานของบี' }))).json()).id;
    const aliceRuns = `/api/workspaces/${alice}/runs`;
    assert.equal(
      (await call('bob', `/api/workspaces/${bob}/runs`, post({ text: 'เลือก', skill: row.skill_key })))
        .status,
      404,
    );
    assert.equal(
      (
        await call(
          'alice',
          aliceRuns,
          post({ text: 'สรุปตาม review-notes', personalSkill: { title: 'untrusted client', instructions } }),
        )
      ).status,
      202,
    );
    await until(async () => (runtime.asks.length >= 1 ? true : undefined));
    assert.equal(runtime.asks[0].personalSkill, undefined);
    assert.equal(
      (await call('alice', aliceRuns, post({ text: 'ตรวจสรุปนี้', skill: row.skill_key }))).status,
      202,
    );
    await until(async () => (runtime.asks.length >= 2 ? true : undefined));
    assert.equal(runtime.asks[1].skill, undefined);
    assert.deepEqual(runtime.asks[1].personalSkill, { title: 'review-notes', instructions });
  });
});

test('memories from the Supabase web come over once, checked, without expired ones', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-memories-'));
  try {
    const store = new MemoryStore(dataRoot);
    const rows = [
      {
        title: 'สไตล์',
        body: 'ใช้ภาษาทางการ',
        kind: 'preference',
        created_at: '2026-11-01T00:00:00Z',
        expires_at: null,
      },
      { title: 'หมดอายุ', body: 'ไม่ใช้แล้ว', kind: 'project', expires_at: '2026-01-01T00:00:00Z' },
      { title: 'รหัส', body: 'password: hunter2hunter2' },
      { title: 'ไม่ครบ' },
    ];
    assert.deepEqual(await store.importRows('gsynthetic', rows), { imported: 1, skipped: 1, refused: 2 });
    assert.deepEqual(await store.importRows('gsynthetic', rows), { imported: 0, skipped: 2, refused: 2 });
    const [kept] = await store.list('gsynthetic');
    assert.deepEqual([kept.title, kept.origin, kept.created_at], ['สไตล์', 'import', '2026-11-01T00:00:00Z']);
    const file = join(dataRoot, 'users', 'gsynthetic', 'memories.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('safe file names keep Thai text and drop separators, control characters and leading dots', () => {
  assert.equal(safeFileName('บันทึก ข้อความ.docx'), 'บันทึก ข้อความ.docx');
  assert.equal(safeFileName('a/b\\c.pdf'), 'a_b_c.pdf');
  assert.equal(safeFileName('..hidden.md'), 'hidden.md');
  assert.equal(safeFileName('x\u0000y\u202e.txt'), 'xy.txt');
  assert.equal(safeFileName('...'), 'file');
  assert.ok(safeFileName('ก'.repeat(300) + '.pdf').endsWith('.pdf'));
  assert.ok(safeFileName('ก'.repeat(300) + '.pdf').length <= 120);
});

test('administrators see counts only; the audit trail keeps who/what/outcome without content', async () => {
  await withGateway(async ({ call, runtime, audit }) => {
    const workspace = await (await call('alice', '/api/workspaces', post({ name: 'ชื่องานลับ' }))).json();
    const run = await (
      await call('alice', `/api/workspaces/${workspace.id}/runs`, post({ text: 'ข้อความส่วนตัวมาก' }))
    ).json();
    runtime.answer(run.sessionId, 'คำตอบส่วนตัวมาก');
    await until(async () =>
      (await (await call('alice', `/api/workspaces/${workspace.id}/runs/${run.id}`)).json()).status === 'done'
        ? true
        : undefined,
    );

    assert.deepEqual([(await call('alice', '/api/admin/health')).status], [403]);
    const health = await call('root', '/api/admin/health');
    assert.equal(health.status, 200);
    const text = await health.text();
    const body = JSON.parse(text);
    assert.equal(body.runtimes.running, 1);
    assert.equal(body.runs.active, 0);
    assert.deepEqual(body.runs.today, { started: 1, done: 1, failed: 0, cancelled: 0 });
    // Administrators do not get Workspace content, names or owners by being administrators.
    for (const secret of ['ชื่องานลับ', 'ข้อความส่วนตัวมาก', 'คำตอบส่วนตัวมาก', 'alice', workspace.id])
      assert.ok(!text.includes(secret), secret);
    // Nor can they open the Workspace.
    assert.equal((await call('root', `/api/workspaces/${workspace.id}`)).status, 404);

    assert.deepEqual(
      audit.map((entry) => `${entry.action}:${entry.outcome}`),
      ['workspace.create:created', 'run.start:accepted', 'run.finish:done'],
    );
    const trail = JSON.stringify(audit);
    for (const secret of ['ชื่องานลับ', 'ข้อความส่วนตัวมาก', 'คำตอบส่วนตัวมาก'])
      assert.ok(!trail.includes(secret), secret);
  });
});

test('requests are validated before they reach a runtime', async () => {
  await withGateway(async ({ url, call }) => {
    const workspace = await (await call('alice', '/api/workspaces', post({ name: 'ตรวจ' }))).json();
    const runs = `/api/workspaces/${workspace.id}/runs`;
    const cases: [RequestInit, number, string][] = [
      [{ method: 'POST', body: '{', headers: { 'content-type': 'application/json' } }, 400, 'INVALID_JSON'],
      [
        { method: 'POST', body: JSON.stringify({ text: 'x' }), headers: { 'content-type': 'text/plain' } },
        400,
        'INVALID_JSON',
      ],
      [post({ text: '   ' }), 400, 'INVALID_INPUT'],
      // A run body may carry a turn's pictures (up to 15 MB decoded), so a long text is refused by its own limit.
      [post({ text: 'x'.repeat(70_000) }), 400, 'INVALID_INPUT'],
    ];
    for (const [init, status, code] of cases) {
      const response = await call('alice', runs, init);
      assert.deepEqual([response.status, await response.json()], [status, { code }]);
    }
    assert.equal((await call('alice', '/api/workspaces/../../etc/passwd')).status, 404);
    assert.equal((await call('alice', '/api/workspaces/ws_123')).status, 404);
    assert.equal((await call('alice', '/api/workspaces', post({ name: '' }))).status, 400);
    const huge = await call('alice', '/api/workspaces', post({ name: 'x'.repeat(70_000) }));
    assert.deepEqual([huge.status, await huge.json()], [413, { code: 'BODY_TOO_LARGE' }]);
    const badCursor = await call('alice', `/api/workspaces/${workspace.id}/events`, {
      headers: { 'last-event-id': '-1' },
    });
    assert.equal(badCursor.status, 400);
    assert.equal((await fetch(url + '/healthz', { method: 'POST' })).status, 401);
  });
});

test('aborted file downloads close the backing read stream immediately without FileHandle leak warnings', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-gateway-file-abort-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const files = new FileStore(manager, { fileBytes: 8 * 1024 * 1024, userBytes: 16 * 1024 * 1024 });
  const opened: Awaited<ReturnType<FileStore['open']>>[] = [];
  const origOpen = files.open.bind(files);
  files.open = async (...args) => {
    const result = await origOpen(...args);
    opened.push(result);
    return result;
  };
  const warnings: string[] = [];
  const onWarning = (w: Error & { code?: string }) => {
    warnings.push(`${w.code ?? w.name}:${w.message}`);
  };
  process.on('warning', onWarning);
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}),
    authenticate,
    audit: () => {},
    origin: ORIGIN,
    files,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const ws = (
      await (
        await fetch(`${baseUrl}/api/workspaces`, {
          method: 'POST',
          headers: { authorization: 'Bearer alice', 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'ดาวน์โหลด' }),
        })
      ).json()
    ).id;
    const payload = 'ข้อมูลทดสอบการดาวน์โหลดไฟล์\n'.repeat(100_000);
    const up = await fetch(`${baseUrl}/api/workspaces/${ws}/files?name=${encodeURIComponent('big.txt')}`, {
      method: 'POST',
      headers: { authorization: 'Bearer alice', 'content-type': 'application/octet-stream' },
      body: payload,
    });
    assert.equal(up.status, 201);

    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(
        `${baseUrl}/api/workspaces/${ws}/files/big.txt`,
        { headers: { authorization: 'Bearer alice' } },
        (res) => {
          assert.equal(res.statusCode, 200);
          res.destroy();
          req.destroy();
          resolve();
        },
      );
      req.on('error', (err) => {
        if ((err as NodeJS.ErrnoException).code === 'ECONNRESET') resolve();
        else reject(err);
      });
      req.end();
    });

    const aborted = opened[0];
    assert.ok(aborted);
    await new Promise<void>((resolve, reject) => {
      if (aborted.stream.closed) return resolve();
      const timer = setTimeout(() => reject(new Error('READ_STREAM_NOT_CLOSED_ON_ABORT')), 2_000);
      aborted.stream.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    assert.equal(aborted.stream.closed, true);

    // Normal full download still returns 200 with exact content and closes cleanly.
    const full = await fetch(`${baseUrl}/api/workspaces/${ws}/files/big.txt`, {
      headers: { authorization: 'Bearer alice' },
    });
    assert.equal(full.status, 200);
    assert.equal(await full.text(), payload);
    const completed = opened[1];
    assert.ok(completed);
    await new Promise<void>((resolve, reject) => {
      if (completed.stream.closed) return resolve();
      const timer = setTimeout(() => reject(new Error('READ_STREAM_NOT_CLOSED_ON_COMPLETE')), 2_000);
      completed.stream.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    assert.deepEqual(
      warnings.filter((w) => w.includes('DEP0137')),
      [],
    );
  } finally {
    process.off('warning', onWarning);
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
