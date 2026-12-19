// scripts/next-harness-release.mjs: which Desktop release the daily pin-bump workflow moves the engine to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextRelease, releases, versionOf } from '../scripts/next-harness-release.mjs';

const remote = [
  'aaa1\trefs/tags/desktop-v0.6.9',
  'bbb2\trefs/tags/desktop-v0.6.65',
  'tag3\trefs/tags/desktop-v0.6.66',
  'ccc3\trefs/tags/desktop-v0.6.66^{}',
  'ddd4\trefs/tags/desktop-v0.7.0-beta.1',
  'eee5\trefs/tags/desktop-v0.6.10',
].join('\n');

test('versions sort as numbers, pre-releases are never picked, annotated tags give their commit', () => {
  assert.deepEqual(versionOf('desktop-v0.6.65'), [0, 6, 65]);
  assert.equal(versionOf('desktop-v0.7.0-beta.1'), undefined);
  assert.deepEqual(
    releases(remote).map((r) => `${r.tag}@${r.sha}`),
    ['desktop-v0.6.66@ccc3', 'desktop-v0.6.65@bbb2', 'desktop-v0.6.10@eee5', 'desktop-v0.6.9@aaa1'],
  );
});

test('moves to the newest release only when it is newer than the pinned one', () => {
  const list = releases(remote);
  assert.deepEqual(nextRelease(list, 'bbb2'), {
    newer: true,
    current: 'desktop-v0.6.65',
    tag: 'desktop-v0.6.66',
    sha: 'ccc3',
  });
  assert.deepEqual(nextRelease(list, 'ccc3'), { newer: false, current: 'desktop-v0.6.66' });
  // A pin that is not a release (should not happen, check-engine-pin refuses it) still gets the newest release.
  assert.equal(nextRelease(list, 'zzz9').tag, 'desktop-v0.6.66');
  assert.deepEqual(nextRelease([], 'bbb2'), { newer: false, current: undefined });
});
