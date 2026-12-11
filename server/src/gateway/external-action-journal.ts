export type ExternalActionKey = {
  ownerId: string;
  workspaceId: string;
  sessionId: string;
  runId: string;
  digest: string;
};
export type ExternalActionState = 'pending' | 'confirmed' | 'uncertain';
export type ExternalActionJournal = {
  reserveExternalAction(key: ExternalActionKey): boolean;
  settleExternalAction(key: ExternalActionKey, state: Exclude<ExternalActionState, 'pending'>): void;
  /** Drops a pending reservation whose action provably never reached the provider, so it may be tried again. */
  releaseExternalAction(key: ExternalActionKey): void;
};

/** Reserve before dispatch. A duplicate or unknown outcome must never be silently replayed.
 * This is conservative same-session/exact-payload suppression, not provider-wide exactly-once delivery.
 */
export async function executeJournaledAction<T>(
  journal: ExternalActionJournal,
  key: ExternalActionKey,
  execute: () => Promise<T>,
  notApplied: (error: unknown) => boolean = () => false,
): Promise<T> {
  if (!journal.reserveExternalAction(key)) throw new Error('EXTERNAL_ACTION_REVIEW_REQUIRED');
  let result: T;
  try {
    result = await execute();
  } catch (error) {
    // A refusal before or at the provider (not connected, missing scope, 401/403/429) wrote nothing: keep its own
    // error for the employee and allow the same action again once it is fixed. Anything else may have been applied.
    if (notApplied(error)) {
      journal.releaseExternalAction(key);
      throw error;
    }
    journal.settleExternalAction(key, 'uncertain');
    throw new Error('EXTERNAL_ACTION_REVIEW_REQUIRED');
  }
  journal.settleExternalAction(key, 'confirmed');
  return result;
}

/** Gateway codes Google's write path raises only when the request was refused before anything was applied. */
export const NOT_APPLIED_GOOGLE_WRITE_CODES = new Set([
  'GOOGLE_NOT_CONFIGURED',
  'GOOGLE_OPERATION_UNSUPPORTED',
  'INVALID_GOOGLE_INPUT',
  'GOOGLE_NOT_CONNECTED',
  'GOOGLE_PAUSED',
  'GOOGLE_REAUTH_REQUIRED',
  'GOOGLE_SCOPE_MISSING',
  'GOOGLE_POLICY_BLOCKED',
  'GOOGLE_RATE_LIMIT',
]);
