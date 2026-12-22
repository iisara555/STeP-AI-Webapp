import assert from 'node:assert/strict';
import test from 'node:test';
import {
  elapsedRecordingSeconds,
  formatClock,
  MAX_RECORDING_SECONDS,
  shouldAutoStopRecording,
  VOICE_DRAFT_DAYS,
  voiceDraftExpired,
} from '../web/src/voice-draft-store.ts';

test('elapsedRecordingSeconds uses wall-clock math so backgrounding does not drift the timer', () => {
  const start = 1_000_000;
  // 2 minutes passed while app was backgrounded, no pause.
  assert.equal(elapsedRecordingSeconds(start, 0, null, start + 125_000), 125);

  // 30s paused subtracted properly.
  assert.equal(elapsedRecordingSeconds(start, 30_000, null, start + 125_000), 95);

  // Currently paused: freezes at pausedAtMs even as wall clock moves forward.
  assert.equal(elapsedRecordingSeconds(start, 10_000, start + 60_000, start + 180_000), 50);

  // Guards missing/invalid start timestamps.
  assert.equal(elapsedRecordingSeconds(0, 0, null, start + 5_000), 0);
});

test('formatClock and shouldAutoStopRecording handle boundaries cleanly', () => {
  assert.equal(formatClock(-5), '00:00');
  assert.equal(formatClock(9), '00:09');
  assert.equal(formatClock(75), '01:15');
  assert.equal(formatClock(3599), '59:59');

  assert.equal(shouldAutoStopRecording(MAX_RECORDING_SECONDS - 1), false);
  assert.equal(shouldAutoStopRecording(MAX_RECORDING_SECONDS), true);
  assert.equal(shouldAutoStopRecording(MAX_RECORDING_SECONDS + 120), true);
});

test('an unfinished recording expires after a week, and one without a date is not kept', () => {
  const now = Date.UTC(2026, 11, 22);
  const day = 86_400_000;
  assert.equal(voiceDraftExpired({ updatedAt: now - (VOICE_DRAFT_DAYS - 1) * day }, now), false);
  assert.equal(voiceDraftExpired({ updatedAt: now - VOICE_DRAFT_DAYS * day }, now), true);
  assert.equal(voiceDraftExpired(undefined, now), true);
});
