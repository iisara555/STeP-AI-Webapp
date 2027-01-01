import type {
  AiSource,
  ChatMessage,
  Conversation,
  Run,
  RunEffort,
} from '../../packages/harness-core/src/contracts.ts';
import type { InvitationPresentation } from '../../packages/harness-core/vendor/desktop/invitation.ts';
import type { VisionImage } from './vision-images.ts';

/** Types, limits and pure helpers of the chat view (Chat.tsx), kept apart so they can be read and tested alone. */

/** Run codes for a plan that stopped part-way; the checklist's "ทำต่อตามแผน" continues it. */
export const PLAN_STOP_CODES = new Set(['PLAN_INCOMPLETE', 'PLAN_BLOCKED', 'LONG_TASK_BUDGET']);
export const UPLOADS_AT_ONCE = 3;
/** Waits between looks for the result of an answer's check, which takes some seconds after the answer. */
export const CHECK_READS_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
/** A file still being sent from the composer: shown the moment it is picked, with how much of it has gone. */
export type ComposerUpload = {
  key: string;
  name: string;
  previewUrl?: string;
  percent: number;
  stop: () => void;
};
export type AttachedFile = {
  id: string;
  name: string;
  file?: File;
  audio?: boolean;
  previewUrl?: string;
  reference?: string;
  /** The agency's Word form this draft is laid into. */
  form?: boolean;
};
export type Plan = {
  provider: string;
  providerConsent: string;
  documents: { id: string; name: string }[];
  memories: { id: string; title: string }[];
  google: boolean;
  /** Cloud Workspace: reading Google is offered for this request but not needed to start. */
  googleOptional?: boolean;
  /** The Google services the person connected, as the dialog names them. */
  googleLabel?: string;
  /** True when the employee's own name and answer style travel with the request. */
  profile?: boolean;
};
/** A Workspace file already uploaded for the request; a photo or PDF keeps its File so its pictures can go too. */
export type PreparedAttachment = {
  id: string;
  name: string;
  file?: File;
  audio?: boolean;
  reference?: string;
  /** The agency's Word form: the draft is exported as Word into it. */
  form?: boolean;
};
export const EFFORT_LABEL: Record<RunEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra',
  max: 'Max',
};
/** A request prepared on the home screen and handed to a newly created conversation. */
export type PreparedText = {
  sessionId: string;
  text: string;
  submit?: boolean;
  aiSource?: AiSource;
  documents?: string[];
  documentTool?: string;
  /** The document form's kind, sent with the first draft of that tool as Desktop does. */
  documentVariant?: string;
  /** An invitation letter's QR links and recipients, sent beside its first draft. */
  documentInvitation?: InvitationPresentation;
  /** Files the document form attached (its source, agency form or meeting transcript), shown in the composer. */
  attachments?: PreparedAttachment[];
  /** Pictures of the attached photos and scanned PDF pages, sent with the first turn. */
  images?: VisionImage[];
  /** Explicit workflow (`plan` drafts and holds for employee approval; `research` searches the web first). */
  workflow?: ChatWorkflow;
};
export type ChatWorkflow = 'plan' | 'execute' | 'research';
/** Desktop's "/" token at the end of the composer (desktop/src/composer-command.ts trailingSkillToken). */
export const trailingSkillToken = (value: string) => {
  const match = /(?:^|\s)\/([\p{L}\p{M}\p{N}_-]*)$/u.exec(value);
  return match ? { query: match[1], start: match.index + match[0].indexOf('/') } : undefined;
};
export const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
export const titleFrom = (text: string) => {
  const line = text.trim().split('\n')[0];
  return line.length > 60 ? line.slice(0, 57) + '…' : line || 'งานใหม่';
};
/**
 * How long to gather tokens before drawing again. Each draw parses the whole answer as Markdown, so a long answer
 * waits a little longer between draws (80 ms for a short one, at most 320 ms from about 12,000 characters). On a
 * phone this keeps the main thread free for typing; the words shown are the same, only fewer intermediate frames.
 */
export const streamBatchMs = (length: number) => Math.min(320, 80 + Math.floor(length / 50));

/** The run's answer when the transcript already ends with it (saved at or after the run started). */
export const savedAnswer = (messages: ChatMessage[], run: Run) => {
  const last = messages.at(-1);
  if (last?.role !== 'assistant') return undefined;
  const at = Date.parse(last.created_at);
  const started = Date.parse(run.created_at);
  return Number.isFinite(at) && Number.isFinite(started) && at >= started ? last.body : undefined;
};

export const carriesFiles = (transfer: DataTransfer) =>
  transfer.types.includes('Files') || Array.from(transfer.items).some((item) => item.kind === 'file');

export type ChatSessionRead = {
  documentVariant?: string;
  session: Conversation;
  messages: ChatMessage[];
  runs: Run[];
  documentTool?: string;
};
