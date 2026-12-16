import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
test('PWA only intercepts public shell assets; authenticated or external data bypasses its cache', async () => {
  const events = new Map<string, (event: any) => void>();
  const source = (await readFile('web/sw-template.js', 'utf8'))
    .replace('__APP_SHELL__', JSON.stringify(['/', '/index.html', '/assets/app.js']))
    .replace('__DOCUMENT_TOOLS__', JSON.stringify(['/assets/pdf-tools-hash.js']))
    .replace('__CACHE_VERSION__', 'synthetic');
  runInNewContext(source, {
    self: {
      location: { origin: 'https://app.example.test' },
      addEventListener: (name: string, handler: (e: any) => void) => events.set(name, handler),
    },
    URL,
    caches: { match: async () => new Response('shell') },
    fetch: async () => new Response('network'),
  });
  for (const request of [
    new Request('https://app.example.test/assets/app.js', { headers: { Authorization: 'Bearer synthetic' } }),
    new Request('https://app.example.test/private/document.pdf'),
    new Request('https://app.example.test/assets/pdf-tools-hash.js?private=1'),
    new Request('https://app.example.test/assets/pdf-tools-hash.js', {
      headers: { Authorization: 'Bearer synthetic' },
    }),
    new Request('https://server.example.test/rest/v1/memories'),
    new Request('https://app.example.test/assets/app.js?private=1'),
    new Request('https://app.example.test/api', { method: 'POST' }),
  ]) {
    let intercepted = false;
    events.get('fetch')!({
      request,
      respondWith: () => {
        intercepted = true;
      },
    });
    assert.equal(intercepted, false, request.url);
  }
  let response: Promise<Response> | undefined;
  events.get('fetch')!({
    request: new Request('https://app.example.test/assets/app.js'),
    respondWith: (r: Promise<Response>) => {
      response = r;
    },
  });
  assert.equal(await (await response!).text(), 'shell');
});
test('document tools download on first use and reopen from their public cache', async () => {
  const events = new Map<string, (event: any) => void>();
  const shell = ['/index.html'];
  const path = '/assets/word-export-hash.js';
  const precached: string[] = [];
  const saved = new Map<string, Response>();
  let downloads = 0;
  const source = (await readFile('web/sw-template.js', 'utf8'))
    .replace('__APP_SHELL__', JSON.stringify(shell))
    .replace('__DOCUMENT_TOOLS__', JSON.stringify([path]))
    .replace('__CACHE_VERSION__', 'synthetic');
  runInNewContext(source, {
    self: {
      location: { origin: 'https://app.example.test' },
      addEventListener: (name: string, handler: (event: any) => void) => events.set(name, handler),
    },
    URL,
    caches: {
      open: async () => ({
        addAll: async (paths: string[]) => precached.push(...paths),
        match: async (req: Request) => saved.get(req.url)?.clone(),
        put: async (req: Request, value: Response) => saved.set(req.url, value),
      }),
    },
    fetch: async () => {
      downloads++;
      return new Response('synthetic module', { headers: { 'content-type': 'text/javascript' } });
    },
  });
  let install!: Promise<void>;
  events.get('install')!({
    waitUntil: (pending: Promise<void>) => {
      install = pending;
    },
  });
  await install;
  assert.deepEqual(precached, shell);
  for (let i = 0; i < 2; i++) {
    let response!: Promise<Response>;
    events.get('fetch')!({
      request: new Request('https://app.example.test' + path),
      respondWith: (pending: Promise<Response>) => {
        response = pending;
      },
    });
    assert.equal(await (await response).text(), 'synthetic module');
  }
  assert.equal(downloads, 1);
});

test('application has install icons and never precaches API URLs', async () => {
  const manifest = JSON.parse(await readFile('web/public/manifest.webmanifest', 'utf8'));
  for (const size of ['192x192', '512x512'])
    assert.ok(manifest.icons.some((i: { sizes: string }) => i.sizes === size));
  const sw = await readFile('web/sw-template.js', 'utf8');
  assert.ok(sw.includes("event.request.headers.has('authorization')"));
});

test('service worker handles push and notificationclick safely with same-origin relative URLs', async () => {
  const events = new Map<string, (event: any) => void>();
  const shown: { title: string; options: any }[] = [];
  const opened: string[] = [];
  const source = (await readFile('web/sw-template.js', 'utf8'))
    .replace('__APP_SHELL__', '[]')
    .replace('__DOCUMENT_TOOLS__', '[]')
    .replace('__CACHE_VERSION__', 'synthetic');
  runInNewContext(source, {
    self: {
      location: { origin: 'https://app.example.test' },
      addEventListener: (name: string, handler: (e: any) => void) => events.set(name, handler),
      registration: {
        showNotification: async (title: string, options: any) => {
          shown.push({ title, options });
        },
      },
      clients: {
        matchAll: async () => [],
        openWindow: async (url: string) => {
          opened.push(url);
        },
      },
    },
    URL,
  });

  let pushWait!: Promise<void>;
  events.get('push')!({
    data: {
      json: () => ({
        title: 'STeP AI ทำงานเสร็จแล้ว',
        body: 'เปิดดูคำตอบ',
        url: 'https://evil.example/phish',
        tag: 'step-run-complete',
      }),
    },
    waitUntil: (p: Promise<void>) => {
      pushWait = p;
    },
  });
  await pushWait;
  assert.equal(shown[0].title, 'STeP AI ทำงานเสร็จแล้ว');
  assert.equal(shown[0].options.data.url, '/');

  let clickWait!: Promise<void>;
  events.get('notificationclick')!({
    notification: {
      close: () => {},
      data: { url: '/settings' },
    },
    waitUntil: (p: Promise<void>) => {
      clickWait = p;
    },
  });
  await clickWait;
  assert.deepEqual(opened, ['https://app.example.test/settings']);
});

test('PWA uses the official STeP logo icons and white top bar theme colour', async () => {
  const manifest = JSON.parse(await readFile('web/public/manifest.webmanifest', 'utf8'));
  assert.equal(manifest.theme_color, '#ffffff');
  assert.equal(manifest.background_color, '#ffffff');
  const html = await readFile('web/index.html', 'utf8');
  assert.match(html, /<meta name="theme-color" content="#ffffff" \/>/);
  const svg = await readFile('web/public/icon.svg', 'utf8');
  assert.doesNotMatch(svg, /#f3ba24/i);
  assert.match(svg, /#ffc609/i);
  assert.match(svg, /#231f20/i);
  for (const [name, expected] of [
    ['icon-180.png', 180],
    ['icon-192.png', 192],
    ['icon-512.png', 512],
  ] as const) {
    const buf = await readFile('web/public/' + name);
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', name);
    assert.equal(buf.readUInt32BE(16), expected, name);
    assert.equal(buf.readUInt32BE(20), expected, name);
  }
});
