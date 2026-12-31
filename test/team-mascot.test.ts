import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TEAMS } from '../packages/harness-core/vendor/desktop/teams.ts';
import { GREETINGS, MASCOT_ROOT, mascotTeamId } from '../web/src/team-mascot.ts';
import type { MascotActivity } from '../web/src/mascot-duck.ts';

test('only known profile teams can select a mascot directory', () => {
  assert.equal(mascotTeamId(), '');
  assert.equal(mascotTeamId('custom-team'), '');
  assert.equal(mascotTeamId('../ga'), '');
  assert.equal(mascotTeamId(' Tech_SPIN '), 'tech-spin');
  for (const { id } of TEAMS) assert.equal(mascotTeamId(id), id);
});

test('each team ships both motion and still WebP for every mood and tap, under a versioned URL', () => {
  const moods: Record<MascotActivity, true> = {
    idle: true,
    greeting: true,
    sleep: true,
    success: true,
    alert: true,
    thinking: true,
    working: true,
  };
  const poses = new Set([...Object.keys(moods), ...GREETINGS.map(([name]) => name)]);
  const files: string[] = [];
  for (const { id } of TEAMS) {
    for (const pose of poses) {
      for (const suffix of ['', '-still']) files.push(`${id}/${pose}${suffix}.webp`);
    }
  }
  const sha = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
  const manifest = files.sort().map((path) => {
    const bytes = readFileSync(`web/public${MASCOT_ROOT}/${path}`);
    assert.equal(bytes.toString('ascii', 8, 16), 'WEBPVP8X', path);
    assert.equal(bytes.readUInt32LE(4) + 8, bytes.length, path);
    assert.equal(bytes.readUIntLE(24, 3) + 1, 256, path);
    assert.equal(bytes.readUIntLE(27, 3) + 1, 184, path);
    assert.equal(Boolean(bytes[20] & 2), !path.endsWith('-still.webp'), path);
    return path + ' ' + sha(bytes).toUpperCase();
  });
  assert.equal(MASCOT_ROOT, '/assets/team-assistants/' + sha(manifest.join('\n')).slice(0, 12));
});
