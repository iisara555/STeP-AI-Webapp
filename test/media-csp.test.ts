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
