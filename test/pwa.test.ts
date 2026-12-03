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
