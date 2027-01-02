import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine, serverPolicy, type Runtime } from '../src/engine.ts';
import { UNSURE_SEARCH_RULE, workspaceInstructions, workspaceToolsHost } from '../src/workspace-tools.ts';
import { runtimeEnv } from '../src/workspace/process-driver.ts';
import { withGoogle } from '../src/google-tool.ts';
import { verifyWorkbookStructure } from '../src/workbook-verification.ts';
import { workspaceFileReference } from '../src/workspace-file-references.ts';

const tool = (name: string, input: string, args?: Record<string, unknown>) =>
  '```step-tool\n' + JSON.stringify({ tool: name, input, ...(args ? { args } : {}) }) + '\n```';

test('an Excel request recovers from malformed tool JSON and saves a usable workbook', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-excel-create-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const spec = {
    sheets: [
      {
        name: 'งบทดสอบ',
        columns: [
          { label: 'รหัส', type: 'text' },
          { label: 'ยอด', type: 'currency' },
        ],
        rows: [['00123', 150]],
        formulas: [{ cell: 'B3', formula: 'SUM(B2:B2)' }],
      },
    ],
  };
  const runtime: Runtime = async () => ({
    adapter: {
      run: async (prompt: string, _connection: unknown, context: any) => {
        if (!context.system?.includes('Tools in this Cloud Workspace')) return 'คำตอบทั่วไป';
        if (!prompt.includes('<tool_results>')) return '```step-tool\n{"tool":"sheet_create",\n```';
        if (!prompt.includes('required-in-spreadsheet-application') || !prompt.includes('readable'))
          return tool('sheet_create', 'งบทดสอบ.xlsx', { spec });
        return 'สร้างไฟล์ งบทดสอบ.xlsx แล้ว';
      },
    } as any,
    context: { cwd: files, env: {} },
  });
  const engine = await createEngine({
    dataDir: dir,
    runtime,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files },
  });
  engine.store.put('connection', 'central', {
    id: 'central',
    provider: 'compatible',
    mode: 'api',
    ready: true,
  });
  try {
    const session = engine.store.create('central', 'cc');
    await engine.work.run(session.id, 'ทำไฟล์ Excel งบทดสอบจากข้อมูลสังเคราะห์', '', true, undefined, 'chat');
    const saved = engine.store.session(session.id);
    assert.match(
      saved.messages.at(-1)?.text || '',
      /สร้างไฟล์ งบทดสอบ\.xlsx แล้ว/,
      JSON.stringify(saved.runs?.at(-1)?.steps?.flatMap((step) => step.tools || [])),
    );
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await readFile(join(files, 'งบทดสอบ.xlsx'))) as never);
    const sheet = workbook.getWorksheet('งบทดสอบ')!;
    assert.equal(sheet.getCell('A2').value, '00123');
    assert.equal(sheet.getCell('B2').value, 150);
    assert.deepEqual(sheet.getCell('B3').value, { formula: 'SUM(B2:B2)' });
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the Cloud Workspace policy turns on only the tool loop; every other risky feature stays off', () => {
  assert.equal(serverPolicy().features.toolLoop, false);
  const policy = serverPolicy({ workspaceTools: true });
  assert.equal(policy.features.toolLoop, true);
  for (const off of ['shellByAi', 'autoMode', 'autopilot', 'sandbox', 'mcp', 'vault', 'staffSkills'] as const)
    assert.equal(policy.features[off], false, off);
  assert.equal(policy.checks.privacy, true);
});

// Synthetic provider only: nothing leaves the process.
test('a Workspace run reads a STeP document and its own file on the server, then answers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-workspace-tools-'));
  const files = join(dir, 'files');
  await mkdir(files);
  await writeFile(join(files, 'notes.md'), 'บันทึกทดสอบของ Workspace นี้');
  const prompts: string[] = [];
  const runtime: Runtime = async () => ({
    adapter: {
      run: async (prompt: string, _connection: unknown, context: any) => {
        if (!context.system?.includes('Tools in this Cloud Workspace')) return 'คำตอบทั่วไป';
        prompts.push(prompt);
        if (!prompt.includes('<tool_results>')) return tool('reference', 'receipt-buyer-identity');
        if (!prompt.includes('บันทึกทดสอบ')) return tool('files', 'notes.md');
        return 'ผู้ซื้อตามเอกสาร STeP และบันทึกใน Workspace ตรงกัน';
      },
    } as any,
    context: { cwd: files, env: {} },
  });
  const engine = await createEngine({
    dataDir: dir,
    runtime,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files },
    publicSearch: async () => '',
  });
  engine.store.put('connection', 'central', {
    id: 'central',
    provider: 'compatible',
    mode: 'api',
    ready: true,
  });
  try {
    const session = engine.store.create('central', 'cc');
    await engine.work.run(
      session.id,
      'ช่วยตรวจสอบจากไฟล์ notes.md และเทียบกับชื่อผู้ซื้อในใบเสร็จ STeP',
      '',
      true,
      undefined,
      'chat',
    );
    const done = engine.store.session(session.id);
    assert.equal(done.status, 'review', JSON.stringify(done.runs?.at(-1)));
    assert.match(done.messages.at(-1)?.text || '', /ตรงกัน/);
    const used = done.runs?.at(-1)?.steps?.flatMap((step) => step.tools || []) || [];
    assert.ok(used.some((t) => t.tool === 'reference' && t.ok));
    assert.ok(used.some((t) => t.tool === 'files' && t.ok));
    assert.ok(prompts.some((prompt) => prompt.includes('0994000423179')));
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// Synthetic provider and synthetic Google: nothing leaves the process.
test('with a connected account, the AI can read only the Google services granted through the Gateway', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-workspace-google-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const systems: string[] = [];
  const prompts: string[] = [];
  let step = 0;
  const runtime: Runtime = async () => ({
    adapter: {
      run: async (prompt: string, _connection: unknown, context: any) => {
        systems.push(context.system || '');
        prompts.push(prompt);
        if (!context.system?.includes('google_workspace')) return 'อ่าน Google ไม่ได้ในคำขอนี้';
        step++;
        if (step === 1)
          return tool('google_workspace', 'calendar.events', {
            params: {
              calendarId: 'primary',
              timeMin: '2026-11-30T00:00:00+07:00',
              timeMax: '2026-11-30T23:59:59+07:00',
            },
          });
        if (step === 2) return tool('google_workspace', 'gmail.list');
        if (step === 3) return tool('google_workspace', 'gmail.read');
        assert.match(prompt, /ประชุมทีม \(สังเคราะห์\)/);
        return 'วันนี้มีประชุมทีม 10:00';
      },
    } as any,
    context: { cwd: files, env: {} },
  });
  const engine = await createEngine({
    dataDir: dir,
    runtime,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files },
    publicSearch: async () => '',
  });
  engine.store.put('connection', 'central', {
    id: 'central',
    provider: 'compatible',
    mode: 'api',
    ready: true,
  });
  const reads: { operation: string; params?: Record<string, unknown> }[] = [];
  try {
    const session = engine.store.create('central', 'cc');
    await withGoogle(
      { account: 'alice@step.example', services: ['calendar-read'] },
      async (operation, params) => {
        reads.push({ operation, params });
        return {
          items: [{ summary: 'ประชุมทีม (สังเคราะห์)', start: { dateTime: '2026-11-30T10:00:00+07:00' } }],
        };
      },
      () => engine.work.run(session.id, 'วันนี้ฉันมีนัดอะไรบ้าง', '', true, undefined, 'chat'),
    );
    const done = engine.store.session(session.id);
    assert.equal(done.status, 'review', JSON.stringify(done.runs?.at(-1)));
    assert.match(done.messages.at(-1)?.text || '', /ประชุมทีม/);
    assert.deepEqual(reads, [
      {
        operation: 'calendar.events',
        params: {
          calendarId: 'primary',
          timeMin: '2026-11-30T00:00:00+07:00',
          timeMax: '2026-11-30T23:59:59+07:00',
          calendarShape: 'events',
        },
      },
    ]);
    const used = done.runs?.at(-1)?.steps?.flatMap((step) => step.tools || []) || [];
    assert.ok(used.some((t) => t.tool === 'google_workspace' && t.ok));
    // Gmail was not allowed: the tool refuses it without asking the Gateway.
    // A granted-but-missing service is a missing scope; an operation name that does not exist is unsupported, so the
    // AI is told to list the real names instead of telling the employee their Google service is not connected.
    assert.deepEqual(
      used.filter((t) => t.tool === 'google_workspace' && !t.ok).map((t) => t.code),
      ['GOOGLE_SCOPE_MISSING', 'GOOGLE_OPERATION_UNSUPPORTED'],
    );
    assert.ok(
      systems.some((text) => /google_workspace: the employee has connected .*\(Calendar\)/.test(text)),
    );

    // Without an active connection the runtime has no Google tool.
    systems.length = 0;
    await engine.work.run(session.id, 'แล้วพรุ่งนี้ล่ะ', '', true, undefined, 'chat');
    assert.ok(systems.length && systems.every((text) => !text.includes('google_workspace')));
    assert.equal(reads.length, 1);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the Workspace host reads only this Workspace, only text, and never runs other tools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-workspace-host-'));
  const files = join(dir, 'files');
  await mkdir(join(files, 'sub'), { recursive: true });
  await writeFile(join(files, 'a.md'), 'x'.repeat(50_000));
  await writeFile(join(files, 'secret.md'), 'เลขบัตร secret');
  await writeFile(join(dir, 'outside.md'), 'ไม่ใช่ของ Workspace');
  await symlink(join(dir, 'outside.md'), join(files, 'link.md'));
  await writeFile(join(files, 'tool.exe'), 'MZ');
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    publicSearch: async () => '',
  });
  const controller = new AbortController();
  const host = workspaceToolsHost(
    {
      query: 'q',
      request: 'q',
      sessionId: 's',
      team: 'cc',
      connection: {} as any,
      contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
      signal: controller.signal,
      cancel() {},
      activity() {},
      search: async () => '',
    },
    engine.harness,
    {
      filesDir: files,
      skillText: async (path) =>
        path.endsWith('/meeting-summary/SKILL.md') ? 'ฉบับที่ผู้ดูแลแก้จากเว็บ' : undefined,
      privacy: (text) => ({
        action: text.includes('secret') ? 'block-external' : 'pass',
        redactedText: text,
      }),
    },
  );
  const run = (name: any, input: string, args?: Record<string, unknown>) =>
    host.execute({ tool: name, input, ...(args ? { args } : {}) }, controller.signal);
  try {
    const first: any = await run('files', 'a.md');
    assert.equal(first.text.length, 40_000);
    assert.equal(first.nextOffset, 40_000);
    assert.equal(((await run('files', 'a.md', { offset: 40_000 })) as any).text.length, 10_000);
    // A symbolic link is not listed, and reading it is refused below.
    const listed: any = await run('files', '.', { action: 'list' });
    assert.deepEqual(
      listed.entries.map((e: any) => e.name).sort(),
      ['a.md', 'sub', 'tool.exe', workspaceFileReference('secret.md')].sort(),
    );
    await assert.rejects(() => run('files', '../outside.md'), /INVALID_PATH/);
    await assert.rejects(() => run('files', 'link.md'), /INVALID_PATH/);
    await assert.rejects(() => run('files', 'tool.exe'), /ATTACH_UNSUPPORTED/);
    await assert.rejects(() => run('files', 'secret.md'), /PRIVACY_REVIEW_REQUIRED/);
    await assert.rejects(() => run('files', workspaceFileReference('secret.md')), /PRIVACY_REVIEW_REQUIRED/);
    for (const name of ['terminal', 'changes', 'web_fetch', 'browser_control', 'mcp_call', 'patch'])
      await assert.rejects(() => run(name, 'x'), /TOOL_DENIED/);
    await assert.rejects(
      () => host.execute({ tool: 'files', input: 'a.md', content: 'write' }, controller.signal),
      /TOOL_DENIED/,
    );
    await assert.rejects(() => run('reference', 'not-a-document'), /REFERENCE_UNAVAILABLE/);
    const outline: any = await run('reference', 'receipt-buyer-identity', { action: 'outline' });
    assert.ok(outline.sections.length > 0);
    await assert.rejects(() => run('skill', 'no-such-skill'), /SKILL_NOT_ROUTED/);
    const skills: any = await run('skill', '', { action: 'catalog' });
    assert.ok(skills.entries.length > 0);
    // A Skill that administrators edited from the web is read in its new text.
    const republished: any = await run('skill', 'meeting-summary');
    assert.match(republished.text, /^ฉบับที่ผู้ดูแลแก้จากเว็บ/);
    // Batch skill resource loading (args.resources) and templates/*.md match Desktop's skill-resource manifest.
    const fullCopywriting: any = await run('skill', 'step-copywriting');
    assert.ok(
      fullCopywriting.availableResources?.references?.includes('references/quality-and-handoff-gates.md'),
    );
    assert.ok(fullCopywriting.availableResources?.templates?.includes('templates/handoff-brief-template.md'));
    const singleTemplate: any = await run('skill', 'step-copywriting', {
      resource: 'templates/handoff-brief-template.md',
    });
    assert.equal(singleTemplate.resource, 'templates/handoff-brief-template.md');
    assert.ok(singleTemplate.text.length > 100);
    const batch: any = await run('skill', 'step-copywriting', {
      resources: ['references/quality-and-handoff-gates.md', 'templates/handoff-brief-template.md'],
    });
    assert.equal(batch.resources.length, 2);
    assert.ok(batch.text.includes('## references/quality-and-handoff-gates.md'));
    assert.ok(batch.text.includes('## templates/handoff-brief-template.md'));
    await assert.rejects(
      () => run('skill', 'step-copywriting', { resource: 'scripts/audit_output.py' }),
      /INVALID_SKILL_RESOURCE/,
    );
    await assert.rejects(
      () => run('skill', 'step-copywriting', { resource: 'references/../SKILL.md' }),
      /INVALID_SKILL_RESOURCE/,
    );
    await assert.rejects(
      () => run('skill', 'step-copywriting', { resource: 'references/./quality-and-handoff-gates.md' }),
      /INVALID_SKILL_RESOURCE/,
    );
    await assert.rejects(
      () =>
        run('skill', 'step-copywriting', {
          resource: 'templates/handoff-brief-template.md',
          resources: ['references/quality-and-handoff-gates.md'],
        }),
      /INVALID_INPUT/,
    );
    await assert.rejects(
      () => run('skill', '', { action: 'catalog', resources: ['references/quality-and-handoff-gates.md'] }),
      /INVALID_INPUT/,
    );
    await assert.rejects(
      () =>
        run('skill', 'step-copywriting', {
          resources: ['a', 'b', 'c', 'd', 'e'],
        }),
      /INVALID_INPUT/,
    );
    await assert.rejects(() => run('skill', 'step-copywriting', { resources: [] }), /INVALID_INPUT/);
    // Mixed batch with scripts/* skips the unreadable script instead of dropping valid Markdown resources.
    const mixed: any = await run('skill', 'step-copywriting', {
      resources: [
        'references/quality-and-handoff-gates.md',
        'templates/handoff-brief-template.md',
        'scripts/audit_output.py',
      ],
    });
    assert.equal(mixed.resources.length, 2);
    assert.deepEqual(mixed.skippedScripts, ['scripts/audit_output.py']);
    assert.ok(mixed.note?.includes('references/*.md'));
    assert.ok(!mixed.text.includes('BANNED_AI_PHRASES: tuple'));
    await assert.rejects(
      () => run('skill', 'step-copywriting', { resources: ['scripts/audit_output.py'] }),
      /INVALID_SKILL_RESOURCE/,
    );
    await assert.rejects(
      () =>
        run('skill', 'step-copywriting', {
          resources: ['references/quality-and-handoff-gates.md', 'references/../SKILL.md'],
        }),
      /INVALID_SKILL_RESOURCE/,
    );
    // Activity labels match tool-loop.ts format ("skill <id>" / "reference <id>").
    const seenActivities: string[] = [];
    const labelHost = workspaceToolsHost(
      {
        query: 'q',
        sessionId: 's',
        team: 'cc',
        connection: {} as any,
        contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
        signal: controller.signal,
        cancel() {},
        activity: (text) => seenActivities.push(text),
        search: async () => '',
      },
      engine.harness,
      { filesDir: files, privacy: (text) => ({ action: 'pass', redactedText: text }) },
    );
    labelHost.activity?.('skill step-copywriting');
    labelHost.activity?.('reference receipt-buyer-identity');
    labelHost.activity?.('files');
    assert.deepEqual(seenActivities, [
      'กำลังอ่านขั้นตอนของ Skill',
      'กำลังอ่านเอกสาร STeP',
      'กำลังอ่านไฟล์ใน Workspace',
    ]);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a blocked route stops every Workspace tool', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-workspace-blocked-'));
  await mkdir(join(dir, 'files'));
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    publicSearch: async () => '',
  });
  const controller = new AbortController();
  const host = workspaceToolsHost(
    {
      query: 'q',
      sessionId: 's',
      team: 'cc',
      connection: {} as any,
      contract: { mode: 'BLOCK', authority: { status: 'DENY' } },
      signal: controller.signal,
      cancel() {},
      activity() {},
      search: async () => '',
    },
    engine.harness,
    { filesDir: join(dir, 'files'), privacy: (text) => ({ action: 'pass', redactedText: text }) },
  );
  try {
    await assert.rejects(
      () => host.execute({ tool: 'reference', input: 'receipt-buyer-identity' }, controller.signal),
      /AUTHORITY_REVIEW_REQUIRED/,
    );
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('with web search on, a public fact the AI is not sure of is searched before it answers', () => {
  const privacy = (text: string) => ({ action: 'pass' as const, redactedText: text });
  const on = workspaceInstructions('/nonexistent', privacy as any, { webEnabled: true });
  const off = workspaceInstructions('/nonexistent', privacy as any, { webEnabled: false });
  assert.ok(on.includes(UNSURE_SEARCH_RULE));
  assert.match(UNSURE_SEARCH_RULE, /call web_search in this turn before you answer/);
  assert.match(UNSURE_SEARCH_RULE, /\[maker\][\s\S]*\[official\][\s\S]*\[weak\]/);
  // STeP's own rules still come from STeP documents.
  assert.match(UNSURE_SEARCH_RULE, /never use the web instead of STeP documents/);
  // Knowing its own model's name (status block) is not a reason to skip searching how good it is.
  assert.match(UNSURE_SEARCH_RULE, /not knowing how good it is/);
  assert.ok(!off.includes(UNSURE_SEARCH_RULE));
  assert.match(off, /say you cannot check it now instead of guessing/);
});

test('after two empty or failed searches the run stops asking the search engines', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-empty-search-'));
  const engine = await createEngine({ dataDir: dir, runtime: async () => ({}) as any });
  const controller = new AbortController();
  const asked: string[] = [];
  const answers = ['', 'boom', 'found'];
  const host = workspaceToolsHost(
    {
      query: 'q',
      request: 'q',
      sessionId: 's1',
      team: 'cc',
      connection: {} as any,
      contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
      signal: controller.signal,
      cancel() {},
      activity() {},
      search: async (query: string) => {
        asked.push(query);
        const next = answers.shift()!;
        if (next === 'boom') throw new Error('WEB_SEARCH_BUSY');
        return next;
      },
    } as any,
    engine.harness,
    {
      filesDir: join(dir, 'files'),
      privacy: (text) => ({ action: 'pass', redactedText: text }),
      allowWeb: () => true,
    },
  );
  const search = (input: string) => host.execute({ tool: 'web_search', input } as never, controller.signal);
  try {
    await assert.rejects(search('ISO 9001 latest'), /WEB_SEARCH_UNAVAILABLE/);
    await assert.rejects(search('ISO 9001 2026'), /WEB_SEARCH_BUSY/);
    await assert.rejects(search('ISO 9001 revision'), /WEB_SEARCH_UNAVAILABLE/);
    assert.deepEqual(asked, ['ISO 9001 latest', 'ISO 9001 2026']);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the instructions name this Workspace's own files, without names the privacy check would change", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-workspace-names-'));
  try {
    const privacy = (text: string) =>
      /\d{10}/.test(text)
        ? { action: 'auto-mask', redactedText: text.replace(/\d{10}/, '[masked]') }
        : { action: 'pass', redactedText: text };
    assert.match(workspaceInstructions(dir, privacy), /This Workspace has no files yet\./);
    await mkdir(join(dir, 'งบ'));
    await mkdir(join(dir, 'งบ', 'deep'));
    await writeFile(join(dir, 'notes.md'), 'x');
    await writeFile(join(dir, 'งบ', 'ใบเสร็จ.csv'), 'x');
    await writeFile(join(dir, 'งบ', 'deep', 'hidden-depth.md'), 'x');
    await writeFile(join(dir, 'สมชาย 0812345678.txt'), 'x');
    await writeFile(join(dir, '.secret'), 'x');
    const text = workspaceInstructions(dir, privacy);
    assert.deepEqual(
      text.split('read them with files): ')[1].slice(0, -1).split(', ').sort(),
      ['notes.md', 'งบ/ใบเสร็จ.csv', workspaceFileReference('สมชาย 0812345678.txt')].sort(),
    );
    assert.match(text, /never say a file is missing/);
    for (const hidden of ['0812345678', '.secret', 'hidden-depth'])
      assert.equal(text.includes(hidden), false, hidden);
    for (let i = 0; i < 50; i++) await writeFile(join(dir, `f${String(i).padStart(2, '0')}.md`), 'x');
    const listed = workspaceInstructions(dir, privacy).split('read them with files): ')[1].split(', ');
    assert.equal(listed.length, 40);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the Gateway switch STEP_WORKSPACE_TOOLS=0 reaches the runtime; nothing else is passed', () => {
  const spec = { workspaceId: 'w1', dir: '/tmp/w1' } as any;
  const before = process.env.STEP_WORKSPACE_TOOLS;
  try {
    delete process.env.STEP_WORKSPACE_TOOLS;
    assert.equal(runtimeEnv(spec).STEP_WORKSPACE_TOOLS, undefined);
    process.env.STEP_WORKSPACE_TOOLS = '1';
    assert.equal(runtimeEnv(spec).STEP_WORKSPACE_TOOLS, undefined);
    process.env.STEP_WORKSPACE_TOOLS = '0';
    assert.equal(runtimeEnv(spec).STEP_WORKSPACE_TOOLS, '0');
  } finally {
    if (before === undefined) delete process.env.STEP_WORKSPACE_TOOLS;
    else process.env.STEP_WORKSPACE_TOOLS = before;
  }
});

// Synthetic workbook only. Excel and CSV files read as STeP Desktop 0.6.48 attaches them: exact column totals from the
// host, the "รวม" row and SUM subtotal left out, identifier columns never summed, every row privacy-checked.
test('Excel and CSV files come with Desktop’s host totals, without counting the total row twice', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-workspace-sheets-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('งบโครงการ');
  sheet.addRow(['สรุปงบประมาณโครงการ ปี 2569']);
  sheet.addRow(['รหัสโครงการ', 'โครงการ', 'งบประมาณ']);
  sheet.addRow([1100100001, 'อบรมผู้ประกอบการ', 1_200_000]);
  sheet.addRow([1100100002, 'จัดงานแสดงสินค้า', 800_000]);
  sheet.addRow([1100100003, 'บ่มเพาะสตาร์ทอัพ', 2_500_000]);
  sheet.addRow(['', 'รวม', { formula: 'SUM(C3:C5)', result: 4_500_000 }]);
  await book.xlsx.writeFile(join(files, 'budget.xlsx'));
  const secret = new ExcelJS.Workbook();
  const rows = secret.addWorksheet('a');
  rows.addRow(['ชื่อ', 'งบประมาณ']);
  for (let i = 0; i < 150; i++) rows.addRow([i === 140 ? 'secret' : `คน ${i}`, i]);
  await secret.xlsx.writeFile(join(files, 'hidden.xlsx'));
  await writeFile(join(files, 'items.csv'), 'รายการ,จำนวนเงิน\nก,100\nข,250\nรวม,350\n');
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    publicSearch: async () => '',
  });
  const controller = new AbortController();
  const host = workspaceToolsHost(
    {
      query: 'q',
      request: 'q',
      sessionId: 's',
      team: 'cc',
      connection: {} as any,
      contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
      signal: controller.signal,
      cancel() {},
      activity() {},
      search: async () => '',
    },
    engine.harness,
    {
      filesDir: files,
      privacy: (text) => ({
        action: text.includes('secret') ? 'block-external' : 'pass',
        redactedText: text,
      }),
    },
  );
  const run = (input: string) => host.execute({ tool: 'files', input }, controller.signal) as Promise<any>;
  try {
    const xlsx = await run('budget.xlsx');
    assert.match(xlsx.text, /## ชีต: งบโครงการ/);
    assert.match(xlsx.text, /หัวเรื่องชีต: สรุปงบประมาณโครงการ ปี 2569/);
    // 1,200,000 + 800,000 + 2,500,000, not doubled by the SUM row; the project codes are not a column total.
    assert.match(xlsx.text, /\| งบประมาณ \| 3 \| 4,500,000 \|/);
    assert.match(xlsx.text, /ข้ามแถวสรุป\/สูตรรวม 1 แถว/);
    assert.doesNotMatch(xlsx.text, /\| รหัสโครงการ \| \d/);
    // A row the AI would not even see in the preview still has to pass the privacy check.
    await assert.rejects(() => run('hidden.xlsx'), /PRIVACY_REVIEW_REQUIRED/);
    const csv = await run('items.csv');
    assert.match(csv.text, /^รายการ,จำนวนเงิน/);
    assert.match(csv.text, /\| จำนวนเงิน \| 2 \| 350 \|/);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('B3: workbook structure verification rejects missing, reordered or extra sheets', () => {
  const spec = { sheets: [{ name: 'A' }, { name: 'B' }] };
  assert.deepEqual(verifyWorkbookStructure(spec, { sheets: ['A', 'B'], sheetCount: 2 }), {
    readable: true,
    sheetCount: 2,
  });
  for (const readback of [
    null,
    { sheets: ['A'], sheetCount: 1 },
    { sheets: ['B', 'A'], sheetCount: 2 },
    { sheets: ['A', 'B', 'C'], sheetCount: 3 },
    { sheets: ['A', 'B'], sheetCount: 3 },
  ]) {
    assert.throws(() => verifyWorkbookStructure(spec, readback), /ARTIFACT_VERIFICATION_FAILED/);
  }
});

test('tool steps: each call tells its start and end with a short, privacy-checked target', async () => {
  const { withToolSteps, toolStepTarget, toolActivityLabel } = await import('../src/workspace-tools.ts');
  assert.equal(
    toolStepTarget({ tool: 'web_search', input: 'อัตราเบี้ยเลี้ยง 2569' }),
    'อัตราเบี้ยเลี้ยง 2569',
  );
  assert.equal(
    toolStepTarget({ tool: 'web_fetch', input: 'https://www.example.ac.th/travel/?token=abc' }),
    'example.ac.th/travel',
  );
  assert.equal(toolStepTarget({ tool: 'skill', input: 'skills/claims-helper/SKILL.md' }), 'claims-helper');
  assert.equal(toolStepTarget({ tool: 'sheet_read', input: 'files/ค่าเดินทาง.xlsx' }), 'ค่าเดินทาง.xlsx');
  // Code and content are never shown; safe Workspace file names and operation labels are.
  assert.equal(toolStepTarget({ tool: 'sandbox', input: 'print(1)' }), '');
  assert.equal(
    toolStepTarget({
      tool: 'sandbox',
      input: 'print(1)',
      args: { files: ['files/ยอด.xlsx', 'files/เป้า.csv'] },
    }),
    'ยอด.xlsx (+1)',
  );
  assert.equal(
    toolStepTarget({ tool: 'google_workspace', input: 'calendar.events' }),
    'Calendar · อ่านนัดหมาย',
  );
  assert.equal(
    toolStepTarget({ tool: 'google_workspace', input: 'forms.createForm' }),
    'สร้างแบบฟอร์ม Google Forms',
  );
  assert.equal(
    toolStepTarget({
      tool: 'mcp_call',
      input: 'notion',
      args: { name: 'search_pages', arguments: { q: 'secret' } },
    }),
    'notion · search_pages',
  );
  assert.equal(
    toolStepTarget({ tool: 'image_generate', input: 'a blue duck', args: { aspect_ratio: '16:9' } }),
    'สัดส่วน 16:9',
  );
  assert.equal(
    toolStepTarget({ tool: 'media_create', input: '', args: { kind: 'speech' } }),
    'เสียงพูดภาษาไทย',
  );
  assert.equal(
    toolStepTarget({ tool: 'schedule', input: '', args: { action: 'create', title: 'สรุปงานเช้า' } }),
    'สร้างงานตั้งเวลา · สรุปงานเช้า',
  );
  assert.equal(toolStepTarget({ tool: 'tool_describe', input: 'browser_control' }), 'browser_control');
  assert.equal(toolStepTarget({ tool: 'web_search', input: 'x'.repeat(200) }).length, 80);
  assert.equal(toolActivityLabel('skill claims-helper'), 'กำลังอ่านขั้นตอนของ Skill');
  assert.equal(toolActivityLabel('files'), 'กำลังอ่านไฟล์ใน Workspace');

  const steps: { phase: string; tool: string; target?: string; ok?: boolean; code?: string; id: string }[] =
    [];
  const base = {
    enabled: () => true,
    check: async () => {},
    readOnly: () => true,
    execute: async (request: { tool: string; input: string }) => {
      if (request.input === 'boom') throw new Error('WEB_READ_LIMIT');
      return 'text';
    },
    outgoing: async (text: string) => {
      if (text === 'secret') throw new Error('PRIVACY_REVIEW_REQUIRED');
      return text;
    },
  };
  const host = withToolSteps(
    base as never,
    's1',
    (_session, step) => steps.push(step),
    (text) =>
      text.includes('1234567890123')
        ? { action: 'mask', redactedText: '[เลขบัตร]' }
        : { action: 'allow', redactedText: text },
  );
  const signal = new AbortController().signal;
  const ok = { tool: 'web_search', input: 'ระเบียบ 1234567890123' } as never;
  await host.outgoing((await host.execute(ok, signal)) as string, signal, ok);
  const bad = { tool: 'web_fetch', input: 'boom' } as never;
  await assert.rejects(host.execute(bad, signal));
  const held = { tool: 'files', input: 'a.txt' } as never;
  await host.execute(held, signal);
  await assert.rejects(host.outgoing('secret', signal, held));
  assert.deepEqual(
    steps.map(({ phase, tool, target, ok, code }) => ({ phase, tool, target, ok, code })),
    [
      { phase: 'start', tool: 'web_search', target: '[เลขบัตร]', ok: undefined, code: undefined },
      { phase: 'end', tool: 'web_search', target: '[เลขบัตร]', ok: true, code: undefined },
      { phase: 'start', tool: 'web_fetch', target: undefined, ok: undefined, code: undefined },
      { phase: 'end', tool: 'web_fetch', target: undefined, ok: false, code: 'WEB_READ_LIMIT' },
      { phase: 'start', tool: 'files', target: 'a.txt', ok: undefined, code: undefined },
      { phase: 'end', tool: 'files', target: 'a.txt', ok: false, code: 'PRIVACY_REVIEW_REQUIRED' },
    ],
  );
  assert.equal(steps[0].id, steps[1].id);
});

test('lazy tool guides shrink ordinary chat prompts by >30% while keeping full guides on cues and via tool_describe', async () => {
  const { workspaceInstructions, workspaceToolsHost } = await import('../src/workspace-tools.ts');
  const { withGoogle } = await import('../src/google-tool.ts');
  const dir = await mkdtemp(join(tmpdir(), 'step-lazy-guides-'));
  const pass = (text: string) => ({ action: 'pass', redactedText: text });
  try {
    const allFlags = {
      webEnabled: true,
      imagesEnabled: true,
      taskBrowser: true,
      browserFiles: true,
      python: true,
      webApps: true,
      mediaEnabled: true,
      memory: true,
      schedules: true,
    };
    const grant = {
      account: 'staff@step.cmu.ac.th',
      services: ['calendar-read', 'drive', 'apps-script'] as ('calendar-read' | 'drive' | 'apps-script')[],
    };

    const { eager, ordinary, withCues } = await withGoogle(
      grant,
      { read: async () => ({}), write: async () => ({}), gatewayConfirmed: true },
      async () => ({
        eager: workspaceInstructions(dir, pass, allFlags),
        ordinary: workspaceInstructions(dir, pass, {
          ...allFlags,
          conversationTexts: ['วันนี้มีนัดประชุมอะไรบ้าง'],
        }),
        withCues: workspaceInstructions(dir, pass, {
          ...allFlags,
          conversationTexts: [
            'ช่วยเปิดเว็บ https://example.com กรอกแบบฟอร์ม คำนวณยอดรวมด้วย Python สร้างเว็บแอป dashboard ทำเสียงพูด TTS สร้าง Google Forms และเขียน Apps Script',
          ],
        }),
      }),
    );

    assert.equal(eager, withCues, 'matching cues expand every specialty guide identically to eager mode');
    assert.ok(
      ordinary.length < eager.length * 0.68,
      `ordinary chat prompt (${ordinary.length}) should shrink >32% vs eager (${eager.length})`,
    );
    assert.match(ordinary, /tool_describe\(input="browser_control"\)/);
    assert.match(ordinary, /tool_describe\(input="sandbox"\)/);
    assert.match(ordinary, /tool_describe\(input="web_app"\)/);
    assert.match(ordinary, /tool_describe\(input="media_create"\)/);
    assert.match(ordinary, /tool_describe\(input="google_forms"\)/);
    assert.match(ordinary, /tool_describe\(input="apps_script"\)/);

    await writeFile(join(dir, 'งบโครงการ.xlsx'), 'synthetic');
    const withExcelFile = workspaceInstructions(dir, pass, {
      ...allFlags,
      conversationTexts: ['ช่วยดูไฟล์ที่แนบให้หน่อย'],
    });
    assert.match(withExcelFile, /Python is LIVE as the sandbox tool/);

    const signal = new AbortController().signal;
    const host = workspaceToolsHost(
      {
        query: 'q',
        request: 'q',
        sessionId: 's-desc',
        team: 'cc',
        connection: {} as never,
        contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
        signal,
        cancel() {},
        activity() {},
        search: async () => '',
      },
      { root: process.cwd() } as never,
      {
        filesDir: dir,
        privacy: pass,
        browserActions: () => true,
        browserHost: async () => ({}),
        browserFiles: () => true,
        python: () => true,
        pythonHost: async () => ({}),
        makeSpeech: async () => ({ model: 'tts', bytes: new Uint8Array([1]) }),
      },
    );
    assert.equal(host.readOnly({ tool: 'tool_describe', input: 'browser_control' }), true);
    const browserDesc = (await host.execute({ tool: 'tool_describe', input: 'browser_control' }, signal)) as {
      available: boolean;
      guide: string;
    };
    assert.equal(browserDesc.available, true);
    assert.match(browserDesc.guide, /Task browser and the employee's own Vault are LIVE/);
    assert.match(browserDesc.guide, /Files in the task browser are LIVE/);

    const pyDesc = (await host.execute({ tool: 'tool_describe', input: 'sandbox' }, signal)) as {
      available: boolean;
      guide: string;
    };
    assert.equal(pyDesc.available, true);
    assert.match(pyDesc.guide, /import pandas as pd/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
