import assert from 'node:assert/strict';
import test from 'node:test';
import {
  duckFrame,
  duckPose,
  isSettled,
  restPose,
  stillPose,
  type MascotActivity,
} from '../web/src/mascot-duck.ts';

const MOODS: MascotActivity[] = ['idle', 'greeting', 'thinking', 'working', 'success', 'sleep', 'alert'];

test('every mood draws a whole duck at any moment, with two same-size eyes inside its outline', () => {
  for (const mood of MOODS)
    for (const compact of [false, true])
      for (let t = 0; t < 6; t += 0.21) {
        const frame = duckFrame(duckPose(mood, t), compact);
        assert.doesNotMatch(JSON.stringify(frame), /NaN|null|Infinity/, `${mood} at ${t}`);
        const numbers = frame.body.match(/-?\d+\.\d/g)!.map(Number);
        const xs = numbers.filter((_, i) => i % 2 === 0);
        assert.equal(frame.eyeRadius, compact ? 9.5 : 7.4);
        for (const [x] of frame.eyes)
          assert.ok(x > Math.min(...xs) && x < Math.max(...xs), `${mood} at ${t}: eye off the duck`);
      }
});

test('the body shape alone tells the moods apart in a still picture', () => {
  assert.equal(new Set(MOODS.map((mood) => duckFrame(stillPose(mood), false).body)).size, MOODS.length);
});

test('a gesture is said once, then an icon-size duck can hold still', () => {
  for (const mood of ['greeting', 'success', 'alert'] as const) {
    assert.equal(isSettled(mood, 0.5), false);
    assert.equal(isSettled(mood, 3), true);
  }
  assert.equal(isSettled('working', 600), false);
  assert.equal(isSettled('idle', 0), true);
  // An alert stays readable after the flapping stops.
  assert.notDeepEqual(restPose('alert'), restPose('idle'));
  assert.deepEqual(restPose('success'), restPose('idle'));
});
