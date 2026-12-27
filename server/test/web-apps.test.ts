// Web pages the AI writes, opened in the chat (server/src/gateway/web-apps.ts). Synthetic Workspaces and pages only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Authenticator, Identity } from '../src/gateway/auth.ts';
import { FileStore } from '../src/gateway/files.ts';
import { createGateway } from '../src/gateway/http.ts';
import { DEFAULT_QUOTAS, RunService } from '../src/gateway/runs.ts';
import {
  APP_IMPORT_MAP,
  appFrameRequestAllowed,
  appLibraryFile,
  appPageHeaders,
  prepareAppPage,
  webAppsEnabled,
} from '../src/gateway/web-apps.ts';
import { workspaceInstructions } from '../src/workspace-tools.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';

const PEOPLE: Record<string, Identity> = {
  alice: { userId: 'g1001', email: 'alice@step.example', admin: false },
  bob: { userId: 'g1002', email: 'bob@step.example', admin: false },
};
const authenticate: Authenticator = async (header) => PEOPLE[header?.replace(/^Bearer /, '') ?? ''] ?? null;

const PAGE = `<!DOCTYPE html><html lang="th"><head><title>ลูกบาศก์</title>
<script type="module">import * as THREE from 'three'; document.title = THREE.REVISION;</script></head>
<body><h1>ทดลอง</h1></body></html>`;

test('a page gets the prelude and an import map first, CDN links point at this server', () => {
  const page = prepareAppPage(PAGE);
  const head = page.indexOf('<head>') + '<head>'.length;
  assert.ok(page.startsWith('<meta charset="utf-8">'));
  assert.equal(page.indexOf('<script>(function(){'), head, 'prelude right after <head>');
  assert.ok(page.indexOf('type="importmap"') < page.indexOf('type="module"'), 'import map before the module');
  assert.ok(page.includes(JSON.stringify(APP_IMPORT_MAP)));

  const cdn = prepareAppPage(`<html><head><script type="importmap">{"imports":{
"three":"https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js",
"three/addons/":"https://unpkg.com/three@0.160.0/examples/jsm/"}}</script>
<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js"></script>
<script type="module">import x from "https://esm.sh/three@0.170.0";</script></head></html>`);
  assert.ok(cdn.includes('"three":"../lib/three/build/three.module.js"'));
  assert.ok(cdn.includes('"three/addons/":"../lib/three/examples/jsm/"'));
  assert.equal(cdn.match(/src="\.\.\/lib\/chart\.js\/dist\/chart\.umd\.min\.js"/g)?.length, 2);
  assert.ok(cdn.includes('from "../lib/three/build/three.module.js"'));
  assert.ok(!/cdn\.jsdelivr|unpkg|esm\.sh|cdnjs/.test(cdn));
  assert.equal(cdn.match(/type="importmap"/g)?.length, 1, "the page's own import map is kept, none added");
  // Other packages are left alone (and blocked by the page's rules).
  assert.ok(
    prepareAppPage('<script src="https://unpkg.com/three-stdlib@2/index.js"></script>').includes(
      'three-stdlib',
    ),
  );
  // No <head>: still first.
  assert.ok(prepareAppPage('<p>สวัสดี</p>').startsWith('<meta charset="utf-8"><script>'));
});

test("a page's rules: its own origin, no network, framed by the app only", () => {
  const headers = appPageHeaders('https://step.example', 10);
  const csp = headers['Content-Security-Policy'];
  assert.match(csp, /^sandbox allow-scripts allow-pointer-lock allow-downloads;/);
  assert.ok(!/allow-same-origin|allow-top-navigation|allow-popups|allow-forms|allow-modals/.test(csp));
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /img-src data: blob:;/);
  assert.match(csp, /frame-ancestors 'self' https:\/\/step\.example$/);
  assert.ok(!('X-Frame-Options' in headers));
  assert.match(headers['Permissions-Policy'], /camera=\(\)/);
  assert.equal(appFrameRequestAllowed({ 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin' }), true);
  assert.equal(appFrameRequestAllowed({}), true, 'old browsers send no fetch metadata');
  assert.equal(appFrameRequestAllowed({ 'sec-fetch-dest': 'document' }), false, 'not as a tab of this site');
  assert.equal(appFrameRequestAllowed({ 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'cross-site' }), false);
});

test('libraries: only the listed folders of three.js and Chart.js', async () => {
  assert.ok((await appLibraryFile('/apps/lib/three/build/three.module.js'))?.length);
  assert.ok((await appLibraryFile('/apps/lib/three/examples/jsm/controls/OrbitControls.js'))?.length);
  assert.ok((await appLibraryFile('/apps/lib/chart.js/dist/chart.umd.min.js'))?.length);
  assert.ok((await appLibraryFile('/apps/lib/kurkle-color/dist/color.esm.js'))?.length);
  for (const path of [
    '/apps/lib/three/package.json',
    '/apps/lib/three/src/Three.js',
    '/apps/lib/three/build/../../../package.json',
    '/apps/lib/three/build/%2e%2e/%2e%2e/package.json',
    '/apps/lib/three/build/three.module.js.map',
    '/apps/lib/docx/build/index.js',
    '/apps/lib/three/build/nope.js',
  ])
    assert.equal(await appLibraryFile(path), null, path);
});

test('STEP_WEB_APPS is off unless on', () => {
  assert.equal(webAppsEnabled({}), false);
  assert.equal(webAppsEnabled({ STEP_WEB_APPS: 'on' }), true);
  assert.throws(() => webAppsEnabled({ STEP_WEB_APPS: 'yes' }));
});

test('the AI is told about pages only when they are on', () => {
  const pass = () => ({ action: 'pass' as const, redactedText: '' });
  const dir = tmpdir();
  assert.match(workspaceInstructions(dir, pass, { webApps: true }), /Web pages and small apps are LIVE/);
  assert.doesNotMatch(workspaceInstructions(dir, pass, {}), /Web pages and small apps/);
});

async function withGateway(
  webApps: boolean,
  fn: (ctx: {
    url: string;
    ws: string;
    call: (who: string, path: string, h?: Record<string, string>) => Promise<Response>;
  }) => Promise<void>,
) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-gw-apps-'));
  const manager = new RuntimeManager({ dataRoot, driver: heldDriver().driver });
  const files = new FileStore(manager, { fileBytes: 1_000_000, userBytes: 5_000_000 });
  const gateway = createGateway({
    manager,
    runs: new RunService(manager, () => {}, DEFAULT_QUOTAS),
    files,
    authenticate,
    audit: () => {},
    origin: 'https://step.example',
    heartbeatMs: 60_000,
    webApps,
  });
  await new Promise<void>((done) => gateway.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  try {
    const ws = await manager.create('g1001', { name: 'หน้าเว็บ' });
    await writeFile(join(await manager.filesDir('g1001', ws.id), 'ลูกบาศก์.html'), PAGE);
    await writeFile(join(await manager.filesDir('g1001', ws.id), 'notes.md'), '# x');
    const call = (who: string, path: string, h: Record<string, string> = {}) =>
      fetch(url + path, { headers: { ...(who ? { authorization: `Bearer ${who}` } : {}), ...h } });
    await fn({ url, ws: ws.id, call });
  } finally {
    await new Promise<void>((done) => gateway.close(() => done()));
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

test('the Gateway sends a page to its owner, in a frame, with its own rules', async () => {
  await withGateway(true, async ({ ws, call }) => {
    const name = encodeURIComponent('ลูกบาศก์.html');
    const page = await call('alice', `/apps/${ws}/${name}`, {
      'sec-fetch-dest': 'iframe',
      'sec-fetch-site': 'same-origin',
    });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(page.headers.get('content-security-policy') ?? '', /^sandbox allow-scripts/);
    assert.equal(page.headers.get('x-frame-options'), null);
    const body = await page.text();
    assert.ok(body.includes('type="importmap"') && body.includes('<h1>ทดลอง</h1>'));

    assert.equal((await call('alice', `/apps/${ws}/${name}`, { 'sec-fetch-dest': 'document' })).status, 403);
    assert.equal((await call('', `/apps/${ws}/${name}`)).status, 401);
    assert.notEqual((await call('bob', `/apps/${ws}/${name}`)).status, 200, "another person's page");
    assert.notEqual((await call('alice', `/apps/${ws}/notes.md`)).status, 200, 'only .html');

    const preview = (await (await call('alice', `/api/workspaces/${ws}/files/${name}/preview`)).json()) as {
      kind: string;
      app?: boolean;
      text: string;
    };
    assert.equal(preview.kind, 'html');
    assert.equal(preview.app, true);
    assert.equal(preview.text, PAGE);

    // A page's module loads come from an opaque origin, without a sign-in.
    const lib = await call('', '/apps/lib/three/build/three.module.js', { origin: 'null' });
    assert.equal(lib.status, 200);
    assert.equal(lib.headers.get('access-control-allow-origin'), '*');
    assert.equal(lib.headers.get('cross-origin-resource-policy'), 'cross-origin');
    assert.match(lib.headers.get('content-type') ?? '', /^text\/javascript/);
    assert.equal((await call('', '/apps/lib/three/package.json', { origin: 'null' })).status, 404);
  });
});

test('with pages off the Gateway shows only the code', async () => {
  await withGateway(false, async ({ ws, call }) => {
    const name = encodeURIComponent('ลูกบาศก์.html');
    assert.equal((await call('alice', `/apps/${ws}/${name}`, { 'sec-fetch-dest': 'iframe' })).status, 404);
    const preview = (await (await call('alice', `/api/workspaces/${ws}/files/${name}/preview`)).json()) as {
      kind: string;
      app?: boolean;
    };
    assert.equal(preview.kind, 'html');
    assert.equal(preview.app, undefined);
    assert.notEqual((await call('', '/apps/lib/three/build/three.module.js')).status, 200);
  });
});
