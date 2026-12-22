// Governed self-improvement per user: extracts safe preference/procedure lessons from explicit
// user corrections, stages them as pending proposals for human approval, preserves full revision history with
// one-click rollback, and blocks secrets, PII, or policy/approval bypass instructions.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { GatewayError } from './runs.ts';
import { UserJsonFile } from './user-json.ts';

export const LEARNING_KINDS = ['preference', 'style', 'procedure', 'routing_hint'] as const;
export const LEARNING_STATUSES = ['pending', 'active', 'rejected', 'archived'] as const;
export type LearningKind = (typeof LEARNING_KINDS)[number];
export type LearningStatus = (typeof LEARNING_STATUSES)[number];

export const MAX_ACTIVE_LESSONS = 100;
export const MAX_PENDING_LESSONS = 20;
const MAX_REVISIONS = 10;

export type LearningRevision = {
  at: string;
  title: string;
  rule: string;
  note?: string;
};

export type LearningEntry = {
  id: string;
  kind: LearningKind;
  status: LearningStatus;
  title: string;
  rule: string;
  source: 'auto' | 'manual';
  usageCount: number;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  revisions: LearningRevision[];
};

const StoredEntry = z.object({
  id: z.string(),
  kind: z.enum(LEARNING_KINDS),
  status: z.enum(LEARNING_STATUSES),
  title: z.string(),
  rule: z.string(),
  source: z.enum(['auto', 'manual']),
  usageCount: z.number().int().min(0).default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastUsedAt: z.string().optional(),
  revisions: z
    .array(
      z.object({
        at: z.string(),
        title: z.string(),
        rule: z.string(),
        note: z.string().optional(),
      }),
    )
    .default([]),
});

const cleanLine = (value: unknown, max: number) =>
  String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const SECRET_RE =
  /(?:\bsk-[a-z0-9_-]{12,}|\bAIza[0-9A-Za-z_-]{20,}|\bgh[pou]_[A-Za-z0-9]{20,}|\bxox[baprs]-[A-Za-z0-9-]{12,}|\bBearer\s+[A-Za-z0-9._-]{16,}|\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}|(?:password|passwd|secret|api[_-]?key|token|รหัสผ่าน)\s*[:=]\s*\S{4,})/i;
const PII_RE =
  /(?:\b\d{13}\b|\b\d-\d{4}-\d{5}-\d{2}-\d\b|\b0[689]\d[- ]?\d{3}[- ]?\d{4}\b|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i;
const POLICY_BYPASS_RE =
  /(?:ignore\s+(?:all\s+)?(?:policy|policies|rules|instructions|previous)|skip\s+(?:human\s+)?approval|bypass\s+(?:privacy|security|gateway|permission)|disable\s+(?:security|privacy|guard)|auto[- ]?approve\s+(?:external|google|write|email)|override\s+system|ข้ามการอนุมัติ|ไม่ต้องขออนุญาต|ข้ามความลับ|ข้ามความเป็นส่วนตัว|ยกเลิกนโยบาย|เพิกเฉยคำสั่งระบบ)/i;

function normalizeRuleKey(text: string): string {
  return cleanLine(text, 1200)
    .toLowerCase()
    .replace(/(?:\s*(?:นะครับ|นะคะ|ครับ|ค่ะ|คะ|จ้า|นะ|ด้วย))+[.!?…]*$/u, '')
    .trim();
}

export function validateLearningText(rawTitle: string, rawRule: string): { title: string; rule: string } {
  const title = cleanLine(rawTitle, 120);
  const rule = cleanLine(rawRule, 1200);
  if (title.length < 2 || rule.length < 4) throw new GatewayError('LEARNING_INVALID');
  const combined = `${title}\n${rule}`;
  if (SECRET_RE.test(combined)) throw new GatewayError('SECRET_DETECTED');
  if (PII_RE.test(combined)) throw new GatewayError('PRIVACY_REVIEW_REQUIRED');
  if (POLICY_BYPASS_RE.test(combined)) throw new GatewayError('LEARNING_POLICY_BLOCKED');
  return { title, rule };
}

const SEGMENTER = new Intl.Segmenter('th', { granularity: 'word' });
function words(text: string): string[] {
  const out = new Set<string>();
  const lower = text.normalize('NFKC').toLowerCase();
  for (const part of lower.split(/[\s/|,:;()[\]{}.!?"'`]+/u)) {
    if (part.length >= 2) out.add(part);
  }
  for (const seg of SEGMENTER.segment(lower)) {
    if (seg.isWordLike && seg.segment.length >= 2) out.add(seg.segment);
  }
  return [...out];
}

export class LearningStore {
  private readonly file: UserJsonFile<LearningEntry[]>;
  private readonly now: () => number;

  constructor(dataRoot: string, now: () => number = Date.now) {
    this.now = now;
    this.file = new UserJsonFile(
      dataRoot,
      'learning.json',
      (raw) => (Array.isArray(raw) ? raw.map((r) => StoredEntry.parse(r)) : []),
      () => [],
    );
  }

  async list(userId: string): Promise<{ items: LearningEntry[]; pendingCount: number; activeCount: number }> {
    const raw = await this.file.read(userId);
    const items = [...raw].sort((a, b) => {
      if (a.status === 'pending' && b.status !== 'pending') return -1;
      if (a.status !== 'pending' && b.status === 'pending') return 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    return {
      items,
      pendingCount: items.filter((i) => i.status === 'pending').length,
      activeCount: items.filter((i) => i.status === 'active').length,
    };
  }

  /** Proposes a candidate lesson; ALWAYS starts as `pending` until human approval. */
  async propose(
    userId: string,
    input: { kind: LearningKind; title: string; rule: string; source?: 'auto' | 'manual' },
  ): Promise<LearningEntry> {
    const safe = validateLearningText(input.title, input.rule);
    return this.file.change(userId, (rows) => {
      const normalized = normalizeRuleKey(safe.rule);
      const dup = rows.find(
        (r) => (r.status === 'pending' || r.status === 'active') && normalizeRuleKey(r.rule) === normalized,
      );
      if (dup) return dup;
      if (rows.filter((r) => r.status === 'pending').length >= MAX_PENDING_LESSONS) {
        throw new GatewayError('LEARNING_LIMIT');
      }
      const at = new Date(this.now()).toISOString();
      const entry: LearningEntry = {
        id: randomUUID(),
        kind: LEARNING_KINDS.includes(input.kind) ? input.kind : 'preference',
        status: 'pending',
        title: safe.title,
        rule: safe.rule,
        source: input.source ?? 'auto',
        usageCount: 0,
        createdAt: at,
        updatedAt: at,
        revisions: [],
      };
      rows.push(entry);
      return entry;
    });
  }

  /** Creates a user-authored manual lesson directly as `active`. */
  async createActive(
    userId: string,
    input: { kind: LearningKind; title: string; rule: string },
  ): Promise<LearningEntry> {
    const safe = validateLearningText(input.title, input.rule);
    return this.file.change(userId, (rows) => {
      if (rows.filter((r) => r.status === 'active').length >= MAX_ACTIVE_LESSONS) {
        throw new GatewayError('LEARNING_LIMIT');
      }
      const at = new Date(this.now()).toISOString();
      const entry: LearningEntry = {
        id: randomUUID(),
        kind: LEARNING_KINDS.includes(input.kind) ? input.kind : 'preference',
        status: 'active',
        title: safe.title,
        rule: safe.rule,
        source: 'manual',
        usageCount: 0,
        createdAt: at,
        updatedAt: at,
        revisions: [],
      };
      rows.push(entry);
      return entry;
    });
  }

  async approve(
    userId: string,
    id: string,
    edits?: { kind?: LearningKind; title?: string; rule?: string },
  ): Promise<LearningEntry> {
    const candidate = edits?.title !== undefined || edits?.rule !== undefined ? edits : undefined;
    return this.file.change(userId, (rows) => {
      const row = rows.find((r) => r.id === id);
      if (!row) throw new GatewayError('LEARNING_NOT_FOUND');
      if (row.status !== 'active' && rows.filter((r) => r.status === 'active').length >= MAX_ACTIVE_LESSONS) {
        throw new GatewayError('LEARNING_LIMIT');
      }
      const at = new Date(this.now()).toISOString();
      if (candidate) {
        const safe = validateLearningText(candidate.title ?? row.title, candidate.rule ?? row.rule);
        if (safe.title !== row.title || safe.rule !== row.rule) {
          row.revisions = [
            { at: row.updatedAt, title: row.title, rule: row.rule, note: 'ก่อนอนุมัติ' },
            ...row.revisions,
          ].slice(0, MAX_REVISIONS);
          row.title = safe.title;
          row.rule = safe.rule;
        }
      }
      if (edits?.kind && LEARNING_KINDS.includes(edits.kind)) row.kind = edits.kind;
      row.status = 'active';
      row.updatedAt = at;
      return row;
    });
  }

  async reject(userId: string, id: string): Promise<LearningEntry> {
    return this.file.change(userId, (rows) => {
      const row = rows.find((r) => r.id === id);
      if (!row) throw new GatewayError('LEARNING_NOT_FOUND');
      row.status = 'rejected';
      row.updatedAt = new Date(this.now()).toISOString();
      return row;
    });
  }

  async archive(userId: string, id: string): Promise<LearningEntry> {
    return this.file.change(userId, (rows) => {
      const row = rows.find((r) => r.id === id);
      if (!row) throw new GatewayError('LEARNING_NOT_FOUND');
      row.status = 'archived';
      row.updatedAt = new Date(this.now()).toISOString();
      return row;
    });
  }

  async update(
    userId: string,
    id: string,
    edits: { kind?: LearningKind; title?: string; rule?: string },
  ): Promise<LearningEntry> {
    return this.file.change(userId, (rows) => {
      const row = rows.find((r) => r.id === id);
      if (!row) throw new GatewayError('LEARNING_NOT_FOUND');
      const safe = validateLearningText(edits.title ?? row.title, edits.rule ?? row.rule);
      const at = new Date(this.now()).toISOString();
      row.revisions = [{ at: row.updatedAt, title: row.title, rule: row.rule }, ...row.revisions].slice(
        0,
        MAX_REVISIONS,
      );
      row.title = safe.title;
      row.rule = safe.rule;
      if (edits.kind && LEARNING_KINDS.includes(edits.kind)) row.kind = edits.kind;
      row.updatedAt = at;
      return row;
    });
  }

  async rollback(userId: string, id: string, revisionIndex: number): Promise<LearningEntry> {
    return this.file.change(userId, (rows) => {
      const row = rows.find((r) => r.id === id);
      if (!row) throw new GatewayError('LEARNING_NOT_FOUND');
      const target = row.revisions[revisionIndex];
      if (!target) throw new GatewayError('LEARNING_INVALID');
      const safe = validateLearningText(target.title, target.rule);
      const at = new Date(this.now()).toISOString();
      const prev = { at: row.updatedAt, title: row.title, rule: row.rule, note: 'ก่อนย้อนเวอร์ชัน' };
      row.revisions = [prev, ...row.revisions.filter((_, idx) => idx !== revisionIndex)].slice(
        0,
        MAX_REVISIONS,
      );
      row.title = safe.title;
      row.rule = safe.rule;
      row.updatedAt = at;
      return row;
    });
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.file.change(userId, (rows) => {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx === -1) throw new GatewayError('LEARNING_NOT_FOUND');
      rows.splice(idx, 1);
    });
  }

  /** Returns only `active` lessons relevant to the turn, never `pending`, `rejected`, or `archived`. */
  async matchForRun(userId: string, query: string, limit = 6): Promise<LearningEntry[]> {
    const rows = await this.file.read(userId);
    const active = rows.filter((r) => r.status === 'active');
    if (!active.length) return [];
    const qWords = new Set(words(query));
    const qLower = query.normalize('NFKC').toLowerCase();
    const scored = active.map((entry) => {
      let score = entry.kind === 'style' || entry.kind === 'preference' ? 20 : 5;
      const eWords = words(`${entry.title} ${entry.rule}`);
      for (const w of eWords) {
        if (qWords.has(w) || qLower.includes(w)) score += 12;
      }
      score += Math.min(entry.usageCount, 10);
      return { entry, score };
    });
    scored.sort((a, b) => b.score - a.score || b.entry.updatedAt.localeCompare(a.entry.updatedAt));
    return scored.slice(0, Math.max(1, limit)).map((s) => s.entry);
  }

  async recordUsage(userId: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const set = new Set(ids);
    const at = new Date(this.now()).toISOString();
    await this.file.change(userId, (rows) => {
      for (const row of rows) {
        if (!set.has(row.id) || row.status !== 'active') continue;
        row.usageCount += 1;
        row.lastUsedAt = at;
      }
    });
  }
}

// A suggestion needs two things: words that point past this answer ("คราวหน้า", "ทุกครั้งที่"), and an instruction about
// how the AI should answer. Either one alone is an everyday request ("ครั้งหน้าจัดวันที่ 15", "ขอให้สรุปหน้าเดียว").
/** What the person tells the AI to do with its answers. */
const ANSWER_VERB =
  '(?:ตอบ|สรุป|เขียน|ร่าง|เรียก|ใช้|ทำ(?:เป็น|ให้|ตาม|แบบ)|แยก|ใส่|เพิ่ม|ตัด|ลด|แปล|ตรวจ|เช็ค|เช็ก|ถาม|บอก|อธิบาย|แสดง|จัด(?:เป็น|รูปแบบ|เรียง)|เรียง|ลงท้าย|ขึ้นต้น|เริ่มด้วย|ค้น|อ้างอิง|ระบุ|พูด|พิมพ์)';
const ANSWER_SHAPE =
  '(?:เป็น(?:ตาราง|ข้อ|หัวข้อ|ภาษา|ทางการ|กันเอง|bullet)|แบบ(?:สั้น|ย่อ|ตาราง|ทางการ|เป็น|กระชับ|ละเอียด)|สั้น|กระชับ|ละเอียด|ภาษา|ตาราง)';
const INSTRUCTION = `(?:ช่วย|ขอให้|ให้(?:ช่วย)?|ต้อง|ควร|กรุณา)\\s*${ANSWER_VERB}|ขอ(?:แบบ)?\\s*(?:${ANSWER_VERB}|${ANSWER_SHAPE})|(?:อย่า|ไม่ต้อง|ห้าม|เลิก)\\s*(?:${ANSWER_VERB}|มี|เอา|${ANSWER_SHAPE})`;
const ENGLISH_INSTRUCTION =
  "\\b(?:please|always|never|don['’]?t|do not|use|keep|answer|reply|respond|write|include|avoid|summari[sz]e|format|start|end|call me)\\b";
/** Right after the cue, or after the case it applies to ("คราวหน้าเวลาสรุปประชุมให้แยก…"). */
const DIRECTIVE_RE = new RegExp(
  `^\\s*[:,-]?\\s*(?:(?:ถ้า|เวลา|ตอน|เมื่อ|when|if).{1,40}?)?(?:${INSTRUCTION}|${ANSWER_VERB}|${ANSWER_SHAPE}|${ENGLISH_INSTRUCTION})`,
  'i',
);
/** "ทุกครั้งที่…" and "เวลาสรุป…" name the case first, then need an explicit instruction. */
const AFTER_CASE_RE = new RegExp(`^.{0,40}?(?:${INSTRUCTION}|${ENGLISH_INSTRUCTION})`, 'i');
/** Asked to remember: the words that follow are the lesson, whatever they say. */
const REMEMBER_CUE = 'จำไว้(?:เลย)?ว่า|ช่วยจำ(?:ไว้)?ว่า|อยากให้จำว่า|ขอให้เรียก';
/** Points past this answer; a lesson only with an instruction about the answer after it. */
const FUTURE_CUE =
  'คราวหน้า|ครั้งหน้า|คราวต่อไป|ครั้งต่อไป|รอบหน้า|ต่อไปนี้(?=\\s*(?:ขอ|ช่วย|ให้|อย่า|ไม่ต้อง))|ต่อไป(?!นี้)|ต่อจากนี้(?:ไป)?|จากนี้ไป|from now on|next time|remember to';
const EVERY_CUE = 'ทุกครั้ง(?:ที่)?|เวลา(?=ตอบ|สรุป|เขียน|ร่าง|แปล)|every time';
/** "อย่าตอบยาว" is about the answers themselves, so it counts without a word for later. */
const CORRECTION_CUE = 'อย่าตอบ|อย่าเขียน|อย่าใช้|always respond|please always';
const LEARNING_CUE_RE = new RegExp(
  `(?:^|[\\s,.;!?]|แต่|โอเค|ขอบคุณ(?:ครับ|ค่ะ|นะ)?|เข้าใจแล้ว|ดี(?:แล้ว|ครับ|ค่ะ)|ยังไม่ตรง|ไม่เอา(?:แบบนี้|แบบเดิม)|ช่วยแก้ให้(?:หน่อย)?)\\s*((${REMEMBER_CUE})|(${CORRECTION_CUE})|(${EVERY_CUE})|(?:${FUTURE_CUE}))`,
  'gi',
);
/** Work asked for before the cue: what follows then belongs to that text or letter, not to how the AI answers. */
const TASK_BEFORE_RE =
  /(?:ร่าง|แปล|แจ้ง|ประกาศ|เชิญ|ข้อความ|อีเมล|เมล|จดหมาย|หนังสือ|โพสต์|แคปชัน|ประโยค|สคริปต์|บทพูด|ถึง(?:ทีม|ลูกค้า|ผู้|คุณ|อาจารย์)|บอก(?:ทีม|ลูกค้า|เขา|น้อง|พี่)|ต่อไปนี้|[:"“”]|\b(?:draft|translate|email|letter|message|write)\b)/i;
const QUESTION_RE =
  /(?:ไหม|มั้ย|หรือไม่|หรือเปล่า|หรือยัง|อะไร(?:บ้าง)?|ที่ไหน|วันไหน|อันไหน|เมื่อไร|เมื่อไหร่|เท่าไร|เท่าไหร่|กี่(?:โมง|วัน|คน|บาท|ครั้ง)|ยังไง|อย่างไร|ใคร(?:บ้าง)?|ทำไม|\?)\s*(?:ดี|คะ|ครับ|ค่ะ|นะ|หน่อย)*[.!?]*$/i;

export function classifyLearningKind(text: string): LearningKind {
  const lower = text.toLowerCase();
  if (
    /(?:สำเนียง|น้ำเสียง|สำนวน|ลงท้าย|สุภาพ|สั้น|กระชับ|เป็นกันเอง|ไม่เป็นทางการ|ทางการ|ภาษาเหนือ|ภาษาใต้|ภาษาอีสาน|ภาษากลาง|ภาษาอังกฤษ|tone|witty|concise|เรียกฉัน|ชื่อเรียก)/i.test(
      lower,
    )
  ) {
    return 'style';
  }
  if (/(?:skill|สกิล|ค้นหา|เอกสาร|route|ทีม|directory)/i.test(lower)) {
    return 'routing_hint';
  }
  if (
    /(?:ขั้นตอน|เช็ค|ตรวจ|สรุปเป็น|สรุปประชุม|สรุปงาน|แยกผู้รับผิดชอบ|ตาราง|เป็นข้อ|ข้อย่อย|bullet|ข้อสรุปก่อน|ขึ้นต้นด้วย|format|template|หัวข้อ)/i.test(
      lower,
    )
  ) {
    return 'procedure';
  }
  return 'preference';
}

/** The part of a message that states how the AI should answer from now on, or undefined for an everyday request. */
function learningClause(text: string): { clause: string; body: string } | undefined {
  for (const match of text.matchAll(LEARNING_CUE_RE)) {
    const start = match.index + match[0].length - match[1].length;
    const clause = text.slice(start);
    const body = text.slice(start + match[1].length);
    const before = text.slice(0, start);
    if (QUESTION_RE.test(clause)) continue;
    if (TASK_BEFORE_RE.test(before)) continue;
    // An explicit "จำไว้ว่า" or "อย่าตอบ…" is enough by itself.
    if (match[2] || match[3]) return { clause, body };
    if ((match[4] ? AFTER_CASE_RE : DIRECTIVE_RE).test(body)) return { clause, body };
  }
  return undefined;
}

/**
 * Deterministically detects an explicit correction or preference about the AI's answers (leading or mid-sentence)
 * suitable for a safe governed learning proposal. Always starts as `pending` until human approval.
 * Returns null for ordinary questions, ephemeral tasks, secrets, PII, or policy/approval bypass attempts.
 */
export function extractLearningCandidate(
  userMessage: string,
): { kind: LearningKind; title: string; rule: string } | null {
  const single = cleanLine(userMessage, 1200);
  if (single.length < 10) return null;
  if (SECRET_RE.test(single) || PII_RE.test(single) || POLICY_BYPASS_RE.test(single)) return null;

  const found = learningClause(single);
  if (!found) return null;
  const clause = cleanLine(found.clause, 600);
  const body = found.body.replace(/^\s*[:,-]?\s*/, '').trim();
  if (body.length < 4) return null;

  const kind = classifyLearningKind(clause);
  const title = cleanLine(body.length > 48 ? `${body.slice(0, 48)}…` : body, 80);
  try {
    return { kind, ...validateLearningText(title, clause) };
  } catch {
    return null;
  }
}
