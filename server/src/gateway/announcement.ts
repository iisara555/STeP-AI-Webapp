// One announcement from the organization to every employee, e.g. "this week a new model is open to everyone". An
// administrator writes it on the admin page; the web shows it as a bar at the top from startsOn to endsOn (Thai days)
// and each person can close it. Kept in <dataRoot>/announcement.json (0600). It is the organization's own text, not
// anyone's data, so every signed-in employee may read it while it runs.
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const AnnouncementInput = z
  .strictObject({
    title: z.string().trim().min(1).max(80),
    message: z.string().trim().max(400).default(''),
    startsOn: Day,
    endsOn: Day,
  })
  .refine((a) => a.startsOn <= a.endsOn, { message: 'endsOn must not be before startsOn', path: ['endsOn'] });
export type AnnouncementInput = z.input<typeof AnnouncementInput>;

const Stored = z.strictObject({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(80),
  message: z.string().max(400),
  startsOn: Day,
  endsOn: Day,
  updatedAt: z.string(),
  updatedBy: z.string(),
});
export type Announcement = z.infer<typeof Stored>;
/** What an employee receives: no author, no edit time. */
export type PublicAnnouncement = Pick<Announcement, 'id' | 'title' | 'message' | 'endsOn'>;

const thaiDay = (ms: number) => new Date(ms + 7 * 3_600_000).toISOString().slice(0, 10);

export class AnnouncementStore {
  private cache?: { at: number; value: Announcement | null };

  constructor(
    private readonly dataRoot: string,
    private readonly now: () => number = Date.now,
  ) {}

  private get path() {
    return join(this.dataRoot, 'announcement.json');
  }

  async get(): Promise<Announcement | null> {
    // Every page load asks; read the file at most once a minute.
    if (this.cache && this.now() - this.cache.at < 60_000) return this.cache.value;
    let value: Announcement | null = null;
    try {
      const parsed = Stored.safeParse(JSON.parse(await readFile(this.path, 'utf8')));
      if (parsed.success) value = parsed.data;
    } catch {
      // No file yet: no announcement.
    }
    this.cache = { at: this.now(), value };
    return value;
  }

  /** The announcement while today (Thai time) is within its days, else null. */
  async active(): Promise<PublicAnnouncement | null> {
    const a = await this.get();
    const today = thaiDay(this.now());
    if (!a || today < a.startsOn || today > a.endsOn) return null;
    return { id: a.id, title: a.title, message: a.message, endsOn: a.endsOn };
  }

  /** A saved announcement gets a new id, so people who closed the previous one see this one. */
  async save(raw: unknown, actorEmail: string): Promise<Announcement> {
    const input = AnnouncementInput.parse(raw);
    const value: Announcement = {
      id: randomUUID(),
      ...input,
      updatedAt: new Date(this.now()).toISOString(),
      updatedBy: actorEmail.toLowerCase(),
    };
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(tmp, this.path);
    } finally {
      await rm(tmp, { force: true });
    }
    this.cache = { at: this.now(), value };
    return value;
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true });
    this.cache = { at: this.now(), value: null };
  }
}
