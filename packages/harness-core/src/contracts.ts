import type { InvitationPresentation } from '../vendor/desktop/invitation.ts';
import type { DraftNode } from '../vendor/desktop/draft.ts';

export type Visibility = 'private' | 'workspace';
export type MemberRole = 'owner' | 'admin' | 'member';
export type PresenceMember = { name: string; you: boolean };
export interface AiService {
  provider: 'gemini' | 'openrouter_free';
  model: string;
  upstream: string;
  displayName: string;
  consentId: string;
  configured: boolean;
  textOnly: boolean;
  /** Gemini on a Google AI Studio free key: Google may use what is sent, so every consent says so. */
  freeTier?: boolean;
}
export type RunStatus =
  'queued' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export interface Tenant {
  id: string;
  name: string;
  active: boolean;
  storage_limit: number;
  member_storage_limit: number;
  monthly_ai_budget_cents: number;
  input_cents_per_million: number | null;
  output_cents_per_million: number | null;
  free_ai_trial_enabled?: boolean;
  free_ai_daily_limit?: number;
}
export interface Membership {
  tenant_id: string;
  user_id: string;
  role: MemberRole;
  active: boolean;
  email?: string;
  display_name?: string;
}
export interface Workspace {
  id: string;
  tenant_id: string;
  created_by: string;
  name: string;
  description: string;
}
export interface Memory {
  id: string;
  tenant_id: string;
  owner_id: string;
  workspace_id: string | null;
  visibility: Visibility;
  title: string;
  body: string;
  kind: 'preference' | 'reference' | 'feedback' | 'project';
  confirmed: boolean;
  origin: string;
  expires_at: string | null;
  created_at: string;
}
/** One employee's own profile and assistant preferences in one tenant. Only that employee reads or edits it. */
export interface MemberProfile {
  tenant_id: string;
  user_id: string;
  display_name: string;
  team: string;
  avatar: string;
  avatar_image?: string;
  assistant_name: string;
  chat_language: 'auto' | 'th' | 'en';
  personality: 'coworker' | 'professional' | 'concise' | 'custom';
  assistant_tone: string;
  interaction_style: 'standard' | 'witty' | 'ob-oon';
  language_style: 'standard' | 'northern-thai' | 'custom';
  custom_language_style?: string;
  updated_at?: string;
}
export interface DocumentRecord {
  id: string;
  tenant_id: string;
  owner_id: string;
  workspace_id: string | null;
  visibility: Visibility;
  name: string;
  mime: string;
  bytes: number;
  source_kind: 'upload' | 'drive';
  drive_file_id: string | null;
  object_path: string | null;
  /** Cloud Workspace's privacy-safe locator for the file-reading tool; downloads still use object_path. */
  file_reference?: string;
  status: 'uploading' | 'ready' | 'processing' | 'error';
  error_code: string | null;
  derived_from?: string | null;
  extracted_text?: string | null;
  created_at: string;
}
export interface Conversation {
  id: string;
  tenant_id: string;
  owner_id: string;
  workspace_id: string | null;
  visibility: Visibility;
  title: string;
  version: number;
  draft: string;
  draft_document?: DraftNode;
  draft_source_index?: number;
  draft_versions?: { revision: number; at: string }[];
  /** Cloud Workspace: the agency's Word form the draft follows. `problem` says why Word cannot be laid into it. */
  draft_form?: { name: string; font?: string; problem?: string };
  /** Cloud Workspace: an invitation letter's QR links and register of recipients. */
  draft_invitation?: InvitationPresentation;
  /** Returned by the sessions table; the sidebar groups tasks by it. */
  created_at?: string;
  /** Cloud Workspace: the engine's task status (idle, running, review, error…), as Desktop's task list shows it. */
  status?: string;
  /** Cloud Workspace: pinned to the top of the task list, as on Desktop. */
  pinned?: boolean;
  /** Cloud Workspace: the task has a saved draft. Its list carries this flag, not the draft text. */
  has_draft?: boolean;
}
export interface SourceRef {
  id: string;
  title: string;
  location: string;
  version?: string;
  kind: 'organization' | 'document' | 'google';
}
export interface SavedToolCall {
  id: string;
  tool: string;
  label: string;
  target?: string;
  at: number;
  endAt?: number;
  ok?: boolean;
  code?: string;
}
export interface ChatMessage {
  draftSummary?: boolean;
  documentTool?: string;
  documentVariant?: string;
  id: string;
  role: 'user' | 'assistant' | 'status';
  body: string;
  sources: SourceRef[];
  created_at: string;
  /** Cloud Workspace: the answer's place in the engine's conversation, which a rating names. */
  index?: number;
  /** Cloud Workspace: Desktop's rating of an answer. */
  feedback?: 'good' | 'fix';
  /** Cloud Workspace: how long the answer took (ms). */
  ms?: number;
  /** Cloud Workspace: Desktop's thinking record, shown folded above the answer. */
  thinking?: unknown;
  /** Cloud Workspace: privacy-checked summary of tools used to produce this answer, preserved across reloads. */
  tools?: SavedToolCall[];
  /** Cloud Workspace: statements about STeP the documents did not support (none listed = all were supported). */
  check?: { unsupported: { claim: string; reason: string }[] };
  /** Cloud Workspace: when the check of this answer started; gone once it has a result. */
  checkPending?: string;
}
/** The inference source for a Cloud Workspace chat request. */
export type AiSource = 'organization' | 'local';
/** How hard the AI thinks for a turn, when the employee picks it; unset = the model's own default. */
export const RUN_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type RunEffort = (typeof RUN_EFFORTS)[number];

export interface Run {
  id: string;
  tenant_id: string;
  actor_id: string;
  session_id: string | null;
  document_id: string | null;
  kind: 'chat' | 'document' | 'receipt';
  status: RunStatus;
  error_code: string | null;
  partial: string;
  result: unknown;
  created_at: string;
  /** The document tool a chat run drafted with, read from its input. */
  document_tool?: string | null;
  /** Cloud Workspace: the run's latest short progress line, as Desktop's working line shows it. */
  activity?: string;
}
export interface Skill {
  tenant_id?: string;
  id: string;
  skill_key: string;
  title: string;
  description: string;
  instructions: string;
  metadata: Record<string, unknown>;
  source_version: string;
}
export interface ReceiptResult {
  document_type: 'full_tax_invoice' | 'abbreviated_tax_invoice' | 'cash_bill' | 'general_receipt' | 'unknown';
  complete: 'complete' | 'incomplete' | 'uncertain';
  checks: {
    field: string;
    status: 'found' | 'missing' | 'uncertain' | 'mismatch';
    value: string | null;
    evidence: string | null;
  }[];
  signature: 'present' | 'absent' | 'uncertain';
  next_steps: string[];
  warnings: string[];
}
export interface Snapshot {
  ai?: AiService;
  user: { id: string; email?: string; name?: string };
  tenants: Tenant[];
  memberships: Membership[];
  workspaces: Workspace[];
  sessions: Conversation[];
  memories: Memory[];
  documents: DocumentRecord[];
  skills: Skill[];
  /** The signed-in employee's own profiles, one per tenant at most. */
  profiles?: MemberProfile[];
}
export interface ErrorView {
  title: string;
  detail: string;
  action: string;
  retry: boolean;
}
export type ActiveAssistantSource = 'calendar' | 'gmail' | 'tasks' | 'workspace';
export type ActiveAssistantAutomationId =
  | 'calendar-conflicts'
  | 'morning-brief'
  | 'gmail-triage'
  | 'tasks-due'
  | 'workspace-events'
  | 'meeting-auto-prep'
  | 'ai-prep';
export type ActiveAssistantSuggestionKind =
  | 'org-date'
  | 'overlap'
  | 'invitation'
  | 'meeting-prep'
  | 'email-reply'
  | 'task-due'
  | 'meeting-transcript'
  | 'receipt-review'
  | 'followup-due';
export type ActiveAssistantSnoozePreset = '15m' | '1h' | 'tomorrow';
export type ActiveAssistantQuietHours = {
  enabled: boolean;
  start: string;
  end: string;
};
export type ActiveAssistantMuteRule = {
  id: string;
  type: 'sender' | 'topic';
  value: string;
  label: string;
  createdAt: string;
};
export type ActiveAssistantFollowUp = {
  id: string;
  title: string;
  waitingOn?: string;
  dueAt: string;
  createdAt: string;
  sourceKind?: ActiveAssistantSuggestionKind;
  workspaceId?: string;
  sessionId?: string;
};
export type ActiveAssistantPreparedPack = {
  status: 'needs_review';
  preparedAt: string;
  topic?: string;
  decision?: string;
  preparation?: string;
  location?: string;
  relatedEmails?: { subject: string; from: string }[];
  relatedTasks?: { title: string; overdue?: boolean; listTitle?: string }[];
  relatedFiles?: { name: string; workspaceId?: string }[];
  checklist: string[];
  /** Points the organization's AI suggests preparing (only with the person's "ai-prep" switch on). */
  aiPoints?: string[];
};
export type ActiveAssistantAction = {
  id: string;
  label: string;
  prompt: string;
  autoSubmit?: boolean;
};
export type ActiveAssistantSuggestion = {
  id: string;
  kind: ActiveAssistantSuggestionKind;
  source?: ActiveAssistantSource;
  priority?: 'high' | 'normal';
  status?: 'needs_review' | 'ready';
  createdAt?: string;
  title?: string;
  summary?: string;
  preparedDraft?: string;
  /** preparedDraft was written by the organization's AI for this card and waits for the person's review. */
  aiPrepared?: boolean;
  preparedPack?: ActiveAssistantPreparedPack;
  events: { title: string; start: string; end: string; allDay: boolean }[];
  meta?: {
    from?: string;
    subject?: string;
    receivedAt?: string;
    dueAt?: string;
    listTitle?: string;
    threadId?: string;
    workspaceId?: string;
    fileName?: string;
    durationSec?: number;
    receiptId?: string;
    issueCount?: number;
    missingFields?: string[];
    meetingKey?: string;
    followUpId?: string;
    waitingOn?: string;
    sessionId?: string;
    /** Where a reply from an email card goes (the Reply-To or From address of the email). */
    replyTo?: string;
    /** What one of STeP's own dates is, on an org-date card. */
    orgDate?: 'holiday' | 'deadline' | 'event';
  };
  actions?: ActiveAssistantAction[];
  /** What the person already did with this email card's reply from the card itself (gateway: suggestions/:id/mail). */
  mail?: { state: 'drafted' | 'sent'; at: string };
};
export type ActiveAssistantBrief = {
  generatedAt: string;
  dateLabel: string;
  headline: string;
  meetingsToday: {
    meetingKey?: string;
    title: string;
    start: string;
    end: string;
    allDay: boolean;
    waiting?: boolean;
  }[];
  unreadImportantEmails: {
    id: string;
    subject: string;
    from: string;
    snippet: string;
    receivedAt: string;
  }[];
  dueTasks: { id: string; title: string; due?: string; listTitle?: string; overdue?: boolean }[];
  sourcesUsed: ActiveAssistantSource[];
};
export type ActiveAssistantAutomation = {
  id: ActiveAssistantAutomationId;
  enabled: boolean;
  available: boolean;
  requiredService: ActiveAssistantSource;
  scheduleLabel: string;
};
export type ActiveAssistantActivity = {
  at: string;
  kind: 'check' | 'prep' | 'nudge';
  text: string;
};
export type ActiveAssistantState = {
  available: boolean;
  enabled: boolean;
  connectedSources?: ActiveAssistantSource[];
  automations?: ActiveAssistantAutomation[];
  quietHours?: ActiveAssistantQuietHours;
  inQuietHours?: boolean;
  snoozedCount?: number;
  mutedRules?: ActiveAssistantMuteRule[];
  followUps?: ActiveAssistantFollowUp[];
  lastCheck: { at: string; outcome: 'complete' | 'partial' | 'failed' } | null;
  brief?: ActiveAssistantBrief | null;
  /** The person hid this sender's mail several times: offer to stop cards from them (once, until they answer). */
  muteOffer?: { from: string; hides: number };
  /** What the assistant did on its own lately (checks, AI drafts, nudges), newest first. */
  activity?: ActiveAssistantActivity[];
  /** What a card may do by itself with the person's Google (their connected services and the admin's switch). */
  can?: { draft?: boolean; send?: boolean; tone?: boolean; rsvp?: boolean };
  suggestions: ActiveAssistantSuggestion[];
};
/** Tones an email card can rewrite its reply in (organization AI, the person's button press). */
export type ActiveAssistantMailTone = 'formal' | 'brief' | 'friendly';
