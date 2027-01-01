// Chats moved from STeP Desktop ("ย้ายไปใช้บนเว็บ" there saves one file; the web sends its chats here in batches).
// Only what a person reads in a chat comes over: its messages, notes and current draft. Runs, approvals, AI connections,
// attached files and pictures stay on the computer.
import { z } from 'zod';
import { documentTool } from '../../../harness/desktop/src/document-tools.ts';
import type { Session } from '../../../harness/desktop/src/types.ts';
import { privacySafeText } from '../../../harness/src/modules/privacy/index.js';
import { keepChatNotes } from './chat-notebook.ts';
import { DOCUMENT_TOOLS } from './contract.ts';

export const IMPORT_CHATS_MAX = 20;
const Text = z.string().max(400_000);
const At = z.iso.datetime();

const ImportedChat = z
  .object({
    /** Desktop's own id, kept, so the same chat is never brought over twice. */
    id: z.uuid(),
    title: z.string().max(300).default(''),
    pinned: z.boolean().optional(),
    updatedAt: At.optional(),
    messages: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          text: Text,
          at: At.optional(),
          feedback: z.enum(['good', 'fix']).optional(),
        }),
      )
      .max(5000),
    /** The chat's own notes (สมุดงาน). */
    notes: z.array(z.string().max(2000)).max(20).optional(),
    draft: z
      .object({
        text: Text,
        documentTool: z.enum(DOCUMENT_TOOLS).optional().catch(undefined),
        documentVariant: z.string().max(60).optional(),
      })
      .optional(),
  })
  .refine((chat) => chat.messages.length > 0 || Boolean(chat.draft?.text.trim()));
export type ImportedChat = z.infer<typeof ImportedChat>;

export const ImportConversations = z.object({
  chats: z.array(ImportedChat).min(1).max(IMPORT_CHATS_MAX),
});
export type ImportConversations = z.infer<typeof ImportConversations>;
export type ImportCounts = { imported: number; skipped: number };

/** A form kind this web's drafting tools do not have is left out, so the draft still opens in its tool. */
function knownVariant(tool: string | undefined, variant: string | undefined) {
  return documentTool(tool)?.variants.some((v) => v.id === variant) ? variant : undefined;
}

/**
 * The chat as the engine keeps one. Messages pass the privacy gate as every message does on its way in; the draft is
 * the person's own document, kept as they wrote it, as saving a draft does.
 */
export function importedSession(
  chat: ImportedChat,
  privacy: (text: string) => unknown,
  now: string,
): Session {
  const at = chat.updatedAt ?? now;
  const messages = chat.messages.map((m) => ({
    role: m.role,
    text: privacySafeText(privacy(m.text)),
    at: m.at ?? at,
    ...(m.role === 'assistant' && m.feedback ? { feedback: m.feedback } : {}),
  }));
  const draft = chat.draft?.text ?? '';
  const tool = draft.trim() ? chat.draft?.documentTool : undefined;
  const variant = knownVariant(tool, chat.draft?.documentVariant);
  const session: Session = {
    id: chat.id,
    title: chat.title.trim().slice(0, 120) || 'แชตจาก Desktop',
    project: '',
    team: 'cc',
    connectionId: 'central',
    messages,
    draft,
    revision: draft.trim() ? 1 : 0,
    versions: [],
    proposals: [],
    originalQuery: messages.find((m) => m.role === 'user')?.text ?? '',
    answers: [],
    clarification: false,
    status: 'idle',
    updatedAt: at,
    sources: [],
    ...(chat.pinned ? { pinned: true } : {}),
    ...(tool ? { documentTool: tool } : {}),
    ...(variant ? { documentVariant: variant } : {}),
  };
  const notes = chat.notes?.map((note) => privacySafeText(privacy(note))) ?? [];
  return notes.length ? keepChatNotes(session, notes, at) : session;
}
