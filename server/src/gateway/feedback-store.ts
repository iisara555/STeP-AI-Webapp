// Local SQLite store for Cloud Workspace "แจ้งปัญหา / เสนอแนะ" inbox and anonymized 👍/👎 answer rating totals.
// Only accepted, privacy-checked feedback is stored here; anonymous submissions store empty sender fields, and
// answer_ratings stores only a one-way SHA-256 digest of the message location so no private chat content is exposed.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { bangkokDay } from './thai-time.ts';

export const FEEDBACK_STATUSES = ['new', 'reviewing', 'resolved', 'dismissed'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
export type FeedbackCategory = 'problem' | 'idea' | 'answer';
export type AnswerRating = 'good' | 'fix';

export type FeedbackItem = {
  id: string;
  reference: string;
  category: FeedbackCategory;
  text: string;
  answer: string;
  senderName: string;
  senderTeam: string;
  senderEmail: string;
  errorCode: string;
  status: FeedbackStatus;
  adminNote: string;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
};

export type FeedbackCounts = Record<FeedbackStatus, number> & { total: number };

export type RatingSummary = {
  recentDays: number;
  today: { good: number; fix: number };
  recent: { good: number; fix: number };
  total: { good: number; fix: number };
};

export type RecordFeedbackInput = {
  reference: string;
  category: FeedbackCategory;
  text: string;
  answer?: string;
  senderName?: string;
  senderTeam?: string;
  senderEmail?: string;
  errorCode?: string;
};

const SELECT_ITEM_COLUMNS = `id, reference, category, text, answer, sender_name, sender_team, sender_email,
  error_code, status, admin_note, created_at, updated_at, updated_by`;

function rowToItem(row: Record<string, unknown>): FeedbackItem {
  return {
    id: String(row.id),
    reference: String(row.reference),
    category: row.category as FeedbackCategory,
    text: String(row.text),
    answer: String(row.answer ?? ''),
    senderName: String(row.sender_name ?? ''),
    senderTeam: String(row.sender_team ?? ''),
    senderEmail: String(row.sender_email ?? ''),
    errorCode: String(row.error_code ?? ''),
    status: row.status as FeedbackStatus,
    adminNote: String(row.admin_note ?? ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    updatedBy: String(row.updated_by ?? ''),
  };
}

/** Private SQLite store (0600) holding mirrored feedback items and aggregated answer ratings. */
export class FeedbackStore {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(path: string, now: () => number = Date.now) {
    this.now = now;
    if (path !== ':memory:') closeSync(openSync(path, 'a', 0o600));
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS feedback_items (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL,
        category TEXT NOT NULL CHECK (category IN ('problem', 'idea', 'answer')),
        text TEXT NOT NULL,
        answer TEXT NOT NULL DEFAULT '',
        sender_name TEXT NOT NULL DEFAULT '',
        sender_team TEXT NOT NULL DEFAULT '',
        sender_email TEXT NOT NULL DEFAULT '',
        error_code TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewing', 'resolved', 'dismissed')),
        admin_note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS feedback_items_created_idx ON feedback_items (created_at DESC);
      CREATE INDEX IF NOT EXISTS feedback_items_status_idx ON feedback_items (status, created_at DESC);
      CREATE TABLE IF NOT EXISTS feedback_daily_limits (
        sender_key TEXT PRIMARY KEY,
        day TEXT NOT NULL,
        attempts INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS answer_ratings (
        message_key TEXT PRIMARY KEY,
        rating TEXT NOT NULL CHECK (rating IN ('good', 'fix')),
        day TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS answer_ratings_day_idx ON answer_ratings (day);`);
  }

  /** Bounds web submissions, including local delivery, without linking anonymous reports to an account. */
  takeSubmissionSlot(userId: string): boolean {
    const day = bangkokDay(this.now());
    const key = createHash('sha256').update(`${day}\x00${userId}`).digest('hex');
    this.db.prepare('DELETE FROM feedback_daily_limits WHERE day < ?').run(day);
    return Boolean(
      this.db
        .prepare(
          `INSERT INTO feedback_daily_limits (sender_key, day, attempts) VALUES (?, ?, 1)
           ON CONFLICT(sender_key) DO UPDATE SET attempts = attempts + 1
           WHERE attempts < 20 RETURNING attempts`,
        )
        .get(key, day),
    );
  }

  /** Stores one accepted feedback item locally. Anonymous items clear team/email as well as name. */
  record(input: RecordFeedbackInput): FeedbackItem {
    const id = randomUUID();
    const at = new Date(this.now()).toISOString();
    const senderName = (input.senderName ?? '').trim();
    const senderTeam = senderName ? (input.senderTeam ?? '').trim() : '';
    const senderEmail = senderName ? (input.senderEmail ?? '').trim().toLowerCase() : '';
    const answer = input.answer ?? '';
    const errorCode = (input.errorCode ?? '').trim();

    this.db
      .prepare(
        `INSERT INTO feedback_items (
          id, reference, category, text, answer, sender_name, sender_team, sender_email,
          error_code, status, admin_note, created_at, updated_at, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', '', ?, ?, '')`,
      )
      .run(
        id,
        input.reference,
        input.category,
        input.text,
        answer,
        senderName,
        senderTeam,
        senderEmail,
        errorCode,
        at,
        at,
      );

    return {
      id,
      reference: input.reference,
      category: input.category,
      text: input.text,
      answer,
      senderName,
      senderTeam,
      senderEmail,
      errorCode,
      status: 'new',
      adminNote: '',
      createdAt: at,
      updatedAt: at,
      updatedBy: '',
    };
  }

  /** Returns filtered feedback items (newest first) alongside overall counts across all statuses. */
  list(options?: { status?: FeedbackStatus | 'all'; category?: FeedbackCategory | 'all'; limit?: number }): {
    items: FeedbackItem[];
    counts: FeedbackCounts;
  } {
    const counts: FeedbackCounts = { total: 0, new: 0, reviewing: 0, resolved: 0, dismissed: 0 };
    const countRows = this.db
      .prepare('SELECT status, COUNT(*) AS n FROM feedback_items GROUP BY status')
      .all() as {
      status: FeedbackStatus;
      n: number;
    }[];
    for (const row of countRows) {
      if (row.status in counts) {
        const n = Number(row.n);
        counts[row.status] = n;
        counts.total += n;
      }
    }

    const where: string[] = [];
    const args: (string | number)[] = [];
    if (options?.status && options.status !== 'all') {
      where.push('status = ?');
      args.push(options.status);
    }
    if (options?.category && options.category !== 'all') {
      where.push('category = ?');
      args.push(options.category);
    }
    const rawLimit = options?.limit ?? 100;
    const limit = Math.max(1, Math.min(200, Math.floor(Number.isFinite(rawLimit) ? rawLimit : 100)));
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT ${SELECT_ITEM_COLUMNS}
         FROM feedback_items ${clause}
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...args, limit) as Record<string, unknown>[];

    return { items: rows.map(rowToItem), counts };
  }

  /** Updates triage status and/or admin note for one item, recording the editing admin email. */
  update(
    id: string,
    patch: { status?: FeedbackStatus; adminNote?: string },
    adminEmail: string,
  ): FeedbackItem | null {
    const existing = this.db
      .prepare(`SELECT ${SELECT_ITEM_COLUMNS} FROM feedback_items WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) return null;

    const status = patch.status ?? (existing.status as FeedbackStatus);
    const adminNote =
      patch.adminNote !== undefined
        ? patch.adminNote.trim().slice(0, 1000)
        : String(existing.admin_note ?? '');
    const updatedAt = new Date(this.now()).toISOString();
    const updatedBy = adminEmail.trim().toLowerCase();

    this.db
      .prepare(
        'UPDATE feedback_items SET status = ?, admin_note = ?, updated_at = ?, updated_by = ? WHERE id = ?',
      )
      .run(status, adminNote, updatedAt, updatedBy, id);

    return {
      ...rowToItem(existing),
      status,
      adminNote,
      updatedAt,
      updatedBy,
    };
  }

  /** Upserts or clears one anonymized answer rating keyed only by SHA-256 of its location. */
  recordRating(
    key: { userId: string; workspaceId: string; sessionId: string; index: number },
    rating: AnswerRating | null,
  ): void {
    const messageKey = createHash('sha256')
      .update(`${key.userId}\0${key.workspaceId}\0${key.sessionId}\0${key.index}`)
      .digest('hex');
    if (rating === null) {
      this.db.prepare('DELETE FROM answer_ratings WHERE message_key = ?').run(messageKey);
      return;
    }
    const updatedAt = new Date(this.now()).toISOString();
    const day = bangkokDay(this.now());
    this.db
      .prepare(
        `INSERT INTO answer_ratings (message_key, rating, day, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (message_key) DO UPDATE SET
           rating = excluded.rating,
           day = excluded.day,
           updated_at = excluded.updated_at`,
      )
      .run(messageKey, rating, day, updatedAt);
  }

  /** Returns aggregate good/fix counts for today, the last `recentDays` UTC days, and all time. */
  ratingSummary(today: string, recentDays: number): RatingSummary {
    const days = Math.max(1, Math.floor(recentDays));
    const first = new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const row = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN day = ? AND rating = 'good' THEN 1 ELSE 0 END), 0) AS today_good,
           COALESCE(SUM(CASE WHEN day = ? AND rating = 'fix' THEN 1 ELSE 0 END), 0) AS today_fix,
           COALESCE(SUM(CASE WHEN day >= ? AND day <= ? AND rating = 'good' THEN 1 ELSE 0 END), 0) AS recent_good,
           COALESCE(SUM(CASE WHEN day >= ? AND day <= ? AND rating = 'fix' THEN 1 ELSE 0 END), 0) AS recent_fix,
           COALESCE(SUM(CASE WHEN rating = 'good' THEN 1 ELSE 0 END), 0) AS total_good,
           COALESCE(SUM(CASE WHEN rating = 'fix' THEN 1 ELSE 0 END), 0) AS total_fix
         FROM answer_ratings`,
      )
      .get(today, today, first, today, first, today) as Record<string, unknown>;

    return {
      recentDays: days,
      today: { good: Number(row.today_good ?? 0), fix: Number(row.today_fix ?? 0) },
      recent: { good: Number(row.recent_good ?? 0), fix: Number(row.recent_fix ?? 0) },
      total: { good: Number(row.total_good ?? 0), fix: Number(row.total_fix ?? 0) },
    };
  }

  close(): void {
    this.db.close();
  }
}
