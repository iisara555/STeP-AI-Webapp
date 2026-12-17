import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import vm from 'node:vm';
import { errorView } from '../packages/harness-core/src/index.ts';
import { fetchGatewaySession } from '../web/src/gateway.ts';

test('fetchGatewaySession retries once on transient network drop or 502-504 wake-up errors', async () => {
  let networkCalls = 0;
  const recovered = await fetchGatewaySession(
    'https://gateway.invalid',
    async () => {
      networkCalls++;
      if (networkCalls === 1) throw new TypeError('network down');
      return new Response(JSON.stringify({ userId: 'u1', email: 'u1@example.invalid', admin: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    0,
  );
  assert.equal(networkCalls, 2);
  assert.equal(recovered?.userId, 'u1');

  let gatewayCalls = 0;
  const recovered502 = await fetchGatewaySession(
    'https://gateway.invalid',
    async () => {
      gatewayCalls++;
      if (gatewayCalls === 1) return new Response('bad gateway', { status: 502 });
      return new Response(JSON.stringify({ userId: 'u2', email: 'u2@example.invalid', admin: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    0,
  );
  assert.equal(gatewayCalls, 2);
  assert.equal(recovered502?.userId, 'u2');
});

test('errorView provides Thai transient message and retry action for SERVER_ERROR', () => {
  const view = errorView('SERVER_ERROR');
  assert.equal(view.retry, true);
  assert.match(view.title, /เซิร์ฟเวอร์ขัดข้อง/);
  assert.equal(view.action, 'ลองอีกครั้ง');
});

test('service worker notificationclick focuses existing client without calling navigate and falls back on 5xx navigate', async () => {
  const templatePath = join(process.cwd(), 'web', 'sw-template.js');
  const raw = await readFile(templatePath, 'utf8');
  const source = raw
    .replace('__APP_SHELL__', '["/","/index.html"]')
    .replace('__DOCUMENT_TOOLS__', '[]')
    .replace('__CACHE_VERSION__', 'test-v1');

  const listeners: Record<string, Array<(event: any) => void>> = {};
  const posted: any[] = [];
  let navigated = 0;
  let focused = 0;
  const openedWindows: string[] = [];
  const cachedIndex = new Response('<html>cached</html>', { status: 200 });

  let clientsList: any[] = [
    {
      url: 'https://app.example.invalid/',
      focus: async () => {
        focused++;
      },
      navigate: async () => {
        navigated++;
      },
      postMessage: (msg: any) => {
        posted.push(msg);
      },
    },
  ];

  const selfMock: any = {
    location: { origin: 'https://app.example.invalid' },
    addEventListener: (type: string, fn: (event: any) => void) => {
      (listeners[type] ||= []).push(fn);
    },
    clients: {
      matchAll: async () => clientsList,
      openWindow: async (url: string) => {
        openedWindows.push(url);
      },
    },
    registration: { showNotification: async () => {} },
    skipWaiting: () => {},
  };

  const sandbox = {
    self: selfMock,
    URL,
    Response,
    fetch: async () => new Response('upstream error', { status: 502 }),
    caches: {
      open: async () => ({ addAll: async () => {}, match: async () => null, put: async () => {} }),
      keys: async () => [],
      delete: async () => true,
      match: async (path: string) => (path === '/index.html' ? cachedIndex : null),
    },
  };
  vm.runInNewContext(source, sandbox);

  let clickWait: Promise<unknown> | undefined;
  listeners.notificationclick[0]({
    notification: { close: () => {}, tag: 'step-run-complete', data: { url: '/' } },
    waitUntil: (p: Promise<unknown>) => {
      clickWait = p;
    },
  });
  await clickWait;
  assert.equal(focused, 1);
  assert.equal(navigated, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [
    { type: 'step-notification-open', url: '/', tag: 'step-run-complete' },
  ]);
  assert.deepEqual(openedWindows, []);

  // When no open window exists, fall back to openWindow
  clientsList = [];
  let coldClickWait: Promise<unknown> | undefined;
  listeners.notificationclick[0]({
    notification: { close: () => {}, tag: 'step-run-complete', data: { url: '/' } },
    waitUntil: (p: Promise<unknown>) => {
      coldClickWait = p;
    },
  });
  await coldClickWait;
  assert.deepEqual(openedWindows, ['https://app.example.invalid/']);

  // On 5xx navigate failure, serve cached /index.html
  let fetchResponse: Promise<Response> | undefined;
  listeners.fetch[0]({
    request: {
      method: 'GET',
      url: 'https://app.example.invalid/',
      mode: 'navigate',
      headers: new Headers(),
    },
    respondWith: (p: Promise<Response>) => {
      fetchResponse = p;
    },
  });
  const res = await fetchResponse;
  assert.equal(res?.status, 200);
});
