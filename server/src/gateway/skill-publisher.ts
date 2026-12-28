// Organization Skills published and updated by administrators from the web, stored as immutable numbered
// versions under <dataRoot>/skills-org/versions/<n>/ with a live overlay pointer at <dataRoot>/skills-org/current.json.
// Mirrors KnowledgeEditor's versioning, audit, and privacy-gate model without modifying the pinned Harness submodule.
import type { SkillProposalStore } from './skill-proposals.ts';
import { rm, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { PERSONAL_SKILL_CHARS } from '../workspace/contract.ts';
import { PERSONAL_SKILL_PREFIX } from './personal-skills.ts';
import { GatewayError } from './runs.ts';

export const SKILL_LIMITS = {
  keyChars: 80,
  titleChars: 120,
  descriptionChars: 600,
  instructionsChars: PERSONAL_SKILL_CHARS,
  teams: 20,
  teamChars: 32,
  triggers: 20,
  triggerChars: 80,
  noteChars: 200,
};

export const SkillKeyPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;
const SAFE_OWNER = /^[a-z][a-z0-9-]{0,30}$/;
const VERSION_FILE = 'version.json';
const SKILLS_FILE = 'skills.json';
const CURRENT_FILE = 'current.json';

export const SkillOverrideSchema = z.object({
  key: z.string().regex(SkillKeyPattern),
  action: z.enum(['upsert', 'withdraw']),
  title: z.string().max(SKILL_LIMITS.titleChars).default(''),
  description: z.string().max(SKILL_LIMITS.descriptionChars).default(''),
  instructions: z.string().max(SKILL_LIMITS.instructionsChars).default(''),
  owner: z.string().max(31).default('common'),
  teams: z.array(z.string().max(SKILL_LIMITS.teamChars)).max(SKILL_LIMITS.teams).default([]),
  triggers: z.array(z.string().max(SKILL_LIMITS.triggerChars)).max(SKILL_LIMITS.triggers).default([]),
  versionLabel: z.string().max(40).default(''),
  updatedAt: z.string(),
  updatedBy: z.string(),
});

export type SkillOverride = z.infer<typeof SkillOverrideSchema>;

export type SkillPublishVersion = {
  version: number;
  publishedAt: string;
  by: string;
  note: string;
  skillCount: number;
};

export type SkillPublishInput = {
  key: string;
  title: string;
  description?: string;
  instructions: string;
  owner?: string;
  teams?: string[];
  triggers?: string[];
  note?: string;
};

const StoredMapSchema = z.record(z.string(), SkillOverrideSchema);

const cleanList = (values: string[] | undefined, maxItems: number, maxLen: number) =>
  [
    ...new Set(
      (values ?? [])
        .map((v) =>
          v
            .replace(/[\r\n\t]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
        )
        .filter(Boolean)
        .map((v) => v.slice(0, maxLen)),
    ),
  ].slice(0, maxItems);

export function validateSkillKey(raw: string): string {
  const key = raw.trim().toLowerCase();
  if (!SkillKeyPattern.test(key) || key.startsWith(PERSONAL_SKILL_PREFIX)) {
    throw new GatewayError('SKILL_INVALID');
  }
  return key;
}

export function cleanSkillInput(
  input: SkillPublishInput,
): Omit<SkillOverride, 'action' | 'updatedAt' | 'updatedBy' | 'versionLabel'> {
  const key = validateSkillKey(input.key);
  const title = input.title.replace(/\s+/g, ' ').trim();
  const description = (input.description ?? '').replace(/\s+/g, ' ').trim();
  const instructions = input.instructions.replace(/\r\n/g, '\n').trim();
  const owner = (input.owner ?? 'common').trim().toLowerCase() || 'common';
  if (!title || title.length > SKILL_LIMITS.titleChars) throw new GatewayError('SKILL_INVALID');
  if (description.length > SKILL_LIMITS.descriptionChars) throw new GatewayError('SKILL_INVALID');
  if (!instructions || instructions.length > SKILL_LIMITS.instructionsChars)
    throw new GatewayError('SKILL_INVALID');
  if (!SAFE_OWNER.test(owner)) throw new GatewayError('SKILL_INVALID');
  return {
    key,
    title,
    description,
    instructions,
    owner,
    teams: cleanList(input.teams, SKILL_LIMITS.teams, SKILL_LIMITS.teamChars),
    triggers: cleanList(input.triggers, SKILL_LIMITS.triggers, SKILL_LIMITS.triggerChars),
  };
}

async function writeJsonAtomic(path: string, data: unknown) {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, path);
}

export class SkillPublisher {
  private readonly root: string;
  private readonly now: () => number;
  private unresolved?: SkillProposalStore;
  private queue: Promise<unknown> = Promise.resolve();
  private cached?: { version?: number; overrides: Map<string, SkillOverride> };

  constructor(options: { dataRoot: string; now?: () => number }) {
    this.root = join(resolve(options.dataRoot), 'skills-org');
    this.now = options.now ?? Date.now;
  }

  private versionsDir() {
    return join(this.root, 'versions');
  }

  private versionDir(version: number) {
    return join(this.versionsDir(), String(version).padStart(4, '0'));
  }

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = async () => {
      if (this.unresolved) await this.recoverProposals(this.unresolved);
      return job();
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  private async versionNumbers(): Promise<number[]> {
    const names = await readdir(this.versionsDir()).catch(() => [] as string[]);
    return names
      .filter((name) => /^\d{4,}$/.test(name))
      .map(Number)
      .sort((a, b) => a - b);
  }

  private async loadCurrent(): Promise<{ version?: number; overrides: Map<string, SkillOverride> }> {
    if (this.cached) return this.cached;
    try {
      const parsed = JSON.parse(await readFile(join(this.root, CURRENT_FILE), 'utf8')) as {
        version?: unknown;
        skills?: unknown;
      };
      const map = StoredMapSchema.parse(parsed.skills ?? {});
      const overrides = new Map<string, SkillOverride>(Object.entries(map));
      const version = typeof parsed.version === 'number' && parsed.version >= 1 ? parsed.version : undefined;
      this.cached = { ...(version ? { version } : {}), overrides };
    } catch {
      this.cached = { overrides: new Map() };
    }
    return this.cached;
  }

  async currentVersion(): Promise<number | undefined> {
    return (await this.loadCurrent()).version;
  }

  async overrides(): Promise<Map<string, SkillOverride>> {
    const loaded = await this.loadCurrent();
    return new Map(loaded.overrides);
  }

  async history(limit = 50): Promise<{ current?: number; versions: SkillPublishVersion[] }> {
    const numbers = (await this.versionNumbers()).reverse().slice(0, limit);
    const versions = await Promise.all(
      numbers.map(async (n) => {
        try {
          return JSON.parse(
            await readFile(join(this.versionDir(n), VERSION_FILE), 'utf8'),
          ) as SkillPublishVersion;
        } catch {
          return undefined;
        }
      }),
    );
    const current = await this.currentVersion();
    return { ...(current ? { current } : {}), versions: versions.filter((v) => v !== undefined) };
  }

  // The atomic rename of current.json is the commit point. Reconcile before accepting requests.
  async recoverProposals(store: SkillProposalStore) {
    const claims = store.claims();
    if (!claims.length) return;
    const live = await readFile(join(this.root, CURRENT_FILE), 'utf8').then(
      (text) => JSON.parse(text),
      (error) => {
        if (error.code === 'ENOENT') return {};
        throw error;
      },
    );
    for (const claim of claims) {
      const committed = live.version === claim.version && live.proposalId === claim.id;
      // Never delete a committed version if an unexpected pointer needs operator review.
      if (!committed && live.version >= claim.version) throw new Error('SKILL_PUBLICATION_CONFLICT');
      if (!committed) await this.discardVersion(claim.version);
      store.finish(claim.id, committed);
    }
    this.unresolved = undefined;
  }

  private async discardVersion(version: number) {
    for (const name of [VERSION_FILE, SKILLS_FILE])
      await rm(join(this.versionDir(version), name), { force: true });
  }

  private async publishMap(
    nextMap: Record<string, SkillOverride>,
    by: string,
    note: string,
    proposal?: { id: string; store: SkillProposalStore; key: string },
  ): Promise<{ version: number; skillCount: number }> {
    const existing = await this.versionNumbers();
    const version = (existing.at(-1) ?? 0) + 1;
    const publishedAt = new Date(this.now()).toISOString();
    const dir = this.versionDir(version);
    const skillCount = Object.values(nextMap).filter((s) => s.action === 'upsert').length;
    const meta: SkillPublishVersion = {
      version,
      publishedAt,
      by,
      note: note.replace(/\s+/g, ' ').trim().slice(0, SKILL_LIMITS.noteChars),
      skillCount,
    };
    if (proposal) {
      proposal.store.reserve(proposal.id, proposal.key, by, version);
      this.unresolved = proposal.store;
    }
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeJsonAtomic(join(dir, SKILLS_FILE), nextMap);
      await writeJsonAtomic(join(dir, VERSION_FILE), meta);
      await writeJsonAtomic(join(this.root, CURRENT_FILE), {
        version,
        publishedAt,
        skills: nextMap,
        ...(proposal ? { proposalId: proposal.id } : {}),
      });
    } catch (error) {
      if (proposal) {
        await this.discardVersion(version);
        proposal.store.finish(proposal.id, false);
        this.unresolved = undefined;
      }
      throw error;
    }
    this.cached = { version, overrides: new Map(Object.entries(nextMap)) };
    if (proposal) proposal.store.finish(proposal.id, true);
    this.unresolved = undefined;
    return { version, skillCount };
  }

  save(
    input: SkillPublishInput,
    by: string,
    isEdit = false,
    proposal?: { id: string; store: SkillProposalStore },
  ): Promise<{ version: number; skill: SkillOverride }> {
    const clean = cleanSkillInput(input);
    return this.serial(async () => {
      const current = await this.loadCurrent();
      if (proposal && current.overrides.has(clean.key)) throw new GatewayError('SKILL_KEY_TAKEN');
      const nextMap: Record<string, SkillOverride> = Object.fromEntries(current.overrides.entries());
      const nextNum = ((await this.versionNumbers()).at(-1) ?? 0) + 1;
      const entry: SkillOverride = {
        ...clean,
        action: 'upsert',
        versionLabel: `web v${nextNum}`,
        updatedAt: new Date(this.now()).toISOString(),
        updatedBy: by,
      };
      nextMap[clean.key] = entry;
      const note = input.note?.trim() || `${isEdit ? 'อัปเดต Skill' : 'ออก Skill ใหม่'} ${clean.title}`;
      const result = await this.publishMap(nextMap, by, note, proposal && { ...proposal, key: clean.key });
      return { version: result.version, skill: entry };
    });
  }

  withdraw(rawKey: string, by: string): Promise<{ version: number }> {
    const key = validateSkillKey(rawKey);
    return this.serial(async () => {
      const current = await this.loadCurrent();
      const nextMap: Record<string, SkillOverride> = Object.fromEntries(current.overrides.entries());
      const existing = nextMap[key];
      const nextNum = ((await this.versionNumbers()).at(-1) ?? 0) + 1;
      nextMap[key] = {
        key,
        action: 'withdraw',
        title: existing?.title ?? key,
        description: '',
        instructions: '',
        owner: existing?.owner ?? 'common',
        teams: existing?.teams ?? [],
        triggers: existing?.triggers ?? [],
        versionLabel: `web v${nextNum}`,
        updatedAt: new Date(this.now()).toISOString(),
        updatedBy: by,
      };
      const result = await this.publishMap(nextMap, by, `เลิกใช้ Skill ${existing?.title ?? key}`);
      return { version: result.version };
    });
  }

  restore(version: number, by: string): Promise<{ version: number }> {
    return this.serial(async () => {
      const available = await this.versionNumbers();
      if (!available.includes(version)) throw new GatewayError('SKILL_VERSION_NOT_FOUND');
      const raw = JSON.parse(await readFile(join(this.versionDir(version), SKILLS_FILE), 'utf8'));
      const map = StoredMapSchema.parse(raw);
      const result = await this.publishMap(map, by, `ย้อนไปใช้รุ่น ${version}`);
      return { version: result.version };
    });
  }
}
