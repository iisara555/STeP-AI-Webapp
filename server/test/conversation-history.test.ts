// Opening an older chat of a stopped Workspace reads the history its runtime saved, without starting a runtime
// (docs/performance/BOTTLENECK_ANALYSIS.md B-13). Synthetic accounts and messages only.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RuntimeManager } from '../src/workspace/manager.ts';
import type { RuntimeDriver } from '../src/workspace/contract.ts';
import {
  CONVERSATION_HISTORY_DIR,
  conversationHistoryFile,
  workspacePaths,
} from '../src/workspace/storage.ts';

function countingDriver() {
  const counts = { starts: 0, messages: 0 };
  const driver: RuntimeDriver = {
    async start(spec) {
      counts.starts++;
      let onExit: (code: number | null) => void = () => {};
      return {
        health: async () => ({ ok: true, workspaceId: spec.workspaceId }),
        call: (async (method: string) => {
          if (method === 'messages') {
            counts.messages++;
            return [{ role: 'user', text: 'จากรันไทม์', index: 0 }];
          }
          return { ok: true };
        }) as never,
        onExit: (listener) => {
          onExit = listener;
        },
        async stop() {
          onExit(0);
        },
      };
    },
  };
  return { driver, counts };
}

const saved = [
  { role: 'user', text: 'สรุปงานประชุม (สังเคราะห์)', index: 0, at: '2026-12-12T00:00:00.000Z' },
  { role: 'assistant', text: 'สรุปแล้ว', index: 1, ms: 1200 },
];

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'step-history-'));
  const { driver, counts } = countingDriver();
  const manager = new RuntimeManager({ dataRoot: root, driver, maxRunning: 2 });
  const ws = await manager.create('alice', { name: 'A' });
  const { dir } = workspacePaths(root, 'alice', ws.id);
  await mkdir(join(dir, CONVERSATION_HISTORY_DIR), { recursive: true });
  return { root, manager, ws, dir, counts };
}

test('a stopped Workspace answers an older chat from its saved history without starting a runtime', async () => {
  const { root, manager, ws, dir, counts } = await setup();
  try {
    await writeFile(conversationHistoryFile(dir, 'sess_1')!, JSON.stringify(saved));
    assert.deepEqual(await manager.messages('alice', ws.id, 'sess_1'), saved);
    assert.equal(counts.starts, 0);
    assert.equal(manager.stats().historyReads, 1);
    // Someone else cannot name it: the Workspace is looked up under the caller's own folder.
    await assert.rejects(manager.messages('bob', ws.id, 'sess_1'), { code: 'WORKSPACE_NOT_FOUND' });
  } finally {
    await manager.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test('a running runtime answers itself, and a missing or unreadable copy falls back to the runtime', async () => {
  const { root, manager, ws, dir, counts } = await setup();
  try {
    // No copy: the runtime starts and answers, as before.
    assert.equal((await manager.messages('alice', ws.id, 'sess_2'))[0].text, 'จากรันไทม์');
    assert.equal(counts.starts, 1);
    // While it runs, it answers even when a copy exists (the copy may be older than the run in progress).
    await writeFile(conversationHistoryFile(dir, 'sess_1')!, JSON.stringify(saved));
    assert.equal((await manager.messages('alice', ws.id, 'sess_1'))[0].text, 'จากรันไทม์');
    await manager.stop('alice', ws.id);
    // A damaged copy is not shown.
    await writeFile(conversationHistoryFile(dir, 'sess_3')!, '[{"role":"system","text":1}]');
    assert.equal((await manager.messages('alice', ws.id, 'sess_3'))[0].text, 'จากรันไทม์');
    assert.equal(counts.starts, 2);
    // A session id that is not a plain file name never reaches the disk.
    assert.equal(conversationHistoryFile(dir, '../workspace'), null);
    assert.equal(manager.stats().historyReads, 0);
  } finally {
    await manager.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test('opening the app starts the first Workspace only into a free slot below the prewarm share', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-prewarm-'));
  const { driver, counts } = countingDriver();
  const manager = new RuntimeManager({ dataRoot: root, driver, maxRunning: 2, prewarmShare: 0.5 });
  const off = new RuntimeManager({ dataRoot: root, driver, maxRunning: 2 });
  try {
    const a = await manager.create('alice', { name: 'A' });
    const b = await manager.create('bob', { name: 'B' });
    off.prewarm('alice', a.id);
    manager.prewarm('alice', a.id);
    for (let i = 0; i < 50 && manager.stats().running < 1; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(manager.stats().running, 1);
    assert.equal(manager.stats().prewarms, 1);
    // Half of two slots is taken: Bob's opening does not start his, and nothing is stopped for it.
    manager.prewarm('bob', b.id);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(manager.stats().running, 1);
    assert.equal(manager.stats().evictions, 0);
    assert.equal(counts.starts, 1);
    // Someone else's Workspace id is not started.
    manager.prewarm('bob', a.id);
    assert.equal(off.stats().prewarms, 0);
  } finally {
    await manager.shutdown();
    await off.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});
