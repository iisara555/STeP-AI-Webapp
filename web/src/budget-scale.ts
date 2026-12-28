// How far the budget sliders reach. The range follows the money there is, so more credit needs no code change, and the
// step grows with it so a slider never has more than about 100 stops (each a few pixels wide on a phone).

const STEPS = [1, 5, 10, 50, 100, 500, 1_000];

/** The slider's step and round top for an amount it must reach; `min` equals the step, so every stop is round. */
export function sliderScale(reach: number) {
  const step = STEPS.find((s) => reach / s <= 100) ?? STEPS[STEPS.length - 1];
  return { min: step, step, max: Math.max(2, Math.ceil(reach / step)) * step };
}

/** Without news from OpenRouter, and while the credit is small, the sliders still reach this far. */
const LEAST_REACH = 50;

/**
 * The most the organization's slider should reach: this month's spending plus the credit left, or the key's own
 * monthly limit when that is higher, and never less than the budget set now. An operator's ceiling wins.
 */
export function orgReach(now: {
  capUsd: number;
  spentUsd: number;
  creditLeft?: number | null;
  keyLimit?: number | null;
  ceilingUsd?: number;
}) {
  const reach = Math.max(
    LEAST_REACH,
    now.capUsd,
    now.spentUsd + Math.max(0, now.creditLeft ?? 0),
    now.keyLimit ?? 0,
  );
  return Math.min(reach, now.ceilingUsd ?? Infinity);
}

/** One person's slider: enough room above the cap set now, never more than the organization's budget. */
export const personReach = (orgUsd: number, capUsd: number) =>
  Math.min(orgUsd, Math.max(LEAST_REACH, capUsd * 2));
