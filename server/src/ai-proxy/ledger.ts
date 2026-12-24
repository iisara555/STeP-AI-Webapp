// Spending per person, department and organization for each month (Bangkok time). One JSON line per request in
// <dataRoot>/ai-usage/<YYYY-MM>.jsonl (0600): who, which model, tokens and cost. Prompts and answers have no field
// here and are never written anywhere by the gateway.
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export type UsageEntry = {
  at: string;
  userId: string;
  email: string;
  department: string;
  model: string;
  upstream: string;
  inputTokens: number;
  outputTokens: number;
  /** Input tokens read from the prompt cache (billed at the cache read price). */
  cachedTokens: number;
  /** Input tokens written to the prompt cache (Claude bills these above normal input); absent = none or unknown. */
  cacheWriteTokens?: number;
  /** Estimated USD the cache saved against the same tokens uncached (< 0 when a write cost more); absent = unknown. */
  cacheSavedUsd?: number;
  costUsd: number;
  /** provider = OpenRouter's own figure; price = estimated from the configured price list. */
  costSource: 'provider' | 'price';
  outcome: 'ok' | 'error' | 'cancelled';
  /** Pictures this request created (only picture requests carry it). */
  images?: number;
  /** Characters read aloud (only speech requests carry it). */
  speechChars?: number;
  /** What the request was for (usage-kind.ts); entries written before it existed have none. */
  feature?: string;
  /** Which app sent it: STeP Desktop or a web (Cloud Workspace) runtime. */
  source?: 'desktop' | 'web';
  /** The request carried host tool results back to the AI (one step of a tool loop). */
  toolStep?: boolean;
  /** Host tools the answer asked for, by name only. */
  tools?: string[];
};

export type Tally = {
  usd: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  cacheSavedUsd: number;
  images: number;
  speechChars: number;
};
export type FeatureTally = Tally & { toolSteps: number };
export type MonthTotals = {
  org: Tally;
  /** Subset of `org` spent on evaluation/benchmark model aliases (e.g. step-eval-*). */
  eval: Tally;
  users: Map<string, Tally & { email: string; department: string; features: Map<string, FeatureTally> }>;
  departments: Map<string, Tally>;
  /** Per kind of work (usage-kind.ts FEATURES). */
  features: Map<string, FeatureTally>;
  /** How many answers asked for each host tool. */
  tools: Map<string, number>;
  sources: Map<string, Tally>;
};

export const isEvalModel = (model: string) => /(?:^|[-_/])eval(?:$|[-_/])/i.test(model);

const BANGKOK_OFFSET_MS = 7 * 3_600_000;
/** The billing month in Bangkok time, e.g. 2026-11. */
export const monthOf = (ms: number) => new Date(ms + BANGKOK_OFFSET_MS).toISOString().slice(0, 7);
const emptyTally = (): Tally => ({
  usd: 0,
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  cacheWriteTokens: 0,
  cacheSavedUsd: 0,
  images: 0,
  speechChars: 0,
});
const emptyFeature = (): FeatureTally => ({ ...emptyTally(), toolSteps: 0 });
export const emptyTotals = (): MonthTotals => ({
  org: emptyTally(),
  eval: emptyTally(),
  users: new Map(),
  departments: new Map(),
  features: new Map(),
  tools: new Map(),
  sources: new Map(),
});

function add(tally: Tally, entry: UsageEntry) {
  tally.usd += entry.costUsd;
  tally.requests += 1;
  tally.inputTokens += entry.inputTokens;
  tally.outputTokens += entry.outputTokens;
  tally.cachedTokens +=
    typeof entry.cachedTokens === 'number' && entry.cachedTokens > 0 ? entry.cachedTokens : 0;
  tally.cacheWriteTokens +=
    typeof entry.cacheWriteTokens === 'number' && entry.cacheWriteTokens > 0 ? entry.cacheWriteTokens : 0;
  tally.cacheSavedUsd +=
    typeof entry.cacheSavedUsd === 'number' && Number.isFinite(entry.cacheSavedUsd) ? entry.cacheSavedUsd : 0;
  tally.images += typeof entry.images === 'number' && entry.images > 0 ? entry.images : 0;
  tally.speechChars += typeof entry.speechChars === 'number' && entry.speechChars > 0 ? entry.speechChars : 0;
}

function apply(totals: MonthTotals, entry: UsageEntry) {
  add(totals.org, entry);
  if (typeof entry.model === 'string' && isEvalModel(entry.model)) {
    add(totals.eval, entry);
  }
  const user = totals.users.get(entry.userId) ?? {
    ...emptyTally(),
    email: entry.email,
    department: entry.department,
    features: new Map<string, FeatureTally>(),
  };
  // The latest request decides which department a person shows under this month.
  user.email = entry.email;
  user.department = entry.department;
  add(user, entry);
  totals.users.set(entry.userId, user);
  const department = totals.departments.get(entry.department) ?? emptyTally();
  add(department, entry);
  totals.departments.set(entry.department, department);
  const feature = typeof entry.feature === 'string' && entry.feature ? entry.feature : 'unknown';
  for (const map of [totals.features, user.features]) {
    const tally = map.get(feature) ?? emptyFeature();
    add(tally, entry);
    if (entry.toolStep === true) tally.toolSteps += 1;
    map.set(feature, tally);
  }
  if (Array.isArray(entry.tools))
    for (const name of entry.tools)
      if (typeof name === 'string') totals.tools.set(name, (totals.tools.get(name) ?? 0) + 1);
  const sourceKey = entry.source === 'desktop' || entry.source === 'web' ? entry.source : 'unknown';
  const source = totals.sources.get(sourceKey) ?? emptyTally();
  add(source, entry);
  totals.sources.set(sourceKey, source);
}

export class UsageLedger {
  private readonly dir: string;
  private readonly months = new Map<string, Promise<MonthTotals>>();
  private writing: Promise<void>;

  constructor(dataRoot: string) {
    this.dir = join(dataRoot, 'ai-usage');
    this.writing = mkdir(this.dir, { recursive: true, mode: 0o700 }).then(() => {});
  }

  /** The month's totals, loaded from its file once and then kept in step with every record(). */
  totals(month: string): Promise<MonthTotals> {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('INVALID_INPUT');
    let totals = this.months.get(month);
    if (!totals) {
      totals = this.load(month);
      this.months.set(month, totals);
    }
    return totals;
  }

  async record(entry: UsageEntry) {
    const month = monthOf(Date.parse(entry.at));
    apply(await this.totals(month), entry);
    this.writing = this.writing
      .then(() => appendFile(join(this.dir, `${month}.jsonl`), JSON.stringify(entry) + '\n', { mode: 0o600 }))
      .catch((error) => console.error('ai-usage write failed', (error as NodeJS.ErrnoException).code));
    await this.writing;
  }

  private async load(month: string): Promise<MonthTotals> {
    const totals = emptyTotals();
    const text = await readFile(join(this.dir, `${month}.jsonl`), 'utf8').catch(() => '');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let entry: UsageEntry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue; // a torn last line after a crash; the rest still counts
      }
      if (typeof entry.costUsd !== 'number' || typeof entry.userId !== 'string') continue;
      apply(totals, entry);
    }
    return totals;
  }
}
