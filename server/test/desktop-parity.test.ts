import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, Packer, Paragraph } from 'docx';
import { PDFDocument } from 'pdf-lib';
import { Questions } from '../../harness/desktop/electron/questions.ts';
import { loadPacketPdf } from '../../harness/desktop/electron/receipt-packets.ts';
import { createEngine, serverPolicy, type Runtime } from '../src/engine.ts';
import { createGateway } from '../src/gateway/http.ts';
import { FileStore } from '../src/gateway/files.ts';
import { KnowledgeService } from '../src/gateway/knowledge.ts';
import { ReceiptPacketService } from '../src/gateway/receipt-packets.ts';
import {
  blankClaim,
  withClaim,
  type ClaimListItem,
  type ClaimPacket,
} from '../../packages/harness-core/src/claim-rules.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const PEOPLE: Record<string, Identity> = {
  staff: { userId: 'alice', email: 'alice@step.example', admin: false },
  other: { userId: 'bob', email: 'bob@step.example', admin: false },
  admin: { userId: 'admin1', email: 'admin@step.example', admin: true },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

// Valid 1x1 transparent PNG.
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=',
  'base64',
);

async function makeValidPdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  return Buffer.from(await doc.save());
}

test('KnowledgeService and HTTP routes serve bundled docs and enforce admin on pack updates', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-parity-knowledge-'));
  const knowledge = new KnowledgeService({ dataRoot });
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const runs = new RunService(manager, () => {}, DEFAULT_QUOTAS);
  const gw = createGateway({
    authenticate,
    manager,
    runs,
    files: new FileStore(manager),
    knowledge,
    audit: () => {},
  });
  await new Promise<void>((done) => gw.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(gw.address() as AddressInfo).port}`;

  try {
    const listRes = await fetch(`${base}/api/knowledge`, { headers: { Authorization: 'Bearer staff' } });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      status: { source: string; documentCount: number };
      documents: any[];
    };
    assert.equal(listJson.status.source, 'bundled');
    assert.ok(listJson.documents.length > 0);

    const firstId = listJson.documents[0].id as string;
    const readRes = await fetch(`${base}/api/knowledge/${encodeURIComponent(firstId)}`, {
      headers: { Authorization: 'Bearer staff' },
    });
    assert.equal(readRes.status, 200);
    const readJson = (await readRes.json()) as { document: { id: string; content: string } };
    assert.equal(readJson.document.id, firstId);
    assert.ok(readJson.document.content.length > 10);

    await assert.rejects(() => knowledge.read('../etc/passwd'), /KNOWLEDGE_NOT_FOUND/);
    await assert.rejects(() => knowledge.read('unknown-doc-xyz'), /KNOWLEDGE_NOT_FOUND/);

    const refreshDenied = await fetch(`${base}/api/knowledge/refresh`, {
      method: 'POST',
      headers: { Authorization: 'Bearer staff' },
    });
    assert.equal(refreshDenied.status, 403);

    const resetDenied = await fetch(`${base}/api/knowledge/reset`, {
      method: 'POST',
      headers: { Authorization: 'Bearer staff' },
    });
    assert.equal(resetDenied.status, 403);
  } finally {
    gw.closeAllConnections();
    await new Promise((done) => gw.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('FileStore.preview renders md, txt, png, pdf, docx and rejects unsupported extensions', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-parity-preview-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const files = new FileStore(manager);
  const ws = await manager.create('alice', { name: 'Preview Workspace' });
  const dir = await manager.filesDir('alice', ws.id);
  await mkdir(dir, { recursive: true });

  const docx = new Document({
    sections: [{ children: [new Paragraph('ทดสอบเอกสารเวิร์ดในระบบ')] }],
  });
  const docxBuf = await Packer.toBuffer(docx);
  const pdfBuf = await makeValidPdfBytes();

  await writeFile(join(dir, 'notes.md'), '# หัวข้อใหญ่\n\nรายละเอียดทดสอบ');
  await writeFile(join(dir, 'plain.txt'), 'บรรทัดหนึ่ง');
  await writeFile(join(dir, 'pixel.png'), VALID_PNG);
  await writeFile(join(dir, 'sample.pdf'), pdfBuf);
  await writeFile(join(dir, 'memo.docx'), docxBuf);
  await writeFile(join(dir, 'archive.zip'), Buffer.from('PK'));

  const runs = new RunService(manager, () => {}, DEFAULT_QUOTAS);
  const gw = createGateway({ authenticate, manager, runs, files, audit: () => {} });
  await new Promise<void>((done) => gw.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(gw.address() as AddressInfo).port}`;

  try {
    const md = await files.preview('alice', ws.id, 'notes.md');
    assert.equal(md.kind, 'text');
    assert.equal(md.markdown, true);
    assert.match(md.text, /หัวข้อใหญ่/);

    const txt = await files.preview('alice', ws.id, 'plain.txt');
    assert.equal(txt.kind, 'text');
    assert.equal(txt.markdown, false);

    const png = await files.preview('alice', ws.id, 'pixel.png');
    assert.equal(png.kind, 'image');
    assert.ok(png.url.startsWith('data:image/png;base64,'));

    const pdf = await files.preview('alice', ws.id, 'sample.pdf');
    assert.equal(pdf.kind, 'pdf');
    assert.equal(pdf.bytes, pdfBuf.length);

    const word = await files.preview('alice', ws.id, 'memo.docx');
    assert.equal(word.kind, 'document');
    assert.ok(word.blocks.some((b: any) => JSON.stringify(b).includes('ทดสอบเอกสารเวิร์ดในระบบ')));

    await assert.rejects(() => files.preview('alice', ws.id, 'archive.zip'), /PREVIEW_UNSUPPORTED/);

    const httpPreview = await fetch(`${base}/api/workspaces/${ws.id}/files/notes.md/preview`, {
      headers: { Authorization: 'Bearer staff' },
    });
    assert.equal(httpPreview.status, 200);
    const previewBody = (await httpPreview.json()) as { kind: string; markdown: boolean };
    assert.equal(previewBody.kind, 'text');
    assert.equal(previewBody.markdown, true);
  } finally {
    gw.closeAllConnections();
    await new Promise((done) => gw.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('ask_user tool emits question events and forwards user answer or cancellation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-parity-question-'));
  const files = join(dir, 'files');
  await mkdir(files, { recursive: true });
  const events: any[] = [];
  const questions = new Questions((ev) => {
    events.push(ev);
    if (ev.type === 'question' && ev.question?.question === 'เลือกหมวดหมู่') {
      const qid = ev.question.id;
      queueMicrotask(() => questions.respond(qid, 'หมวด ข'));
    }
  });

  const runtime: Runtime = async () => ({
    adapter: {
      run: async (prompt: string, _connection: unknown, context: any) => {
        if (!context.system?.includes('Tools in this Cloud Workspace')) return 'คำตอบทั่วไป';
        if (!prompt.includes('<tool_results>')) {
          return '```step-tool\n{"tool":"ask_user","input":"เลือกหมวดหมู่","args":{"options":["หมวด ก","หมวด ข"]}}\n```';
        }
        assert.match(prompt, /หมวด ข/);
        return 'ดำเนินการตามหมวด ข แล้ว';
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
    emit: (ev) => events.push(ev),
    ask: (sessionId, question, options, signal) => questions.ask(sessionId, question, options, signal),
  });
  engine.store.put('connection', 'central', {
    id: 'central',
    provider: 'compatible',
    mode: 'api',
    ready: true,
  });

  try {
    const session = engine.store.create('central', 'cc');
    await engine.work.run(session.id, 'ช่วยเลือกหมวดหมู่และดำเนินการต่อ', '', true, undefined, 'chat');
    const done = engine.store.session(session.id);
    assert.equal(done.status, 'review');
    assert.equal(done.messages.at(-1)?.text, 'ดำเนินการตามหมวด ข แล้ว');
    assert.ok(events.some((e) => e.type === 'question' && e.question.question === 'เลือกหมวดหมู่'));
    assert.ok(events.some((e) => e.type === 'question-close'));

    const abort = new AbortController();
    const pendingCancel = questions.ask(session.id, 'ยกเลิกใช่ไหม', [], abort.signal);
    abort.abort();
    assert.equal(await pendingCancel, null);
  } finally {
    questions.close();
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('ReceiptPacketService creates packets, imports sources/disbursement, exports DOCX & PDF, and serves HTTP routes', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-parity-packets-'));
  const service = new ReceiptPacketService({ dataRoot });
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const runs = new RunService(manager, () => {}, DEFAULT_QUOTAS);
  const gw = createGateway({
    authenticate,
    manager,
    runs,
    files: new FileStore(manager),
    receiptPackets: service,
    audit: () => {},
  });
  await new Promise<void>((done) => gw.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(gw.address() as AddressInfo).port}`;

  try {
    const created = await service.create('alice');
    assert.ok(created.id);

    const pdfSource = await makeValidPdfBytes();
    const added = await service.addSources('alice', created.id, created.revision, [
      { name: 'slip.png', bytes: VALID_PNG },
      { name: 'invoice.pdf', bytes: pdfSource },
    ]);
    assert.equal(added.packet.documents.length, 2);
    assert.equal(added.skipped.length, 0);

    await assert.rejects(
      () =>
        service.addSources('alice', created.id, added.packet.revision, [
          { name: 'slip-copy.png', bytes: VALID_PNG },
        ]),
      /PACKET_DUPLICATE_SOURCE/,
    );

    const saved = await service.save('alice', {
      ...added.packet,
      title: 'ค่าเดินทางทดสอบ',
      project: 'โครงการสังเคราะห์',
      purpose: 'ทดสอบจัดชุดเอกสารเบิกจ่าย',
      voucher: {
        ...added.packet.voucher,
        recipient: 'นางสาวทดสอบ สังเคราะห์',
        address: '99 ถ.สุเทพ เชียงใหม่',
        date: '01/12/2569',
        items: [{ description: 'ค่าเดินทางทดสอบ', amount: '150.00' }],
      },
      disbursement: {
        ...added.packet.disbursement,
        payee: 'นางสาวทดสอบ สังเคราะห์',
        date: '01/12/2569',
        items: [{ description: 'ค่าเดินทางทดสอบ', gross: '150.00', withholding: '0', deduction: '0' }],
      },
    });

    const confirmed = await service.save('alice', {
      ...saved,
      voucher: { ...saved.voucher, checked: true },
    });
    const imported = await service.importDisbursement('alice', confirmed.id, confirmed.revision);
    assert.ok(imported.disbursement.items.length >= 1);

    const voucherDocx = await service.exportPacket('alice', imported.id, imported.revision, 'voucher-docx');
    assert.equal(voucherDocx.bytes.subarray(0, 2).toString('utf8'), 'PK');

    const afpDocx = await service.exportPacket('alice', imported.id, imported.revision, 'disbursement-docx');
    assert.equal(afpDocx.bytes.subarray(0, 2).toString('utf8'), 'PK');

    const packetPdf = await service.exportPacket('alice', imported.id, imported.revision, 'packet-pdf');
    assert.equal(packetPdf.bytes.subarray(0, 5).toString('utf8'), '%PDF-');
    const loadedPdf = await loadPacketPdf(packetPdf.bytes);
    assert.ok(loadedPdf.getPageCount() >= 2);

    const listRes = await fetch(`${base}/api/receipt-packets`, {
      headers: { Authorization: 'Bearer staff' },
    });
    assert.equal(listRes.status, 200);
    const items = (await listRes.json()) as any[];
    assert.equal(items.length, 1);

    const exportRes = await fetch(`${base}/api/receipt-packets/${imported.id}/export`, {
      method: 'POST',
      headers: { Authorization: 'Bearer staff', 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'voucher-docx', revision: imported.revision }),
    });
    assert.equal(exportRes.status, 200);
    const expBytes = Buffer.from(await exportRes.arrayBuffer());
    assert.equal(expBytes.subarray(0, 2).toString('utf8'), 'PK');
  } finally {
    gw.closeAllConnections();
    await new Promise((done) => gw.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('a claim keeps its checked answers beside the packet, and its files stay with their owner', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-claims-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const gw = createGateway({
    authenticate,
    manager,
    runs: new RunService(manager, () => {}, DEFAULT_QUOTAS),
    files: new FileStore(manager),
    receiptPackets: new ReceiptPacketService({ dataRoot }),
    audit: () => {},
  });
  await new Promise<void>((done) => gw.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(gw.address() as AddressInfo).port}/api/receipt-packets`;
  const call = (path: string, who: string, method = 'GET', body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${who}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    const service = new ReceiptPacketService({ dataRoot });
    const created = await service.create('alice');
    const { packet } = await service.addSources('alice', created.id, created.revision, [
      { name: 'ใบเสร็จ.png', bytes: VALID_PNG },
    ]);
    const source = packet.documents[0].id;
    const claim = {
      ...blankClaim(),
      code: 'B1',
      use: 'training' as const,
      money: 'loan' as const,
      confirmed: true,
      receipt: { seller: 'ร้านตัวอย่าง', date: '1 ธค 2568', total: '1,200' },
      files: { receipt: [source, 'someone-elses-file'] },
    };
    const saved = await call(`/${packet.id}`, 'staff', 'PUT', { packet: withClaim(packet, claim) });
    assert.equal(saved.status, 200);

    const stored = (await (await call(`/${packet.id}`, 'staff')).json()) as ClaimPacket;
    assert.deepEqual(stored.claim!.files, { receipt: [source] });
    assert.equal(stored.claim!.receipt.seller, 'ร้านตัวอย่าง');
    const [item] = (await (await call('', 'staff')).json()) as { claim: ClaimListItem }[];
    assert.equal(item.claim.code, 'B1');
    assert.equal(item.claim.step, 'papers');
    assert.equal(item.claim.late, true);

    // An unknown code is refused and changes nothing.
    const refused = await call(`/${packet.id}`, 'staff', 'PUT', {
      packet: { ...stored, claim: { ...stored.claim, code: 'Z9' } },
    });
    assert.ok(refused.status >= 400 && refused.status < 500, String(refused.status));
    assert.equal(((await (await call(`/${packet.id}`, 'staff')).json()) as ClaimPacket).claim!.code, 'B1');

    const file = await call(`/${packet.id}/sources/${source}`, 'staff');
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-disposition') ?? '', /^attachment/);
    assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), VALID_PNG);
    for (const path of [`/${packet.id}`, `/${packet.id}/sources/${source}`]) {
      const denied = await call(path, 'other');
      assert.ok(denied.status >= 400 && denied.status < 500, `${path} ${denied.status}`);
    }
    assert.equal((await call(`/${packet.id}/sources/missing-source`, 'staff')).ok, false);

    const pdf = await service.exportPacket('alice', stored.id, stored.revision, 'packet-pdf');
    assert.ok((await loadPacketPdf(pdf.bytes)).getPageCount() >= 2);
  } finally {
    gw.closeAllConnections();
    await new Promise((done) => gw.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  }
});
