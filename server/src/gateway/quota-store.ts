// Runs per user per day that survive a Gateway restart (from the Cloud Workspace migration branch, PR #66).
// daily_usage stores only the opaque user id, the UTC day and a count. accounts keeps each signed-in person's email
// and when they were last seen, so the administrator's member list can show usage by email, plus the Google account's
// name and photo address from their last sign-in. Never a prompt or answer.
import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** Days of counts kept; older rows are removed when a new day starts. */
const KEEP_DAYS = 35;

export type AccountUsage = {
  userId: string;
  email: string;
  lastSeen: string;
  /** From the Google ID token at the person's last sign-in; absent until they sign in again after this was added. */
  name?: string;
  picture?: string;
  runsToday: number;
  runsRecent: number;
};

export class QuotaStore {
  private readonly db: DatabaseSync;
  private prunedFor = '';

  constructor(path: string) {
    // Create the file private even when the service runs with a permissive umask.
    if (path !== ':memory:') closeSync(openSync(path, 'a', 0o600));
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS daily_usage (
        user_id TEXT NOT NULL,
        day TEXT NOT NULL,
        runs INTEGER NOT NULL,
        PRIMARY KEY (user_id, day)
      );
      CREATE TABLE IF NOT EXISTS accounts (
        user_id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        last_seen TEXT NOT NULL
      )`);
    // Added after the table first shipped: older files gain the columns in place.
    const columns = new Set(
      this.db
        .prepare('PRAGMA table_info(accounts)')
        .all()
        .map((c) => String(c.name)),
    );
    if (!columns.has('name')) this.db.exec('ALTER TABLE accounts ADD COLUMN name TEXT');
    if (!columns.has('picture')) this.db.exec('ALTER TABLE accounts ADD COLUMN picture TEXT');
  }

  /** The Google account's name and photo at sign-in; also counts as being seen. */
  profile(userId: string, email: string, at: string, google: { name?: string; picture?: string }): void {
    this.db
      .prepare(
        `INSERT INTO accounts (user_id, email, last_seen, name, picture) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET email = excluded.email, last_seen = excluded.last_seen,
          name = excluded.name, picture = excluded.picture`,
      )
      .run(userId, email, at, google.name ?? null, google.picture ?? null);
  }

  /** Records that this person used the Gateway now; the caller decides how often. */
  seen(userId: string, email: string, at: string): void {
    this.db
      .prepare(
        `INSERT INTO accounts (user_id, email, last_seen) VALUES (?, ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET email = excluded.email, last_seen = excluded.last_seen`,
      )
      .run(userId, email, at);
  }

  /** Everyone who has signed in, with their runs today and over the last `days` UTC days (today included). */
  accounts(today: string, days: number): AccountUsage[] {
    const first = new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    return this.db
      .prepare(
        `SELECT a.user_id, a.email, a.last_seen, a.name, a.picture,
          COALESCE(SUM(CASE WHEN d.day = ? THEN d.runs END), 0) AS today,
          COALESCE(SUM(CASE WHEN d.day >= ? THEN d.runs END), 0) AS recent
        FROM accounts a LEFT JOIN daily_usage d ON d.user_id = a.user_id
        GROUP BY a.user_id ORDER BY a.email`,
      )
      .all(today, first)
      .map((row) => ({
        userId: String(row.user_id),
        email: String(row.email),
        lastSeen: String(row.last_seen),
        ...(row.name ? { name: String(row.name) } : {}),
        ...(row.picture ? { picture: String(row.picture) } : {}),
        runsToday: Number(row.today),
        runsRecent: Number(row.recent),
      }));
  }

  /** Display name from the person's last sign-in. */
  accountName(userId: string): string | undefined {
    const row = this.db.prepare('SELECT name FROM accounts WHERE user_id = ?').get(userId);
    return typeof row?.name === 'string' ? row.name : undefined;
  }

  /** Runs counted for this user on this UTC day (`YYYY-MM-DD`). */
  used(userId: string, day: string): number {
    const row = this.db
      .prepare('SELECT runs FROM daily_usage WHERE user_id = ? AND day = ?')
      .get(userId, day);
    return row ? Number(row.runs) : 0;
  }

  /** Counts one run if the user is still under `limit` today, in one statement; false when the limit is reached. */
  reserve(userId: string, day: string, limit: number): boolean {
    if (!Number.isSafeInteger(limit) || limit < 1) return false;
    this.prune(day);
    const result = this.db
      .prepare(
        `INSERT INTO daily_usage (user_id, day, runs) VALUES (?, ?, 1)
        ON CONFLICT (user_id, day) DO UPDATE SET runs = runs + 1 WHERE runs < ?`,
      )
      .run(userId, day, limit);
    return Number(result.changes) === 1;
  }

  close(): void {
    this.db.close();
  }

  private prune(day: string) {
    if (this.prunedFor === day) return;
    const oldest = new Date(Date.parse(`${day}T00:00:00Z`) - KEEP_DAYS * 86_400_000)
      .toISOString()
      .slice(0, 10);
    this.db.prepare('DELETE FROM daily_usage WHERE day < ?').run(oldest);
    this.prunedFor = day;
  }
}
