import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RuntimeManager } from '../src/workspace/manager.ts';
import type { RuntimeDriver } from '../src/workspace/contract.ts';
import { RunService } from '../src/gateway/runs.ts';
import { RunStore } from '../src/gateway/run-store.ts';
import { workspaceToolsHost } from '../src/workspace-tools.ts';

function fakeDriver(opts: { onCall?: (method: string) => Promise<unknown> } = {}): RuntimeDriver {
  return {
    async start(spec) {
      let onExit: (code: number | null) => void = () => {};
      return {
        health: async () => ({ ok: true, workspaceId: spec.workspaceId }),
        call: (async (method: string) => {
          if (opts.onCall) return opts.onCall(method);
          if (method === 'newConversation') return { sessionId: `sess_${spec.workspaceId}` };
          if (method === 'ask') {
            return { sessionId: `sess_${spec.workspaceId}`, status: 'review', answer: 'ok', sources: [] };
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
}

test('PERF-003: RuntimeManager FIFO admission queue admits waiting callers once a slot frees', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-perf-queue-'));
  let releaseFirst!: () => void;
  const hold = new Promise<void>((r) => (releaseFirst = r));
  let startedCalls = 0;
  let clock = 1_000_000;
  const driver = fakeDriver({
    onCall: async (method) => {
      if (method === 'newConversation') {
        startedCalls++;
        if (startedCalls <= 2) await hold;
        return { sessionId: `s_${startedCalls}` };
      }
      return { ok: true };
    },
  });
  const manager = new RuntimeManager({
    dataRoot: root,
    driver,
    maxRunning: 2,
    queueTimeoutMs: 5_000,
    maxQueued: 8,
    now: () => clock,
  });
  try {
    const a = await manager.create('alice', { name: 'A' });
    const b = await manager.create('bob', { name: 'B' });
    const c = await manager.create('carol', { name: 'C' });

    const callA = manager.newConversation('alice', a.id);
    const callB = manager.newConversation('bob', b.id);
    for (let i = 0; i < 50 && manager.stats().busy < 2; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(manager.stats().busy, 2);

    // Carol enters the FIFO queue instead of failing immediately with RUNTIME_CAPACITY.
    const callC = manager.newConversation('carol', c.id);
    for (let i = 0; i < 50 && manager.stats().queued < 1; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(manager.stats().queued, 1);

    clock += 100;
    releaseFirst();
    const [resA, resB, resC] = await Promise.all([callA, callB, callC]);
    assert.ok(resA.sessionId && resB.sessionId && resC.sessionId);
    assert.equal(manager.stats().queued, 0);
  } finally {
    await manager.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test('PERF-003: RuntimeManager FIFO queue times out with RUNTIME_CAPACITY when slots stay full', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-perf-qtimeout-'));
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const driver = fakeDriver({
    onCall: async (method) => {
      if (method === 'newConversation') await hold;
      return { sessionId: 's1' };
    },
  });
  const manager = new RuntimeManager({
    dataRoot: root,
    driver,
    maxRunning: 1,
    queueTimeoutMs: 80,
    maxQueued: 4,
  });
  try {
    const a = await manager.create('alice', { name: 'A' });
    const b = await manager.create('bob', { name: 'B' });
    const callA = manager.newConversation('alice', a.id);
    for (let i = 0; i < 50 && manager.stats().busy < 1; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await assert.rejects(() => manager.start('bob', b.id), { code: 'RUNTIME_CAPACITY' });
    release();
    await callA;
  } finally {
    await manager.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test('PERF-003: workspaceToolsHost marks side-effect tools non-readOnly and permits >1 MB doc_outline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-perf-tools-'));
  const filesDir = join(root, 'files');
  await mkdir(filesDir, { recursive: true });
  // Create a 1.5 MB synthetic PDF (> old 1 MB MAX_FILE limit, < new 8 MB MAX_DOC_FILE limit).
  const bigPdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1_500_000, 0x20)]);
  await writeFile(join(filesDir, 'spec-1.5mb.pdf'), bigPdf);

  let documentPrivacyCalledWith = '';
  const host = workspaceToolsHost(
    {
      sessionId: 'sess1',
      query: 'อ่านสารบัญ',
      team: 'default',
      signal: new AbortController().signal,
      contract: { authority: { status: 'ALLOW' }, mode: 'ANSWER' },
      search: async () => '',
      activity: () => {},
    } as never,
    {
      route: async () => ({ routingContract: { authority: { status: 'ALLOW' }, mode: 'ANSWER' } }),
      documentPrivacy: async (path: string) => {
        documentPrivacyCalledWith = path;
        return {
          action: 'pass',
          extractionStatus: 'text-extracted',
          redactedText: '# บทที่ 1\nเนื้อหาทดสอบขนาดใหญ่',
        };
      },
    } as never,
    {
      filesDir,
      privacy: (text) => ({ action: 'pass', redactedText: text }),
    },
  );

  try {
    // True read-only tools remain parallelizable.
    assert.equal(host.readOnly?.({ tool: 'files', input: 'a.md' } as never), true);
    assert.equal(host.readOnly?.({ tool: 'doc_outline', input: 'a.pdf' } as never), true);
    assert.equal(host.readOnly?.({ tool: 'google_workspace', input: 'gmail.list' } as never), true);
    // Side-effecting tools MUST run sequentially (readOnly === false).
    for (const tool of ['sheet_create', 'artifact_save', 'plan', 'plan_update', 'ask_user']) {
      assert.equal(
        host.readOnly?.({ tool, input: 'x' } as never),
        false,
        `${tool} must not be classified as readOnly`,
      );
    }
    assert.equal(host.readOnly?.({ tool: 'google_workspace', input: 'gmail.send' } as never), false);

    // 1.5 MB PDF passes inside() size check in doc_outline (previously failed with CONTEXT_LIMIT).
    const res = (await host.execute(
      { tool: 'doc_outline', input: 'spec-1.5mb.pdf' } as never,
      new AbortController().signal,
    )) as { path: string; sections: unknown[] };
    assert.equal(res.path, 'spec-1.5mb.pdf');
    assert.ok(documentPrivacyCalledWith.endsWith('spec-1.5mb.pdf'));
    assert.ok(Array.isArray(res.sections) && res.sections.length >= 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PERF-001: RunStore persists runs across Gateway restart and marks in-flight runs RUN_INTERRUPTED', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-perf-runstore-'));
  const dbPath = join(root, 'gateway-runs.sqlite');
  let holdResolve!: () => void;
  const holdAsk = new Promise<void>((r) => (holdResolve = r));
  const driver = fakeDriver({
    onCall: async (method) => {
      if (method === 'ask') {
        await holdAsk;
        return { sessionId: 's1', status: 'review', answer: 'done', sources: [] };
      }
      if (method === 'newConversation') return { sessionId: 's1' };
      return { ok: true };
    },
  });

  const store1 = new RunStore(dbPath);
  const manager1 = new RuntimeManager({ dataRoot: root, driver, maxRunning: 2 });
  const runs1 = new RunService(manager1, () => {}, undefined, Date.now, undefined, undefined, store1);
  try {
    const ws = await manager1.create('alice', { name: 'WS' });
    const started = await runs1.start('alice', ws.id, { text: 'งานยาวที่ถูก restart กลางคัน' });
    assert.equal(started.status, 'running');

    // Simulate abrupt Gateway crash/restart while run is still running: close DB before releasing mock ask.
    store1.close();
    holdResolve();
    await manager1.shutdown();

    const store2 = new RunStore(dbPath);
    const manager2 = new RuntimeManager({ dataRoot: root, driver: fakeDriver(), maxRunning: 2 });
    const runs2 = new RunService(manager2, () => {}, undefined, Date.now, undefined, undefined, store2);
    try {
      const recovered = runs2.get('alice', ws.id, started.id);
      assert.equal(recovered.status, 'failed');
      assert.equal(recovered.code, 'RUN_INTERRUPTED');
      assert.ok(recovered.finishedAt);

      const listed = await runs2.list('alice', ws.id);
      assert.equal(listed.length, 1);
      assert.equal(listed[0].id, started.id);
      assert.equal(listed[0].code, 'RUN_INTERRUPTED');

      // Other users cannot read Alice's persisted run metadata.
      assert.throws(() => runs2.get('bob', ws.id, started.id), { code: 'RUN_NOT_FOUND' });
    } finally {
      await manager2.shutdown();
      store2.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('B8/A5: revocation rejects queued work before it can acquire a freed runtime slot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-perf-revoke-queue-'));
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  const manager = new RuntimeManager({
    dataRoot: root,
    maxRunning: 1,
    queueTimeoutMs: 5000,
    driver: fakeDriver({
      onCall: async () => {
        if (++calls === 1) await hold;
        return { sessionId: 'synthetic' };
      },
    }),
  });
  try {
    const a = await manager.create('alice', { name: 'A' });
    const b = await manager.create('bob', { name: 'B' });
    const c = await manager.create('carol', { name: 'C' });
    const first = manager.newConversation('alice', a.id);
    for (let i = 0; i < 100 && manager.stats().busy < 1; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(manager.stats().busy, 1);
    const revoked = assert.rejects(manager.newConversation('bob', b.id), { code: 'UNAUTHENTICATED' });
    const allowed = manager.newConversation('carol', c.id);
    for (let i = 0; i < 100 && manager.stats().queued < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(manager.stats().queued, 2);
    manager.cancelQueuedUser('bob');
    await revoked;
    assert.equal(manager.stats().queued, 1);
    release();
    await Promise.all([first, allowed]);
    assert.equal(calls, 2);
    assert.equal(manager.stats().queued, 0);
  } finally {
    release();
    await manager.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});
