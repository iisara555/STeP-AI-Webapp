// Shared Bangkok (Asia/Bangkok, UTC+7) calendar helpers for daily/monthly usage counters and reports.
// Thailand does not observe daylight saving time, so a fixed +07:00 offset matches IANA Asia/Bangkok.
export const BANGKOK_OFFSET_MS = 7 * 3_600_000;

/** The YYYY-MM-DD calendar day in Bangkok time for the given epoch milliseconds. */
export const bangkokDay = (ms: number = Date.now()): string =>
  new Date(ms + BANGKOK_OFFSET_MS).toISOString().slice(0, 10);

/** The YYYY-MM calendar month in Bangkok time for the given epoch milliseconds. */
export const bangkokMonth = (ms: number = Date.now()): string =>
  new Date(ms + BANGKOK_OFFSET_MS).toISOString().slice(0, 7);

/** Converts an ISO-8601 timestamp into its Bangkok YYYY-MM-DD day; falls back to prefix if unparseable. */
export function bangkokDayOfIso(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? bangkokDay(ms) : iso.slice(0, 10);
}

/** Returns the half-open UTC ISO range [startIso, endIso) covering one Bangkok YYYY-MM-DD day. */
export function bangkokDayUtcBounds(day: string): { startIso: string; endIso: string } {
  const startMs = Date.parse(`${day}T00:00:00+07:00`);
  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(startMs + 86_400_000).toISOString(),
  };
}
