import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processDriver } from '../src/workspace/process-driver.ts';

test('a foreign word the model slips into a Thai answer reaches the web as Thai', async () => {
  let corrections = 0;
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const correcting = Buffer.concat(chunks).toString('utf8').includes('You correct Thai office writing');
    if (correcting) corrections++;
    const content = correcting
      ? '{"words":[{"n":1,"thai":"สัปดาห์"}]}'
      : 'ตารางมีคอลัมน์週 สำหรับติดตามงานของทีมตลอดโครงการ';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  const { port } = provider.address() as AddressInfo;
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-stray-words-'));
  const dir = join(dataRoot, 'workspace');
  const filesDir = join(dir, 'files');
  await mkdir(filesDir, { recursive: true });
  const workspace = { workspaceId: 'ws_00000000000000000000000000000010', ownerId: 'alice', dir, filesDir };
  const handle = await processDriver().start(workspace);
  try {
    await handle.call('connect', { baseUrl: `http://127.0.0.1:${port}/v1`, model: 'synthetic' });
    const { sessionId } = await handle.call('newConversation', {});
    const answer = await handle.call('ask', { sessionId, text: 'ช่วยเขียนประโยคอธิบายตารางติดตามงาน' });
    assert.match(JSON.stringify(answer), /คอลัมน์สัปดาห์ สำหรับติดตามงานของทีมตลอดโครงการ/);
    assert.doesNotMatch(JSON.stringify(answer), /週/);
    assert.equal(corrections, 1);
  } finally {
    await handle.stop();
    await new Promise<void>((done) => provider.close(() => done()));
    await rm(dataRoot, { recursive: true, force: true });
  }
});
