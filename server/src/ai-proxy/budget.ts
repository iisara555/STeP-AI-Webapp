// The organization's monthly AI budget an administrator sets on the web admin page, kept in <dataRoot>/ai-budget.json
// (0600). When the file exists it replaces budget.orgMonthlyUsd of the settings file, everywhere that figure counts:
// the gateway's cap, its reports and the watchdog's alert. Per-person and test caps stay in the settings file.
import { z } from 'zod';
import type { AiGatewayConfig } from './config.ts';
import { readSettingsFile, writeSettingsFile, type SettingsFile } from './settings-file.ts';

/** The most the page can set when the settings file gives neither a ceiling nor a higher budget of its own. */
const DEFAULT_MAX_USD = 50;

const OrgMonthlyUsd = z.number().min(1).max(1_000_000);
const Saved = z
  .object({
    orgMonthlyUsd: OrgMonthlyUsd,
    updatedAt: z.string().max(40).optional(),
    updatedBy: z.string().max(320).optional(),
  })
  .strict();
export type SavedBudget = z.infer<typeof Saved>;
export type BudgetFile = SettingsFile<SavedBudget>;

/** What the admin page sends. */
export const BudgetUpdate = z.object({ orgMonthlyUsd: OrgMonthlyUsd }).strict();

export const readBudget = (path: string): BudgetFile => readSettingsFile(path, Saved);
export const writeBudget = (path: string, budget: SavedBudget) =>
  writeSettingsFile(path, Saved.parse(budget));

/** The page's ceiling: a slip on the slider can never open more than the operator allows on the server. */
export const budgetMaxUsd = (config: Pick<AiGatewayConfig, 'budget'>) =>
  config.budget.orgMonthlyMaxUsd ?? Math.max(DEFAULT_MAX_USD, config.budget.orgMonthlyUsd);

/** The settings with the web-set budget. The ceiling counts here too, so lowering it on the server works at once. */
export function withBudget(config: AiGatewayConfig, saved: SavedBudget): AiGatewayConfig {
  const orgMonthlyMaxUsd = budgetMaxUsd(config);
  const orgMonthlyUsd = Math.min(saved.orgMonthlyUsd, orgMonthlyMaxUsd);
  return { ...config, budget: { ...config.budget, orgMonthlyUsd, orgMonthlyMaxUsd } };
}
