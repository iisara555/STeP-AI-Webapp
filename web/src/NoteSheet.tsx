import { lazy, Suspense, useEffect, useState } from 'react';
import { Skeleton } from './components.tsx';
import type { Host } from './host.ts';
import type { RecorderStatus } from './NoteRecorder.tsx';
import { formatClock } from './voice-draft-store.ts';
import './mobile-notes.css';

const MobileNotes = lazy(() => import('./MobileNotes.tsx'));

export type NoteSheetView = 'open' | 'minimized';

/**
 * AI Note with its minimized recording bar. The app renders it beside the pages, not inside Chat, so a recording goes
 * on while the person looks at another page.
 */
export function NoteSheet({
  host,
  owner,
  view,
  onView,
  micBusy,
  overComposer,
}: {
  host: Host;
  owner: string;
  view: NoteSheetView;
  onView: (view: NoteSheetView | null) => void;
  /** The chat is recording a meeting or dictating; one microphone at a time. */
  micBusy: boolean;
  /** Chat has its message box and menu at the bottom; the bar sits above them there. */
  overComposer: boolean;
}) {
  const [meeting, setMeeting] = useState<{ available: boolean; minutesLeft: number } | null>(null);
  const [recorder, setRecorder] = useState<RecorderStatus>({ active: false, paused: false, seconds: 0 });
  useEffect(() => {
    let current = true;
    void host.call<{ available: boolean; minutesLeft: number }>('meeting.status').then(
      (status) => {
        if (current) setMeeting(status);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [host]);
  // A recording that ends while minimized (60 minutes, or the phone took the microphone) shows its result.
  useEffect(() => {
    if (view === 'minimized' && !recorder.active) onView('open');
  }, [onView, recorder.active, view]);
  return (
    <>
      <Suspense fallback={<Skeleton />}>
        <MobileNotes
          host={host}
          owner={owner}
          audioEnabled={!!meeting?.available && meeting.minutesLeft > 0 && !micBusy}
          minimized={view === 'minimized'}
          onMinimize={() => onView('minimized')}
          onRecordingStatus={setRecorder}
          onClose={() => onView(null)}
        />
      </Suspense>
      {view === 'minimized' && recorder.active && (
        <div
          className={overComposer ? 'note-mini-bar over-composer' : 'note-mini-bar'}
          role="status"
          aria-live="polite"
        >
          <span className={recorder.paused ? 'note-mini-dot paused' : 'note-mini-dot'} aria-hidden="true" />
          <span className="note-mini-label">
            {recorder.paused ? 'พักการบันทึกเสียง' : 'กำลังบันทึกเสียง'} {formatClock(recorder.seconds)}
          </span>
          <button type="button" className="note-mini-open" onClick={() => onView('open')}>
            เปิดกลับ
          </button>
        </div>
      )}
    </>
  );
}
