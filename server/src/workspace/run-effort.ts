// How hard the AI thinks for one run, when the employee picked it in the composer. The engine already sends a chosen
// level as `reasoning_effort`, but the organization's AI gateway takes OpenRouter's own `reasoning` field only and drops
// the other. Only the employee's choice is translated, so a run without one sends exactly what it did before
// (including the engine's own light level for shortening a long conversation, which the gateway leaves out).
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RunEffort } from './contract.ts';

const chosen = new AsyncLocalStorage<RunEffort>();

export const runWithEffort = <T>(effort: RunEffort | undefined, fn: () => Promise<T>) =>
  effort ? chosen.run(effort, fn) : fn();

/** A fetch for the engine's provider calls that sends the chosen level in the field the AI gateway passes on. */
export function effortFetch(inner: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const effort = chosen.getStore();
    if (!effort || typeof init?.body !== 'string') return inner(input, init);
    const body = JSON.parse(init.body) as Record<string, unknown>;
    if (body.reasoning_effort !== effort) return inner(input, init);
    delete body.reasoning_effort;
    return inner(input, { ...init, body: JSON.stringify({ ...body, reasoning: { effort } }) });
  };
}
