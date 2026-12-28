import type { FormStep } from '../google-forms.ts';
export type ExternalActionKey = {
  ownerId: string;
  workspaceId: string;
  sessionId: string;
  runId: string;
  digest: string;
};
export type ExternalActionState = 'pending' | 'confirmed' | 'uncertain' | 'partial';
export type ExternalActionJournal = {
  /** The recorded state of this exact action in this conversation, from any run, or undefined if never tried. */
  externalActionState(key: Omit<ExternalActionKey, 'runId'>): ExternalActionState | undefined;
  /** Reserves the action; with `repeat`, a settled earlier attempt is replaced (never one still in flight). */
  reserveExternalAction(key: ExternalActionKey, repeat?: boolean): boolean;
  settleExternalAction(
    key: ExternalActionKey,
    state: Exclude<ExternalActionState, 'pending'>,
    step?: FormStep,
  ): void;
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
  /** The employee saw that this exact action was tried before and confirmed doing it again. */
  repeat = false,
  incomplete?: (result: T) => FormStep | undefined,
): Promise<T> {
  if (!journal.reserveExternalAction(key, repeat)) throw new Error('EXTERNAL_ACTION_REVIEW_REQUIRED');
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
  const step = incomplete?.(result);
  if (step) journal.settleExternalAction(key, 'partial', step);
  else journal.settleExternalAction(key, 'confirmed');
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
  // Apps Script: refused before the content update (preflight) or by Google before anything changed.
  'GOOGLE_SCRIPT_API_OFF',
  'GOOGLE_SOURCE_CHANGED',
  'GOOGLE_FORMS_API_OFF',
]);

/** What the AI is told (and passes on to the employee) when a Google write is held back. */
export const EXTERNAL_ACTION_NOTES: Record<string, string> = {
  EXTERNAL_ACTION_REVIEW_REQUIRED:
    'ระบบไม่แน่ใจว่าคำสั่งนี้ทำใน Google สำเร็จหรือไม่ จึงไม่ส่งซ้ำเอง ให้ผู้ใช้ตรวจใน Google ก่อน ถ้ายังไม่เกิดผลและต้องการทำอีกครั้ง ให้สั่งใหม่ ระบบจะถามยืนยันการทำซ้ำ',
  EXTERNAL_ACTION_IN_PROGRESS: 'คำสั่งเดียวกันนี้กำลังทำอยู่ รอผลก่อน ไม่ต้องสั่งซ้ำ',
};

/** The confirmation card's text when this exact action was already done or may have been done in this conversation. */
export function repeatWarning(state: Exclude<ExternalActionState, 'pending'>) {
  if (state === 'partial') return 'สร้างแบบฟอร์มไว้แล้ว แต่ยังตั้งค่าไม่ครบ โปรดใช้ลิงก์แก้ไขแบบฟอร์มเดิม';
  return state === 'confirmed'
    ? 'คำสั่งเดียวกันนี้ทำสำเร็จไปแล้วในแชตนี้ ถ้าทำอีกครั้งจะได้ผลซ้ำ (เช่น นัดหรืออีเมลซ้ำ)'
    : 'คำสั่งเดียวกันนี้เคยส่งแล้วแต่ระบบไม่แน่ใจผล ตรวจใน Google ก่อนว่ายังไม่เกิดผล';
}
