// Deep Research limits (docs/deep-research.md). One research searches and reads many pages and then writes a long
// report, so each person gets a few a day and the machine runs only a few at once: the organization's search front
// paces every search on this machine (20 a minute), and AI credit is shared. Counts live in memory: a Gateway restart
// gives everyone a fresh day, which errs on the side of letting staff work.
import { bangkokDay } from './thai-time.ts';
import { GatewayError } from './runs.ts';

export type ResearchLimitOptions = {
  /** Researches one person may start in a Thai day; 0 turns Deep Research off. */
  perDay: number;
  /** Researches running at once on this machine. */
  maxRunning: number;
  now?: () => number;
};

export const DEFAULT_RESEARCH_LIMITS = { perDay: 10, maxRunning: 3 } as const;

/** STEP_RESEARCH_PER_DAY and STEP_RESEARCH_MAX_RUNNING; a value that is not a whole number keeps the default. */
export function researchLimitsFromEnv(env: NodeJS.ProcessEnv = process.env): ResearchLimitOptions {
  const whole = (value: string | undefined, fallback: number, max: number) => {
    const n = Number(value);
    return value?.trim() && Number.isSafeInteger(n) && n >= 0 ? Math.min(n, max) : fallback;
  };
  return {
    perDay: whole(env.STEP_RESEARCH_PER_DAY, DEFAULT_RESEARCH_LIMITS.perDay, 1000),
    maxRunning: Math.max(1, whole(env.STEP_RESEARCH_MAX_RUNNING, DEFAULT_RESEARCH_LIMITS.maxRunning, 50)),
  };
}

export class ResearchLimits {
  private running = 0;
  private day = '';
  private readonly used = new Map<string, number>();

  constructor(private readonly options: ResearchLimitOptions) {}

  private today() {
    const day = bangkokDay((this.options.now ?? Date.now)());
    if (day !== this.day) {
      this.day = day;
      this.used.clear();
    }
    return day;
  }

  get enabled() {
    return this.options.perDay > 0;
  }

  /** What the composer shows: whether it may be used, and how many are left today for this person. */
  status(actor: string) {
    this.today();
    return {
      enabled: this.enabled,
      perDay: this.options.perDay,
      leftToday: Math.max(0, this.options.perDay - (this.used.get(actor) ?? 0)),
    };
  }

  /**
   * Takes one research for `actor`, or throws RESEARCH_DISABLED, RESEARCH_DAILY_LIMIT or RESEARCH_BUSY. The returned
   * function gives the machine slot back (once); the day's count stays used, as a started chat run counts.
   */
  take(actor: string) {
    this.today();
    if (!this.enabled) throw new GatewayError('RESEARCH_DISABLED');
    const used = this.used.get(actor) ?? 0;
    if (used >= this.options.perDay) throw new GatewayError('RESEARCH_DAILY_LIMIT');
    if (this.running >= this.options.maxRunning) throw new GatewayError('RESEARCH_BUSY');
    this.used.set(actor, used + 1);
    this.running++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.running--;
    };
  }

  get active() {
    return this.running;
  }
}
