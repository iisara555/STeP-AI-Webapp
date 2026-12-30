import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HARNESS_ROOT } from '../src/engine.ts';
import { WorkspaceError } from '../src/workspace/contract.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { processDriver } from '../src/workspace/process-driver.ts';
import { workspacePaths } from '../src/workspace/storage.ts';

const TOKEN = 'synthetic-token-for-tests';

/**
 * A loopback OpenAI-compatible endpoint: records what each Workspace runtime sends and streams a fixed answer.
 * Nothing leaves the machine. `hold` keeps a request open until released, to stand for a long job.
 */
async function syntheticProvider() {
  const requests: {
    authorization?: string;
    model?: string;
    maxTokens?: number;
    prompt: string;
    system: string;
    /** Picture parts the request carried (OpenAI image_url). */
    images: string[];
  }[] = [];
  let hold: Promise<void> | undefined;
  /** A test may answer for the AI, e.g. with a tool request; undefined falls back to the fixed answers. */
  let script: ((system: string, prompt: string) => string | undefined) | undefined;
  /** GET /v1/status calls (the AI gateway's live status, ai-status.ts), with what each asked for. */
  const statusRequests: { authorization?: string; url: string }[] = [];
  const server = createServer(async (req: IncomingMessage, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/v1/status')) {
      statusRequests.push({ authorization: req.headers.authorization, url: req.url });
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          model: {
            id: 'synthetic',
            label: 'งานทั่วไป',
            name: 'Synthetic: Model 1 Flash',
            upstream: 'synthetic/model-1-flash',
            maxOutputTokens: 32000,
          },
          pictures: { name: 'Synthetic: Reader', upstream: 'synthetic/reader' },
          fallback: null,
          thinking: { levels: ['low', 'medium', 'high'] },
          usage: { month: '2026-12', spentUsd: 0.12, capUsd: 3, requests: 7, thbPerUsd: 33, spentThb: 4 },
        }),
      );
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    // A turn with pictures has content parts; the tests read its text and count its pictures.
    const parts = (parsed.messages as { role: string; content: unknown }[]).map((m) => ({
      role: m.role,
      parts: Array.isArray(m.content)
        ? (m.content as { type: string; text?: string; image_url?: { url: string } }[])
        : [],
      content: Array.isArray(m.content)
        ? (m.content as { type: string; text?: string }[])
            .filter((p) => p.type === 'text')
            .map((p) => p.text ?? '')
            .join('\n')
        : String(m.content),
    }));
    const messages = parts.map(({ role, content }) => ({ role, content }));
    requests.push({
      images: parts.flatMap((m) =>
        m.parts.filter((p) => p.type === 'image_url').map((p) => p.image_url!.url),
      ),
      authorization: req.headers.authorization,
      model: parsed.model,
      maxTokens: parsed.max_tokens,
      prompt: messages.find((m) => m.role === 'user')?.content ?? '',
      system: messages.find((m) => m.role === 'system')?.content ?? '',
    });
    await hold;
    // A drafting run is answered as Desktop's document contract asks: the document, then the review notes.
    const drafting = messages.some(
      (m) => m.role === 'system' && m.content.includes('<document_tool_contract>'),
    );
    const scripted = script?.(
      messages.find((m) => m.role === 'system')?.content ?? '',
      messages.find((m) => m.role === 'user')?.content ?? '',
    );
    const content = scripted
      ? scripted
      : drafting
        ? '<document_draft>\n# บันทึกข้อความ\n\nเรื่อง ขอใช้ห้องประชุม (ข้อมูลสังเคราะห์)\n</document_draft>\n<document_review>\nตรวจวันที่ก่อนส่ง\n</document_review>'
        : 'คำตอบทดสอบ';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    requests,
    statusRequests,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    hold(until: Promise<void>) {
      hold = until;
    },
    script(answer: typeof script) {
      script = answer;
    },
    close: () => new Promise((done) => server.close(done)),
  };
}

async function withWorkspaces(
  fn: (
    manager: RuntimeManager,
    provider: Awaited<ReturnType<typeof syntheticProvider>>,
    dataRoot: string,
    clock: { now: number },
  ) => Promise<void>,
  local?: Awaited<ReturnType<typeof syntheticProvider>>,
  extraGrant: { documentModel?: string; maxOutputTokens?: number; contextWindow?: number } = {},
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-workspaces-'));
  const provider = await syntheticProvider();
  const clock = { now: Date.now() };
  const manager = new RuntimeManager({
    dataRoot,
    driver: processDriver(),
    now: () => clock.now,
    grant: () => ({
      baseUrl: provider.baseUrl,
      model: 'synthetic',
      token: TOKEN,
      ...extraGrant,
      ...(local
        ? { local: { baseUrl: local.baseUrl, model: 'synthetic-local', token: 'synthetic-local-secret' } }
        : {}),
    }),
  });
  try {
    await fn(manager, provider, dataRoot, clock);
  } finally {
    await manager.shutdown();
    await provider.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

const firstDocument = (prompt: string) =>
  /<organization_knowledge>[\s\S]*?\[([a-z0-9-]+)\]/.exec(prompt)?.[1] ?? null;

/**
 * Questions about current public facts. An OpenAI-compatible endpoint has no live web search; with the Workspace tool
 * loop (2026-11-22) they no longer stop with PROVIDER_CAPABILITY_UNSUPPORTED. They reach their STeP document like the
 * rest, and the AI is told that this Workspace cannot look current facts up, so it says so instead of guessing.
 */
const CURRENT_PUBLIC_FACTS = ['วันหยุดราชการปีนี้'];

test('the staff-question corpus reaches the right document through a Workspace runtime process', async () => {
  const { questions } = JSON.parse(
    await readFile(join(HARNESS_ROOT, 'desktop/eval/knowledge-questions.json'), 'utf8'),
  ) as { questions: { q: string; doc: string | string[] }[] };
  assert.equal(questions.length, 61);
  await withWorkspaces(async (manager, provider) => {
    const w = await manager.create('alice', { name: 'คำถามพนักงาน' });
    const misses: string[] = [];
    for (const { q, doc } of questions) {
      provider.requests.length = 0;
      const result = await manager.ask('alice', w.id, { text: q });
      if (CURRENT_PUBLIC_FACTS.includes(q)) {
        assert.equal(result.status, 'review', `${q}: ${result.code}`);
        // The answering request carries the instruction. Since the 16 Dec 2569 special holiday reached
        // hr-service-channels (desktop-v0.6.65), an answer check against that document can follow it.
        const answering = provider.requests.find((r) => !r.system.startsWith('You check an AI answer'));
        assert.match(answering!.system, /cannot look them up now/);
      }
      const found = provider.requests.length ? firstDocument(provider.requests.at(-1)!.prompt) : null;
      const ok = doc === 'none' ? found === null : [doc].flat().includes(found ?? '');
      if (!ok)
        misses.push(
          `${q} => ${found ?? 'nothing'} [${result.status} ${result.code ?? ''}] (expected ${[doc].flat().join(' or ')})`,
        );
    }
    assert.equal(
      misses.length,
      0,
      `${questions.length - misses.length}/${questions.length}:\n${misses.join('\n')}`,
    );
  });
});

test('the check of an answer reaches the web, also from a stopped Workspace, and the run leaves its numbers', async () => {
  await withWorkspaces(async (manager, provider, dataRoot) => {
    provider.script((system) =>
      system.startsWith('You check an AI answer')
        ? JSON.stringify({ unsupported: [{ claim: 'ลาได้ 99 วัน', reason: 'เอกสารไม่ได้ระบุ' }] })
        : undefined,
    );
    const w = await manager.create('alice', { name: 'A' });
    const { sessionId } = await manager.ask('alice', w.id, { text: 'ติดต่อฝ่ายบุคคลช่องทางไหน' });
    const checked = async () => (await manager.messages('alice', w.id, sessionId)).at(-1)!;
    let answer = await checked();
    for (let n = 0; n < 100 && !answer.check; n++) {
      assert.ok(answer.checkPending, 'a check under way says so');
      await new Promise((done) => setTimeout(done, 50));
      answer = await checked();
    }
    const expected = { unsupported: [{ claim: 'ลาได้ 99 วัน', reason: 'เอกสารไม่ได้ระบุ' }] };
    assert.deepEqual(answer.check, expected);
    assert.equal(answer.checkPending, undefined);
    await manager.stop('alice', w.id);
    assert.deepEqual((await checked()).check, expected, 'read from the saved history');

    const { dir } = workspacePaths(dataRoot, 'alice', w.id);
    const text = await readFile(join(dir, 'run-stats.jsonl'), 'utf8');
    const [line, ...more] = text.trim().split('\n');
    assert.equal(more.length, 0);
    const stats = JSON.parse(line);
    assert.equal(stats.outcome, 'review');
    assert.ok(stats.ms >= 0 && stats.calls.some((c: any) => c.kind === 'answer'));
    assert.ok(!text.includes('ฝ่ายบุคคล') && !text.includes(sessionId), 'no text and no conversation id');
  });
});

test('a conversation survives a stop and continues after resume; the token never reaches disk', async () => {
  await withWorkspaces(async (manager, provider, dataRoot) => {
    const w = await manager.create('alice', { name: 'A' });
    const first = await manager.ask('alice', w.id, { text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย' });
    assert.equal(first.status, 'review', String(first.code));
    assert.equal(first.answer, 'คำตอบทดสอบ');
    assert.equal(provider.requests.at(-1)!.authorization, `Bearer ${TOKEN}`);

    await manager.stop('alice', w.id);
    assert.equal((await manager.get('alice', w.id)).state, 'stopped');
    // Asking a stopped Workspace resumes it from its folder.
    const second = await manager.ask('alice', w.id, { text: 'ขออีกสามชื่อ', sessionId: first.sessionId });
    assert.equal(second.status, 'review', String(second.code));
    assert.equal(second.sessionId, first.sessionId);
    assert.deepEqual(
      (await manager.conversations('alice', w.id)).map((c) => c.id),
      [first.sessionId],
    );

    await manager.stop('alice', w.id);
    // A stopped Workspace is listed from its own index, without waking its runtime.
    assert.deepEqual(
      (await manager.conversations('alice', w.id)).map((c) => [c.id, c.status]),
      [[first.sessionId, 'review']],
    );
    assert.equal((await manager.get('alice', w.id)).state, 'stopped');
    const db = await readFile(join(workspacePaths(dataRoot, 'alice', w.id).dir, 'workspace.sqlite'));
    assert.equal(db.includes(TOKEN), false, 'token written to workspace.sqlite');
  });
});

test('the answer length the Gateway grants reaches the AI request instead of the 8,192 default', async () => {
  await withWorkspaces(
    async (manager, provider) => {
      const w = await manager.create('alice', { name: 'A' });
      const answer = await manager.ask('alice', w.id, { text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย' });
      assert.equal(answer.status, 'review', String(answer.code));
      assert.equal(provider.requests.at(-1)!.maxTokens, 32000);
    },
    undefined,
    { maxOutputTokens: 32000 },
  );
});

test('the context window the Gateway grants keeps a long chat whole instead of shortening it at 48,000 tokens', async () => {
  // Two synthetic attachments of about 23,000 Thai characters each: more than the 48,000-token default budget, within
  // the budget of a 128,000-token window (60% of it, shared with the system prompt, which grew with the answer-shape
  // rule in desktop-v0.6.66). The end of the first one reaches the AI only when the conversation is not shortened.
  const file = (marker: string) => 'ข้อมูลสังเคราะห์สำหรับทดสอบการเก็บบทสนทนายาว '.repeat(500) + marker;
  const turns = async (contextWindow?: number) => {
    let sent = '';
    await withWorkspaces(
      async (manager, provider) => {
        const w = await manager.create('alice', { name: 'แชตยาว' });
        const first = await manager.ask('alice', w.id, {
          text: 'เก็บเอกสารนี้ไว้ก่อน',
          sourceText: file('ท้ายเอกสารแรก-ก๑'),
        });
        assert.equal(first.status, 'review', String(first.code));
        const second = await manager.ask('alice', w.id, {
          text: 'นี่เอกสารที่สอง',
          sessionId: first.sessionId,
          sourceText: file('ท้ายเอกสารที่สอง-ข๒'),
        });
        assert.equal(second.status, 'review', String(second.code));
        const third = await manager.ask('alice', w.id, {
          text: 'สรุปทั้งสองฉบับ',
          sessionId: first.sessionId,
        });
        assert.equal(third.status, 'review', String(third.code));
        const last = provider.requests.at(-1)!;
        sent = last.system + last.prompt;
      },
      undefined,
      contextWindow ? { contextWindow, maxOutputTokens: 32000 } : { maxOutputTokens: 32000 },
    );
    return sent;
  };
  const whole = await turns(128_000);
  assert.ok(whole.includes('ท้ายเอกสารแรก-ก๑') && whole.includes('ท้ายเอกสารที่สอง-ข๒'));
  const shortened = await turns();
  assert.ok(!shortened.includes('ท้ายเอกสารแรก-ก๑'), 'without a window the first attachment is shortened');
});

test('Local LLM and organization AI can run concurrently and switch on a follow-up', async () => {
  const local = await syntheticProvider();
  local.script(() => 'คำตอบจาก Local LLM');
  try {
    await withWorkspaces(async (manager, organization, dataRoot) => {
      const w = await manager.create('alice', { name: 'สองแหล่ง AI' });
      const [localTurn, organizationTurn] = await Promise.all([
        manager.ask('alice', w.id, { text: 'สวัสดี', aiSource: 'local' }),
        manager.ask('alice', w.id, { text: 'สวัสดี', aiSource: 'organization' }),
      ]);
      assert.equal(localTurn.answer, 'คำตอบจาก Local LLM', localTurn.code ?? '');
      assert.equal(organizationTurn.answer, 'คำตอบทดสอบ', organizationTurn.code ?? '');
      assert.ok(
        local.requests.length &&
          local.requests.every((r) => r.authorization === 'Bearer synthetic-local-secret'),
      );
      assert.ok(
        organization.requests.length &&
          organization.requests.every((r) => r.authorization === 'Bearer ' + TOKEN),
      );
      const count = local.requests.length;
      const result = await manager.ask('alice', w.id, {
        text: 'ช่วยอธิบายเพิ่ม',
        sessionId: localTurn.sessionId,
      });
      assert.equal(result.answer, 'คำตอบทดสอบ', result.code ?? '');
      assert.equal(local.requests.length, count);
      assert.ok(
        (await manager.messages('alice', w.id, localTurn.sessionId)).some((m) => m.text === localTurn.answer),
      );
      const database = await readFile(join(workspacePaths(dataRoot, 'alice', w.id).dir, 'workspace.sqlite'));
      assert.equal(database.includes('synthetic-local-secret'), false);
    }, local);
  } finally {
    await local.close();
  }
});

test('Desktop’s row actions and answer ratings: rename, pin, rate, delete; they survive a stop', async () => {
  await withWorkspaces(async (manager) => {
    const w = await manager.create('alice', { name: 'A' });
    const first = await manager.ask('alice', w.id, { text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย' });
    assert.equal(first.status, 'review', String(first.code));
    const id = first.sessionId;
    const shown = await manager.messages('alice', w.id, id);
    const answer = shown.find((m) => m.role === 'assistant')!;
    assert.equal(typeof answer.index, 'number');
    assert.equal(typeof answer.ms, 'number', 'the answer keeps how long it took');

    const renamed = await manager.editConversation('alice', w.id, { sessionId: id, title: 'ชื่องานสัมมนา' });
    assert.equal(renamed.title, 'ชื่องานสัมมนา');
    const pinned = await manager.editConversation('alice', w.id, { sessionId: id, pinned: true });
    assert.equal(pinned.pinned, true);
    assert.deepEqual(
      await manager.feedback('alice', w.id, { sessionId: id, index: answer.index!, rating: 'fix' }),
      {
        rating: 'fix',
      },
    );
    // Only an answer can be rated.
    const request = shown.find((m) => m.role === 'user')!;
    await assert.rejects(
      manager.feedback('alice', w.id, { sessionId: id, index: request.index!, rating: 'good' }),
      /INVALID_INPUT/,
    );

    await manager.stop('alice', w.id);
    const listed = await manager.conversations('alice', w.id);
    assert.deepEqual(
      listed.map((c) => [c.title, c.pinned]),
      [['ชื่องานสัมมนา', true]],
      'the index keeps the name and pin while stopped',
    );
    assert.equal(
      (await manager.messages('alice', w.id, id)).find((m) => m.index === answer.index)?.feedback,
      'fix',
    );

    await manager.deleteConversation('alice', w.id, id);
    assert.deepEqual(await manager.conversations('alice', w.id), []);
    await assert.rejects(manager.messages('alice', w.id, id), /CONVERSATION_NOT_FOUND/);
  });
});

test('fork keeps the transcript and current draft in the owner’s workspace, and edits the copy independently', async () => {
  await withWorkspaces(async (manager, provider) => {
    const w = await manager.create('alice', { name: 'ต้นฉบับ' });
    const other = await manager.create('alice', { name: 'อีกพื้นที่' });
    const { sessionId } = await manager.ask('alice', w.id, { text: 'ช่วยคิดชื่องานสัมมนา' });
    await manager.saveDraft('alice', w.id, { sessionId, text: 'ร่างแรก', revision: 0 });
    const count = provider.requests.length;
    const copy = await manager.forkConversation('alice', w.id, sessionId);
    assert.notEqual(copy.sessionId, sessionId);
    assert.deepEqual(
      await manager.messages('alice', w.id, copy.sessionId),
      await manager.messages('alice', w.id, sessionId),
    );
    assert.deepEqual(
      await manager.draft('alice', w.id, copy.sessionId),
      await manager.draft('alice', w.id, sessionId),
    );
    await manager.saveDraft('alice', w.id, { ...copy, text: 'ฉบับแก้ไข', revision: 1 });
    assert.equal((await manager.draft('alice', w.id, sessionId)).text, 'ร่างแรก');
    await manager.stop('alice', w.id);
    assert.equal(
      (await manager.conversations('alice', w.id)).find((s) => s.id === copy.sessionId)?.status,
      'idle',
    );
    await assert.rejects(manager.forkConversation('bob', w.id, sessionId), /WORKSPACE_NOT_FOUND/);
    await assert.rejects(manager.forkConversation('alice', other.id, sessionId), /CONVERSATION_NOT_FOUND/);
    assert.equal(provider.requests.length, count);
  });
});

test('a scheduled task drafts in a fresh conversation named after it, filed under งานตั้งเวลา', async () => {
  await withWorkspaces(async (manager) => {
    const w = await manager.create('alice', { name: 'A' });
    const { sessionId } = await manager.newConversation('alice', w.id);
    const done = await manager.ask('alice', w.id, {
      text: 'ร่างสรุปงานที่ต้องทำวันนี้ (ข้อมูลสังเคราะห์)',
      sessionId,
      scheduled: { title: 'สรุปงานเช้า' },
    });
    assert.equal(done.status, 'review', String(done.code));
    const listed = (await manager.conversations('alice', w.id)).find((c) => c.id === sessionId);
    assert.equal(listed?.title, 'สรุปงานเช้า');
    // A conversation that already has messages is never taken over by a schedule.
    await assert.rejects(
      manager.ask('alice', w.id, { text: 'อีกครั้ง', sessionId, scheduled: { title: 'ซ้ำ' } }),
      /INVALID_INPUT/,
    );
  });
});

test('draft revisions retain the source, pending text and separate replies after restart', async () => {
  await withWorkspaces(async (manager, provider) => {
    const w = await manager.create('alice', { name: 'A' });
    const { sessionId } = await manager.newConversation('alice', w.id);
    const ask = (text: string) =>
      manager.ask('alice', w.id, {
        sessionId,
        text,
        skill: 'thai-official-documents',
        documentTool: 'memo',
      });
    await manager.ask('alice', w.id, { sessionId, text: 'ต้นเรื่อง SyntheticOrchid' });
    const first = await ask('ช่วยร่างบันทึกข้อความตามต้นเรื่อง');
    assert.match(provider.requests.at(-1)!.prompt, /SyntheticOrchid/);
    provider.script((system) =>
      system.includes('<document_tool_contract>')
        ? '<document_draft>บันทึกข้อความ\n\nเรื่อง ฉบับปรับปรุง</document_draft>\n<document_review>ตรวจวันที่</document_review>'
        : undefined,
    );
    const next = await ask('แก้ไขร่างเดิมให้กระชับ');
    assert.match(next.answer ?? '', /<document_draft>[\s\S]*ฉบับปรับปรุง/);
    const prompt = provider.requests.at(-1)!.prompt;
    assert.match(prompt, /SyntheticOrchid/);
    assert.match(prompt, /<current_draft>[\s\S]*ขอใช้ห้องประชุม/);
    await manager.stop('alice', w.id);
    const replies = (await manager.messages('alice', w.id, sessionId)).filter((m) => m.draftSummary);
    assert.deepEqual(
      replies.map((m) => m.text),
      [first.answer, next.answer],
    );
    const third = await manager.ask('alice', w.id, {
      sessionId,
      text: 'ช่วยร่างประกาศหน่วยงานสังเคราะห์ฉบับใหม่',
      documentTool: 'other',
      documentVariant: 'announcement',
    });
    assert.equal(third.status, 'review', String(third.code));
    const all = (await manager.messages('alice', w.id, sessionId)).filter((m) => m.draftSummary);
    assert.deepEqual(
      all.map((m) => [m.documentTool, m.documentVariant]),
      [
        ['memo', undefined],
        ['memo', undefined],
        ['other', 'announcement'],
      ],
    );
    await assert.rejects(
      manager.saveDraft('alice', w.id, { sessionId, text: 'Invalid', revision: 0, sourceIndex: 0 }),
      /INVALID_INPUT/,
    );
    await manager.saveDraft('alice', w.id, {
      sessionId,
      text: 'Saved revision',
      revision: 0,
      sourceIndex: all[0].index,
    });
    await manager.stop('alice', w.id);
    assert.equal((await manager.draft('alice', w.id, sessionId)).sourceIndex, all[0].index);
    assert.equal((await manager.draft('alice', w.id, sessionId)).documentTool, 'memo');
    const resumed = await ask('แก้เนื้อหาให้เป็นทางการ');
    assert.equal(resumed.status, 'review', String(resumed.code));
    const latest = provider.requests.at(-1)!.prompt;
    assert.match(latest, /<current_draft>[\s\S]*Saved revision/);
    assert.match(latest, /ช่วยร่างบันทึกข้อความตามต้นเรื่อง/);
    const restored = (await manager.messages('alice', w.id, sessionId)).filter((m) => m.draftSummary);
    assert.deepEqual(
      restored.map((m) => m.documentTool),
      ['memo', 'memo', 'other', 'memo'],
    );
    assert.equal(restored[2].text, third.answer);
  });
});

test('a drafting page’s document is drafted, kept with its conversation and saved only on the latest revision', async () => {
  await withWorkspaces(async (manager, _provider) => {
    const w = await manager.create('alice', { name: 'A' });
    const { sessionId } = await manager.newConversation('alice', w.id);
    const initial = await manager.draft('alice', w.id, sessionId);
    assert.equal(initial.text, '');
    assert.equal(initial.revision, 0);

    // The drafting page hands over its form as the first draft, then asks for the document.
    const start = await manager.saveDraft('alice', w.id, {
      sessionId,
      text: 'เรื่อง ขอใช้ห้องประชุม',
      revision: 0,
    });
    assert.equal(start.revision, 1);
    const drafted = await manager.ask('alice', w.id, {
      text: 'ช่วยร่างบันทึกข้อความขอใช้ห้องประชุม',
      sessionId,
      skill: 'thai-official-documents',
      documentTool: 'memo',
    });
    assert.equal(drafted.status, 'review', String(drafted.code));
    // The reply is the proposed document itself, which the web stages for review, not the engine's summary line.
    assert.match(drafted.answer ?? '', /<document_draft>[\s\S]*บันทึกข้อความ[\s\S]*<\/document_draft>/);
    assert.match(drafted.answer ?? '', /<document_review>[\s\S]*ตรวจวันที่ก่อนส่ง[\s\S]*<\/document_review>/);
    const shown = await manager.messages('alice', w.id, sessionId);
    assert.equal(shown.at(-1)?.text, drafted.answer, 'a reopened task still shows the proposed document');
    assert.equal((await manager.draft('alice', w.id, sessionId)).documentTool, 'memo');

    // Saving on the revision it was read at works; an edit made on an older one is refused, not merged.
    const saved = await manager.saveDraft('alice', w.id, { sessionId, text: 'ฉบับแก้ไข', revision: 1 });
    assert.equal(saved.text, 'ฉบับแก้ไข');
    assert.equal(saved.revision, 2);
    assert.equal(saved.documentTool, 'memo');
    assert.deepEqual(
      saved.versions?.map(({ revision }) => revision),
      [1, 0],
    );
    await assert.rejects(
      manager.saveDraft('alice', w.id, { sessionId, text: 'ฉบับเก่า', revision: 1 }),
      /DRAFT_CONFLICT/,
    );
    await manager.stop('alice', w.id);
    assert.equal(
      (await manager.draft('alice', w.id, sessionId)).text,
      'ฉบับแก้ไข',
      'the draft survives a stop',
    );
    await assert.rejects(manager.draft('alice', w.id, 'no-such-conversation'), /CONVERSATION_NOT_FOUND/);
  });
});

test('rich drafts, images and versions are persisted and scoped to the owning task', async () => {
  await withWorkspaces(async (manager) => {
    const w = await manager.create('alice', { name: 'Drafts' });
    const { sessionId } = await manager.newConversation('alice', w.id);
    const other = await manager.newConversation('alice', w.id);
    const data =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4f5wTAASYAdCX+d6sAAAAAElFTkSuQmCC';
    const image = await manager.addDraftImage('alice', w.id, { sessionId, data });
    const document = {
      type: 'doc',
      content: [
        { type: 'title', content: [{ type: 'text', text: 'ร่างตัวอย่าง', marks: [{ type: 'bold' }] }] },
        { type: 'image', attrs: { ...image, widthCm: 8, alt: 'รูปตัวอย่าง' } },
        { type: 'caption', content: [{ type: 'text', text: 'คำบรรยาย' }] },
        { type: 'pageBreak' },
      ],
    };
    const rich = await manager.saveDraft('alice', w.id, { sessionId, revision: 0, text: '', document });
    assert.deepEqual(rich.document, document);
    assert.match(rich.text, /\*\*ร่างตัวอย่าง\*\*/);
    await assert.rejects(
      manager.draftImage('alice', w.id, { ...other, assetId: image.assetId }),
      /DOCUMENT_IMAGE_NOT_FOUND/,
    );
    await assert.rejects(
      manager.draftImage('bob', w.id, { sessionId, assetId: image.assetId }),
      /WORKSPACE_NOT_FOUND/,
    );
    await assert.rejects(
      manager.saveDraft('alice', w.id, { ...other, revision: 0, text: '', document }),
      /DOCUMENT_IMAGE_NOT_FOUND/,
    );
    await manager.saveDraft('alice', w.id, { sessionId, revision: 1, text: 'ฉบับถัดไป' });
    await manager.stop('alice', w.id);
    assert.deepEqual(
      (await manager.draftVersion('alice', w.id, { sessionId, revision: 1 })).document,
      document,
    );
    assert.deepEqual(await manager.draftImage('alice', w.id, { sessionId, assetId: image.assetId }), {
      data,
      width: 1,
      height: 1,
    });
    const copy = await manager.forkConversation('alice', w.id, sessionId);
    const forked = await manager.draftVersion('alice', w.id, { ...copy, revision: 1 });
    const copyAssetId = forked.document?.content?.[1].attrs?.assetId;
    assert.ok(copyAssetId && copyAssetId !== image.assetId);
    assert.equal((await manager.draftImage('alice', w.id, { ...copy, assetId: copyAssetId })).data, data);
  });
});

test('a Skill edited or withdrawn on the web is what the AI chooses from and reads, from the next run on', async () => {
  await withWorkspaces(async (manager, provider) => {
    const ws = await manager.create('alice', { name: 'Workspace ของ Alice' });
    const original = await readFile(join(HARNESS_ROOT, 'skills/pm/meeting-summary/SKILL.md'), 'utf8');
    const originalLine = original
      .split('\n')
      .filter((line) => line.length > 60 && !line.startsWith('description:'))
      .at(-1)!;
    const ask = async (skill?: string) => {
      const from = provider.requests.length;
      const { status } = await manager.ask('alice', ws.id, {
        text: 'ช่วยสรุปประชุมนี้ให้หน่อย',
        ...(skill ? { skill } : {}),
      });
      assert.equal(status, 'review');
      return provider.requests.slice(from).map((r) => `${r.system}\n${r.prompt}`);
    };
    // The AI picks the meeting Skill by itself whenever its catalog offers it.
    provider.script((system) =>
      system.includes('<skill_catalog>')
        ? JSON.stringify({
            skillId: system.includes('"meeting-summary"') ? 'meeting-summary' : null,
            reason: 'synthetic',
          })
        : undefined,
    );
    const before = await ask();
    assert.ok(before.at(-1)!.includes(originalLine));

    const edited = {
      key: 'meeting-summary',
      title: 'สรุปประชุมแบบใหม่',
      description: 'คำอธิบายใหม่ของ Skill (สังเคราะห์)',
      instructions: 'กติกาใหม่สังเคราะห์ 4821: ขึ้นต้นด้วยมติ',
    };
    manager.orgSkills = async () => ({ withdrawn: [], edited: [edited] });
    for (const requests of [await ask(), await ask('meeting-summary')]) {
      assert.match(requests.at(-1)!, /# สรุปประชุมแบบใหม่\s+กติกาใหม่สังเคราะห์ 4821/);
      assert.ok(!requests.at(-1)!.includes(originalLine));
    }

    manager.orgSkills = async () => ({ withdrawn: ['meeting-summary'], edited: [] });
    const withdrawn = await ask();
    assert.ok(withdrawn.every((request) => !request.includes(originalLine)));
    assert.ok(withdrawn.every((request) => !request.includes('"meeting-summary"')));

    manager.orgSkills = async () => undefined;
    assert.ok((await ask()).at(-1)!.includes(originalLine));
  });
});

// As on Desktop (policy chatClarification): a first message that fits several Skills making different work gets one
// question on the ask_user card; the option picked is the Skill the answer follows. Later messages are never asked.
test('a first message that fits several Skills asks once which work is meant, then follows the pick', async () => {
  await withWorkspaces(async (manager, provider) => {
    const ws = await manager.create('alice', { name: 'Ask' });
    const planner = await readFile(join(HARNESS_ROOT, 'skills/creative/event-planner-pro/SKILL.md'), 'utf8');
    const plannerLine = planner
      .split('\n')
      .filter((line) => line.length > 60 && !line.startsWith('description:'))
      .at(-1)!;
    const asked: { question: string; options: string[] }[] = [];
    const stop = await manager.subscribe('alice', ws.id, (event) => {
      if (event.type !== 'question' || !event.question) return;
      asked.push({ question: event.question.question, options: event.question.options });
      void manager.answerQuestion('alice', ws.id, {
        sessionId: event.sessionId,
        questionId: event.question.id,
        answer: 'วางแผนการจัดงาน',
      });
    });
    const selections: string[] = [];
    provider.script((system) => {
      if (!system.includes('<skill_catalog>')) return undefined;
      selections.push(system);
      const mayAsk = system.includes('Also return "ask"');
      return JSON.stringify({
        skillId: null,
        reason: 'synthetic',
        ...(mayAsk
          ? {
              ask: {
                question: 'ต้องการให้ช่วยงานสัมมนาด้านไหน',
                options: [
                  { skillId: 'event-concept', label: 'คิดแนวคิดและธีมงาน' },
                  { skillId: 'event-planner-pro', label: 'วางแผนการจัดงาน' },
                ],
              },
            }
          : {}),
      });
    });
    try {
      const from = provider.requests.length;
      const first = await manager.ask('alice', ws.id, { text: 'ช่วยเตรียมงานสัมมนาประจำปีหน่อย' });
      assert.equal(first.status, 'review', String(first.code));
      assert.deepEqual(asked, [
        { question: 'ต้องการให้ช่วยงานสัมมนาด้านไหน', options: ['คิดแนวคิดและธีมงาน', 'วางแผนการจัดงาน'] },
      ]);
      const answer = provider.requests
        .slice(from)
        .filter((r) => !r.system.startsWith('You check an AI answer'))
        .at(-1)!;
      assert.ok(
        `${answer.system}\n${answer.prompt}`.includes(plannerLine),
        'the answer follows the Skill picked',
      );
      assert.equal(selections.length, 1, 'one selection call: the pick needs no second one');

      // The next message in the same chat is never asked about.
      await manager.ask('alice', ws.id, { text: 'ขอเพิ่มเรื่องงบประมาณด้วย', sessionId: first.sessionId });
      assert.equal(asked.length, 1);
      assert.ok(selections.slice(1).every((system) => !system.includes('Also return "ask"')));
    } finally {
      stop();
      provider.script(undefined);
    }
  });
});

test('memories the Gateway chose reach the AI for that run only, as untrusted context', async () => {
  await withWorkspaces(async (manager, provider) => {
    const w = await manager.create('alice', { name: 'A' });
    const first = await manager.ask('alice', w.id, {
      text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย',
      memories: [{ title: 'รูปแบบคำตอบ', body: 'ตอบเป็นข้อ ๆ ไม่เกินห้าข้อ (ข้อมูลสังเคราะห์)' }],
    });
    assert.equal(first.status, 'review', String(first.code));
    const sent = provider.requests.at(-1)!;
    assert.match(sent.prompt + sent.system, /<memory_context>[\s\S]*ไม่เกินห้าข้อ[\s\S]*<\/memory_context>/);
    assert.deepEqual(first.sources, [], 'a memory is not listed as an organization source');

    await manager.ask('alice', w.id, { text: 'ขออีกสามชื่อ', sessionId: first.sessionId });
    const next = provider.requests.at(-1)!;
    assert.doesNotMatch(next.prompt + next.system, /ไม่เกินห้าข้อ/, 'the next run did not ask for memories');
  });
});

test('a question about the AI itself gets what answers it now beside that request only', async () => {
  await withWorkspaces(async (manager, provider) => {
    const w = await manager.create('alice', { name: 'A' });
    const first = await manager.ask('alice', w.id, { text: 'ตอนนี้เราใช้โมเดลอะไรอยู่' });
    assert.equal(first.status, 'review', String(first.code));
    assert.equal(provider.statusRequests.length, 1);
    assert.equal(provider.statusRequests[0].authorization, `Bearer ${TOKEN}`);
    assert.match(provider.statusRequests[0].url, /model=synthetic$/);
    const sent = provider.requests.at(-1)!;
    assert.match(
      sent.prompt,
      /<ai_status>[\s\S]*Synthetic: Model 1 Flash[\s\S]*Synthetic: Reader[\s\S]*<\/ai_status>/,
    );
    assert.match(sent.prompt, /"requests":7/);
    assert.doesNotMatch(sent.system, /ai_status/, 'the system prompt stays the same for the prompt cache');

    await manager.ask('alice', w.id, { text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย', sessionId: first.sessionId });
    assert.equal(provider.statusRequests.length, 1, 'another question does not ask the gateway');
    assert.doesNotMatch(provider.requests.at(-1)!.prompt, /<ai_status>/);
  });
});

test('pictures the person attached reach the AI as image parts for that turn only', async () => {
  await withWorkspaces(async (manager, provider) => {
    const w = await manager.create('alice', { name: 'A' });
    const picture = Buffer.from('synthetic jpeg bytes for a test').toString('base64');
    const first = await manager.ask('alice', w.id, {
      text: 'ช่วยอ่านข้อความในภาพนี้ (ข้อมูลสังเคราะห์)',
      images: [{ mime: 'image/jpeg', data: picture }],
    });
    assert.equal(first.status, 'review', String(first.code));
    assert.deepEqual(provider.requests.at(-1)!.images, [`data:image/jpeg;base64,${picture}`]);

    await manager.ask('alice', w.id, { text: 'สรุปให้สั้นลง', sessionId: first.sessionId });
    assert.deepEqual(provider.requests.at(-1)!.images, [], 'the next turn sends no picture again');

    await assert.rejects(
      manager.ask('alice', w.id, {
        text: 'อ่านภาพ',
        images: [{ mime: 'image/gif', data: picture }],
      } as never),
      /INVALID_INPUT/,
    );
    await assert.rejects(
      manager.ask('alice', w.id, {
        text: 'อ่านภาพ',
        images: Array.from({ length: 31 }, () => ({ mime: 'image/jpeg' as const, data: picture })),
      }),
      /INVALID_INPUT/,
    );
  });
});

test('the person’s profile words the answer as Desktop’s settings do, and a cleared one stops applying', async () => {
  await withWorkspaces(async (manager, provider) => {
    const w = await manager.create('alice', { name: 'A' });
    const preferences = {
      userName: 'พี่เอ',
      assistant: 'น้องสเต็ป',
      team: 'hd',
      personality: 'concise' as const,
      assistantTone: '',
      chatLanguage: 'th' as const,
      interactionStyle: 'witty' as const,
      languageStyle: 'standard' as const,
    };
    const first = await manager.ask('alice', w.id, { text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย', preferences });
    assert.equal(first.status, 'review', String(first.code));
    const sent = provider.requests.at(-1)!;
    assert.match(sent.system + sent.prompt, /Address the user as "พี่เอ"/);
    assert.match(sent.system + sent.prompt, /Your name is "น้องสเต็ป"/);
    assert.match(sent.system + sent.prompt, /"Witty" interaction style/);

    await manager.ask('alice', w.id, { text: 'ขออีกสามชื่อ', sessionId: first.sessionId });
    const next = provider.requests.at(-1)!;
    assert.doesNotMatch(next.system + next.prompt, /พี่เอ|น้องสเต็ป|"Witty"/);
  });
});

test('one user’s conversation cannot be continued from another user’s Workspace', async () => {
  await withWorkspaces(async (manager) => {
    const a = await manager.create('alice', { name: 'A' });
    const b = await manager.create('bob', { name: 'B' });
    const { sessionId } = await manager.ask('alice', a.id, { text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย' });
    await assert.rejects(
      () => manager.ask('bob', b.id, { text: 'ต่อจากเมื่อกี้', sessionId }),
      /CONVERSATION_NOT_FOUND/,
    );
    await assert.rejects(
      () => manager.ask('bob', a.id, { text: 'ต่อจากเมื่อกี้', sessionId }),
      (error) => error instanceof WorkspaceError && error.code === 'WORKSPACE_NOT_FOUND',
    );
    assert.deepEqual(await manager.conversations('bob', b.id), []);
  });
});

test('a runtime with work in flight is not stopped as idle', async () => {
  await withWorkspaces(async (manager, provider, _dataRoot, clock) => {
    const w = await manager.create('alice', { name: 'A' });
    let release!: () => void;
    provider.hold(new Promise<void>((done) => (release = done)));
    const job = manager.ask('alice', w.id, { text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย' });
    while (!provider.requests.length) await new Promise((done) => setTimeout(done, 20));

    clock.now += 2 * 60 * 60_000;
    try {
      assert.deepEqual(await manager.sweepIdle(), []);
      const [source] = await manager.conversations('alice', w.id);
      await assert.rejects(manager.forkConversation('alice', w.id, source.id), /RUN_ALREADY_ACTIVE/);
    } finally {
      release();
    }
    assert.equal((await job).status, 'review');

    clock.now += 2 * 60 * 60_000;
    assert.deepEqual(await manager.sweepIdle(), [w.id]);
  });
});

test('a natural-language meeting question reads the connected calendar through the Manager', async () => {
  await withWorkspaces(async (manager, provider) => {
    const w = await manager.create('alice', { name: 'Google' });
    const calls: { ownerId: string; workspaceId: string; method: string; params: any }[] = [];
    manager.host = async (ownerId, workspaceId, method, params) => {
      calls.push({ ownerId, workspaceId, method, params });
      return (params as any).params?.pageToken === 'follow'
        ? { items: [{ summary: 'ประชุมทีม (สังเคราะห์)' }] }
        : { items: [], nextPageToken: 'follow' };
    };
    provider.script((system, prompt) =>
      !system.includes('google_workspace')
        ? undefined
        : prompt.includes('ประชุมทีม (สังเคราะห์)')
          ? 'วันนี้มีประชุมทีม'
          : '```step-tool\n' +
            JSON.stringify({
              tool: 'google_workspace',
              input: 'calendar.events',
              args: {
                params: {
                  calendarId: 'primary',
                  timeMin: '2026-11-30T00:00:00+07:00',
                  timeMax: '2026-11-30T23:59:59+07:00',
                },
              },
            }) +
            '\n```',
    );
    const result = await manager.ask('alice', w.id, {
      text: 'วันนี้มีประชุมไหม',
      google: { account: 'alice@step.example', services: ['calendar-read'] },
    });
    assert.equal(result.status, 'review', String(result.code));
    assert.equal(result.answer, 'วันนี้มีประชุมทีม');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].ownerId, 'alice');
    assert.equal(calls[0].workspaceId, w.id);
    assert.equal(calls[0].method, 'googleRead');
    assert.equal(calls[0].params.sessionId, result.sessionId);
    assert.equal(calls[0].params.operation, 'calendar.events');
    assert.equal(calls[1].params.params.pageToken, 'follow');
    assert.equal(calls[1].params.params.timeMax, calls[0].params.params.timeMax);

    // A connected conversation can answer unrelated requests without reading Google.
    provider.script(() => 'สี่');
    const general = await manager.ask('alice', w.id, {
      text: 'สองบวกสองได้เท่าไร',
      sessionId: result.sessionId,
      google: { account: 'alice@step.example', services: ['calendar-read'] },
    });
    assert.equal(general.answer, 'สี่');
    assert.equal(calls.length, 2);
    provider.script(undefined);

    // A subsequent run without an active connection has no Google tool.
    const next = await manager.ask('alice', w.id, { text: 'ขอบคุณ', sessionId: result.sessionId });
    assert.equal(next.answer, 'คำตอบทดสอบ');
    assert.ok(!provider.requests.at(-1)!.system.includes('google_workspace'));
    assert.equal(calls.length, 2);
  });
});

test('official-document work runs on the organization document model for that run only, as on Desktop', async () => {
  await withWorkspaces(
    async (manager, provider) => {
      const w = await manager.create('alice', { name: 'เอกสาร' });
      const { sessionId } = await manager.newConversation('alice', w.id);
      const drafted = await manager.ask('alice', w.id, {
        text: 'ช่วยร่างบันทึกข้อความขอใช้ห้องประชุม (ข้อมูลสังเคราะห์)',
        sessionId,
        skill: 'thai-official-documents',
        documentTool: 'memo',
      });
      assert.equal(drafted.status, 'review', String(drafted.code));
      assert.ok(provider.requests.length);
      assert.deepEqual([...new Set(provider.requests.map((r) => r.model))], ['step-long']);
      // The document model's full answer allowance, not the engine's 8,192-token default.
      assert.ok(provider.requests.every((r) => r.maxTokens === 32_000));

      // Plain chat stays on the chat model, also right after a drafting run.
      const before = provider.requests.length;
      const chat = await manager.ask('alice', w.id, { text: 'สวัสดี' });
      assert.equal(chat.answer, 'คำตอบทดสอบ', chat.code ?? '');
      assert.deepEqual([...new Set(provider.requests.slice(before).map((r) => r.model))], ['synthetic']);
    },
    undefined,
    { documentModel: 'step-long' },
  );
});

// Phase 4 of the long-chat plan: a plan the AI proposes is approved on the question card, kept on the conversation,
// and carried out at once in the same request (Desktop's execute workflow with auto-continue), with the checklist's
// progress pushed as `plan` events; "ทำต่อตามแผน" (continuePlan) picks up tasks still open later.
test('an approved plan is carried out by itself and its checklist follows along', async () => {
  await withWorkspaces(async (manager, provider) => {
    const w = await manager.create('alice', { name: 'Plan' });
    const plans: any[] = [];
    const stop = await manager.subscribe('alice', w.id, (event) => {
      if (event.type === 'plan') plans.push(event.plan);
      if (event.type === 'question' && event.question)
        void manager.answerQuestion('alice', w.id, {
          sessionId: event.sessionId,
          questionId: event.question.id,
          answer: 'อนุมัติแผน ทำต่อได้เลย',
        });
    });
    const tool = (value: object) => '```step-tool\n' + JSON.stringify(value) + '\n```';
    let ticked = 0;
    provider.script((system, prompt) => {
      if (!system.includes('plan_update')) return undefined;
      const at = prompt.lastIndexOf('<tool_results>');
      const last = at < 0 ? '' : prompt.slice(at);
      // Execute rounds: each round ticks the next open task, then ends its answer.
      if (prompt.includes('ต่อจากแผนเดิมที่ยังไม่เสร็จ')) {
        if (/remaining\\?":/.test(last)) return 'ทำขั้นนี้เสร็จแล้ว';
        ticked = Math.min(ticked + 1, 2);
        return tool({ tool: 'plan_update', input: String(ticked), args: { status: 'done' } });
      }
      if (/approved\\?":true/.test(last)) return 'อนุมัติแผนแล้ว เริ่มทำต่อ';
      return tool({ tool: 'plan', input: '# รายงานอบรม\n1. อ่านเอกสาร\n2. ร่างรายงาน' });
    });
    const result = await manager.ask('alice', w.id, { text: 'ช่วยวางแผนทำรายงานอบรมแล้วลงมือเลย' });
    stop();
    assert.equal(result.status, 'review', String(result.code));
    const plan = await manager.plan('alice', w.id, result.sessionId);
    assert.ok(plan?.approvedAt, 'the approved plan is kept on the conversation');
    assert.equal(plan!.tasks.length, 2);
    assert.deepEqual(
      plan!.tasks.map((t) => t.status),
      ['done', 'done'],
      'both tasks were carried out in the same request',
    );
    assert.equal(plan!.run?.status, 'completed');
    assert.ok(plans.length >= 2, `${plans.length} plan events`);
    assert.ok(plans.some((p) => p.tasks.some((t: any) => t.status === 'done')));
    // The continuation adds no message of its own to the conversation.
    const messages = await manager.messages('alice', w.id, result.sessionId);
    assert.equal(messages.filter((m) => m.role === 'user').length, 1);
    assert.ok(!messages.some((m) => m.text.includes('ต่อจากแผนเดิมที่ยังไม่เสร็จ')));
    // Nothing left to carry on: "ทำต่อตามแผน" is refused once every task is done.
    await assert.rejects(
      manager.ask('alice', w.id, { text: 'ทำต่อตามแผน', sessionId: result.sessionId, continuePlan: true }),
      /PLAN_REQUIRED/,
    );
    provider.script(undefined);
  });
});

test('the chat notebook reaches the AI with every turn of that chat', async () => {
  await withWorkspaces(async (manager, provider) => {
    const w = await manager.create('alice', { name: 'Notebook' });
    let seen = '';
    provider.script((_system, prompt) => {
      seen = prompt;
      return 'รับทราบ';
    });
    const first = await manager.ask('alice', w.id, { text: 'เริ่มร่างกำหนดการอบรม' });
    assert.equal(first.status, 'review', String(first.code));
    const saved = await manager.chatNotesSave('alice', w.id, {
      sessionId: first.sessionId,
      notes: ['  งบไม่เกิน 18,450 บาท ', 'งบไม่เกิน 18,450 บาท'],
    });
    assert.deepEqual(
      saved.notes.map((n) => n.text),
      ['งบไม่เกิน 18,450 บาท'],
    );
    assert.deepEqual((await manager.chatNotes('alice', w.id, first.sessionId)).notes, saved.notes);
    const second = await manager.ask('alice', w.id, { sessionId: first.sessionId, text: 'ต่อเลย' });
    assert.equal(second.status, 'review', String(second.code));
    assert.match(seen, /<chat_notes>[\s\S]*งบไม่เกิน 18,450 บาท[\s\S]*<\/chat_notes>/);
    await assert.rejects(manager.chatNotes('alice', w.id, 'missing'), /CONVERSATION_NOT_FOUND/);
  });
});
