// "Skill ของฉัน": the organization's AI writes the file, as STeP Desktop does (harness desktop/electron/skill-draft.ts
// and skill-fix.ts hold the prompts). It turns the employee's own description of their work into a Skill, or moves an
// existing one under the Standard's headings. One request, masked, no tools; the reply is only a preview, and nothing
// is saved until the person reads it and chooses to.
import { z } from 'zod';
import { skillTextNamed, normalizeSkillText } from '../../../harness/src/modules/packs/index.js';
import {
  parseSkillDraft,
  SKILL_DRAFT_SYSTEM,
  skillDraftInput,
} from '../../../harness/desktop/electron/skill-draft.ts';
import {
  SKILL_FIX_SYSTEM,
  skillFixCoverage,
  skillFixInput,
} from '../../../harness/desktop/electron/skill-fix.ts';
import type { ProviderGrant } from '../workspace/contract.ts';
import { PERSONAL_SKILL_PREFIX, reviewSkill, skillFile, skillFixes } from './personal-skills.ts';
import { GatewayError } from './runs.ts';
import type { SkillView } from './skills.ts';

export const DraftSkill = z.object({
  task: z.string().trim().min(1).max(2000),
  steps: z.string().trim().min(1).max(6000),
  example: z.string().trim().max(6000).default(''),
});

type Services = {
  ai: (owner: string) => ProviderGrant;
  /** Counts against the person's daily questions, like every other AI request. */
  reserve: (owner: string) => void;
  privacy: (text: string) => { action: string; redactedText?: unknown };
  fetch?: typeof fetch;
};

export class SkillWriter {
  private readonly busy = new Set<string>();
  constructor(private readonly services: Services) {}

  /** A new Skill from the three answers, under a name the person does not use yet. */
  async draft(owner: string, answers: z.infer<typeof DraftSkill>, taken: string[]) {
    const reply = await this.write(owner, SKILL_DRAFT_SYSTEM, skillDraftInput(answers));
    return this.reading(() => {
      const skill = normalizeSkillText(reply, { fallbackName: 'my-skill' });
      let id = skill.id;
      for (let n = 2; taken.includes(PERSONAL_SKILL_PREFIX + id); n++) id = `${skill.id.slice(0, 60)}-${n}`;
      const text = skillTextNamed(skill.text, id);
      return { text, review: reviewSkill(text) };
    });
  }

  /** The same Skill under the Standard's headings, with the original lines the rewrite dropped. */
  async fix(owner: string, skill: SkillView) {
    const before = skillFile(skill);
    const findings = skillFixes(reviewSkill(before));
    if (!findings.length) throw new GatewayError('SKILL_FIX_UNAVAILABLE');
    const reply = await this.write(owner, SKILL_FIX_SYSTEM, skillFixInput(before, findings));
    return this.reading(() => {
      const text = skillTextNamed(reply, skill.skill_key.slice(PERSONAL_SKILL_PREFIX.length));
      return {
        text,
        review: reviewSkill(text),
        coverage: skillFixCoverage(before, text),
      };
    });
  }

  private reading<T>(read: () => T): T {
    try {
      return read();
    } catch {
      throw new GatewayError('SKILL_DRAFT_INVALID');
    }
  }

  private async write(owner: string, system: string, input: string) {
    if (this.busy.has(owner)) throw new GatewayError('SKILL_DRAFT_BUSY');
    this.busy.add(owner);
    try {
      const reviewed = this.services.privacy(input);
      if (!['pass', 'auto-mask'].includes(reviewed.action) || typeof reviewed.redactedText !== 'string')
        throw new GatewayError('PERSONAL_SKILL_PRIVATE_TEXT');
      const grant = this.services.ai(owner);
      this.services.reserve(owner);
      const http = this.services.fetch ?? fetch;
      const response = await http(grant.baseUrl.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          ...(grant.token ? { Authorization: 'Bearer ' + grant.token } : {}),
        },
        signal: AbortSignal.timeout(180_000),
        body: JSON.stringify({
          model: grant.model,
          stream: false,
          // A full-length Skill (18,000 Thai characters) has to fit whole; a reply cut short is refused below.
          max_tokens: Math.min(grant.maxOutputTokens ?? 8192, 24_000),
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: reviewed.redactedText },
          ],
        }),
      }).catch(() => {
        throw new GatewayError('AI_SERVICE_ERROR');
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new GatewayError(response.status === 429 ? 'AI_QUOTA' : 'AI_SERVICE_ERROR');
      }
      const data = (await response.json().catch(() => null)) as {
        choices?: { finish_reason?: string; message?: { content?: unknown } }[];
      } | null;
      const answer = data?.choices?.[0];
      const content = answer?.message?.content;
      if (typeof content !== 'string' || answer?.finish_reason === 'length')
        throw new GatewayError('SKILL_DRAFT_INVALID');
      return this.reading(() => parseSkillDraft(content));
    } finally {
      this.busy.delete(owner);
    }
  }
}
