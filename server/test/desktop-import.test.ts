// "ย้ายข้อมูลจาก STeP Desktop": the file Desktop saves brings a person's chats and memories into their own Cloud
// Workspace. Real Workspace runtimes, a loopback AI endpoint and synthetic people and text.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { MemoryStore } from '../src/gateway/memories.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { processDriver } from '../src/workspace/process-driver.ts';

const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'u_alice', email: 'alice@step.example', admin: false },
  bob: { userId: 'u_bob', email: 'bob@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

const CHAT = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'ชื่องานสัมมนา (ข้อมูลสังเคราะห์)',
  pinned: true,
  updatedAt: '2026-12-01T03:00:00.000Z',
  messages: [
    { role: 'user', text: 'ช่วยคิดชื่องานสัมมนาเรื่องกล้วยไม้', at: '2026-12-01T02:59:00.000Z' },
    {
      role: 'assistant',
      text: 'ชื่อที่เสนอคือ กล้วยไม้พันดาว',
      at: '2026-12-01T03:00:00.000Z',
      feedback: 'good',
    },
  ],
  notes: [' ผู้อ่านเป็นนักศึกษา ', 'ผู้อ่านเป็นนักศึกษา', 'ชื่อไม่เกินห้าคำ'],
};
const DRAFT = {
  id: '22222222-2222-4222-8222-222222222222',
  title: 'บันทึกขอใช้ห้อง',
  updatedAt: '2026-12-02T03:00:00.000Z',
  messages: [],
  draft: { text: '# บันทึกข้อความ\n\nขอใช้ห้องประชุม', documentTool: 'memo', documentVariant: 'not-a-kind' },
};

async function withGateway(
  fn: (g: {
    call: (
      who: string,
      method: string,
      path: string,
      body?: unknown,
    ) => Promise<{ status: number; json: any }>;
    manager: RuntimeManager;
    audit: AuditEntry[];
    sent: string[];
  }) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-desktop-import-'));
  const sent: string[] = [];
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    sent.push(Buffer.concat(chunks).toString('utf8'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'คำตอบต่อ' } }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const manager = new RuntimeManager({
    dataRoot,
    driver: processDriver(),
    grant: () => ({
      baseUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
      model: 'synthetic',
      token: 'synthetic-token-for-tests',
    }),
  });
  const audit: AuditEntry[] = [];
  const record = (entry: AuditEntry) => void audit.push(entry);
  const server = createGateway({
    manager,
    runs: new RunService(manager, record),
    authenticate,
    audit: record,
    origin: 'https://app.step.example',
    quotas: DEFAULT_QUOTAS,
    memories: new MemoryStore(dataRoot),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn({
      manager,
      audit,
      sent,
      call: async (who, method, path, body) => {
        const response = await fetch(url + path, {
          method,
          headers: {
            authorization: `Bearer ${who}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, json: await response.json().catch(() => null) };
      },
    });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await new Promise((done) => provider.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  }
}

test('Desktop chats arrive once, in order, with their draft, and go on from where they stopped', async () => {
  await withGateway(async ({ call, manager, audit, sent }) => {
    const { json: ws } = await call('alice', 'POST', '/api/workspaces', { name: 'งานของฉัน' });
    const path = `/api/workspaces/${ws.id}/conversations/import`;

    const first = await call('alice', 'POST', path, { chats: [CHAT, DRAFT] });
    assert.deepEqual([first.status, first.json], [200, { imported: 2, skipped: 0 }]);
    const again = await call('alice', 'POST', path, { chats: [CHAT, DRAFT] });
    assert.deepEqual(again.json, { imported: 0, skipped: 2 }, 'a second import never doubles a chat');
    assert.equal(sent.length, 0, 'moving a chat asks no AI');

    await manager.stop('u_alice', ws.id);
    const listed = (await call('alice', 'GET', `/api/workspaces/${ws.id}/conversations`)).json;
    assert.deepEqual(
      listed.map((c: any) => [c.id, c.title, c.updatedAt, c.pinned ?? false, c.hasDraft ?? false]),
      [
        [CHAT.id, CHAT.title, CHAT.updatedAt, true, false],
        [DRAFT.id, DRAFT.title, DRAFT.updatedAt, false, true],
      ],
    );
    const messages = (
      await call('alice', 'GET', `/api/workspaces/${ws.id}/conversations/${CHAT.id}/messages`)
    ).json;
    assert.deepEqual(
      messages.map(({ role, text, at, feedback }: any) => ({
        role,
        text,
        at,
        ...(feedback && { feedback }),
      })),
      CHAT.messages,
    );
    const { notes } = (await call('alice', 'GET', `/api/workspaces/${ws.id}/conversations/${CHAT.id}/notes`))
      .json;
    assert.deepEqual(
      notes.map((n: any) => n.text),
      ['ผู้อ่านเป็นนักศึกษา', 'ชื่อไม่เกินห้าคำ'],
      'the chat keeps its notebook',
    );
    const draft = await manager.draft('u_alice', ws.id, DRAFT.id);
    assert.equal(draft.text, DRAFT.draft.text);
    assert.equal(draft.documentTool, 'memo');
    assert.equal(draft.documentVariant, undefined, 'a form kind this web does not know is left out');

    const next = await manager.ask('u_alice', ws.id, { sessionId: CHAT.id, text: 'ขออีกชื่อหนึ่ง' });
    assert.equal(next.status, 'review', String(next.code));
    assert.match(sent.join('\n'), /กล้วยไม้พันดาว/, 'the earlier turns go with the next question');

    const moves = audit.filter((e) => e.action === 'conversation.import');
    assert.equal(moves.length, 2);
    assert.doesNotMatch(JSON.stringify(audit), /สัมมนา|กล้วยไม้/, 'the audit holds no chat text');
  });
});

test('an import masks identifiers in messages, refuses a broken file and stays in its owner’s Workspace', async () => {
  await withGateway(async ({ call, manager }) => {
    const { json: ws } = await call('alice', 'POST', '/api/workspaces', { name: 'งานของฉัน' });
    const path = `/api/workspaces/${ws.id}/conversations/import`;
    const withId = {
      ...CHAT,
      messages: [{ role: 'user', text: 'เลขบัตรประชาชน 1-1017-00230-70-8 ของผู้สมัครสมมติ' }],
    };
    assert.equal((await call('alice', 'POST', path, { chats: [withId] })).status, 200);
    const [message] = await manager.messages('u_alice', ws.id, CHAT.id);
    assert.doesNotMatch(message.text, /00230/);

    assert.equal((await call('bob', 'POST', path, { chats: [CHAT] })).status, 404);
    for (const chats of [
      [],
      [{ ...CHAT, id: '../../x' }],
      [{ ...CHAT, messages: [{ role: 'system', text: 'x' }] }],
      [{ ...CHAT, messages: [] }],
      Array.from({ length: 21 }, () => CHAT),
    ])
      assert.equal(
        (await call('alice', 'POST', path, { chats })).status,
        400,
        JSON.stringify(chats).slice(0, 80),
      );
  });
});

test('Desktop memories arrive once, each checked like a new one', async () => {
  await withGateway(async ({ call, audit }) => {
    const rows = [
      {
        title: 'สไตล์',
        body: 'ใช้ภาษาทางการ',
        kind: 'preference',
        created_at: '2026-11-01T00:00:00.000Z',
        expires_at: null,
      },
      { title: 'รหัส', body: 'password: hunter2hunter2', kind: 'reference' },
    ];
    const first = await call('alice', 'POST', '/api/memories/import', { memories: rows });
    assert.deepEqual([first.status, first.json], [200, { imported: 1, skipped: 0, refused: 1 }]);
    assert.deepEqual((await call('alice', 'POST', '/api/memories/import', { memories: rows })).json, {
      imported: 0,
      skipped: 1,
      refused: 1,
    });
    const mine = (await call('alice', 'GET', '/api/memories')).json;
    assert.deepEqual(
      mine.map((m: any) => [m.title, m.origin]),
      [['สไตล์', 'import']],
    );
    assert.deepEqual((await call('bob', 'GET', '/api/memories')).json, []);
    assert.equal((await call('alice', 'POST', '/api/memories/import', { memories: 'x' })).status, 400);
    assert.doesNotMatch(JSON.stringify(audit), /สไตล์|ทางการ/);
  });
});
