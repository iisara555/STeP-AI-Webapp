// "เสนอให้องค์กรใช้": the Skills employees offer to the organization, waiting for an administrator. Desktop posts them
// to a shared Apps Script sheet; the web keeps them on the Gateway, where the administrator reads, publishes or
// declines them on the same page that manages the organization's Skills. The proposer sees only their own.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { PERSONAL_SKILL_PREFIX, reviewSkill, skillDigest, skillFile } from './personal-skills.ts';
import { GatewayError } from './runs.ts';
import type { SkillView } from './skills.ts';
import { bangkokDay } from './thai-time.ts';

/** As many as Desktop's intake takes from one person a day. */
export const PROPOSALS_PER_DAY = 5;
type Status = 'pending' | 'published' | 'declined' | 'withdrawn';
type Proposer = { userId: string; name: string; team: string; email: string };

export class SkillProposalStore {
  private readonly db: DatabaseSync;

  constructor(
    path: string,
    private readonly now: () => number = Date.now,
  ) {
    if (path !== ':memory:') {
      closeSync(openSync(path, 'a', 0o600));
      // Windows ignores POSIX mode bits. Restrict this database to the gateway account before SQLite writes.
      if (process.platform === 'win32')
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `
        $ErrorActionPreference='Stop'
        $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
        $acl=New-Object System.Security.AccessControl.FileSecurity
        $acl.SetAccessRuleProtection($true,$false)
        $acl.SetAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
        [System.IO.File]::SetAccessControl($env:STEP_PROPOSAL_DATABASE,$acl)
      `,
          ],
          { windowsHide: true, env: { ...process.env, STEP_PROPOSAL_DATABASE: path } },
        );
    }
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS skill_proposals (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        skill_key TEXT NOT NULL,
        digest TEXT NOT NULL,
        skill TEXT NOT NULL,
        name TEXT NOT NULL,
        team TEXT NOT NULL,
        email TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'published', 'declined', 'withdrawn')),
        note TEXT NOT NULL DEFAULT '',
        published_key TEXT NOT NULL DEFAULT '',
        day TEXT NOT NULL,
        created_at TEXT NOT NULL,
        decided_at TEXT NOT NULL DEFAULT '',
        decided_by TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS publishing (
        proposal_id TEXT PRIMARY KEY, skill_key TEXT UNIQUE NOT NULL, actor TEXT NOT NULL, version INTEGER UNIQUE NOT NULL
      );
      CREATE INDEX IF NOT EXISTS skill_proposals_owner_idx ON skill_proposals (user_id, skill_key);
      CREATE INDEX IF NOT EXISTS skill_proposals_status_idx ON skill_proposals (status, created_at);`);
  }

  /** Sends one exact text. A newer text takes the place of the one still waiting. */
  propose(who: Proposer, skill: SkillView) {
    if (reviewSkill(skillFile(skill)).status === 'fail') throw new GatewayError('SKILL_PROPOSAL_REVIEW');
    const digest = skillDigest(skill);
    if (this.latest(who.userId, skill.skill_key)?.digest === digest)
      throw new GatewayError('SKILL_PROPOSAL_EXISTS');
    const day = bangkokDay(this.now());
    const sent = this.db
      .prepare('SELECT COUNT(*) AS n FROM skill_proposals WHERE user_id = ? AND day = ?')
      .get(who.userId, day) as { n: number };
    if (Number(sent.n) >= PROPOSALS_PER_DAY) throw new GatewayError('SKILL_PROPOSAL_LIMIT');
    this.withdraw(who.userId, skill.skill_key);
    this.db
      .prepare(
        `INSERT INTO skill_proposals (id, user_id, skill_key, digest, skill, name, team, email, status, day, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        randomUUID(),
        who.userId,
        skill.skill_key,
        digest,
        JSON.stringify(skill),
        who.name,
        who.team,
        who.email,
        day,
        new Date(this.now()).toISOString(),
      );
  }

  /** What became of the person's last proposal of this Skill, and whether it was this same text. */
  state(userId: string, skill: SkillView) {
    const last = this.latest(userId, skill.skill_key);
    return last
      ? {
          status: last.status,
          note: last.note,
          publishedKey: last.published_key,
          current: last.digest === skillDigest(skill),
        }
      : undefined;
  }

  // A separate durable claim keeps installations with the original status CHECK compatible.
  reserve(id: string, key: string, actor: string, version: number) {
    const { changes } = this.db
      .prepare(
        `INSERT OR IGNORE INTO publishing(proposal_id,skill_key,actor,version)
      SELECT id,?,?,? FROM skill_proposals WHERE id=? AND status='pending'`,
      )
      .run(key, actor, version, id);
    if (!changes) throw new GatewayError('NOT_FOUND');
  }

  claims() {
    return this.db.prepare('SELECT proposal_id AS id,version FROM publishing').all() as {
      id: string;
      version: number;
    }[];
  }

  finish(id: string, committed: boolean) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (committed) {
        const result = this.db
          .prepare(
            `UPDATE skill_proposals SET status='published',decided_at=?,
          decided_by=(SELECT actor FROM publishing WHERE proposal_id=?),
          published_key=(SELECT skill_key FROM publishing WHERE proposal_id=?)
          WHERE id=? AND status='pending' AND EXISTS (SELECT 1 FROM publishing WHERE proposal_id=?)`,
          )
          .run(new Date(this.now()).toISOString(), id, id, id, id);
        if (!result.changes) throw new GatewayError('NOT_FOUND');
      }
      this.db.prepare('DELETE FROM publishing WHERE proposal_id=?').run(id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Takes back what still waits, when the Skill is deleted or a newer text is proposed. */
  withdraw(userId: string, key: string) {
    this.db
      .prepare(
        `UPDATE skill_proposals SET status = 'withdrawn', decided_at = ?
         WHERE user_id = ? AND skill_key = ? AND status = 'pending' AND id NOT IN (SELECT proposal_id FROM publishing)`,
      )
      .run(new Date(this.now()).toISOString(), userId, key);
  }

  /** How many employee Skill proposals are waiting for an administrator. */
  pendingCount(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM skill_proposals WHERE status = 'pending'")
      .get() as { n: number };
    return Number(row.n);
  }

  /** The administrators' inbox, oldest first. */
  pending(id?: string) {
    const rows = this.db
      .prepare(
        `SELECT id, skill, name, team, email, created_at FROM skill_proposals
         WHERE status = 'pending' ${id ? 'AND id = ?' : ''} ORDER BY created_at, rowid LIMIT 200`,
      )
      .all(...(id ? [id] : [])) as Record<string, string>[];
    return rows.map((row) => {
      const skill = JSON.parse(row.skill) as SkillView;
      return {
        id: row.id,
        key: skill.skill_key.slice(PERSONAL_SKILL_PREFIX.length),
        title: skill.title,
        description: skill.description,
        instructions: skill.instructions,
        name: row.name,
        team: row.team,
        email: row.email,
        createdAt: row.created_at,
        review: reviewSkill(skillFile(skill)),
      };
    });
  }

  decide(id: string, by: string, decision: { publishedKey: string } | { note: string }) {
    const published = 'publishedKey' in decision;
    const { changes } = this.db
      .prepare(
        `UPDATE skill_proposals SET status = ?, note = ?, published_key = ?, decided_at = ?, decided_by = ?
         WHERE id = ? AND status = 'pending' AND id NOT IN (SELECT proposal_id FROM publishing)`,
      )
      .run(
        published ? 'published' : 'declined',
        published ? '' : decision.note,
        published ? decision.publishedKey : '',
        new Date(this.now()).toISOString(),
        by,
        id,
      );
    if (!changes) throw new GatewayError('NOT_FOUND');
  }

  private latest(userId: string, key: string) {
    return this.db
      .prepare(
        `SELECT digest, status, note, published_key FROM skill_proposals
         WHERE user_id = ? AND skill_key = ? AND status != 'withdrawn' ORDER BY rowid DESC LIMIT 1`,
      )
      .get(userId, key) as
      | { digest: string; status: Exclude<Status, 'withdrawn'>; note: string; published_key: string }
      | undefined;
  }

  close() {
    this.db.close();
  }
}
