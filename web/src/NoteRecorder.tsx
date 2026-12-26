import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, Mic, Minimize2, Pause, Play, RotateCcw, Square, Trash2 } from 'lucide-react';
import type { ConfirmAsk } from './components.tsx';
import { audioAccept } from './meeting-audio.ts';
import {
  clearVoiceDraft,
  elapsedRecordingSeconds,
  formatClock,
  loadVoiceDraft,
  saveVoiceDraft,
  shouldAutoStopRecording,
  type VoiceDraft,
} from './voice-draft-store.ts';

type WakeLockSentinelLike = {
  released?: boolean;
  release(): Promise<void>;
  addEventListener?(event: 'release', listener: () => void): void;
};

type NavigatorWithWakeLock = Navigator & {
  wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
};

export type RecorderStatus = { active: boolean; paused: boolean; seconds: number };

const CHECKPOINT_INTERVAL_MS = 3000;

export default function NoteRecorder({
  owner,
  onAudio,
  enabled,
  onActive,
  onStatus,
  onMinimize,
  confirm,
}: {
  /** The signed-in account; an unfinished recording is kept for this person only. */
  owner: string;
  onAudio: (blob: Blob) => void;
  enabled: boolean;
  onActive: (active: boolean) => void;
  onStatus?: (status: RecorderStatus) => void;
  onMinimize?: () => void;
  /** Asks inside the open notes sheet rather than in a browser dialog on top of it. */
  confirm: (question: ConfirmAsk) => Promise<boolean>;
}) {
  const recording = useRef<MediaRecorder | null>(null);
  const starting = useRef(false);
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef('');
  const startedAtRef = useRef(0);
  const pausedAtRef = useRef<number | null>(null);
  const pausedTotalMsRef = useRef(0);
  const lastCheckpointRef = useRef(0);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const live = useRef(false);
  const stateRef = useRef<'idle' | 'asking' | 'recording' | 'paused'>('idle');
  const interruptedRef = useRef(false);

  const [state, setState] = useState<'idle' | 'asking' | 'recording' | 'paused'>('idle');
  const [error, fail] = useState('');
  const [notice, setNotice] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [level, meter] = useState<number[]>([]);
  const [wakeLocked, setWakeLocked] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<VoiceDraft | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const paused = state === 'paused';

  stateRef.current = state;

  const set = (next: 'idle' | 'asking' | 'recording' | 'paused') => {
    stateRef.current = next;
    setState(next);
  };

  const releaseWakeLock = useCallback(async () => {
    const sentinel = wakeLockRef.current;
    wakeLockRef.current = null;
    setWakeLocked(false);
    if (sentinel && !sentinel.released) {
      await sentinel.release().catch(() => {});
    }
  }, []);

  const acquireWakeLock = useCallback(async () => {
    if (stateRef.current !== 'recording') return;
    const nav = navigator as NavigatorWithWakeLock;
    if (!nav.wakeLock || document.visibilityState !== 'visible') return;
    if (wakeLockRef.current && !wakeLockRef.current.released) return;
    try {
      const sentinel = await nav.wakeLock.request('screen');
      if (stateRef.current !== 'recording' || !live.current) {
        await sentinel.release().catch(() => {});
        return;
      }
      wakeLockRef.current = sentinel;
      setWakeLocked(true);
      sentinel.addEventListener?.('release', () => {
        if (wakeLockRef.current === sentinel) {
          wakeLockRef.current = null;
          if (live.current) setWakeLocked(false);
        }
      });
    } catch {
      if (live.current) setWakeLocked(false);
    }
  }, []);

  const persistCheckpoint = useCallback(async () => {
    if (!chunksRef.current.length) return;
    lastCheckpointRef.current = Date.now();
    await saveVoiceDraft(owner, {
      mimeType: mimeRef.current || chunksRef.current[0].type || 'audio/webm',
      chunks: [...chunksRef.current],
      startedAt: startedAtRef.current,
      durationSec: elapsedRecordingSeconds(
        startedAtRef.current,
        pausedTotalMsRef.current,
        pausedAtRef.current,
      ),
      updatedAt: Date.now(),
    });
  }, [owner]);

  const clearMediaSession = useCallback(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = 'none';
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.setActionHandler('play', null);
      navigator.mediaSession.setActionHandler('pause', null);
      navigator.mediaSession.setActionHandler('stop', null);
    } catch {
      /* Unsupported browser implementation. */
    }
  }, []);

  const pauseRecorder = useCallback(() => {
    const r = recording.current;
    if (!r || r.state !== 'recording') return;
    r.pause();
    pausedAtRef.current = Date.now();
    set('paused');
    void releaseWakeLock();
    void persistCheckpoint();
  }, [persistCheckpoint, releaseWakeLock]);

  const resumeRecorder = useCallback(() => {
    const r = recording.current;
    if (!r || r.state !== 'paused') return;
    if (pausedAtRef.current !== null) {
      pausedTotalMsRef.current += Math.max(0, Date.now() - pausedAtRef.current);
      pausedAtRef.current = null;
    }
    r.resume();
    set('recording');
    void acquireWakeLock();
  }, [acquireWakeLock]);

  const stopRecorder = useCallback(() => {
    const r = recording.current;
    if (!r || r.state === 'inactive') return;
    r.stop();
  }, []);

  // Load any leftover recording checkpoint from an unexpected reload or OS background kill.
  useEffect(() => {
    live.current = true;
    void loadVoiceDraft(owner).then((draft) => {
      if (live.current && draft && stateRef.current === 'idle') {
        setPendingDraft(draft);
      }
    });
    return () => {
      live.current = false;
      void releaseWakeLock();
      clearMediaSession();
      const r = recording.current;
      if (r) {
        if (chunksRef.current.length) void persistCheckpoint();
        r.onstop = null;
        if (r.state !== 'inactive') r.stop();
        r.stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [clearMediaSession, owner, persistCheckpoint, releaseWakeLock]);

  // Keep parent mini-bar status synced.
  useEffect(() => {
    onStatus?.({
      active: state === 'recording' || state === 'paused',
      paused: state === 'paused',
      seconds,
    });
  }, [onStatus, seconds, state]);

  // Sync Media Session API metadata and lock-screen / notification controls (helps Android Chrome background survival).
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (state !== 'recording' && state !== 'paused') {
      clearMediaSession();
      return;
    }
    try {
      if (typeof MediaMetadata !== 'undefined') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: state === 'paused' ? 'พักการบันทึกเสียง' : 'กำลังบันทึกเสียง',
          artist: 'STeP AI Note',
        });
      }
      navigator.mediaSession.playbackState = state === 'paused' ? 'paused' : 'playing';
      navigator.mediaSession.setActionHandler('pause', () => pauseRecorder());
      navigator.mediaSession.setActionHandler('play', () => resumeRecorder());
      navigator.mediaSession.setActionHandler('stop', () => stopRecorder());
    } catch {
      /* Browser may not allow certain MediaSession handlers. */
    }
  }, [clearMediaSession, pauseRecorder, resumeRecorder, state, stopRecorder]);

  // Re-acquire Wake Lock + snap wall-clock timer + checkpoint immediately on visibility / pagehide transitions.
  useEffect(() => {
    const syncElapsed = () => {
      if (stateRef.current !== 'recording' && stateRef.current !== 'paused') return;
      const nextSec = elapsedRecordingSeconds(
        startedAtRef.current,
        pausedTotalMsRef.current,
        pausedAtRef.current,
      );
      setSeconds(nextSec);
      if (shouldAutoStopRecording(nextSec) && recording.current?.state === 'recording') {
        recording.current.stop();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncElapsed();
        if (stateRef.current === 'recording') void acquireWakeLock();
      } else if (stateRef.current === 'recording' || stateRef.current === 'paused') {
        void persistCheckpoint();
      }
    };
    const onPageHide = () => {
      if (stateRef.current === 'recording' || stateRef.current === 'paused') {
        void persistCheckpoint();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [acquireWakeLock, persistCheckpoint]);

  // Level meter + wall-clock timer while recording.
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
        if (ctx && ctx.state === 'suspended' && document.visibilityState === 'visible') {
          void ctx.resume().catch(() => {});
        }
        analyser.getByteTimeDomainData(samples);
        const peak = samples.reduce((m, s) => Math.max(m, Math.abs(s - 128)), 0);
        meter((prev) => [...prev.slice(-42), Math.min(100, peak * 2)]);
      }, 95);
    } catch {
      /* A missing level meter must not stop recording. */
    }
    const timer = window.setInterval(() => {
      const nextSec = elapsedRecordingSeconds(
        startedAtRef.current,
        pausedTotalMsRef.current,
        pausedAtRef.current,
      );
      setSeconds(nextSec);
      if (shouldAutoStopRecording(nextSec) && recording.current?.state === 'recording') {
        recording.current.stop();
      }
    }, 500);
    return () => {
      clearInterval(timer);
      clearInterval(frame);
      void ctx?.close().catch(() => {});
    };
  }, [state]);

  async function start() {
    // A second tap can arrive before IndexedDB or the permission dialog finishes.
    if (starting.current || recording.current || !live.current) return;
    starting.current = true;
    try {
      await startRecording();
    } finally {
      starting.current = false;
    }
  }

  async function startRecording() {
    // Only one unfinished recording is kept; a new one replaces it, so ask first.
    const leftover = pendingDraft ?? (await loadVoiceDraft(owner));
    if (!live.current) return;
    if (
      leftover &&
      !(await confirm({
        question: 'เริ่มอัดใหม่จะทิ้งเสียงที่อัดค้างไว้ ต้องการอัดใหม่หรือไม่',
        action: 'อัดใหม่',
        danger: true,
      }))
    ) {
      setPendingDraft(leftover);
      return;
    }
    if (!live.current) return;
    set('asking');
    fail('');
    setNotice('');
    interruptedRef.current = false;
    onActive(true);
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!live.current || recording.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) =>
        MediaRecorder.isTypeSupported(t),
      );
      const r = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunksRef.current = [];
      mimeRef.current = r.mimeType || mimeType || '';
      startedAtRef.current = Date.now();
      pausedAtRef.current = null;
      pausedTotalMsRef.current = 0;
      lastCheckpointRef.current = Date.now();
      setPendingDraft(null);
      void clearVoiceDraft(owner);

      // If the mobile OS revokes the mic while backgrounded/locked, keep what was already captured.
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (recording.current === r && r.state !== 'inactive') {
            interruptedRef.current = true;
            r.stop();
          }
        });
      }

      r.ondataavailable = (e) => {
        if (!e.data.size) return;
        chunksRef.current.push(e.data);
        if (Date.now() - lastCheckpointRef.current >= CHECKPOINT_INTERVAL_MS) {
          void persistCheckpoint();
        }
      };
      r.onerror = () => {
        interruptedRef.current = true;
        void persistCheckpoint();
        fail('ไมโครโฟนหยุดทำงาน ระบบเก็บเสียงที่อัดไว้ให้แล้ว');
      };
      r.onstop = () => {
        const captured = chunksRef.current;
        const mime = r.mimeType || captured[0]?.type || mimeRef.current || 'audio/webm';
        const wasInterrupted = interruptedRef.current;
        r.stream.getTracks().forEach((t) => t.stop());
        recording.current = null;
        void releaseWakeLock();
        clearMediaSession();
        if (!live.current) {
          if (captured.length) void persistCheckpoint();
          return;
        }
        onActive(false);
        set('idle');
        if (captured.length) {
          const blob = new Blob(captured, { type: mime });
          if (wasInterrupted) {
            setNotice('ระบบมือถือหยุดไมโครโฟนระหว่างพักจอหรือสลับแอป — กำลังถอดเสียงส่วนที่อัดไว้แล้ว');
          }
          chunksRef.current = [];
          void clearVoiceDraft(owner);
          onAudio(blob);
        } else {
          void clearVoiceDraft(owner);
          fail('ไม่มีเสียงที่บันทึกได้ ลองอัดใหม่');
        }
      };
      recording.current = r;
      setSeconds(0);
      meter([]);
      r.start(1000);
      set('recording');
      void acquireWakeLock();
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      recording.current = null;
      void releaseWakeLock();
      clearMediaSession();
      set('idle');
      onActive(false);
      fail('เปิดไมโครโฟนไม่ได้ ตรวจสิทธิ์หรือลองเลือกไฟล์เสียง');
    }
  }

  function recoverDraft() {
    if (!pendingDraft) return;
    const blob = new Blob(pendingDraft.chunks, {
      type: pendingDraft.mimeType || pendingDraft.chunks[0]?.type || 'audio/webm',
    });
    setPendingDraft(null);
    void clearVoiceDraft(owner);
    onAudio(blob);
  }

  function discardDraft() {
    setPendingDraft(null);
    void clearVoiceDraft(owner);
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
          {pendingDraft && (
            <div className="note-recovery" role="region" aria-label="กู้คืนเสียงที่อัดค้างไว้">
              <strong>พบเสียงที่อัดค้างไว้ (~{formatClock(pendingDraft.durationSec)})</strong>
              <p className="small muted">
                จากครั้งก่อนที่หน้าจอดับหรือแอปถูกปิด สามารถกู้คืนเพื่อถอดเสียงต่อได้
              </p>
              <div className="note-row">
                <button type="button" className="note-primary" onClick={recoverDraft}>
                  <RotateCcw size={15} />
                  กู้คืนและถอดเสียง
                </button>
                <button type="button" onClick={discardDraft}>
                  <Trash2 size={15} />
                  ทิ้ง
                </button>
              </div>
            </div>
          )}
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
              <p className="note-bg-hint">
                หากต้องล็อกจอนานหรือสลับแอปบ่อย แนะนำอัดด้วยแอปอัดเสียงของเครื่องแล้วกด “เลือกไฟล์เสียง”
              </p>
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
          {notice && <p role="status">{notice}</p>}
          {error && <p role="alert">{error}</p>}
        </>
      ) : state === 'asking' ? (
        <p>รออนุญาตไมโครโฟน</p>
      ) : (
        r && (
          <>
            <p role="status">
              {paused ? 'พักการบันทึก' : 'กำลังบันทึกเสียง'}
              {!paused && wakeLocked && <span className="note-wakelock"> กันจอดับเปิดอยู่</span>}
            </p>
            <strong>{formatClock(seconds)}</strong>
            <div className="note-level" aria-hidden="true">
              {[...Array(43 - level.length).fill(0), ...level].map((v, i) => (
                <i key={i} style={{ height: 4 + v * 0.55 }} />
              ))}
            </div>
            <div className="note-row">
              <button
                aria-label={paused ? 'อัดต่อ' : 'พักการบันทึก'}
                onClick={() => {
                  if (r.state === 'recording') pauseRecorder();
                  else if (r.state === 'paused') resumeRecorder();
                }}
              >
                {paused ? <Play /> : <Pause />}
              </button>
              <button className="note-primary" onClick={stopRecorder}>
                <Square size={15} fill="currentColor" />
                หยุดและถอดเสียง
              </button>
            </div>
            {onMinimize && (
              <button type="button" className="note-minimize-btn" onClick={onMinimize}>
                <Minimize2 size={15} />
                ย่อไปใช้แชตต่อ (อัดเสียงค้างไว้)
              </button>
            )}
            <p className="note-bg-hint">
              {wakeLocked
                ? 'กันจอดับทำงานอยู่ หากสลับแอปแล้วระบบหยุดไมค์ เสียงที่อัดไว้จะถูกเก็บไว้ให้กู้คืนได้'
                : 'พยายามเปิดหน้าจอค้างไว้ระหว่างอัด ระบบสำรองเสียงไว้ในเครื่องอัตโนมัติทุก 3 วินาที'}
            </p>
          </>
        )
      )}
    </div>
  );
}
