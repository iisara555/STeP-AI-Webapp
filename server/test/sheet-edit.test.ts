// sheet_edit on the web: change some cells of an Excel file already in the Workspace, keep the rest of the package,
// and save the result as a new file. Synthetic workbooks only.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { createEngine, serverPolicy } from '../src/engine.ts';
import {
  toolActivityLabel,
  toolStepTarget,
  workspaceInstructions,
  workspaceToolsHost,
} from '../src/workspace-tools.ts';
import { workspaceFileReference } from '../src/workspace-file-references.ts';

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

let dir: string;
let files: string;
let engine: Awaited<ReturnType<typeof createEngine>>;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'step-sheet-edit-'));
  files = join(dir, 'files');
  await mkdir(files);
  engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({ adapter: {} as any, context: { cwd: files, env: {} } }),
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files },
  });
});
after(async () => {
  engine.close();
  await rm(dir, { recursive: true, force: true });
});

/** A small budget with a logo, a merged title, a total formula and a second sheet. */
async function budget(name: string, change?: (book: ExcelJS.Workbook) => void) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('งบ');
  sheet.getCell('A1').value = 'งบโครงการ';
  sheet.mergeCells('A1:B1');
  sheet.getCell('A2').value = 'ค่าอาหาร';
  sheet.getCell('B2').value = 1000;
  sheet.getCell('B2').numFmt = '#,##0.00';
  sheet.getCell('A3').value = 'รวม';
  sheet.getCell('B3').value = { formula: 'SUM(B2:B2)', result: 1000 };
  sheet.addImage(book.addImage({ buffer: PIXEL as never, extension: 'png' }), 'D1:E3');
  book.addWorksheet('หมายเหตุ').getCell('A1').value = 'เดิม';
  change?.(book);
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  await writeFile(join(files, name), bytes);
  return bytes;
}

function toolbox(privacy = (text: string) => ({ action: 'pass', redactedText: text })) {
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
    { filesDir: files, privacy } as any,
  );
  return (input: string, args: Record<string, unknown>) =>
    host.execute({ tool: 'sheet_edit', input, args } as any, controller.signal) as Promise<any>;
}

async function read(name: string) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await readFile(join(files, name))) as never);
  return book;
}

test('edited cells land in a new file; the original and every other part of the workbook stay as they were', async () => {
  const original = await budget('งบ.xlsx');
  const result = await toolbox()('งบ.xlsx', {
    sheet: 'งบ',
    edits: [
      { cell: 'B2', value: 2500 },
      { cell: 'C2', value: 'ปรับตามมติที่ประชุม' },
    ],
  });
  assert.equal(result.path, 'งบ (แก้ไข).xlsx');
  assert.equal(result.source, 'งบ.xlsx');
  assert.equal(result.saved, true);
  assert.equal(result.humanConfirmed, false);
  assert.equal(result.recalculation, 'required-in-spreadsheet-application');
  assert.equal(result.link, `[งบ (แก้ไข).xlsx](step-file://${encodeURIComponent('งบ (แก้ไข).xlsx')})`);
  assert.deepEqual(result.changes, [
    { cell: 'B2', before: 1000, after: 2500 },
    { cell: 'C2', before: null, after: 'ปรับตามมติที่ประชุม' },
  ]);
  assert.deepEqual(await readFile(join(files, 'งบ.xlsx')), original, 'the original is untouched');

  const sheet = (await read('งบ (แก้ไข).xlsx')).getWorksheet('งบ')!;
  assert.equal(sheet.getCell('B2').value, 2500);
  assert.equal(sheet.getCell('B2').numFmt, '#,##0.00');
  assert.equal(sheet.getCell('C2').value, 'ปรับตามมติที่ประชุม');
  assert.equal((sheet.getCell('B3').value as any).formula, 'SUM(B2:B2)');

  const [was, now] = await Promise.all([
    JSZip.loadAsync(original),
    JSZip.loadAsync(await readFile(join(files, 'งบ (แก้ไข).xlsx'))),
  ]);
  assert.deepEqual(Object.keys(now.files).sort(), Object.keys(was.files).sort());
  const changed: string[] = [];
  for (const name of Object.keys(was.files))
    if (!was.files[name].dir) {
      const [a, b] = await Promise.all([
        was.file(name)!.async('nodebuffer'),
        now.file(name)!.async('nodebuffer'),
      ]);
      if (!a.equals(b)) changed.push(name);
    }
  assert.deepEqual(changed.sort(), ['xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
});

test('a second edit never replaces the first one', async () => {
  await budget('ซ้ำ.xlsx');
  const edit = toolbox();
  const first = await edit('ซ้ำ.xlsx', { edits: [{ cell: 'B2', value: 1 }] });
  const again = await edit('ซ้ำ.xlsx', { edits: [{ cell: 'B2', value: 2 }] });
  const onEdited = await edit(first.path, { edits: [{ cell: 'B2', value: 3 }] });
  assert.equal(first.path, 'ซ้ำ (แก้ไข).xlsx');
  assert.equal(again.path, 'ซ้ำ (แก้ไข) (2).xlsx');
  assert.equal(onEdited.path, 'ซ้ำ (แก้ไข) (3).xlsx');
  assert.equal((await read('ซ้ำ (แก้ไข).xlsx')).getWorksheet('งบ')!.getCell('B2').value, 1);
});

test('text put where a number was is pointed out, since totals skip it', async () => {
  await budget('ชนิด.xlsx');
  const result = await toolbox()('ชนิด.xlsx', {
    edits: [
      { cell: 'B2', value: '2,500 บาท' },
      { cell: 'A2', value: 'ค่าวิทยากร' },
    ],
  });
  assert.deepEqual(result.numberToText, ['B2']);
});

test('formula, merged and protected cells, unknown sheets and formulas as values are refused, and nothing is saved', async () => {
  await budget('ห้าม.xlsx');
  await budget('ล็อก.xlsx', (book) => {
    (book.getWorksheet('งบ') as any).sheetProtection = { sheet: true };
  });
  await writeFile(join(files, 'ข้อมูล.csv'), 'a,b\n1,2\n');
  const kept = (await readdir(files)).sort();
  const edit = toolbox();
  const refused: [string, Record<string, unknown>, RegExp][] = [
    ['ห้าม.xlsx', { edits: [{ cell: 'B3', value: 1 }] }, /FORMULA_CELL_PROTECTED/],
    ['ห้าม.xlsx', { edits: [{ cell: 'B1', value: 'x' }] }, /MERGED_CELL_PROTECTED/],
    ['ล็อก.xlsx', { edits: [{ cell: 'B2', value: 1 }] }, /SHEET_PROTECTED/],
    ['ห้าม.xlsx', { sheet: 'ไม่มี', edits: [{ cell: 'B2', value: 1 }] }, /SHEET_NOT_FOUND/],
    ['ห้าม.xlsx', { edits: [{ cell: 'B2', value: '=SUM(A1:A2)' }] }, /FORMULA_UNSUPPORTED/],
    ['ห้าม.xlsx', { edits: [] }, /INVALID_INPUT/],
    ['ห้าม.xlsx', {}, /INVALID_INPUT/],
    ['ข้อมูล.csv', { edits: [{ cell: 'B2', value: 1 }] }, /ATTACH_UNSUPPORTED/],
    ['../ออกนอก.xlsx', { edits: [{ cell: 'B2', value: 1 }] }, /INVALID_PATH|FILE_NOT_FOUND/],
  ];
  for (const [name, args, code] of refused) await assert.rejects(edit(name, args), code);
  assert.deepEqual((await readdir(files)).sort(), kept);
});

test('a masked value is never written back over the real one', async () => {
  const secret = '1234567890123';
  await budget('คน.xlsx', (book) => {
    book.getWorksheet('งบ')!.getCell('A5').value = secret;
  });
  const masking = (text: string) => ({
    action: 'pass',
    redactedText: text.replace(/\d{13}/g, '[เลขบัตรประชาชนถูกปิดบัง]'),
  });
  const edit = toolbox(masking);
  for (const value of ['[เลขบัตรประชาชนถูกปิดบัง]', '9876543210987'])
    await assert.rejects(
      edit('คน.xlsx', { edits: [{ cell: 'A6', value }] }),
      /PRIVACY_REVIEW_REQUIRED/,
      value,
    );
  const result = await edit('คน.xlsx', { edits: [{ cell: 'A5', value: 'ลบแล้ว' }] });
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secret), 'the old value goes back masked');
});

test('a file whose name is masked is edited through its reference, and its name is not told', async () => {
  const name = 'ใบเบิก 1234567890123.xlsx';
  await budget(name);
  const masking = (text: string) => ({ action: 'pass', redactedText: text.replace(/\d{13}/g, '[ปิด]') });
  const result = await toolbox(masking)(workspaceFileReference(name), {
    edits: [{ cell: 'B2', value: 5 }],
  });
  assert.equal(result.path, 'ตาราง (แก้ไข).xlsx');
  assert.equal(result.source, workspaceFileReference(name));
});

test('the AI is told about sheet_edit, and staff see a Thai working line and the file name', () => {
  const text = workspaceInstructions(files, (t) => ({ action: 'pass', redactedText: t }) as any);
  assert.match(text, /- sheet_edit\(/);
  assert.equal(toolActivityLabel('sheet_edit'), 'กำลังแก้ไฟล์ Excel');
  assert.equal(toolStepTarget({ tool: 'sheet_edit', input: 'files/งบ.xlsx' } as any), 'งบ.xlsx');
});

test('a chat asks for the edit through the real engine and privacy check, and gets the saved file back', async () => {
  const home = await mkdtemp(join(tmpdir(), 'step-sheet-edit-chat-'));
  const chatFiles = join(home, 'files');
  await mkdir(chatFiles);
  await writeFile(join(chatFiles, 'งบ.xlsx'), await budget('ต้นแบบ.xlsx'));
  const call = (tool: string, args: unknown) =>
    '```step-tool\n' + JSON.stringify({ tool, input: 'งบ.xlsx', args }) + '\n```';
  const chat = await createEngine({
    dataDir: home,
    runtime: async () => ({
      adapter: {
        run: async (prompt: string, _connection: unknown, context: any) => {
          if (!context.system?.includes('Tools in this Cloud Workspace')) return 'คำตอบทั่วไป';
          if (!prompt.includes('<tool_results>')) return call('sheet_read', { range: 'A1:B3' });
          if (!prompt.includes('required-in-spreadsheet-application'))
            return call('sheet_edit', { sheet: 'งบ', edits: [{ cell: 'B2', value: 2500 }] });
          const link = /\[งบ \(แก้ไข\)\.xlsx\]\(step-file:[^)]+\)/.exec(prompt)?.[0];
          return `แก้ช่อง B2 จาก 1000 เป็น 2500 แล้ว ${link}`;
        },
      } as any,
      context: { cwd: chatFiles, env: {} },
    }),
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: chatFiles },
  });
  try {
    chat.store.put('connection', 'central', {
      id: 'central',
      provider: 'compatible',
      mode: 'api',
      ready: true,
    });
    const session = chat.store.create('central', 'cc');
    await chat.work.run(session.id, 'แก้ค่าอาหารในไฟล์งบเป็น 2500', '', true, undefined, 'chat');
    const saved = chat.store.session(session.id);
    assert.match(
      saved.messages.at(-1)?.text || '',
      /แก้ช่อง B2 .*step-file:\/\//,
      JSON.stringify(saved.runs?.at(-1)?.steps?.flatMap((step) => step.tools || [])),
    );
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await readFile(join(chatFiles, 'งบ (แก้ไข).xlsx'))) as never);
    assert.equal(book.getWorksheet('งบ')!.getCell('B2').value, 2500);
  } finally {
    chat.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('a blocked before value leaves no edited copy behind', async () => {
  await budget('blocked.xlsx', (book) => {
    book.getWorksheet('งบ')!.getCell('A5').value = 'synthetic-blocked';
  });
  const existing = await readdir(files);
  const edit = toolbox((text) => ({
    action: text === 'synthetic-blocked' ? 'block-external' : 'pass',
    redactedText: text,
  }));
  await assert.rejects(
    edit('blocked.xlsx', { edits: [{ cell: 'A5', value: 'new' }] }),
    /PRIVACY_REVIEW_REQUIRED/,
  );
  assert.deepEqual(await readdir(files), existing);
});
