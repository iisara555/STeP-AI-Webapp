import type { Conversation, Memory } from '@step/harness-core/contracts';
import { priorities } from './assistant-priorities.ts';
type Scope = { tenant: string; user: string; workspace: string | null };
export function ownTasks(sessions: Conversation[], scope: Scope): WorkItem[] {
  return sessions
    .filter(
      (s) =>
        s.owner_id === scope.user &&
        s.tenant_id === scope.tenant &&
        s.visibility === 'private' &&
        s.workspace_id === scope.workspace,
    )
    .map((s) => ({ id: s.id, title: s.title, status: s.status, pinned: s.pinned, hasDraft: s.has_draft }));
}
export function ownNotes(entries: Memory[], scope: Scope): Note[] {
  return entries
    .filter(
      (n) =>
        n.confirmed &&
        n.owner_id === scope.user &&
        n.tenant_id === scope.tenant &&
        n.visibility === 'private' &&
        (!n.workspace_id || n.workspace_id === scope.workspace),
    )
    .map((n) => ({
      title: n.title,
      body: n.body,
      preference: n.kind === 'preference' || n.kind === 'feedback',
      expires: n.expires_at === null ? undefined : Date.parse(n.expires_at),
    }));
}

export type WorkItem = { id: string; title: string; status?: string; pinned?: boolean; hasDraft?: boolean };
export type Note = { title: string; body: string; preference: boolean; expires?: number };
type Mail = { subject: string; snippet: string; from: string };
type Brief = Parameters<typeof priorities>[0];

const email = /เมล|\b(?:e-?mail|gmail|reply)\b/i;
const topicWords =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('th', { granularity: 'word' }) : null;
const common = new Set(
  'งาน ร่าง อีเมล อีเมล์ เมล เมล์ ตอบ ตอบกลับ ส่ง เขียน สรุป เรื่อง ขอ อนุมัติ จัดทำ จัด ส่งให้ ช่วย ตรวจ เอกสาร รายงาน ประชุม โครงการ แผน ที่ และ ของ สำหรับ ด้วย กรุณา วันนี้ แจ้ง ฉบับ ใหม่ การ จาก เกี่ยว ข้อมูล เตรียม แล้ว ต้อง the this and for please send email mail reply re draft approval report meeting project update'.split(
    ' ',
  ),
);
function words(text: string) {
  const value = text
    .slice(0, 500)
    .normalize('NFC')
    .toLowerCase()
    .replace(/https?:\/\/\S+|\S+@\S+/g, ' ');
  const result = new Set<string>();
  for (const { segment, isWordLike } of topicWords?.segment(value) ?? [])
    if (isWordLike && segment.length >= 2 && !common.has(segment) && !/^\d+$/.test(segment))
      result.add(segment);
  for (const code of value.match(/\b[a-z]{2,}[-_]?\d{2,}\b/g) ?? []) result.add(code);
  return result;
}
function overlap(keys: Set<string>, other: Set<string>) {
  const commonWords = [...keys].filter((k) => other.has(k));
  // A project code can stand on its own. A shared action like "reply" cannot.
  if (commonWords.some((k) => /^[a-z]{2,}[-_]?\d{2,}$/.test(k))) return 8;
  return commonWords.length >= 2 && commonWords.join('').length >= 6 ? commonWords.length : 0;
}
function sameSubject(title: string, subject: string, meaningful: boolean) {
  const normalize = (s: string) =>
    s
      .replace(/^(?:re|fw|fwd):\s*/i, '')
      .trim()
      .toLowerCase();
  const name = normalize(subject);
  return name.length >= 10 && normalize(title).includes(name) && meaningful;
}
function best<T>(items: T[], score: (item: T) => number) {
  let best: T | undefined,
    high = 0;
  for (const item of items) {
    const n = score(item);
    if (n > high) {
      best = item;
      high = n;
    }
  }
  return best;
}

export function preferredFormat(note?: Note) {
  if (!note?.preference || /ไม่|ห้าม|งด|หลีกเลี่ยง|\b(?:no|not|avoid|never|don't)\b/i.test(note.body)) return;
  if (/เป็นข้อ|ทีละข้อ|bullet/i.test(note.body)) return 'bullets';
  if (/ตาราง|\btable\b/i.test(note.body)) return 'table';
  if (/กระชับ|สั้น|concise|briefly/i.test(note.body)) return 'brief';
}
function mailAction(text: string, from: string) {
  if (/no-?reply|mailer-daemon|notifications?@/i.test(from)) return 'notification';
  if (/แนบ|ไฟล์|เอกสาร|attachment|attached/i.test(text)) return 'attachment';
  if (/นัด|ประชุม|meeting|calendar/i.test(text)) return 'meeting';
  if (/อนุมัติ|approval/i.test(text)) return 'approval';
  if (/ภายใน|กำหนด|deadline|due by/i.test(text)) return 'deadline';
  return 'reply';
}

// Local matching only. Do not request full email bodies, open conversations or move notes into drafts.
type Advice = {
  task: WorkItem;
  mail?: Mail;
  note?: Note;
  action?: ReturnType<typeof mailAction>;
  rank: number;
};
export function recommendWork(tasks: WorkItem[], notes: Note[], brief: Brief | null, now: number): Advice[] {
  const rows = brief ? priorities(brief, now) : [];
  const mails = rows.flatMap((r) =>
    r.source === 'gmail'
      ? [{ mail: r.mail, subject: words(r.mail.subject), snippet: words(r.mail.snippet) }]
      : [],
  );
  const memories = notes
    .filter((n) => n.expires === undefined || n.expires > now)
    .slice(0, 80)
    .map((note) => ({ note, keys: words(note.title + ' ' + note.body) }));
  const memoryFor = (title: string, isMail: boolean) => {
    const keys = words(title);
    return best(
      memories,
      (m) =>
        overlap(keys, m.keys) ||
        (isMail && m.note.preference && email.test(m.note.title + ' ' + m.note.body) ? 1 : 0),
    )?.note;
  };
  const work = tasks
    .filter(
      (t) =>
        t.title.trim() &&
        !['completed', 'done', 'cancelled', 'running', 'queued', 'archived'].includes(t.status || ''),
    )
    .slice(0, 40)
    .map<Advice>((task) => {
      const keys = words(task.title);
      const linked = best(
        mails,
        (m) =>
          (sameSubject(task.title, m.mail.subject, m.subject.size > 0) ? 20 : 0) +
          overlap(keys, m.subject) * 2 +
          overlap(keys, m.snippet),
      );
      const mail: Mail | undefined = linked?.mail;
      const isMail = Boolean(mail) || email.test(task.title);
      const note = memoryFor(task.title, isMail);
      const waiting = task.status === 'waiting' || task.status === 'approval';
      const review = task.status === 'review' || task.hasDraft;
      const stopped = ['error', 'interrupted', 'paused'].includes(task.status || '');
      const rank =
        (waiting ? 10 : review ? 5 : stopped ? 4 : task.pinned ? 2 : 0) +
        (mail ? 9 : 0) +
        (note ? 3 : 0) +
        (isMail ? 1 : 0);
      const action = isMail
        ? mailAction(mail ? mail.subject + ' ' + mail.snippet : task.title, mail?.from || '')
        : undefined;
      return { task, mail, note, action, rank };
    })
    .filter((row) => row.rank > 0)
    .sort((a, b) => b.rank - a.rank);
  if (work.length) return work.slice(0, 3);
  // Without an open task, an upcoming item can still benefit from an applicable saved preference.
  for (const row of rows) {
    const title =
      row.source === 'gmail' ? row.mail.subject : row.source === 'tasks' ? row.task.title : row.meeting.title;
    const note = memoryFor(title, row.source === 'gmail');
    if (note) return [{ task: { id: '', title }, note, rank: 0 }];
  }
  return [];
}
