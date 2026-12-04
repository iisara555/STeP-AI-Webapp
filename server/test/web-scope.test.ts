import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webScope, webScopeFromEnv, DEFAULT_ALLOWED_HOSTS } from '../src/web-scope.ts';
import { workspaceToolsHost } from '../src/workspace-tools.ts';

const fakeDns: Record<string, { address: string; family: number }[]> = {
  'www.step.cmu.ac.th': [{ address: '202.28.24.40', family: 4 }],
  'news.example.org': [{ address: '93.184.216.34', family: 4 }],
  'portal.example.net': [{ address: '202.28.249.7', family: 4 }],
  'v6.example.net': [{ address: '2001:3c8:5007:10::1', family: 6 }],
};
const resolve = async (host: string) => {
  const found = fakeDns[host];
  if (!found) throw new Error('ENOTFOUND');
  return found;
};

test('the organization intranet is blocked by name and by address, its public sites stay open', async () => {
  const scope = webScope(webScopeFromEnv({}), resolve);
  assert.deepEqual(webScopeFromEnv({}).allowedHosts, DEFAULT_ALLOWED_HOSTS);

  for (const url of ['https://mis.cmu.ac.th/login', 'https://cmu.ac.th/', 'http://202.28.25.9/admin']) {
    assert.throws(() => scope.assertUrl(url), /WEB_ADDRESS_BLOCKED/, url);
  }
  for (const url of ['https://www.step.cmu.ac.th/activities', 'https://news.example.org/a']) {
    assert.doesNotThrow(() => scope.assertUrl(url), url);
  }

  // Allowed site resolves into the university's range and is still allowed.
  assert.equal((await scope.resolve('www.step.cmu.ac.th'))[0].address, '202.28.24.40');
  assert.equal((await scope.resolve('news.example.org'))[0].address, '93.184.216.34');
  // Another name pointing into the university's ranges (IPv4 or IPv6) is refused.
  await assert.rejects(scope.resolve('portal.example.net'), /WEB_ADDRESS_BLOCKED/);
  await assert.rejects(scope.resolve('v6.example.net'), /WEB_ADDRESS_BLOCKED/);
  await assert.rejects(scope.resolve('mis.cmu.ac.th'), /WEB_ADDRESS_BLOCKED/);

  assert.equal(scope.addressAllowed('www.step.cmu.ac.th', '202.28.24.40'), true);
  assert.equal(scope.addressAllowed('portal.example.net', '202.28.249.7'), false);
  assert.equal(scope.addressAllowed('news.example.org', '93.184.216.34'), true);

  // Each list can be replaced, or emptied to turn it off.
  const open = webScope(webScopeFromEnv({ STEP_WEB_BLOCK_DOMAINS: '', STEP_WEB_BLOCK_RANGES: '' }), resolve);
  assert.doesNotThrow(() => open.assertUrl('https://mis.cmu.ac.th/'));
  await open.resolve('portal.example.net');
  assert.throws(() => webScope(webScopeFromEnv({ STEP_WEB_BLOCK_RANGES: 'not-a-range' })), /invalid range/);
});

test('Workspace web tools refuse intranet hosts, redirects into them and pin DNS through the scope', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'step-web-scope-'));
  const files = join(dir, 'files');
  await mkdir(files);
  const seen: string[] = [];
  const host = workspaceToolsHost(
    {
      query: 'q',
      sessionId: 's',
      team: 'cc',
      connection: {} as any,
      contract: { mode: 'GENERAL', authority: { status: 'ALLOW' } },
      signal: new AbortController().signal,
      cancel() {},
      activity() {},
      search: async () => '',
    },
    { root: dir } as any,
    {
      filesDir: files,
      privacy: (text) => ({ action: 'pass', redactedText: text }),
      allowWeb: () => true,
      webScope: webScope(webScopeFromEnv({}), resolve),
      fetchPage: (async (
        url: string,
        _signal: AbortSignal,
        _proxy: string,
        dns: any,
        _format: any,
        opts: any,
      ) => {
        seen.push(url);
        await dns(new URL(url).hostname);
        if (url.endsWith('/moved')) await opts.onRedirect('https://mis.cmu.ac.th/inside', _signal);
        return { url, text: 'สาธารณะ' };
      }) as any,
    },
  );
  try {
    await assert.rejects(
      host.execute({ tool: 'web_fetch', input: 'https://mis.cmu.ac.th/' }, new AbortController().signal),
      /WEB_ADDRESS_BLOCKED/,
    );
    assert.deepEqual(seen, []);
    await assert.rejects(
      host.execute({ tool: 'web_fetch', input: 'https://portal.example.net/' }, new AbortController().signal),
      /WEB_ADDRESS_BLOCKED/,
    );
    await assert.rejects(
      host.execute(
        { tool: 'web_fetch', input: 'https://news.example.org/moved' },
        new AbortController().signal,
      ),
      /WEB_ADDRESS_BLOCKED/,
    );
    const ok: any = await host.execute(
      { tool: 'web_fetch', input: 'https://www.step.cmu.ac.th/activities' },
      new AbortController().signal,
    );
    assert.equal(ok.text, 'สาธารณะ');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
