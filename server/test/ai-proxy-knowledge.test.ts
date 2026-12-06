import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Authenticator } from '../src/gateway/auth.ts';
import { AiGatewayConfig } from '../src/ai-proxy/config.ts';
import { knowledgeFeed } from '../src/ai-proxy/knowledge-feed.ts';
import { UsageLedger } from '../src/ai-proxy/ledger.ts';
import { createAiProxy } from '../src/ai-proxy/proxy.ts';
import { KnowledgeService } from '../src/gateway/knowledge.ts';
import { KnowledgePackManager } from '../../harness/desktop/electron/knowledge-pack.ts';
import { defaultPolicy } from '../../harness/desktop/electron/policy.ts';

// Synthetic people and documents only; no AI provider is called.
const STAFF = { userId: 'g1001', email: 'staff@step.example', admin: false };
const authenticate: Authenticator = async (header) => (header === 'Bearer staff' ? STAFF : null);
const CONFIG = AiGatewayConfig.parse({
  models: [
    { id: 'step-chat', label: 'งานทั่วไป', upstream: 'synthetic/model', price: { input: 0, output: 0 } },
  ],
  budget: { orgMonthlyUsd: 1, userMonthlyUsd: 1 },
});

async function withFeed(
  fn: (g: {
    url: string;
    webData: string;
    knowledge: KnowledgeService;
    desktopData: string;
  }) => Promise<void>,
) {
  const webData = await mkdtemp(join(tmpdir(), 'step-feed-web-'));
  const aiData = await mkdtemp(join(tmpdir(), 'step-feed-ai-'));
  const desktopData = await mkdtemp(join(tmpdir(), 'step-feed-desktop-'));
  const server = createAiProxy({
    authenticate,
    invited: () => new Set([STAFF.email]),
    config: async () => CONFIG,
    ledger: new UsageLedger(aiData),
    key: 'sk-or-v1-synthetic',
    knowledge: knowledgeFeed(webData),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    await fn({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      webData,
      knowledge: new KnowledgeService({ dataRoot: webData }),
      desktopData,
    });
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    for (const dir of [webData, aiData, desktopData]) await rm(dir, { recursive: true, force: true });
  }
}

/** Desktop's own Knowledge Pack manager, sending the employee's sign-in the way "AI ขององค์กร" does. */
function desktopPack(dir: string, authorization?: string) {
  const fetcher: typeof fetch = (input, init) =>
    fetch(input, { ...init, headers: authorization ? { authorization } : {} });
  return new KnowledgePackManager(
    join(dir, 'knowledge-pack'),
    join(import.meta.dirname, '../../harness'),
    defaultPolicy,
    {
      allowLocalHttp: true,
      fetcher,
    },
  );
}

test('Desktop installs the web-edited knowledge from the AI gateway and verifies every file', async () => {
  await withFeed(async ({ url, knowledge, desktopData }) => {
    // Nothing managed on the server yet: 404, so Desktop keeps its usual source.
    const before = await fetch(`${url}/v1/knowledge/manifest.json`, {
      headers: { authorization: 'Bearer staff' },
    });
    assert.equal(before.status, 404);
    assert.equal((await before.json()).error.code, 'knowledge_not_managed');

    await knowledge.editor.save(
      undefined,
      {
        title: 'ระเบียบทดสอบสังเคราะห์สำหรับ Desktop',
        keywords: ['ทดสอบ'],
        content: '# ระเบียบทดสอบ\n\nข้อความสังเคราะห์ที่ Desktop ต้องได้รับ\n',
      },
      'admin@step.example',
    );

    const pack = desktopPack(desktopData, 'Bearer staff');
    const status = await pack.refresh({ manifestUrl: `${url}/v1/knowledge/manifest.json` });
    assert.equal(status.updated, true);
    assert.equal(status.packVersion, 'org-2');
    const catalog = await pack.overlayDocumentCatalog();
    const doc = catalog?.find((d) => d.title === 'ระเบียบทดสอบสังเคราะห์สำหรับ Desktop');
    assert.ok(doc);
    assert.match(await readFile(join(pack.activeRoot(), doc.path), 'utf8'), /Desktop ต้องได้รับ/);

    // Unchanged on the server: nothing downloaded again.
    const again = await pack.refresh({ manifestUrl: `${url}/v1/knowledge/manifest.json` });
    assert.equal(again.updated, false);
  });
});

test('the feed needs an invited sign-in and serves only files the active manifest lists', async () => {
  await withFeed(async ({ url, knowledge, desktopData }) => {
    await knowledge.editor.save(
      undefined,
      { title: 'เอกสารที่จะเลิกใช้ (สังเคราะห์)', keywords: [], content: '# เลิกใช้\n\nข้อความสังเคราะห์\n' },
      'admin@step.example',
    );
    const id = (await knowledge.list()).documents.find((d) => d.title.startsWith('เอกสารที่จะเลิกใช้'))!.id;
    const path = `docs/knowledge/${id}.md`;
    const get = (p: string, authorization?: string) =>
      fetch(`${url}/v1/knowledge/${p}`, authorization ? { headers: { authorization } } : {});

    assert.equal((await get('manifest.json')).status, 401);
    assert.equal((await get('manifest.json', 'Bearer stranger')).status, 401);
    assert.equal((await get(path, 'Bearer staff')).status, 200);

    await knowledge.editor.withdraw(id, 'admin@step.example');
    // The file is still on the server for restoring, but no longer handed out.
    assert.equal((await get(path, 'Bearer staff')).status, 404);
    assert.equal((await get('pack-meta.json', 'Bearer staff')).status, 404);
    assert.equal((await get('docs/knowledge/../../version.json', 'Bearer staff')).status, 404);

    // Desktop's checks refuse a feed reached without the sign-in.
    await assert.rejects(
      desktopPack(desktopData).refresh({ manifestUrl: `${url}/v1/knowledge/manifest.json` }),
      /KNOWLEDGE_PACK_DOWNLOAD_FAILED/,
    );
  });
});
