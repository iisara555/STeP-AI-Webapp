import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { createEngine, serverPolicy, type Runtime } from '../src/engine.ts';
import { workspaceInstructions, workspaceToolsHost } from '../src/workspace-tools.ts';
import {
  createDocFile,
  createSlidesFile,
  DOC_CREATE_IN_PROTOCOL,
  OFFICE_FILE_INSTRUCTIONS,
  sidecarPdfPrinter,
} from '../src/office-files.ts';
import { createBrowserServer, pdfRequest } from '../src/browser/service.ts';
import { sheetWorker } from '../../harness/desktop/electron/sheets.ts';

// Synthetic content only; nothing leaves the process.
const MEMO = [
  '# บันทึกข้อความ',
  '',
  'ส่วนราชการ ฝ่ายบริหารทดสอบ โทร [รอยืนยัน: เบอร์โทร]',
  '',
  'เรื่อง ขออนุมัติจัดซื้อวัสดุสำนักงาน',
  '',
  'เรียน ผู้อำนวยการ',
  '',
  'ด้วยฝ่ายบริหารทดสอบมีความประสงค์จะจัดซื้อวัสดุสำนักงาน',
  '',
  '| รายการ | จำนวน |',
  '|---|---|',
  '| กระดาษ A4 | 10 รีม |',
].join('\n');
const DECK = {
  title: 'สรุปทดสอบ',
  slides: [
    { title: 'ภาพรวม', bullets: ['ข้อหนึ่ง', 'ข้อสอง'] },
    {
      title: 'ตัวเลข',
      chart: { type: 'bar', categories: ['ก', 'ข'], series: [{ name: 'ยอด', values: [1, 2] }] },
    },
  ],
};
const onePagePdf = async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  return pdf.save();
};
const tool = (value: Record<string, unknown>) => '```step-tool\n' + JSON.stringify(value) + '\n```';

test('a Word file from Markdown has the Desktop layout, embedded fonts and the draft notice for blanks', async () => {
  const made = await createDocFile({ format: 'docx', markdown: MEMO, documentTool: 'memo' });
  const zip = await JSZip.loadAsync(made.bytes);
  const body = (await zip.file('word/document.xml')!.async('string')).replace(/<[^>]+>|\u200b/g, '');
  assert.match(body, /ขออนุมัติจัดซื้อวัสดุสำนักงาน/);
  assert.match(body, /ช่องที่ยังต้องเติม/, 'a blank makes the file a draft that lists what to check');
  assert.equal(made.blanks, 1);
  assert.equal(made.fonts, 'embedded');
  assert.ok(Object.keys(zip.files).some((name) => name.startsWith('word/fonts/')));
  const plain = await createDocFile({ format: 'docx', markdown: '# สรุป\n\nเนื้อหาทดสอบ' });
  assert.equal(plain.blanks, undefined);
});

test('a PDF is printed from the exporter page with its fonts; without a printer or with a picture it is refused', async () => {
  let printed = '';
  const made = await createDocFile({
    format: 'pdf',
    markdown: MEMO,
    documentTool: 'memo',
    printPdf: async (html) => {
      printed = html;
      return onePagePdf();
    },
  });
  assert.equal(made.pages, 1);
  assert.match(printed, /@font-face\{font-family:'TH Sarabun New'/);
  assert.match(printed, /ขออนุมัติจัดซื้อวัสดุสำนักงาน/);
  await assert.rejects(createDocFile({ format: 'pdf', markdown: MEMO }), /PDF_UNAVAILABLE/);
  await assert.rejects(
    createDocFile({
      format: 'pdf',
      markdown: MEMO,
      printPdf: async () => new TextEncoder().encode('not a pdf'),
    }),
    /ARTIFACT_VERIFICATION_FAILED/,
  );
  await assert.rejects(
    createDocFile({
      format: 'docx',
      markdown: '# ภาพ\n\n![แผนผัง](step-asset:00000000-0000-4000-8000-000000000001)',
    }),
    /UNSUPPORTED_EXPORT_ELEMENT/,
  );
  await assert.rejects(createDocFile({ format: 'docx', markdown: '   ' }), /INVALID_INPUT/);
});

test('a PowerPoint file is made by the pinned sheet worker and its slides are counted before saving', async () => {
  const signal = new AbortController().signal;
  const made = await createSlidesFile(DECK, signal, sheetWorker);
  assert.equal(made.slides, 2);
  const zip = await JSZip.loadAsync(made.bytes);
  assert.match(await zip.file('ppt/slides/slide1.xml')!.async('string'), /ภาพรวม/);
  await assert.rejects(
    createSlidesFile({ slides: [{ title: 'x', bullets: Array(6).fill('ข้อ') }] }, signal, sheetWorker),
    /SLIDE_CONTENT_LIMIT/,
  );
  await assert.rejects(createSlidesFile([], signal, sheetWorker), /INVALID_INPUT/);
});

test('the Workspace host saves Word, PDF and PowerPoint files without replacing one and returns a link line', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-office-host-'));
  const files = join(dir, 'files');
  await mkdir(files);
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
    } as any,
    engine.harness,
    {
      filesDir: files,
      privacy: (text: string) => ({ action: 'pass', redactedText: text.replace(/\d{13}/g, '[เลขประจำตัว]') }),
      browserUrl: 'http://127.0.0.1:9',
    } as any,
  );
  const run = (request: Record<string, unknown>) =>
    host.execute(request as any, controller.signal) as Promise<any>;
  try {
    const first = await run({
      tool: 'doc_create',
      input: 'สรุป.docx',
      content: '# สรุป\n\nเลข 1234567890123',
    });
    assert.equal(first.path, 'สรุป.docx');
    assert.equal(first.link, `[สรุป.docx](step-file://${encodeURIComponent('สรุป.docx')})`);
    assert.equal(first.humanConfirmed, false);
    const second = await run({ tool: 'doc_create', input: 'สรุป.docx', content: '# สรุปรอบสอง' });
    assert.equal(second.path, 'สรุป (2).docx');
    const zip = await JSZip.loadAsync(await readFile(join(files, 'สรุป.docx')));
    const text = (await zip.file('word/document.xml')!.async('string')).replace(/<[^>]+>|\u200b/g, '');
    assert.doesNotMatch(text, /1234567890123/, 'the privacy check masks the file like any other output');
    assert.match(text, /\[เลขประจำตัว\]/);
    const deck = await run({ tool: 'slides_create', input: 'สไลด์', args: { spec: DECK } });
    assert.equal(deck.path, 'สไลด์.pptx');
    assert.equal(deck.slides, 2);
    await assert.rejects(
      run({ tool: 'doc_create', input: 'บันทึก.txt', content: '# x' }),
      /ATTACH_UNSUPPORTED/,
    );
    await assert.rejects(
      run({ tool: 'slides_create', input: 'x.docx', args: { spec: DECK } }),
      /ATTACH_UNSUPPORTED/,
    );
    await assert.rejects(run({ tool: 'doc_create', input: 'ว่าง.docx' }), /INVALID_INPUT/);
    await assert.rejects(
      run({ tool: 'doc_create', input: 'x.docx', content: '# x', args: { documentTool: 'poster' } }),
      /INVALID_INPUT/,
    );
    // Nothing listens on the print address: the PDF is refused, and no half-made file is left.
    await assert.rejects(
      run({ tool: 'doc_create', input: 'สรุป.pdf', content: '# สรุป' }),
      /PDF_UNAVAILABLE/,
    );
    assert.deepEqual((await readdir(files)).sort(), ['สรุป (2).docx', 'สรุป.docx', 'สไลด์.pptx']);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the print service prints only with its token and a well-formed page', async () => {
  const seen: string[] = [];
  const { server, close } = createBrowserServer({
    authToken: 'synthetic-token',
    printPdf: async (req) => {
      seen.push(req.html);
      return onePagePdf();
    },
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const post = (body: unknown, token?: string) =>
      fetch(url + '/pdf', {
        method: 'POST',
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body: JSON.stringify(body),
      });
    assert.equal((await post({ html: '<p>x</p>' })).status, 401);
    assert.equal((await post({ html: '' }, 'synthetic-token')).status, 400);
    assert.equal(
      (await post({ html: '<p>x</p>', settings: { displayHeaderFooter: 'yes' } }, 'synthetic-token')).status,
      400,
    );
    const ok = await post({ html: '<p>ทดสอบ</p>' }, 'synthetic-token');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'application/pdf');
    const signal = new AbortController().signal;
    const bytes = await sidecarPdfPrinter(url, () => 'synthetic-token', signal)('<p>ผ่านตัวพิมพ์</p>');
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
    assert.deepEqual(seen, ['<p>ทดสอบ</p>', '<p>ผ่านตัวพิมพ์</p>']);
    await assert.rejects(sidecarPdfPrinter(url, () => 'wrong', signal)('<p>x</p>'), /PDF_UNAVAILABLE/);
  } finally {
    await close();
  }
  assert.deepEqual(
    pdfRequest({
      html: 'x',
      settings: { displayHeaderFooter: true, headerTemplate: 'h', footerTemplate: 'f', extra: 1 },
    }),
    {
      html: 'x',
      settings: { displayHeaderFooter: true, headerTemplate: 'h', footerTemplate: 'f' },
    },
  );
});

test('the AI is told about doc_create only when the pinned protocol can carry it', () => {
  const dir = tmpdir();
  const text = workspaceInstructions(
    dir,
    (value: string) => ({ action: 'pass', redactedText: value }) as any,
  );
  assert.match(text, /slides_create makes a PowerPoint/);
  assert.ok(text.includes(OFFICE_FILE_INSTRUCTIONS));
  assert.equal(/doc_create/.test(text), DOC_CREATE_IN_PROTOCOL);
});

test('a chat run asks for PowerPoint (and Word when the protocol has it) and answers with the saved files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-office-run-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const runtime: Runtime = async () => ({
    adapter: {
      run: async (prompt: string, _connection: unknown, context: any) => {
        if (!context.system?.includes('Tools in this Cloud Workspace')) return 'คำตอบทั่วไป';
        if (!prompt.includes('สไลด์สรุป.pptx'))
          return tool({ tool: 'slides_create', input: 'สไลด์สรุป.pptx', args: { spec: DECK } });
        if (DOC_CREATE_IN_PROTOCOL && !prompt.includes('รายงานสรุป.docx'))
          return tool({
            tool: 'doc_create',
            input: 'รายงานสรุป.docx',
            content: '# รายงานสรุป\n\nเนื้อหาทดสอบ',
          });
        return 'ทำไฟล์ให้แล้ว\n\n[สไลด์สรุป.pptx](step-file://สไลด์สรุป.pptx)';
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
    await engine.work.run(
      session.id,
      'ทำสไลด์และไฟล์ Word สรุปจากข้อมูลสังเคราะห์',
      '',
      true,
      undefined,
      'chat',
    );
    const done = engine.store.session(session.id);
    const used = done.runs?.at(-1)?.steps?.flatMap((step) => step.tools || []) || [];
    assert.match(done.messages.at(-1)?.text || '', /ทำไฟล์ให้แล้ว/, JSON.stringify(used));
    assert.ok(used.some((t) => t.tool === 'slides_create' && t.ok));
    const names = await readdir(files);
    assert.ok(names.includes('สไลด์สรุป.pptx'));
    assert.equal(names.includes('รายงานสรุป.docx'), DOC_CREATE_IN_PROTOCOL);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});
