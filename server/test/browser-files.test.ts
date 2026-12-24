import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { BrowserSessions } from '../src/browser/sessions.ts';

// Real Chromium against a local page: drop-downs, dates, file boxes and downloads (docs/browser-actions.md).
const executable = [
  process.env.CHROMIUM_PATH,
  chromium.executablePath(),
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
]
  .filter((p): p is string => Boolean(p))
  .find((p) => {
    try {
      return existsSync(p);
    } catch {
      return false;
    }
  });
const owner = createHash('sha256').update('user|ws|files').digest('hex').slice(0, 32);

const FORM = `<!doctype html><title>Apply</title><h1>สมัครอบรม</h1>
  <form method="post" action="/apply" enctype="multipart/form-data">
    <label>หน่วยงาน <select name="unit"><option value="">เลือก</option><option value="it">ไอที</option><option value="fin">การเงิน</option></select></label>
    <label>วันที่ <input type="date" name="day"></label>
    <label class="drop">แนบใบสมัคร (PDF) <input type="file" name="doc" accept=".pdf" style="display:none"></label>
    <label>รูปประกอบ <input type="file" name="pics" multiple></label>
    <button type="submit">ส่งใบสมัคร</button>
  </form>
  <a href="/report.csv">ดาวน์โหลดรายงาน</a>
  <a href="/big.csv">ไฟล์ใหญ่</a>
  <a href="/page">ไปหน้าอื่น</a>
  <button id="blob">ส่งออก CSV</button>
  <script>document.getElementById('blob').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['a,b\\n1,2'],{type:'text/csv'}));a.download='export.csv';a.click()}</script>`;

/** What the form posted (a multipart body, as text). */
const posted: string[] = [];

async function withSite(
  run: (base: string, sessions: BrowserSessions, downloads: string) => Promise<void>,
  withDownloads = true,
) {
  const server = createServer((req, res) => {
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        posted.push(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><title>Done</title><p>ได้รับใบสมัครแล้ว</p>');
      });
      return;
    }
    if (req.url === '/report.csv') {
      res.writeHead(200, {
        'content-type': 'text/csv',
        'content-disposition': 'attachment; filename="report.csv"',
      });
      res.end('ชื่อ,ยอด\nก,1\n');
      return;
    }
    if (req.url === '/big.csv') {
      res.writeHead(200, {
        'content-type': 'text/csv',
        'content-disposition': 'attachment; filename="big.csv"',
      });
      res.end('x'.repeat(200_000));
      return;
    }
    if (req.url === '/auto') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><title>Auto</title><p>หน้า</p><script>setTimeout(()=>{const a=document.createElement('a');a.href='/report.csv';a.click()},50)</script>`,
      );
      return;
    }
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><title>Other</title><p>หน้าธรรมดา</p>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FORM);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  const downloads = mkdtempSync(join(tmpdir(), 'step-dl-test-'));
  let browser: Promise<Browser> | undefined;
  const sessions = new BrowserSessions({
    browser: () =>
      (browser ??= chromium.launch({
        executablePath: executable,
        headless: true,
        args: ['--no-sandbox'],
        // As service.ts launches it: Thai file names need a UTF-8 locale.
        env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' },
        ...(withDownloads ? { downloadsPath: downloads } : {}),
      })),
    assertDestination: async (url) => {
      if (!url.startsWith(`http://127.0.0.1:${port}/`)) throw new Error('WEB_ADDRESS_BLOCKED');
      return url;
    },
    ...(withDownloads ? { downloadsDir: downloads } : {}),
  });
  try {
    await run(`http://127.0.0.1:${port}`, sessions, downloads);
  } finally {
    await sessions.closeAll();
    await (await browser)?.close();
    server.close();
    rmSync(downloads, { recursive: true, force: true });
  }
}

const b64 = (text: string) => Buffer.from(text).toString('base64');

test(
  'task browser forms: drop-down by its text, a date, hidden and multiple file boxes, then the form is sent',
  { skip: !executable },
  async () => {
    await withSite(async (base, sessions) => {
      const page = await sessions.open(owner, base + '/');
      const unit = page.elements.find((e) => e.role === 'select')!;
      assert.deepEqual(unit.options, ['เลือก', 'ไอที', 'การเงิน']);
      assert.equal(unit.editable, true);
      const day = page.elements.find((e) => /วันที่/.test(e.label))!;
      const files = page.elements.filter((e) => e.upload);
      assert.equal(files.length, 2, 'the hidden file box is listed too');
      const doc = files.find((e) => e.accept === '.pdf')!;
      const pics = files.find((e) => e.multiple)!;
      assert.equal(doc.role, 'file');
      assert.match(doc.label, /แนบใบสมัคร/);

      // A choice the drop-down does not have changes nothing.
      await assert.rejects(
        sessions.fill(owner, page.tab, page.snapshot, [{ ref: unit.ref, value: 'บัญชี' }]),
        /BROWSER_OPTION_NOT_FOUND/,
      );
      const filled = await sessions.fill(owner, page.tab, page.snapshot, [
        { ref: unit.ref, value: 'การเงิน' },
        { ref: day.ref, value: '24/12/2026' },
      ]);
      assert.deepEqual(filled.rejected, [day.ref], 'a date not in YYYY-MM-DD is reported back');
      let next = await sessions.read(owner, page.tab);
      await sessions.fill(owner, page.tab, next.snapshot, [
        { ref: next.elements.find((e) => /วันที่/.test(e.label))!.ref, value: '2026-12-24' },
      ]);

      // Clicking a file box opens nothing; it takes files only through upload.
      next = await sessions.read(owner, page.tab);
      const docRef = next.elements.find((e) => e.accept === '.pdf')!.ref;
      await assert.rejects(sessions.click(owner, page.tab, next.snapshot, docRef), /BROWSER_USE_UPLOAD/);
      next = await sessions.read(owner, page.tab);
      assert.equal(
        (await sessions.describe(owner, page.tab, next.snapshot, [docRef])).upload,
        true,
        'describe says it is a file box',
      );
      // One file only in a single file box; nothing else is a file box.
      await assert.rejects(
        sessions.upload(owner, page.tab, next.snapshot, docRef, [
          { name: 'a.pdf', data: b64('%PDF-1') },
          { name: 'b.pdf', data: b64('%PDF-2') },
        ]),
        /BROWSER_ONE_FILE_ONLY/,
      );
      next = await sessions.read(owner, page.tab);
      const button = next.elements.find((e) => e.label === 'ส่งใบสมัคร')!;
      await assert.rejects(
        sessions.upload(owner, page.tab, next.snapshot, button.ref, [{ name: 'a.pdf', data: b64('%PDF-1') }]),
        /BROWSER_NOT_UPLOAD/,
      );
      next = await sessions.read(owner, page.tab);
      const up = await sessions.upload(owner, page.tab, next.snapshot, docRef, [
        { name: '../ใบสมัคร.pdf', data: b64('%PDF-1.4 synthetic') },
      ]);
      assert.deepEqual(up.files, ['__ใบสมัคร.pdf'], 'a path in the name is made a plain name');
      next = await sessions.read(owner, page.tab);
      await sessions.upload(owner, page.tab, next.snapshot, next.elements.find((e) => e.multiple)!.ref, [
        { name: 'p1.png', data: b64('one') },
        { name: 'p2.png', data: b64('two') },
      ]);
      assert.ok(pics);

      next = await sessions.read(owner, page.tab);
      const send = next.elements.find((e) => e.label === 'ส่งใบสมัคร')!;
      assert.equal((await sessions.describe(owner, page.tab, next.snapshot, [send.ref])).final, true);
      await sessions.click(owner, page.tab, next.snapshot, send.ref);
      assert.match((await sessions.read(owner, page.tab)).text, /ได้รับใบสมัครแล้ว/);
      const body = posted.at(-1)!;
      assert.match(body, /name="unit"\r\n\r\nfin/);
      assert.match(body, /name="day"\r\n\r\n2026-12-24/);
      assert.match(body, /filename="__ใบสมัคร\.pdf"/);
      assert.match(body, /%PDF-1\.4 synthetic/);
      assert.match(body, /filename="p1\.png"[\s\S]*one[\s\S]*filename="p2\.png"[\s\S]*two/);

      // Closing the tab removes the files written for it.
      const left = readdirSync(tmpdir()).filter((n) => n.startsWith('step-upload-')).length;
      await sessions.close(owner, page.tab);
      await new Promise((done) => setTimeout(done, 200));
      assert.ok(readdirSync(tmpdir()).filter((n) => n.startsWith('step-upload-')).length < left);
    });
  },
);

test(
  'task browser downloads: kept only when asked, size-capped, blob files too, and the tab stays on its page',
  { skip: !executable },
  async () => {
    await withSite(async (base, sessions, downloads) => {
      // A page that starts a download by itself gets nothing.
      const auto = await sessions.open(owner, base + '/auto');
      await new Promise((done) => setTimeout(done, 1_000));
      assert.deepEqual(readdirSync(downloads), []);
      await sessions.close(owner, auto.tab);

      const page = await sessions.open(owner, base + '/');
      const link = page.elements.find((e) => e.label === 'ดาวน์โหลดรายงาน')!;
      const got = await sessions.download(owner, page.tab, page.snapshot, link.ref);
      assert.equal(got.name, 'report.csv');
      assert.equal(Buffer.from(got.data, 'base64').toString('utf8'), 'ชื่อ,ยอด\nก,1\n');
      assert.deepEqual(readdirSync(downloads), [], 'the sidecar keeps no copy');

      let next = await sessions.read(owner, page.tab);
      const blob = await sessions.download(
        owner,
        page.tab,
        next.snapshot,
        next.elements.find((e) => e.label === 'ส่งออก CSV')!.ref,
      );
      assert.equal(blob.name, 'export.csv');

      next = await sessions.read(owner, page.tab);
      await assert.rejects(
        sessions.download(
          owner,
          page.tab,
          next.snapshot,
          next.elements.find((e) => e.label === 'ไฟล์ใหญ่')!.ref,
          1_000,
        ),
        /DOWNLOAD_TOO_LARGE/,
      );

      // A link that is only a page: no file, and the AI reads that page next as with any click.
      next = await sessions.read(owner, page.tab);
      await assert.rejects(
        sessions.download(
          owner,
          page.tab,
          next.snapshot,
          next.elements.find((e) => e.label === 'ไปหน้าอื่น')!.ref,
        ),
        /BROWSER_NO_DOWNLOAD/,
      );
      assert.equal(sessions.tabs(owner).length, 1);
    });
  },
);

test('task browser downloads stay off without a download folder', { skip: !executable }, async () => {
  await withSite(async (base, sessions) => {
    const page = await sessions.open(owner, base + '/');
    const link = page.elements.find((e) => e.label === 'ดาวน์โหลดรายงาน')!;
    await assert.rejects(sessions.download(owner, page.tab, page.snapshot, link.ref), /DOWNLOADS_DISABLED/);
  }, false);
});
