import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ActiveAssistantState } from '@step/harness-core/contracts';
import type { Audit } from './audit.ts';
import type { GoogleService } from './google.ts';
import { codeOf, GatewayError } from './runs.ts';
import { UserJsonFile } from './user-json.ts';

const DAY = 86_400_000;
const MAX_PAGES = 8;
const MAX_SUGGESTIONS = 20;
const Event = z.object({
  id: z.string(),
  summary: z.string().optional(),
  status: z.string().optional(),
  transparency: z.string().optional(),
  start: z.object({ dateTime: z.iso.datetime({ offset: true }).optional(), date: z.iso.date().optional() }),
  end: z.object({ dateTime: z.iso.datetime({ offset: true }).optional(), date: z.iso.date().optional() }),
  attendees: z
    .array(z.object({ self: z.boolean().optional(), responseStatus: z.string().optional() }))
    .optional(),
});
const Page = z.object({ items: z.array(z.unknown()).default([]), nextPageToken: z.string().optional() });
const EventSummary = z.object({
  title: z.string(),
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  allDay: z.boolean(),
});
const Suggestion = z.object({
  id: z.string(),
  kind: z.enum(['overlap', 'invitation']),
  events: z.array(EventSummary),
});
const Settings = z.object({
  consent: z.object({ id: z.string(), grant: z.string(), email: z.string() }).optional(),
  lastCheck: z
    .object({ at: z.iso.datetime(), outcome: z.enum(['complete', 'partial', 'failed']) })
    .optional(),
  suggestions: z.array(Suggestion).default([]),
  dismissed: z.record(z.string(), z.iso.datetime()).default({}),
});
type Settings = z.infer<typeof Settings>;
type Consent = NonNullable<Settings['consent']>;
type Suggestion = z.infer<typeof Suggestion>;
type CalendarEvent = z.infer<typeof EventSummary> & { key: string; busy: boolean; waiting: boolean };

const thaiDate = (now: number) => new Date(now + 7 * 3_600_000).toISOString();
const stamp = (event: z.infer<typeof Event>['start']) =>
  Date.parse(event.dateTime ?? (event.date ? `${event.date}T00:00:00+07:00` : ''));
const expired = (suggestion: Suggestion, now: string) => suggestion.events.some((event) => event.end <= now);
const findingId = (...values: string[]) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32);

function calendarEvent(raw: unknown, from: number, to: number): CalendarEvent | undefined {
  const parsed = Event.safeParse(raw);
  if (!parsed.success || parsed.data.status === 'cancelled') return;
  const event = parsed.data;
  const response = event.attendees?.find((person) => person.self)?.responseStatus;
  if (response === 'declined') return;
  const start = stamp(event.start);
  const end = stamp(event.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || end <= from || start >= to) return;
  const allDay = !event.start.dateTime;
  return {
    key: findingId(event.id, String(start), String(end)),
    title: event.summary?.replace(/\s+/gu, ' ').trim().slice(0, 160) || '',
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    allDay,
    busy: !allDay && event.transparency !== 'transparent',
    waiting: response === 'needsAction',
  };
}

function suggestionsFor(events: Map<string, CalendarEvent>) {
  const ordered = [...events.values()].sort(
    (a, b) => a.start.localeCompare(b.start) || a.key.localeCompare(b.key),
  );
  const found: Suggestion[] = [];
  function add(kind: Suggestion['kind'], matches: CalendarEvent[]) {
    found.push({
      id: findingId(kind, ...matches.map((event) => event.key)),
      kind,
      events: matches.map(({ key: _key, busy: _busy, waiting: _waiting, ...event }) => event),
    });
  }
  for (const [index, event] of ordered.entries()) {
    if (event.waiting) add('invitation', [event]);
    if (event.busy) {
      for (let next = index + 1; next < ordered.length; next++) {
        const other = ordered[next];
        if (other.start >= event.end || found.length >= MAX_SUGGESTIONS) break;
        if (other.busy) add('overlap', [event, other]);
      }
    }
    if (found.length >= MAX_SUGGESTIONS) break;
  }
  return found;
}

/** One daily primary-calendar check for each person who opted in. The client only reads the results. */
export class ActiveAssistant {
  private readonly file: UserJsonFile<Settings>;
  private currentSweep?: Promise<void>;
  private readonly now: () => number;

  constructor(
    private readonly options: {
      dataRoot: string;
      google: Pick<GoogleService, 'connection' | 'read'>;
      invited: (email: string) => Promise<boolean>;
      audit: Audit;
      now?: () => number;
    },
  ) {
    this.now = options.now ?? Date.now;
    this.file = new UserJsonFile(
      options.dataRoot,
      'active-assistant.json',
      (raw) => Settings.parse(raw),
      () => Settings.parse({}),
    );
  }

  private async grant(userId: string, email: string) {
    const connection = await this.options.google.connection(userId);
    if (connection?.email !== email || !(await this.options.invited(email))) return;
    if (connection.services.includes('calendar-read') || connection.services.includes('calendar'))
      return connection.activeReadGeneration;
  }

  async state(userId: string, email: string): Promise<ActiveAssistantState> {
    const [settings, grant] = await Promise.all([this.file.read(userId), this.grant(userId, email)]);
    const enabled = Boolean(grant && settings.consent?.grant === grant && settings.consent.email === email);
    const now = new Date(this.now()).toISOString();
    return {
      available: Boolean(grant),
      enabled,
      lastCheck: enabled ? (settings.lastCheck ?? null) : null,
      suggestions: enabled
        ? settings.suggestions.filter((item) => !expired(item, now) && !settings.dismissed[item.id])
        : [],
    };
  }

  async setEnabled(userId: string, email: string, enabled: boolean) {
    const grant = enabled ? await this.grant(userId, email) : undefined;
    if (enabled && !grant) throw new GatewayError('GOOGLE_NOT_CONNECTED');
    await this.file.change(userId, (settings) => {
      if (grant && settings.consent?.grant === grant && settings.consent.email === email) return;
      delete settings.lastCheck;
      settings.suggestions = [];
      settings.dismissed = {};
      settings.consent = grant ? { id: randomUUID(), grant, email } : undefined;
    });
    this.options.audit({
      actor: userId,
      action: 'assistant.opt-in',
      outcome: enabled ? 'enabled' : 'disabled',
    });
    return this.state(userId, email);
  }

  async dismiss(userId: string, email: string, id: string) {
    const grant = await this.grant(userId, email);
    await this.file.change(userId, (settings) => {
      if (!grant || settings.consent?.grant !== grant || settings.consent.email !== email) return;
      const suggestion = settings.suggestions.find((item) => item.id === id);
      if (suggestion) settings.dismissed[id] = suggestion.events.map((event) => event.end).sort()[0];
    });
    return this.state(userId, email);
  }

  sweep(): Promise<void> {
    return (this.currentSweep ??= this.checkDue().finally(() => {
      this.currentSweep = undefined;
    }));
  }

  private async checkDue() {
    const now = this.now();
    if (thaiDate(now).slice(11, 16) < '08:30') return;
    for (const userId of await this.file.users()) {
      try {
        const settings = await this.file.read(userId);
        if (!settings.consent) continue;
        if ((await this.grant(userId, settings.consent.email)) !== settings.consent.grant) {
          const consentId = settings.consent.id;
          await this.file.change(userId, (latest) => {
            if (latest.consent?.id !== consentId) return;
            delete latest.consent;
            delete latest.lastCheck;
            latest.suggestions = [];
            latest.dismissed = {};
          });
          continue;
        }
        if (
          settings.lastCheck &&
          thaiDate(Date.parse(settings.lastCheck.at)).slice(0, 10) === thaiDate(now).slice(0, 10)
        )
          continue;
        await this.check(userId, settings.consent, now);
      } catch (error) {
        this.options.audit({
          actor: userId,
          action: 'assistant.scan',
          outcome: 'failed',
          code: codeOf(error),
        });
      }
    }
  }

  private async check(userId: string, consent: Consent, now: number) {
    const timeMin = new Date(now).toISOString();
    const timeMax = new Date(now + 7 * DAY).toISOString();
    const events = new Map<string, CalendarEvent>();
    const tokens = new Set<string>();
    let pageToken: string | undefined;
    let outcome: NonNullable<Settings['lastCheck']>['outcome'] = 'complete';
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const active = await this.file.read(userId);
        if (active.consent?.id !== consent.id || (await this.grant(userId, consent.email)) !== consent.grant)
          return;
        const data = Page.parse(
          await this.options.google.read(
            userId,
            {
              operation: 'calendar.events',
              params: { calendarId: 'primary', timeMin, timeMax, ...(pageToken ? { pageToken } : {}) },
            },
            consent.grant,
          ),
        );
        for (const raw of data.items) {
          const event = calendarEvent(raw, now, now + 7 * DAY);
          if (event) events.set(event.key, event);
        }
        pageToken = data.nextPageToken;
        if (!pageToken || tokens.has(pageToken)) break;
        tokens.add(pageToken);
      }
      if (pageToken) outcome = 'partial';
    } catch (error) {
      outcome = events.size ? 'partial' : 'failed';
      this.options.audit({ actor: userId, action: 'assistant.scan', outcome, code: codeOf(error) });
    }
    if ((await this.grant(userId, consent.email)) !== consent.grant) return;
    await this.file.change(userId, (settings) => {
      if (settings.consent?.id !== consent.id) return;
      settings.lastCheck = { at: timeMin, outcome };
      if (outcome !== 'failed') settings.suggestions = suggestionsFor(events);
      for (const [id, until] of Object.entries(settings.dismissed)) {
        if (until <= timeMin) delete settings.dismissed[id];
      }
    });
  }
}
