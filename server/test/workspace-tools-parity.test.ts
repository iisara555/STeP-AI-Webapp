import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine, serverPolicy, type Runtime } from '../src/engine.ts';
import { workspaceToolsHost } from '../src/workspace-tools.ts';

test('web_search, web_fetch, browser, and web_extract work with SSRF/PII blocking and limits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-web-tools-'));
  const files = join(dir, 'files');
  await mkdir(files);

  const fetchedUrls: string[] = [];
  const fakeFetch = (async (
    input: string,
    _signal: AbortSignal,
    _proxy?: string,
    _res?: any,
    format?: any,
    opts?: any,
  ) => {
    fetchedUrls.push(input);
    if (input === 'https://example.org/redirect-private') {
      await opts?.onRedirect?.('http://127.0.0.1/admin', _signal);
    }
    if (format === 'html') {
      return {
        url: input,
        text: '<html><head><title>ข่าว STeP ล่าสุด</title></head><body><main><h1>หัวข้อหลัก</h1><p>เนื้อหาข่าวประจำวัน</p><table><tr><th>รายการ</th><th>ราคา</th></tr><tr><td>ค่าอบรม</td><td>500</td></tr></table><a href="https://example.org/detail">ดูเพิ่ม</a><a href="http://127.0.0.1/secret">ห้ามแสดง</a></main></body></html>',
      };
    }
    return { url: input, text: 'ข้อความสรุปจากหน้าเว็บสาธารณะ' };
  }) as any;

  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files, allowWeb: () => true, fetchPage: fakeFetch },
    publicSearch: async (q) => `ผลการค้นหาสำหรับ: ${q}`,
  });

  const controller = new AbortController();
  const host = await engine.harness.tools!({
    query: 'ค้นข่าว',
    sessionId: 's1',
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    cancel() {},
    activity() {},
    search: (q) => engine.harness.publicSearch!(q, controller.signal),
  });

  try {
    const searchRes: any = await host.execute(
      { tool: 'web_search', input: 'อัตราค่าเดินทาง 2569' },
      controller.signal,
    );
    assert.match(searchRes.results, /อัตราค่าเดินทาง 2569/);
    assert.equal(searchRes.provenance, 'external-untrusted');

    // PII in query must be rejected
    await assert.rejects(
      () => host.execute({ tool: 'web_search', input: 'โทร 081-234-5678' }, controller.signal),
      /PRIVACY_REVIEW_REQUIRED/,
    );

    // Public fetch & browser alias work
    const fetched: any = await host.execute(
      { tool: 'web_fetch', input: 'https://example.org/info' },
      controller.signal,
    );
    assert.match(fetched.text, /หน้าเว็บสาธารณะ/);
    const browsed: any = await host.execute(
      { tool: 'browser', input: 'https://example.org/news' },
      controller.signal,
    );
    assert.equal(browsed.url, 'https://example.org/news');

    // web_extract parses headings, tables, and strips private links
    const extracted: any = await host.execute(
      { tool: 'web_extract', input: 'https://example.org/article' },
      controller.signal,
    );
    assert.equal(extracted.title, 'ข่าว STeP ล่าสุด');
    assert.equal(extracted.headings[0].text, 'หัวข้อหลัก');
    assert.equal(extracted.tables[0][1][0], 'ค่าอบรม');
    assert.deepEqual(extracted.links, [{ text: 'ดูเพิ่ม', url: 'https://example.org/detail' }]);

    // SSRF & metadata & redirect-to-private & PII in URL blocked
    for (const bad of [
      'http://127.0.0.1:8080/secret',
      'http://localhost/admin',
      'http://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/internal',
      'file:///etc/passwd',
    ]) {
      await assert.rejects(() => host.execute({ tool: 'web_fetch', input: bad }, controller.signal));
    }
    await assert.rejects(
      () =>
        host.execute({ tool: 'web_fetch', input: 'https://example.org/redirect-private' }, controller.signal),
      /WEB_ADDRESS_BLOCKED/,
    );
    await assert.rejects(
      () =>
        host.execute(
          { tool: 'web_fetch', input: 'https://example.org/?tel=081-234-5678' },
          controller.signal,
        ),
      /PRIVACY_REVIEW_REQUIRED/,
    );
    assert.equal(fetchedUrls.includes('http://127.0.0.1:8080/secret'), false);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('search_files, sheet_read, session_search, plan/plan_update, and artifact_save/artifact_read work safely', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-parity-tools-'));
  const files = join(dir, 'files');
  await mkdir(join(files, 'sub'), { recursive: true });
  await writeFile(join(files, 'agenda.md'), 'วาระที่ 1: เปิดประชุม\nวาระที่ 2: งบประมาณ Q1\n');
  await writeFile(join(files, 'sub', 'budget.csv'), 'รายการ,จำนวนเงิน\nค่าเช่าห้อง,5000\nรวม,5000\n');
  await writeFile(join(dir, 'outside.txt'), 'ห้ามอ่านหรือเขียนทับ');
  await symlink(join(dir, 'outside.txt'), join(files, 'escape-link.md'));

  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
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
  const prev = engine.store.create('central', 'cc');
  prev.title = 'โครงการอบรม AI 2569';
  prev.messages.push({ id: 'm1', role: 'user', text: 'สรุปแผนอบรมรุ่น 1 ให้หน่อย' } as any);
  engine.store.save(prev);

  const cur = engine.store.create('central', 'cc');
  const controller = new AbortController();
  const host = await engine.harness.tools!({
    query: 'ทดสอบเครื่องมือ',
    sessionId: cur.id,
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    cancel() {},
    activity() {},
    search: async () => '',
  });

  try {
    // search_files finds matches & skips symlink escape
    const found: any = await host.execute({ tool: 'search_files', input: 'งบประมาณ' }, controller.signal);
    assert.ok(found.hits.some((h: any) => h.path === 'agenda.md' && h.line === 2));
    assert.equal(
      found.hits.some((h: any) => h.path.includes('escape-link')),
      false,
    );

    // sheet_read reads CSV cleanly with totals
    const csv: any = await host.execute({ tool: 'sheet_read', input: 'sub/budget.csv' }, controller.signal);
    assert.equal(csv.path, 'sub/budget.csv');
    assert.match(csv.text, /5000/);

    // session_search finds earlier session in same workspace (excluding current)
    const hist: any = await host.execute({ tool: 'session_search', input: 'อบรม' }, controller.signal);
    assert.equal(hist.results.length, 1);
    assert.equal(hist.results[0].id, prev.id);
    const excerpt: any = await host.execute(
      { tool: 'session_search', input: prev.id, args: { action: 'read' } },
      controller.signal,
    );
    assert.equal(excerpt.id, prev.id);
    assert.match(excerpt.turns[0].text, /สรุปแผนอบรมรุ่น 1/);

    // plan & plan_update (1-based)
    const planned: any = await host.execute(
      { tool: 'plan', input: '# แผนงาน\n1. อ่านเอกสาร\n2. สรุปผล\n' },
      controller.signal,
    );
    assert.equal(planned.tasks.length, 2);
    const updated: any = await host.execute(
      { tool: 'plan_update', input: '1', args: { status: 'done' }, content: 'อ่านครบแล้ว' },
      controller.signal,
    );
    assert.equal(updated.remaining, 1);
    assert.equal(updated.tasks[0].status, 'done');

    // artifact_save & artifact_read inside filesDir
    const saved: any = await host.execute(
      {
        tool: 'artifact_save',
        input: 'reports/summary.md',
        args: { content: '# สรุปผล\nเรียบร้อย', kind: 'markdown' },
      },
      controller.signal,
    );
    assert.equal(saved.saved, true);
    assert.equal(saved.path, 'reports/summary.md');
    const disk = await readFile(join(files, 'reports', 'summary.md'), 'utf8');
    assert.match(disk, /สรุปผล/);
    const readArt: any = await host.execute(
      { tool: 'artifact_read', input: 'reports/summary.md' },
      controller.signal,
    );
    assert.match(readArt.text, /เรียบร้อย/);

    // Traversal, symlink overwrite, and blocked PII must fail safely
    await assert.rejects(
      () =>
        host.execute(
          { tool: 'artifact_save', input: '../evil.md', args: { content: 'bad' } },
          controller.signal,
        ),
      /INVALID_PATH/,
    );
    await assert.rejects(
      () =>
        host.execute(
          { tool: 'artifact_save', input: 'escape-link.md', args: { content: 'bad' } },
          controller.signal,
        ),
      /INVALID_PATH/,
    );
    await assert.rejects(
      () =>
        host.execute(
          { tool: 'artifact_save', input: 'bad.sh', args: { content: 'echo hi' } },
          controller.signal,
        ),
      /ATTACH_UNSUPPORTED/,
    );

    // Direct workspaceToolsHost without allowWeb still denies web_fetch (local AI safety)
    const restricted = workspaceToolsHost(
      {
        query: 'q',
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
      { filesDir: files, privacy: (t) => ({ action: 'pass', redactedText: t }) },
    );
    await assert.rejects(
      () => restricted.execute({ tool: 'web_search', input: 'test' }, controller.signal),
      /TOOL_DENIED/,
    );
    await assert.rejects(
      () => restricted.execute({ tool: 'web_fetch', input: 'https://example.org/' }, controller.signal),
      /TOOL_DENIED/,
    );
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('end-to-end tool loop drives web_extract and artifact_save through createEngine', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-parity-e2e-'));
  const files = join(dir, 'files');
  await mkdir(files);

  const runtime: Runtime = async () => ({
    adapter: {
      run: async (prompt: string, _conn: unknown, context: any) => {
        if (!context.system?.includes('web_extract')) return 'ไม่พบ tool';
        const resultsCount = (prompt.match(/<tool_results>/g) || []).length;
        if (resultsCount === 0) {
          return '```step-tool\n{"tool":"web_extract","input":"https://example.org/announce"}\n```';
        }
        if (resultsCount === 1) {
          assert.match(prompt, /ประกาศสำคัญ 2569/);
          return '```step-tool\n{"tool":"artifact_save","input":"web-summary.md","args":{"content":"# ประกาศสำคัญ 2569\\nสรุปแล้ว","kind":"markdown"}}\n```';
        }
        return 'ดึงข้อมูลจากเว็บและบันทึกเป็น web-summary.md เรียบร้อยแล้ว';
      },
    } as any,
    context: { cwd: files, env: {} },
  });

  const engine = await createEngine({
    dataDir: dir,
    runtime,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: {
      filesDir: files,
      allowWeb: () => true,
      fetchPage: (async (url: string) => ({
        url,
        text: '<html><head><title>ประกาศสำคัญ 2569</title></head><body><main><p>รายละเอียดประกาศ</p></main></body></html>',
      })) as any,
    },
    publicSearch: async () => '',
  });
  engine.store.put('connection', 'central', {
    id: 'central',
    provider: 'compatible',
    mode: 'api',
    ready: true,
  });

  try {
    const s = engine.store.create('central', 'cc');
    await engine.work.run(
      s.id,
      'ช่วยสรุปข่าวจาก https://example.org/announce แล้วเซฟไฟล์',
      '',
      true,
      undefined,
      'chat',
    );
    const done = engine.store.session(s.id);
    assert.equal(done.status, 'review', JSON.stringify(done.runs?.at(-1)));
    assert.match(done.messages.at(-1)?.text || '', /web-summary\.md/);
    const saved = await readFile(join(files, 'web-summary.md'), 'utf8');
    assert.match(saved, /ประกาศสำคัญ 2569/);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});
