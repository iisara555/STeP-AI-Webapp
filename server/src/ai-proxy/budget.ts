// The monthly AI budget an administrator sets on the web admin page (slider), kept in <dataRoot>/ai-budget.json (0600).
// When the file exists its figures replace budget.orgMonthlyUsd and budget.userMonthlyUsd from ai-gateway.json, so the
// budget can change without editing the settings file on the server. Removing the file goes back to the settings file.
// Department caps, the test accounts' budget, images, speech and concurrency stay in the settings file.
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import type { AiGatewayConfig } from './config.ts';

/** The highest figures the page may set; anything larger is a settings-file decision for the server's owner. */
export const BUDGET_LIMITS = { orgMonthlyUsd: { min: 1, max: 500 }, userMonthlyUsd: { min: 0.5, max: 100 } };

const Cents = (min: number, max: number) =>
  z
    .number()
    .finite()
    .min(min)
    .max(max)
    .transform((n) => Math.round(n * 100) / 100);

const Saved = z
  .object({
    orgMonthlyUsd: Cents(BUDGET_LIMITS.orgMonthlyUsd.min, BUDGET_LIMITS.orgMonthlyUsd.max),
    userMonthlyUsd: Cents(BUDGET_LIMITS.userMonthlyUsd.min, BUDGET_LIMITS.userMonthlyUsd.max),
    updatedAt: z.string().max(40).optional(),
    updatedBy: z.string().max(320).optional(),
  })
  .strict()
  .refine((b) => b.userMonthlyUsd <= b.orgMonthlyUsd, 'งบต่อคนต้องไม่เกินงบทั้งองค์กร');
export type SavedBudget = z.infer<typeof Saved>;

/** What the admin page sends: both figures, or `reset` to go back to the settings file. */
export const BudgetUpdate = z.union([
  z
    .object({
      orgMonthlyUsd: z.number().finite(),
      userMonthlyUsd: z.number().finite(),
    })
    .strict(),
  z.object({ reset: z.literal(true) }).strict(),
]);

export function withBudget(config: AiGatewayConfig, saved: SavedBudget): AiGatewayConfig {
  return {
    ...config,
    budget: { ...config.budget, orgMonthlyUsd: saved.orgMonthlyUsd, userMonthlyUsd: saved.userMonthlyUsd },
  };
}

/** The next saved budget, or a Thai reason it cannot be saved. */
export function nextBudget(
  update: { orgMonthlyUsd: number; userMonthlyUsd: number },
  by: string,
  at: string,
): { budget?: SavedBudget; problem?: string } {
  const { orgMonthlyUsd: org, userMonthlyUsd: user } = BUDGET_LIMITS;
  if (update.orgMonthlyUsd < org.min || update.orgMonthlyUsd > org.max)
    return { problem: `งบทั้งองค์กรต้องอยู่ระหว่าง $${org.min} ถึง $${org.max}` };
  if (update.userMonthlyUsd < user.min || update.userMonthlyUsd > user.max)
    return { problem: `งบต่อคนต้องอยู่ระหว่าง $${user.min} ถึง $${user.max}` };
  const parsed = Saved.safeParse({ ...update, updatedAt: at, updatedBy: by });
  if (!parsed.success) return { problem: parsed.error.issues[0]?.message ?? 'งบไม่ถูกต้อง' };
  return { budget: parsed.data };
}

export type BudgetFile = { read(): Promise<SavedBudget | undefined>; path: string };

/** Read again whenever the file changes; no file = the settings file's budget. An invalid file throws. */
export function readBudget(path: string): BudgetFile {
  let cached: { mtimeMs: number; size: number; budget: SavedBudget } | undefined;
  return {
    path,
    async read() {
      let info;
      try {
        info = await stat(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.budget;
      const budget = Saved.parse(JSON.parse(await readFile(path, 'utf8')));
      cached = { mtimeMs: info.mtimeMs, size: info.size, budget };
      return budget;
    },
  };
}

export async function writeBudget(path: string, budget: SavedBudget | null) {
  if (!budget) return rm(path, { force: true });
  const temp = path + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(budget, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

/**
 * The settings file's config with the web-set budget on top, for the reports and the watchdog that read the files
 * directly. A damaged budget file is ignored (the settings file counts), as in the gateway.
 */
export async function applySavedBudget(config: AiGatewayConfig, path: string) {
  const saved = await readBudget(path)
    .read()
    .catch(() => undefined);
  return saved ? withBudget(config, saved) : config;
}
