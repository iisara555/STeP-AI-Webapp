import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { normalizeSkillText } from '../../../harness/src/modules/packs/index.js';
import { evaluatePrivacyGate } from '../../../harness/src/modules/privacy/index.js';
import { PERSONAL_SKILL_CHARS } from '../../../packages/harness-core/src/contracts.ts';
import { parse, UserId } from '../workspace/contract.ts';
import { GatewayError } from './runs.ts';
import type { SkillView } from './skills.ts';

export const PERSONAL_SKILL_PREFIX = 'personal-';
export const ImportPersonalSkill = z.object({
  text: z.string().trim().min(1).max(PERSONAL_SKILL_CHARS),
  fileName: z.string().max(120).default(''),
});

export class PersonalSkillStore {
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly root: string) {}

  async list(userId: string): Promise<SkillView[]> {
    return (await this.read(userId)).map((skill) => ({ ...skill, instructions: '' }));
  }

  async get(userId: string, key: string): Promise<SkillView | undefined> {
    return (await this.read(userId)).find((skill) => skill.skill_key === key);
  }

  async add(userId: string, input: z.infer<typeof ImportPersonalSkill>) {
    const fallbackName = input.fileName.replace(/\.(?:md|markdown|txt)$/i, '');
    const normalized = normalizeSkillText(input.text, { fallbackName });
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
    const key = PERSONAL_SKILL_PREFIX + normalized.id;
    const skill: SkillView = {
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
      metadata: { personal: true, owner: 'personal' },
      source_version: 'Skill ส่วนตัว',
    };
    const previous = this.pending.get(userId) ?? Promise.resolve();
    const write = previous
      .catch(() => {})
      .then(async () => {
        const rows = await this.read(userId);
        if (rows.some((row) => row.skill_key === key)) throw new GatewayError('PERSONAL_SKILL_EXISTS');
        if (rows.length >= 50) throw new GatewayError('PERSONAL_SKILL_LIMIT');
        const path = this.path(userId);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        const temporary = `${path}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify([...rows, skill]), { mode: 0o600, flag: 'wx' });
          await rename(temporary, path);
        } finally {
          await rm(temporary, { force: true });
        }
      });
    this.pending.set(userId, write);
    try {
      await write;
      return { ...skill, instructions: '' };
    } finally {
      if (this.pending.get(userId) === write) this.pending.delete(userId);
    }
  }

  private path(userId: string) {
    return join(resolve(this.root), 'users', parse(UserId, userId, 'INVALID_ID'), 'personal-skills.json');
  }

  private async read(userId: string): Promise<SkillView[]> {
    try {
      return JSON.parse(await readFile(this.path(userId), 'utf8')) as SkillView[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
}
