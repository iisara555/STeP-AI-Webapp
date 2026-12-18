// Meeting transcription on the web, as Desktop's "อัดเสียงประชุม" (docs/meeting-audio.md). The recorder itself is
// Desktop's (harness/desktop/src/meeting-recorder.tsx); this file gives it what Desktop's main process gives it:
// the recording goes once to the Gateway, the organization's ASR reads it on its own machine, and the
// transcript comes back as a file in the person's Workspace, attached to the next request like any other file.
import type { Attachment, DesktopAPI } from '../../harness/desktop/src/types.ts';
import { ApiError, saveBlob, type Host } from './host.ts';

export type MeetingJob = {
  id: string;
  workspaceId: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  ahead?: number;
  progress?: { chunk: number; totalChunks: number; percent: number };
  file?: { name: string };
  text?: string;
  code?: string;
};

const AUDIO_NAME = /\.(webm|ogg|m4a|aac|mp3|wav|flac)$/i;
export const audioAccept = '.mp3,.m4a,.wav,.ogg,.webm,.flac,.aac';
export const isAudioFile = (file: File) => file.type.startsWith('audio/') || AUDIO_NAME.test(file.name);

/** Desktop's recorder explains errors with Desktop's words; the Gateway's own codes map onto the nearest one. */
function desktopCode(code: string) {
  if (code === 'AUDIO_UNSUPPORTED' || code === 'AUDIO_FORMAT_INVALID') return 'AUDIO_FORMAT_INVALID';
  if (code === 'AUDIO_BUSY' || code === 'ASR_QUEUE_FULL' || code === 'ASR_BUSY') return 'COMPONENT_BUSY';
  if (code === 'CANCELLED' || code === 'NETWORK_ERROR' || code === 'QUOTA_DAILY_AUDIO') return code;
  return 'AUDIO_TRANSCRIPTION_FAILED';
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    if (signal?.aborted) finish();
    else signal?.addEventListener('abort', finish, { once: true });
  });

type AudioInput = {
  workspace: string | null;
  file: Blob;
  type: string;
  name?: string;
  signal?: AbortSignal;
  note?: boolean;
  onUpdate?: (job: MeetingJob) => void;
};

/**
 * Sends one recording or audio file and waits for its transcript; resolves with the saved file as the chat attaches
 * files (`<workspace>/<name>`). Aborting cancels it on the server too.
 */
export async function transcribeAudio(host: Host, input: AudioInput): Promise<{ id: string; name: string }> {
  const job = await readAudio(host, input);
  if (!job.file) throw new ApiError('AUDIO_TRANSCRIPTION_FAILED');
  return { id: `${job.workspaceId}/${encodeURIComponent(job.file.name)}`, name: job.file.name };
}

export async function transcribeDictation(host: Host, input: AudioInput): Promise<string> {
  const job = await readAudio(host, input, true);
  if (!job.text) throw new ApiError('AUDIO_TRANSCRIPTION_FAILED');
  return job.text;
}

export async function transcribeNote(host: Host, input: AudioInput) {
  const job = await readAudio(host, { ...input, note: true });
  if (!job.text) throw new ApiError('AUDIO_TRANSCRIPTION_FAILED');
  return job.text;
}

async function readAudio(host: Host, input: AudioInput, dictation = false): Promise<MeetingJob> {
  let job = await host.call<MeetingJob>('meeting.start', {
    workspace: input.workspace,
    file: input.file,
    type: input.type,
    name: input.name,
    dictation,
    ...(input.note ? { note: true } : {}),
  });
  input.onUpdate?.(job);
  let misses = 0;
  while (job.status === 'queued' || job.status === 'running') {
    await sleep(dictation ? 750 : 2000, input.signal);
    if (input.signal?.aborted) {
      await host.call('meeting.cancel', { id: job.id }).catch(() => {});
      throw new ApiError('CANCELLED');
    }
    try {
      job = await host.call<MeetingJob>('meeting.read', { id: job.id });
      misses = 0;
    } catch (error) {
      // A moment offline (a phone switching networks) is not a failure; the server keeps reading.
      if (++misses > 30) throw error;
      continue;
    }
    input.onUpdate?.(job);
  }
  if (input.signal?.aborted) throw new ApiError('CANCELLED');
  if (job.status !== 'done') throw new ApiError(job.code ?? 'AUDIO_TRANSCRIPTION_FAILED');
  return job;
}

/** What Desktop's useMeetingRecorder calls on `api`, answered by the Gateway instead of Desktop's main process. */
export function meetingRecorderApi(host: Host, workspace: () => string | null): DesktopAPI {
  let current: AbortController | undefined;
  const call = async (action: string, input: Record<string, unknown> = {}): Promise<unknown> => {
    switch (action) {
      case 'meetingAudioRecordPermission': {
        const status = await host.call<{ available: boolean; minutesLeft: number }>('meeting.status');
        if (!status.available) throw new Error('AUDIO_PROVIDER_UNSUPPORTED');
        if (status.minutesLeft <= 0) throw new Error('QUOTA_DAILY_AUDIO');
        return { mode: 'ai' };
      }
      case 'meetingAudioAttachRecording': {
        const bytes = input.bytes as Uint8Array;
        const type = String(input.mime || 'audio/webm');
        current?.abort();
        const controller = new AbortController();
        current = controller;
        try {
          const saved = await transcribeAudio(host, {
            workspace: workspace(),
            file: new Blob([bytes as Uint8Array<ArrayBuffer>], { type }),
            type,
            signal: controller.signal,
          });
          const attachment: Attachment = {
            id: saved.id,
            name: saved.name,
            status: 'ถอดเสียงประชุมแล้ว · ตรวจข้อความก่อนส่ง',
            preview: '',
            usable: true,
            audio: true,
          };
          return attachment;
        } catch (error) {
          throw new Error(desktopCode(error instanceof ApiError ? error.code : String(error)));
        } finally {
          if (current === controller) current = undefined;
        }
      }
      case 'meetingAudioRecordCancel':
        current?.abort();
        current = undefined;
        return { ok: true };
      case 'meetingAudioSaveRecording': {
        const type = String(input.mime || 'audio/webm');
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        const p = (n: number) => String(n).padStart(2, '0');
        const d = new Date();
        saveBlob(
          new Blob([input.bytes as Uint8Array<ArrayBuffer>], { type }),
          `บันทึกเสียงประชุม-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.${ext}`,
        );
        return { saved: true };
      }
      default:
        throw new Error('NOT_SUPPORTED');
    }
  };
  return { call, onEvent: () => () => {} } as unknown as DesktopAPI;
}
