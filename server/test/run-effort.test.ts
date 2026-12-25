import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunService } from '../src/gateway/runs.ts';
import { AskInput } from '../src/workspace/contract.ts';
import { processDriver } from '../src/workspace/process-driver.ts';
import { effortFetch, runWithEffort } from '../src/workspace/run-effort.ts';

test('the picked level and the engine’s own light one are sent in the field the AI gateway passes on', async () => {
  const sent: any[] = [];
  const send = effortFetch((async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response('{}');
  }) as typeof fetch);
  const post = (body: object) => send('http://127.0.0.1/', { method: 'POST', body: JSON.stringify(body) });
  await runWithEffort(undefined, () => post({ model: 'm', reasoning_effort: 'low' }));
  await runWithEffort('high', () => post({ model: 'm', reasoning_effort: 'high' }));
  // The engine's own light level (shortening a long conversation) stays light during a careful run.
  await runWithEffort('high', () => post({ model: 'm', reasoning_effort: 'low' }));
  await runWithEffort('high', () => post({ model: 'm' }));
  // The engine knows three levels; the two above reach it as high and leave as picked.
  await runWithEffort('max', () => post({ model: 'm', reasoning_effort: 'high' }));
  assert.deepEqual(sent, [
    { model: 'm', reasoning: { effort: 'low' } },
    { model: 'm', reasoning: { effort: 'high' } },
    { model: 'm', reasoning: { effort: 'low' } },
    { model: 'm' },
    { model: 'm', reasoning: { effort: 'max' } },
  ]);
  assert.equal(AskInput.safeParse({ text: 'x', effort: 'none' }).success, false);
});

test('the Gateway hands the picked level to the Workspace runtime, and none when none was picked', async () => {
  const asked: any[] = [];
  const manager: any = {
    get: async () => ({}),
    subscribe: async () => () => {},
    newConversation: async () => ({ sessionId: 's1' }),
    ask: async (_actor: string, _ws: string, input: unknown, onDispatch?: () => void) => {
      asked.push(input);
      onDispatch?.();
      return { sessionId: 's1', status: 'review', answer: 'ok', sources: [] };
    },
  };
  const runs = new RunService(manager, () => {});
  for (const effort of ['high', undefined] as const) {
    await runs.start('alice', 'ws_1', { text: 'งานสังเคราะห์', ...(effort ? { effort } : {}) });
    await new Promise((done) => setImmediate(done));
  }
  assert.equal(asked[0].effort, 'high');
  assert.equal('effort' in asked[1], false);
});

test('a real runtime sends the picked level for that turn only', async () => {
  const seen: any[] = [];
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    seen.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const content = 'ได้ครับ ทีมควรทบทวนตารางงานทุกสัปดาห์เพื่อให้เห็นงานที่ค้างอยู่';
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const { port } = provider.address() as AddressInfo;
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-effort-'));
  const dir = join(dataRoot, 'workspace');
  const filesDir = join(dir, 'files');
  await mkdir(filesDir, { recursive: true });
  const handle = await processDriver().start({
    workspaceId: 'ws_00000000000000000000000000000011',
    ownerId: 'alice',
    dir,
    filesDir,
  });
  try {
    const endpoint = { baseUrl: `http://127.0.0.1:${port}/v1`, model: 'synthetic' };
    await handle.call('connect', { ...endpoint, local: endpoint });
    const { sessionId } = await handle.call('newConversation', {});
    const ask = async (extra: object) => {
      seen.length = 0;
      const text = 'ช่วยเขียนประโยคอธิบายการทบทวนตารางงานของทีม';
      const result = await handle.call('ask', { sessionId, text, ...extra });
      assert.equal(result.status, 'review');
      // The answer itself: the engine's small calls, such as choosing a Skill, may carry a light level of their own.
      const answers = seen.filter((body) =>
        body.messages[0].content.startsWith('You are the STeP assistant'),
      );
      return [...new Set(answers.map((body) => JSON.stringify(body.reasoning ?? null)))];
    };
    assert.ok((await ask({ effort: 'max' })).includes('{"effort":"max"}'));
    assert.deepEqual(await ask({}), ['null'], 'the next turn is back at the default');
    assert.ok((await ask({ effort: 'low' })).includes('{"effort":"low"}'));
    assert.deepEqual(
      await ask({ effort: 'high', aiSource: 'local' }),
      ['null'],
      'Local LLM keeps its own way',
    );
  } finally {
    await handle.stop();
    await new Promise<void>((done) => provider.close(() => done()));
    await rm(dataRoot, { recursive: true, force: true });
  }
});
