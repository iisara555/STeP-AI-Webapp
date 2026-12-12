// The start page headline ("เริ่มจากเรื่องไหนดี") that changes with use, as Desktop has it
// (harness desktop/electron/greetings.ts): once a day the organization's AI writes five short headlines from the
// person's profile and their own saved memories, and each visit shows the next one. It runs only after the person's
// OK, kept with their account; nothing is sent when they have no memories, when the privacy gate would need a human
// to look, or when they said no. Anything that fails keeps Desktop's fixed text, and a headline on screen never
// changes: a new batch is shown from the next visit.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  GREETING_SCHEMA,
  GREETING_SYSTEM,
  greetingFallback,
  parseGreetings,
} from '../../../harness/desktop/electron/greetings.ts';
import type { ProviderGrant } from '../workspace/contract.ts';
import type { Audit } from './audit.ts';
import type { MemoryStore } from './memories.ts';
import type { ProfileStore } from './profiles.ts';
import { UserJsonFile } from './user-json.ts';

export const GREETING_FALLBACK = greetingFallback('th');
/** At most this many AI calls per person per Thai day, however often their memories change. */
export const GREETING_TRIES_PER_DAY = 3;
const MEMORY_COUNT = 5;

const Stored = z.object({
  /** The person's answer to "use my memories for this headline"; absent until they answer. */
  consent: z.object({ on: z.boolean(), at: z.string() }).optional(),
  batch: z
    .object({
      fingerprint: z.string(),
      /** The day + context the last generation was started for: one try per day and context. */
      attempt: z.string(),
      headlines: z.array(z.string()).max(5),
      cursor: z.number().int().min(0),
      last: z.string().optional(),
    })
    .optional(),
  tries: z.object({ day: z.string(), count: z.number().int().min(0) }).optional(),
});
type Stored = z.infer<typeof Stored>;

/** Body of PUT /api/greeting: the person's answer, which they can change in Settings. */
export const GreetingConsent = z.object({ on: z.boolean() }).strict();

export type GreetingState = {
  /** The headline to show now, or null for Desktop's fixed text. */
  headline: string | null;
  /** True when there is something to personalise and the person has not answered yet. */
  ask: boolean;
  /** The person's answer; null before they give one. */
  on: boolean | null;
};

type Gate = (text: string) => {
  action: string;
  redactedText?: unknown;
  containsPersonalData?: boolean;
  classification?: string;
};

const thaiDay = (now: number) => new Date(now + 7 * 3600_000).toISOString().slice(0, 10);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const sendable = (action: string) => action === 'pass' || action === 'auto-mask';

export class GreetingService {
  private readonly file: UserJsonFile<Stored>;
  private readonly running = new Map<string, Promise<void>>();
  private readonly now: () => number;
  private readonly http: typeof fetch;

  constructor(
    private readonly options: {
      dataRoot: string;
      memories: Pick<MemoryStore, 'list'>;
      profiles: Pick<ProfileStore, 'get'>;
      ai: (ownerId: string) => ProviderGrant | Promise<ProviderGrant>;
      privacy: Gate;
      audit: Audit;
      now?: () => number;
      fetch?: typeof fetch;
      timeoutMs?: number;
    },
  ) {
    this.now = options.now ?? Date.now;
    this.http = options.fetch ?? fetch;
    this.file = new UserJsonFile(
      options.dataRoot,
      'greeting.json',
      (raw) => Stored.catch({}).parse(raw),
      () => ({}),
    );
  }

  /** One visit to the start page: the headline to show, and a new batch started in the background once a day. */
  async visit(who: { userId: string; email: string; name?: string }): Promise<GreetingState> {
    const stored = await this.file.read(who.userId);
    const on = stored.consent?.on ?? null;
    const context = await this.context(who);
    if (!context) return { headline: null, ask: false, on };
    if (on !== true) return { headline: null, ask: on === null, on };
    const key = hash([context.fingerprint, thaiDay(this.now())].join('\0'));
    let headline: string | null = null;
    let refresh = false;
    await this.file.change(who.userId, (value) => {
      let batch = value.batch;
      if (batch?.fingerprint !== context.fingerprint)
        batch = { fingerprint: context.fingerprint, attempt: '', headlines: [], cursor: 0 };
      // Cached lines are checked again against today's privacy gate and names.
      const lines = batch.headlines.filter(
        (text) => this.parse(JSON.stringify({ headlines: [text] }), context.names).length,
      );
      if (lines.length) {
        let index = batch.cursor % lines.length;
        if (lines[index] === batch.last && lines.length > 1) index = (index + 1) % lines.length;
        headline = lines[index];
        batch.cursor = (index + 1) % lines.length;
        batch.last = headline;
      }
      const day = thaiDay(this.now());
      const tries = value.tries?.day === day ? value.tries.count : 0;
      if (batch.attempt !== key && tries < GREETING_TRIES_PER_DAY && !this.running.has(who.userId)) {
        refresh = true;
        batch.attempt = key;
        value.tries = { day, count: tries + 1 };
      }
      value.batch = batch;
    });
    if (refresh) this.start(who, context, key);
    return { headline, ask: false, on };
  }

  /** The person's answer alone, for the switch in Settings: reading it never calls the AI. */
  async answer(userId: string): Promise<{ on: boolean | null }> {
    return { on: (await this.file.read(userId)).consent?.on ?? null };
  }

  /** The person's answer to the question on the start page, or the switch in Settings. */
  async consent(userId: string, on: boolean): Promise<{ on: boolean }> {
    await this.file.change(userId, (value) => {
      value.consent = { on, at: new Date(this.now()).toISOString() };
      // Saying no also forgets the headlines written from their memories.
      if (!on) delete value.batch;
    });
    this.options.audit({ actor: userId, action: 'greeting.consent', outcome: on ? 'on' : 'off' });
    return { on };
  }

  /** Finished background work, for tests and shutdown. */
  async settled() {
    await Promise.allSettled([...this.running.values()]);
  }

  /** Lines the app may show: Desktop's checks, then the privacy gate must find nothing at all in them. */
  private parse(reply: string, names: string[]) {
    return parseGreetings(
      reply,
      names,
      (text) => {
        const scan = this.options.privacy(text);
        return (
          scan.action === 'pass' &&
          scan.redactedText === text &&
          !scan.containsPersonalData &&
          !['restricted', 'secret'].includes(scan.classification ?? '')
        );
      },
      'th',
    );
  }

  /**
   * What the AI may see: the profile's tone and team and up to five of the person's own memories, each through the
   * privacy gate (masked text only; a memory that needs a human to look is left out). Undefined = nothing to use.
   */
  private async context(who: { userId: string; email: string; name?: string }) {
    const [profile, memories] = await Promise.all([
      this.options.profiles.get(who.userId),
      this.options.memories.list(who.userId),
    ]);
    const now = this.now();
    const chosen: { type: string; text: string }[] = [];
    for (const m of memories
      .filter((m) => !m.expires_at || Date.parse(m.expires_at) > now)
      .sort(
        (a, b) =>
          Number(b.kind === 'preference') - Number(a.kind === 'preference') ||
          b.updated_at.localeCompare(a.updated_at),
      )) {
      if (chosen.length >= MEMORY_COUNT) break;
      const scan = this.options.privacy(`${m.title}\n${m.body}`.slice(0, 800));
      if (sendable(scan.action) && typeof scan.redactedText === 'string')
        chosen.push({ type: m.kind, text: scan.redactedText });
    }
    if (!chosen.length) return undefined;
    const input = JSON.stringify({
      language: 'Thai',
      profile: profile
        ? {
            role: String(profile.team || '').slice(0, 300),
            personality: String(profile.personality || '').slice(0, 100),
            assistantTone: String(profile.assistant_tone || '').slice(0, 300),
          }
        : {},
      memories: chosen,
    });
    const reviewed = this.options.privacy(input);
    if (!sendable(reviewed.action) || typeof reviewed.redactedText !== 'string') return undefined;
    const grant = await this.options.ai(who.userId);
    return {
      input: reviewed.redactedText,
      fingerprint: hash(JSON.stringify([grant.baseUrl, grant.model, reviewed.redactedText])),
      grant,
      names: [profile?.display_name ?? '', who.name ?? '', who.email.split('@')[0] ?? ''],
    };
  }

  private start(
    who: { userId: string; email: string; name?: string },
    context: NonNullable<Awaited<ReturnType<GreetingService['context']>>>,
    key: string,
  ) {
    const task = (async () => {
      let outcome = 'failed';
      try {
        const reply = await this.ask(context.grant, context.input);
        const headlines = this.parse(reply, context.names);
        if (headlines.length !== 5) {
          outcome = 'rejected';
          return;
        }
        // A consent withdrawn or a memory changed while the AI wrote: the batch is dropped.
        const current = await this.context(who);
        const stored = await this.file.read(who.userId);
        if (stored.consent?.on !== true || current?.fingerprint !== context.fingerprint) {
          outcome = 'stale';
          return;
        }
        await this.file.change(who.userId, (value) => {
          if (value.batch?.attempt !== key) return;
          // Keep the last shown line, so the next visit cannot repeat it.
          value.batch = {
            fingerprint: context.fingerprint,
            attempt: key,
            headlines,
            cursor: 0,
            last: value.batch.last,
          };
        });
        outcome = 'written';
      } catch {
        // One try per day and context; the fixed text stays.
      } finally {
        // Who and what happened only: the audit never holds a memory or a headline.
        this.options.audit({ actor: who.userId, action: 'greeting.generate', outcome });
        this.running.delete(who.userId);
      }
    })();
    this.running.set(who.userId, task);
  }

  /** One short JSON answer from the organization's AI, with the person's own token (as receipts.ts asks). */
  private async ask(grant: ProviderGrant, input: string) {
    const response = await this.http(`${grant.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(grant.token ? { Authorization: `Bearer ${grant.token}` } : {}),
      },
      body: JSON.stringify({
        model: grant.model,
        stream: false,
        max_tokens: 1200,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: `${GREETING_SYSTEM}\nJSON schema: ${JSON.stringify(GREETING_SCHEMA)}`,
          },
          { role: 'user', content: `<memory_context>\n${input}\n</memory_context>` },
        ],
      }),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 60_000),
    });
    if (!response.ok) throw new Error('GREETING_AI_FAILED');
    const data = (await response.json().catch(() => null)) as {
      choices?: { message?: { content?: unknown } }[];
    } | null;
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('GREETING_AI_FAILED');
    // Some models wrap JSON in a code fence; take the object itself.
    const start = content.indexOf('{'),
      end = content.lastIndexOf('}');
    return start >= 0 && end > start ? content.slice(start, end + 1) : content;
  }
}
