/** Browser-safe subset of harness/desktop/src/app-shared.tsx so ClaimCaseChat does not bundle Desktop Electron screens. */
export const checkStillRunning = (startedAt?: string) =>
  Boolean(startedAt) && Date.now() - Date.parse(startedAt!) < 10 * 60_000;
