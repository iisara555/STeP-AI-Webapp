// Live organization policy and per-user quota overrides managed from the Admin page.
// Persisted privately (0o600, atomic temp+rename) under <dataRoot>/admin-policy.json and applied without restart.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Quotas } from './runs.ts';

export const AdminToolPolicy = z.object({
  webBrowser: z.boolean().default(true),
  googleWrite: z.boolean().default(true),
  receiptVision: z.boolean().default(true),
  /** The AI's Python in a closed box (python-sandbox.ts); only offered where the server has it set up. */
  python: z.boolean().default(true),
});

export const UserQuotaOverride = z
  .object({
    runsPerDay: z.number().int().min(1).max(2000).optional(),
    maxWorkspaces: z.number().int().min(1).max(50).optional(),
  })
  .refine((v) => v.runsPerDay !== undefined || v.maxWorkspaces !== undefined, {
    message: 'At least one quota field is required',
  });

const Day = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/)
  .refine((day) => {
    const ms = Date.parse(`${day}T00:00:00Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(day);
  }, 'Not a calendar day');

const oneLine = (max: number) =>
  z
    .string()
    .transform((text) => text.replace(/\s+/g, ' ').trim())
    .pipe(z.string().max(max));

/** A picture saved by PUT /api/admin/announcement/image: the first 32 hex of its SHA-256. */
export const AnnouncementImageId = z.string().regex(/^[a-f0-9]{32}$/);

/**
 * Body of PUT /api/admin/announcement: a card on every staff start page from `from` to `until` (Bangkok calendar
 * days, both included): a 16:9 picture, a headline and a short line under it. Line breaks and runs of spaces become
 * one space, so the card stays short.
 */
export const AnnouncementInput = z
  .object({
    headline: oneLine(80).pipe(z.string().min(1)),
    text: oneLine(160).default(''),
    image: AnnouncementImageId.nullable().default(null),
    from: Day,
    until: Day,
  })
  .strict()
  .refine((v) => v.from <= v.until, { message: 'until is before from', path: ['until'] });
export type AnnouncementInput = z.input<typeof AnnouncementInput>;

const Announcement = z.object({
  /** New whenever what staff see changes, so a person who closed the old card sees the new one. */
  id: z.string().regex(/^[a-f0-9]{32}$/),
  headline: z.string().min(1).max(80),
  text: z.string().max(160),
  image: AnnouncementImageId.nullable(),
  from: Day,
  until: Day,
  updatedAt: z.string(),
});
export type Announcement = z.infer<typeof Announcement>;

export const AdminPolicySchema = z.object({
  tools: AdminToolPolicy.default({ webBrowser: true, googleWrite: true, receiptVision: true, python: true }),
  quotas: z
    .object({
      userOverrides: z.record(z.string(), UserQuotaOverride).default({}),
    })
    .default({ userOverrides: {} }),
  /** The meeting transcription model; null follows the transcriber's own default (STEP_ASR_MODEL). */
  asr: z.object({ model: z.string().min(1).max(80).nullable().default(null) }).default({ model: null }),
  /** The one staff announcement, or null. A broken entry reads as none rather than losing the rest of the policy. */
  announcement: Announcement.nullable().catch(null).default(null),
  updatedAt: z.string().optional(),
  updatedBy: z.string().optional(),
});

export type AdminPolicy = z.infer<typeof AdminPolicySchema>;
export type UserQuotaOverrideInput = z.infer<typeof UserQuotaOverride>;

/** The web crops and re-encodes every announcement picture to a 16:9 JPEG, so the Gateway keeps only JPEGs. */
export const ANNOUNCEMENT_IMAGE_MAX = 1_000_000;
const isJpeg = (bytes: Uint8Array) =>
  bytes.length > 4 &&
  bytes[0] === 0xff &&
  bytes[1] === 0xd8 &&
  bytes[2] === 0xff &&
  bytes[bytes.length - 2] === 0xff &&
  bytes[bytes.length - 1] === 0xd9;

const Email = z.string().trim().toLowerCase().email().max(254);

function defaults(): AdminPolicy {
  return {
    tools: { webBrowser: true, googleWrite: true, receiptVision: true, python: true },
    quotas: { userOverrides: {} },
    asr: { model: null },
    announcement: null,
  };
}

export class AdminPolicyStore {
  readonly file: string;
  private cached: AdminPolicy | undefined;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly dataRoot: string) {
    this.file = join(dataRoot, 'admin-policy.json');
  }

  readSync(): AdminPolicy {
    if (this.cached) return this.cached;
    try {
      const raw = readFileSync(this.file, 'utf8');
      const parsed = AdminPolicySchema.safeParse(JSON.parse(raw));
      this.cached = parsed.success ? parsed.data : defaults();
    } catch {
      this.cached = defaults();
    }
    return this.cached;
  }

  async read(): Promise<AdminPolicy> {
    await this.writing.catch(() => {});
    return this.readSync();
  }

  private enqueue(fn: () => Promise<AdminPolicy>): Promise<AdminPolicy> {
    const next = this.writing.then(fn, fn);
    this.writing = next.catch(() => {});
    return next;
  }

  private async persist(next: AdminPolicy): Promise<AdminPolicy> {
    await mkdir(this.dataRoot, { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${randomUUID()}`;
    try {
      await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(temp, this.file);
      this.cached = next;
      return next;
    } finally {
      await rm(temp, { force: true });
    }
  }

  async updateTools(patch: Partial<AdminPolicy['tools']>, actorEmail: string): Promise<AdminPolicy> {
    return this.enqueue(async () => {
      const current = this.readSync();
      const tools = AdminToolPolicy.parse({ ...current.tools, ...patch });
      const next: AdminPolicy = {
        ...current,
        tools,
        updatedAt: new Date().toISOString(),
        updatedBy: actorEmail.toLowerCase(),
      };
      return this.persist(next);
    });
  }

  async setUserQuota(
    rawEmail: string,
    override: UserQuotaOverrideInput | null,
    actorEmail: string,
  ): Promise<AdminPolicy> {
    const email = Email.parse(rawEmail);
    const parsedOverride = override ? UserQuotaOverride.parse(override) : null;
    return this.enqueue(async () => {
      const current = this.readSync();
      const overrides = { ...current.quotas.userOverrides };
      if (parsedOverride) overrides[email] = parsedOverride;
      else delete overrides[email];
      const next: AdminPolicy = {
        ...current,
        quotas: { userOverrides: overrides },
        updatedAt: new Date().toISOString(),
        updatedBy: actorEmail.toLowerCase(),
      };
      return this.persist(next);
    });
  }

  /** Checking that the model is installed is the caller's job: only the transcriber knows. */
  async setAsrModel(model: string | null, actorEmail: string): Promise<AdminPolicy> {
    return this.enqueue(async () => {
      const current = this.readSync();
      const next: AdminPolicy = {
        ...current,
        asr: { model },
        updatedAt: new Date().toISOString(),
        updatedBy: actorEmail.toLowerCase(),
      };
      return this.persist(next);
    });
  }

  /** Saves the announcement (null removes it). Changing only the dates keeps its id, so closed cards stay closed. */
  async setAnnouncement(input: AnnouncementInput | null, actorEmail: string): Promise<AdminPolicy> {
    const parsed = input ? AnnouncementInput.parse(input) : null;
    return this.enqueue(async () => {
      const current = this.readSync();
      const before = current.announcement;
      const at = new Date().toISOString();
      const same =
        before &&
        parsed &&
        before.headline === parsed.headline &&
        before.text === parsed.text &&
        before.image === parsed.image;
      const announcement = parsed
        ? { id: same ? before.id : randomUUID().replaceAll('-', ''), ...parsed, updatedAt: at }
        : null;
      if (announcement?.image && !(await this.announcementImage(announcement.image)))
        throw new Error('ANNOUNCEMENT_IMAGE_MISSING');
      const saved = await this.persist({
        ...current,
        announcement,
        updatedAt: at,
        updatedBy: actorEmail.toLowerCase(),
      });
      await this.pruneImages(announcement?.image ?? null);
      return saved;
    });
  }

  private get imageDir() {
    return join(this.dataRoot, 'announcement');
  }

  /** Keeps a picture for the announcement and returns its id; null when it is not a JPEG within the size limit. */
  async saveAnnouncementImage(bytes: Uint8Array): Promise<string | null> {
    if (bytes.length > ANNOUNCEMENT_IMAGE_MAX || !isJpeg(bytes)) return null;
    const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    await mkdir(this.imageDir, { recursive: true, mode: 0o700 });
    const file = join(this.imageDir, `${id}.jpg`);
    const temp = `${file}.${randomUUID()}`;
    try {
      await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
    return id;
  }

  async announcementImage(id: string): Promise<Buffer | null> {
    if (!AnnouncementImageId.safeParse(id).success) return null;
    return readFile(join(this.imageDir, `${id}.jpg`)).catch(() => null);
  }

  /** Removes every picture except the saved announcement's: replaced ones and uploads that were never saved. */
  private async pruneImages(keep: string | null) {
    const names = await readdir(this.imageDir).catch(() => [] as string[]);
    await Promise.all(
      names
        .filter((name) => name !== `${keep}.jpg`)
        .map((name) => rm(join(this.imageDir, name), { force: true })),
    );
  }

  /** The announcement staff should see on this Bangkok day, if any. */
  activeAnnouncement(today: string): Announcement | null {
    const a = this.readSync().announcement;
    return a && a.from <= today && today <= a.until ? a : null;
  }

  effectiveQuotas(email: string | undefined, base: Quotas): Quotas {
    if (!email) return base;
    const override = this.readSync().quotas.userOverrides[email.trim().toLowerCase()];
    if (!override) return base;
    return {
      ...base,
      ...(override.runsPerDay !== undefined ? { runsPerUserPerDay: override.runsPerDay } : {}),
      ...(override.maxWorkspaces !== undefined ? { workspacesPerUser: override.maxWorkspaces } : {}),
    };
  }
}
