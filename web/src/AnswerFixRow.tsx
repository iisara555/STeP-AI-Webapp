// 👎 on an answer opens this row right under it, in place of a dialog: a few common reasons, a short note, and
// "ตอบใหม่" to ask again with them. "ส่งความเห็น" only records the 👎 (and the lesson, when asked for). 👎 again,
// or Escape, closes it.
import { useState } from 'react';
import { Check } from './icons.tsx';

export const FIX_REASONS = ['ข้อมูลไม่ถูก', 'ไม่ตรงคำถาม', 'ยาวไป', 'ภาษาไม่ทางการ'] as const;

/** The reasons and note as one line for the AI ("ยาวไป, ภาษาไม่ทางการ: สรุปเป็นตาราง"). */
export const fixNoteText = (reasons: readonly string[], note: string) => {
  const picked = reasons.join(', ');
  const typed = note.trim();
  return picked && typed ? `${picked}: ${typed}` : picked || typed;
};

export type AnswerFix = { note: string; learn: boolean; redo: boolean };

export function AnswerFixRow({
  canLearn,
  canRedo,
  onSubmit,
  onReport,
  onClose,
}: {
  /** The note can be offered as a lasting lesson (waits for the person's approval on the lessons page). */
  canLearn: boolean;
  /** A new answer can be asked for now (no run going). */
  canRedo: boolean;
  onSubmit: (fix: AnswerFix) => void;
  onReport?: (note: string) => void;
  onClose: () => void;
}) {
  const [reasons, setReasons] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [learn, setLearn] = useState(false);
  const text = fixNoteText(reasons, note);
  const toggle = (reason: string) =>
    setReasons((list) => (list.includes(reason) ? list.filter((r) => r !== reason) : [...list, reason]));
  return (
    <form
      className="answer-fix-row"
      aria-label="คำตอบนี้ต้องแก้อะไร"
      onKeyDown={(event) => event.key === 'Escape' && onClose()}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({
          note: text,
          learn: canLearn && learn && note.trim().length >= 4,
          redo: canRedo && Boolean(text),
        });
      }}
    >
      <div className="answer-fix-reasons" role="group" aria-label="เหตุผล">
        {FIX_REASONS.map((reason) => (
          <button
            key={reason}
            type="button"
            className="answer-fix-chip"
            aria-pressed={reasons.includes(reason)}
            onClick={() => toggle(reason)}
          >
            {reasons.includes(reason) && <Check size={13} aria-hidden="true" />}
            {reason}
          </button>
        ))}
      </div>
      <input
        className="answer-fix-note"
        aria-label="บอกเพิ่ม"
        placeholder="บอกเพิ่ม เช่น สรุปเป็นตาราง"
        maxLength={1000}
        autoFocus
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      {canLearn && note.trim().length >= 4 && (
        <label className="answer-fix-learn">
          <input type="checkbox" checked={learn} onChange={(event) => setLearn(event.target.checked)} />
          <span>เสนอเป็นบทเรียนถาวร (รอฉันอนุมัติ)</span>
        </label>
      )}
      <div className="answer-fix-foot">
        {onReport && (
          <button type="button" className="quiet small answer-fix-report" onClick={() => onReport(text)}>
            แจ้งปัญหาแอป
          </button>
        )}
        {canRedo && text ? (
          <>
            <button
              type="button"
              className="small"
              onClick={() =>
                onSubmit({ note: text, learn: canLearn && learn && note.trim().length >= 4, redo: false })
              }
            >
              ส่งความเห็น
            </button>
            <button type="submit" className="primary small">
              ตอบใหม่
            </button>
          </>
        ) : (
          <button type="submit" className="primary small">
            ส่งความเห็น
          </button>
        )}
      </div>
    </form>
  );
}
