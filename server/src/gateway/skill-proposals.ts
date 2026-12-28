// "เสนอให้องค์กรใช้": the Skills employees offer to the organization, waiting for an administrator. Desktop posts them
// to a shared Apps Script sheet; the web keeps them on the Gateway, where the administrator reads, publishes or
// declines them on the same page that manages the organization's Skills. The proposer sees only their own.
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
    if (path !== ':memory:') closeSync(openSync(path, 'a', 0o600));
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

  /** Takes back what still waits, when the Skill is deleted or a newer text is proposed. */
  withdraw(userId: string, key: string) {
    this.db
      .prepare(
        `UPDATE skill_proposals SET status = 'withdrawn', decided_at = ?
         WHERE user_id = ? AND skill_key = ? AND status = 'pending'`,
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
         WHERE id = ? AND status = 'pending'`,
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
