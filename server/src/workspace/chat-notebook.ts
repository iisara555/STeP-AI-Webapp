import type { Session } from '../../../harness/desktop/src/types.ts';
import type { ChatNotebook } from './contract.ts';

/** As Desktop (src/chat-notes.tsx): at most 20 notes per chat, each up to 500 characters. */
export const CHAT_NOTE_CHARS = 500;

/**
 * Keeps the employee's notes for one chat as Desktop's chatNotesSave does (electron/main.ts): trimmed, cut to 500
 * characters, empty and repeated notes dropped, and a note already kept keeps its time.
 */
export function keepChatNotes(session: Session, notes: string[], now = new Date().toISOString()) {
  const texts = [...new Set(notes.map((n) => n.trim().slice(0, CHAT_NOTE_CHARS)).filter(Boolean))];
  session.chatNotes = texts.map((text) => ({
    text,
    at: session.chatNotes?.find((n) => n.text === text)?.at || now,
  }));
  return session;
}

/** The chat's notes and the STeP documents its answers drew on, oldest first, each once. */
export function chatNotebook(session: Session): ChatNotebook {
  return {
    notes: session.chatNotes ?? [],
    documents: [...new Set(session.messages.flatMap((m) => m.docSources ?? []))],
  };
}
