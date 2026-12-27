// Falling snow is a seasonal decoration only. The choice is kept in this browser; nothing about the account or its
// work is stored.

export const SNOW_KEY = 'step-snow';

/** 1 December to 6 January, by the device's own date. */
export function inSnowSeason(date: Date): boolean {
  const month = date.getMonth();
  return month === 11 || (month === 0 && date.getDate() <= 6);
}

/** On by default in season; the person can turn it off (or back on) in Settings. */
export function snowWanted(saved: string | null, date: Date): boolean {
  if (!inSnowSeason(date)) return false;
  return saved !== 'off';
}

/** Fewer flakes on small screens, so a phone stays calm and cheap to draw. */
export function flakeCount(width: number, height: number): number {
  return Math.round(Math.min(90, Math.max(18, (width * height) / 16000)));
}
