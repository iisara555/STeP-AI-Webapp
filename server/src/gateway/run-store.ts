// Durable metadata ledger for Gateway runs (`gateway-runs.sqlite`, PERF-001).
// Stores run IDs, ownership, session IDs, status/error codes and timestamps only — never message text, prompts,
// tool outputs or credentials. On restart, leftover `running` rows are marked `failed` / `RUN_INTERRUPTED` so
// clients and schedules never lose visibility of interrupted work.
import type { FormStep } from '../google-forms.ts';
import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Run, RunStatus } from './runs.ts';
import type { ExternalActionKey, ExternalActionState } from './external-action-journal.ts';
import type { DailyRunStats } from './quota-store.ts';
import { bangkokDayUtcBounds } from './thai-time.ts';

type RunRow = {
  id: string;
  owner_id: string;
  workspace_id: string;
  session_id: string;
  status: RunStatus;
  code: string | null;
  started_at: string;
  finished_at: string | null;
};

const MAX_ROWS_PER_WORKSPACE = 200;

export class RunStore {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(path: string, now: () => number = Date.now) {
    closeSync(openSync(path, 'a', 0o600));
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        code TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_runs_owner_ws ON runs (owner_id, workspace_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_status ON runs (status);
      CREATE TABLE IF NOT EXISTS external_actions (
        owner_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        digest TEXT NOT NULL,
        run_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'confirmed', 'uncertain')),
        PRIMARY KEY (owner_id, workspace_id, session_id, digest)
      );
    `);
    // Existing state constraints remain valid on upgrade. A failed Forms step refines 'uncertain'.
    if (
      !this.db.prepare("SELECT 1 FROM pragma_table_info('external_actions') WHERE name='partial_step'").get()
    )
      this.db.exec(
        "ALTER TABLE external_actions ADD COLUMN partial_step TEXT CHECK (partial_step IN ('questions','publish','access'))",
      );
    // A crash may occur after the provider accepted a write but before we recorded its result.
    this.db.exec("UPDATE external_actions SET state = 'uncertain' WHERE state = 'pending'");
    // Any run still marked `running` when the Gateway starts was interrupted by a restart or crash.
    this.db
      .prepare(
        `UPDATE runs
         SET status = 'failed', code = 'RUN_INTERRUPTED', finished_at = ?
         WHERE status = 'running'`,
      )
      .run(new Date(now()).toISOString());
  }

  recordStart(ownerId: string, run: Run): void {
    if (this.closed) return;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO runs (id, owner_id, workspace_id, session_id, status, code, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        ownerId,
        run.workspaceId,
        run.sessionId,
        run.status,
        run.code ?? null,
        run.startedAt,
        run.finishedAt ?? null,
      );
  }

  recordFinish(ownerId: string, run: Run): void {
    if (this.closed) return;
    this.db
      .prepare(
        `UPDATE runs
         SET status = ?, code = ?, finished_at = ?
         WHERE id = ? AND owner_id = ?`,
      )
      .run(run.status, run.code ?? null, run.finishedAt ?? null, run.id, ownerId);
    // Keep storage bounded per Workspace while preserving the newest runs.
    this.db
      .prepare(
        `DELETE FROM runs
         WHERE owner_id = ? AND workspace_id = ? AND status != 'running'
           AND id NOT IN (
             SELECT id FROM runs
             WHERE owner_id = ? AND workspace_id = ?
             ORDER BY started_at DESC, rowid DESC
             LIMIT ?
           )`,
      )
      .run(ownerId, run.workspaceId, ownerId, run.workspaceId, MAX_ROWS_PER_WORKSPACE);
  }

  get(ownerId: string, workspaceId: string, runId: string): Run | null {
    if (this.closed) return null;
    const row = this.db
      .prepare(
        `SELECT id, owner_id, workspace_id, session_id, status, code, started_at, finished_at
         FROM runs
         WHERE id = ? AND owner_id = ? AND workspace_id = ?`,
      )
      .get(runId, ownerId, workspaceId) as RunRow | undefined;
    return row ? toRun(row) : null;
  }

  list(ownerId: string, workspaceId: string, limit = 100): Run[] {
    if (this.closed) return [];
    const rows = this.db
      .prepare(
        `SELECT id, owner_id, workspace_id, session_id, status, code, started_at, finished_at
         FROM runs
         WHERE owner_id = ? AND workspace_id = ?
         ORDER BY started_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(ownerId, workspaceId, limit) as RunRow[];
    return rows.map(toRun);
  }

  externalActionState(key: Omit<ExternalActionKey, 'runId'>): ExternalActionState | undefined {
    if (this.closed) throw new Error('EXTERNAL_ACTION_JOURNAL_UNAVAILABLE');
    const row = this.db
      .prepare(
        `SELECT CASE WHEN partial_step IS NOT NULL THEN 'partial' ELSE state END AS state FROM external_actions
         WHERE owner_id = ? AND workspace_id = ? AND session_id = ? AND digest = ?`,
      )
      .get(key.ownerId, key.workspaceId, key.sessionId, key.digest) as
      { state: ExternalActionState } | undefined;
    return row?.state;
  }

  partialStep(key: Omit<ExternalActionKey, 'runId'>): FormStep | undefined {
    const row = this.db
      .prepare(
        'SELECT partial_step FROM external_actions WHERE owner_id=? AND workspace_id=? AND session_id=? AND digest=?',
      )
      .get(key.ownerId, key.workspaceId, key.sessionId, key.digest) as
      { partial_step: FormStep | null } | undefined;
    return row?.partial_step ?? undefined;
  }

  reserveExternalAction(key: ExternalActionKey, repeat = false): boolean {
    if (this.closed) throw new Error('EXTERNAL_ACTION_JOURNAL_UNAVAILABLE');
    // A repeat the employee confirmed replaces a settled attempt; an attempt still in flight is never replaced.
    const result = this.db
      .prepare(
        `INSERT INTO external_actions (owner_id, workspace_id, session_id, digest, run_id, state)
         VALUES (?, ?, ?, ?, ?, 'pending') ON CONFLICT DO ${
           repeat
             ? "UPDATE SET run_id = excluded.run_id, state = 'pending' WHERE external_actions.state != 'pending' AND external_actions.partial_step IS NULL"
             : 'NOTHING'
         }`,
      )
      .run(key.ownerId, key.workspaceId, key.sessionId, key.digest, key.runId);
    return Number(result.changes) === 1;
  }

  settleExternalAction(
    key: ExternalActionKey,
    state: Exclude<ExternalActionState, 'pending'>,
    step?: FormStep,
  ): void {
    if ((state === 'partial') !== Boolean(step)) throw new Error('INVALID_INPUT');
    if (this.closed) throw new Error('EXTERNAL_ACTION_JOURNAL_UNAVAILABLE');
    const result = this.db
      .prepare(
        `UPDATE external_actions SET state = ?,partial_step = ?
         WHERE owner_id = ? AND workspace_id = ? AND session_id = ? AND digest = ?
           AND run_id = ? AND state = 'pending'`,
      )
      .run(
        state === 'partial' ? 'uncertain' : state,
        step ?? null,
        key.ownerId,
        key.workspaceId,
        key.sessionId,
        key.digest,
        key.runId,
      );
    if (Number(result.changes) !== 1) throw new Error('EXTERNAL_ACTION_JOURNAL_UNAVAILABLE');
  }

  releaseExternalAction(key: ExternalActionKey): void {
    if (this.closed) throw new Error('EXTERNAL_ACTION_JOURNAL_UNAVAILABLE');
    this.db
      .prepare(
        `DELETE FROM external_actions
         WHERE owner_id = ? AND workspace_id = ? AND session_id = ? AND digest = ?
           AND run_id = ? AND state = 'pending'`,
      )
      .run(key.ownerId, key.workspaceId, key.sessionId, key.digest, key.runId);
  }

  /** Aggregate run counts for one Bangkok YYYY-MM-DD day (used to seed durable stats after upgrade). */
  dailyStats(day: string): DailyRunStats {
    if (this.closed) return { started: 0, done: 0, failed: 0, cancelled: 0, codes: {} };
    const { startIso, endIso } = bangkokDayUtcBounds(day);
    const rows = this.db
      .prepare('SELECT status, code FROM runs WHERE started_at >= ? AND started_at < ?')
      .all(startIso, endIso) as { status: string; code: string | null }[];
    const stats: DailyRunStats = { started: 0, done: 0, failed: 0, cancelled: 0, codes: {} };
    for (const row of rows) {
      stats.started += 1;
      if (row.status === 'done') stats.done += 1;
      else if (row.status === 'failed') {
        stats.failed += 1;
        if (row.code) stats.codes[row.code] = (stats.codes[row.code] ?? 0) + 1;
      } else if (row.status === 'cancelled') stats.cancelled += 1;
    }
    return stats;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

function toRun(row: RunRow): Run {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    sessionId: row.session_id,
    status: row.status,
    ...(row.code ? { code: row.code } : {}),
    startedAt: row.started_at,
    ...(row.finished_at ? { finishedAt: row.finished_at } : {}),
  };
}
