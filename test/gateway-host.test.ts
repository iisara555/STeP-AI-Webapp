// The web app's Cloud Workspace host against a real Gateway (ADR 0001 phase 3b): the screens' own calls —
// snapshot, session.create, run.start, run.read, session.read, run.cancel — with a held synthetic runtime.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ChatMessage,
  Conversation,
  DocumentRecord,
  MemberProfile,
  Memory,
  Run,
  Skill,
  Snapshot,
} from '../packages/harness-core/src/contracts.ts';
import type { AuditEntry } from '../server/src/gateway/audit.ts';
import type { Authenticator } from '../server/src/gateway/auth.ts';
import { createGateway } from '../server/src/gateway/http.ts';
import { RunService } from '../server/src/gateway/runs.ts';
import type { SkillLibrary, SkillView } from '../server/src/gateway/skills.ts';
import { FileStore } from '../server/src/gateway/files.ts';
import { MemoryStore } from '../server/src/gateway/memories.ts';
import { ProfileStore } from '../server/src/gateway/profiles.ts';
import { ReceiptService } from '../server/src/gateway/receipts.ts';
import { ScheduleService } from '../server/src/gateway/schedules.ts';
import { GoogleService } from '../server/src/gateway/google.ts';
import { MorningBriefService } from '../server/src/gateway/morning-brief.ts';
import { createServer, type Server } from 'node:http';
import { uploadFile } from '../web/src/uploads.ts';
import { hasDraft } from '../web/src/drafts.ts';
import { RuntimeManager } from '../server/src/workspace/manager.ts';
import { heldDriver } from '../server/test/support/held-driver.ts';
import { SessionStore } from '../server/src/gateway/sessions.ts';
import { FeedbackService } from '../server/src/gateway/feedback.ts';
import {
  CLOUD_TENANT,
  clearGatewaySession,
  credentialClaims,
  exchangeGatewaySession,
  fetchGatewaySession,
  gatewayHost,
} from '../web/src/gateway.ts';

async function withGateway(
  fn: (g: {
    baseUrl: string;
    runtime: ReturnType<typeof heldDriver>;
    audit: AuditEntry[];
    host: (who?: string, onUnauthorized?: () => void) => ReturnType<typeof gatewayHost>;
  }) => Promise<void>,
  skills?: SkillLibrary,
  receipts?: { ocrUrl: string; aiUrl: string },
  googleFetch?: typeof fetch,
  organizationAiUrl?: string,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-web-gateway-'));
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const authenticate: Authenticator = async (header) =>
    header === 'Bearer alice' || header === 'Bearer bob'
      ? { userId: header.slice(7), email: `${header.slice(7)}@step.example`, admin: false }
      : null;
  const entries: AuditEntry[] = [];
  const audit = (entry: AuditEntry) => void entries.push(entry);
  const runs = new RunService(manager, audit);
  const schedules = new ScheduleService({
    dataRoot,
    runs,
    workspace: (actor, id) => manager.get(actor, id),
    privacy: (text) => ({ action: 'pass', containsPersonalData: false, redactedText: text }),
    invited: async () => true,
    remember: () => {},
    audit,
    tickMs: 3_600_000,
    pollMs: 5,
  });
  await schedules.start();
  const google = googleFetch
    ? new GoogleService({
        dataRoot,
        clientId: 'synthetic-client',
        clientSecret: 'synthetic-secret',
        redirectUri: 'http://127.0.0.1/gateway/api/google/callback',
        tokenKey: Buffer.alloc(32, 3),
        audit,
        fetch: googleFetch,
      })
    : undefined;
  const server = createGateway({
    ...(google ? { google, morningBrief: new MorningBriefService({ dataRoot, google, audit }) } : {}),
    ...(organizationAiUrl
      ? {
          organizationAi: {
            baseUrl: `${organizationAiUrl}/v1`,
            model: 'step-chat',
            userToken: () => 'synthetic',
          },
        }
      : {}),
    manager,
    runs,
    schedules,
    authenticate,
    audit,
    skills,
    files: new FileStore(manager),
    memories: new MemoryStore(dataRoot),
    profiles: new ProfileStore(dataRoot),
    receipts: new ReceiptService({
      dataRoot,
      ocrUrl: receipts?.ocrUrl,
      ai: () => ({ baseUrl: `${receipts?.aiUrl ?? 'http://127.0.0.1:9'}/v1`, model: 'step-chat' }),
    }),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn({
      baseUrl,
      runtime,
      audit: entries,
      host: (who = 'alice', onUnauthorized) =>
        gatewayHost({
          baseUrl,
          clientId: 'synthetic',
          credential: () => who,
          onUnauthorized,
          reconnectMs: 20,
        }),
    });
  } finally {
    await schedules.stop();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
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

test('creating a named project before the first chat keeps it selectable and its tasks scoped', async () => {
  await withGateway(async ({ host: make }) => {
    const host = make();
    const project = await host.call<{ id: string }>('workspace.create', { name: 'โครงการจากมือถือ' });
    const task = await host.call<Conversation>('session.create', { workspace: project.id });
    const snapshot = await host.call<Snapshot>('snapshot');
    assert.deepEqual(
      snapshot.workspaces.map((w) => w.id),
      [project.id],
    );
    assert.equal(snapshot.sessions.find((s) => s.id === task.id)?.workspace_id, project.id);
  });
});

test('the existing screens work through the Gateway: tasks, streaming, answers and reopening after a reload', async () => {
  await withGateway(async ({ host: make, runtime }) => {
    const host = make();
    const empty = await host.call<Snapshot>('snapshot');
    assert.equal(empty.user.id, 'alice');
    assert.deepEqual(
      empty.tenants.map((t) => t.id),
      [CLOUD_TENANT],
    );
    assert.deepEqual([empty.workspaces, empty.sessions, empty.skills], [[], [], []]);

    // A task from the home screen goes to the first Workspace, made on demand.
    const task = await host.call<Conversation>('session.create', {
      tenant: CLOUD_TENANT,
      workspace: null,
      visibility: 'private',
      title: 'ติดต่อ HR',
    });
    assert.match(task.id, /^ws_[0-9a-f]{32}\.c\d+$/);
    assert.equal(task.workspace_id, null);
    const project = await host.call<{ id: string }>('workspace.create', {
      tenant: CLOUD_TENANT,
      name: 'โครงการ A',
    });

    const plan = await host.call<{ providerConsent: string; documents: unknown[] }>('context.plan', {
      message: 'ติดต่อฝ่ายบุคคลช่องทางไหน',
      documentIds: [],
      useMemory: true,
    });
    assert.deepEqual(plan.documents, []);
    const started = await host.call<Run>('run.start', {
      tenant: CLOUD_TENANT,
      session: task.id,
      kind: 'chat',
      message: 'ติดต่อฝ่ายบุคคลช่องทางไหน',
      providerConsent: plan.providerConsent,
    });
    assert.equal(started.status, 'running');
    assert.equal(started.session_id, task.id);
    assert.equal(started.actor_id, 'alice', 'the chat lets only the run’s owner stop it');

    // The answer streams into run.read's partial text, as the chat already shows it.
    const sessionId = task.id.split('.')[1];
    runtime.say(sessionId, 'ติดต่อ');
    await until(async () =>
      (await host.call<Run>('run.read', { id: started.id })).partial === 'ติดต่อ' ? true : undefined,
    );
    runtime.answer(sessionId, 'ติดต่อผ่านระบบ HR');
    const done = await until(async () => {
      const run = await host.call<Run>('run.read', { id: started.id });
      return run.status === 'running' ? undefined : run;
    });
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.result, {
      text: 'ติดต่อผ่านระบบ HR',
      sources: [
        { id: 'hr-service-channels', title: 'hr-service-channels', location: '', kind: 'organization' },
      ],
    });

    const read = await host.call<{ session: Conversation; messages: ChatMessage[]; runs: Run[] }>(
      'session.read',
      {
        id: task.id,
      },
    );
    assert.deepEqual(
      read.messages.map((m) => [m.role, m.body]),
      [
        ['user', 'ติดต่อฝ่ายบุคคลช่องทางไหน'],
        ['assistant', 'ติดต่อผ่านระบบ HR'],
      ],
    );
    assert.deepEqual(
      read.runs.map((r) => r.status),
      ['completed'],
    );

    const after = await host.call<Snapshot>('snapshot');
    assert.deepEqual(
      after.workspaces.map((w) => [w.id, w.name]),
      [[project.id, 'โครงการ A']],
      'the home Workspace is not listed in the switcher',
    );
    assert.deepEqual(
      after.sessions.map((s) => [s.id, s.workspace_id, s.visibility]),
      [[task.id, null, 'private']],
    );

    // A second question, then the tab reloads while the AI is still working.
    const second = await host.call<Run>('run.start', {
      session: task.id,
      message: 'ลาพักผ่อนได้กี่วัน',
      providerConsent: 'x',
    });
    const reloaded = make();
    const reopened = await reloaded.call<{ runs: Run[] }>('session.read', { id: task.id });
    const running = reopened.runs.find((r) => r.status === 'running');
    assert.equal(running?.id, second.id, 'the reopened task finds the run still working');
    runtime.answer(sessionId, '10 วันทำการ');
    const finished = await until(async () => {
      const run = await reloaded.call<Run>('run.read', { id: second.id });
      return run.status === 'running' ? undefined : run;
    });
    assert.equal((finished.result as { text: string }).text, '10 วันทำการ');
  });
});

test('a run can be cancelled from the chat, and missing features say so instead of failing silently', async () => {
  await withGateway(async ({ host: make }) => {
    const host = make();
    const task = await host.call<Conversation>('session.create', { workspace: null, title: 'งานยาว' });
    const run = await host.call<Run>('run.start', {
      session: task.id,
      message: 'ร่าง TOR',
      providerConsent: 'x',
    });
    await host.call('run.cancel', { id: run.id });
    const ended = await until(async () => {
      const current = await host.call<Run>('run.read', { id: run.id });
      return current.status === 'running' ? undefined : current;
    });
    assert.deepEqual([ended.status, ended.error_code], ['cancelled', 'CANCELLED']);

    for (const action of ['workspace.share', 'admin.invite'])
      await assert.rejects(() => host.call(action, {}), { code: 'CLOUD_NOT_AVAILABLE' }, action);
    await assert.rejects(() => host.call('session.read', { id: '../../etc' }), { code: 'ACCESS_DENIED' });
    await assert.rejects(() => host.call('run.read', { id: 'run_unknown' }), { code: 'ACCESS_DENIED' });
  });
});

test('the Skills page reads the organization Skills and a chosen Skill goes with the run', async () => {
  const hr: SkillView = {
    id: 'hr-policy-lookup',
    skill_key: 'hr-policy-lookup',
    title: 'ถามสิทธิและระเบียบงานบุคคล',
    description: 'สิทธิการลาและระเบียบงานบุคคล',
    instructions: '---\nname: hr-policy-lookup\n---\nตอบจากระเบียบที่อนุมัติแล้ว',
    metadata: { owner: 'ga', triggers: ['ลา'] },
    source_version: 'harness synthetic',
  };
  const library: SkillLibrary = {
    list: async () => [{ ...hr, instructions: '' }],
    read: async (key) => (key === hr.skill_key ? hr : undefined),
    usable: async (key) => key === hr.skill_key,
  };
  await withGateway(async ({ host: make, runtime }) => {
    const host = make();
    const snapshot = await host.call<Snapshot>('snapshot');
    assert.deepEqual(
      snapshot.skills.map((s) => [s.skill_key, s.instructions]),
      [['hr-policy-lookup', '']],
    );
    const detail = await host.call<Skill>('skill.read', { key: 'hr-policy-lookup' });
    assert.match(detail.instructions, /ระเบียบ/);
    await assert.rejects(() => host.call('skill.read', { key: 'step-router' }), { code: 'SKILL_NOT_FOUND' });

    const task = await host.call<Conversation>('session.create', { workspace: null, title: 'ลา' });
    const run = await host.call<Run>('run.start', {
      session: task.id,
      message: 'ลาพักร้อนได้กี่วัน',
      skill: 'hr-policy-lookup',
      providerConsent: 'x',
    });
    await until(async () => (runtime.asks.length ? true : undefined));
    assert.equal(runtime.asks[0].skill, 'hr-policy-lookup');
    runtime.answer(task.id.split('.')[1], 'สิบวันต่อปี');
    await until(async () => {
      const current = await host.call<Run>('run.read', { id: run.id });
      return current.status === 'running' ? undefined : current;
    });
  }, library);
});

test('a drafting task keeps its draft in the Workspace and names its document tool to the run', async () => {
  await withGateway(async ({ host: make, runtime }) => {
    const host = make();
    // As the drafting page prepares a TOR: a new task, its form as the first draft, then the request.
    const task = await host.call<Conversation>('session.create', { workspace: null, title: 'ร่าง TOR' });
    assert.deepEqual([task.version, task.draft], [1, '']);
    const saved = await host.call<Conversation>('session.draft', {
      tenant: CLOUD_TENANT,
      id: task.id,
      version: task.version,
      draft: 'ชื่อโครงการ: จ้างทำความสะอาด (ข้อมูลสังเคราะห์)',
    });
    assert.deepEqual([saved.id, saved.tenant_id, saved.version], [task.id, CLOUD_TENANT, 2]);
    // The task list carries no draft text, only the flag that puts Desktop's document icon after the task's name.
    const listed = (await host.call<Snapshot>('snapshot')).sessions.find((s) => s.id === task.id)!;
    assert.deepEqual([listed.draft, listed.has_draft, hasDraft(listed)], ['', true, true]);
    assert.equal(hasDraft(saved), true);
    // A save made on an older version reads as the web's own conflict, so the chat says what to do.
    await assert.rejects(
      () => host.call('session.draft', { tenant: CLOUD_TENANT, id: task.id, version: 1, draft: 'เก่า' }),
      { code: 'VERSION_CONFLICT' },
    );

    const run = await host.call<Run>('run.start', {
      session: task.id,
      message: 'ช่วยร่าง TOR จากข้อมูลนี้',
      documentTool: 'tor',
      providerConsent: 'x',
    });
    await until(async () => (runtime.asks.length ? true : undefined));
    assert.equal(runtime.asks[0].documentTool, 'tor');
    runtime.answer(task.id.split('.')[1], '<document_draft>\nTOR\n</document_draft>');
    await until(async () =>
      (await host.call<Run>('run.read', { id: run.id })).status === 'running' ? undefined : true,
    );

    const read = await host.call<{ session: Conversation }>('session.read', { id: task.id });
    assert.deepEqual([read.session.draft, read.session.version], [saved.draft, 2]);
  });
});

test('the Memory page and “use my memory” work on the person’s own memories', async () => {
  await withGateway(async ({ host: make, runtime }) => {
    const host = make();
    const saved = await host.call<Memory>('memory.save', {
      tenant: CLOUD_TENANT,
      workspace: null,
      visibility: 'private',
      title: 'รูปแบบคำตอบ',
      body: 'ตอบสั้น เป็นข้อ ๆ (ข้อมูลสังเคราะห์)',
      kind: 'preference',
      origin: 'chat',
    });
    assert.deepEqual([saved.owner_id, saved.origin], ['alice', 'chat']);
    const listed = (await host.call<Snapshot>('snapshot')).memories;
    assert.deepEqual(
      listed.map((m) => [m.title, m.visibility, m.tenant_id]),
      [['รูปแบบคำตอบ', 'private', CLOUD_TENANT]],
    );
    await assert.rejects(
      () => host.call('memory.save', { title: 'กุญแจ', body: 'api_key = sk-abcdefghijklmnopqrstuvwxyz1234' }),
      { code: 'SECRET_DETECTED' },
    );

    // The consent dialog lists what the run will use; the run then gets it from the Gateway.
    const task = await host.call<Conversation>('session.create', { workspace: null, title: 'ถาม' });
    const plan = await host.call<{ memories: { title: string }[] }>('context.plan', {
      message: 'ลาพักร้อนได้กี่วัน',
      useMemory: true,
    });
    assert.deepEqual(
      plan.memories.map((m) => m.title),
      ['รูปแบบคำตอบ'],
    );
    assert.deepEqual(
      (await host.call<{ memories: unknown[] }>('context.plan', { message: 'x', useMemory: false })).memories,
      [],
    );
    const run = await host.call<Run>('run.start', {
      session: task.id,
      message: 'ลาพักร้อนได้กี่วัน',
      useMemory: true,
      providerConsent: 'x',
    });
    await until(async () => (runtime.asks.length ? true : undefined));
    assert.equal((runtime.asks[0].memories as unknown[]).length, 1);
    runtime.answer(task.id.split('.')[1], 'ลาได้ 10 วัน');
    await until(async () =>
      (await host.call<Run>('run.read', { id: run.id })).status === 'running' ? undefined : true,
    );

    await host.call('memory.delete', { tenant: CLOUD_TENANT, id: saved.id });
    assert.deepEqual((await host.call<Snapshot>('snapshot')).memories, []);
  });
});

test('Settings saves the person’s profile, which the chat then says it will use', async () => {
  await withGateway(async ({ host: make }) => {
    const host = make();
    assert.equal((await host.call<{ profile: boolean }>('context.plan', { message: 'x' })).profile, false);
    const saved = await host.call<MemberProfile>('profile.save', {
      tenant: CLOUD_TENANT,
      display_name: 'พี่เอ',
      team: 'hd',
      personality: 'professional',
    });
    assert.deepEqual([saved.tenant_id, saved.display_name], [CLOUD_TENANT, 'พี่เอ']);
    const snapshot = await host.call<Snapshot>('snapshot');
    assert.deepEqual(
      snapshot.profiles?.map((p) => [p.tenant_id, p.display_name, p.personality]),
      [[CLOUD_TENANT, 'พี่เอ', 'professional']],
    );
    assert.equal((await host.call<{ profile: boolean }>('context.plan', { message: 'x' })).profile, true);
  });
});

test('a picture or PDF already sent or opened is not fetched again, until it is deleted or the person signs out', async () => {
  await withGateway(async ({ baseUrl }) => {
    let downloads = 0;
    const host = gatewayHost({
      baseUrl,
      clientId: 'synthetic',
      credential: () => 'alice',
      fetch: (input, init) => {
        if ((init?.method ?? 'GET') === 'GET' && /\/files\/[^/]+$/.test(String(input))) downloads++;
        return fetch(input, init);
      },
    });
    const bytes = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);
    const picture = new File([bytes], 'งาน.png', { type: 'image/png' });
    // Two files of a person's first message share one home Workspace.
    const [saved, note] = await Promise.all([
      uploadFile(host, CLOUD_TENANT, null, 'private', picture),
      uploadFile(host, CLOUD_TENANT, null, 'private', new File(['ก'], 'งาน.md')),
    ]);
    assert.equal(saved.id.split('/')[0], note.id.split('/')[0]);
    assert.deepEqual(new Uint8Array(await (await host.download(saved.object_path!)).arrayBuffer()), bytes);
    assert.equal(downloads, 0, 'the copy just sent is used');
    await host.download(note.object_path!);
    await host.download(note.object_path!);
    assert.equal(downloads, 2, 'a text file can be edited in place, so it is always read again');

    await host.signOut();
    await Promise.all([host.download(saved.object_path!), host.download(saved.object_path!)]);
    await host.download(saved.object_path!);
    assert.equal(downloads, 3, 'nothing is kept over a sign-out; then one read serves all');
    await host.call('document.delete', { id: saved.id });
    await assert.rejects(() => host.download(saved.object_path!), { code: 'FILE_NOT_FOUND' });
  });
});

test('the Documents page keeps files in the home Workspace: upload, list, download and delete', async () => {
  await withGateway(async ({ host: make }) => {
    const host = make();
    const file = new File(['ลาพักร้อนได้ 10 วันต่อปี'], 'ระเบียบ/การลา.md', { type: 'text/markdown' });
    const saved = await uploadFile(host, CLOUD_TENANT, null, 'private', file);
    assert.equal(saved.name, 'ระเบียบ_การลา.md', 'the Gateway names the file safely');
    assert.equal(saved.status, 'ready');

    const listed = (await host.call<Snapshot>('snapshot')).documents;
    assert.deepEqual(
      listed.map((d: DocumentRecord) => [d.name, d.owner_id, d.visibility, d.status]),
      [['ระเบียบ_การลา.md', 'alice', 'private', 'ready']],
    );
    assert.equal(await (await host.download(listed[0].object_path!)).text(), 'ลาพักร้อนได้ 10 วันต่อปี');
    await assert.rejects(() => host.download('../../etc/passwd'), { code: 'ACCESS_DENIED' });

    await host.call('document.delete', { id: listed[0].id });
    assert.deepEqual((await host.call<Snapshot>('snapshot')).documents, []);
    await assert.rejects(
      () => uploadFile(host, CLOUD_TENANT, null, 'private', new File(['MZ'], 'tool.exe')),
      /FILE_UNSUPPORTED/,
    );
  });
});

async function serve(handler: (body: Buffer, url: string) => unknown): Promise<[Server, string]> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(handler(Buffer.concat(chunks), req.url ?? '')));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return [server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`];
}

test('a picture made in สื่อภายใน with no Workspace open is kept in เอกสาร (home Workspace)', async () => {
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAE0lEQVR4nGP4z8CAFWBifMRAEQEAP8gECfQ3l9MAAAAASUVORK5CYII=';
  const asked: string[] = [];
  const [ai, aiUrl] = await serve((_body, url) => {
    asked.push(url);
    return { model: 'step-image', data: [{ b64_json: png }] };
  });
  try {
    await withGateway(
      async ({ host: make }) => {
        const host = make();
        const image = await host.call<{ fileName?: string; workspaceId?: string; dataUrl: string }>(
          'images.generate',
          { prompt: 'ภาพประกอบมินิมอลโทนเหลือง' },
        );
        assert.deepEqual(asked, ['/v1/images']);
        assert.match(image.fileName ?? '', /^generated-image-.+\.png$/, 'saved even with no Workspace open');
        assert.match(image.workspaceId ?? '', /^ws_/);
        const docs = (await host.call<Snapshot>('snapshot')).documents;
        const kept = docs.find((d: DocumentRecord) => d.name === image.fileName);
        assert.ok(kept, 'the picture is listed in เอกสาร');
        assert.equal(
          kept.workspace_id,
          null,
          'in the home Workspace, which เอกสาร shows with no Workspace open',
        );
        assert.equal((await host.download(kept.object_path!)).size > 0, true);
      },
      undefined,
      undefined,
      undefined,
      aiUrl,
    );
  } finally {
    ai.closeAllConnections();
    await new Promise((done) => ai.close(done));
  }
});

test('the receipt page checks a receipt through the Gateway: prepared copy, reading, history and review', async () => {
  const sent: Buffer[] = [];
  const [ocr, ocrUrl] = await serve((body, url) => {
    sent.push(body);
    assert.equal(url, '/api/ocr?filename=receipt.jpg');
    return { ok: true, result: { engine: 'Typhoon', pages: [{ lines: [{ text: 'บิลเงินสด ร้านทดสอบ' }] }] } };
  });
  const answer = {
    document_type: 'cash_bill',
    complete: 'complete',
    signature: 'present',
    checks: [{ field: 'ชื่อผู้ขาย', status: 'found', value: 'ร้านทดสอบ', evidence: 'ร้านทดสอบ' }],
    next_steps: [],
    warnings: [],
  };
  const [ai, aiUrl] = await serve(() => ({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  try {
    await withGateway(
      async ({ host: make }) => {
        const host = make();
        assert.deepEqual(await host.call('receipt.status'), { available: true, pictures: false });
        const original = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], 'บิล.jpg', {
          type: 'image/jpeg',
        });
        const doc = await uploadFile(host, CLOUD_TENANT, null, 'private', original);
        // The prepared copy stays in the tab: it is not stored beside the original.
        const copy = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 9, 9])], 'บิล.jpg', {
          type: 'image/jpeg',
        });
        await uploadFile(host, CLOUD_TENANT, null, 'private', copy, doc.id);
        assert.deepEqual(
          (await host.call<Snapshot>('snapshot')).documents.map((d) => d.name),
          ['บิล.jpg'],
        );

        const run = await host.call<Run>('run.start', {
          tenant: CLOUD_TENANT,
          document: doc.id,
          kind: 'receipt',
          requestId: crypto.randomUUID(),
          consent: true,
        });
        assert.deepEqual([run.kind, run.status, run.document_id], ['receipt', 'running', doc.id]);
        const done = await until(async () => {
          const value = await host.call<Run>('run.read', { tenant: CLOUD_TENANT, id: run.id });
          return value.status === 'running' ? undefined : value;
        });
        assert.equal(done.status, 'completed', done.error_code ?? '');
        assert.deepEqual([...sent[0]], [0xff, 0xd8, 0xff, 0xdb, 9, 9], 'the OCR read the prepared copy');
        const receipt = (done.result as { receipt: any }).receipt;
        assert.equal(receipt.signature, 'uncertain');

        const history = await host.call<Run[]>('receipt.history', { tenant: CLOUD_TENANT });
        assert.deepEqual(
          history.map((r) => [r.id, r.document_id, r.status]),
          [[run.id, doc.id, 'completed']],
        );
        assert.equal(await host.call('receipt.read-review', { tenant: CLOUD_TENANT, id: run.id }), null);
        await host.call('receipt.review', {
          tenant: CLOUD_TENANT,
          id: run.id,
          document: doc.id,
          result: receipt,
          sourceConfirmed: true,
        });
        const review = await host.call<{ review: any; reviewed_at: string }>('receipt.read-review', {
          tenant: CLOUD_TENANT,
          id: run.id,
        });
        assert.equal(review.review.checks[0].value, 'ร้านทดสอบ');
        assert.ok(review.reviewed_at);
      },
      undefined,
      { ocrUrl, aiUrl },
    );
  } finally {
    for (const server of [ocr, ai]) await new Promise((done) => server.close(done));
  }
});

test('the scheduled tasks page saves a task in the home Workspace, runs it and opens its draft', async () => {
  await withGateway(async ({ host, runtime }) => {
    const h = host();
    await h.call('snapshot');
    const saved = await h.call<{ id: string; workspaceId: string; running: boolean }>('schedule.save', {
      name: 'สรุปงานเช้า',
      query: 'ร่างสรุปงานที่ต้องทำวันนี้ (ข้อมูลสังเคราะห์)',
      schedule: '30 1 * * 1-5',
      enabled: true,
    });
    assert.match(saved.workspaceId, /^ws_[0-9a-f]{32}$/);
    await assert.rejects(h.call('schedule.run', { id: 'not-a-task' }), { code: 'ACCESS_DENIED' });
    await h.call('schedule.run', { id: saved.id });
    const asked = await until(async () => runtime.asks[0]);
    assert.deepEqual(asked.scheduled, { title: 'สรุปงานเช้า' });
    runtime.answer(String(asked.sessionId), 'ร่างสรุป');
    type Listed = { tasks: { running: boolean }[]; runs: { status: string; conversation?: string }[] };
    const listed = await until(async () => {
      const next = await h.call<Listed>('schedule.list');
      return next.runs[0]?.status === 'review' ? next : undefined;
    });
    assert.equal(listed.tasks[0].running, false);
    const snapshot = await h.call<{ sessions: { id: string }[] }>('snapshot');
    assert.ok(
      snapshot.sessions.some((s) => s.id === listed.runs[0].conversation),
      'the draft opens from the page',
    );
    await h.call('schedule.delete', { id: saved.id });
    assert.deepEqual((await h.call<Listed>('schedule.list')).tasks, []);
  });
});

test('Settings connects Google read-only through the Gateway, and the morning brief reads today', async () => {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fakeGoogle = (async (input: string | URL) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token')
      return json({
        access_token: 'access-1',
        refresh_token: 'synthetic-refresh',
        expires_in: 3600,
        scope:
          'openid https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly',
        id_token: [
          'e30',
          Buffer.from(
            JSON.stringify({ aud: 'synthetic-client', email: 'alice@step.example', email_verified: true }),
          ).toString('base64url'),
          'sig',
        ].join('.'),
      });
    if (url.includes('/calendar/v3/calendars/primary/events')) return json({ items: [] });
    return json({});
  }) as typeof fetch;
  await withGateway(
    async ({ baseUrl, host, runtime }) => {
      const h = host();
      assert.deepEqual(await h.call('google.state'), { configured: true, status: 'none', services: [] });
      type GooglePlan = { google: boolean; googleOptional?: boolean; googleLabel?: string };
      assert.equal((await h.call<GooglePlan>('context.plan', { message: 'นัดวันนี้' })).google, false);
      const { url } = await h.call<{ url: string }>('google.connect', { services: ['calendar-read'] });
      const consent = new URL(url);
      assert.equal(consent.origin, 'https://accounts.google.com');
      assert.match(consent.searchParams.get('scope') ?? '', /calendar\.events\.readonly/);
      const back = await fetch(
        `${baseUrl}/api/google/callback?state=${consent.searchParams.get('state')}&code=synthetic-code`,
        { redirect: 'manual' },
      );
      assert.equal(back.status, 303);
      assert.match(back.headers.get('location') ?? '', /\/settings\?tab=google&google=connected$/);
      assert.equal((await h.call<{ status: string }>('google.state')).status, 'ready');
      // Existing clients can still inspect the connection. New clients start a run directly.
      const plan = await h.call<GooglePlan>('context.plan', { message: 'นัดวันนี้' });
      assert.deepEqual([plan.google, plan.googleOptional, plan.googleLabel], [true, true, 'Calendar']);
      const task = await h.call<{ id: string }>('session.create', {
        tenant: CLOUD_TENANT,
        workspace: null,
        visibility: 'private',
        title: 'นัด',
      });
      for (const [turn, message] of ['วันนี้มีประชุมไหม', 'แล้วพรุ่งนี้ล่ะ'].entries()) {
        const run = await h.call<Run>('run.start', { session: task.id, message });
        const asked = await until(async () => runtime.asks[turn]);
        assert.deepEqual(asked.google, { account: 'alice@step.example', services: ['calendar-read'] });
        const events = await runtime.host('googleRead', {
          sessionId: asked.sessionId,
          operation: 'calendar.events',
          params: {
            calendarId: 'primary',
            timeMin: `2026-12-0${2 + turn}T00:00:00+07:00`,
            timeMax: `2026-12-0${3 + turn}T00:00:00+07:00`,
          },
        });
        assert.deepEqual(events, { items: [] });
        runtime.answer(String(asked.sessionId), 'ไม่มีนัด');
        await until(
          async () => (await h.call<Run>('run.read', { id: run.id })).status === 'completed' || undefined,
        );
      }
      const ran = await h.call<{ brief?: { events: unknown[] }; tasks: boolean }>('brief.run', {});
      assert.deepEqual(ran.brief?.events, []);
      assert.equal(ran.tasks, false);
      const saved = await h.call<{ time: string }>('brief.settings', { time: '07:30' });
      assert.equal(saved.time, '07:30');
      await h.call('google.control', { state: 'disconnect' });
      assert.equal((await h.call<{ status: string }>('google.state')).status, 'none');
      await assert.rejects(h.call('brief.run', {}), { code: 'GOOGLE_NOT_CONNECTED' });
      const plain = await h.call<Run>('run.start', { session: task.id, message: 'ช่วยร่างข้อความ' });
      const disconnected = await until(async () => runtime.asks[2]);
      assert.equal(disconnected.google, undefined);
      runtime.answer(String(disconnected.sessionId), 'ร่างข้อความ');
      await until(
        async () => (await h.call<Run>('run.read', { id: plain.id })).status === 'completed' || undefined,
      );
      await h.signOut();
    },
    undefined,
    undefined,
    fakeGoogle,
  );
});

test('without a Google client the Gateway says Google is off, and the brief is not offered', async () => {
  await withGateway(async ({ host }) => {
    const h = host();
    assert.deepEqual(await h.call('google.state'), { configured: false, status: 'none', services: [] });
    await assert.rejects(h.call('google.connect', { services: ['calendar-read'] }), {
      code: 'GOOGLE_NOT_CONFIGURED',
    });
  });
});

test('a credential the Gateway refuses signs the tab out', async () => {
  await withGateway(async ({ host: make }) => {
    let signedOut = 0;
    const host = make('mallory', () => signedOut++);
    await assert.rejects(() => host.call('snapshot'), { code: 'UNAUTHENTICATED' });
    assert.equal(signedOut, 1);
    const nobody = gatewayHost({ baseUrl: 'http://127.0.0.1:9', clientId: 'x', credential: () => null });
    await assert.rejects(() => nobody.call('snapshot'), { code: 'UNAUTHENTICATED' });
  });
});

test('the ID token is only read for who and until when; malformed ones are rejected', () => {
  const body = Buffer.from(
    JSON.stringify({ sub: '123', email: 'a@step.example', exp: 2_000_000_000 }),
  ).toString('base64url');
  assert.deepEqual(credentialClaims(`h.${body}.s`), {
    sub: '123',
    email: 'a@step.example',
    exp: 2_000_000_000,
  });
  for (const bad of ['', 'only-one-part', 'h.%%%.s', `h.${Buffer.from('{"sub":1}').toString('base64url')}.s`])
    assert.equal(credentialClaims(bad), null, bad);
});

test('cookie session helpers exchange, read, clear, and keep FEEDBACK_SUBMIT_SIGN_IN from signing the tab out', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-web-cookie-'));
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const invited = new Set(['alice@step.example']);
  const sessionStore = new SessionStore(join(dataRoot, 'sessions.sqlite'));
  const authenticate: Authenticator = async (header) =>
    header === `Bearer ${VALID_JWT}` ? { userId: 'g123', email: 'alice@step.example', admin: false } : null;
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const VALID_JWT = `${part({ alg: 'RS256' })}.${part({
    sub: '123',
    email: 'alice@step.example',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.sig`;
  const profiles = new ProfileStore(dataRoot);
  const server = createGateway({
    manager,
    runs: new RunService(manager, () => {}),
    authenticate,
    audit: () => {},
    origin: 'http://127.0.0.1:5175',
    profiles,
    sessions: { store: sessionStore, invited: () => invited, secure: false },
    feedback: new FeedbackService({
      manager,
      profiles,
      privacy: (text) => ({ action: 'pass' }),
      fetcher: async () => Response.json({ ok: true, id: 'FB-1' }),
    }),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let cookieHeader = '';
  const cookieFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('Origin', 'http://127.0.0.1:5175');
    if (cookieHeader) headers.set('Cookie', cookieHeader);
    const res = await fetch(input, { ...init, headers });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookieHeader = setCookie.includes('Max-Age=0') ? '' : setCookie.split(';')[0];
    return res;
  };
  try {
    const created = await exchangeGatewaySession(baseUrl, VALID_JWT, cookieFetch);
    assert.equal(created.userId, 'g123');
    assert.ok(cookieHeader.startsWith('step_session='));
    const me = await fetchGatewaySession(baseUrl, cookieFetch);
    assert.deepEqual(me, { userId: 'g123', email: 'alice@step.example', admin: false });

    let signedOut = 0;
    const host = gatewayHost({
      baseUrl,
      clientId: 'synthetic',
      fetch: cookieFetch,
      onUnauthorized: () => signedOut++,
    });
    // Feedback succeeds when recentGoogleToken is in memory from exchangeGatewaySession.
    assert.deepEqual(await host.call('feedback.send', { category: 'idea', text: 'ทดสอบ' }), {
      reference: 'FB-1',
    });
    assert.equal(signedOut, 0);

    // Clear recentGoogleToken by creating a new session after simulating missing in-memory Google token via clear+manual cookie:
    const savedCookie = cookieHeader;
    await clearGatewaySession(baseUrl, cookieFetch);
    assert.equal(await fetchGatewaySession(baseUrl, cookieFetch), null);

    // Re-login directly to get a cookie without populating recentGoogleToken in memory.
    const direct = await cookieFetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Step-Request': '1' },
      body: JSON.stringify({ credential: VALID_JWT }),
    });
    assert.equal(direct.status, 200);
    assert.notEqual(cookieHeader, savedCookie);
    await assert.rejects(() => host.call('feedback.send', { category: 'idea', text: 'ทดสอบ' }), {
      code: 'FEEDBACK_SUBMIT_SIGN_IN',
    });
    assert.equal(signedOut, 0, 'missing recent Google token for feedback must not sign the session out');

    await host.signOut();
    assert.equal(await fetchGatewaySession(baseUrl, cookieFetch), null);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    sessionStore.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('an attached agency form goes with the draft request, and the export into it answers its owner only', async () => {
  await withGateway(async ({ host: make, runtime, audit }) => {
    const host = make();
    const task = await host.call<Conversation>('session.create', { workspace: null, title: 'ร่างบันทึก' });
    const workspaceId = task.id.split('.')[0];
    const start = (documentForm: string) =>
      host.call<Run>('run.start', {
        session: task.id,
        message: 'ช่วยร่างบันทึก',
        documentTool: 'memo',
        documentForm,
        providerConsent: 'x',
      });
    let run: Run | undefined;
    try {
      // Files are kept per Workspace: a form uploaded to another one is refused, not silently left out.
      await assert.rejects(start(`ws_${'0'.repeat(32)}/${encodeURIComponent('แบบ.docx')}`), {
        code: 'ACCESS_DENIED',
      });
      await assert.rejects(start(`${workspaceId}/${encodeURIComponent('../แบบ.docx')}`), {
        code: 'INVALID_INPUT',
      });
      run = await start(`${workspaceId}/${encodeURIComponent('แบบ บันทึก.docx')}`);
      await until(async () => (runtime.asks.length ? true : undefined));
      assert.equal(runtime.asks[0].documentForm, 'แบบ บันทึก.docx');

      const input = { id: task.id, text: 'ร่างลงแบบฟอร์ม', thaiBreaks: true };
      assert.deepEqual(await host.call('session.exportForm', input), {
        data: 'UEs=',
        name: 'แบบ.docx',
        font: 'TH SarabunIT๙',
      });
      assert.equal(runtime.exports[0].thaiBreaks, true);
      await assert.rejects(host.call('session.exportForm', { ...input, text: 'ไม่มีแบบ' }), {
        code: 'DOCUMENT_TEMPLATE_NOT_FOUND',
      });
      await assert.rejects(make('bob').call('session.exportForm', input), { code: 'WORKSPACE_NOT_FOUND' });
      const lines = JSON.stringify(audit.filter((entry) => entry.action === 'draft.export'));
      assert.ok(lines.includes('form') && !lines.includes('ร่างลงแบบฟอร์ม'), 'the audit names no draft text');
    } finally {
      // The run ends even when a check fails, so the tab stops following it.
      runtime.answer(task.id.split('.')[1], 'ร่างแล้ว');
      if (run)
        await until(async () =>
          (await host.call<Run>('run.read', { id: run!.id })).status === 'running' ? undefined : true,
        );
    }
  });
});

test('an invitation letter carries its register with the draft request, and saves answers for its owner only', async () => {
  await withGateway(async ({ host: make, runtime, audit }) => {
    const host = make();
    const task = await host.call<Conversation>('session.create', { workspace: null, title: 'หนังสือเชิญ' });
    const sessionId = task.id.split('.')[1];
    const invitation = {
      rsvpUrl: 'https://example.org/rsvp',
      venueUrl: '',
      recipients: [
        {
          number: 'ศธ 1/1',
          recipient: 'ผู้รับสังเคราะห์',
          position: '',
          seats: 2,
          status: 'pending',
          confirmedSeats: 0,
          attendees: '',
        },
      ],
    };
    const run = await host.call<Run>('run.start', {
      session: task.id,
      message: 'ช่วยร่างหนังสือเชิญ',
      documentTool: 'letter',
      documentVariant: 'invitation',
      documentInvitation: invitation,
      providerConsent: 'x',
    });
    try {
      await until(async () => (runtime.asks.length ? true : undefined));
      assert.deepEqual(runtime.asks[0].documentInvitation, invitation);
      const read = await host.call<{ session: Conversation }>('session.read', { id: task.id });
      assert.deepEqual(read.session.draft_invitation, invitation);

      const answered = {
        ...invitation,
        recipients: [{ ...invitation.recipients[0], status: 'confirmed', confirmedSeats: 1 }],
      };
      const input = { id: task.id, invitation: answered };
      assert.deepEqual(await host.call('session.invitation', input), answered);
      await assert.rejects(
        host.call('session.invitation', { ...input, invitation: { ...answered, rsvpUrl: 'javascript:1' } }),
        { code: 'INVALID_INPUT' },
      );
      await assert.rejects(make('bob').call('session.invitation', input), { code: 'WORKSPACE_NOT_FOUND' });
      const lines = JSON.stringify(audit.filter((entry) => entry.action === 'draft.invitation'));
      assert.ok(lines.includes('saved') && !/ผู้รับ|example/.test(lines), 'the audit names no recipient');
    } finally {
      runtime.answer(sessionId, 'ร่างแล้ว');
      await until(async () =>
        (await host.call<Run>('run.read', { id: run.id })).status === 'running' ? undefined : true,
      );
    }
  });
});
