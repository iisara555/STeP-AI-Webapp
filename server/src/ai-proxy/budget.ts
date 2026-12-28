// The monthly AI budget an administrator sets on the web admin page (the whole organization's and each person's), kept
// in <dataRoot>/ai-budget.json (0600). When the file exists it replaces budget.orgMonthlyUsd and budget.userMonthlyUsd
// of the settings file, everywhere those figures count: the gateway's caps, its reports and the watchdog's alert. Caps
// of a department and of the test accounts stay in the settings file.
import { z } from 'zod';
import type { AiGatewayConfig } from './config.ts';
import { readSettingsFile, writeSettingsFile, type SettingsFile } from './settings-file.ts';

/**
 * What the admin page sends. There is no built-in ceiling to outgrow: OpenRouter stops at the key's own limit and at
 * the credit paid in, and an operator who wants a lower one sets budget.orgMonthlyMaxUsd. The figure here only
 * refuses a slip of the keyboard.
 */
const MonthlyUsd = z.number().min(1).max(100_000);
export const BudgetUpdate = z.object({ orgMonthlyUsd: MonthlyUsd, userMonthlyUsd: MonthlyUsd }).strict();

const Saved = BudgetUpdate.extend({
  updatedAt: z.string().max(40).optional(),
  updatedBy: z.string().max(320).optional(),
}).strict();
export type SavedBudget = z.infer<typeof Saved>;
export type BudgetFile = SettingsFile<SavedBudget>;

export const readBudget = (path: string): BudgetFile => readSettingsFile(path, Saved);
export const writeBudget = (path: string, budget: SavedBudget) =>
  writeSettingsFile(path, Saved.parse(budget));

/** The settings with the web-set budget. The ceiling counts here too, so lowering it on the server works at once. */
export function withBudget(config: AiGatewayConfig, saved: SavedBudget): AiGatewayConfig {
  const orgMonthlyUsd = Math.min(saved.orgMonthlyUsd, config.budget.orgMonthlyMaxUsd ?? Infinity);
  return { ...config, budget: { ...config.budget, orgMonthlyUsd, userMonthlyUsd: saved.userMonthlyUsd } };
}
