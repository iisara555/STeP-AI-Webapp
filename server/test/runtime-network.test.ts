// STEP_RUNTIME_NETWORK=isolated (docs/runtime-sandbox.md, A1): each runtime in its own network namespace, reaching
// only its broker. Synthetic services on this machine's loopback stand for the AI gateway and public sites.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeManager } from '../src/workspace/manager.ts';
import {
  BROKER_MOUNT,
  connectTarget,
  runtimeNetworkConfig,
  startRuntimeBroker,
} from '../src/workspace/network-broker.ts';
import {
  DEFAULT_RUNTIME_LIMITS,
  isolatedRuntimeArgs,
  probeRuntimeNetwork,
  processDriver,
  runtimeEnv,
  runtimeLauncher,
} from '../src/workspace/process-driver.ts';
import { workspacePaths } from '../src/workspace/storage.ts';

const TSX = import.meta.resolve('tsx');
const NETWORK_MODULE = new URL('../src/workspace/runtime-network.ts', import.meta.url).pathname;
const WEB_FETCH_MODULE = new URL('../../harness/desktop/electron/web-fetch.ts', import.meta.url).pathname;

async function listen(server: ReturnType<typeof createServer> | ReturnType<typeof createHttpServer>) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
}
const close = (server: { close: (cb: () => void) => void }) =>
  new Promise<void>((resolve) => server.close(() => resolve()));

/** Sends raw bytes on a Unix socket and returns everything it answers until it closes (or 3 s). */
function exchange(path: string, send: string) {
  return new Promise<string>((resolve) => {
    const socket = connect(path);
    let data = '';
    socket.setTimeout(3000, () => {
      socket.destroy();
      resolve(data);
    });
    socket.on('connect', () => socket.write(send));
    socket.on('data', (chunk) => {
      data += chunk;
      if (data.includes('\r\n\r\n') && !data.startsWith('HTTP/1.1 200')) socket.end();
    });
    socket.on('close', () => resolve(data));
    socket.on('error', () => resolve(data));
  });
}
const connectLine = (target: string) => `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`;

test('runtime network settings are read strictly; isolated needs a sandbox and loopback services', () => {
  assert.deepEqual(runtimeNetworkConfig({}, 'systemd'), { mode: 'host' });
  const env = {
    STEP_RUNTIME_NETWORK: 'isolated',
    STEP_AI_BASE_URL: 'http://127.0.0.1:8788/v1',
    STEP_LOCAL_AI_BASE_URL: 'http://127.0.0.1:11434/v1',
    STEP_WEB_SEARCH_URL: 'http://localhost:8790',
    STEP_BROWSER_URL: 'http://127.0.0.1:8790',
  };
  const network = runtimeNetworkConfig(env, 'systemd');
  assert.equal(network.mode, 'isolated');
  if (network.mode !== 'isolated') return;
  // Two settings on one port share one socket.
  assert.deepEqual(network.services, [
    { id: 'ai', port: 8788 },
    { id: 'local-ai', port: 11434 },
    { id: 'web-search', port: 8790 },
  ]);
  assert.equal(network.publicWeb, true);
  assert.equal(
    (runtimeNetworkConfig({ ...env, STEP_RUNTIME_PUBLIC_WEB: 'off' }, 'bwrap') as { publicWeb: boolean })
      .publicWeb,
    false,
  );
  for (const [bad, sandbox] of [
    [{ STEP_RUNTIME_NETWORK: 'bridge' }, 'systemd'],
    [env, 'none'],
    [{ ...env, STEP_AI_BASE_URL: 'https://openrouter.ai/api/v1' }, 'systemd'],
    [{ ...env, STEP_AI_BASE_URL: 'http://192.168.1.5:8788/v1' }, 'systemd'],
    [{ ...env, STEP_WEB_SEARCH_URL: 'http://127.0.0.1' }, 'systemd'],
    [{ ...env, STEP_AI_BASE_URL: undefined }, 'systemd'],
    [{ ...env, STEP_RUNTIME_PUBLIC_WEB: 'yes' }, 'systemd'],
    [{ STEP_REQUIRE_RUNTIME_NETWORK: '1' }, 'systemd'],
    [{ ...env, STEP_REQUIRE_RUNTIME_NETWORK: 'true' }, 'systemd'],
  ] as const)
    assert.throws(() => runtimeNetworkConfig(bad, sandbox), JSON.stringify(bad));
  assert.equal(
    runtimeNetworkConfig({ ...env, STEP_REQUIRE_RUNTIME_NETWORK: '1' }, 'systemd').mode,
    'isolated',
  );
});

test('an isolated launch drops the host network and binds only the broker folder', () => {
  const spec = workspacePaths('/data', 'alice', `ws_${'a'.repeat(32)}`);
  const args = isolatedRuntimeArgs(spec, { brokerDir: '/tmp/step-broker-x' });
  assert.ok(args.includes('--unshare-all'));
  assert.ok(!args.includes('--share-net'));
  assert.ok(!args.includes('/etc/resolv.conf'), 'DNS comes from the Gateway, not the host resolver');
  const at = args.indexOf('/tmp/step-broker-x');
  assert.deepEqual(args.slice(at - 1, at + 2), ['--ro-bind', '/tmp/step-broker-x', BROKER_MOUNT]);
  const launch = runtimeLauncher(spec, 'systemd', DEFAULT_RUNTIME_LIMITS, '/tmp/step-broker-x');
  const bwrap = launch.args.slice(launch.args.indexOf('/usr/bin/bwrap') + 1);
  assert.ok(!bwrap.includes('--share-net'));
  assert.ok(runtimeLauncher(spec, 'systemd').args.includes('--share-net'), 'host mode is unchanged');
  assert.throws(() => runtimeLauncher(spec, 'none', DEFAULT_RUNTIME_LIMITS, '/tmp/b'), /NEEDS_SANDBOX/);
  assert.throws(() => isolatedRuntimeArgs(spec, { shareNet: true, brokerDir: '/tmp/b' }), /CONFLICT/);
  assert.throws(
    () => processDriver({ network: { mode: 'isolated', services: [], publicWeb: false } }),
    /NEEDS_SANDBOX/,
  );
});

test('CONNECT targets are plain IP:port only', () => {
  assert.deepEqual(connectTarget('93.184.216.34:443'), { address: '93.184.216.34', port: 443 });
  assert.deepEqual(connectTarget('[2606:2800:220:1::1]:80'), { address: '2606:2800:220:1::1', port: 80 });
  for (const bad of [
    'example.com:443',
    '93.184.216.34',
    '2606:2800::1:443',
    '[93.184.216.34]:443',
    '',
    undefined,
  ])
    assert.equal(connectTarget(bad), undefined, String(bad));
});

test('the broker pipes registered services only and its public web socket tunnels to public addresses only', async () => {
  const echo = createServer((socket) => socket.pipe(socket));
  const echoPort = await listen(echo);
  // Stands for public sites: every allowed CONNECT lands here instead of the internet.
  const publicSite = createServer((socket) => socket.end('public-site'));
  const sitePort = await listen(publicSite);
  const connected: string[] = [];
  const broker = await startRuntimeBroker({
    services: [{ id: 'ai', port: echoPort }],
    publicWeb: true,
    resolve: async (host) =>
      ({
        'public.example': [{ address: '93.184.216.34', family: 4 }],
        'mixed.example': [
          { address: '93.184.216.34', family: 4 },
          { address: '10.1.2.3', family: 4 },
        ],
        'www.step.cmu.ac.th': [{ address: '202.28.24.10', family: 4 }],
        'intranet.cmu.ac.th': [{ address: '202.28.24.11', family: 4 }],
        'rebind.example': [{ address: '127.0.0.1', family: 4 }],
      })[host] ?? Promise.reject(new Error('ENOTFOUND')),
    connectPublic: (address, port) => {
      connected.push(`${address}:${port}`);
      return connect({ host: '127.0.0.1', port: sitePort });
    },
  });
  try {
    assert.deepEqual(broker.manifest, {
      dir: BROKER_MOUNT,
      services: [{ id: 'ai', port: echoPort }],
      egressPort: 3128,
    });
    // A registered service: bytes both ways, no URL or header involved.
    assert.equal(await exchange(join(broker.dir, 'ai.sock'), 'ping\r\n\r\n'), 'ping\r\n\r\n');
    assert.equal(existsSync(join(broker.dir, 'other.sock')), false);

    const web = join(broker.dir, 'public-web.sock');
    // Plain forwarding is refused.
    assert.match(
      await exchange(web, 'GET http://127.0.0.1/ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'),
      /^HTTP\/1\.1 405/,
    );
    // Loopback, LAN, link-local/metadata, CGNAT, IPv6 loopback/ULA, the organization's own range, odd ports, names.
    for (const target of [
      `127.0.0.1:${echoPort}`,
      '10.0.0.1:443',
      '192.168.1.1:80',
      '169.254.169.254:80',
      '100.100.100.100:443',
      '[::1]:443',
      '[fd00::1]:443',
      '202.28.24.11:443',
      '93.184.216.34:22',
      '93.184.216.34:8080',
      'public.example:443',
    ])
      assert.match(await exchange(web, connectLine(target)), /^HTTP\/1\.1 403/, target);
    assert.deepEqual(connected, []);

    // A public IP literal the organization's scope allows, then one the runtime looked up here.
    assert.match(await exchange(web, connectLine('93.184.216.34:443')), /^HTTP\/1\.1 200[^]*public-site$/);
    assert.deepEqual(await broker.lookup({ hostname: 'www.step.cmu.ac.th' }), [
      { address: '202.28.24.10', family: 4 },
    ]);
    assert.match(await exchange(web, connectLine('202.28.24.10:443')), /^HTTP\/1\.1 200[^]*public-site$/);
    assert.deepEqual(connected, ['93.184.216.34:443', '202.28.24.10:443']);

    // DNS over IPC: public answers only, the organization's intranet names never.
    assert.deepEqual(await broker.lookup({ hostname: 'public.example' }), [
      { address: '93.184.216.34', family: 4 },
    ]);
    for (const [hostname, code] of [
      ['mixed.example', 'WEB_ADDRESS_BLOCKED'],
      ['rebind.example', 'WEB_ADDRESS_BLOCKED'],
      ['intranet.cmu.ac.th', 'WEB_ADDRESS_BLOCKED'],
      ['missing.example', 'DNS_FAILED'],
      ['127.0.0.1', 'INVALID_HOST'],
      ['bad host', 'INVALID_HOST'],
      ['a'.repeat(300), 'INVALID_HOST'],
    ])
      await assert.rejects(broker.lookup({ hostname }), (e: { code?: string }) => e.code === code, hostname);
    await assert.rejects(broker.lookup(null), (e: { code?: string }) => e.code === 'INVALID_HOST');
  } finally {
    await broker.close();
    await close(echo);
    await close(publicSite);
  }
  assert.equal(existsSync(broker.dir), false, 'the broker folder goes with it');
  assert.equal(broker.open(), 0);
});

test('public web tunnels are limited per runtime and end when the broker closes', async () => {
  const hold = createServer(() => {
    /* a slow public site: the tunnel stays open */
  });
  const holdPort = await listen(hold);
  const broker = await startRuntimeBroker({
    services: [],
    publicWeb: true,
    connectPublic: () => connect({ host: '127.0.0.1', port: holdPort }),
    limits: { maxTunnels: 1 },
  });
  try {
    const web = join(broker.dir, 'public-web.sock');
    const first = connect(web);
    const established = new Promise<string>((resolve) => first.once('data', (c) => resolve(String(c))));
    first.write(connectLine('93.184.216.34:443'));
    assert.match(await established, /^HTTP\/1\.1 200/);
    assert.match(await exchange(web, connectLine('93.184.216.34:443')), /^HTTP\/1\.1 429/);
    const ended = new Promise<void>((resolve) => first.once('close', () => resolve()));
    await broker.close();
    await ended;
  } finally {
    await broker.close();
    await close(hold);
  }
});

test('closing the broker cuts a live service connection', async () => {
  const hold = createServer(() => {
    /* keeps the connection open, as a long AI answer would */
  });
  const port = await listen(hold);
  const broker = await startRuntimeBroker({ services: [{ id: 'ai', port }], publicWeb: false });
  try {
    assert.equal(existsSync(join(broker.dir, 'public-web.sock')), false);
    await assert.rejects(
      broker.lookup({ hostname: 'public.example' }),
      (e: { code?: string }) => e.code === 'WEB_ADDRESS_BLOCKED',
    );
    const socket = connect(join(broker.dir, 'ai.sock'));
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    while (broker.open() < 2) await new Promise((r) => setTimeout(r, 10));
    await broker.close();
    await closed;
  } finally {
    await broker.close();
    await close(hold);
  }
});

test('runtime DNS goes to the Gateway, including modules that imported lookup by name', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-dns-'));
  try {
    const script = join(dir, 'dns.mjs');
    await writeFile(
      script,
      `import { lookup } from 'node:dns/promises';
import dns from 'node:dns';
import { installBrokerDns } from ${JSON.stringify(NETWORK_MODULE)};
const asked = [];
installBrokerDns(async (host) => { asked.push(host); return [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1::1', family: 6 }]; });
const one = await lookup('public.example');
const all = await lookup('public.example', { all: true });
const six = await lookup('public.example', { family: 6 });
const literal = await lookup('8.8.8.8');
const local = await lookup('localhost', { family: 4 });
const cb = await new Promise((r) => dns.lookup('public.example', (e, a, f) => r([e, a, f])));
console.log(JSON.stringify({ one, all: all.length, six, literal, local, cb, asked }));`,
    );
    const child = spawn(process.execPath, ['--import', TSX, script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '',
      err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    assert.equal(await new Promise((r) => child.on('exit', r)), 0, err);
    assert.deepEqual(JSON.parse(out), {
      one: { address: '93.184.216.34', family: 4 },
      all: 2,
      six: { address: '2606:2800:220:1::1', family: 6 },
      literal: { address: '8.8.8.8', family: 4 },
      local: { address: '127.0.0.1', family: 4 },
      cb: [null, '93.184.216.34', 4],
      asked: ['public.example', 'public.example', 'public.example', 'public.example'],
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the isolated network probe passes on this machine (Bubblewrap)', async () => {
  for (const publicWeb of [true, false])
    assert.deepEqual(
      await probeRuntimeNetwork('bwrap', DEFAULT_RUNTIME_LIMITS, {
        mode: 'isolated',
        services: [],
        publicWeb,
      }),
      { ok: true },
    );
});

test('inside its own network a sandbox reads a public page through the broker and nothing else', async () => {
  const site = createHttpServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body>สวัสดีจากเว็บสาธารณะจำลอง</body></html>');
  });
  const sitePort = await listen(site);
  const hostOnly = createServer((socket) => socket.end('leak'));
  const hostPort = await listen(hostOnly);
  const broker = await startRuntimeBroker({
    services: [],
    publicWeb: true,
    resolve: async (host) =>
      host === 'public.example'
        ? [{ address: '93.184.216.34', family: 4 }]
        : Promise.reject(new Error('ENOTFOUND')),
    connectPublic: () => connect({ host: '127.0.0.1', port: sitePort }),
  });
  const root = await mkdtemp(join(tmpdir(), 'step-netns-'));
  let child: ReturnType<typeof fork> | undefined;
  try {
    const spec = workspacePaths(root, 'alice', `ws_${'b'.repeat(32)}`);
    await import('node:fs/promises').then((fs) => fs.mkdir(spec.filesDir, { recursive: true }));
    const fixture = join(spec.filesDir, 'fixture.mjs');
    await writeFile(
      fixture,
      `import net from 'node:net';
import { brokerManifest, installBrokerDns, startRelays } from ${JSON.stringify(NETWORK_MODULE)};
import { fetchPublic } from ${JSON.stringify(WEB_FETCH_MODULE)};
let n = 0; const pending = new Map();
process.on('message', (m) => { const p = pending.get(m.nonce); pending.delete(m.nonce); m.ok ? p.done(m.result) : p.fail(new Error(m.code)); });
const ask = (hostname) => new Promise((done, fail) => { const nonce = ++n; pending.set(nonce, { done, fail }); process.send({ nonce, hostname }); });
const relays = await startRelays(brokerManifest(process.env.STEP_RUNTIME_BROKER));
installBrokerDns(ask);
const page = await fetchPublic('http://public.example/', AbortSignal.timeout(10000), relays.proxyUrl);
const direct = await new Promise((r) => { const s = net.connect(${hostPort}, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
const blocked = await fetchPublic('http://intranet.example/', AbortSignal.timeout(10000), relays.proxyUrl).then(() => 'fetched', (e) => e.message);
process.send({ done: { text: page.text, direct, blocked } }, () => process.exit(0));`,
    );
    const launch = runtimeLauncher(spec, 'bwrap', DEFAULT_RUNTIME_LIMITS, broker.dir);
    child = fork(fixture, [], {
      cwd: spec.filesDir,
      execPath: launch.execPath!,
      execArgv: [...launch.args, '--import', TSX],
      env: { ...runtimeEnv(spec), STEP_RUNTIME_BROKER: JSON.stringify(broker.manifest) },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let err = '';
    child.stderr!.on('data', (c) => (err += c));
    const sandbox = child;
    const result = await new Promise<unknown>((resolve, reject) => {
      sandbox.on('message', (m: { nonce?: number; hostname?: string; done?: unknown }) => {
        if (m.done) return resolve(m.done);
        broker.lookup({ hostname: m.hostname }).then(
          (r) => sandbox.send({ nonce: m.nonce, ok: true, result: r }),
          (e: { code?: string }) => sandbox.send({ nonce: m.nonce, ok: false, code: e.code }),
        );
      });
      sandbox.on('exit', (code) => reject(new Error(`exit ${code}: ${err}`)));
    });
    assert.deepEqual(result, {
      text: 'สวัสดีจากเว็บสาธารณะจำลอง',
      direct: false,
      blocked: 'getaddrinfo ENOTFOUND intranet.example',
    });
  } finally {
    child?.kill('SIGKILL');
    await broker.close();
    await close(site);
    await close(hostOnly);
    await rm(root, { recursive: true, force: true });
  }
});

test('the real runtime answers through its broker from its own network namespace, and loses it on stop', async () => {
  const requests: string[] = [];
  const provider = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    if (chunks.length) requests.push(Buffer.concat(chunks).toString('utf8'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'คำตอบผ่าน broker' } }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  const port = await listen(provider);
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-workspaces-'));
  const brokers = () =>
    import('node:fs/promises').then(async (fs) =>
      (await fs.readdir(tmpdir())).filter((name) => name.startsWith('step-broker-')),
    );
  const before = new Set(await brokers());
  const manager = new RuntimeManager({
    dataRoot,
    driver: processDriver({
      sandbox: 'bwrap',
      network: { mode: 'isolated', services: [{ id: 'ai', port }], publicWeb: false },
    }),
    grant: () => ({ baseUrl: `http://127.0.0.1:${port}/v1`, model: 'synthetic', token: 'synthetic-token' }),
  });
  try {
    const w = await manager.create('alice', { name: 'A' });
    await manager.start('alice', w.id);
    assert.equal((await manager.health('alice', w.id)).ok, true);
    assert.equal((await brokers()).filter((n) => !before.has(n)).length, 1);
    const answer = await manager.ask('alice', w.id, { text: 'ช่วยคิดชื่องานสัมมนาให้หน่อย' });
    assert.equal(answer.status, 'review');
    assert.ok(requests.length > 0, 'the AI request went through the broker');
    await manager.stop('alice', w.id);
    for (let i = 0; i < 50 && (await brokers()).some((n) => !before.has(n)); i++)
      await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(
      (await brokers()).filter((n) => !before.has(n)),
      [],
    );
  } finally {
    await manager.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
    await close(provider);
  }
});
