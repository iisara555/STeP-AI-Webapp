// Counts of what people do with "ผู้ช่วยของฉัน" cards, per Thai day and card kind. Numbers only: no titles, senders or
// ids, so an administrator can see which kinds help without seeing anyone's mail or calendar.
import { z } from 'zod';

export const STAT_COUNTERS = ['shown', 'acted', 'dismissed', 'snoozed', 'muted'] as const;
export type StatCounter = (typeof STAT_COUNTERS)[number];
export type KindCounts = Partial<Record<StatCounter, number>>;

const Count = z.number().int().min(0).max(1_000_000);
const KindCountsSchema = z.object({
  shown: Count.optional(),
  acted: Count.optional(),
  dismissed: Count.optional(),
  snoozed: Count.optional(),
  muted: Count.optional(),
});
/** day (YYYY-MM-DD, Thai time) → kind → counters. */
export const AssistantStatsSchema = z.record(z.string(), z.record(z.string(), KindCountsSchema));
export type AssistantStats = z.infer<typeof AssistantStatsSchema>;

export const STATS_KEEP_DAYS = 28;
const DAY = 86_400_000;
const thaiDay = (ms: number) => new Date(ms + 7 * 3_600_000).toISOString().slice(0, 10);

export function bumpStat(stats: AssistantStats, nowMs: number, kind: string, counter: StatCounter, by = 1) {
  if (by <= 0) return;
  const day = thaiDay(nowMs);
  const kinds = (stats[day] ??= {});
  const counts = (kinds[kind] ??= {});
  counts[counter] = Math.min(1_000_000, (counts[counter] ?? 0) + by);
}

/** Takes back one count, as when the person undoes a hide or a snooze straight away. */
export function unbumpStat(stats: AssistantStats, nowMs: number, kind: string, counter: StatCounter) {
  const counts = stats[thaiDay(nowMs)]?.[kind];
  if (counts?.[counter]) counts[counter] -= 1;
}

export function pruneStats(stats: AssistantStats, nowMs: number): boolean {
  const oldest = thaiDay(nowMs - (STATS_KEEP_DAYS - 1) * DAY);
  let changed = false;
  for (const day of Object.keys(stats)) {
    if (day < oldest) {
      delete stats[day];
      changed = true;
    }
  }
  return changed;
}

export type AssistantStatsRow = { kind: string } & Record<StatCounter, number>;
export type AssistantStatsSummary = {
  days: number;
  from: string;
  to: string;
  people: number;
  kinds: AssistantStatsRow[];
};

/** Totals per kind over the last `days` Thai days (today included) across everyone's counters. */
export function summarizeStats(all: AssistantStats[], nowMs: number, days = 7): AssistantStatsSummary {
  const span = Math.max(1, Math.min(STATS_KEEP_DAYS, Math.round(days)));
  const from = thaiDay(nowMs - (span - 1) * DAY);
  const to = thaiDay(nowMs);
  const totals = new Map<string, AssistantStatsRow>();
  let people = 0;
  for (const stats of all) {
    let active = false;
    for (const [day, kinds] of Object.entries(stats)) {
      if (day < from || day > to) continue;
      for (const [kind, counts] of Object.entries(kinds)) {
        const row = totals.get(kind) ?? { kind, shown: 0, acted: 0, dismissed: 0, snoozed: 0, muted: 0 };
        for (const counter of STAT_COUNTERS) row[counter] += counts[counter] ?? 0;
        totals.set(kind, row);
        active = true;
      }
    }
    if (active) people++;
  }
  const kinds = [...totals.values()].sort((a, b) => b.shown - a.shown || a.kind.localeCompare(b.kind));
  return { days: span, from, to, people, kinds };
}
