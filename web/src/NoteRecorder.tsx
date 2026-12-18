import { useEffect, useRef, useState } from 'react';
import { Mic, Pause, Play, Square, AudioLines } from 'lucide-react';
import { audioAccept } from './meeting-audio.ts';

export default function NoteRecorder({
  onAudio,
  enabled,
  onActive,
}: {
  onAudio: (blob: Blob) => void;
  enabled: boolean;
  onActive: (active: boolean) => void;
}) {
  const recording = useRef<MediaRecorder | null>(null);
  const live = useRef(false);
  const [state, set] = useState<'idle' | 'asking' | 'recording' | 'paused'>('idle');
  const [error, fail] = useState('');
  const [seconds, elapsed] = useState(0);
  const [level, meter] = useState<number[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const paused = state === 'paused';
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      const r = recording.current;
      if (r) {
        r.onstop = null;
        if (r.state !== 'inactive') r.stop();
        r.stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);
  useEffect(() => {
    const r = recording.current;
    if (!r || state !== 'recording') return;
    let ctx: AudioContext | undefined;
    let frame = 0;
    try {
      ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      ctx.createMediaStreamSource(r.stream).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      frame = window.setInterval(() => {
        analyser.getByteTimeDomainData(samples);
        const peak = samples.reduce((m, s) => Math.max(m, Math.abs(s - 128)), 0);
        meter((prev) => [...prev.slice(-42), Math.min(100, peak * 2)]);
      }, 95);
    } catch {
      /* A missing level meter must not stop recording. */
    }
    const timer = window.setInterval(() => elapsed((v) => v + 1), 1000);
    return () => {
      clearInterval(timer);
      clearInterval(frame);
      void ctx?.close().catch(() => {});
    };
  }, [state]);
  useEffect(() => {
    if (seconds >= 3599 && recording.current?.state === 'recording') recording.current.stop();
  }, [seconds]);
  async function start() {
    set('asking');
    fail('');
    onActive(true);
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!live.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) =>
        MediaRecorder.isTypeSupported(t),
      );
      const r = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      r.onerror = () => fail('ไมโครโฟนหยุดทำงาน ลองตรวจเสียงที่บันทึกไว้');
      r.onstop = () => {
        r.stream.getTracks().forEach((t) => t.stop());
        recording.current = null;
        if (!live.current) return;
        onActive(false);
        set('idle');
        if (chunks.length) onAudio(new Blob(chunks, { type: r.mimeType || chunks[0].type }));
        else fail('ไม่มีเสียงที่บันทึกได้ ลองอัดใหม่');
      };
      recording.current = r;
      elapsed(0);
      meter([]);
      r.start(1000);
      set('recording');
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      recording.current = null;
      set('idle');
      onActive(false);
      fail('เปิดไมโครโฟนไม่ได้ ตรวจสิทธิ์หรือลองเลือกไฟล์เสียง');
    }
  }
  const r = recording.current;
  return (
    <div className="note-record">
      {state === 'idle' ? (
        <>
          <div className="note-mic">
            <Mic size={31} />
          </div>
          <h3>จดด้วยเสียง</h3>
          {enabled ? (
            <>
              <p>
                แจ้งผู้ร่วมสนทนาก่อนอัดเสียง ระบบขององค์กรจะถอดเสียงหลังหยุดอัด รองรับไฟล์ยาวไม่เกิน 60 นาที
              </p>
              <button
                className="note-primary"
                onClick={() => void start()}
                disabled={!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined'}
              >
                <Mic size={19} />
                เริ่มอัดเสียง
              </button>
              <button onClick={() => input.current?.click()}>
                <AudioLines size={18} />
                เลือกไฟล์เสียง
              </button>
              <input
                hidden
                type="file"
                ref={input}
                accept={audioAccept}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) onAudio(f);
                }}
              />
            </>
          ) : (
            <p>ยังถอดเสียงไม่ได้ ตรวจโควตาหรือรอให้การบันทึกอื่นจบ แล้วลองใหม่</p>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      ) : state === 'asking' ? (
        <p>รออนุญาตไมโครโฟน</p>
      ) : (
        r && (
          <>
            <p role="status">{paused ? 'พักการบันทึก' : 'กำลังบันทึกเสียง'}</p>
            <strong>
              {[Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':')}
            </strong>
            <div className="note-level" aria-hidden="true">
              {[...Array(43 - level.length).fill(0), ...level].map((v, i) => (
                <i key={i} style={{ height: 4 + v * 0.55 }} />
              ))}
            </div>
            <div className="note-row">
              <button
                aria-label={paused ? 'อัดต่อ' : 'พักการบันทึก'}
                onClick={() => {
                  if (r.state === 'recording') {
                    r.pause();
                    set('paused');
                  } else if (r.state === 'paused') {
                    r.resume();
                    set('recording');
                  }
                }}
              >
                {paused ? <Play /> : <Pause />}
              </button>
              <button
                className="note-primary"
                onClick={() => {
                  if (r.state !== 'inactive') r.stop();
                }}
              >
                <Square size={15} fill="currentColor" />
                หยุดและถอดเสียง
              </button>
            </div>
          </>
        )
      )}
    </div>
  );
}
