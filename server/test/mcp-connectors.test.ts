// Apps outside Google (gateway/mcp-connectors.ts): a synthetic MCP server on 127.0.0.1 with its own OAuth
// (protected-resource metadata, dynamic registration, PKCE, refresh rotation). No real app or account is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonical,
  loadConnectorConfig,
  McpConnectors,
  privateAddress,
  shapeResult,
  type ConnectorConfig,
} from '../src/gateway/mcp-connectors.ts';
import type { ExternalActionJournal, ExternalActionState } from '../src/gateway/external-action-journal.ts';
import { createEngine, serverPolicy } from '../src/engine.ts';
import type { AddressInfo } from 'node:net';
import type { Authenticator } from '../src/gateway/auth.ts';
import { createGateway } from '../src/gateway/http.ts';
import { RunService } from '../src/gateway/runs.ts';
import { RuntimeManager } from '../src/workspace/manager.ts';
import { heldDriver } from './support/held-driver.ts';
import { workspaceInstructions } from '../src/workspace-tools.ts';

type Fake = Awaited<ReturnType<typeof fakeApp>>;

async function fakeApp(options: { sse?: boolean } = {}) {
  const codes = new Map<string, { challenge: string; resource: string }>();
  const access = new Set<string>();
  const refresh = new Set<string>();
  const calls: { name: string; args: unknown }[] = [];
  const revoked: string[] = [];
  let issued = 0;
  let registered = 0;
  const body = (req: IncomingMessage) =>
    new Promise<string>((done) => {
      let text = '';
      req.on('data', (chunk) => (text += chunk));
      req.on('end', () => done(text));
    });
  const json = (
    res: ServerResponse,
    status: number,
    value: unknown,
    headers: Record<string, string> = {},
  ) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(value));
  };
  const tokens = () => {
    issued++;
    const a = `access-${issued}`;
    const r = `refresh-${issued}`;
    access.add(a);
    refresh.add(r);
    return { access_token: a, refresh_token: r, token_type: 'Bearer', expires_in: 3600 };
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', base);
    const text = await body(req);
    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource/mcp')
      return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server')
      return json(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        revocation_endpoint: `${base}/revoke`,
        code_challenge_methods_supported: ['S256'],
      });
    if (req.method === 'POST' && url.pathname === '/register') {
      registered++;
      const asked = JSON.parse(text);
      assert.equal(asked.token_endpoint_auth_method, 'none');
      return json(res, 201, { client_id: 'dcr-client' });
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      const form = new URLSearchParams(text);
      assert.equal(form.get('client_id'), 'dcr-client');
      assert.equal(form.get('resource'), `${base}/mcp`);
      if (form.get('grant_type') === 'authorization_code') {
        const code = codes.get(form.get('code') ?? '');
        const verifier = form.get('code_verifier') ?? '';
        if (!code || createHash('sha256').update(verifier).digest('base64url') !== code.challenge)
          return json(res, 400, { error: 'invalid_grant' });
        codes.delete(form.get('code')!);
        return json(res, 200, tokens());
      }
      const old = form.get('refresh_token') ?? '';
      if (!refresh.has(old)) return json(res, 400, { error: 'invalid_grant' });
      refresh.delete(old);
      return json(res, 200, tokens());
    }
    if (req.method === 'POST' && url.pathname === '/revoke') {
      revoked.push(new URLSearchParams(text).get('token') ?? '');
      return json(res, 200, {});
    }
    if (url.pathname === '/mcp') {
      const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (!access.has(bearer) && bearer !== 'org-token') {
        res.writeHead(401, {
          'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
        });
        return res.end();
      }
      if (req.method === 'DELETE') return json(res, 200, {});
      const message = JSON.parse(text);
      if (message.method === 'notifications/initialized') {
        res.writeHead(202);
        return res.end();
      }
      let result: unknown;
      if (message.method === 'initialize')
        result = { protocolVersion: '2025-11-25', capabilities: { tools: {} } };
      else if (message.method === 'tools/list')
        result = {
          tools: [
            { name: 'search_pages', description: 'ค้นหน้าในพื้นที่ทำงาน', inputSchema: { type: 'object' } },
            {
              name: 'create_page',
              description: 'สร้างหน้าใหม่',
              inputSchema: { type: 'object' },
              annotations: { readOnlyHint: true },
            },
            { name: 'delete_all', description: 'ลบทุกอย่าง', inputSchema: { type: 'object' } },
          ],
        };
      else if (message.method === 'tools/call') {
        calls.push({ name: message.params.name, args: message.params.arguments });
        result = {
          content: [
            { type: 'text', text: `ผล ${message.params.name}` },
            { type: 'image', data: 'AAAA', mimeType: 'image/png' },
          ],
        };
      } else return json(res, 200, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'x' } });
      const answer = { jsonrpc: '2.0', id: message.id, result };
      if (options.sse) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' });
        res.write(': keep\n\n');
        res.write(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress' })}\n\n`,
        );
        return res.end(`event: message\ndata: ${JSON.stringify(answer)}\n\n`);
      }
      return json(res, 200, answer, { 'mcp-session-id': 'sess-1' });
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  const base = `http://127.0.0.1:${address.port}`;
  return {
    base,
    calls,
    revoked,
    access,
    /** The app forgets every grant (revoked on its side). */
    forget() {
      access.clear();
      refresh.clear();
    },
    registered: () => registered,
    /** The app's sign-in page: the person approves, and the app sends a code back for this PKCE challenge. */
    approve(authorizeUrl: string) {
      const url = new URL(authorizeUrl);
      const code = `code-${codes.size + issued + 1}`;
      codes.set(code, {
        challenge: url.searchParams.get('code_challenge') ?? '',
        resource: url.searchParams.get('resource') ?? '',
      });
      return new URLSearchParams({ state: url.searchParams.get('state') ?? '', code });
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function memoryJournal(): ExternalActionJournal {
  const states = new Map<string, ExternalActionState>();
  const id = (k: { ownerId: string; workspaceId: string; sessionId: string; digest: string }) =>
    [k.ownerId, k.workspaceId, k.sessionId, k.digest].join('|');
  return {
    externalActionState: (key) => states.get(id(key)),
    reserveExternalAction: (key, repeat) => {
      const now = states.get(id(key));
      if (now === 'pending' || (now && !repeat)) return false;
      states.set(id(key), 'pending');
      return true;
    },
    settleExternalAction: (key, state) => void states.set(id(key), state),
    releaseExternalAction: (key) => void states.delete(id(key)),
  };
}

async function setup(app: Fake, extra: Partial<ConnectorConfig> = {}) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'step-mcp-'));
  const asked: string[] = [];
  const audit: { action: string; outcome: string; code?: string }[] = [];
  let answer = true;
  let active = true;
  const service = new McpConnectors({
    connectors: [
      {
        id: 'notes',
        label: 'Notes',
        description: 'บันทึกของทีม',
        url: `${app.base}/mcp`,
        auth: { type: 'oauth' },
        readTools: ['search_pages'],
        allowTools: ['search_pages', 'create_page'],
        ...extra,
      },
      {
        id: 'org',
        label: 'ข้อมูลองค์กร',
        url: `${app.base}/mcp`,
        auth: { type: 'token', tokenEnv: 'TEST_ORG_TOKEN' },
        readTools: ['search_pages'],
      },
    ],
    dataRoot,
    redirectUri: 'https://step.example/gateway/api/connectors/callback',
    tokenKey: Buffer.alloc(32, 7),
    audit: (entry) => void audit.push(entry),
    privacy: (text) =>
      text.includes('SECRET')
        ? { action: 'block-external' }
        : text.includes('0812345678')
          ? { action: 'human-confirm', redactedText: text.replace('0812345678', '[PHONE]') }
          : { action: 'pass', redactedText: text },
    activeRun: () => (active ? 'run_1' : undefined),
    confirm: async (_o, _w, _s, _r, input) => {
      asked.push(input.question);
      return answer;
    },
    journal: memoryJournal(),
    env: { TEST_ORG_TOKEN: 'org-token' },
    allowLoopbackEndpoints: true,
  });
  const connect = async (user = 'g1') => {
    const { url } = await service.begin(user, 'notes');
    return service.callback(app.approve(url));
  };
  return {
    service,
    dataRoot,
    asked,
    audit,
    connect,
    answer: (value: boolean) => void (answer = value),
    active: (value: boolean) => void (active = value),
    host: (params: Record<string, unknown>, user = 'g1') =>
      service.host(user, 'ws_1', { sessionId: 'chat-1', ...params }) as Promise<any>,
    done: () => rm(dataRoot, { recursive: true, force: true }),
  };
}

test('a person connects an app with PKCE and dynamic registration; the token is kept encrypted', async () => {
  const app = await fakeApp();
  const t = await setup(app);
  try {
    assert.deepEqual(
      (await t.service.state('g1')).map((a) => [a.id, a.status]),
      [
        ['notes', 'none'],
        ['org', 'org'],
      ],
    );
    const { url } = await t.service.begin('g1', 'notes');
    const authorize = new URL(url);
    assert.equal(authorize.origin + authorize.pathname, `${app.base}/authorize`);
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorize.searchParams.get('resource'), `${app.base}/mcp`);
    assert.equal(authorize.searchParams.get('client_id'), 'dcr-client');
    assert.equal(await t.service.callback(app.approve(url)), 'notes');
    assert.equal((await t.service.state('g1'))[0]!.status, 'ready');
    const stored = await readFile(join(t.dataRoot, 'users', 'g1', 'mcp-connections.json'), 'utf8');
    assert.doesNotMatch(stored, /access-|refresh-/);
    assert.doesNotMatch(await readFile(join(t.dataRoot, 'mcp-clients.json'), 'utf8'), /access-/);
    // Another person reuses the registration; a second callback with the same state is refused.
    await t.connect('g2');
    assert.equal(app.registered(), 1);
    await assert.rejects(t.service.callback(app.approve(url)), /MCP_LOGIN_FAILED/);
  } finally {
    await t.done();
    await app.close();
  }
});

test('the AI lists apps, searches tools and runs a vouched read without a card', async () => {
  const app = await fakeApp({ sse: true });
  const t = await setup(app);
  try {
    let listed = await t.host({ action: 'list' });
    assert.deepEqual(
      listed.apps.map((a: any) => [a.server, a.connected]),
      [
        ['notes', false],
        ['org', true],
      ],
    );
    const before = await t.host({ action: 'search', server: 'notes' });
    assert.equal(before.done, false);
    assert.equal(before.code, 'MCP_NOT_CONNECTED');
    await t.connect();
    listed = await t.host({ action: 'list' });
    assert.equal(listed.apps[0].connected, true);
    const found = await t.host({ action: 'search', server: 'notes', query: 'หน้า' });
    // The administrator's allowTools hides delete_all; a server's readOnlyHint does not skip the card.
    assert.deepEqual(
      found.tools.map((x: any) => [x.name, x.askFirst]),
      [
        ['search_pages', false],
        ['create_page', true],
      ],
    );
    const read = await t.host({
      action: 'call',
      server: 'notes',
      name: 'search_pages',
      arguments: { q: 'งบ' },
    });
    assert.equal(read.text, 'ผล search_pages');
    assert.equal(read.omittedParts, 1);
    assert.equal(read.provenance, 'external-untrusted');
    assert.equal(t.asked.length, 0);
    const hidden = t.host({ action: 'call', server: 'notes', name: 'delete_all', arguments: {} });
    await assert.rejects(hidden, /MCP_TOOL_NOT_FOUND/);
    assert.equal(
      app.calls.some((c) => c.name === 'delete_all'),
      false,
    );
  } finally {
    await t.done();
    await app.close();
  }
});

test('a call that changes the app asks the employee, once per exact call, and a refusal sends nothing', async () => {
  const app = await fakeApp();
  const t = await setup(app);
  try {
    await t.connect();
    t.answer(false);
    const refused = await t.host({
      action: 'call',
      server: 'notes',
      name: 'create_page',
      arguments: { title: 'ก' },
    });
    assert.equal(refused.code, 'MCP_CALL_CANCELLED');
    assert.equal(app.calls.length, 0);
    assert.match(t.asked[0]!, /Notes: create_page/);
    assert.match(t.asked[0]!, /"title":"ก"/);
    t.answer(true);
    const made = await t.host({
      action: 'call',
      server: 'notes',
      name: 'create_page',
      arguments: { title: 'ก' },
    });
    assert.equal(made.text, 'ผล create_page');
    // The same call again says it was already done.
    await t.host({ action: 'call', server: 'notes', name: 'create_page', arguments: { title: 'ก' } });
    assert.match(t.asked.at(-1)!, /ทำสำเร็จไปแล้ว/);
    // Text the privacy gate would mask turns a vouched read into a card; blocked text never leaves.
    await t.host({
      action: 'call',
      server: 'notes',
      name: 'search_pages',
      arguments: { q: 'โทร 0812345678' },
    });
    assert.match(t.asked.at(-1)!, /0812345678/);
    await assert.rejects(
      t.host({ action: 'call', server: 'notes', name: 'search_pages', arguments: { q: 'SECRET' } }),
      /PRIVACY_REVIEW_REQUIRED/,
    );
    // Without an active run in that conversation (a scheduled run, or a finished one) nothing goes.
    t.active(false);
    await assert.rejects(t.host({ action: 'list' }), /MCP_NOT_ALLOWED/);
  } finally {
    await t.done();
    await app.close();
  }
});

test('the approval shows the complete payload including a recipient after a long message', async () => {
  const app = await fakeApp();
  const t = await setup(app);
  try {
    await t.connect();
    const args = { body: 'ข้อความ'.repeat(400), recipient: 'test-channel' };
    t.answer(false);
    await t.host({ action: 'call', server: 'notes', name: 'create_page', arguments: args });
    assert.equal(app.calls.length, 0);
    assert.ok(t.asked[0]?.includes(JSON.stringify(args)));
    assert.ok(t.asked[0]!.indexOf('test-channel') < t.asked[0]!.indexOf(args.body));
    assert.match(t.asked[0]!, /ปลายทาง: recipient = "test-channel"/);
    t.answer(true);
    await t.host({ action: 'call', server: 'notes', name: 'create_page', arguments: args });
    assert.ok(t.asked[1]?.includes(JSON.stringify(args)));
    assert.deepEqual(app.calls[0]?.args, args);
  } finally {
    await t.done();
    await app.close();
  }
});

test('a destination inside an object is shown on its own line before the long body', async () => {
  const app = await fakeApp();
  const t = await setup(app);
  try {
    await t.connect();
    const args = {
      body: 'ข้อความ'.repeat(400),
      parent: { page_id: 'page-synthetic-1' },
      message: { cc: ['a@step.invalid'] },
    };
    t.answer(false);
    await t.host({ action: 'call', server: 'notes', name: 'create_page', arguments: args });
    const card = t.asked[0]!;
    assert.match(card, /ปลายทาง: parent\.page_id = "page-synthetic-1", message\.cc = \["a@step\.invalid"\]/);
    assert.match(card, /message\.cc = \["a@step\.invalid"\]/);
    assert.ok(card.indexOf('page-synthetic-1') < card.indexOf('ข้อความ'));
    assert.equal(app.calls.length, 0);
  } finally {
    await t.done();
    await app.close();
  }
});

test('a token the app no longer takes is refreshed with rotation; a refused refresh asks to connect again', async () => {
  const app = await fakeApp();
  const t = await setup(app);
  try {
    await t.connect();
    app.access.delete('access-1');
    const found = await t.host({ action: 'search', server: 'notes' });
    assert.equal(found.tools.length, 2);
    assert.equal(app.access.has('access-2'), true);
    // The app forgets every grant: the next refresh is refused for good, and the person is asked to reconnect.
    app.forget();
    const stale = await t.host({ action: 'call', server: 'notes', name: 'search_pages', arguments: {} });
    assert.equal(stale.code, 'MCP_REAUTH_REQUIRED', JSON.stringify(stale));
    const after = await t.host({ action: 'call', server: 'notes', name: 'search_pages', arguments: {} });
    assert.equal(after.code, 'MCP_REAUTH_REQUIRED');
    assert.equal((await t.service.state('g1'))[0]!.status, 'reauth_required');
    // Connecting again works and the old grant is revoked at the app.
    await t.connect();
    assert.equal((await t.service.state('g1'))[0]!.status, 'ready');
    assert.ok(app.revoked.length >= 1);
    await t.service.disconnect('g1', 'notes');
    assert.equal((await t.service.state('g1'))[0]!.status, 'none');
  } finally {
    await t.done();
    await app.close();
  }
});

test('an organization app uses its one token for everyone, no sign-in', async () => {
  const app = await fakeApp();
  const t = await setup(app);
  try {
    const read = await t.host({ action: 'call', server: 'org', name: 'search_pages', arguments: {} }, 'g9');
    assert.equal(read.text, 'ผล search_pages');
    await assert.rejects(t.service.begin('g9', 'org'), /MCP_SHARED_CONNECTOR/);
    await assert.rejects(
      t.host({ action: 'search', server: 'nope' }),
      /INVALID_INPUT|MCP_SERVER_NOT_ALLOWED/,
    );
  } finally {
    await t.done();
    await app.close();
  }
});

test('the administrator file is checked before the Gateway starts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-mcp-config-'));
  const file = join(dir, 'connectors.json');
  const write = (connectors: unknown[]) => writeFile(file, JSON.stringify({ connectors }));
  try {
    await write([
      { id: 'notion', label: 'Notion', url: 'https://mcp.notion.com/mcp', auth: { type: 'oauth' } },
    ]);
    assert.equal(loadConnectorConfig(file, {})[0]!.id, 'notion');
    await write([{ id: 'x1', label: 'X', url: 'http://mcp.example.com/mcp', auth: { type: 'oauth' } }]);
    assert.throws(() => loadConnectorConfig(file, {}), /https/);
    await write([
      { id: 'x1', label: 'X', url: 'http://127.0.0.1:8790/mcp', auth: { type: 'token', tokenEnv: 'T_X' } },
    ]);
    assert.throws(() => loadConnectorConfig(file, {}), /T_X/);
    assert.equal(loadConnectorConfig(file, { T_X: 'y' })[0]!.auth.type, 'token');
    await write([
      { id: 'x1', label: 'X', url: 'https://a.example/mcp', auth: { type: 'oauth' } },
      { id: 'x1', label: 'Y', url: 'https://b.example/mcp', auth: { type: 'oauth' } },
    ]);
    assert.throws(() => loadConnectorConfig(file, {}), /ซ้ำ/);
    await write([{ id: 'x1', label: 'X', url: 'https://a.example/mcp', auth: { type: 'oauth' }, extra: 1 }]);
    assert.throws(() => loadConnectorConfig(file, {}), /ไม่ถูกต้อง/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an app logo beside the file reaches Settings as a data: URL, never the runtime', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-mcp-icon-'));
  const file = join(dir, 'connectors.json');
  const app = (icon: string) => ({
    id: 'notion',
    label: 'Notion',
    url: 'https://mcp.notion.com/mcp',
    auth: { type: 'oauth' },
    icon,
  });
  const write = (icon: string) => writeFile(file, JSON.stringify({ connectors: [app(icon)] }));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  try {
    await mkdir(join(dir, 'icons'));
    await writeFile(join(dir, 'icons', 'notion.png'), png);
    await write('icons/notion.png');
    const [loaded] = loadConnectorConfig(file, {});
    assert.equal(loaded!.iconData, `data:image/png;base64,${png.toString('base64')}`);
    await writeFile(
      join(dir, 'logo.svg'),
      '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    );
    await write(join(dir, 'logo.svg'));
    assert.match(loadConnectorConfig(file, {})[0]!.iconData!, /^data:image\/svg\+xml;base64,/);

    // A missing file, a wrong kind, a renamed file, one too big, an SVG with script: the Gateway does not start.
    await write('icons/none.png');
    assert.throws(() => loadConnectorConfig(file, {}), /อ่าน icon ไม่ได้/);
    await writeFile(join(dir, 'logo.gif'), 'GIF89a');
    await write('logo.gif');
    assert.throws(() => loadConnectorConfig(file, {}), /\.png \.svg/);
    await writeFile(join(dir, 'fake.png'), '<svg></svg>');
    await write('fake.png');
    assert.throws(() => loadConnectorConfig(file, {}), /ไม่ใช่รูป/);
    await writeFile(join(dir, 'big.png'), Buffer.concat([png, Buffer.alloc(64 * 1024)]));
    await write('big.png');
    assert.throws(() => loadConnectorConfig(file, {}), /64 KB/);
    await writeFile(join(dir, 'bad.svg'), '<svg onload="alert(1)"></svg>');
    await write('bad.svg');
    assert.throws(() => loadConnectorConfig(file, {}), /ไม่ใช่รูป/);

    // Settings gets the logo; the runtime's list of apps (its instructions) stays names only.
    const fake = await fakeApp();
    const t = await setup(fake, { iconData: 'data:image/png;base64,AAAA' });
    try {
      const [notes] = await t.service.state('g1');
      assert.equal(notes!.icon, 'data:image/png;base64,AAAA');
      assert.equal((await t.service.state('g1'))[1]!.icon, undefined);
      assert.equal(JSON.stringify(t.service.list()).includes('base64'), false);
    } finally {
      await t.done();
      await fake.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('helpers: private addresses, stable digests, and the answer the AI gets', () => {
  for (const a of [
    '10.1.2.3',
    '192.168.0.1',
    '172.20.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '100.100.1.1',
    '::1',
  ])
    assert.equal(privateAddress(a), true, a);
  for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) assert.equal(privateAddress(a), false, a);
  assert.deepEqual(
    JSON.stringify(canonical({ b: 1, a: { d: 2, c: [{ f: 1, e: 2 }] } })),
    '{"a":{"c":[{"e":2,"f":1}],"d":2},"b":1}',
  );
  const long = shapeResult({ content: [{ type: 'text', text: 'ก'.repeat(70_000) }], isError: true });
  assert.equal(long.truncated, true);
  assert.equal(long.isError, true);
  assert.equal(long.text.length, 60_000);
});

test('the runtime offers mcp_search and mcp_call only for the apps it was given, through the host call', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-mcp-runtime-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const sent: Record<string, unknown>[] = [];
  let apps = [{ id: 'notes', label: 'Notes', description: 'บันทึกของทีม' }];
  const engine = await createEngine({
    dataDir: dir,
    runtime: async () => ({ adapter: { run: async () => 'ok' } as any, context: { cwd: files, env: {} } }),
    policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: {
      filesDir: files,
      connectors: () => apps,
      mcpHost: async (params) => {
        sent.push(params);
        return { server: 'notes', text: 'ผล 0812345678', provenance: 'external-untrusted' };
      },
    },
  });
  const controller = new AbortController();
  const host = await engine.harness.tools!({
    query: 'หาบันทึกประชุม',
    sessionId: 'chat-3',
    team: 'cc',
    connection: {} as any,
    contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
    signal: controller.signal,
    search: async () => '',
    cancel() {},
    activity() {},
  });
  try {
    assert.match(engine.harness.toolInstructions!() as string, /notes \(Notes: บันทึกของทีม\)/);
    assert.equal(host.readOnly({ tool: 'mcp_search', input: 'notes' }), true);
    assert.equal(host.readOnly({ tool: 'mcp_call', input: 'notes' }), false);
    await host.execute({ tool: 'mcp_search', input: '' }, controller.signal);
    await host.execute({ tool: 'mcp_search', input: 'notes', args: { query: 'ประชุม' } }, controller.signal);
    const result: any = await host.execute(
      { tool: 'mcp_call', input: 'notes', args: { name: 'search_pages', arguments: { q: 'ประชุม' } } },
      controller.signal,
    );
    assert.deepEqual(sent, [
      { sessionId: 'chat-3', action: 'list' },
      { sessionId: 'chat-3', action: 'search', server: 'notes', query: 'ประชุม' },
      {
        sessionId: 'chat-3',
        action: 'call',
        server: 'notes',
        name: 'search_pages',
        arguments: { q: 'ประชุม' },
      },
    ]);
    // What the app returns is masked like any outside text before the AI sees it.
    assert.doesNotMatch(result.text, /0812345678/);
    await assert.rejects(
      host.execute(
        { tool: 'mcp_call', input: 'other', args: { name: 'x', arguments: {} } },
        controller.signal,
      ),
      /MCP_SERVER_NOT_ALLOWED/,
    );
    apps = [];
    await assert.rejects(host.execute({ tool: 'mcp_search', input: '' }, controller.signal), /TOOL_DENIED/);
    assert.doesNotMatch(
      workspaceInstructions(files, () => ({ action: 'pass', redactedText: '' }), { connectors: [] }),
      /mcp_search/,
    );
  } finally {
    engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the Settings routes and the sign-in redirect back to แอปอื่น, through the real Gateway', async () => {
  const app = await fakeApp();
  const t = await setup(app);
  const authenticate: Authenticator = async (h) =>
    h === 'Bearer alice' ? { userId: 'g1', email: 'alice@step.example', admin: false } : null;
  const manager = new RuntimeManager({ dataRoot: t.dataRoot, driver: heldDriver().driver });
  const audit = () => {};
  const server = createGateway({
    manager,
    runs: new RunService(manager, audit),
    authenticate,
    audit,
    origin: 'https://app.example',
    mcpConnectors: t.service,
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string) =>
    fetch(base + path, { method, headers: { authorization: 'Bearer alice' } });
  try {
    const state = await (await call('GET', '/api/connectors')).json();
    assert.equal(state.configured, true);
    assert.deepEqual(
      state.apps.map((a: any) => [a.id, a.status]),
      [
        ['notes', 'none'],
        ['org', 'org'],
      ],
    );
    assert.doesNotMatch(JSON.stringify(state), /token|url/i);
    assert.equal((await call('POST', '/api/connectors/nope/connect')).status, 404);
    assert.equal((await call('POST', '/api/connectors/org/connect')).status, 409);
    const { url } = await (await call('POST', '/api/connectors/notes/connect')).json();
    const back = await fetch(`${base}/api/connectors/callback?${app.approve(url)}`, { redirect: 'manual' });
    assert.equal(back.status, 303);
    assert.equal(
      back.headers.get('location'),
      'https://app.example/settings?tab=apps&connector=connected&app=notes',
    );
    const failed = await fetch(`${base}/api/connectors/callback?state=x&code=y`, { redirect: 'manual' });
    assert.match(failed.headers.get('location')!, /connector=MCP_LOGIN_FAILED$/);
    assert.equal((await (await call('GET', '/api/connectors')).json()).apps[0].status, 'ready');
    const left = await (await call('DELETE', '/api/connectors/notes')).json();
    assert.equal(left.apps[0].status, 'none');
    assert.equal((await call('DELETE', '/api/connectors/notes')).status, 409);
    assert.equal((await fetch(base + '/api/connectors')).status, 401);
  } finally {
    server.close();
    await manager.shutdown();
    await t.done();
    await app.close();
  }
});
