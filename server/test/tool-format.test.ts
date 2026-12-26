import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brokenRequests, loopRequests } from '../../harness/desktop/src/tools.ts';
import { ToolLoop } from '../../harness/desktop/electron/tool-loop.ts';
import { createEngine, serverPolicy } from '../src/engine.ts';
import { normalizingToolAdapter, normalizeToolTagReply, stripStreamingToolTags } from '../src/tool-format.ts';
import { WORKSPACE_INSTRUCTIONS, workspaceToolsHost } from '../src/workspace-tools.ts';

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
  let checks = 0;
  const wrapped = normalizingToolAdapter({
    async run(prompt, _conn, context) {
      // The answer check (Desktop 0.6.77) reads the document the AI opened, so it runs after the answer.
      if (context.jsonSchema) {
        checks++;
        return '{"unsupported":[]}';
      }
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
    assert.equal(checks, 1);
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
  let checks = 0;
  const wrapped = normalizingToolAdapter({
    async run(prompt, _conn, context) {
      if (context.jsonSchema) {
        checks++;
        return '{"unsupported":[]}';
      }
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
    assert.equal(checks, 1);
    assert.match(prompts[1], /could not be read/);
    assert.match(prompts[2], /<tool_results>[\s\S]*afp-category-a/);
    assert.match(reply, /afp-category-a/);
    assert.doesNotMatch(reply + deltas.join(''), /<tool_call>|<tool_use>/);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('normalizeToolTagReply rewrites fenced step-tool aliases into TOOL_REGISTRY-valid requests', () => {
  const cases = [
    {
      raw: '```step-tool\n{"tool":"reference","input":"เมย์ทดสอบ","args":{"action":"search"}}\n```',
      check: (req: any) => req.tool === 'reference' && req.args?.query === 'เมย์ทดสอบ' && !req.args?.action,
    },
    {
      raw: '```step-tool\n{"tool":"browser_control","input":"https://example.invalid","args":{"action":"navigate"}}\n```',
      check: (req: any) => req.tool === 'browser_control' && req.args?.action === 'open',
    },
    {
      raw: '```step-tool\n{"tool":"plan_update","input":"1","args":{"status":"in_progress"}}\n```',
      check: (req: any) => req.tool === 'plan_update' && req.args?.status === 'doing',
    },
    {
      raw: '```step-tool\n{"tool":"artifact_save","input":"out.csv","args":{"kind":"csv","content":"a,b"}}\n```',
      check: (req: any) => req.tool === 'artifact_save' && req.args?.kind === 'table',
    },
  ];

  for (const item of cases) {
    const out = normalizeToolTagReply(item.raw);
    assert.deepEqual(brokenRequests(out), []);
    const parsed = loopRequests(out);
    assert.equal(parsed.length, 1);
    assert.equal(item.check(parsed[0]), true);
  }

  const bareRefSearch = normalizeToolTagReply(
    '{"tool":"reference","input":"เมย์ทดสอบ","args":{"action":"search"}}',
  );
  assert.deepEqual(brokenRequests(bareRefSearch), []);
  const bareParsed = loopRequests(bareRefSearch);
  assert.equal(bareParsed.length, 1);
  assert.equal(bareParsed[0].args?.query, 'เมย์ทดสอบ');
  assert.equal(bareParsed[0].args?.action, undefined);
});

test('normalizingToolAdapter + ToolLoop executes reference search past 16k chars in one tool turn without TOOL_REQUEST_UNREADABLE', async () => {
  const root = await mkdtemp(join(tmpdir(), 'step-ref-loop-'));
  try {
    const knowledgeDir = join(root, 'docs', 'knowledge');
    await mkdir(knowledgeDir, { recursive: true });
    const filler = Array.from(
      { length: 420 },
      (_, i) => `- สมาชิกตัวอย่างที่ ${i + 1} · synthetic${i + 1}@example.invalid`,
    ).join('\n');
    const syntheticStaffMd = [
      '# ทำเนียบบุคลากรสังเคราะห์',
      '',
      '## 1) ทีมต้นแบบ Alpha',
      filler,
      '',
      '## 11) ทีมสื่อสารองค์กร Beta (CC)',
      '- เมย์ทดสอบ (Synthetic Test Staff) — may.synthetic@example.invalid',
    ].join('\n');
    assert.ok(syntheticStaffMd.indexOf('เมย์ทดสอบ') > 16_000);
    await writeFile(join(knowledgeDir, 'staff-synthetic.md'), syntheticStaffMd);

    const filesDir = join(root, 'ws-files');
    await mkdir(filesDir, { recursive: true });

    const ac = new AbortController();
    const host = workspaceToolsHost(
      {
        cancel: () => {},
        sessionId: 's-loop',
        query: 'แล้วเมย์ทดสอบ ล่ะ',
        team: '',
        contract: { authority: { status: 'ALLOW' }, mode: 'ANSWER' } as never,
        connection: {} as never,
        signal: ac.signal,
        search: async () => '',
        activity: () => {},
      },
      {
        root,
        knowledgeRoot: () => root,
        documentCatalog: async () => [
          {
            id: 'staff-synthetic',
            title: 'ทำเนียบบุคลากรสังเคราะห์',
            path: 'docs/knowledge/staff-synthetic.md',
            keywords: ['staff', 'directory'],
          } as never,
        ],
        documentMetadata: async (ids: string[]) =>
          ids.map((id) => ({
            id,
            title: 'ทำเนียบบุคลากรสังเคราะห์',
            path: 'docs/knowledge/staff-synthetic.md',
            status: 'registered',
          })),
      } as never,
      { filesDir, privacy: (text) => ({ action: 'allow', redactedText: text }) },
    );

    let turns = 0;
    const prompts: string[] = [];
    const wrapped = normalizingToolAdapter({
      async run(prompt, _conn, context) {
        turns++;
        prompts.push(prompt);
        if (turns === 1) {
          // Even if a model sends legacy args.action="search", normalizingToolAdapter cleans it before ToolLoop validation.
          return '```step-tool\n{"tool":"reference","input":"เมย์ทดสอบ","args":{"action":"search"}}\n```';
        }
        assert.match(prompt, /may\.synthetic@example\.invalid/);
        assert.doesNotMatch(prompt, /INVALID_TOOL_REQUEST|could not be read/);
        const answer =
          'เมย์ทดสอบ อยู่ที่ ทีมสื่อสารองค์กร Beta (CC) อีเมล may.synthetic@example.invalid ครับ';
        context.emit(answer);
        return answer;
      },
    });

    const loop = new ToolLoop({
      enabled: () => true,
      check: async () => {},
      readOnly: host.readOnly,
      execute: (req, sig) => host.execute(req, sig),
      outgoing: async (t) => t,
    });

    const finalReply = await loop.run(
      'แล้วเมย์ทดสอบ ล่ะ',
      (next) => wrapped.run(next, {} as never, { signal: ac.signal, emit: () => {}, env: {} } as never),
      ac.signal,
    );
    assert.equal(turns, 2);
    assert.match(finalReply, /may\.synthetic@example\.invalid/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('native tool loop calls get the same alias fixes as text requests before the tools run', async () => {
  const got: { name: string; arguments: string }[] = [];
  const wrapped = normalizingToolAdapter({
    async run(_prompt, _conn, context) {
      for (const call of [
        {
          name: 'step_tool',
          arguments: '{"tool":"reference","input":"","args":{"action":"search","query":"ลาพักผ่อน"}}',
        },
        { name: 'plan_update', arguments: '{"input":"1","args":{"status":"in_progress"}}' },
        { name: 'step_tool', arguments: '{"tool":"files","input":".","args":{"action":"list"}}' },
        { name: 'step_tool', arguments: 'not json' },
      ])
        await context.nativeToolCall!(call, context.signal);
      return 'ok';
    },
  });
  await wrapped.run('q', { id: 'org', provider: 'compatible', model: 'step-chat' } as any, {
    cwd: '/tmp',
    env: {},
    signal: new AbortController().signal,
    emit: () => {},
    nativeToolCall: async (call) => (got.push(call), '{"ok":true}'),
  });
  assert.deepEqual(JSON.parse(got[0].arguments), {
    tool: 'reference',
    input: '',
    args: { query: 'ลาพักผ่อน' },
  });
  assert.deepEqual([got[1].name, JSON.parse(got[1].arguments).args], ['plan_update', { status: 'doing' }]);
  assert.equal(got[2].arguments, '{"tool":"files","input":".","args":{"action":"list"}}');
  assert.equal(got[3].arguments, 'not json');
});
