import { NotebookPen, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ChatNotebook } from './host.ts';

const MAX_CHAT_NOTES = 20;
const CHAT_NOTE_CHARS = 500;

/**
 * The chat's notebook (สมุดงาน), as Desktop's src/chat-notes.tsx: what the employee wants the AI to keep to for the
 * whole chat, sent with every turn and never summarized away, and the STeP documents its answers used.
 */
export function ChatNotes({
  notebook,
  disabled,
  save,
}: {
  notebook: ChatNotebook;
  disabled?: boolean;
  save: (notes: string[]) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Escape closes the panel wherever focus is (a disabled button drops focus to the page after a note is added).
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [open]);
  const { notes, documents } = notebook;
  const write = async (next: string[]) => {
    setBusy(true);
    setError('');
    try {
      await save(next);
      return true;
    } catch {
      setError('บันทึกไม่สำเร็จ ลองอีกครั้ง');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    const text = draft.trim();
    if (!text || notes.length >= MAX_CHAT_NOTES) return;
    if (await write([...notes.map((n) => n.text), text])) setDraft('');
  };
  return (
    <span className="chat-notes">
      <button
        type="button"
        className="chat-notes-toggle"
        aria-expanded={open}
        title="สิ่งที่ AI ต้องยึดตลอดแชตนี้ และเอกสารที่ใช้"
        onClick={() => setOpen(!open)}
      >
        <NotebookPen size={14} aria-hidden="true" />
        สมุดงาน
        {notes.length > 0 && <span className="chat-notes-count">{notes.length}</span>}
      </button>
      {open && (
        <>
          <div className="menu-backdrop" onClick={() => setOpen(false)} />
          <section className="chat-notes-panel" role="dialog" aria-label="สมุดงานของแชตนี้">
            <p className="chat-notes-hint">AI เห็นบันทึกนี้ทุกครั้งที่ตอบในแชตนี้ แม้แชตยาวจนต้องย่อ</p>
            {notes.length > 0 && (
              <ul className="chat-notes-list">
                {notes.map((note) => (
                  <li key={note.text}>
                    <span>{note.text}</span>
                    <button
                      type="button"
                      className="icon quiet"
                      aria-label="ลบบันทึก"
                      disabled={busy || disabled}
                      onClick={() => void write(notes.filter((n) => n !== note).map((n) => n.text))}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {notes.length < MAX_CHAT_NOTES && (
              <div className="chat-notes-add">
                <textarea
                  autoFocus
                  rows={2}
                  maxLength={CHAT_NOTE_CHARS}
                  value={draft}
                  placeholder="เช่น งบไม่เกิน 18,450 บาท ห้ามใช้คำว่า ด่วนที่สุด"
                  aria-label="บันทึกใหม่"
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void add();
                    }
                  }}
                />
                <button type="button" disabled={busy || disabled || !draft.trim()} onClick={() => void add()}>
                  เพิ่ม
                </button>
              </div>
            )}
            {error && (
              <p className="chat-notes-error" role="alert">
                {error}
              </p>
            )}
            {documents.length > 0 && (
              <div className="chat-notes-documents">
                <h3>เอกสาร STeP ที่ใช้ในแชตนี้</h3>
                <ul>
                  {documents.map((title) => (
                    <li key={title}>{title}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </>
      )}
    </span>
  );
}
