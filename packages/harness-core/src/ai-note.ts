import { z } from 'zod';

// Private notes are independent of conversation instructions and shared Workspace documents.
export const NOTE_CHARS = 60000;
export const NOTE_BYTES = 10 * 1024 * 1024;
export const noteMode = z.enum(['minutes', 'study', 'email']);
export const noteSource = z.enum(['text', 'voice', 'image', 'pdf', 'youtube']);
const task = z.object({
  name: z.string().trim().min(1).max(400),
  owner: z.string().trim().max(120),
  due: z.string().trim().max(100),
});
export const noteAnalysis = z.object({
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(12000),
  tasks: z.array(task).max(60),
});
export const noteBody = z
  .object({
    title: noteAnalysis.shape.title,
    source: noteSource,
    video: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{11}$/)
      .optional(),
    original: z.string().trim().min(1).max(NOTE_CHARS),
    mode: noteMode,
    summary: z.string().trim().max(12000),
    summaryStale: z.boolean().optional(),
    tasks: z.array(task.extend({ done: z.boolean(), key: z.uuid().optional() })).max(60),
  })
  .strict();
export const savedNote = noteBody.extend({
  id: z.uuid(),
  revision: z.number().int().positive(),
  updated: z.string(),
});
export type NoteBody = z.infer<typeof noteBody>;
export type SavedNote = z.infer<typeof savedNote>;
export type NoteAnalysis = z.infer<typeof noteAnalysis>;
export type NoteCard = Pick<SavedNote, 'id' | 'title' | 'updated' | 'source' | 'revision' | 'mode'> & {
  excerpt: string;
};
export type NoteChecklist = Pick<SavedNote, 'id' | 'title' | 'revision' | 'tasks'>;
export type TaskExportState = 'confirmed' | 'pending' | 'uncertain' | 'failed';
export type NoteTaskPreview = {
  token: string;
  email: string;
  lists: { id: string; title: string }[];
  items: { key: string; title: string; text: string; state?: TaskExportState }[];
};
export function youtubeId(value: string) {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return;
    const parts = url.pathname.split('/');
    const id =
      url.hostname === 'youtu.be'
        ? parts[1]
        : ['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)
          ? url.pathname === '/watch'
            ? url.searchParams.get('v')
            : ['shorts', 'live', 'embed'].includes(parts[1])
              ? parts[2]
              : null
          : null;
    if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
  } catch {
    /* The user can paste a public video URL instead. */
  }
}

// Keep timestamps and names. Never strip syllables from words such as อ่าน and อ่าง.
export function cleanSpeech(value: string) {
  return (
    value
      .replace(/(^|[\s,])(?:เอ่อ+|อ่า+|อืม+|เอิ่ม+|uh+|um+)(?=$|[\s,.!?])/giu, '$1')
      // Thai ASR often joins a hesitation to the next word. Limit this to clear sentence starts.
      .replace(/(^|[\s,])(?:เอ่อ+|อ่า+|อืม+|เอิ่ม+)(?=วันนี้|เราจะ|ขอให้|ช่วย|ครับ|ค่ะ|ผมจะ|เดี๋ยว)/gu, '$1')
      .replace(/[ \t]+/g, ' ')
      .replace(/^ +| +$/gm, '')
      .trim()
  );
}
