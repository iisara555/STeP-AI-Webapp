// Seasonal decorations over the chat (snow at the year's end, water at Songkran). Only the on/off choice is kept,
// in this browser; nothing about the account or its work is stored.

export type Season = 'snow' | 'songkran';

export const SEASON_KEYS: Record<Season, string> = { snow: 'step-snow', songkran: 'step-songkran' };
export const SEASON_LABELS: Record<Season, string> = { snow: 'หิมะตก', songkran: 'ละอองน้ำสงกรานต์' };

/** Snow 1 December to 6 January; Songkran water 10 to 16 April. By the device's own date. */
export function seasonOn(date: Date): Season | null {
  const month = date.getMonth(),
    day = date.getDate();
  if (month === 11 || (month === 0 && day <= 6)) return 'snow';
  if (month === 3 && day >= 10 && day <= 16) return 'songkran';
  return null;
}

/** On by default in its season; the person can turn each season off (or back on) in Settings. */
export function effectWanted(season: Season | null, saved: string | null): boolean {
  return season !== null && saved !== 'off';
}

/** Fewer flakes on small screens, so a phone stays calm and cheap to draw. Water drops are fewer still. */
export function flakeCount(width: number, height: number, season: Season = 'snow'): number {
  const area = (width * height) / 16000;
  // Water: a few larger drops. Snow: many fine flakes.
  if (season === 'songkran') return Math.round(Math.max(12, Math.min(90, Math.max(18, area)) * 0.55));
  return Math.round(Math.min(150, Math.max(30, area * 1.6)));
}

const SNOW_RADIUS = { min: 0.5, span: 1.1 };
const WATER_RADIUS = { min: 0.8, span: 2.4 };

/** Radius of a flake or water drop at a depth in [0, 1). Snow is fine (1.6–5 px dots); water drops stay larger. */
export function flakeRadius(depth: number, season: Season = 'snow'): number {
  const range = season === 'songkran' ? WATER_RADIUS : SNOW_RADIUS;
  return range.min + depth * range.span;
}

/** Near flakes (top two-thirds of the size span, roughly the front half) land on the message box; far ones fall past it. */
export function hitsLedge(r: number, season: Season = 'snow'): boolean {
  const range = season === 'songkran' ? WATER_RADIUS : SNOW_RADIUS;
  return r >= range.min + range.span / 3;
}
