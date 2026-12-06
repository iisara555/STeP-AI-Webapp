import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { createEgressProxy } from '../src/browser/egress-proxy.ts';
import { webScope, webScopeFromEnv } from '../src/web-scope.ts';

const dns: Record<string, { address: string; family: number }[]> = {
  'rebind.example.org': [{ address: '127.0.0.1', family: 4 }],
  'docker-host.example.org': [{ address: '172.17.0.1', family: 4 }],
  'portal.example.net': [{ address: '202.28.249.7', family: 4 }],
};
const resolve = async (host: string) => {
  if (!dns[host]) throw new Error('ENOTFOUND');
  return dns[host];
};

/** Sends raw proxy request text and returns the first response line. */
function ask(proxyUrl: string, text: string) {
  const { port } = new URL(proxyUrl);
  return new Promise<string>((done, fail) => {
    const socket = connect(Number(port), '127.0.0.1', () => socket.write(text));
    let got = '';
    socket.on('data', (chunk) => {
      got += chunk.toString('latin1');
      if (got.includes('\r\n')) {
        socket.destroy();
        done(got.split('\r\n')[0]);
      }
    });
    socket.on('error', fail);
  });
}

test('Chromium egress proxy refuses loopback, the Docker host, rebinding answers, the intranet and odd ports', async () => {
  const proxy = createEgressProxy({ scope: webScope(webScopeFromEnv({}), resolve), resolve });
  const url = await proxy.listen();
  try {
    for (const authority of [
      '127.0.0.1:443',
      '172.17.0.1:443',
      'rebind.example.org:443',
      'docker-host.example.org:443',
      'portal.example.net:443',
      'mis.cmu.ac.th:443',
      '[::1]:443',
      'www.step.cmu.ac.th:8443',
    ]) {
      assert.match(
        await ask(url, `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`),
        / 403 /,
        authority,
      );
    }
    assert.match(
      await ask(url, 'GET http://rebind.example.org/admin HTTP/1.1\r\nHost: rebind.example.org\r\n\r\n'),
      / 403 /,
    );
    assert.match(await ask(url, 'GET /relative HTTP/1.1\r\nHost: x\r\n\r\n'), / 400 /);
    assert.ok(proxy.blocked() >= 9);
  } finally {
    await proxy.close();
  }
});
