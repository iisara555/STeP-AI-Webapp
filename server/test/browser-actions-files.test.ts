import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserActions } from '../src/gateway/browser-actions.ts';
import type { AuditEntry } from '../src/gateway/audit.ts';

// The Gateway's part of attaching Workspace files to web forms and keeping downloads (docs/browser-actions.md).
type Call = { route: string; body: Record<string, any> };

function setup(
  overrides: Partial<{
    files: boolean;
    approve: boolean;
    url: string;
    upload: boolean;
    multiple: boolean;
    final: boolean;
    downloadName: string;
  }> = {},
) {
  const o = {
    files: true,
    approve: true,
    url: 'https://forms.example/apply',
    upload: true,
    multiple: false,
    final: false,
    downloadName: 'รายงาน.pdf',
    ...overrides,
  };
  const calls: Call[] = [];
  const asked: { question: string; digest: string; options: string[] }[] = [];
  const audits: AuditEntry[] = [];
  const saved: { name: string; bytes: Buffer }[] = [];
  const store: Record<string, Buffer> = {
    'ใบสมัคร.pdf': Buffer.from('%PDF-1.4 synthetic'),
    'บันทึก.txt': Buffer.from('ผู้ติดต่อ เลขบัตร 1234567890123'),
    'ทั่วไป.txt': Buffer.from('ข้อความทั่วไป'),
    'big.pdf': Buffer.alloc(11 * 1024 * 1024, 1),
  };
  const fake: typeof fetch = async (input, init) => {
    const route = String(input).split('/session/')[1];
    const body = JSON.parse(String(init?.body || '{}'));
    calls.push({ route, body });
    const reply = (value: unknown) =>
      new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
    if (route === 'describe')
      return reply({
        url: o.url,
        labels: [o.upload ? 'แนบใบสมัคร' : 'ส่งออก'],
        final: o.final,
        upload: o.upload,
        ...(o.multiple ? { multiple: true } : {}),
      });
    if (route === 'download')
      return reply({ name: o.downloadName, data: Buffer.from('%PDF-1.7').toString('base64'), bytes: 8 });
    return reply({ performed: true, action: route, files: ['ใบสมัคร.pdf'] });
  };
  const actions = new BrowserActions({
    url: 'http://127.0.0.1:8895/',
    token: 'action-token',
    mode: 'all',
    audit: (e) => audits.push(e),
    activeRun: () => 'run_1',
    confirm: async (_owner, _ws, _sid, _run, input) => {
      asked.push({ question: input.question, digest: input.digest, options: input.options });
      return o.approve;
    },
    isAdmin: () => false,
    fileActions: o.files,
    files: {
      read: async (_owner, _ws, name, limit) => {
        const bytes = store[name];
        if (!bytes) throw Object.assign(new Error('FILE_NOT_FOUND'), { code: 'FILE_NOT_FOUND' });
        if (bytes.length > limit) {
          const { GatewayError } = await import('../src/gateway/runs.ts');
          throw new GatewayError('FILE_TOO_LARGE');
        }
        return bytes;
      },
      save: async (_owner, _ws, name, bytes) => {
        saved.push({ name, bytes });
        return { name: name.replace('.pdf', ' (2).pdf'), bytes: bytes.length };
      },
    },
    // A stand-in for the privacy gate: a 13-digit number is a national ID.
    privacy: (text) =>
      /\d{13}/.test(text)
        ? { action: 'block-external', redactedText: text.replace(/\d{13}/g, '[ถูกปิดบัง]') }
        : { action: 'pass', redactedText: text },
    fetch: fake,
  });
  return { actions, calls, asked, audits, saved };
}

const host = (actions: BrowserActions, params: Record<string, unknown>) =>
  actions.host('u1', 'ws_' + '0'.repeat(32), {
    sessionId: 'chat1',
    tab: 't',
    snapshot: 's',
    ref: 'e3',
    ...params,
  });

test('files stay off unless the switch is on', async () => {
  const { actions, calls } = setup({ files: false });
  assert.equal(actions.filesFor('u1'), false);
  await assert.rejects(host(actions, { action: 'upload', files: ['ใบสมัคร.pdf'] }), /BROWSER_FILES_DISABLED/);
  await assert.rejects(host(actions, { action: 'download' }), /BROWSER_FILES_DISABLED/);
  assert.equal(calls.length, 0, 'the sidecar is not called');
  assert.equal(setup().actions.filesFor('u1'), true);
});

test('every upload asks, naming the site, the box and each file; a no attaches nothing', async () => {
  const declined = setup({ approve: false });
  await assert.rejects(
    host(declined.actions, { action: 'upload', files: ['ใบสมัคร.pdf'] }),
    /BROWSER_ACTION_DECLINED/,
  );
  assert.equal(declined.asked.length, 1);
  const q = declined.asked[0].question;
  assert.match(q, /แนบไฟล์ไปที่เว็บไซต์นี้/);
  assert.match(q, /forms\.example\/apply/);
  assert.match(q, /แนบใบสมัคร/);
  assert.match(q, /ใบสมัคร\.pdf \(1 KB\)/);
  assert.match(q, /ได้เนื้อหาไฟล์ทันทีที่แนบ/);
  assert.match(q, /ระบบยังตรวจข้างในไม่ได้/, 'a PDF is said to be unchecked');
  assert.deepEqual(declined.asked[0].options, ['แนบไฟล์', 'ยกเลิก']);
  assert.ok(!declined.calls.some((c) => c.route === 'upload'));
  assert.equal(declined.audits.at(-1)?.outcome, 'cancelled');

  const ok = setup();
  const result = (await host(ok.actions, { action: 'upload', files: ['ใบสมัคร.pdf'] })) as Record<
    string,
    unknown
  >;
  assert.deepEqual(result, { performed: true, action: 'upload', attached: 1, readAgain: true });
  const sent = ok.calls.find((c) => c.route === 'upload')!;
  assert.deepEqual(sent.body.files, [
    { name: 'ใบสมัคร.pdf', data: Buffer.from('%PDF-1.4 synthetic').toString('base64') },
  ]);
  assert.equal(ok.audits.at(-1)?.action, 'browser.upload');
  assert.ok(!JSON.stringify(ok.audits).includes('ใบสมัคร'), 'audit has no file names');

  // A second upload asks again.
  await host(ok.actions, { action: 'upload', files: ['ใบสมัคร.pdf'] });
  assert.equal(ok.asked.length, 2);
});

test('a text file that looks personal is flagged on the card; a plain one is not', async () => {
  const { actions, asked } = setup({ multiple: true });
  await host(actions, { action: 'upload', files: ['บันทึก.txt', 'ทั่วไป.txt'] });
  assert.match(asked[0].question, /อาจมีข้อมูลส่วนบุคคลใน: บันทึก\.txt$/m);
  assert.doesNotMatch(asked[0].question, /ระบบยังตรวจข้างในไม่ได้/, 'text files are checked');
});

test('uploads go to https file boxes only, one file unless multiple, known kinds and sizes', async () => {
  await assert.rejects(
    host(setup({ url: 'http://forms.example/' }).actions, { action: 'upload', files: ['ใบสมัคร.pdf'] }),
    /UPLOAD_NEEDS_HTTPS/,
  );
  await assert.rejects(
    host(setup({ upload: false }).actions, { action: 'upload', files: ['ใบสมัคร.pdf'] }),
    /BROWSER_NOT_UPLOAD/,
  );
  await assert.rejects(
    host(setup().actions, { action: 'upload', files: ['ใบสมัคร.pdf', 'ทั่วไป.txt'] }),
    /BROWSER_ONE_FILE_ONLY/,
  );
  await assert.rejects(
    host(setup().actions, { action: 'upload', files: ['setup.exe'] }),
    /UPLOAD_TYPE_UNSUPPORTED/,
  );
  await assert.rejects(host(setup().actions, { action: 'upload', files: ['big.pdf'] }), /FILE_TOO_LARGE/);
  await assert.rejects(
    host(setup().actions, { action: 'upload', files: Array(6).fill('ใบสมัคร.pdf') }),
    /INVALID_INPUT/,
  );
});

test('a download is saved in the Workspace as a new file; a final-step button asks; odd kinds are refused', async () => {
  const plain = setup({ upload: false });
  const result = (await host(plain.actions, { action: 'download' })) as Record<string, unknown>;
  assert.equal(plain.asked.length, 0, 'an ordinary download link needs no card');
  assert.deepEqual(
    plain.saved.map((s) => s.name),
    ['รายงาน.pdf'],
  );
  assert.equal(plain.saved[0].bytes.toString(), '%PDF-1.7');
  assert.equal(result.saved, 'รายงาน (2).pdf');
  assert.equal(result.provenance, 'external-untrusted');
  assert.equal(plain.audits.at(-1)?.action, 'browser.download');

  const final = setup({ upload: false, final: true, approve: false });
  await assert.rejects(host(final.actions, { action: 'download' }), /BROWSER_ACTION_DECLINED/);
  assert.ok(!final.calls.some((c) => c.route === 'download'));

  const odd = setup({ upload: false, downloadName: 'tool.exe' });
  await assert.rejects(host(odd.actions, { action: 'download' }), /DOWNLOAD_TYPE_UNSUPPORTED/);
  assert.equal(odd.saved.length, 0);

  await assert.rejects(host(setup().actions, { action: 'download' }), /BROWSER_USE_UPLOAD/);
});
