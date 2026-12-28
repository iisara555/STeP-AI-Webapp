import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  normalizeSkillText,
  reviewPack,
  skillTextNamed,
  type PackReview,
} from '../../../harness/src/modules/packs/index.js';
import { evaluatePrivacyGate } from '../../../harness/src/modules/privacy/index.js';
import { PERSONAL_SKILL_CHARS } from '../workspace/contract.ts';
import { GatewayError } from './runs.ts';
import type { SkillView } from './skills.ts';
import { UserJsonFile } from './user-json.ts';

export const PERSONAL_SKILL_PREFIX = 'personal-';
export const ImportPersonalSkill = z.object({
  text: z.string().trim().min(1).max(PERSONAL_SKILL_CHARS),
  fileName: z.string().max(120).default(''),
});
export const Digest = z.string().regex(/^[0-9a-f]{64}$/);
/** The whole file: its instructions keep the import limit, and the header needs a little room of its own. */
export const ReplacePersonalSkill = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .max(PERSONAL_SKILL_CHARS + 1000),
  digest: Digest,
});

/** The SKILL.md a saved Skill stands for, as the review, the AI and the editor read it. */
export function skillFile(skill: SkillView) {
  const version = skill.metadata.standardVersion;
  return [
    '---',
    `name: ${skill.skill_key.slice(PERSONAL_SKILL_PREFIX.length)}`,
    `description: ${skill.description}`,
    ...(version ? [`standardVersion: ${String(version)}`] : []),
    '---',
    '',
    skill.instructions,
    '',
  ].join('\n');
}

/** Names one exact text of a Skill, so a save or a proposal can only be about what the person was looking at. */
export const skillDigest = (skill: SkillView) => createHash('sha256').update(skillFile(skill)).digest('hex');

/** The Harness's own review of a staff-made Skill: the Standard's headings, then the safety rules. */
export function reviewSkill(text: string): PackReview {
  return reviewPack(
    { skills: [{ id: 'skill', path: 'SKILL.md' }] },
    new Map([['SKILL.md', Buffer.from(text)]]),
  );
}

/**
 * What the AI may restructure: findings about the Standard, never a file with a safety failure, because the AI must
 * not be the one to clean up an unsafe instruction (as on Desktop). A too long file needs a person to split it.
 */
export function skillFixes(review: PackReview) {
  if (review.findings.some((f) => f.area === 'safety' && f.level === 'fail')) return [];
  return review.findings.filter((f) => f.area === 'standard' && f.code !== 'standard.length');
}

function readSkill(normalized: { id: string; text: string }): SkillView {
  const front = normalized.text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  const instructions = (front ? normalized.text.slice(front[0].length) : normalized.text).trim();
  if (!instructions || instructions.length > PERSONAL_SKILL_CHARS) throw new GatewayError('INVALID_INPUT');
  const privacy = evaluatePrivacyGate(normalized.text);
  if (privacy.action !== 'pass' || privacy.containsPersonalData || privacy.redactedText !== normalized.text)
    throw new GatewayError('PERSONAL_SKILL_PRIVATE_TEXT');
  const description = front?.[1]
    .match(/^description:\s*([^\r\n]+)/m)?.[1]
    ?.trim()
    .replace(/^["']|["']$/g, '');
  const standardVersion = Number(front?.[1].match(/^standardVersion:\s*["']?([23])["']?\s*$/m)?.[1]);
  const key = PERSONAL_SKILL_PREFIX + normalized.id;
  return {
    id: key,
    skill_key: key,
    title:
      instructions
        .match(/^#\s+(.+)$/m)?.[1]
        .trim()
        .slice(0, 120) || normalized.id,
    description: (description && !/^[|>]/.test(description)
      ? description
      : instructions.split('\n')[0]
    ).slice(0, 200),
    instructions,
    metadata: { personal: true, owner: 'personal', ...(standardVersion ? { standardVersion } : {}) },
    source_version: 'Skill ส่วนตัว',
  };
}

/** A text the Harness cannot read as a Skill is the person's input to correct, not a server fault. */
function normalized<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof Error && error.message === 'PACK_SKILL_INVALID')
      throw new GatewayError('INVALID_INPUT');
    throw error;
  }
}

export class PersonalSkillStore {
  private readonly file: UserJsonFile<SkillView[]>;

  constructor(root: string) {
    this.file = new UserJsonFile(
      root,
      'personal-skills.json',
      (raw) => raw as SkillView[],
      () => [],
    );
  }

  async list(userId: string): Promise<SkillView[]> {
    return (await this.file.read(userId)).map((skill) => ({ ...skill, instructions: '' }));
  }

  async get(userId: string, key: string): Promise<SkillView | undefined> {
    return (await this.file.read(userId)).find((skill) => skill.skill_key === key);
  }

  add(userId: string, input: z.infer<typeof ImportPersonalSkill>) {
    const fallbackName = input.fileName.replace(/\.(?:md|markdown|txt)$/i, '');
    const skill = readSkill(normalized(() => normalizeSkillText(input.text, { fallbackName })));
    return this.file.change(userId, (rows) => {
      if (rows.some((row) => row.skill_key === skill.skill_key))
        throw new GatewayError('PERSONAL_SKILL_EXISTS');
      if (rows.length >= 50) throw new GatewayError('PERSONAL_SKILL_LIMIT');
      rows.push(skill);
      return { ...skill, instructions: '' };
    });
  }

  /** Saves a new text over one Skill. Its command stays the same, and a change made meanwhile is never lost. */
  replace(userId: string, key: string, input: z.infer<typeof ReplacePersonalSkill>) {
    const id = key.slice(PERSONAL_SKILL_PREFIX.length);
    const skill = readSkill({ id, text: normalized(() => skillTextNamed(input.text, id)) });
    return this.file.change(userId, (rows) => {
      const at = rows.findIndex((row) => row.skill_key === key);
      if (at < 0) throw new GatewayError('SKILL_NOT_FOUND');
      if (skillDigest(rows[at]) !== input.digest) throw new GatewayError('PERSONAL_SKILL_CHANGED');
      rows[at] = skill;
      return { ...skill, instructions: '' };
    });
  }

  remove(userId: string, key: string) {
    return this.file.change(userId, (rows) => {
      const at = rows.findIndex((row) => row.skill_key === key);
      if (at < 0) throw new GatewayError('SKILL_NOT_FOUND');
      rows.splice(at, 1);
      return { removed: true };
    });
  }
}
