import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine, serverPolicy } from '../src/engine.ts';
import { normalizingToolAdapter, normalizeToolTagReply, stripStreamingToolTags } from '../src/tool-format.ts';
import { WORKSPACE_INSTRUCTIONS } from '../src/workspace-tools.ts';

test('normalizeToolTagReply rewrites <tool_use> and <tool_call> into fenced step-tool blocks outside code fences', () => {
  const xml =
    '<tool_use> {"tool":"reference","input":"afp-category-a","args":{"action":"outline"}} </tool_use>';
  const normalized = normalizeToolTagReply(xml);
  assert.match(
    normalized,
    /```step-tool\n\{"tool":"reference","input":"afp-category-a","args":\{"action":"outline"\}\}\n```/,
  );

  const multi =
    'กำลังตรวจเอกสารให้ครับ\n<tool_call>\n{"tool":"reference","input":"afp-category-a"}\n</tool_call>\n<tool_use>{"tool":"web_search","input":"test"}</tool_use>';
  const out = normalizeToolTagReply(multi);
  assert.match(out, /^กำลังตรวจเอกสารให้ครับ/);
  assert.equal((out.match(/```step-tool\n/g) || []).length, 2);

  // Code fence examples and malformed JSON are untouched
  const example = 'ตัวอย่าง:\n```xml\n<tool_use>{"tool":"reference","input":"x"}</tool_use>\n```';
  assert.equal(normalizeToolTagReply(example), example);
  // An unreadable body becomes an unreadable fence (ToolLoop asks the model to resend); the raw tag never stays
  const bad = normalizeToolTagReply('<tool_use>not valid json</tool_use>');
  assert.equal(bad, '```step-tool\nnot valid json\n```');
  assert.doesNotMatch(bad, /<tool_use>/);

  // Native-call shapes: Qwen/OpenAI {"name","arguments"} and Anthropic {"name","input"}
  const qwen = normalizeToolTagReply(
    '<tool_call>\n{"name": "reference", "arguments": {"input": "afp-category-a", "action": "outline"}}\n</tool_call>',
  );
  assert.match(qwen, /\{"tool":"reference","input":"afp-category-a","args":\{"action":"outline"\}\}/);
  const stringArgs = normalizeToolTagReply(
    '<tool_call>{"name":"web_search","arguments":"{\\"input\\":\\"ปฏิทินการศึกษา มช. 2569\\"}"}</tool_call>',
  );
  assert.match(stringArgs, /\{"tool":"web_search","input":"ปฏิทินการศึกษา มช\. 2569"\}/);
  const claude = normalizeToolTagReply(
    '<tool_use>{"name":"files","input":{"input":"notes.md","args":{"offset":10}}}</tool_use>',
  );
  assert.match(claude, /\{"tool":"files","input":"notes.md","args":\{"offset":10\}\}/);

  // stripStreamingToolTags hides trailing/partial tags
  assert.equal(stripStreamingToolTags('ข้อความปกติ\n<tool_use> {"tool":"reference"'), 'ข้อความปกติ\n');
  assert.match(WORKSPACE_INSTRUCTIONS, /<tool_use>/);
});

test('normalizingToolAdapter suppresses <tool_use> deltas during stream and executes tool loop end-to-end', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-tool-format-'));
  const files = join(dir, 'files');
  await mkdir(files);

  const deltas: string[] = [];
  let turn = 0;
  const wrapped = normalizingToolAdapter({
    async run(prompt, _conn, context) {
      turn++;
      if (turn === 1) {
        const chunks = [
          'กำลังเปิดดูหัวข้อเบิกค่าน้ำมันนะครับ\n',
          '<tool_',
          'use> {"tool":"reference","input":"afp-category-a"',
          ',"args":{"action":"outline"}} </tool_use>',
        ];
        for (const c of chunks) context.emit(c);
        return chunks.join('');
      }
      assert.match(prompt, /<tool_results>/);
      assert.match(prompt, /afp-category-a/);
      const answer = 'การเบิกค่าน้ำมัน/เดินทางใน ก. ตามหลักเกณฑ์ใช้เอกสาร afp-category-a ครับ';
      context.emit(answer);
      return answer;
    },
  });

  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({ adapter: wrapped, context: { cwd: files, env: {} } }),
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files, allowWeb: () => true },
    emit: (ev) => {
      if (ev.type === 'delta' && ev.text) deltas.push(ev.text);
    },
  });

  try {
    engine.store.put('connection', 'central', {
      id: 'central',
      provider: 'compatible',
      protocol: 'openai',
      mode: 'api',
      ready: true,
      url: 'https://ai.example/v1',
      model: 'step-chat',
    });
    const s = engine.store.create('central', 'cc');
    await engine.work.run(s.id, 'เบิกค่าน้ำมันยังไง', '', true, undefined, 'chat');
    const saved = engine.store.session(s.id);
    const reply = saved.messages.filter((m: any) => m.role === 'assistant').at(-1)?.text ?? '';
    assert.equal(turn, 2);
    assert.match(reply, /afp-category-a/);
    assert.doesNotMatch(reply, /<tool_use>|<tool_call>/);
    assert.doesNotMatch(deltas.join(''), /<tool_use>/);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a Qwen-style <tool_call> and an unreadable one both run through ToolLoop without a raw tag in the answer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-tool-format-qwen-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const deltas: string[] = [];
  const prompts: string[] = [];
  let turn = 0;
  const wrapped = normalizingToolAdapter({
    async run(prompt, _conn, context) {
      turn++;
      prompts.push(prompt);
      const reply =
        turn === 1
          ? '<tool_call>{"name": "reference", "arguments": {"input": "afp-category-a"</tool_call>'
          : turn === 2
            ? '<tool_call>\n{"name": "reference", "arguments": {"input": "afp-category-a", "action": "outline"}}\n</tool_call>'
            : 'ตามเอกสาร afp-category-a ครับ';
      for (const chunk of reply.match(/.{1,7}/gs) ?? []) context.emit(chunk);
      return reply;
    },
  });
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({ adapter: wrapped, context: { cwd: files, env: {} } }),
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files, allowWeb: () => false },
    emit: (ev) => {
      if (ev.type === 'delta' && ev.text) deltas.push(ev.text);
    },
  });
  try {
    engine.store.put('connection', 'central', {
      id: 'central',
      provider: 'compatible',
      protocol: 'openai',
      mode: 'api',
      ready: true,
      url: 'https://ai.example/v1',
      model: 'step-chat',
    });
    const s = engine.store.create('central', 'cc');
    await engine.work.run(s.id, 'เบิกค่าน้ำมันยังไง', '', true, undefined, 'chat');
    const reply =
      engine.store
        .session(s.id)
        .messages.filter((m: any) => m.role === 'assistant')
        .at(-1)?.text ?? '';
    assert.equal(turn, 3);
    assert.match(prompts[1], /could not be read/);
    assert.match(prompts[2], /<tool_results>[\s\S]*afp-category-a/);
    assert.match(reply, /afp-category-a/);
    assert.doesNotMatch(reply + deltas.join(''), /<tool_call>|<tool_use>/);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});
