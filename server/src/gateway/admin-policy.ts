// Live organization policy and per-user quota overrides managed from the Admin page.
// Persisted privately (0o600, atomic temp+rename) under <dataRoot>/admin-policy.json and applied without restart.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Quotas } from './runs.ts';

export const AdminToolPolicy = z.object({
  webBrowser: z.boolean().default(true),
  googleWrite: z.boolean().default(true),
  receiptVision: z.boolean().default(true),
});

export const UserQuotaOverride = z
  .object({
    runsPerDay: z.number().int().min(1).max(2000).optional(),
    maxWorkspaces: z.number().int().min(1).max(50).optional(),
  })
  .refine((v) => v.runsPerDay !== undefined || v.maxWorkspaces !== undefined, {
    message: 'At least one quota field is required',
  });

export const AdminPolicySchema = z.object({
  tools: AdminToolPolicy.default({ webBrowser: true, googleWrite: true, receiptVision: true }),
  quotas: z
    .object({
      userOverrides: z.record(z.string(), UserQuotaOverride).default({}),
    })
    .default({ userOverrides: {} }),
  /** The meeting transcription model; null follows the transcriber's own default (STEP_ASR_MODEL). */
  asr: z.object({ model: z.string().min(1).max(80).nullable().default(null) }).default({ model: null }),
  updatedAt: z.string().optional(),
  updatedBy: z.string().optional(),
});

export type AdminPolicy = z.infer<typeof AdminPolicySchema>;
export type UserQuotaOverrideInput = z.infer<typeof UserQuotaOverride>;

const Email = z.string().trim().toLowerCase().email().max(254);

function defaults(): AdminPolicy {
  return {
    tools: { webBrowser: true, googleWrite: true, receiptVision: true },
    quotas: { userOverrides: {} },
    asr: { model: null },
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
