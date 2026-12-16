import type { Page } from './routes.ts';

export type NavEntry = {
  page: Page;
  sessionId: string | null;
};

export type NavHistoryState = {
  entries: NavEntry[];
  index: number;
};

const MAX_NAV_ENTRIES = 50;

export const sameNavEntry = (a: NavEntry | undefined, b: NavEntry | undefined) =>
  Boolean(a && b && a.page === b.page && a.sessionId === b.sessionId);

export function createHistoryState(initial: NavEntry): NavHistoryState {
  return { entries: [initial], index: 0 };
}

export function pushNavEntry(
  state: NavHistoryState,
  entry: NavEntry,
  maxEntries = MAX_NAV_ENTRIES,
): NavHistoryState {
  const current = state.entries[state.index];
  if (sameNavEntry(current, entry)) return state;
  const trimmed = state.entries.slice(0, state.index + 1);
  trimmed.push(entry);
  const overflow = Math.max(0, trimmed.length - Math.max(1, maxEntries));
  const entries = overflow > 0 ? trimmed.slice(overflow) : trimmed;
  return { entries, index: entries.length - 1 };
}

export const canStepBack = (state: NavHistoryState) => state.index > 0;
export const canStepForward = (state: NavHistoryState) =>
  state.index >= 0 && state.index < state.entries.length - 1;

export function stepNavBack(state: NavHistoryState): NavHistoryState {
  if (!canStepBack(state)) return state;
  return { ...state, index: state.index - 1 };
}

export function stepNavForward(state: NavHistoryState): NavHistoryState {
  if (!canStepForward(state)) return state;
  return { ...state, index: state.index + 1 };
}

export function currentNavEntry(state: NavHistoryState): NavEntry | undefined {
  return state.entries[state.index];
}
