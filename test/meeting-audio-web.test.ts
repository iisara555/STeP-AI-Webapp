import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Host } from '../web/src/host.ts';
import {
  isAudioFile,
  meetingRecorderApi,
  transcribeAudio,
  type MeetingJob,
} from '../web/src/meeting-audio.ts';

/** A stand-in Gateway: each read moves the job one step along `steps`. */
function fakeHost(steps: Partial<MeetingJob>[], status = { available: true, minutesLeft: 30 }) {
  const calls: { action: string; input: Record<string, unknown> }[] = [];
  let at = 0;
  const job = (patch: Partial<MeetingJob>): MeetingJob => ({
    id: 'aud_' + '0'.repeat(32),
    workspaceId: 'ws_' + '1'.repeat(32),
    status: 'queued',
    ...patch,
  });
  const host = {
    demo: false,
    async call(action: string, input: Record<string, unknown> = {}) {
      calls.push({ action, input });
      if (action === 'meeting.status') return status;
      if (action === 'meeting.start') return job(steps[0] ?? {});
      if (action === 'meeting.read') return job(steps[Math.min(++at, steps.length - 1)]);
      if (action === 'meeting.cancel') return job({ status: 'cancelled' });
      throw new Error('unexpected ' + action);
    },
  } as unknown as Host;
  return { host, calls };
}

test('audio files are told apart from documents by type or name', () => {
  assert.equal(isAudioFile(new File(['x'], 'ประชุม.m4a')), true);
  assert.equal(isAudioFile(new File(['x'], 'voice', { type: 'audio/webm' })), true);
  assert.equal(isAudioFile(new File(['x'], 'รายงาน.pdf', { type: 'application/pdf' })), false);
});

test('a transcript comes back as the Workspace file the chat attaches', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host, calls } = fakeHost([
    { status: 'queued', ahead: 1 },
    { status: 'running', progress: { chunk: 1, totalChunks: 2, percent: 50 } },
    { status: 'done', file: { name: 'ถอดเสียงประชุม-2026-12-05-1930.md' } },
  ]);
  const seen: string[] = [];
  const pending = transcribeAudio(host, {
    workspace: null,
    file: new Blob(['synthetic'], { type: 'audio/webm' }),
    type: 'audio/webm',
    onUpdate: (job) => seen.push(job.status),
  });
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(2000);
  }
  const saved = await pending;
  assert.deepEqual(saved, {
    id: `ws_${'1'.repeat(32)}/${encodeURIComponent('ถอดเสียงประชุม-2026-12-05-1930.md')}`,
    name: 'ถอดเสียงประชุม-2026-12-05-1930.md',
  });
  assert.deepEqual(seen, ['queued', 'running', 'done']);
  assert.equal(calls[0].action, 'meeting.start');
});

test("Desktop's recorder gets Desktop's error words for the Gateway's codes", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host } = fakeHost([{ status: 'queued' }, { status: 'failed', code: 'ASR_QUEUE_FULL' }]);
  const api = meetingRecorderApi(host, () => null);
  assert.deepEqual(await api.call('meetingAudioRecordPermission', { id: 'web' }), { mode: 'ai' });
  const pending = api.call('meetingAudioAttachRecording', {
    id: 'web',
    bytes: new Uint8Array(64),
    mime: 'audio/webm;codecs=opus',
  });
  const failed = assert.rejects(pending, /COMPONENT_BUSY/);
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(2000);
  }
  await failed;
});

test('recording is refused before the microphone opens when the server has none or the day is used up', async () => {
  const off = meetingRecorderApi(fakeHost([], { available: false, minutesLeft: 0 }).host, () => null);
  await assert.rejects(off.call('meetingAudioRecordPermission', {}), /AUDIO_PROVIDER_UNSUPPORTED/);
  const spent = meetingRecorderApi(fakeHost([], { available: true, minutesLeft: 0 }).host, () => null);
  await assert.rejects(spent.call('meetingAudioRecordPermission', {}), /QUOTA_DAILY_AUDIO/);
});

test('cancelling while the recording is read cancels it on the server too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host, calls } = fakeHost([{ status: 'running' }]);
  const api = meetingRecorderApi(host, () => null);
  const pending = api.call('meetingAudioAttachRecording', {
    id: 'web',
    bytes: new Uint8Array(64),
    mime: 'audio/webm',
  });
  const cancelled = assert.rejects(pending, /CANCELLED/);
  await new Promise((r) => setImmediate(r));
  await api.call('meetingAudioRecordCancel', { keepTicket: true });
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(2000);
  await cancelled;
  assert.ok(calls.some((c) => c.action === 'meeting.cancel'));
});
