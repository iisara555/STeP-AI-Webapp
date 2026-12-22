// STeP's own dates (holidays, MIS closing days, claim deadlines) that no one's Google Calendar holds. An administrator
// keeps them in <dataRoot>/org-calendar.json from the admin page; "ผู้ช่วยของฉัน" shows each one as a card from three
// days before. The dates are organization facts, not anyone's data, so they show without the Google consent.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

export const ORG_DATE_LEAD_DAYS = 3;
const MAX_DATES = 200;

export const OrgDate = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  title: z.string().trim().min(1).max(120),
  kind: z.enum(['holiday', 'deadline', 'event']),
  note: z.string().trim().max(300).optional(),
});
export type OrgDate = z.infer<typeof OrgDate>;
export const OrgCalendarInput = z.strictObject({ dates: z.array(OrgDate).max(MAX_DATES) });

const thaiDay = (ms: number) => new Date(ms + 7 * 3_600_000).toISOString().slice(0, 10);

export class OrgCalendar {
  private cache?: { at: number; dates: OrgDate[] };

  constructor(
    private readonly dataRoot: string,
    private readonly now: () => number = Date.now,
  ) {}

  private get path() {
    return join(this.dataRoot, 'org-calendar.json');
  }

  async list(): Promise<OrgDate[]> {
    // Read at most once a minute: every assistant state call asks.
    if (this.cache && this.now() - this.cache.at < 60_000) return this.cache.dates;
    let dates: OrgDate[] = [];
    try {
      const parsed = OrgCalendarInput.safeParse(JSON.parse(await readFile(this.path, 'utf8')));
      if (parsed.success) dates = parsed.data.dates;
    } catch {
      // No file yet: no organization dates.
    }
    this.cache = { at: this.now(), dates };
    return dates;
  }

  async save(input: z.infer<typeof OrgCalendarInput>) {
    const dates = [...input.dates].sort((a, b) => a.date.localeCompare(b.date));
    const tmp = this.path + '.tmp';
    await writeFile(tmp, JSON.stringify({ dates }, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.path);
    this.cache = { at: this.now(), dates };
    return { dates };
  }

  /** Dates from today to ORG_DATE_LEAD_DAYS ahead (Thai days), soonest first. */
  async upcoming(): Promise<(OrgDate & { daysAway: number })[]> {
    const today = thaiDay(this.now());
    const last = thaiDay(this.now() + ORG_DATE_LEAD_DAYS * 86_400_000);
    return (await this.list())
      .filter((d) => d.date >= today && d.date <= last)
      .map((d) => ({
        ...d,
        daysAway: Math.round((Date.parse(d.date) - Date.parse(today)) / 86_400_000),
      }));
  }
}
