import { useEffect, useRef, useState } from 'react';
import { audioWav } from '../../harness/desktop/src/voice.tsx';
import { LoaderCircle, Mic, Square } from './icons.tsx';
import { ApiError, type Host } from './host.ts';
import { transcribeDictation } from './meeting-audio.ts';

export function DictationButton({
  host,
  workspace,
  disabled,
  onBusy,
  onText,
  onError,
}: {
  host: Host;
  workspace: string | null;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onText: (text: string) => void;
  onError: (error: unknown) => void;
}) {
  const [phase, setPhase] = useState<'idle' | 'recording' | 'working'>('idle');
  const active = useRef<AbortController | null>(null);
  const media = useRef<MediaStream | null>(null);
  const capture = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function release() {
    clearTimeout(timer.current);
    const recorder = capture.current;
    capture.current = null;
    if (recorder) {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      recorder.onerror = null;
      if (recorder.state !== 'inactive') recorder.stop();
    }
    media.current?.getTracks().forEach((track) => track.stop());
    media.current = null;
  }

  useEffect(
    () => () => {
      active.current?.abort();
      release();
      onBusy(false);
    },
    [onBusy],
  );

  async function start() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const finish = () => {
      if (signal.aborted) return;
      release();
      active.current = null;
      onBusy(false);
      setPhase('idle');
    };
    onBusy(true);
    setPhase('working');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      media.current = stream;
      const recorder = new MediaRecorder(stream);
      capture.current = recorder;
      const parts: Blob[] = [];
      let size = 0;
      recorder.ondataavailable = ({ data }) => {
        size += data.size;
        if (size <= 8_000_000 && data.size) parts.push(data);
      };
      recorder.onerror = () => {
        onError(new ApiError('AUDIO_RECORD_FAILED'));
        finish();
      };
      recorder.onstop = () =>
        void (async () => {
          release();
          if (signal.aborted) return;
          setPhase('working');
          try {
            if (!size) throw new ApiError('AUDIO_EMPTY');
            if (size > 8_000_000) throw new ApiError('AUDIO_TOO_LARGE');
            const wav = await audioWav(new Blob(parts, { type: recorder.mimeType }));
            signal.throwIfAborted();
            const type = 'audio/wav';
            const text = await transcribeDictation(host, {
              workspace,
              file: new Blob([wav], { type }),
              type,
              signal,
            });
            if (!signal.aborted) onText(text);
          } catch (error) {
            // A browser decode error is not a network problem; codes from the Gateway pass through.
            const coded =
              error instanceof ApiError || (error instanceof Error && /^[A-Z_]+$/.test(error.message));
            if (!signal.aborted) onError(coded ? error : new ApiError('AUDIO_RECORD_FAILED'));
          } finally {
            finish();
          }
        })();
      recorder.start(1000);
      setPhase('recording');
      timer.current = setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, 59_000);
    } catch (error) {
      if (!signal.aborted) onError(micError(error));
      finish();
    }
  }

  const label =
    phase === 'recording' ? 'หยุดบันทึกเสียง' : phase === 'working' ? 'กำลังถอดเสียง…' : 'พิมพ์ด้วยเสียง';
  const Icon = phase === 'recording' ? Square : phase === 'working' ? LoaderCircle : Mic;
  return (
    <button
      type="button"
      className={`icon-button composer-add composer-mic${phase === 'recording' ? ' active' : ''}`}
      aria-label={label}
      aria-pressed={phase === 'recording'}
      aria-busy={phase === 'working'}
      title={label}
      disabled={phase === 'working' || (phase === 'idle' && disabled)}
      onClick={() => {
        if (capture.current?.state === 'recording') capture.current.stop();
        else if (phase === 'idle') void start();
      }}
    >
      <Icon size={18} aria-hidden="true" className={phase === 'working' ? 'spin' : undefined} />
    </button>
  );
}

/**
 * Why the browser would not open the microphone, as a code the error notice explains. Without this a plain browser
 * error (no microphone, permission blocked, microphone in use) was shown as "เชื่อมต่อไม่สำเร็จ · NETWORK_ERROR".
 */
export function micError(error: unknown) {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError')
    return new ApiError('AUDIO_MIC_DENIED');
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError')
    return new ApiError('AUDIO_MIC_UNAVAILABLE');
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError')
    return new ApiError('AUDIO_MIC_BUSY');
  return error instanceof ApiError ? error : new ApiError('AUDIO_RECORD_FAILED');
}
