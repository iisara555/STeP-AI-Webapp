// "สรุปเช้านี้" in Cloud Workspace, as Desktop has it (desktop/electron/morning-brief.ts and main.ts): one card a day
// on the chat home with today's Calendar and Google Tasks. Reading needs the person's OK each day, or an every-day OK
// tied to the Google connection it was given for. The summary is Desktop's own (summarizeDay): no AI call, and the day's
// brief is kept in memory only.
import { z } from 'zod';
import {
  briefDay,
  readMorningBrief,
  type MorningBrief,
} from '../../../harness/desktop/electron/morning-brief.ts';
import type { Audit } from './audit.ts';
import { codeOf, GatewayError } from './runs.ts';
import type { GoogleService } from './google.ts';
import { UserJsonFile } from './user-json.ts';

const Settings = z.object({
  enabled: z.boolean().optional(),
  time: z.string().optional(),
  dismissed: z.string().optional(),
  /** The connection an every-day OK was given for; a new connection asks again. */
  remembered: z.string().optional(),
});
type Settings = z.infer<typeof Settings>;
export const BriefSettings = z.object({
  enabled: z.boolean().optional(),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  /** Only false: an every-day OK is given by reading with it ticked. */
  remembered: z.literal(false).optional(),
});

export type BriefState = {
  available: boolean;
  enabled: boolean;
  time: string;
  account?: string;
  tasks: boolean;
  rememberAllowed: boolean;
  remembered: boolean;
  due: boolean;
  brief?: MorningBrief;
};

const DEFAULT_TIME = '09:00';
const thaiClock = (now: number) => new Date(now + 7 * 3600_000).toISOString().slice(11, 16);

export class MorningBriefService {
  private readonly file: UserJsonFile<Settings>;
  private readonly today = new Map<string, { date: string; connectedAt: string; brief: MorningBrief }>();

  constructor(
    private readonly options: { dataRoot: string; google: GoogleService; audit: Audit; now?: () => number },
  ) {
    this.file = new UserJsonFile(
      options.dataRoot,
      'morning-brief.json',
      (raw) => Settings.parse(raw),
      () => ({}),
    );
  }

  private get now() {
    return (this.options.now ?? Date.now)();
  }

  async state(userId: string): Promise<BriefState> {
    const [settings, connection] = await Promise.all([
      this.file.read(userId),
      this.options.google.connection(userId),
    ]);
    const available = Boolean(
      connection?.services.includes('calendar-read') || connection?.services.includes('calendar'),
    );
    const { date } = briefDay(this.now);
    const time = settings.time || DEFAULT_TIME;
    const enabled = settings.enabled !== false;
    const cached = this.today.get(userId);
    const brief =
      cached && connection && cached.date === date && cached.connectedAt === connection.connectedAt
        ? cached.brief
        : undefined;
    return {
      available,
      enabled,
      time,
      ...(connection ? { account: connection.email } : {}),
      tasks: Boolean(connection?.services.includes('tasks-read') || connection?.services.includes('tasks')),
      rememberAllowed: true,
      remembered: Boolean(connection && settings.remembered === connection.connectedAt),
      due: available && enabled && thaiClock(this.now) >= time && settings.dismissed !== date,
      ...(brief ? { brief } : {}),
    };
  }

  /** Reads today's Calendar and Tasks; pressing the button is the OK, ticking "every day" keeps it for this connection. */
  async run(userId: string, remember: boolean): Promise<BriefState> {
    const connection = await this.options.google.connection(userId);
    if (!connection?.services.includes('calendar-read') && !connection?.services.includes('calendar'))
      throw new GatewayError('GOOGLE_NOT_CONNECTED');
    const tasks = connection.services.includes('tasks-read') || connection.services.includes('tasks');
    try {
      const brief = await readMorningBrief(async (request) => {
        // Without Tasks granted the reader still counts Calendar and says Tasks was not read.
        if (request.operation !== 'calendar.events' && !tasks) throw new Error('GOOGLE_SCOPE_MISSING');
        return { data: await this.options.google.read(userId, request) };
      }, this.now);
      this.today.set(userId, { date: brief.date, connectedAt: connection.connectedAt, brief });
      if (remember) await this.file.change(userId, (s) => void (s.remembered = connection.connectedAt));
      this.options.audit({ actor: userId, action: 'brief.read', outcome: 'read' });
    } catch (error) {
      this.options.audit({ actor: userId, action: 'brief.read', outcome: 'failed', code: codeOf(error) });
      throw error;
    }
    return this.state(userId);
  }

  async dismiss(userId: string) {
    const { date } = briefDay(this.now);
    await this.file.change(userId, (s) => void (s.dismissed = date));
    this.today.delete(userId);
    return this.state(userId);
  }

  async settings(userId: string, input: z.infer<typeof BriefSettings>) {
    await this.file.change(userId, (s) => {
      if (input.enabled !== undefined) s.enabled = input.enabled;
      if (input.time) s.time = input.time;
      if (input.remembered === false) delete s.remembered;
    });
    return this.state(userId);
  }
}
