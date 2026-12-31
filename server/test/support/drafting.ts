import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeManager } from '../../src/workspace/manager.ts';
import { processDriver } from '../../src/workspace/process-driver.ts';
import { workspacePaths } from '../../src/workspace/storage.ts';

/** A loopback provider that drafts `answer`, or fails while told to. */
async function provider(answer: string) {
  const prompts: { system: string; user: string }[] = [];
  let fail = false;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const text = (role: string) =>
      JSON.parse(body)
        .messages.filter((m: any) => m.role === role)
        .map((m: any) => String(m.content))
        .join('\n');
    prompts.push({ system: text('system'), user: text('user') });
    if (fail) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end('{"error":{"message":"synthetic"}}');
    }
    const content = text('system').includes('<document_tool_contract>')
      ? `<document_draft>\n${answer}\n</document_draft>\n<document_review>\nตรวจวันที่\n</document_review>`
      : 'คำตอบทดสอบ';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    prompts,
    failing: (on: boolean) => (fail = on),
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => new Promise((done) => server.close(done)),
  };
}

/** A real engine runtime in a private Workspace, drafting with a synthetic provider. */
export async function withDrafting(
  options: { answer: string; ask: Record<string, unknown> },
  fn: (t: {
    manager: RuntimeManager;
    ai: Awaited<ReturnType<typeof provider>>;
    dataRoot: string;
    ws: string;
    files: string;
    sessionId: string;
    draft: (extra?: Record<string, unknown>) => ReturnType<RuntimeManager['ask']>;
  }) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-drafting-'));
  const ai = await provider(options.answer);
  const manager = new RuntimeManager({
    dataRoot,
    driver: processDriver(),
    grant: () => ({ baseUrl: ai.baseUrl, model: 'synthetic', token: 'synthetic-token-for-tests' }),
  });
  try {
    const { id: ws } = await manager.create('alice', { name: 'A' });
    const files = workspacePaths(dataRoot, 'alice', ws).filesDir;
    const { sessionId } = await manager.newConversation('alice', ws);
    await fn({
      manager,
      ai,
      dataRoot,
      ws,
      files,
      sessionId,
      draft: (extra = {}) =>
        manager.ask('alice', ws, {
          sessionId,
          ...options.ask,
          ...extra,
        } as never),
    });
  } finally {
    await manager.shutdown();
    await ai.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
}
