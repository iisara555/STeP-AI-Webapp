// One line of numbers per finished run in <dir>/run-stats.jsonl (0600), so times, tokens and failures can still be
// measured after the person deletes the conversation (the engine keeps its run records inside the conversation). It
// holds no text, no conversation id and no document or file names: when, how long, how it ended, and counts.
import { appendFile, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProviderCallTrace, RunTrace } from '../../../harness/desktop/src/types.ts';

export const RUN_STATS = 'run-stats.jsonl';
/** Past this size only the newest half is kept (a line is well under 1 KB, so thousands of runs). */
const LIMIT_BYTES = 1_000_000;

/** What newer engines add to a call; the pinned one may not have it yet. */
type Round = { ms: number; ttftMs?: number; tools: number; input?: number; output?: number; code?: string };
type Call = ProviderCallTrace & { rounds?: Round[] };

export function runStats(run: RunTrace) {
  const calls = [...(run.providerCalls ?? []), ...run.steps.flatMap((s) => s.providerCalls ?? [])] as Call[];
  const tools = run.steps.flatMap((s) => s.tools ?? []);
  const failed = tools.filter((t) => !t.ok);
  return {
    at: run.at,
    mode: run.mode,
    ...(run.workflow ? { workflow: run.workflow } : {}),
    outcome: run.outcome,
    ...(run.code ? { code: run.code } : {}),
    ms: run.ms,
    ...(run.effort?.level ? { effort: run.effort.level } : {}),
    calls: calls.map((c) => ({
      kind: c.kind,
      outcome: c.outcome,
      ...(c.code ? { code: c.code } : {}),
      ms: c.ms,
      ...(c.ttftMs !== undefined ? { ttftMs: c.ttftMs } : {}),
      ...(c.usage
        ? { input: c.usage.input, output: c.usage.output, cached: c.usage.cachedInput ?? 0 }
        : { inputEstimate: c.inputEstimate }),
      ...(c.rounds?.length
        ? {
            rounds: c.rounds.map(({ ms, ttftMs, tools: asked, input, output, code }) => ({
              ms,
              ...(ttftMs !== undefined ? { ttftMs } : {}),
              tools: asked,
              ...(input !== undefined ? { input } : {}),
              ...(output !== undefined ? { output } : {}),
              ...(code ? { code } : {}),
            })),
          }
        : {}),
    })),
    ...(tools.length
      ? {
          tools: tools.length,
          toolMs: tools.reduce((sum, t) => sum + t.ms, 0),
          ...(failed.length ? { failed: failed.map((t) => `${t.tool}:${t.code ?? 'FAILED'}`) } : {}),
        }
      : {}),
  };
}

/** Adds the runs' lines. Measuring must never fail or hold up a run, so a problem with the file is ignored. */
export async function keepRunStats(dir: string, runs: readonly RunTrace[], limit = LIMIT_BYTES) {
  if (!runs.length) return;
  const file = join(dir, RUN_STATS);
  try {
    await appendFile(file, runs.map((run) => JSON.stringify(runStats(run)) + '\n').join(''), { mode: 0o600 });
    if ((await stat(file)).size <= limit) return;
    const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean);
    await writeFile(file + '.tmp', lines.slice(Math.ceil(lines.length / 2)).join('\n') + '\n', {
      mode: 0o600,
    });
    await rename(file + '.tmp', file);
  } catch {
    // the run itself is saved; only its numbers are missing
  }
}
