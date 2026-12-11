import { useEffect, useRef, useState } from 'react';
import { audioWav } from '../../harness/desktop/src/voice.tsx';
import { LoaderCircle, Mic, Square } from './icons.tsx';
import type { Host } from './host.ts';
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
        onError(new Error('บันทึกเสียงไม่สำเร็จ กรุณาลองใหม่'));
        finish();
      };
      recorder.onstop = () =>
        void (async () => {
          release();
          if (signal.aborted) return;
          setPhase('working');
          try {
            if (!size || size > 8_000_000) throw new Error('ไฟล์เสียงว่างหรือยาวเกินกำหนด');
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
            if (!signal.aborted) onError(error);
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
      if (!signal.aborted) {
        onError(
          error instanceof DOMException && error.name === 'NotAllowedError'
            ? new Error('กรุณาอนุญาตให้เว็บใช้ไมโครโฟนในการตั้งค่าเบราว์เซอร์')
            : error,
        );
      }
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
