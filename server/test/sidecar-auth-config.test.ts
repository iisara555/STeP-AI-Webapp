import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatewaySidecarTokens, listenerToken } from '../src/sidecar-auth-config.ts';

const browser = 'STEP_BROWSER_TOKEN';
const search = 'STEP_WEB_SEARCH_TOKEN';
const token = 'synthetic-test-token-not-for-use-1234567890';

test('A2: production listeners reject missing, whitespace, weak-length and invalid credentials', () => {
  for (const name of [browser, search] as const) {
    for (const value of [undefined, '', '   ', 'short', 'a'.repeat(513), 'a'.repeat(32) + ' b']) {
      assert.throws(
        () => listenerToken({ NODE_ENV: 'production', [name]: value }, name, '127.0.0.1'),
        new RegExp(name + '_REQUIRED'),
      );
    }
    assert.equal(listenerToken({ NODE_ENV: 'production', [name]: token }, name, '127.0.0.1'), token);
  }
});

test('A2: non-loopback listeners always require credentials; local dev remains compatible', () => {
  for (const host of ['0.0.0.0', '::', '192.0.2.1', 'localhost']) {
    assert.throws(() => listenerToken({}, browser, host), /STEP_BROWSER_TOKEN_REQUIRED/);
  }
  assert.equal(listenerToken({}, browser, '127.0.0.1'), undefined);
  assert.equal(listenerToken({}, search, '::1'), undefined);
  assert.equal(listenerToken({ [browser]: token }, browser, '0.0.0.0'), token);
});

test('A2: production gateway requires tokens only for configured sidecars', () => {
  const strict = { STEP_REQUIRE_SIDECAR_AUTH: '1' };
  assert.deepEqual(gatewaySidecarTokens(strict), { browserToken: undefined, webSearchToken: undefined });
  assert.throws(
    () => gatewaySidecarTokens({ ...strict, STEP_BROWSER_URL: 'http://127.0.0.1:8895' }),
    /STEP_BROWSER_TOKEN_REQUIRED/,
  );
  assert.throws(
    () => gatewaySidecarTokens({ ...strict, STEP_WEB_SEARCH_URL: 'http://127.0.0.1:8890' }),
    /STEP_WEB_SEARCH_TOKEN_REQUIRED/,
  );
  assert.deepEqual(
    gatewaySidecarTokens({
      ...strict,
      STEP_BROWSER_URL: 'http://127.0.0.1:8895',
      STEP_WEB_SEARCH_URL: 'http://127.0.0.1:8890',
      [browser]: token,
      [search]: token + '2',
    }),
    { browserToken: token, webSearchToken: token + '2' },
  );
});
