import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  googleScriptContentHash,
  manifestFacts,
  mergeScriptContent,
  scriptBackupName,
} from '../src/apps-script.ts';
import { GoogleService } from '../src/gateway/google.ts';
import { formatGoogleWriteConfirmation, googleInstructions, googleOperations } from '../src/google-tool.ts';
import { cloudGoogleInvocation } from '../src/google-reads.ts';

const CLIENT = 'synthetic-client.apps.googleusercontent.com';
const KEY = Buffer.alloc(32, 7);
const SCRIPT_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
const jwt = (claims: object) =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
const MANIFEST = JSON.stringify({
  timeZone: 'Asia/Bangkok',
  runtimeVersion: 'V8',
  oauthScopes: ['https://www.googleapis.com/auth/spreadsheets.currentonly'],
});

test('Apps Script ops come only with the apps-script service; appscript.run stays off on the web', () => {
  const without = googleOperations({ account: 'a@step.example', services: ['drive'] }).map(
    (o) => o.operation,
  );
  assert.ok(!without.some((op) => op.startsWith('appscript.')));
  const ops = googleOperations({ account: 'a@step.example', services: ['apps-script'] });
  const names = ops.map((o) => o.operation);
  for (const op of [
    'appscript.projects.create',
    'appscript.projects.getContent',
    'appscript.projects.updateContent',
    'appscript.versions.create',
    'appscript.deployments.create',
    'appscript.deployments.update',
    'appscript.processes.list',
  ])
    assert.ok(names.includes(op), op);
  assert.ok(!names.includes('appscript.run'));
  assert.equal(ops.find((o) => o.operation === 'appscript.projects.getContent')?.write, false);
  assert.equal(ops.find((o) => o.operation === 'appscript.deployments.create')?.write, true);
  // Read-only runs (scheduled) list no Apps Script writes.
  const readOnly = googleOperations({ account: 'a@step.example', services: ['apps-script'] }, true);
  assert.ok(readOnly.every((o) => !o.write));
});

test('the AI is told the clasp-like flow only when Apps Script is granted', () => {
  const plain = googleInstructions({ account: 'a@step.example', services: ['drive'] });
  assert.doesNotMatch(plain, /Apps Script/);
  const text = googleInstructions({ account: 'a@step.example', services: ['apps-script'] });
  assert.match(text, /appscript\.projects\.updateContent/);
  assert.match(text, /expectedContentHash/);
  assert.match(text, /script\.google\.com\/home\/usersettings/);
  assert.match(text, /DOMAIN/);
  const readOnly = googleInstructions(
    { account: 'a@step.example', services: ['apps-script'] },
    Date.now(),
    true,
  );
  assert.match(readOnly, /never claim you pushed or deployed/);
});

test('manifest facts warn when a web app opens beyond the organization', () => {
  const open = manifestFacts(
    JSON.stringify({
      webapp: { access: 'ANYONE_ANONYMOUS', executeAs: 'USER_DEPLOYING' },
      oauthScopes: ['https://www.googleapis.com/auth/gmail.send'],
    }),
  );
  assert.equal(open.warnings.length, 1);
  assert.match(open.warnings[0], /สิทธิ์และข้อมูลของคุณ/);
  assert.ok(open.lines.some((l) => /ส่งอีเมลในนามคุณ/.test(l)));
  const domain = manifestFacts(JSON.stringify({ webapp: { access: 'DOMAIN', executeAs: 'USER_ACCESSING' } }));
  assert.equal(domain.warnings.length, 0);
  assert.match(domain.lines[0], /คนในองค์กร/);
  assert.match(manifestFacts('{not json').warnings[0], /JSON/);
});

test('the push card names files, keeps others, and puts manifest warnings first', () => {
  const card = formatGoogleWriteConfirmation(
    'appscript.projects.updateContent',
    { scriptId: SCRIPT_ID },
    {
      files: [
        { name: 'Code', type: 'SERVER_JS', source: 'function a() {\n  return 1;\n}' },
        {
          name: 'appsscript',
          type: 'JSON',
          source: JSON.stringify({ webapp: { access: 'ANYONE', executeAs: 'USER_DEPLOYING' } }),
        },
      ],
      expectedContentHash: 'a'.repeat(64),
    },
  );
  assert.match(card, /^ยืนยันอัปโหลดโค้ดไปที่ Google Apps Script/);
  assert.match(card, /Code\.gs \(3 บรรทัด\)/);
  assert.match(card, /appsscript\.json/);
  assert.match(card, /ไฟล์อื่นในโปรเจกต์คงเดิม/);
  const lines = card.split('\n');
  assert.match(lines[1], /⚠️/);
  assert.match(card, new RegExp(`script\\.google\\.com/d/${SCRIPT_ID}/edit`));
});

test('content updates merge like Desktop and need the manifest', () => {
  const current = {
    files: [
      { name: 'appsscript', type: 'JSON', source: MANIFEST },
      { name: 'Code', type: 'SERVER_JS', source: 'old' },
      { name: 'Keep', type: 'SERVER_JS', source: 'keep' },
      { name: 'Gone', type: 'HTML', source: '<p>' },
    ],
  };
  const merged = mergeScriptContent(current, [{ name: 'Code', type: 'SERVER_JS', source: 'new' }], ['Gone']);
  assert.deepEqual(
    merged.files.map((f) => [f.name, f.source]),
    [
      ['appsscript', MANIFEST],
      ['Keep', 'keep'],
      ['Code', 'new'],
    ],
  );
  assert.throws(
    () => mergeScriptContent({ files: [{ name: 'Code', type: 'SERVER_JS' }] }, [], []),
    /INVALID/,
  );
  // The validator refuses deleting the manifest and a missing content hash before any card.
  assert.throws(() =>
    cloudGoogleInvocation({
      operation: 'appscript.projects.updateContent',
      params: { scriptId: SCRIPT_ID },
      body: { files: [], deleteFiles: ['appsscript'], expectedContentHash: 'a'.repeat(64) },
    }),
  );
  assert.throws(() =>
    cloudGoogleInvocation({
      operation: 'appscript.projects.updateContent',
      params: { scriptId: SCRIPT_ID },
      body: { files: [{ name: 'Code', type: 'SERVER_JS', source: 'x' }] },
    }),
  );
  assert.match(
    scriptBackupName(SCRIPT_ID, Date.UTC(2026, 11, 27, 6, 5)),
    /^apps-script-backup-1AbCdEfGhI-20261227-1305\.json$/,
  );
});

async function connected(fetcher: typeof fetch) {
  const dir = await mkdtemp(join(tmpdir(), 'step-apps-script-'));
  const service = new GoogleService({
    dataRoot: dir,
    clientId: CLIENT,
    clientSecret: 'synthetic-secret',
    redirectUri: 'https://example.test/api/google/callback',
    tokenKey: KEY,
    audit: () => {},
    fetch: fetcher,
  });
  const begin = service.begin('u1', 'alice@step.example', ['apps-script']);
  const scope = new URL(begin.url).searchParams.get('scope') ?? '';
  assert.match(scope, /auth\/script\.projects/);
  assert.match(scope, /auth\/script\.deployments/);
  await service.callback(
    new URLSearchParams({ state: new URL(begin.url).searchParams.get('state')!, code: 'c1' }),
  );
  return { dir, service };
}

const scriptFetcher = (state: {
  files: { name: string; type: string; source: string }[];
  requests: { url: string; method: string; body?: string }[];
  apiOff?: boolean;
}) =>
  (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? String(init.body) : undefined;
    state.requests.push({ url, method, body });
    const json = (status: number, data: unknown) =>
      new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (url === 'https://oauth2.googleapis.com/token')
      return json(200, {
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_in: 3600,
        scope: [
          'openid',
          'https://www.googleapis.com/auth/userinfo.email',
          'https://www.googleapis.com/auth/script.projects',
          'https://www.googleapis.com/auth/script.deployments',
          'https://www.googleapis.com/auth/script.processes',
        ].join(' '),
        id_token: jwt({ aud: CLIENT, email: 'alice@step.example', email_verified: true }),
      });
    if (url.startsWith('https://oauth2.googleapis.com/revoke')) return new Response(null, { status: 200 });
    if (state.apiOff)
      return json(403, {
        error: {
          code: 403,
          message:
            'User has not enabled the Apps Script API. Enable it by visiting https://script.google.com/home/usersettings then retry.',
          status: 'PERMISSION_DENIED',
        },
      });
    if (url === `https://script.googleapis.com/v1/projects/${SCRIPT_ID}/content` && method === 'GET')
      return json(200, { scriptId: SCRIPT_ID, files: state.files });
    if (url === `https://script.googleapis.com/v1/projects/${SCRIPT_ID}/content` && method === 'PUT') {
      state.files = JSON.parse(body!).files;
      return json(200, { scriptId: SCRIPT_ID, files: state.files });
    }
    if (url === `https://script.googleapis.com/v1/projects/${SCRIPT_ID}/versions` && method === 'POST')
      return json(200, { scriptId: SCRIPT_ID, versionNumber: 3 });
    if (url === `https://script.googleapis.com/v1/projects/${SCRIPT_ID}/content?versionNumber=3`)
      return json(200, {
        scriptId: SCRIPT_ID,
        files: [
          { name: 'appsscript', type: 'JSON', source: JSON.stringify({ webapp: { access: 'DOMAIN' } }) },
        ],
      });
    return json(404, {});
  }) as typeof fetch;

test('GoogleService pushes Apps Script code with a hash check, merge and a receipt without source', async () => {
  const state = {
    files: [
      { name: 'appsscript', type: 'JSON', source: MANIFEST },
      { name: 'Code', type: 'SERVER_JS', source: 'function old() {}' },
      { name: 'Helpers', type: 'SERVER_JS', source: 'function keep() {}' },
    ],
    requests: [] as { url: string; method: string; body?: string }[],
  };
  const { dir, service } = await connected(scriptFetcher(state));
  try {
    const read = (await service.read('u1', {
      operation: 'appscript.projects.getContent',
      params: { scriptId: SCRIPT_ID },
    })) as { contentHash: string };
    assert.equal(read.contentHash, googleScriptContentHash({ files: state.files }));

    const receipt = (await service.write('u1', {
      operation: 'appscript.projects.updateContent',
      params: { scriptId: SCRIPT_ID },
      body: {
        files: [{ name: 'Code', type: 'SERVER_JS', source: 'function fresh() {}' }],
        expectedContentHash: read.contentHash,
      },
    })) as Record<string, unknown>;
    assert.deepEqual(
      state.files.map((f) => f.name),
      ['appsscript', 'Helpers', 'Code'],
    );
    assert.equal(state.files.find((f) => f.name === 'Code')?.source, 'function fresh() {}');
    assert.equal(receipt.scriptId, SCRIPT_ID);
    assert.doesNotMatch(JSON.stringify(receipt), /function/);
    assert.equal(receipt.contentHash, googleScriptContentHash({ files: state.files }));

    // Someone edited the project since the AI read it: nothing is written.
    const puts = state.requests.filter((r) => r.method === 'PUT').length;
    await assert.rejects(
      () =>
        service.write('u1', {
          operation: 'appscript.projects.updateContent',
          params: { scriptId: SCRIPT_ID },
          body: {
            files: [{ name: 'Code', type: 'SERVER_JS', source: 'x' }],
            expectedContentHash: read.contentHash,
          },
        }),
      /GOOGLE_SOURCE_CHANGED/,
    );
    assert.equal(state.requests.filter((r) => r.method === 'PUT').length, puts);

    const version = (await service.write('u1', {
      operation: 'appscript.versions.create',
      params: { scriptId: SCRIPT_ID },
      body: { description: 'ทดลอง' },
    })) as { versionNumber: number };
    assert.equal(version.versionNumber, 3);
    const manifest = await service.scriptVersionManifest('u1', SCRIPT_ID, 3);
    assert.match(String(manifest), /DOMAIN/);
    assert.equal(await service.scriptVersionManifest('u1', SCRIPT_ID, 'x'), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Apps Script API turned off in the account comes back as its own code', async () => {
  const state = { files: [], requests: [] as { url: string; method: string; body?: string }[], apiOff: true };
  const { dir, service } = await connected(scriptFetcher(state));
  try {
    await assert.rejects(
      () => service.read('u1', { operation: 'appscript.projects.get', params: { scriptId: SCRIPT_ID } }),
      /GOOGLE_SCRIPT_API_OFF/,
    );
    await assert.rejects(
      () =>
        service.write('u1', {
          operation: 'appscript.projects.create',
          body: { title: 'สรุปยอดรายเดือน' },
        }),
      /GOOGLE_SCRIPT_API_OFF/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the tool loop keeps a backup of the old code in the Workspace and gives the editor link', async () => {
  const { mkdir, readdir, readFile } = await import('node:fs/promises');
  const { createEngine, serverPolicy } = await import('../src/engine.ts');
  const { withGoogle } = await import('../src/google-tool.ts');
  const dir = await mkdtemp(join(tmpdir(), 'step-apps-script-loop-'));
  const files = join(dir, 'files');
  await mkdir(files, { recursive: true });
  const old = {
    files: [
      { name: 'appsscript', type: 'JSON', source: MANIFEST },
      { name: 'Code', type: 'SERVER_JS', source: 'function old() {}' },
    ],
  };
  const writes: string[] = [];
  let seen = '';
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({
      adapter: {
        run: async (prompt: string, _conn: unknown, context: any) => {
          if (!context.system?.includes('Tools in this Cloud Workspace')) return 'ตอบปกติ';
          const results = (prompt.match(/<tool_results>/g) || []).length;
          if (results === 0)
            return (
              '```step-tool\n' +
              JSON.stringify({
                tool: 'google_workspace',
                input: 'appscript.projects.updateContent',
                args: {
                  params: { scriptId: SCRIPT_ID },
                  body: {
                    files: [{ name: 'Code', type: 'SERVER_JS', source: 'function fresh() {}' }],
                    expectedContentHash: googleScriptContentHash(old),
                  },
                },
              }) +
              '\n```'
            );
          seen = prompt;
          return 'อัปโหลดโค้ดแล้ว';
        },
      } as any,
      context: { cwd: files, env: {} },
    }),
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir: files },
    publicSearch: async () => '',
    ask: async () => 'ยืนยันดำเนินการ',
  });
  engine.store.put('connection', 'central', {
    id: 'central',
    provider: 'compatible',
    mode: 'api',
    ready: true,
  });
  try {
    const session = engine.store.create('central', 'cc');
    await withGoogle(
      { account: 'alice@step.example', services: ['apps-script'] },
      {
        read: async (operation) => {
          assert.equal(operation, 'appscript.projects.getContent');
          return { scriptId: SCRIPT_ID, ...old, contentHash: googleScriptContentHash(old) };
        },
        write: async (operation) => {
          writes.push(operation);
          return { scriptId: SCRIPT_ID, changedFiles: [{ name: 'Code', type: 'SERVER_JS' }] };
        },
      },
      () => engine.work.run(session.id, 'แก้สคริปต์ให้หน่อย', '', true, undefined, 'chat'),
    );
    assert.deepEqual(writes, ['appscript.projects.updateContent']);
    const names = await readdir(files);
    const backup = names.find((n) => n.startsWith('apps-script-backup-'));
    assert.ok(backup, names.join(','));
    assert.match(await readFile(join(files, backup!), 'utf8'), /function old\(\)/);
    assert.match(seen, new RegExp(`script\\.google\\.com/d/${SCRIPT_ID}/edit`));
    assert.match(seen, /apps-script-backup-/);
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});
