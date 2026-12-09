// Automated security regression tests (Phase 4 — P0 File Upload, Magic Bytes, Quota TOCTOU, ZIP Bomb & Isolated Preview).
// Synthetic files only; never touches production or real employee data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import JSZip from 'jszip';
import { FileStore, validateUploadBytes } from '../src/gateway/files.ts';
import { isolatedFilePreview } from '../src/gateway/office-preview-safe.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

function bodyStream(data: Uint8Array | string, contentLength?: number): IncomingMessage {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
  return Object.assign(Readable.from([buf]), {
    headers: contentLength !== undefined ? { 'content-length': String(contentLength) } : {},
  }) as unknown as IncomingMessage;
}

const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_PDF = Buffer.from('%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n', 'utf8');

async function makeZip(entries: Record<string, string | Buffer>, level = 9): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) {
    zip.file(name, content, { compression: 'DEFLATE', compressionOptions: { level } });
  }
  return await zip.generateAsync({ type: 'nodebuffer' });
}

test('SEC-010: File upload rejects spoofed PHP/HTML/SVG/executables and double extensions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-sec-upload-'));
  const manager = new RuntimeManager({ dataRoot: dir, driver: heldDriver().driver });
  const files = new FileStore(manager, { fileBytes: 1_000_000, userBytes: 5_000_000 });
  try {
    const ws = await manager.create('alice', { name: 'ทดสอบอัปโหลด' });

    // Spoofed PHP shell / HTML / SVG disguised under allowed extensions
    const spoofedCases: [string, string | Buffer][] = [
      ['shell.php', '<?php system($_GET["c"]); ?>'],
      ['shell.jpg.php', '<?php echo 1; ?>'],
      ['shell.php.jpg', '<?php echo 1; ?>'],
      ['xss.html', '<script>alert(1)</script>'],
      ['xss.svg', '<svg onload=alert(1)></svg>'],
      ['fake.png', '<html><script>alert(1)</script></html>'],
      ['fake.jpg', '<svg onload=alert(1)>'],
      ['fake.pdf', '<?php echo "pwn"; ?>'],
      ['fake.docx', '<?php echo "not a zip"; ?>'],
      ['fake.xlsx', '<html>not xlsx</html>'],
      ['shell.txt', '<?php system("id"); ?>'],
      ['script.md', '#!/bin/sh\nid\n'],
      ['pe.txt', Buffer.from([0x4d, 0x5a, 0x90, 0x00])],
      ['elf.csv', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02])],
      ['nul.txt', Buffer.from('hello\0world')],
    ];
    for (const [name, payload] of spoofedCases) {
      await assert.rejects(
        () => files.save('alice', ws.id, name, bodyStream(payload)),
        { code: 'FILE_UNSUPPORTED' },
        `Expected ${name} to be rejected`,
      );
    }

    // Legitimate files succeed
    const png = await files.save('alice', ws.id, 'receipt.png', bodyStream(VALID_PNG));
    assert.equal(png.name, 'receipt.png');
    const pdf = await files.save('alice', ws.id, 'memo.pdf', bodyStream(VALID_PDF));
    assert.equal(pdf.name, 'memo.pdf');
    const md = await files.save('alice', ws.id, 'notes.md', bodyStream('# สรุปงาน\nข้อความปกติ'));
    assert.equal(md.name, 'notes.md');
    // Double extension with legitimate PNG magic bytes is stored safely as data (never executed)
    const doubleExt = await files.save('alice', ws.id, 'photo.php.png', bodyStream(VALID_PNG));
    assert.equal(doubleExt.mime, 'image/png');
    validateUploadBytes('.png', VALID_PNG);
  } finally {
    await manager.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('SEC-010: Concurrent uploads cannot bypass per-user storage quota (TOCTOU closed)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-sec-quota-race-'));
  const manager = new RuntimeManager({ dataRoot: dir, driver: heldDriver().driver });
  // Quota allows at most 1,000 bytes total per user; each upload is 450 bytes -> at most 2 can succeed.
  const files = new FileStore(manager, { fileBytes: 1_000, userBytes: 1_000 });
  try {
    const ws = await manager.create('alice', { name: 'โควตา' });
    const payload = 'a'.repeat(450);
    const results = await Promise.allSettled([
      files.save('alice', ws.id, 'one.txt', bodyStream(payload)),
      files.save('alice', ws.id, 'two.txt', bodyStream(payload)),
      files.save('alice', ws.id, 'three.txt', bodyStream(payload)),
      files.save('alice', ws.id, 'four.txt', bodyStream(payload)),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.ok(ok.length <= 2, `At most 2 uploads may fit 1000B quota, got ${ok.length}`);
    assert.ok(failed.length >= 2);
    for (const f of failed) {
      assert.equal((f.reason as { code?: string })?.code, 'STORAGE_FULL');
    }
    const usage = await files.usage('alice');
    assert.ok(usage.usedBytes <= 1_000, `Final usage ${usage.usedBytes} exceeded 1000B limit`);
  } finally {
    await manager.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('SEC-010: Symlinks in Workspace files folder are refused on preview, open, and read', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'step-sec-symlink-'));
  const manager = new RuntimeManager({ dataRoot: dir, driver: heldDriver().driver });
  const files = new FileStore(manager);
  try {
    const ws = await manager.create('alice', { name: 'ลิงก์' });
    const filesDir = await manager.filesDir('alice', ws.id);
    const linkPath = join(filesDir, 'leak.txt');
    try {
      await symlink(join(dir, 'outside.txt'), linkPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EPERM')
        return t.skip('symlink requires privilege on Windows');
      throw err;
    }
    await assert.rejects(() => files.preview('alice', ws.id, 'leak.txt'), { code: 'FILE_NOT_FOUND' });
    await assert.rejects(() => files.open('alice', ws.id, 'leak.txt'), { code: 'FILE_NOT_FOUND' });
    await assert.rejects(() => files.read('alice', ws.id, 'leak.txt', 1024), { code: 'FILE_NOT_FOUND' });
  } finally {
    await manager.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('SEC-003: Isolated Office preview blocks ZIP bombs, Zip Slip, and XXE while rendering valid DOCX/PPTX/XLSX', async () => {
  // 1. High-compression ZIP bomb (500 KB of repeated 'A' compresses to < 1 KB -> ratio > 100x)
  const bombDocx = await makeZip({
    'word/document.xml': `<w:document><w:body><w:p><w:r><w:t>${'A'.repeat(400_000)}</w:t></w:r></w:p></w:body></w:document>`,
  });
  await assert.rejects(() => isolatedFilePreview(bombDocx, '.docx'), { code: 'PREVIEW_LIMIT' });

  // 2. Zip Slip entry path (../evil.xml)
  const zipSlip = await makeZip({
    '../evil.xml': '<x/>',
    'word/document.xml': '<w:document><w:body/></w:document>',
  });
  await assert.rejects(() => isolatedFilePreview(zipSlip, '.docx'), { code: 'PREVIEW_UNREADABLE' });

  // 3. XXE / DOCTYPE declaration inside XML
  const xxeDocx = await makeZip({
    'word/document.xml':
      '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>',
  });
  await assert.rejects(() => isolatedFilePreview(xxeDocx, '.docx'), { code: 'PREVIEW_UNREADABLE' });

  // 4. Valid DOCX parses cleanly inside isolated worker
  const validDocx = await makeZip({
    'word/document.xml':
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>รายงานประจำเดือน</w:t></w:r></w:p><w:p><w:r><w:t>รายละเอียดทดสอบ</w:t></w:r></w:p></w:body></w:document>',
  });
  const docxPreview = await isolatedFilePreview(validDocx, '.docx');
  assert.equal(docxPreview.kind, 'document');
  assert.deepEqual(docxPreview.blocks, [
    { kind: 'heading', text: 'รายงานประจำเดือน' },
    { kind: 'paragraph', text: 'รายละเอียดทดสอบ' },
  ]);

  // 5. Valid XLSX parses cleanly without ExcelJS inside isolated worker
  const validXlsx = await makeZip({
    'xl/workbook.xml':
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="งบประมาณ" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml':
      '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>รายการ</t></si><si><t>ยอดเงิน</t></si><si><t>ค่าเอกสาร</t></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1500</v></c></row></sheetData></worksheet>',
  });
  const xlsxPreview = await isolatedFilePreview(validXlsx, '.xlsx');
  assert.equal(xlsxPreview.kind, 'sheet');
  assert.deepEqual(xlsxPreview.blocks, [
    { kind: 'section', title: 'งบประมาณ' },
    {
      kind: 'table',
      rows: [
        ['รายการ', 'ยอดเงิน'],
        ['ค่าเอกสาร', '1500'],
      ],
    },
  ]);

  // 6. Valid PPTX parses cleanly inside isolated worker
  const validPptx = await makeZip({
    'ppt/slides/slide1.xml':
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>สไลด์แรก</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  });
  const pptxPreview = await isolatedFilePreview(validPptx, '.pptx');
  assert.equal(pptxPreview.kind, 'slides');
  assert.deepEqual(pptxPreview.blocks, [
    { kind: 'section', title: '1' },
    { kind: 'paragraph', text: 'สไลด์แรก' },
  ]);
});
