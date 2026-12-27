import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// The chat plays speech and videos from blob: URLs (web/src/WorkspaceMediaCard.tsx). Without media-src the browser falls
// back to default-src 'self' and the player only says "Error".
test('every web server config lets the chat play audio and video it downloaded', async () => {
  for (const path of ['deploy/homelab/nginx.conf', 'deploy/production/nginx.conf', 'web/public/_headers']) {
    const text = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
    const policy = text.split('\n').find((line) => /Content-Security-Policy/.test(line)) ?? '';
    assert.match(policy, /; media-src 'self' blob:;/, path);
    assert.match(policy, /default-src 'self';/, path);
  }
});

// Web pages the AI makes open in a frame of the app's own origin (server/src/gateway/web-apps.ts).
test('every web server config lets the chat frame a web page from its own Gateway', async () => {
  for (const path of ['deploy/homelab/nginx.conf', 'deploy/production/nginx.conf', 'web/public/_headers']) {
    const text = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
    const policy = text.split('\n').find((line) => /Content-Security-Policy/.test(line)) ?? '';
    assert.match(policy, /frame-src 'self'/, path);
    assert.match(policy, /frame-ancestors 'none'/, path);
  }
  // The page block passes the Gateway's own sandbox headers: nginx adds none of the app's CSP to it.
  const production = await readFile(new URL('../deploy/production/nginx.conf', import.meta.url), 'utf8');
  const block = /location \/gateway\/apps\/ \{([\s\S]*?)\n  \}/.exec(production)?.[1] ?? '';
  assert.match(block, /proxy_pass http:\/\/127\.0\.0\.1:8787\/apps\/;/);
  assert.doesNotMatch(block, /Content-Security-Policy|X-Frame-Options/);
});
