// "แจ้งปัญหา / เสนอแนะ" from the web, to the same intake as STeP Desktop (harness scripts/skill-intake): the same
// payload and the same personal-data check. A verified Gateway session can also deliver to the local admin inbox
// when the intake requires a fresh Google sign-in. The Gateway sends it, so the
// employee's text is checked here before it leaves, and only the employee's own answer can be attached.
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { DEFAULT_SKILL_SUBMIT_URL } from '../../../harness/desktop/electron/policy.ts';
import {
  FEEDBACK_CATEGORIES,
  submitFeedback,
  type FeedbackSubmission,
} from '../../../harness/desktop/electron/skill-submit.ts';
import type { RuntimeManager } from '../workspace/manager.ts';
import type { FeedbackStore } from './feedback-store.ts';
import type { ProfileStore } from './profiles.ts';
import { GatewayError } from './runs.ts';

export { DEFAULT_SKILL_SUBMIT_URL, FEEDBACK_CATEGORIES };

export const SendFeedback = z.object({
  category: z.enum(FEEDBACK_CATEGORIES),
  text: z.string().trim().min(1).max(2000),
  includeName: z.boolean().default(false),
  /** The answer the employee chose to attach, named by where it is; the Gateway reads it from their Workspace. */
  answer: z
    .object({
      workspaceId: z.string().regex(/^ws_[0-9a-f]{32}$/),
      sessionId: z.string().min(1).max(200),
      index: z.number().int().min(0).max(100_000),
    })
    .optional(),
  errorCode: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{1,63}$/)
    .optional(),
});
export type SendFeedback = z.infer<typeof SendFeedback>;

export type FeedbackOptions = {
  manager: RuntimeManager;
  profiles?: ProfileStore;
  store?: FeedbackStore;
  privacy: (text: string) => { action: string };
  /** The intake's /exec URL; Desktop's built-in one unless the deployment names another. */
  url?: string;
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
};

export class FeedbackService {
  readonly url: string;
  constructor(private readonly options: FeedbackOptions) {
    this.url = options.url || DEFAULT_SKILL_SUBMIT_URL;
  }

  /** Where reports go, as the web's confirmation names it before anything is sent. */
  host() {
    return new URL(this.url).host;
  }

  async send(
    userId: string,
    identity: string,
    input: SendFeedback,
    senderEmail?: string,
  ): Promise<{ reference: string; delivery?: 'local' }> {
    let answer: string | undefined;
    if (input.answer) {
      const shown = await this.options.manager.messages(
        userId,
        input.answer.workspaceId,
        input.answer.sessionId,
      );
      const message = shown.find((m) => m.index === input.answer!.index);
      if (message?.role !== 'assistant') throw new GatewayError('FEEDBACK_INVALID');
      answer = message.text.slice(0, 8000);
    }
    // The full personal-data scan, as Desktop does: this text leaves for a shared sheet.
    if (this.options.privacy([input.text, answer || ''].join('\n')).action !== 'pass')
      throw new GatewayError('FEEDBACK_PRIVACY');
    if (this.options.store && !this.options.store.takeSubmissionSlot(userId))
      throw new GatewayError('FEEDBACK_SUBMIT_LIMIT');
    const profile = input.includeName ? await this.options.profiles?.get(userId) : null;
    const submission: FeedbackSubmission = {
      schema: 1,
      kind: 'feedback',
      category: input.category,
      text: input.text,
      ...(answer ? { answer } : {}),
      contributor: input.includeName
        ? {
            name: (profile?.display_name || '').slice(0, 80),
            team: (profile?.team || '').toUpperCase().slice(0, 80),
          }
        : { name: '', team: '' },
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      os: 'web',
      appVersion: 'STeP Cloud Workspace',
      identity,
    };
    let sent: { reference: string };
    let local = false;
    try {
      sent = await submitFeedback(this.url, submission, this.options.fetcher);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'FEEDBACK_SUBMIT_SIGN_IN' && this.options.store) {
        // The route already verified membership and CSRF. Do not make local delivery depend on Google's intake.
        sent = { reference: `FB-WEB-${randomUUID()}` };
        local = true;
      } else {
        throw new GatewayError(/^FEEDBACK_SUBMIT_[A-Z_]+$/.test(code) ? code : 'FEEDBACK_SUBMIT_FAILED');
      }
    }
    if (this.options.store) {
      const senderName = submission.contributor.name.trim();
      const senderTeam = senderName ? submission.contributor.team.trim() : '';
      const recordedEmail = senderName && senderEmail ? senderEmail.trim().toLowerCase() : '';
      try {
        this.options.store.record({
          reference: sent.reference,
          category: input.category,
          text: input.text,
          answer,
          senderName,
          senderTeam,
          senderEmail: recordedEmail,
          errorCode: input.errorCode,
        });
      } catch {
        if (local) throw new GatewayError('FEEDBACK_SUBMIT_FAILED');
        console.error('feedback mirror failed');
      }
    }
    return local ? { ...sent, delivery: 'local' } : sent;
  }
}
