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
};

/** Reserve before dispatch. A duplicate or unknown outcome must never be silently replayed.
 * This is conservative same-session/exact-payload suppression, not provider-wide exactly-once delivery.
 */
export async function executeJournaledAction<T>(
  journal: ExternalActionJournal,
  key: ExternalActionKey,
  execute: () => Promise<T>,
): Promise<T> {
  if (!journal.reserveExternalAction(key)) throw new Error('EXTERNAL_ACTION_REVIEW_REQUIRED');
  let result: T;
  try {
    result = await execute();
  } catch {
    journal.settleExternalAction(key, 'uncertain');
    throw new Error('EXTERNAL_ACTION_REVIEW_REQUIRED');
  }
  journal.settleExternalAction(key, 'confirmed');
  return result;
}
