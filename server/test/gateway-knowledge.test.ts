import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditEntry } from '../src/gateway/audit.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { KnowledgeService } from '../src/gateway/knowledge.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { validateKnowledgePackManifest } from '../../harness/desktop/electron/knowledge-pack.ts';
import { heldDriver } from './support/held-driver.ts';

const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'g1', email: 'alice@step.example', admin: false },
  root: { userId: 'g9', email: 'root@step.example', admin: true },
};
// Synthetic text only: no real staff, document or organization data.
const NEW_DOC = {
  title: 'แนวปฏิบัติทดสอบการจองห้องประชุมสังเคราะห์',
  keywords: ['จองห้องประชุม', 'ห้องทดสอบ, "พิเศษ"'],
  owner: 'qs',
  content: '# การจองห้องประชุมสังเคราะห์\n\nจองล่วงหน้าอย่างน้อย 2 วันทำการผ่านแบบฟอร์มทดสอบ\n',
};

async function withKnowledge(
  fn: (g: {
    call: (who: string, path: string, init?: RequestInit) => Promise<Response>;
    json: (who: string, path: string, method: string, body?: unknown) => Promise<any>;
    dataRoot: string;
    audit: AuditEntry[];
  }) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-knowledge-'));
  const runtime = heldDriver();
  const manager = new RuntimeManager({ dataRoot, driver: runtime.driver });
  const audit: AuditEntry[] = [];
  const record = (entry: AuditEntry) => void audit.push(entry);
  const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;
  const server = createGateway({
    manager,
    runs: new RunService(manager, record, DEFAULT_QUOTAS, Date.now),
    authenticate,
    audit: record,
    heartbeatMs: 60_000,
    admins: new Set(['root@step.example']),
    knowledge: new KnowledgeService({ dataRoot }),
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
  const json = async (who: string, path: string, method: string, body?: unknown) => {
    const response = await call(who, path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data?.code ?? String(response.status)), { data });
    return data;
  };
  try {
    await fn({ call, json, dataRoot, audit });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

test('an administrator adds a knowledge document: published as a version, active at once, readable by staff', async () => {
  await withKnowledge(async ({ json, dataRoot, audit }) => {
    const before = await json('alice', '/api/knowledge', 'GET');
    const added = await json('root', '/api/admin/knowledge/documents', 'POST', NEW_DOC);
    assert.equal(added.saved, true);
    // Version 1 is the knowledge as it was; version 2 holds the new document.
    assert.equal(added.version, 2);

    const after = await json('alice', '/api/knowledge', 'GET');
    assert.equal(after.status.managedHere, true);
    assert.equal(after.status.packVersion, 'org-2');
    assert.equal(after.documents.length, before.documents.length + 1);
    const doc = after.documents.find((d: { title: string }) => d.title === NEW_DOC.title);
    assert.ok(doc, 'new document listed');
    assert.match(doc.id, /^org-\d{8}-[0-9a-f]{6}$/);
    const read = await json('alice', `/api/knowledge/${doc.id}`, 'GET');
    assert.match(read.document.content, /จองล่วงหน้าอย่างน้อย 2 วันทำการ/);

    // Keywords cannot break the registry's one-line list syntax.
    const source = await json('root', `/api/admin/knowledge/documents/${doc.id}`, 'GET');
    assert.deepEqual(source.keywords, ['จองห้องประชุม', 'ห้องทดสอบ พิเศษ']);
    assert.equal(source.owner, 'qs');

    // The stored version is a Knowledge Pack Desktop can verify file by file.
    const dir = join(dataRoot, 'knowledge-org', 'versions', '0002');
    const manifest = validateKnowledgePackManifest(
      JSON.parse(await readFile(join(dir, 'knowledge-pack-manifest.json'), 'utf8')),
    );
    assert.equal(manifest.packVersion, 'org-2');
    for (const file of [manifest.documentsYaml, ...manifest.files]) {
      const bytes = await readFile(join(dir, file.path));
      assert.equal(bytes.length, file.bytes);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256);
    }
    assert.deepEqual(
      audit.filter((e) => e.action.startsWith('knowledge.')).map((e) => [e.action, e.outcome]),
      [['knowledge.add', 'v2']],
    );
  });
});

test('edit, withdraw and restore keep every version; staff and GitHub refresh cannot change web-managed knowledge', async () => {
  await withKnowledge(async ({ call, json }) => {
    const added = await json('root', '/api/admin/knowledge/documents', 'POST', NEW_DOC);
    const list = await json('root', '/api/knowledge', 'GET');
    const id = list.documents.find((d: { title: string }) => d.title === NEW_DOC.title).id;

    const edited = await json('root', `/api/admin/knowledge/documents/${id}`, 'PUT', {
      ...NEW_DOC,
      title: 'แนวปฏิบัติทดสอบการจองห้องประชุม ฉบับปรับปรุง',
      content: '# ฉบับปรับปรุง\n\nจองล่วงหน้า 3 วันทำการ\n',
    });
    assert.equal(edited.version, added.version + 1);
    assert.match((await json('alice', `/api/knowledge/${id}`, 'GET')).document.content, /3 วันทำการ/);

    const withdrawn = await json('root', `/api/admin/knowledge/documents/${id}`, 'DELETE');
    assert.equal(withdrawn.version, edited.version + 1);
    assert.equal((await call('alice', `/api/knowledge/${id}`)).status, 404);

    const restored = await json('root', '/api/admin/knowledge/restore', 'POST', { version: edited.version });
    assert.equal(restored.version, withdrawn.version + 1);
    assert.match((await json('alice', `/api/knowledge/${id}`, 'GET')).document.content, /3 วันทำการ/);

    const history = await json('root', '/api/admin/knowledge/history', 'GET');
    assert.equal(history.current, restored.version);
    assert.deepEqual(
      history.versions.map((v: { version: number; by: string }) => [v.version, v.by]),
      [
        [5, 'root@step.example'],
        [4, 'root@step.example'],
        [3, 'root@step.example'],
        [2, 'root@step.example'],
        [1, 'system'],
      ],
    );
    assert.equal(history.versions[0].note, 'ย้อนไปใช้รุ่น 3');

    // Going back to the starting knowledge removes the web document again.
    await json('root', '/api/admin/knowledge/restore', 'POST', { version: 1 });
    assert.equal((await call('alice', `/api/knowledge/${id}`)).status, 404);

    // Staff cannot edit; the GitHub pack refresh would overwrite web versions, so it is refused.
    assert.equal(
      (
        await call('alice', '/api/admin/knowledge/documents', {
          method: 'POST',
          body: JSON.stringify(NEW_DOC),
        })
      ).status,
      403,
    );
    assert.equal((await call('alice', '/api/admin/knowledge/history')).status, 403);
    const refresh = await call('root', '/api/knowledge/refresh', { method: 'POST', body: '{}' });
    assert.equal(refresh.status, 409);
    assert.equal((await refresh.json()).code, 'KNOWLEDGE_MANAGED_HERE');
  });
});

test('text the privacy gate flags is not published until the administrator confirms it', async () => {
  await withKnowledge(async ({ json, dataRoot }) => {
    const flagged = {
      ...NEW_DOC,
      content: '# ติดต่อ\n\nนายสมมติ ทดสอบ โทร 081-234-5678 อีเมล someone@example.com\n',
    };
    const first = await json('root', '/api/admin/knowledge/documents', 'POST', flagged);
    assert.equal(first.saved, false);
    assert.ok(first.privacy.includes('thai-phone'), JSON.stringify(first.privacy));
    const history = await json('root', '/api/admin/knowledge/history', 'GET');
    assert.equal(history.versions.length, 0, 'nothing stored before confirmation');
    await assert.rejects(readFile(join(dataRoot, 'knowledge-pack', 'current', 'pack-meta.json')));

    const second = await json('root', '/api/admin/knowledge/documents', 'POST', {
      ...flagged,
      privacyConfirmed: true,
    });
    assert.equal(second.saved, true);
  });
});

test('documents outside docs/knowledge and broken input are refused without a new version', async () => {
  await withKnowledge(async ({ call, json }) => {
    const list = await json('root', '/api/knowledge', 'GET');
    const outside = list.documents.find((d: { path: string }) => !d.path.startsWith('docs/knowledge/'));
    if (outside) {
      const res = await call('root', `/api/admin/knowledge/documents/${outside.id}`, {
        method: 'PUT',
        body: JSON.stringify(NEW_DOC),
      });
      assert.equal(res.status, 409);
    }
    const missing = await call('root', '/api/admin/knowledge/documents/no-such-doc', {
      method: 'PUT',
      body: JSON.stringify(NEW_DOC),
    });
    assert.equal(missing.status, 404);
    const blank = await call('root', '/api/admin/knowledge/documents', {
      method: 'POST',
      body: JSON.stringify({ ...NEW_DOC, content: '   ' }),
    });
    assert.equal(blank.status, 400);
    const unknown = await call('root', '/api/admin/knowledge/restore', {
      method: 'POST',
      body: JSON.stringify({ version: 99 }),
    });
    assert.equal(unknown.status, 404);
    // A failed change leaves only the starting snapshot (made before the change was tried).
    const history = await json('root', '/api/admin/knowledge/history', 'GET');
    assert.ok(history.versions.every((v: { by: string }) => v.by === 'system'));
  });
});
