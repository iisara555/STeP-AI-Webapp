// Snow that settles on a ledge (the bottom of the screen, the top of the message box). A ledge is a row of columns,
// each with a height in CSS pixels. Pure numbers only, so it can be tested without a canvas.

export const CELL = 4;

export type Pile = {
  left: number;
  /** The y of the surface the snow sits on. */
  top: number;
  width: number;
  heights: Float32Array;
  /** The most each column can hold: bumpy, and rounded off at both ends so the pile never ends in a wall. */
  caps: Float32Array;
};

/** A small fixed wobble per column, so two loads of the page do not need random numbers to look natural. */
function wobble(i: number, seed: number) {
  const a =
    Math.sin(i * 0.37 + seed) * 0.5 +
    Math.sin(i * 0.11 + seed * 2.3) * 0.35 +
    Math.sin(i * 1.3 + seed) * 0.15;
  return 0.72 + a * 0.28;
}

export function makePile(
  left: number,
  top: number,
  width: number,
  max: number,
  fill: number,
  seed = 1,
  flat = false,
): Pile {
  const count = Math.max(2, Math.ceil(width / CELL) + 1);
  const heights = new Float32Array(count);
  const caps = new Float32Array(count);
  const taper = Math.min(count / 2, Math.max(flat ? 2 : 3, Math.round(count * (flat ? 0.02 : 0.08))));
  for (let i = 0; i < count; i++) {
    const edge = Math.min(1, Math.min(i, count - 1 - i) / taper);
    caps[i] = max * (flat ? 1 : wobble(i, seed)) * Math.sqrt(edge);
    heights[i] = caps[i] * fill;
  }
  return { left, top, width, heights, caps };
}

/** Height of the snow surface at x, or -1 when x is off this ledge. */
export function surfaceAt(pile: Pile, x: number): number {
  const at = (x - pile.left) / CELL;
  if (at < 0 || at > pile.heights.length - 1) return -1;
  const i = Math.floor(at);
  const j = Math.min(pile.heights.length - 1, i + 1);
  const f = at - i;
  return pile.heights[i] * (1 - f) + pile.heights[j] * f;
}

/** A flake of radius r lands at x: its snow spreads over a few columns, never past each column's cap. */
export function land(pile: Pile, x: number, r: number, gain = 1) {
  const centre = Math.round((x - pile.left) / CELL);
  const spread = 2;
  const amount = r * 0.55 * gain;
  for (let d = -spread; d <= spread; d++) {
    const i = centre + d;
    if (i < 0 || i >= pile.heights.length) continue;
    const share = amount * (1 - Math.abs(d) / (spread + 1));
    pile.heights[i] = Math.min(pile.caps[i], pile.heights[i] + share);
  }
}

/** Steep steps slide a little toward the lower neighbour, so the outline stays soft. */
export function settle(pile: Pile) {
  const h = pile.heights;
  for (let i = 1; i < h.length; i++) {
    const diff = h[i] - h[i - 1];
    if (Math.abs(diff) <= 1.2) continue;
    const move = diff * 0.12;
    const hi = diff > 0 ? i : i - 1;
    const lo = diff > 0 ? i - 1 : i;
    const room = pile.caps[lo] - h[lo];
    const take = Math.min(Math.abs(move), Math.max(0, room));
    h[hi] -= take;
    h[lo] += take;
  }
}

/** Keep the snow when a ledge only moves (the message box grows); start a new pile when its width changes. */
export function follow(pile: Pile | null, left: number, top: number, width: number, make: () => Pile): Pile {
  if (pile && Math.abs(pile.width - width) < 1 && Math.abs(pile.left - left) < 1) {
    pile.top = top;
    return pile;
  }
  return make();
}

/**
 * The pointer, a circle of `radius` at (x, y), ploughs through the pile: no column may reach into the circle.
 * Returns how much snow (in column-pixels) was pushed off, so the caller can throw some of it into the air.
 */
export function sweep(pile: Pile, x: number, y: number, radius: number): number {
  if (y > pile.top + radius || y < pile.top - radius - 40) return 0;
  const from = Math.max(0, Math.floor((x - radius - pile.left) / CELL));
  const to = Math.min(pile.heights.length - 1, Math.ceil((x + radius - pile.left) / CELL));
  let removed = 0;
  for (let i = from; i <= to; i++) {
    const dx = pile.left + i * CELL - x;
    if (Math.abs(dx) >= radius) continue;
    const reach = pile.top - (y + Math.sqrt(radius * radius - dx * dx));
    const allowed = Math.max(0, reach);
    if (pile.heights[i] > allowed) {
      removed += pile.heights[i] - allowed;
      pile.heights[i] = allowed;
    }
  }
  return removed;
}

/**
 * Water finds its level: neighbours even out, and every column is drawn toward the pool's mean, so a hole swept in
 * the water closes in about a second. The total stays the same (as far as the caps allow).
 */
export function flow(pile: Pile, rate = 0.9, pull = 0.03) {
  const h = pile.heights;
  for (let i = 1; i < h.length; i++) {
    const move = (h[i] - h[i - 1]) * rate * 0.5;
    const hi = move > 0 ? i : i - 1;
    const lo = move > 0 ? i - 1 : i;
    const take = Math.min(Math.abs(move), Math.max(0, pile.caps[lo] - h[lo]));
    h[hi] -= take;
    h[lo] += take;
  }
  let total = 0;
  for (let i = 0; i < h.length; i++) total += h[i];
  const mean = total / h.length;
  let after = 0;
  for (let i = 0; i < h.length; i++) {
    h[i] = Math.min(pile.caps[i], h[i] + (mean - h[i]) * pull);
    after += h[i];
  }
  // Pulling toward the mean can shave a capped column; hand that back evenly so no water is lost.
  const lost = total - after;
  if (lost > 1e-6) {
    let room = 0;
    for (let i = 0; i < h.length; i++) room += pile.caps[i] - h[i];
    if (room > 0) for (let i = 0; i < h.length; i++) h[i] += (lost * (pile.caps[i] - h[i])) / room;
  }
}
