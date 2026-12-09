// Sliding browser sessions for Cloud Workspace (ADR 0001 §3): Google ID tokens last ~1 hour, so the Gateway
// exchanges one at sign-in for a random HttpOnly cookie backed by SQLite (default 15 days, extended on activity).
// Only SHA-256 digests of session tokens are stored on disk, and invite/admin status is still checked per request.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_SESSION_TTL_DAYS = 15;
export const DEFAULT_SESSION_MAX_LIFETIME_DAYS = 30;
export const DEFAULT_MAX_SESSIONS_PER_USER = 10;
export const SESSION_COOKIE_NAME = 'step_session';
export const DEFAULT_SLIDING_REFRESH_MS = 60 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export type SessionStoreOptions = {
  ttlMs?: number;
  /** Absolute maximum lifetime from session creation (prevents infinite sliding sessions, SEC-011). */
  maxLifetimeMs?: number;
  /** Maximum concurrent active sessions kept per user; oldest are pruned on new login (SEC-011). */
  maxSessionsPerUser?: number;
  refreshAfterMs?: number;
  now?: () => number;
};

export type CreatedSession = {
  token: string;
  expiresAt: number;
};

export type VerifiedSession = {
  userId: string;
  email: string;
  expiresAt: number;
  renewed: boolean;
};

type SessionRow = {
  user_id: string;
  email: string;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
};

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class SessionStore {
  private readonly db: DatabaseSync;
  readonly ttlMs: number;
  readonly maxLifetimeMs: number;
  readonly maxSessionsPerUser: number;
  private readonly refreshAfterMs: number;
  private readonly now: () => number;
  private lastPrunedAt = 0;

  constructor(path: string, options: SessionStoreOptions = {}) {
    const ttlMs = options.ttlMs ?? DEFAULT_SESSION_TTL_DAYS * 86_400_000;
    const maxLifetimeMs = Math.max(
      ttlMs,
      options.maxLifetimeMs ?? DEFAULT_SESSION_MAX_LIFETIME_DAYS * 86_400_000,
    );
    const maxSessionsPerUser = options.maxSessionsPerUser ?? DEFAULT_MAX_SESSIONS_PER_USER;
    const refreshAfterMs = options.refreshAfterMs ?? DEFAULT_SLIDING_REFRESH_MS;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('INVALID_SESSION_TTL');
    if (!Number.isFinite(maxLifetimeMs) || maxLifetimeMs <= 0) throw new Error('INVALID_SESSION_TTL');
    if (!Number.isSafeInteger(maxSessionsPerUser) || maxSessionsPerUser < 1)
      throw new Error('INVALID_SESSION_LIMIT');
    if (!Number.isFinite(refreshAfterMs) || refreshAfterMs < 0) throw new Error('INVALID_SESSION_REFRESH');
    this.ttlMs = ttlMs;
    this.maxLifetimeMs = maxLifetimeMs;
    this.maxSessionsPerUser = maxSessionsPerUser;
    this.refreshAfterMs = refreshAfterMs;
    this.now = options.now ?? Date.now;

    if (path !== ':memory:') closeSync(openSync(path, 'a', 0o600));
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        email TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
      CREATE INDEX IF NOT EXISTS sessions_email_idx ON sessions (email);
      CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);`);
  }

  create(who: { userId: string; email: string }): CreatedSession {
    const at = this.now();
    if (at - this.lastPrunedAt >= PRUNE_EVERY_MS) {
      this.lastPrunedAt = at;
      this.prune(at);
    }
    const token = randomBytes(32).toString('base64url');
    const expiresAt = at + this.ttlMs;
    const email = who.email.toLowerCase();
    this.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, email, created_at, last_seen_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(digest(token), who.userId, email, at, at, expiresAt);
    // Keep at most maxSessionsPerUser newest active sessions per user.
    this.db
      .prepare(
        `DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (
           SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?
         )`,
      )
      .run(who.userId, who.userId, this.maxSessionsPerUser);
    return { token, expiresAt };
  }

  verify(token: string): VerifiedSession | null {
    if (!TOKEN_PATTERN.test(token)) return null;
    const hash = digest(token);
    const row = this.db
      .prepare(
        'SELECT user_id, email, created_at, last_seen_at, expires_at FROM sessions WHERE token_hash = ?',
      )
      .get(hash) as SessionRow | undefined;
    if (!row) return null;
    const at = this.now();
    const hardDeadline = row.created_at + this.maxLifetimeMs;
    if (row.expires_at <= at || at >= hardDeadline) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
      return null;
    }
    if (at - row.last_seen_at >= this.refreshAfterMs) {
      const expiresAt = Math.min(at + this.ttlMs, hardDeadline);
      this.db
        .prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?')
        .run(at, expiresAt, hash);
      return { userId: row.user_id, email: row.email, expiresAt, renewed: true };
    }
    return { userId: row.user_id, email: row.email, expiresAt: row.expires_at, renewed: false };
  }

  peek(token: string): { userId: string; email: string } | null {
    if (!TOKEN_PATTERN.test(token)) return null;
    const row = this.db
      .prepare('SELECT user_id, email, created_at, expires_at FROM sessions WHERE token_hash = ?')
      .get(digest(token)) as Pick<SessionRow, 'user_id' | 'email' | 'created_at' | 'expires_at'> | undefined;
    const at = this.now();
    if (!row || row.expires_at <= at || at >= row.created_at + this.maxLifetimeMs) return null;
    return { userId: row.user_id, email: row.email };
  }

  revoke(token: string): void {
    if (!TOKEN_PATTERN.test(token)) return;
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token));
  }

  userIdsForEmail(email: string): string[] {
    const rows = this.db
      .prepare('SELECT DISTINCT user_id FROM sessions WHERE email = ?')
      .all(email.trim().toLowerCase()) as { user_id: string }[];
    return rows.map((r) => String(r.user_id));
  }

  revokeEmail(email: string): void {
    this.db.prepare('DELETE FROM sessions WHERE email = ?').run(email.trim().toLowerCase());
  }

  revokeUser(userId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  prune(at = this.now()): number {
    return Number(this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(at).changes);
  }

  close(): void {
    this.db.close();
  }
}

export function parseCookie(header: string | undefined, name = SESSION_COOKIE_NAME): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      const value = part.slice(eq + 1).trim();
      return value || undefined;
    }
  }
  return undefined;
}

export function sessionCookieHeader(
  token: string,
  options: { maxAgeSeconds: number; secure: boolean; name?: string },
): string {
  const name = options.name ?? SESSION_COOKIE_NAME;
  const maxAge = Math.max(0, Math.floor(options.maxAgeSeconds));
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${options.secure ? '; Secure' : ''}`;
}

export function clearSessionCookieHeader(options: { secure: boolean; name?: string }): string {
  const name = options.name ?? SESSION_COOKIE_NAME;
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${options.secure ? '; Secure' : ''}`;
}
