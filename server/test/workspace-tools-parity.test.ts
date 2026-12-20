import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowserServer } from '../src/browser/service.ts';
import { createEngine, serverPolicy, type Runtime } from '../src/engine.ts';
import { smartExtractWeb, wantsInteractiveBrowser, workspaceToolsHost } from '../src/workspace-tools.ts';
import { runtimeEnv } from '../src/workspace/process-driver.ts';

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

    // Public fetch & browser work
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

test('smartExtractWeb falls back to full document extraction when <main> has only brief widgets', () => {
  const html =
    '<html><head><title>STeP Home</title></head><body><section><h2>ข่าวและกิจกรรมล่าสุด</h2><p>เปิดตัวโครงการนวัตกรรมใหม่ 2569</p><a href="https://www.step.cmu.ac.th/activities">กิจกรรมทั้งหมด</a></section><main><h1>2.7K</h1><p>Projects</p></main></body></html>';
  const ext = smartExtractWeb(html, 'https://www.step.cmu.ac.th/');
  assert.match(ext.text, /ข่าวและกิจกรรมล่าสุด/);
  assert.match(ext.text, /เปิดตัวโครงการนวัตกรรมใหม่/);
  assert.ok(ext.links.some((l) => l.url === 'https://www.step.cmu.ac.th/activities'));
});

test('browser & browser_control use headless browser sidecar with SSRF check, reject credential actions, and fall back cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-browser-sidecar-'));
  const files = join(dir, 'files');
  await mkdir(files);

  const { server, close } = createBrowserServer({
    // No live DNS in tests: the allowed STeP site resolves into the university's range.
    resolve: async (host) => {
      if (host === 'www.step.cmu.ac.th') return [{ address: '202.28.24.40', family: 4 }];
      throw new Error('ENOTFOUND');
    },
    renderPage: async (req) => ({
      url: req.url,
      title: 'STeP Activities (Chromium)',
      text: `ข่าวกิจกรรม: ${req.clickText || 'หน้าแรก'}`,
      headings: [{ level: 1, text: 'กิจกรรมล่าสุด' }],
      tables: [],
      links: [{ text: 'รายละเอียด', url: 'https://www.step.cmu.ac.th/activities/1' }],
      truncated: false,
      provenance: 'external-untrusted' as const,
      fetchedAt: new Date().toISOString(),
      renderedBy: 'chromium' as const,
    }),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const browserUrl = `http://127.0.0.1:${port}`;

  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: {
      filesDir: files,
      allowWeb: () => true,
      browserUrl,
      fetchPage: (async (url: string) => ({
        url,
        text: '<html><head><title>Fallback</title></head><body><main><p>เนื้อหาสำรอง</p></main></body></html>',
      })) as any,
    },
    publicSearch: async () => '',
  });
  const controller = new AbortController();
  const host = await engine.harness.tools!({
    query: 'เปิดเว็บ STeP',
    sessionId: 's1',
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    cancel() {},
    activity() {},
    search: async () => '',
  });

  try {
    const health = await (await fetch(`${browserUrl}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.engine, 'chromium');

    // Direct sidecar SSRF check returns 403 WEB_ADDRESS_BLOCKED
    const blockedRes = await fetch(`${browserUrl}/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:8787/' }),
    });
    assert.equal(blockedRes.status, 403);

    const rendered: any = await host.execute(
      {
        tool: 'browser_control',
        input: 'open',
        args: { action: 'click', url: 'https://www.step.cmu.ac.th/', clickText: 'Activities' },
      },
      controller.signal,
    );
    assert.equal(rendered.renderedBy, 'chromium');
    assert.match(rendered.text, /Activities/);

    // Credential / script / write browser actions are refused
    for (const act of ['fill', 'submit', 'evaluate', 'cookies']) {
      await assert.rejects(
        () =>
          host.execute(
            { tool: 'browser_control', input: 'https://www.step.cmu.ac.th/', args: { action: act } },
            controller.signal,
          ),
        /BROWSER_ACTION_UNSUPPORTED/,
      );
    }

    // wantsInteractiveBrowser routes explicit site/news/browse requests away from web-first
    assert.equal(wantsInteractiveBrowser('เช็คข่าวหน้าเว็บ https://www.step.cmu.ac.th/ หน่อย'), true);
    assert.equal(wantsInteractiveBrowser('เข้าเว็บ step.cmu.ac.th ดูข่าวล่าสุด'), true);
    assert.equal(wantsInteractiveBrowser('เปิดเว็บ STeP ดูประกาศล่าสุด'), true);
    assert.equal(wantsInteractiveBrowser('วันหยุดราชการปี 2569 มีวันไหนบ้าง'), false);

    // renderBrowser test seam works through createEngine forwarding
    let seamCalled = false;
    const seamEngine = await createEngine({
      dataDir: dir + '-seam',
      runtime: async () => ({}) as any,
      policy: serverPolicy({ workspaceTools: true }),
      workspaceTools: {
        filesDir: files,
        allowWeb: () => true,
        renderBrowser: async (req) => {
          seamCalled = true;
          return {
            url: req.url,
            title: 'Seam Page',
            text: 'rendered by test seam',
            headings: [],
            tables: [],
            links: [],
            truncated: false,
            provenance: 'external-untrusted',
            fetchedAt: new Date().toISOString(),
            renderedBy: 'chromium',
          };
        },
      },
      publicSearch: async () => '',
    });
    const seamHost = await seamEngine.harness.tools!({
      query: 'เปิดเว็บ',
      sessionId: 's-seam',
      team: 'cc',
      connection: {} as any,
      contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
      signal: controller.signal,
      cancel() {},
      activity() {},
      search: async () => '',
    });
    const seamRes: any = await seamHost.execute(
      { tool: 'browser', input: 'https://www.step.cmu.ac.th/' },
      controller.signal,
    );
    assert.equal(seamCalled, true);
    assert.equal(seamRes.renderedBy, 'chromium');
    seamEngine.close();
    await rm(dir + '-seam', { recursive: true, force: true });

    // runtimeEnv forwards only loopback STEP_BROWSER_URL
    const before = process.env.STEP_BROWSER_URL;
    try {
      process.env.STEP_BROWSER_URL = 'http://127.0.0.1:8895';
      assert.equal(
        runtimeEnv({ workspaceId: 'w', dir: '/tmp/w' } as any).STEP_BROWSER_URL,
        'http://127.0.0.1:8895',
      );
      process.env.STEP_BROWSER_URL = 'http://169.254.169.254/';
      assert.equal(runtimeEnv({ workspaceId: 'w', dir: '/tmp/w' } as any).STEP_BROWSER_URL, undefined);
    } finally {
      if (before === undefined) delete process.env.STEP_BROWSER_URL;
      else process.env.STEP_BROWSER_URL = before;
    }
  } finally {
    engine.close();
    await close();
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

    // artifact_save keeps deliverables at the top of filesDir (listed on the web) and never replaces a file
    const saved: any = await host.execute(
      {
        tool: 'artifact_save',
        input: 'reports/summary.md',
        args: { content: '# สรุปผล\nเรียบร้อย', kind: 'markdown' },
      },
      controller.signal,
    );
    assert.equal(saved.saved, true);
    assert.equal(saved.path, 'summary.md');
    const disk = await readFile(join(files, 'summary.md'), 'utf8');
    assert.match(disk, /สรุปผล/);
    const readArt: any = await host.execute(
      { tool: 'artifact_read', input: 'summary.md' },
      controller.signal,
    );
    assert.match(readArt.text, /เรียบร้อย/);

    // The employee's own file is kept: the AI's copy gets " (2)"
    const again: any = await host.execute(
      { tool: 'artifact_save', input: 'agenda.md', args: { content: 'ฉบับของ AI' } },
      controller.signal,
    );
    assert.equal(again.path, 'agenda (2).md');
    assert.match(again.note, /without replacing/);
    assert.match(await readFile(join(files, 'agenda.md'), 'utf8'), /วาระที่ 1/);
    assert.equal(await readFile(join(files, 'agenda (2).md'), 'utf8'), 'ฉบับของ AI');
    const extensionless: any = await host.execute(
      { tool: 'artifact_save', input: 'สรุปงบ', args: { content: 'a,b', kind: 'csv' } },
      controller.signal,
    );
    assert.equal(extensionless.path, 'สรุปงบ.csv');

    // Traversal fails; a link is never written through
    await assert.rejects(
      () =>
        host.execute(
          { tool: 'artifact_save', input: '../evil.md', args: { content: 'bad' } },
          controller.signal,
        ),
      /INVALID_PATH/,
    );
    const viaLink: any = await host.execute(
      { tool: 'artifact_save', input: 'escape-link.md', args: { content: 'bad' } },
      controller.signal,
    );
    assert.equal(viaLink.path, 'escape-link (2).md');
    assert.equal(await readFile(join(dir, 'outside.txt'), 'utf8'), 'ห้ามอ่านหรือเขียนทับ');
    await assert.rejects(
      () =>
        host.execute(
          { tool: 'artifact_save', input: 'bad.sh', args: { content: 'echo hi' } },
          controller.signal,
        ),
      /ATTACH_UNSUPPORTED/,
    );

    // Direct workspaceToolsHost without allowWeb still denies web_fetch, browser_control, web_search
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
    for (const denied of ['web_search', 'web_fetch', 'browser_control'] as const) {
      await assert.rejects(
        () => restricted.execute({ tool: denied, input: 'https://example.org/' }, controller.signal),
        /TOOL_DENIED/,
      );
    }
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

test('public web tools strip sensitive query params in returned links while preserving outbound and file privacy checks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-public-web-sanitize-'));
  const files = join(dir, 'files');
  await mkdir(files);
  await writeFile(join(files, 'secret.txt'), 'API_KEY=sk-1234567890abcdefghijklmnop', 'utf8');

  const { evaluatePrivacyGate } = await import('../../harness/src/modules/privacy/index.js');
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files },
    publicSearch: async () => '',
  });
  const controller = new AbortController();
  const toolScope = {
    query: 'เปิดเว็บสาธารณะ',
    sessionId: 's-sanitize',
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    cancel() {},
    activity() {},
    search: async (q: string) => `ผลการค้นหา "${q}": https://www.google.com/setprefs?sig=0_1nkzrl1&hl=en`,
  };
  const host = workspaceToolsHost(toolScope, engine.harness, {
    filesDir: files,
    privacy: evaluatePrivacyGate,
    allowWeb: () => true,
    renderBrowser: async (req) => ({
      url: req.url,
      title: 'Google Preferences Link Test',
      text: 'ทดสอบหน้าเว็บที่มีพารามิเตอร์ลายเซ็นในลิงก์',
      headings: [{ level: 1, text: 'Google' }],
      tables: [],
      links: [
        {
          text: 'Set Prefs',
          url: 'https://www.google.com/setprefs?sig=0_1nkzrl1NWRKGJws&hl=en',
        },
        {
          text: 'OAuth Callback Example',
          url: 'https://example.org/callback?code=xyz123&state=ok',
        },
      ],
      truncated: false,
      provenance: 'external-untrusted',
      fetchedAt: new Date().toISOString(),
      renderedBy: 'chromium',
    }),
    fetchPage: (async (url: string) => ({
      url: `${url}?token=abc123&page=2`,
      text: 'เนื้อหาสาธารณะพร้อมลิงก์ https://example.org/doc?signature=deadbeef&lang=th',
    })) as any,
  });

  try {
    const browsed: any = await host.execute(
      { tool: 'browser', input: 'https://www.google.com' },
      controller.signal,
    );
    assert.equal(browsed.links[0].url, 'https://www.google.com/setprefs?hl=en');
    assert.equal(browsed.links[1].url, 'https://example.org/callback?state=ok');
    assert.doesNotMatch(JSON.stringify(browsed), /[?&](?:sig|code)=/);
    assert.ok(await host.outgoing(JSON.stringify(browsed), controller.signal));

    const searched: any = await host.execute(
      { tool: 'web_search', input: 'STeP CMU อุทยานวิทยาศาสตร์และเทคโนโลยี' },
      controller.signal,
    );
    assert.match(searched.results, /https:\/\/www\.google\.com\/setprefs\?hl=en/);
    assert.doesNotMatch(searched.results, /[?&]sig=/);
    assert.ok(await host.outgoing(JSON.stringify(searched), controller.signal));

    const fetched: any = await host.execute(
      { tool: 'web_fetch', input: 'https://example.com' },
      controller.signal,
    );
    assert.equal(fetched.url, 'https://example.com/?page=2');
    assert.match(fetched.text, /https:\/\/example\.org\/doc\?lang=th/);
    assert.ok(await host.outgoing(JSON.stringify(fetched), controller.signal));

    // Outbound URLs/queries and private workspace files MUST still fail closed with PRIVACY_REVIEW_REQUIRED.
    await assert.rejects(
      () =>
        host.execute(
          { tool: 'web_fetch', input: 'https://example.com/?token=secret-outbound-value' },
          controller.signal,
        ),
      /PRIVACY_REVIEW_REQUIRED/,
    );
    await assert.rejects(
      () => host.execute({ tool: 'web_search', input: 'ค้น access_token=my-secret-123' }, controller.signal),
      /PRIVACY_REVIEW_REQUIRED/,
    );
    await assert.rejects(
      () => host.execute({ tool: 'artifact_read', input: 'secret.txt' }, controller.signal),
      /PRIVACY_REVIEW_REQUIRED/,
    );
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('createEngine forwards browserToken to authenticated browser sidecar instead of falling back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-browser-auth-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const authToken = 'test-browser-sidecar-token-1234567890';
  let fallbackHits = 0;

  const { server, close } = createBrowserServer({
    authToken,
    resolve: async (host) => {
      if (host === 'www.step.cmu.ac.th') return [{ address: '202.28.24.40', family: 4 }];
      throw new Error('ENOTFOUND');
    },
    renderPage: async (req) => ({
      url: req.url,
      title: 'STeP Rendered Page',
      text: `เนื้อหาจาก Chromium: ${req.clickText || 'หน้าแรก'}`,
      headings: [{ level: 1, text: 'STeP' }],
      tables: [],
      links: [],
      truncated: false,
      provenance: 'external-untrusted' as const,
      fetchedAt: new Date().toISOString(),
      renderedBy: 'chromium' as const,
    }),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const browserUrl = `http://127.0.0.1:${port}`;

  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: {
      filesDir: files,
      allowWeb: () => true,
      browserUrl,
      browserToken: () => authToken,
      fetchPage: (async () => {
        fallbackHits += 1;
        throw new Error('UNEXPECTED_HTTP_FALLBACK');
      }) as any,
    },
    publicSearch: async () => '',
  });
  const controller = new AbortController();
  const host = await engine.harness.tools!({
    query: 'เปิดเว็บ STeP',
    sessionId: 's1',
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    cancel() {},
    activity() {},
    search: async () => '',
  });

  try {
    const unauthRes = await fetch(`${browserUrl}/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.step.cmu.ac.th/' }),
    });
    assert.equal(unauthRes.status, 401);

    const browsed: any = await host.execute(
      { tool: 'browser', input: 'https://www.step.cmu.ac.th/' },
      controller.signal,
    );
    assert.equal(browsed.renderedBy, 'chromium');

    const clicked: any = await host.execute(
      {
        tool: 'browser_control',
        input: 'open',
        args: { action: 'click', url: 'https://www.step.cmu.ac.th/', clickText: 'Activities' },
      },
      controller.signal,
    );
    assert.equal(clicked.renderedBy, 'chromium');
    assert.match(clicked.text, /Activities/);
    assert.equal(fallbackHits, 0);
  } finally {
    await close();
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('createEngine generates validated workspace images via image_generate with privacy and per-run caps', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-gen-img-tool-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAE0lEQVR4nGP4z8CAFWBifMRAEQEAP8gECfQ3l9MAAAAASUVORK5CYII=';
  let calls = 0;

  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: {
      filesDir: files,
      generateImage: async () => {
        calls += 1;
        return { model: 'step-image', b64_json: PNG_B64 };
      },
    },
    publicSearch: async () => '',
  });
  const controller = new AbortController();
  const host = await engine.harness.tools!({
    query: 'วาดภาพประกอบ',
    sessionId: 's1',
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    cancel() {},
    activity() {},
    search: async () => '',
  });

  try {
    await assert.rejects(
      () =>
        host.execute(
          { tool: 'image_generate', input: 'Draw badge with access_token=secret123456' },
          controller.signal,
        ),
      /PRIVACY_REVIEW_REQUIRED/,
    );
    assert.equal(calls, 0);

    for (let i = 0; i < 3; i++) {
      const res: any = await host.execute(
        {
          tool: 'image_generate',
          input: `Minimal geometric STeP emblem #${i + 1}`,
          args: { aspect_ratio: '16:9' },
        },
        controller.signal,
      );
      assert.match(res.path, /^generated-image-.*\.png$/);
      assert.equal(res.mime, 'image/png');
      assert.equal(res.markdown, `![ภาพที่สร้างขึ้น](step-file://${encodeURIComponent(res.path)})`);
      const disk = await readFile(join(files, res.path));
      assert.equal(disk[0], 0x89);
      assert.equal(disk[1], 0x50);
    }

    await assert.rejects(
      () => host.execute({ tool: 'image_generate', input: 'Fourth image hits run cap' }, controller.signal),
      /TOOL_OUTPUT_LIMIT/,
    );
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('task browser: browser_control goes to the Gateway with privacy-checked values; off keeps reading only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-task-browser-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const sent: Record<string, unknown>[] = [];
  let on = true;
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({}) as any,
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: {
      filesDir: files,
      allowWeb: () => true,
      renderBrowser: async (req) => ({ url: req.url, title: 'rendered', text: 'อ่านอย่างเดียว', links: [] }),
      browserActions: () => on,
      browserHost: async (params) => {
        sent.push(params);
        return { tab: 't1', snapshot: 's1', text: 'หน้าเว็บ', elements: [{ ref: 'e1', label: 'ส่ง' }] };
      },
    },
  });
  const controller = new AbortController();
  const host = await engine.harness.tools!({
    query: 'สั่งกาแฟ',
    sessionId: 'chat-9',
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    search: async () => '',
    cancel() {},
    activity() {},
  });
  try {
    const opened: any = await host.execute(
      { tool: 'browser_control', input: 'https://shop.example/', args: { action: 'open' } },
      controller.signal,
    );
    assert.equal(opened.tab, 't1');
    await host.execute(
      {
        tool: 'browser_control',
        input: 't1',
        args: { action: 'fill', snapshot: 's1', ref: 'e2' },
        content: 'ไม่หวาน',
      },
      controller.signal,
    );
    await host.execute(
      { tool: 'browser_control', input: 't1', args: { action: 'click', snapshot: 's1', ref: 'e1' } },
      controller.signal,
    );
    assert.deepEqual(
      sent.map((p) => [p.sessionId, p.action]),
      [
        ['chat-9', 'open'],
        ['chat-9', 'fill'],
        ['chat-9', 'click'],
      ],
    );
    assert.equal(sent[1].value, 'ไม่หวาน');
    assert.equal(host.readOnly?.({ tool: 'browser_control', input: 't1', args: { action: 'click' } }), false);
    // A national ID typed into a page is held back like any text leaving the organization.
    await assert.rejects(
      host.execute(
        {
          tool: 'browser_control',
          input: 't1',
          args: { action: 'fill', snapshot: 's1', ref: 'e2' },
          content: 'เลขบัตร 1-1017-00230-45-1',
        },
        controller.signal,
      ),
      /PRIVACY_REVIEW_REQUIRED/,
    );
    await assert.rejects(
      host.execute(
        { tool: 'browser_control', input: 'http://127.0.0.1/', args: { action: 'open' } },
        controller.signal,
      ),
      /WEB_ADDRESS_BLOCKED|INVALID_URL/,
    );
    // Saved sign-ins: the runtime only names the tab and the handle; the Gateway does the rest.
    await host.execute(
      { tool: 'browser_vault', input: 't1', args: { action: 'fill', handle: 'h-1' } },
      controller.signal,
    );
    await host.execute(
      { tool: 'browser_vault', input: 't1', args: { action: 'save_login' } },
      controller.signal,
    );
    assert.deepEqual(sent.slice(-2), [
      { sessionId: 'chat-9', action: 'vault_fill', tab: 't1', handle: 'h-1', submit: true },
      { sessionId: 'chat-9', action: 'vault_save', tab: 't1' },
    ]);
    assert.equal(host.readOnly?.({ tool: 'browser_vault', input: 't1', args: { action: 'list' } }), true);
    assert.equal(host.readOnly?.({ tool: 'browser_vault', input: 't1', args: { action: 'fill' } }), false);
    await assert.rejects(
      host.execute({ tool: 'browser_vault', input: 't1', args: { action: 'unlock' } }, controller.signal),
      /INVALID_INPUT/,
    );
    on = false;
    await assert.rejects(
      host.execute({ tool: 'browser_vault', input: 't1', args: { action: 'list' } }, controller.signal),
      /TOOL_DENIED/,
    );
    const before = sent.length;
    await assert.rejects(
      host.execute(
        {
          tool: 'browser_control',
          input: 't1',
          args: { action: 'fill', snapshot: 's1', ref: 'e2' },
          content: 'x',
        },
        controller.signal,
      ),
      /TOOL_DENIED|BROWSER_ACTION_UNSUPPORTED/,
    );
    assert.equal(sent.length, before, 'off: nothing goes to the Gateway');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
