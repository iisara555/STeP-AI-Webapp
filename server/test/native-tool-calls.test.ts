import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processDriver } from '../src/workspace/process-driver.ts';

type ChatRequest = { tools?: { function: { name: string } }[]; messages: { content?: unknown }[] };

const lastText = (request: ChatRequest) => String(request.messages.at(-1)?.content ?? '');

test('a model granted native tools runs several calls from one reply in one turn; others keep text requests', async () => {
  const requests: ChatRequest[] = [];
  const call = (index: number, id: string, args: object) => ({
    index,
    id,
    type: 'function',
    function: { name: 'step_tool', arguments: JSON.stringify(args) },
  });
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ChatRequest;
    requests.push(request);
    // Two independent reads in the first tool turn, then a plain answer.
    const firstToolTurn = request.tools && requests.filter((r) => r.tools).length === 1;
    const delta = firstToolTurn
      ? {
          tool_calls: [
            call(0, 'a', { tool: 'reference', input: '', args: { action: 'catalog' } }),
            call(1, 'b', { tool: 'files', input: '.', args: { action: 'list' } }),
          ],
        }
      : { content: 'คำตอบ' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const { port } = provider.address() as AddressInfo;
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-native-tools-'));
  const dir = join(dataRoot, 'workspace');
  const filesDir = join(dir, 'files');
  await mkdir(filesDir, { recursive: true });
  const workspace = { workspaceId: 'ws_00000000000000000000000000000009', ownerId: 'alice', dir, filesDir };
  const handle = await processDriver().start(workspace);
  const ask = async (nativeToolModels?: string[]) => {
    requests.length = 0;
    await handle.call('connect', {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'synthetic',
      ...(nativeToolModels ? { nativeToolModels } : {}),
    });
    const { sessionId } = await handle.call('newConversation', {});
    await handle.call('ask', {
      sessionId,
      text: 'ช่วยหาเอกสารสวัสดิการพนักงานกับระเบียบการเบิกเงินให้หน่อย',
    });
    return requests.filter((request) => request.tools);
  };
  try {
    const native = await ask(['synthetic']);
    assert.equal(native[0]?.tools?.[0]?.function.name, 'step_tool');
    const results = lastText(native[1]).slice(lastText(native[1]).lastIndexOf('<tool_results>'));
    assert.deepEqual(
      [...results.matchAll(/\{"tool":"([a-z_]+)","ok":true/g)].map((match) => match[1]),
      ['reference', 'files'],
    );
    assert.equal((await ask()).length, 0);
  } finally {
    await handle.stop();
    await new Promise<void>((done) => provider.close(() => done()));
    await rm(dataRoot, { recursive: true, force: true });
  }
});
