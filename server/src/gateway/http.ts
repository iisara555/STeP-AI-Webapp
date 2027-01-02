import {
  executeJournaledAction,
  NOT_APPLIED_GOOGLE_WRITE_CODES,
  repeatWarning,
  type ExternalActionJournal,
} from './external-action-journal.ts';
// The Gateway's HTTP surface (ADR 0001 §3). The browser reaches Workspaces only through these routes: no runtime
// port, IPC channel, Docker socket or SQLite file is ever exposed. Every route but /healthz needs an invited
// identity, and a Workspace or run is found only under its owner.
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { evaluatePrivacyGate } from '../../../harness/src/modules/privacy/index.js';
import { decodeBase64Image } from '../image-magic.ts';
import {
  AskInput,
  RunEffort,
  VISION_BYTES_MAX,
  DOC_IMAGE_MAX,
  DraftEdit,
  DraftImageAdd,
  FormExport,
  InvitationEdit,
  HostCalls,
  WorkspaceError,
  WorkspaceId,
  WorkspaceName,
} from '../workspace/contract.ts';
import { CREATE_FORM, incompleteForm } from '../google-forms.ts';
import { cloudGoogleInvocation, GOOGLE_READS, type CloudGoogleRequest } from '../google-reads.ts';
import { formatGoogleWriteConfirmation } from '../google-tool.ts';
import { ImportConversations } from '../workspace/desktop-import.ts';
import type { RuntimeManager } from '../workspace/manager.ts';
import { ANNOUNCEMENT_IMAGE_MAX, AnnouncementInput, type AdminPolicyStore } from './admin-policy.ts';
import { ASR_MODEL_IDS, ASR_MODELS } from '../meeting-asr/models.ts';
import { auditEntriesToCsv, readAuditEntries, type Audit } from './audit.ts';
import type { Authenticator, Identity } from './auth.ts';
import { codeOf, DEFAULT_QUOTAS, GatewayError, type Quotas, type RunService } from './runs.ts';
import type { ResearchLimits } from './research-limits.ts';
import type { BrowserActions } from './browser-actions.ts';
import type { PythonSandbox } from './python-sandbox.ts';
import {
  appFrameRequestAllowed,
  appLibraryFile,
  appPageHeaders,
  MAX_APP_PAGE_BYTES,
  prepareAppPage,
  sendAppLibrary,
} from './web-apps.ts';
import type { McpConnectors } from './mcp-connectors.ts';
import type { WebVault } from './vault.ts';
import type { FileStore } from './files.ts';
import { listArtifacts } from './artifacts.ts';
import { MEMORY_LIMIT, SaveMemory, type MemoryStore } from './memories.ts';
import { MemoryToolCall, type MemoryTool } from './memory-tool.ts';
import { NoteTaskExports, noteTaskConfirmation } from './note-tasks.ts';
import type { AiNotes } from './ai-notes.ts';
import { NOTE_BYTES, NOTE_CHARS, noteMode, noteBody } from '../../../packages/harness-core/src/ai-note.ts';
import { extractLearningCandidate, LEARNING_KINDS, LearningStore } from './learning.ts';
import { chosenTeams, runPreferences, type ChosenTeam, type ProfileStore } from './profiles.ts';
import { DEFAULT_PUSH_PREFERENCES, type PushService } from './push.ts';
import {
  DismissAnnouncement,
  SeenSetup,
  SeenTour,
  SeenWhatsNew,
  type OnboardingStore,
} from './onboarding.ts';
import { GreetingConsent, type GreetingService } from './greetings.ts';
import { OrgCalendarInput, type OrgCalendar } from './org-calendar.ts';
import type { SkillLibrary } from './skills.ts';
import { SKILL_LIMITS, validateSkillKey, type SkillPublisher } from './skill-publisher.ts';
import { RECEIPT_MAX_BYTES, type ReceiptService } from './receipts.ts';
import { SaveTask, type ScheduleService } from './schedules.ts';
import { scheduleHost } from './schedule-host.ts';
import { GoogleServices, type GoogleService } from './google.ts';
import { manifestFacts } from '../apps-script.ts';
import { BriefSettings, type MorningBriefService } from './morning-brief.ts';
import {
  FollowUpInputSchema,
  MuteRuleInputSchema,
  QuietHoursSchema,
  type ActiveAssistant,
} from './active-assistant.ts';
import type { InviteList } from './invites.ts';
import type { AccountUsage } from './quota-store.ts';
import type { SystemStatus } from './system-status.ts';
import { FEEDBACK_CATEGORIES, SendFeedback, type FeedbackService } from './feedback.ts';
import {
  FEEDBACK_STATUSES,
  type FeedbackCategory,
  type FeedbackStatus,
  type FeedbackStore,
} from './feedback-store.ts';
import { clearSessionCookieHeader, parseCookie, sessionCookieHeader, type SessionStore } from './sessions.ts';
import { SearchService } from './search.ts';
import { bangkokDay, bangkokDayOfIso, bangkokMonth } from './thai-time.ts';
import type { KnowledgeService } from './knowledge.ts';
import { KNOWLEDGE_LIMITS } from './knowledge-editor.ts';
import type { PacketExportFormat, ReceiptPacketService } from './receipt-packets.ts';
import type { MeetingAudioService } from './meeting-audio.ts';
import {
  Digest,
  ImportPersonalSkill,
  PERSONAL_SKILL_PREFIX,
  ReplacePersonalSkill,
  reviewSkill,
  skillDigest,
  skillFile,
  skillFixes,
  type PersonalSkillStore,
} from './personal-skills.ts';
import type { SkillProposalStore } from './skill-proposals.ts';
import type { SkillProposalAlert } from './telegram.ts';
import { DraftSkill, type SkillWriter } from './skill-writer.ts';
import { isProfilePhoto, PROFILE_PHOTO_MAX_CHARS } from '../../../packages/harness-core/src/profile-photo.ts';
import { PACKET_LIMITS } from '../../../harness/desktop/src/receipt-packet.ts';

export type GatewayOptions = {
  manager: RuntimeManager;
  runs: RunService;
  authenticate: Authenticator;
  audit: Audit;
  /** The web app's origin; requests from any other browser origin are refused. */
  origin?: string;
  quotas?: Quotas;
  heartbeatMs?: number;
  now?: () => number;
  /** The organization's Skills; without it the Skills routes answer an empty list and runs cannot name one. */
  skills?: SkillLibrary;
  skillPublisher?: SkillPublisher;
  personalSkills?: PersonalSkillStore;
  /** The AI that drafts and restructures a person's own Skills; without it the web offers only a file or pasted text. */
  skillWriter?: SkillWriter;
  /** Skills employees offer to the organization, for the administrators to publish or decline. */
  skillProposals?: SkillProposalStore;
  /** Optional administrator alert (e.g. Telegram) fired after a Skill proposal is recorded; errors never fail the request. */
  onSkillProposed?: (event: SkillProposalAlert) => void | Promise<void>;
  /** People's own documents in their Workspaces; without it the file routes answer NOT_FOUND. */
  files?: FileStore;
  /** People's own memories; without it the memory routes answer an empty list and runs use none. */
  memories?: MemoryStore;
  /** The AI keeps people's own memories during a chat (memory-tool.ts); without it the tool is never offered. */
  memoryTool?: MemoryTool;
  /** Governed self-improvement lessons per user (pending human approval + revisions). */
  learning?: LearningStore;
  aiNotes?: AiNotes;
  /** People's own profiles; without it the profile routes answer none and runs use Desktop's defaults. */
  profiles?: ProfileStore;
  /** Content-free Web Push notifications for mobile and PWA clients. */
  push?: PushService;
  /** Whether each person has seen the first-time tour; without it the web never opens the tour by itself. */
  onboarding?: OnboardingStore;
  /** The start page headline written from each person's memories after their OK; without it the fixed text shows. */
  greetings?: GreetingService;
  /** Receipt checks with the organization's Thai OCR; without it the receipt routes answer NOT_FOUND. */
  receipts?: ReceiptService;
  /** Meeting transcription with the organization's Typhoon ASR; without it recording is not offered. */
  meetingAudio?: MeetingAudioService;
  /** Deep Research limits (research-limits.ts); without them "ค้นลึก" is not offered and such runs are refused. */
  research?: ResearchLimits;
  /** Scheduled tasks ("งานตั้งเวลา"); without it the schedule routes answer an empty list and NOT_FOUND. */
  schedules?: ScheduleService;
  /** People's own Google accounts, read-only; without it Google is "not set up here". */
  google?: GoogleService;
  /** Durable production journal; synthetic Gateway fixtures may omit it. */
  externalActionJournal?: ExternalActionJournal;
  morningBrief?: MorningBriefService;
  assistant?: ActiveAssistant;
  /** STeP's own dates for the assistant, edited on the admin page. */
  orgCalendar?: OrgCalendar;
  authenticateAssistantDesktop?: Authenticator;
  /** Who has signed in and their run counts, for the administrator's member page; without it the page is empty. */
  accounts?: {
    accounts(today: string, days: number): AccountUsage[];
    accountName?(userId: string): string | undefined;
  };
  /** Who has the app open now (any signed-in request marks them); without it nobody shows as online. */
  presence?: {
    touch(who: { userId: string; email: string; name?: string }): void;
    online(): { userId: string; email: string; name?: string }[];
    forget?(userId: string): void;
  };
  /** Google profile photos as data: URLs for the administrator's page; without it people show their initial. */
  photos?: { get(url: string): Promise<string | null> };
  /** The invite list the administrator manages; without it invites can only be changed on the server. */
  invites?: InviteList;
  /** Administrator emails (STEP_ADMINS), shown as such and never removable from the page. */
  admins?: Set<string>;
  /** Disk, AI and OCR checks for the administrator's page; without it the page shows counts only. */
  system?: () => Promise<SystemStatus>;
  /** Organization AI gateway using runtime tokens. Unset for other AI providers. */
  organizationAi?: {
    baseUrl: string;
    model: string;
    adminToken?: (who: Identity) => string;
    userToken?: (who: Identity) => string;
  };
  /** Public metadata only, for the chat's source selector. The runtime gets the grant separately. */
  localAi?: { model: string };
  /** "แจ้งปัญหา / เสนอแนะ" to Desktop's intake; absent when the deployment turned it off. */
  adminPolicy?: AdminPolicyStore;
  /** The task browser (docs/browser-actions.md); without it a runtime's browser request is refused. */
  browserActions?: BrowserActions;
  /** The AI's Python in a closed box (python-sandbox.ts); unset = the tool is not offered. */
  pythonSandbox?: PythonSandbox;
  /** Web pages the AI writes open in the chat to try (web-apps.ts, STEP_WEB_APPS); off = they are code only. */
  webApps?: boolean;
  /** Apps outside Google (docs/mcp-connectors.md); without it a runtime's `mcp` request is refused. */
  mcpConnectors?: McpConnectors;
  /** Each person's saved web sign-ins, locked by their own PIN (docs/browser-actions.md); none: no Vault. */
  vault?: WebVault;
  auditRoot?: string;
  feedback?: FeedbackService;
  /** Local SQLite store mirroring accepted web feedback and anonymized answer rating counts for administrators. */
  feedbackStore?: FeedbackStore;
  /** Sliding HttpOnly cookie sessions backed by SQLite; optional so Bearer-only callers and unit tests keep working. */
  /** Organization knowledge registry + optional administrator-refreshed Knowledge Pack overlay. */
  knowledge?: KnowledgeService;
  /** Unified search across directory, organization documents, authorized Workspace files, and Skills. */
  search?: SearchService;
  /** Claim packages (ผู้ช่วยเบิกจ่าย · ชุดเอกสารเบิกจ่าย). */
  receiptPackets?: ReceiptPacketService;
  /** Called when a user's access is revoked so the host can drop in-memory identity caches. */
  onUserRevoked?: (userId: string, email: string) => void;
  /**
   * The Gateway sits behind a local reverse proxy (nginx on loopback) that adds X-Forwarded-For; sign-in limits are
   * then kept per original address. Only requests arriving from loopback are trusted this way.
   */
  trustProxy?: boolean;
  sessions?: {
    store: SessionStore;
    invited: () => Set<string> | Promise<Set<string>>;
    admins?: Set<string>;
    secure?: boolean;
    onAuthenticated?: (who: Identity) => void;
  };
};

const InviteBody = z.object({ email: z.string().max(254) });
const SaveKnowledge = z
  .object({
    title: z.string().min(1).max(KNOWLEDGE_LIMITS.titleChars),
    keywords: z
      .array(z.string().max(KNOWLEDGE_LIMITS.keywordChars))
      .max(KNOWLEDGE_LIMITS.keywords)
      .default([]),
    owner: z.string().max(31).optional(),
    content: z.string().min(1).max(KNOWLEDGE_LIMITS.contentBytes),
    /** The administrator read what the privacy gate flagged and confirms the document may be used as it is. */
    privacyConfirmed: z.boolean().optional(),
  })
  .strict();
const RestoreKnowledge = z.object({ version: z.number().int().min(1).max(1_000_000) }).strict();
const SaveAdminSkill = z
  .object({
    key: z.string().min(1).max(SKILL_LIMITS.keyChars),
    title: z.string().min(1).max(SKILL_LIMITS.titleChars),
    description: z.string().max(SKILL_LIMITS.descriptionChars).default(''),
    instructions: z.string().min(1).max(SKILL_LIMITS.instructionsChars),
    owner: z.string().max(31).optional(),
    teams: z.array(z.string().max(SKILL_LIMITS.teamChars)).max(SKILL_LIMITS.teams).default([]),
    triggers: z.array(z.string().max(SKILL_LIMITS.triggerChars)).max(SKILL_LIMITS.triggers).default([]),
    note: z.string().max(SKILL_LIMITS.noteChars).optional(),
    privacyConfirmed: z.boolean().optional(),
    /** The employee's proposal this publishes; it leaves the inbox and its proposer sees the result. */
    proposalId: z.uuid().optional(),
  })
  .strict();
const DeclineProposal = z.object({ note: z.string().trim().max(500).default('') });
const SessionLoginBody = z.object({ credential: z.string().min(1).max(20_000) });
/** Days counted in the member page's "recent" column. */
const RECENT_DAYS = 30;
const MemberBillingReport = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  users: z.array(
    z.object({
      email: z.string(),
      inputTokens: z.number().nonnegative(),
      outputTokens: z.number().nonnegative(),
      cachedTokens: z.number().nonnegative().optional(),
      spentUsd: z.number().nonnegative(),
    }),
  ),
});

const BODY_LIMIT = 64 * 1024;
/** A draft of DRAFT_MAX Thai characters is up to three bytes each, plus JSON escaping. */
const DRAFT_BODY_LIMIT = 2 * 1024 * 1024;
const DRAFT_IMAGE_BODY_LIMIT = Math.ceil(DOC_IMAGE_MAX / 3) * 4 + 100;

const SaveProfile = z.object({
  display_name: z.string().max(60).default(''),
  team: z.string().max(20).default(''),
  avatar: z.string().max(20).default(''),
  avatar_image: z
    .string()
    .max(PROFILE_PHOTO_MAX_CHARS)
    .refine((value) => value === '' || isProfilePhoto(value))
    .optional(),
  assistant_name: z.string().max(60).default(''),
  chat_language: z.enum(['auto', 'th', 'en']).default('auto'),
  personality: z.enum(['coworker', 'professional', 'concise', 'custom']).default('coworker'),
  assistant_tone: z.string().max(300).default(''),
  interaction_style: z.enum(['standard', 'witty', 'ob-oon']).default('standard'),
  language_style: z.enum(['standard', 'northern-thai', 'custom']).default('standard'),
  custom_language_style: z.string().max(200).default(''),
});
/** A run may carry the pictures of one turn (VISION_BYTES_MAX decoded, as base64 in JSON). */
const RUN_BODY_LIMIT = Math.ceil(VISION_BYTES_MAX / 3) * 4 + 200_000;
const StartRun = AskInput.omit({
  memories: true,
  preferences: true,
  scheduled: true,
  google: true,
  personalSkill: true,
  orgSkills: true,
}).extend({
  useMemory: z.boolean().default(false),
  /** Older clients send an explicit checkbox choice; new clients use the saved connection. */
  useGoogle: z.boolean().optional(),
});
/** The part of the AI gateway's model list that says how hard each model can be asked to think. */
const AiModelEfforts = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      reasoning: z
        .object({ supported_efforts: z.array(z.string()), default_effort: z.string().optional() })
        .optional(),
    }),
  ),
});
const RelevantQuery = z.object({ text: z.string().max(20_000) });
/** A receipt result is small; this leaves room for Thai text in every field. */
const REVIEW_BODY_LIMIT = 256 * 1024;
const RCPT = '(rcpt_[0-9a-f]{32})';
/** One of the caller's own Skills. */
const MINE = '(personal-[a-z][a-z0-9-]{0,63})';

const SaveDraft = DraftEdit.omit({ sessionId: true });
const EditConversation = z
  .object({ title: z.string().trim().min(1).max(120).optional(), pinned: z.boolean().optional() })
  .refine((edit) => edit.title !== undefined || edit.pinned !== undefined);
const RateAnswer = z.object({ rating: z.enum(['good', 'fix']).nullable() });
const UpdateFeedback = z
  .object({
    status: z.enum(FEEDBACK_STATUSES).optional(),
    adminNote: z.string().trim().max(1000).optional(),
  })
  .refine((patch) => patch.status !== undefined || patch.adminNote !== undefined);
const STATUS: Record<string, number> = {
  FEEDBACK_INVALID: 400,
  FEEDBACK_PRIVACY: 422,
  FEEDBACK_SUBMIT_UNAVAILABLE: 503,
  FEEDBACK_SUBMIT_SIGN_IN: 401,
  FEEDBACK_SUBMIT_LIMIT: 429,
  FEEDBACK_SUBMIT_TOO_LARGE: 413,
  FEEDBACK_SUBMIT_REJECTED: 502,
  FEEDBACK_SUBMIT_FAILED: 502,
  INVALID_ID: 400,
  INVALID_NAME: 400,
  INVALID_INPUT: 400,
  INVALID_JSON: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  GOOGLE_WRITE_DISABLED: 403,
  ASSISTANT_MAIL_DONE: 409,
  ASSISTANT_TONE_FAILED: 503,
  GOOGLE_WRITE_CANCELLED: 409,
  BROWSER_ACTIONS_DISABLED: 403,
  BROWSER_NOT_ALLOWED: 409,
  BROWSER_ACTION_DECLINED: 409,
  BROWSER_CLOSED: 404,
  BROWSER_STALE_TARGET: 409,
  BROWSER_BUSY: 429,
  BROWSER_DAILY_LIMIT: 429,
  BROWSER_VAULT_SENSITIVE: 409,
  VAULT_UNAVAILABLE: 404,
  VAULT_NOT_SET_UP: 409,
  VAULT_EXISTS: 409,
  VAULT_EMPTY: 409,
  VAULT_LOCKED: 423,
  VAULT_PIN_INVALID: 400,
  VAULT_PIN_WRONG: 403,
  VAULT_PIN_LOCKED_OUT: 429,
  VAULT_ORIGIN_INVALID: 400,
  VAULT_OTP_INVALID: 400,
  VAULT_LIMIT: 409,
  VAULT_CANCELLED: 409,
  VAULT_PROMPT_OPEN: 409,
  VAULT_ACCESS_DENIED: 403,
  VAULT_ORIGIN_CHANGED: 409,
  VAULT_FORM_UNSUPPORTED: 409,
  VAULT_ENTRY_NOT_FOUND: 404,
  AI_GATEWAY_UNAVAILABLE: 503,
  AI_KEY_INVALID: 400,
  AI_PROVIDER_URL_INVALID: 400,
  AI_PROVIDER_MODEL_INVALID: 400,
  AI_PROVIDER_CREDIT_EXHAUSTED: 400,
  AI_PROVIDER_UNREACHABLE: 502,
  LOCAL_AI_NOT_CONFIGURED: 503,
  INVITE_INVALID: 400,
  INVITE_PROTECTED: 409,
  ORIGIN_DENIED: 403,
  NOT_FOUND: 404,
  WORKSPACE_NOT_FOUND: 404,
  RUN_NOT_FOUND: 404,
  CONVERSATION_NOT_FOUND: 404,
  SKILL_NOT_FOUND: 404,
  PERSONAL_SKILL_EXISTS: 409,
  PERSONAL_SKILL_PRIVATE_TEXT: 400,
  PERSONAL_SKILL_LIMIT: 409,
  PERSONAL_SKILL_CHANGED: 409,
  SKILL_DRAFT_BUSY: 429,
  SKILL_DRAFT_INVALID: 502,
  SKILL_FIX_UNAVAILABLE: 409,
  SKILL_PROPOSAL_REVIEW: 409,
  SKILL_PROPOSAL_EXISTS: 409,
  SKILL_PROPOSAL_LIMIT: 429,
  SKILL_KEY_TAKEN: 409,
  FILE_NOT_FOUND: 404,
  DOCUMENT_TEMPLATE_NOT_FOUND: 404,
  DOCUMENT_TEMPLATE_MISMATCH: 400,
  DOCUMENT_TEMPLATE_UNSUPPORTED: 400,
  DOCUMENT_TEMPLATE_UNSUPPORTED_ELEMENT: 400,
  DOCUMENT_TEMPLATE_TABLE_MISMATCH: 400,
  DOCUMENT_TEMPLATE_LAYOUT_LOCKED: 400,
  DOCUMENT_TEMPLATE_UNSAFE: 400,
  DOCUMENT_TEMPLATE_LIMIT: 413,
  MEMORY_NOT_FOUND: 404,
  MEMORY_CHANGE_NOT_FOUND: 404,
  MEMORY_INVALID: 400,
  MEMORY_EPHEMERAL: 400,
  SECRET_DETECTED: 400,
  MEMORY_LIMIT: 409,
  NOTE_CONFLICT: 409,
  NOTE_LIMIT: 409,
  NOTE_BUSY: 429,
  NOTE_NO_CAPTIONS: 422,
  NOTE_TOO_LONG: 413,
  NOTE_OCR_FAILED: 422,
  NOTE_OCR_UNAVAILABLE: 503,
  OCR_BUSY: 429,
  NOTE_AI_INVALID: 502,
  FILE_EMPTY: 400,
  PLAN_TASK_UNKNOWN: 404,
  FILE_NAME_TAKEN: 409,
  FILE_TOO_LARGE: 413,
  FILE_UNSUPPORTED: 415,
  STORAGE_FULL: 507,
  PUSH_NOT_CONFIGURED: 503,
  PUSH_SUBSCRIPTION_MISSING: 400,
  PUSH_TEST_LIMIT: 429,
  RECEIPT_NOT_FOUND: 404,
  RECEIPT_NOT_DONE: 409,
  RECEIPT_ALREADY_RUNNING: 409,
  RECEIPT_OCR_UNAVAILABLE: 503,
  ASR_NOT_CONFIGURED: 503,
  ASR_UNAVAILABLE: 503,
  ASR_BUSY: 503,
  ASR_MODEL_UNAVAILABLE: 409,
  ASR_QUEUE_FULL: 503,
  AUDIO_BUSY: 409,
  AUDIO_EMPTY: 400,
  AUDIO_TOO_LARGE: 413,
  AUDIO_UNSUPPORTED: 415,
  QUOTA_DAILY_AUDIO: 429,
  VISION_LOCAL_UNSUPPORTED: 400,
  SCHEDULE_NOT_FOUND: 404,
  SCHEDULE_LIMIT: 409,
  CRON_INVALID: 400,
  PRIVACY_REVIEW_REQUIRED: 400,
  GOOGLE_NOT_CONFIGURED: 404,
  GOOGLE_NOT_CONNECTED: 409,
  MCP_SERVER_NOT_ALLOWED: 404,
  MCP_SHARED_CONNECTOR: 409,
  MCP_NOT_CONNECTED: 409,
  MCP_BUSY: 429,
  GOOGLE_PAUSED: 409,
  GOOGLE_REAUTH_REQUIRED: 409,
  GOOGLE_SCOPE_MISSING: 409,
  GOOGLE_ACCOUNT_MISMATCH: 409,
  GOOGLE_LOGIN_FAILED: 400,
  GOOGLE_OPERATION_UNSUPPORTED: 400,
  INVALID_GOOGLE_INPUT: 400,
  GOOGLE_POLICY_BLOCKED: 403,
  GOOGLE_RATE_LIMIT: 429,
  GOOGLE_SCRIPT_API_OFF: 403,
  GOOGLE_FORMS_API_OFF: 403,
  GOOGLE_FORM_INCOMPLETE: 409,
  GOOGLE_FORM_NOT_FOUND: 404,
  GOOGLE_SOURCE_CHANGED: 409,
  GOOGLE_BUSY: 503,
  GOOGLE_NOT_ALLOWED: 403,
  GOOGLE_SERVICE_ERROR: 502,
  GOOGLE_RESULT_TOO_LARGE: 502,
  EXTERNAL_ACTION_REVIEW_REQUIRED: 409,
  EXTERNAL_ACTION_IN_PROGRESS: 409,
  EXTERNAL_ACTION_JOURNAL_UNAVAILABLE: 503,
  DRAFT_CONFLICT: 409,
  INVALID_DOCUMENT: 400,
  DOCUMENT_IMAGE_INVALID: 400,
  DOCUMENT_IMAGE_NOT_FOUND: 404,
  DOCUMENT_IMAGE_LIMIT: 413,
  VERSION_NOT_FOUND: 404,
  INVALID_DOCUMENT_TOOL: 400,
  RUN_ALREADY_ACTIVE: 409,
  RUN_NOT_ACTIVE: 409,
  RUNTIME_NOT_RUNNING: 409,
  BODY_TOO_LARGE: 413,
  QUOTA_WORKSPACES: 429,
  QUOTA_ACTIVE_RUNS: 429,
  QUOTA_DAILY_RUNS: 429,
  RESEARCH_DAILY_LIMIT: 429,
  RESEARCH_BUSY: 429,
  RESEARCH_DISABLED: 403,
  RESEARCH_UNAVAILABLE: 503,
  RUNTIME_CAPACITY: 503,
  GATEWAY_DRAINING: 503,
  PROVIDER_NOT_CONNECTED: 503,
  AUTH_KEYS_UNAVAILABLE: 503,
  KNOWLEDGE_NOT_FOUND: 404,
  KNOWLEDGE_NOT_EDITABLE: 409,
  KNOWLEDGE_INVALID: 400,
  KNOWLEDGE_VERSION_NOT_FOUND: 404,
  KNOWLEDGE_MANAGED_HERE: 409,
  KNOWLEDGE_PACK_DISABLED: 403,
  KNOWLEDGE_PACK_INVALID: 502,
  KNOWLEDGE_PACK_CHECKSUM_FAILED: 502,
  KNOWLEDGE_PACK_DOWNLOAD_FAILED: 502,
  KNOWLEDGE_PACK_LIMIT: 502,
  KNOWLEDGE_PACK_PROXY_UNAVAILABLE: 502,
  COMPONENT_BUSY: 409,
  PREVIEW_UNSUPPORTED: 415,
  PREVIEW_UNREADABLE: 422,
  PREVIEW_LIMIT: 413,
  FILE_LIMIT: 413,
  APPROVAL_EXPIRED: 409,
  TASK_LIMIT: 429,
  PACKET_NOT_FOUND: 404,
  PACKET_CONFLICT: 409,
  PACKET_DUPLICATE_SOURCE: 409,
  PACKET_DOCUMENT_LIMIT: 413,
  PACKET_PAGE_LIMIT: 413,
  PACKET_SOURCE_LIMIT: 413,
  PACKET_PDF_UNREADABLE: 400,
  PACKET_PDF_LIMIT: 400,
  PACKET_REVIEW_STALE: 409,
  PACKET_EMPTY: 400,
  INVALID_EXPORT: 400,
  PACKET_SOURCE_NOT_FOUND: 404,
  RATE_LIMITED: 429,
  LEARNING_INVALID: 400,
  LEARNING_POLICY_BLOCKED: 400,
  LEARNING_NOT_FOUND: 404,
  LEARNING_LIMIT: 409,
  SKILL_INVALID: 400,
  SKILL_VERSION_NOT_FOUND: 404,
  IMAGES_DISABLED: 403,
  IMAGE_QUOTA_EXCEEDED: 429,
  MODEL_NOT_ALLOWED: 400,
  IMAGE_GENERATION_FAILED: 502,
};

const CreateWorkspace = z.object({ name: WorkspaceName });

type Context = { req: IncomingMessage; res: ServerResponse; who: Identity; params: string[] };
type Route = [method: string, pattern: RegExp, handler: (ctx: Context) => Promise<unknown>];

const WS = '(ws_[0-9a-f]{32})';
const TASK = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const RUN = '(run_[0-9a-f]{32})';

export type GatewayServer = Server & { beginDrain(): void; closeStreams(): void };

export function createGateway(options: GatewayOptions): GatewayServer {
  const {
    manager,
    runs,
    authenticate,
    audit,
    origin,
    skills,
    skillPublisher,
    files,
    memories,
    memoryTool,
    learning,
    aiNotes,
    profiles,
    push,
    onboarding,
    greetings,
    receipts,
    meetingAudio,
    schedules,
    google,
    morningBrief,
    accounts,
    presence,
    photos,
    invites,
    system,
    adminPolicy,
    browserActions,
    pythonSandbox,
    auditRoot,
    feedback,
    feedbackStore,
    knowledge,
    search,
    receiptPackets,
  } = options;
  const admins = options.admins ?? new Set<string>();
  const activeStreams = new Map<string, Set<() => void>>();
  let draining = false;
  const isDraining = () => draining || runs.isDraining();
  const beginDrain = () => {
    draining = true;
    runs.beginDrain();
  };
  const closeStreams = () => {
    for (const set of [...activeStreams.values()]) {
      for (const close of [...set]) close();
    }
    activeStreams.clear();
  };
  const knownUserIdsByEmail = new Map<string, Set<string>>();
  const knownEmailByUserId = new Map<string, string>();
  const trackIdentity = (who: Pick<Identity, 'userId' | 'email'>) => {
    const email = who.email.trim().toLowerCase();
    knownEmailByUserId.set(who.userId, email);
    let ids = knownUserIdsByEmail.get(email);
    if (!ids) {
      ids = new Set();
      knownUserIdsByEmail.set(email, ids);
    }
    ids.add(who.userId);
  };
  const revokeUserCascade = async (rawEmail: string, actorId: string) => {
    const email = rawEmail.trim().toLowerCase();
    const userIds = new Set<string>();
    for (const id of options.sessions?.store.userIdsForEmail(email) ?? []) userIds.add(id);
    for (const id of knownUserIdsByEmail.get(email) ?? []) userIds.add(id);
    for (const person of presence?.online() ?? []) {
      if (person.email.trim().toLowerCase() === email) userIds.add(person.userId);
    }
    if (accounts) {
      const today = bangkokDay(now());
      for (const account of accounts.accounts(today, RECENT_DAYS)) {
        if (account.email.trim().toLowerCase() === email) userIds.add(account.userId);
      }
    }
    options.sessions?.store.revokeEmail(email);
    knownUserIdsByEmail.delete(email);
    await Promise.all(
      [...userIds].map(async (userId) => {
        knownEmailByUserId.delete(userId);
        for (const close of [...(activeStreams.get(userId) ?? [])]) close();
        activeStreams.delete(userId);
        manager.cancelQueuedUser(userId);
        await runs.cancelUser(userId).catch(() => {});
        await manager.stopUser(userId).catch(() => {});
        await meetingAudio?.cancelUser(userId).catch(() => {});
        google?.invalidate(userId);
        options.mcpConnectors?.invalidate(userId);
        presence?.forget?.(userId);
        options.onUserRevoked?.(userId, email);
      }),
    );
    if (userIds.size > 0) {
      audit({ actor: actorId, action: 'invite.revoke_cascade', outcome: 'done' });
    }
  };
  // The AI's scheduled tasks from chat: checked, confirmed on the employee's own card, then saved (schedule-host.ts).
  const scheduleHostCall = schedules
    ? scheduleHost({ schedules, runs, audit, email: (userId) => knownEmailByUserId.get(userId) })
    : undefined;
  // Every run gets the Skills as administrators last left them on the web (schedules included).
  if (skills?.changes) manager.orgSkills = () => skills.changes!();
  // A runtime's Google read or write during a run: only for its owner's run that was allowed Google, made here
  // with the person's own token, which never goes to the runtime. Everything else a runtime asks for is refused.
  manager.host = async (ownerId, workspaceId, method, params) => {
    if (method === 'memory') return memoryHost(ownerId, workspaceId, params);
    if (method === 'googleWrite') return googleWrite(ownerId, workspaceId, params);
    if (method === 'browser') {
      if (!browserActions) throw new GatewayError('TOOL_UNAVAILABLE');
      return browserActions.host(ownerId, workspaceId, params);
    }
    if (method === 'python') {
      if (!pythonSandbox) throw new GatewayError('TOOL_UNAVAILABLE');
      return pythonSandbox.host(ownerId, workspaceId, params);
    }
    if (method === 'mcp') {
      if (!options.mcpConnectors) throw new GatewayError('TOOL_UNAVAILABLE');
      return options.mcpConnectors.host(ownerId, workspaceId, params);
    }
    if (method === 'schedule') {
      if (!scheduleHostCall) throw new GatewayError('TOOL_UNAVAILABLE');
      return scheduleHostCall(ownerId, workspaceId, params);
    }
    if (method !== 'googleRead') throw new GatewayError('TOOL_UNAVAILABLE');
    const read = HostCalls.googleRead.safeParse(params);
    if (!read.success) throw new GatewayError('INVALID_GOOGLE_INPUT');
    const runId = runs.googleRun(ownerId, workspaceId, read.data.sessionId);
    if (!runId) throw new GatewayError('GOOGLE_NOT_ALLOWED');
    try {
      const data = await googleService().read(ownerId, {
        operation: read.data.operation as CloudGoogleRequest['operation'],
        ...(read.data.params ? { params: read.data.params } : {}),
      });
      audit({ actor: ownerId, action: 'google.read', workspaceId, runId, outcome: 'read' });
      return data;
    } catch (error) {
      audit({
        actor: ownerId,
        action: 'google.read',
        workspaceId,
        runId,
        outcome: 'failed',
        code: codeOf(error),
      });
      throw error;
    }
  };
  // The AI's change to its owner's memories: only during that person's own run that was given the tool, decided by
  // MemoryTool (switch, limits, privacy, similar memories), recorded for undo and shown in the person's open chats.
  const memoryHost = async (ownerId: string, workspaceId: string, params: unknown) => {
    if (!memoryTool) throw new GatewayError('TOOL_UNAVAILABLE');
    const call = MemoryToolCall.safeParse(params);
    if (!call.success) throw new GatewayError('INVALID_INPUT');
    const runId = runs.browserRun(ownerId, workspaceId, call.data.sessionId);
    if (!runId) throw new GatewayError('MEMORY_TOOL_OFF');
    const action = call.data.action;
    try {
      const result = await memoryTool.run(ownerId, workspaceId, runId, call.data);
      if (action !== 'list' && typeof result.done === 'string') {
        audit({
          actor: ownerId,
          action: action === 'save' ? 'memory.create' : action === 'update' ? 'memory.edit' : 'memory.delete',
          workspaceId,
          runId,
          outcome: 'ai',
        });
        const [change] = await memoryTool.changes(ownerId, { workspaceId, sessionId: call.data.sessionId });
        if (change)
          void runs.memoryNotice(ownerId, workspaceId, { runId, sessionId: call.data.sessionId, change });
      }
      return result;
    } catch (error) {
      if (action !== 'list')
        audit({
          actor: ownerId,
          action: 'memory.ai',
          workspaceId,
          runId,
          outcome: 'refused',
          code: codeOf(error),
        });
      throw error;
    }
  };
  // Gateway-enforced human confirmation (SEC-001): never trust the runtime's own claim of confirmation.
  // The Gateway validates the canonical invocation + digest, prompts the owner itself over the Workspace feed,
  // waits for an authenticated single-use approval, re-checks policy/invite/digest, and only then calls Google.
  const googleWrite = async (ownerId: string, workspaceId: string, params: unknown) => {
    const write = HostCalls.googleWrite.safeParse(params);
    if (!write.success) throw new GatewayError('INVALID_GOOGLE_INPUT');
    if (adminPolicy && !adminPolicy.readSync().tools.googleWrite) {
      audit({
        actor: ownerId,
        action: 'google.write',
        workspaceId,
        outcome: 'denied',
        code: 'GOOGLE_WRITE_DISABLED',
      });
      throw new GatewayError('GOOGLE_WRITE_DISABLED');
    }
    const runId = runs.googleWriteRun(ownerId, workspaceId, write.data.sessionId);
    if (!runId) throw new GatewayError('GOOGLE_NOT_ALLOWED');
    const request: CloudGoogleRequest = {
      operation: write.data.operation,
      ...(write.data.params ? { params: write.data.params } : {}),
      ...(write.data.body ? { body: write.data.body } : {}),
    };
    let invocation;
    try {
      if (request.operation in GOOGLE_READS) throw new GatewayError('GOOGLE_OPERATION_UNSUPPORTED');
      invocation = cloudGoogleInvocation(request);
      if (!invocation.write || invocation.method === 'GET')
        throw new GatewayError('GOOGLE_OPERATION_UNSUPPORTED');
    } catch (error) {
      const code =
        error instanceof GatewayError
          ? error.code
          : codeOf(error) === 'RUN_FAILED'
            ? 'INVALID_GOOGLE_INPUT'
            : codeOf(error);
      audit({
        actor: ownerId,
        action: 'google.write',
        workspaceId,
        runId,
        outcome: 'failed',
        code,
      });
      throw new GatewayError(code);
    }
    const ownerEmail = knownEmailByUserId.get(ownerId);
    if (options.sessions && ownerEmail && !(await options.sessions.invited()).has(ownerEmail)) {
      audit({
        actor: ownerId,
        action: 'google.write',
        workspaceId,
        runId,
        outcome: 'denied',
        code: 'UNAUTHENTICATED',
      });
      throw new GatewayError('UNAUTHENTICATED');
    }
    // Checked before the card, so the employee is never asked to confirm something that would then be refused: an
    // exact action already done (or of unknown outcome) in this conversation gets a card that says so instead.
    const actionKey = {
      ownerId,
      workspaceId,
      sessionId: write.data.sessionId,
      runId,
      digest: invocation.digest,
    };
    const prior = options.externalActionJournal?.externalActionState(actionKey);
    if (prior === 'partial') throw new GatewayError('GOOGLE_FORM_INCOMPLETE');
    if (prior === 'pending') throw new GatewayError('EXTERNAL_ACTION_IN_PROGRESS');
    let confirmPrompt = formatGoogleWriteConfirmation(request.operation, request.params, request.body);
    // Deploying an Apps Script version: who the web app opens to comes from that version's own manifest.
    if (
      request.operation === 'appscript.deployments.create' ||
      request.operation === 'appscript.deployments.update'
    ) {
      const manifest = await googleService().scriptVersionManifest(
        ownerId,
        request.params?.scriptId,
        request.body?.versionNumber,
      );
      const facts = manifestFacts(manifest);
      const lines =
        manifest === undefined
          ? ['อ่านการตั้งค่าของเวอร์ชันนี้ไม่ได้ ตรวจในหน้าแก้โค้ดก่อนยืนยัน']
          : [...facts.warnings, ...facts.lines];
      if (lines.length) confirmPrompt += '\n• ' + lines.join('\n• ');
    }
    const approveValue = prior ? 'ทำซ้ำอีกครั้ง' : 'ยืนยันดำเนินการ';
    const approved = await runs.confirmHostAction(ownerId, workspaceId, write.data.sessionId, runId, {
      question: prior ? `${repeatWarning(prior)}\n${confirmPrompt}` : confirmPrompt,
      options: [approveValue, 'ยกเลิก'],
      approveValue,
      digest: invocation.digest,
    });
    if (!approved) {
      audit({
        actor: ownerId,
        action: 'google.write',
        workspaceId,
        runId,
        outcome: 'cancelled',
        code: 'GOOGLE_WRITE_CANCELLED',
      });
      throw new GatewayError('GOOGLE_WRITE_CANCELLED');
    }
    if (adminPolicy && !adminPolicy.readSync().tools.googleWrite) {
      audit({
        actor: ownerId,
        action: 'google.write',
        workspaceId,
        runId,
        outcome: 'denied',
        code: 'GOOGLE_WRITE_DISABLED',
      });
      throw new GatewayError('GOOGLE_WRITE_DISABLED');
    }
    if (runs.googleWriteRun(ownerId, workspaceId, write.data.sessionId) !== runId) {
      throw new GatewayError('GOOGLE_NOT_ALLOWED');
    }
    if (options.sessions && ownerEmail && !(await options.sessions.invited()).has(ownerEmail)) {
      throw new GatewayError('UNAUTHENTICATED');
    }
    const rechecked = cloudGoogleInvocation(request);
    if (rechecked.digest !== invocation.digest) throw new GatewayError('INVALID_GOOGLE_INPUT');
    try {
      const data = options.externalActionJournal
        ? await executeJournaledAction(
            options.externalActionJournal,
            actionKey,
            () => googleService().write(ownerId, request),
            (error) => error instanceof GatewayError && NOT_APPLIED_GOOGLE_WRITE_CODES.has(error.code),
            Boolean(prior),
            request.operation === CREATE_FORM ? incompleteForm : undefined,
          )
        : await googleService().write(ownerId, request);
      const step = request.operation === CREATE_FORM ? incompleteForm(data) : undefined;
      audit({
        actor: ownerId,
        action: 'google.write',
        workspaceId,
        runId,
        outcome: step ? 'partial' : 'written',
        ...(step ? { code: 'GOOGLE_FORM_' + step.toUpperCase() } : {}),
      });
      return data;
    } catch (error) {
      audit({
        actor: ownerId,
        action: 'google.write',
        workspaceId,
        runId,
        outcome: 'failed',
        code: codeOf(error),
      });
      throw error;
    }
  };
  const googleService = () => {
    if (!google) throw new GatewayError('GOOGLE_NOT_CONFIGURED');
    return google;
  };
  const briefService = () => {
    if (!morningBrief) throw new GatewayError('GOOGLE_NOT_CONFIGURED');
    return morningBrief;
  };
  const assistantService = () => {
    if (!options.assistant) throw new GatewayError('NOT_FOUND');
    return options.assistant;
  };
  const scheduleService = () => {
    if (!schedules) throw new GatewayError('NOT_FOUND');
    return schedules;
  };
  const receiptService = () => {
    if (!receipts) throw new GatewayError('NOT_FOUND');
    return receipts;
  };
  const memoryStore = () => {
    if (!memories) throw new GatewayError('NOT_FOUND');
    return memories;
  };
  const notes = () => {
    if (!aiNotes) throw new GatewayError('NOT_FOUND');
    return aiNotes;
  };
  const taskExports =
    aiNotes && google && options.externalActionJournal
      ? new NoteTaskExports(
          aiNotes,
          google,
          options.externalActionJournal,
          () => !adminPolicy || adminPolicy.readSync().tools.googleWrite,
          audit,
        )
      : null;
  const learningService = () => {
    if (!learning) throw new GatewayError('NOT_FOUND');
    return learning;
  };
  const knowledgeService = () => {
    if (!knowledge) throw new GatewayError('NOT_FOUND');
    return knowledge;
  };
  let defaultSearch: SearchService | undefined;
  const searchService = () => {
    if (search) return search;
    if (!defaultSearch) {
      defaultSearch = new SearchService({
        knowledge: knowledgeService(),
        skills,
        files,
      });
    }
    return defaultSearch;
  };
  const packetService = () => {
    if (!receiptPackets) throw new GatewayError('NOT_FOUND');
    return receiptPackets;
  };
  const AnswerQuestion = z.object({
    sessionId: z.string().min(1).max(200),
    answer: z.string().max(2000).nullable(),
  });
  const PacketSaveEnvelope = z
    .object({
      id: z.uuid(),
      revision: z.number().int().min(0).max(1_000_000),
    })
    .passthrough();
  const sanitizeDownloadFilename = (raw: string) =>
    raw
      .replace(/[\r\n\0"\\]/g, '_')
      .replace(/[^\x20-\x7e]/g, '_')
      .slice(0, 180) || 'download.bin';
  const authRateHits = new Map<string, number[]>();
  const authFailHits = new Map<string, number[]>();
  const recentlyRotated = new Map<string, number>();
  const ROTATION_GRACE_MS = 15_000;
  const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
  const markRotated = (token: string) => {
    const current = now();
    recentlyRotated.set(tokenHash(token), current + ROTATION_GRACE_MS);
    if (recentlyRotated.size > 1_000) {
      for (const [k, exp] of recentlyRotated) {
        if (exp <= current) recentlyRotated.delete(k);
      }
    }
  };
  const wasRecentlyRotated = (token: string) => {
    const key = tokenHash(token);
    const exp = recentlyRotated.get(key);
    if (exp === undefined) return false;
    if (exp <= now()) {
      recentlyRotated.delete(key);
      return false;
    }
    return true;
  };
  const AUTH_RATE_WINDOW_MS = 60_000;
  // Behind the organization's NAT and the local proxy many staff share one address, so the cap on sign-ins per
  // address allows a whole office signing in at 08:30; failed sign-ins are limited separately (below).
  const AUTH_RATE_MAX = 300;
  const AUTH_FAIL_MAX = 15;
  /**
   * The address sign-in limits are kept per. Behind the local proxy every request comes from loopback, so with
   * trustProxy the last non-loopback X-Forwarded-For entry (the one the proxy itself added) is used instead.
   */
  const clientAddress = (req: IncomingMessage) => {
    const socket = req.socket.remoteAddress || 'unknown';
    if (!options.trustProxy || !isLoopback(socket)) return socket;
    const forwarded = String(req.headers['x-forwarded-for'] ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    for (let i = forwarded.length - 1; i >= 0; i--) if (!isLoopback(forwarded[i]!)) return forwarded[i]!;
    return socket;
  };
  /** Too many failed sign-ins from this address in the last minute; a valid credential is still accepted. */
  const tooManyFailures = (req: IncomingMessage) => {
    const current = now();
    return (
      (authFailHits.get(clientAddress(req)) ?? []).filter((ts) => current - ts < AUTH_RATE_WINDOW_MS)
        .length >= AUTH_FAIL_MAX
    );
  };
  const checkAuthRate = (req: IncomingMessage) => {
    const key = clientAddress(req);
    const current = now();
    const recent = (authRateHits.get(key) ?? []).filter((ts) => current - ts < AUTH_RATE_WINDOW_MS);
    if (recent.length >= AUTH_RATE_MAX) throw new GatewayError('RATE_LIMITED');
    recent.push(current);
    authRateHits.set(key, recent);
    if (authRateHits.size > 5_000) {
      for (const [k, v] of authRateHits) {
        if (!v.some((ts) => current - ts < AUTH_RATE_WINDOW_MS)) authRateHits.delete(k);
      }
    }
    if (authFailHits.size > 5_000) {
      for (const [k, v] of authFailHits) {
        if (!v.some((ts) => current - ts < AUTH_RATE_WINDOW_MS)) authFailHits.delete(k);
      }
    }
  };
  const recordAuthFailure = (req: IncomingMessage) => {
    const key = clientAddress(req);
    const current = now();
    const recentFails = (authFailHits.get(key) ?? []).filter((ts) => current - ts < AUTH_RATE_WINDOW_MS);
    recentFails.push(current);
    authFailHits.set(key, recentFails);
  };
  const activeSsePerUser = new Map<string, number>();
  const MAX_SSE_PER_USER = 6;
  const activeExportsPerUser = new Map<string, number>();
  const MAX_EXPORTS_PER_USER = 2;
  const activeImagesPerUser = new Map<string, number>();
  const MAX_IMAGES_PER_USER = 2;

  const GenerateImageBody = z
    .object({
      prompt: z.string().trim().min(1).max(8_000),
      model: z.string().trim().min(1).max(64).optional(),
      aspectRatio: z.enum(['1:1', '16:9', '9:16', '4:3', '3:4', '4:5', '3:2', '2:3']).optional(),
      workspaceId: WorkspaceId.optional(),
    })
    .strict();

  const PacketImportBody = z.object({ revision: z.number().int().min(0) });
  const PacketExportBody = z.object({
    revision: z.number().int().min(0),
    format: z.enum([
      'packet-pdf',
      'voucher-docx',
      'blank-docx',
      'disbursement-docx',
      'blank-disbursement-docx',
    ]),
  });
  const fileStore = () => {
    if (!files) throw new GatewayError('NOT_FOUND');
    return files;
  };
  const fileName = (raw: string) => {
    try {
      return decodeURIComponent(raw);
    } catch {
      throw new GatewayError('FILE_NOT_FOUND');
    }
  };
  const quotas = options.quotas ?? DEFAULT_QUOTAS;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const now = options.now ?? Date.now;
  const startedAt = now();

  const inviteList = () => {
    if (!invites) throw new GatewayError('NOT_FOUND');
    return invites;
  };
  const adminOnly = (who: Identity) => {
    if (!who.admin) throw new GatewayError('FORBIDDEN');
  };
  /** One person's numbers against their limits: counts and sizes only, never a name of a file or Workspace. */
  const usageOf = async (userId: string, email?: string) => {
    const [stored, workspaces] = await Promise.all([
      files ? files.usage(userId) : null,
      manager.list(userId).catch(() => []),
    ]);
    const run = runs.usage(userId, email);
    return {
      files: stored,
      runs: {
        today: run.today,
        perDay: run.quotas.runsPerUserPerDay,
        active: run.active,
        activeLimit: run.quotas.activeRunsPerUser,
      },
      workspaces: { count: workspaces.length, limit: run.quotas.workspacesPerUser },
    };
  };

  /** The meeting transcription models: which are installed here, the server default and the administrator's choice. */
  const asrAdmin = async () => {
    if (!meetingAudio) return { available: false as const };
    const health = await meetingAudio.health();
    const installed = new Set(health?.models ?? []);
    return {
      available: true as const,
      reachable: Boolean(health?.ok),
      editable: Boolean(adminPolicy),
      busy: Boolean(health?.busy),
      defaultModel: health?.model ?? null,
      selected: adminPolicy?.readSync().asr.model ?? null,
      models: ASR_MODELS.map((m) => ({ ...m, installed: installed.has(m.id) })),
    };
  };

  /** The announcement as the admin page shows it: what is saved, and today's Bangkok day to tell if it shows now. */
  const announcementAdmin = () => ({
    editable: Boolean(adminPolicy),
    today: bangkokDay(now()),
    announcement: adminPolicy?.readSync().announcement ?? null,
  });

  const openRouterAdmin = async ({ who, req }: Context) => {
    adminOnly(who);
    const ai = options.organizationAi;
    if (!ai && req.method === 'GET') return { configured: false };
    if (!ai) throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
    const body =
      req.method === 'PUT'
        ? parseBody(z.object({ model: z.string().min(1).max(160).nullable() }).strict(), await readJson(req))
        : undefined;
    const authorization =
      req.headers.authorization || (ai.adminToken ? `Bearer ${ai.adminToken(who)}` : undefined);
    if (!authorization) throw new GatewayError('UNAUTHENTICATED');
    const response = await fetch(ai.baseUrl.replace(/\/+$/, '') + '/admin/openrouter', {
      method: req.method,
      headers: {
        authorization,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    }).catch(() => {
      throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 403) throw new GatewayError('FORBIDDEN');
      if (response.status === 400) throw new GatewayError('INVALID_INPUT');
      throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
    }
    const result = await response.json();
    if (body) audit({ actor: who.userId, action: 'openrouter.model', outcome: 'saved' });
    return { ...result, configured: true, defaultModel: ai.model };
  };

  const mapAiAdminError = async (response: Response): Promise<never> => {
    const payload = (await response.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string };
    };
    if (response.status === 403) throw new GatewayError('FORBIDDEN');
    const code = payload?.error?.code;
    if (code === 'invalid_api_key') throw new GatewayError('AI_KEY_INVALID');
    if (code === 'invalid_provider_url') throw new GatewayError('AI_PROVIDER_URL_INVALID');
    if (code === 'model_not_allowed') throw new GatewayError('AI_PROVIDER_MODEL_INVALID');
    if (code === 'credit_balance_exhausted') throw new GatewayError('AI_PROVIDER_CREDIT_EXHAUSTED');
    if (code === 'upstream_unreachable' || code === 'upstream_failed')
      throw new GatewayError('AI_PROVIDER_UNREACHABLE');
    if (response.status === 400) throw new GatewayError('INVALID_INPUT');
    throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
  };

  const aiAdminAuth = (req: IncomingMessage, who: Identity) => {
    const ai = options.organizationAi;
    if (!ai) throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
    const authorization =
      req.headers.authorization || (ai.adminToken ? `Bearer ${ai.adminToken(who)}` : undefined);
    if (!authorization) throw new GatewayError('UNAUTHENTICATED');
    return { ai, authorization, base: ai.baseUrl.replace(/\/+$/, '') };
  };

  const memberBilling = async (who: Identity) => {
    const ai = options.organizationAi;
    if (!ai?.adminToken) return null;
    try {
      const response = await fetch(ai.baseUrl.replace(/\/+$/, '') + '/admin/usage', {
        headers: { authorization: `Bearer ${ai.adminToken(who)}` },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      return MemberBillingReport.parse(await response.json());
    } catch {
      return null;
    }
  };

  /** Adds (no id) or replaces a knowledge document after the privacy gate; flagged text waits for confirmation. */
  const saveKnowledge = async (who: Identity, id: string | undefined, raw: unknown) => {
    adminOnly(who);
    const { privacyConfirmed, ...input } = parseBody(SaveKnowledge, raw);
    const service = knowledgeService();
    const findings = await service.privacyFindings(`${input.title}\n${input.content}`);
    if (findings.length && !privacyConfirmed) return { saved: false, privacy: findings };
    const result = await service.editor.save(id, input, who.email);
    audit({
      actor: who.userId,
      action: id ? 'knowledge.edit' : 'knowledge.add',
      outcome: `v${result.version}`,
      ...(findings.length ? { code: 'PRIVACY_CONFIRMED' } : {}),
    });
    return { saved: true, ...result };
  };

  const publisherService = () => {
    if (!skillPublisher) throw new GatewayError('NOT_FOUND');
    return skillPublisher;
  };

  /** One of the caller's own Skills; everyone else's is simply not there. */
  const ownSkill = async (who: Identity, key: string) => {
    const skill = await options.personalSkills?.get(who.userId, key);
    if (!skill) throw new GatewayError('SKILL_NOT_FOUND');
    return skill;
  };
  const proposalStore = () => {
    if (!options.skillProposals) throw new GatewayError('NOT_FOUND');
    return options.skillProposals;
  };

  /** Publishes a new or updated org Skill after the privacy gate; flagged text waits for confirmation. */
  const saveAdminSkill = async (who: Identity, fixedKey: string | undefined, raw: unknown) => {
    adminOnly(who);
    const { proposalId, ...body } = parseBody(SaveAdminSkill, raw);
    const key = validateSkillKey(fixedKey ?? body.key);
    const publisher = publisherService();
    const [proposal] = proposalId ? proposalStore().pending(proposalId) : [];
    if (proposalId) {
      if (!proposal || fixedKey) throw new GatewayError('NOT_FOUND');
      // Publishing a proposal adds a Skill; it never writes over one the organization already has.
      const known = (await skills?.adminList?.())?.skills ?? [];
      if (known.some((skill) => skill.skill_key === key)) throw new GatewayError('SKILL_KEY_TAKEN');
    }
    if (knowledge) {
      const findings = await knowledge.privacyFindings(
        `${body.title}\n${body.description}\n${body.instructions}`,
      );
      if (findings.length && !body.privacyConfirmed) return { saved: false, privacy: findings };
    }
    const note = body.note ?? (proposal ? `เสนอโดย ${proposal.name || proposal.email}` : undefined);
    const result = await publisher.save(
      { ...body, key, note },
      who.email,
      Boolean(fixedKey),
      proposal && { id: proposal.id, store: proposalStore() },
    );
    audit({
      actor: who.userId,
      action: fixedKey ? 'skills.edit' : 'skills.publish',
      outcome: `v${result.version}`,
    });
    return { saved: true, ...result };
  };

  /**
   * How a person appears on the administrator's page: the Google name and whether a photo exists (fetched separately
   * by id), else the name and drawing they chose in their own profile.
   */
  const face = async (account: { userId: string; name?: string; picture?: string }) => {
    const own = profiles ? await profiles.get(account.userId).catch(() => null) : null;
    const name = account.name || own?.display_name || undefined;
    return {
      id: account.userId,
      ...(name ? { name } : {}),
      ...(account.picture && photos ? { photo: true } : own?.avatar ? { avatar: own.avatar } : {}),
    };
  };

  const routes: Route[] = [
    ['GET', /^\/api\/me$/, async ({ who }) => who],
    // The person's own Vault (Settings): no secret ever leaves through these routes, only labels and sites.
    [
      'GET',
      /^\/api\/vault$/,
      async ({ who }) => {
        if (!options.vault) return { enabled: false };
        return { enabled: true, ...(await options.vault.state(who.userId)) };
      },
    ],
    [
      'POST',
      /^\/api\/vault\/(setup|unlock|lock|pin)$/,
      async ({ who, params, req }) => {
        const vault = options.vault;
        if (!vault) throw new GatewayError('VAULT_UNAVAILABLE');
        const body = (await readJson(req)) as Record<string, unknown>;
        const step = params[0];
        if (step === 'setup') await vault.setUp(who.userId, body.pin);
        else if (step === 'unlock') await vault.unlock(who.userId, body.pin);
        else if (step === 'lock') vault.lock(who.userId);
        else await vault.changePin(who.userId, body.pin, body.newPin);
        if (step === 'lock' || step === 'pin') options.browserActions?.forgetVault(who.userId);
        audit({ actor: who.userId, action: `vault.${step}`, outcome: 'done' });
        return { enabled: true, ...(await vault.state(who.userId)) };
      },
    ],
    [
      'DELETE',
      /^\/api\/vault$/,
      async ({ who }) => {
        if (!options.vault) throw new GatewayError('VAULT_UNAVAILABLE');
        await options.vault.reset(who.userId);
        options.browserActions?.forgetVault(who.userId);
        audit({ actor: who.userId, action: 'vault.reset', outcome: 'done' });
        return { enabled: true, ...(await options.vault.state(who.userId)) };
      },
    ],
    [
      'POST',
      /^\/api\/vault\/entries$/,
      async ({ who, req }) => {
        const vault = options.vault;
        if (!vault) throw new GatewayError('VAULT_UNAVAILABLE');
        const body = (await readJson(req)) as Record<string, unknown>;
        const text = (value: unknown) => (typeof value === 'string' ? value : '');
        const otp = text(body.otpSecret).trim();
        await vault.save(who.userId, {
          origin: text(body.origin),
          label: text(body.label),
          secret: {
            username: text(body.username).trim(),
            password: text(body.password),
            ...(otp ? { otpSecret: otp } : {}),
          },
        });
        audit({ actor: who.userId, action: 'vault.save', outcome: 'done' });
        return { enabled: true, ...(await vault.state(who.userId)) };
      },
    ],
    [
      'DELETE',
      /^\/api\/vault\/entries\/([0-9a-f-]{36})$/,
      async ({ who, params }) => {
        const vault = options.vault;
        if (!vault) throw new GatewayError('VAULT_UNAVAILABLE');
        await vault.remove(who.userId, params[0]);
        options.browserActions?.forgetVault(who.userId);
        audit({ actor: who.userId, action: 'vault.remove', outcome: 'done' });
        return { enabled: true, ...(await vault.state(who.userId)) };
      },
    ],
    ['GET', /^\/api\/ai-sources$/, async () => ({ localModel: options.localAi?.model ?? null })],
    [
      'GET',
      /^\/api\/ai-efforts$/,
      // The thinking levels of the model behind the chat now; empty (no choice shown) when it has none or none is known.
      async ({ who }) => {
        const none = { efforts: [] as RunEffort[], default: null as RunEffort | null };
        const ai = options.organizationAi;
        const token = ai?.userToken?.(who);
        if (!ai || !token) return none;
        const response = await fetch(`${ai.baseUrl.replace(/\/+$/, '')}/models`, {
          headers: { authorization: `Bearer ${token}` },
          redirect: 'error',
          signal: AbortSignal.timeout(8_000),
        }).catch(() => null);
        if (!response?.ok) {
          await response?.body?.cancel();
          return none;
        }
        const list = AiModelEfforts.safeParse(await response.json().catch(() => null));
        const reasoning = list.data?.data.find((model) => model.id === ai.model)?.reasoning;
        const known = (value: unknown) => RunEffort.safeParse(value).data;
        return {
          efforts: RunEffort.options.filter((effort) => reasoning?.supported_efforts.includes(effort)),
          default: known(reasoning?.default_effort) ?? null,
        };
      },
    ],
    [
      'GET',
      /^\/api\/images\/models$/,
      async ({ req, who }) => {
        const ai = options.organizationAi;
        if (!ai) return { enabled: false, models: [], quota: null };
        const token =
          ai.userToken?.(who) ?? req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() ?? '';
        if (!token) return { enabled: false, models: [], quota: null };
        const base = ai.baseUrl.replace(/\/+$/, '');
        const headers = { authorization: `Bearer ${token}` };
        const [modelsRes, usageRes] = await Promise.all([
          fetch(`${base}/images/models`, {
            headers,
            redirect: 'error',
            signal: AbortSignal.timeout(8_000),
          }).catch(() => null),
          fetch(`${base}/usage`, { headers, redirect: 'error', signal: AbortSignal.timeout(8_000) }).catch(
            () => null,
          ),
        ]);
        if (!modelsRes?.ok) {
          await modelsRes?.body?.cancel();
          await usageRes?.body?.cancel();
          return { enabled: false, models: [], quota: null };
        }
        const rawModels = ((await modelsRes.json().catch(() => ({}))) as { data?: unknown[] }).data ?? [];
        const models = rawModels
          .map((item) => {
            const entry = item as { id?: unknown; name?: unknown };
            if (typeof entry.id !== 'string' || !entry.id) return null;
            return {
              id: entry.id,
              name: typeof entry.name === 'string' && entry.name.trim() ? entry.name : entry.id,
            };
          })
          .filter((item): item is { id: string; name: string } => Boolean(item));
        let quota: { used: number; limit: number } | null = null;
        if (usageRes?.ok) {
          const u = (await usageRes.json().catch(() => ({}))) as { images?: unknown; imageCap?: unknown };
          const used = typeof u.images === 'number' && Number.isFinite(u.images) ? u.images : 0;
          const limit = typeof u.imageCap === 'number' && Number.isFinite(u.imageCap) ? u.imageCap : 0;
          quota = { used, limit };
        } else {
          await usageRes?.body?.cancel();
        }
        return { enabled: models.length > 0, models, quota };
      },
    ],
    [
      'POST',
      /^\/api\/images\/generate$/,
      async ({ req, who }) => {
        const ai = options.organizationAi;
        if (!ai) throw new GatewayError('IMAGES_DISABLED');
        const token =
          ai.userToken?.(who) ?? req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() ?? '';
        if (!token) throw new GatewayError('UNAUTHENTICATED');
        const body = parseBody(GenerateImageBody, await readJson(req));
        const review = evaluatePrivacyGate(body.prompt);
        if (review.action !== 'pass' || review.redactedText !== body.prompt) {
          throw new GatewayError('PRIVACY_REVIEW_REQUIRED');
        }
        if (body.workspaceId) {
          await manager.get(who.userId, body.workspaceId);
        }
        const inflight = activeImagesPerUser.get(who.userId) ?? 0;
        if (inflight >= MAX_IMAGES_PER_USER) throw new GatewayError('RATE_LIMITED');
        activeImagesPerUser.set(who.userId, inflight + 1);
        try {
          const base = ai.baseUrl.replace(/\/+$/, '');
          const upstreamRes = await fetch(`${base}/images`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${token}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              prompt: body.prompt,
              ...(body.model ? { model: body.model } : {}),
              ...(body.aspectRatio ? { aspect_ratio: body.aspectRatio } : {}),
              n: 1,
            }),
            redirect: 'error',
            signal: AbortSignal.timeout(120_000),
          }).catch(() => {
            throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
          });
          if (!upstreamRes.ok) {
            await upstreamRes.body?.cancel();
            if (upstreamRes.status === 403) throw new GatewayError('IMAGES_DISABLED');
            if (upstreamRes.status === 429) throw new GatewayError('IMAGE_QUOTA_EXCEEDED');
            if (upstreamRes.status === 400) throw new GatewayError('MODEL_NOT_ALLOWED');
            throw new GatewayError('IMAGE_GENERATION_FAILED');
          }
          const payload = (await upstreamRes.json().catch(() => ({}))) as {
            model?: unknown;
            data?: { b64_json?: unknown }[];
          };
          const b64Raw = payload.data?.[0]?.b64_json;
          if (typeof b64Raw !== 'string') throw new GatewayError('IMAGE_GENERATION_FAILED');
          let decoded: ReturnType<typeof decodeBase64Image>;
          try {
            decoded = decodeBase64Image(b64Raw);
          } catch {
            throw new GatewayError('IMAGE_GENERATION_FAILED');
          }
          const usedModel =
            typeof payload.model === 'string' && payload.model.trim()
              ? payload.model.trim()
              : body.model || 'step-image';
          let savedName: string | undefined;
          if (body.workspaceId && files) {
            const stamp = `${bangkokDay(now())}-${randomUUID().slice(0, 6)}`;
            const stream = Object.assign(Readable.from([decoded.bytes]), {
              headers: { 'content-length': String(decoded.bytes.length) },
            }) as unknown as IncomingMessage;
            const saved = await files.save(
              who.userId,
              body.workspaceId,
              `generated-image-${stamp}${decoded.ext}`,
              stream,
            );
            savedName = saved.name;
          }
          runs.recordFeatureUsage('image', who.userId);
          audit({
            actor: who.userId,
            action: 'image.generate',
            outcome: 'ok',
            code: usedModel,
            ...(body.workspaceId ? { workspaceId: body.workspaceId } : {}),
          });
          return {
            model: usedModel,
            mime: decoded.mime,
            bytes: decoded.bytes.length,
            dataUrl: `data:${decoded.mime};base64,${decoded.b64}`,
            ...(savedName ? { fileName: savedName } : {}),
          };
        } finally {
          const left = (activeImagesPerUser.get(who.userId) ?? 1) - 1;
          if (left > 0) activeImagesPerUser.set(who.userId, left);
          else activeImagesPerUser.delete(who.userId);
        }
      },
    ],
    [
      'GET',
      /^\/api\/admin\/assistant-stats$/,
      async ({ who }) => {
        adminOnly(who);
        return assistantService().usageStats(7);
      },
    ],
    [
      'GET',
      /^\/api\/admin\/org-calendar$/,
      async ({ who }) => {
        adminOnly(who);
        if (!options.orgCalendar) throw new GatewayError('NOT_FOUND');
        return { dates: await options.orgCalendar.list() };
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/org-calendar$/,
      async ({ req, who }) => {
        adminOnly(who);
        if (!options.orgCalendar) throw new GatewayError('NOT_FOUND');
        const saved = await options.orgCalendar.save(parseBody(OrgCalendarInput, await readJson(req)));
        audit({ actor: who.userId, action: 'admin.org-calendar', outcome: String(saved.dates.length) });
        return saved;
      },
    ],
    ['GET', /^\/api\/admin\/openrouter$/, openRouterAdmin],
    ['PUT', /^\/api\/admin\/openrouter$/, openRouterAdmin],
    [
      'PUT',
      /^\/api\/admin\/openrouter\/key$/,
      async ({ req, who }) => {
        adminOnly(who);
        const body = parseBody(
          z.object({ apiKey: z.string().min(1).max(600) }).strict(),
          await readJson(req, 8_192),
        );
        const { ai, authorization, base } = aiAdminAuth(req, who);
        const response = await fetch(`${base}/admin/openrouter/key`, {
          method: 'PUT',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(12_000),
        }).catch(() => {
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        });
        if (!response.ok) {
          audit({
            actor: who.userId,
            action: 'admin.openrouter-key',
            outcome: 'rejected',
            code: 'AI_KEY_INVALID',
          });
          return await mapAiAdminError(response);
        }
        const result = await response.json();
        audit({ actor: who.userId, action: 'admin.openrouter-key', outcome: 'rotated' });
        return { ...result, configured: true, defaultModel: ai.model };
      },
    ],
    [
      'GET',
      /^\/api\/admin\/ai-providers$/,
      async ({ req, who }) => {
        adminOnly(who);
        if (!options.organizationAi) return { configured: false };
        const { authorization, base } = aiAdminAuth(req, who);
        const catalog = new URL(req.url ?? '/', 'http://gateway').searchParams.get('catalog')?.trim();
        const qs = catalog ? `?catalog=${encodeURIComponent(catalog)}` : '';
        const response = await fetch(`${base}/admin/providers${qs}`, {
          headers: { authorization },
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        }).catch(() => {
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        });
        if (!response.ok) return await mapAiAdminError(response);
        return { ...(await response.json()), configured: true };
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/ai-providers$/,
      async ({ req, who }) => {
        adminOnly(who);
        const body = parseBody(z.record(z.string(), z.unknown()), await readJson(req, 32_768));
        const { authorization, base } = aiAdminAuth(req, who);
        const response = await fetch(`${base}/admin/providers`, {
          method: 'PUT',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(12_000),
        }).catch(() => {
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        });
        if (!response.ok) return await mapAiAdminError(response);
        const result = await response.json();
        const actionTag =
          'preset' in body
            ? `saved:${String(body.id ?? body.preset ?? '')
                .replace(/[^a-z0-9-]/gi, '')
                .slice(0, 40)}`
            : `mode:${String(body.mode ?? '')
                .replace(/[^a-z]/gi, '')
                .slice(0, 20)}`;
        audit({ actor: who.userId, action: 'admin.ai-provider', outcome: actionTag });
        return { ...result, configured: true };
      },
    ],
    [
      'DELETE',
      /^\/api\/admin\/ai-providers$/,
      async ({ req, who }) => {
        adminOnly(who);
        const id = new URL(req.url ?? '/', 'http://gateway').searchParams.get('id') ?? '';
        if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) throw new GatewayError('INVALID_INPUT');
        const { authorization, base } = aiAdminAuth(req, who);
        const response = await fetch(`${base}/admin/providers?id=${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { authorization },
          redirect: 'error',
          signal: AbortSignal.timeout(8_000),
        }).catch(() => {
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        });
        if (!response.ok) return await mapAiAdminError(response);
        const result = await response.json();
        audit({ actor: who.userId, action: 'admin.ai-provider', outcome: `deleted:${id}` });
        return { ...result, configured: true };
      },
    ],
    [
      'POST',
      /^\/api\/admin\/ai-providers\/test$/,
      async ({ req, who }) => {
        adminOnly(who);
        const body = parseBody(z.record(z.string(), z.unknown()), await readJson(req, 16_384));
        const { authorization, base } = aiAdminAuth(req, who);
        const response = await fetch(`${base}/admin/providers/test`, {
          method: 'POST',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(18_000),
        }).catch(() => {
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        });
        if (response.status === 403) {
          await response.body?.cancel();
          throw new GatewayError('FORBIDDEN');
        }
        if (response.status === 503) {
          await response.body?.cancel();
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        }
        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as {
            error?: { code?: string; message?: string };
          };
          const errCode = String(payload?.error?.code || 'test_failed')
            .replace(/[^\w.-]/g, '')
            .slice(0, 40);
          audit({ actor: who.userId, action: 'admin.ai-provider-test', outcome: 'failed', code: errCode });
          return {
            ok: false,
            code: errCode,
            message:
              typeof payload?.error?.message === 'string' && payload.error.message
                ? payload.error.message
                : 'ทดสอบการเชื่อมต่อไม่สำเร็จ',
          };
        }
        const result = await response.json();
        audit({ actor: who.userId, action: 'admin.ai-provider-test', outcome: 'ok' });
        return result;
      },
    ],
    [
      'GET',
      /^\/api\/admin\/policy$/,
      async ({ who }) => {
        adminOnly(who);
        const cur = adminPolicy?.readSync();
        return {
          editable: Boolean(adminPolicy),
          tools: cur?.tools ?? { webBrowser: true, googleWrite: true, receiptVision: true, python: true },
          /** Tools this server has set up; a switch for one that is not would do nothing. */
          available: { python: Boolean(pythonSandbox) },
          updatedAt: cur?.updatedAt,
          updatedBy: cur?.updatedBy,
        };
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/policy$/,
      async ({ req, who }) => {
        adminOnly(who);
        if (!adminPolicy) throw new GatewayError('NOT_FOUND');
        const body = parseBody(
          z
            .object({
              webBrowser: z.boolean().optional(),
              googleWrite: z.boolean().optional(),
              receiptVision: z.boolean().optional(),
              python: z.boolean().optional(),
            })
            .strict(),
          await readJson(req),
        );
        const saved = await adminPolicy.updateTools(body, who.email);
        audit({ actor: who.userId, action: 'admin.policy', outcome: 'saved' });
        return { editable: true, ...saved };
      },
    ],
    [
      'GET',
      /^\/api\/admin\/asr$/,
      async ({ who }) => {
        adminOnly(who);
        return asrAdmin();
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/asr$/,
      async ({ req, who }) => {
        adminOnly(who);
        if (!adminPolicy || !meetingAudio) throw new GatewayError('NOT_FOUND');
        const { model } = parseBody(
          z.object({ model: z.string().min(1).max(80).nullable() }).strict(),
          await readJson(req),
        );
        if (model !== null) {
          if (!ASR_MODEL_IDS.has(model)) throw new GatewayError('INVALID_INPUT');
          // Only a model the transcriber has installed and checked can be chosen.
          const health = await meetingAudio.health();
          if (!health) throw new GatewayError('ASR_UNAVAILABLE');
          if (!health.models.includes(model)) throw new GatewayError('ASR_MODEL_UNAVAILABLE');
        }
        await adminPolicy.setAsrModel(model, who.email);
        audit({ actor: who.userId, action: 'admin.asr.model', outcome: 'saved' });
        return asrAdmin();
      },
    ],
    // The staff announcement: one line on every start page between two Bangkok days.
    [
      'GET',
      /^\/api\/admin\/announcement$/,
      async ({ who }) => {
        adminOnly(who);
        return announcementAdmin();
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/announcement$/,
      async ({ req, who }) => {
        adminOnly(who);
        if (!adminPolicy) throw new GatewayError('NOT_FOUND');
        const input = parseBody(AnnouncementInput, await readJson(req));
        // A picture must be uploaded first (below); naming one that is not there is refused.
        if (input.image && !(await adminPolicy.announcementImage(input.image)))
          throw new GatewayError('INVALID_INPUT');
        await adminPolicy.setAnnouncement(input, who.email);
        audit({ actor: who.userId, action: 'admin.announcement', outcome: 'saved' });
        return announcementAdmin();
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/announcement\/image$/,
      async ({ req, who }) => {
        adminOnly(who);
        if (!adminPolicy) throw new GatewayError('NOT_FOUND');
        const image = await adminPolicy.saveAnnouncementImage(await readBytes(req, ANNOUNCEMENT_IMAGE_MAX));
        if (!image) throw new GatewayError('INVALID_INPUT');
        return { image };
      },
    ],
    [
      'DELETE',
      /^\/api\/admin\/announcement$/,
      async ({ who }) => {
        adminOnly(who);
        if (!adminPolicy) throw new GatewayError('NOT_FOUND');
        await adminPolicy.setAnnouncement(null, who.email);
        audit({ actor: who.userId, action: 'admin.announcement', outcome: 'removed' });
        return announcementAdmin();
      },
    ],
    [
      'GET',
      /^\/api\/admin\/quotas$/,
      async ({ who }) => {
        adminOnly(who);
        return {
          editable: Boolean(adminPolicy),
          baseQuotas: quotas,
          userOverrides: adminPolicy?.readSync().quotas.userOverrides ?? {},
        };
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/quotas$/,
      async ({ req, who }) => {
        adminOnly(who);
        if (!adminPolicy) throw new GatewayError('NOT_FOUND');
        const body = parseBody(
          z
            .object({
              email: z.string().trim().email().max(254),
              runsPerDay: z.number().int().min(1).max(2000).optional(),
              maxWorkspaces: z.number().int().min(1).max(50).optional(),
            })
            .strict()
            .refine((v) => v.runsPerDay !== undefined || v.maxWorkspaces !== undefined),
          await readJson(req),
        );
        const { email, ...override } = body;
        const saved = await adminPolicy.setUserQuota(email, override, who.email);
        audit({ actor: who.userId, action: 'admin.quota.set', outcome: 'saved' });
        return { editable: true, baseQuotas: quotas, userOverrides: saved.quotas.userOverrides };
      },
    ],
    [
      'DELETE',
      /^\/api\/admin\/quotas$/,
      async ({ req, who }) => {
        adminOnly(who);
        if (!adminPolicy) throw new GatewayError('NOT_FOUND');
        const email = new URL(req.url ?? '/', 'http://gateway').searchParams.get('email')?.trim() ?? '';
        if (!email) throw new GatewayError('INVALID_INPUT');
        let saved;
        try {
          saved = await adminPolicy.setUserQuota(email, null, who.email);
        } catch {
          throw new GatewayError('INVALID_INPUT');
        }
        audit({ actor: who.userId, action: 'admin.quota.clear', outcome: 'deleted' });
        return { editable: true, baseQuotas: quotas, userOverrides: saved.quotas.userOverrides };
      },
    ],
    [
      'GET',
      /^\/api\/admin\/usage$/,
      async ({ req, who }) => {
        adminOnly(who);
        const url = new URL(req.url ?? '/', 'http://gateway');
        const monthParam = url.searchParams.get('month');
        const month = monthParam || bangkokMonth(now());
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new GatewayError('INVALID_INPUT');
        const today = bangkokDay(now());
        const signedIn = accounts?.accounts(today, RECENT_DAYS) ?? [];
        // One team per person: what they picked themselves counts here until an administrator sets another.
        const chosen = profiles ? await chosenTeams(profiles, signedIn) : new Map<string, ChosenTeam>();
        const accts = signedIn.map((a) => ({
          email: a.email,
          lastSeen: a.lastSeen,
          runsToday: a.runsToday,
          runsRecent: a.runsRecent,
        }));
        const userOverrides = adminPolicy?.readSync().quotas.userOverrides ?? {};
        const ai = options.organizationAi;
        if (!ai) {
          return {
            configured: false,
            month,
            org: null,
            departments: [],
            users: [],
            baseQuotas: quotas,
            userOverrides,
            accounts: accts,
            chosenTeams: Object.fromEntries(chosen),
          };
        }
        const authorization =
          req.headers.authorization || (ai.adminToken ? `Bearer ${ai.adminToken(who)}` : undefined);
        if (!authorization) throw new GatewayError('UNAUTHENTICATED');
        const usageUrl = `${ai.baseUrl.replace(/\/+$/, '')}/admin/usage`;
        const ask = (url: string, init: RequestInit = {}) =>
          fetch(url, {
            ...init,
            headers: { authorization, 'content-type': 'application/json' },
            redirect: 'error',
            signal: AbortSignal.timeout(8000),
          }).catch(() => {
            throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
          });
        const byTeam = new Map<string, ChosenTeam & { members: string[] }>();
        for (const [email, team] of chosen) {
          const group = byTeam.get(team.id) ?? { ...team, members: [] };
          group.members.push(email);
          byTeam.set(team.id, group);
        }
        let response = await ask(usageUrl, {
          method: 'POST',
          body: JSON.stringify({ month, chosenTeams: [...byTeam.values()] }),
        });
        // The AI gateway is deployed on its own; one from before this request still answers the plain report.
        if (response.status === 404) {
          await response.body?.cancel();
          response = await ask(`${usageUrl}?month=${encodeURIComponent(month)}`);
        }
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 403) throw new GatewayError('FORBIDDEN');
          if (response.status === 400) throw new GatewayError('INVALID_INPUT');
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        }
        const report = (await response.json()) as {
          month?: string;
          org?: unknown;
          eval?: unknown;
          testing?: unknown;
          departments?: unknown[];
          features?: unknown[];
          tools?: unknown[];
          sources?: unknown;
          users?: unknown[];
          teams?: unknown;
        };
        return {
          configured: true,
          month: report.month ?? month,
          org: report.org ?? null,
          eval: report.eval ?? null,
          testing: report.testing ?? null,
          departments: report.departments ?? [],
          features: report.features ?? [],
          tools: report.tools ?? [],
          sources: report.sources ?? null,
          users: report.users ?? [],
          teams: report.teams ?? { editable: false, list: [] },
          baseQuotas: quotas,
          userOverrides,
          accounts: accts,
          chosenTeams: Object.fromEntries(chosen),
        };
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/ai-teams$/,
      async ({ req, who }) => {
        adminOnly(who);
        const ai = options.organizationAi;
        if (!ai) throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        const body = parseBody(
          z
            .object({
              teams: z
                .array(
                  z
                    .object({
                      id: z
                        .string()
                        .regex(/^[a-z0-9][a-z0-9_-]{0,40}$/)
                        .optional(),
                      name: z.string().trim().min(1).max(120),
                      members: z.array(z.string().trim().toLowerCase().email().max(320)).max(2_000),
                    })
                    .strict(),
                )
                .max(100),
            })
            .strict(),
          await readJson(req),
        );
        const authorization =
          req.headers.authorization || (ai.adminToken ? `Bearer ${ai.adminToken(who)}` : undefined);
        if (!authorization) throw new GatewayError('UNAUTHENTICATED');
        const response = await fetch(ai.baseUrl.replace(/\/+$/, '') + '/admin/teams', {
          method: 'PUT',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        }).catch(() => {
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 403) throw new GatewayError('FORBIDDEN');
          if (response.status === 400) throw new GatewayError('INVALID_INPUT');
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        }
        const result = await response.json();
        audit({ actor: who.userId, action: 'admin.ai-teams', outcome: 'saved' });
        return result;
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/ai-budget$/,
      async ({ req, who }) => {
        adminOnly(who);
        const ai = options.organizationAi;
        if (!ai) throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        // The AI gateway holds the operator's ceiling; it refuses a budget above it.
        const body = parseBody(
          z
            .object({
              orgMonthlyUsd: z.number().min(1).max(100_000),
              userMonthlyUsd: z.number().min(1).max(100_000),
            })
            .strict(),
          await readJson(req),
        );
        const authorization =
          req.headers.authorization || (ai.adminToken ? `Bearer ${ai.adminToken(who)}` : undefined);
        if (!authorization) throw new GatewayError('UNAUTHENTICATED');
        const response = await fetch(ai.baseUrl.replace(/\/+$/, '') + '/admin/budget', {
          method: 'PUT',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        }).catch(() => {
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 403) throw new GatewayError('FORBIDDEN');
          if (response.status === 400) throw new GatewayError('INVALID_INPUT');
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        }
        const result = await response.json();
        audit({
          actor: who.userId,
          action: 'admin.ai-budget',
          outcome: `org $${body.orgMonthlyUsd}, person $${body.userMonthlyUsd}`,
        });
        return result;
      },
    ],
    [
      'GET',
      /^\/api\/admin\/routing$/,
      async ({ req, who }) => {
        adminOnly(who);
        const ai = options.organizationAi;
        if (!ai) return { configured: false };
        const authorization =
          req.headers.authorization || (ai.adminToken ? `Bearer ${ai.adminToken(who)}` : undefined);
        if (!authorization) throw new GatewayError('UNAUTHENTICATED');
        const response = await fetch(ai.baseUrl.replace(/\/+$/, '') + '/admin/routing', {
          headers: { authorization },
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        }).catch(() => {
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 403) throw new GatewayError('FORBIDDEN');
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        }
        return { ...(await response.json()), configured: true };
      },
    ],
    [
      'PUT',
      /^\/api\/admin\/routing$/,
      async ({ req, who }) => {
        adminOnly(who);
        const ai = options.organizationAi;
        if (!ai) throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        const body = parseBody(
          z
            .object({
              chatModel: z.string().min(1).max(160).nullable().optional(),
              documentModel: z.string().min(1).max(160).nullable().optional(),
              visionModel: z.string().min(1).max(160).nullable().optional(),
            })
            .strict(),
          await readJson(req),
        );
        const authorization =
          req.headers.authorization || (ai.adminToken ? `Bearer ${ai.adminToken(who)}` : undefined);
        if (!authorization) throw new GatewayError('UNAUTHENTICATED');
        const response = await fetch(ai.baseUrl.replace(/\/+$/, '') + '/admin/routing', {
          method: 'PUT',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        }).catch(() => {
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 403) throw new GatewayError('FORBIDDEN');
          if (response.status === 400) throw new GatewayError('INVALID_INPUT');
          throw new GatewayError('AI_GATEWAY_UNAVAILABLE');
        }
        const result = await response.json();
        audit({ actor: who.userId, action: 'admin.routing', outcome: 'saved' });
        return { ...result, configured: true };
      },
    ],
    [
      'GET',
      /^\/api\/admin\/audit$/,
      async ({ req, res, who }) => {
        adminOnly(who);
        const search = new URL(req.url ?? '/', 'http://gateway').searchParams;
        const day = search.get('day') || undefined;
        if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new GatewayError('INVALID_INPUT');
        const daysRaw = search.get('days');
        const days = daysRaw ? Number(daysRaw) : undefined;
        if (days !== undefined && (!Number.isSafeInteger(days) || days < 1 || days > 31))
          throw new GatewayError('INVALID_INPUT');
        const limitRaw = search.get('limit');
        const limit = limitRaw ? Number(limitRaw) : undefined;
        if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 500))
          throw new GatewayError('INVALID_INPUT');
        const query = {
          day,
          days,
          actor: search.get('actor') || undefined,
          action: search.get('action') || undefined,
          outcome: search.get('outcome') || undefined,
          onlyFailures: search.get('onlyFailures') === '1' || search.get('onlyFailures') === 'true',
          limit,
        };
        const result = auditRoot
          ? await readAuditEntries(auditRoot, query)
          : { entries: [], daysAvailable: [], truncated: false };
        if (search.get('format') === 'csv') {
          const stamp = day || bangkokDay(now());
          const csv = auditEntriesToCsv(result.entries);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="step-audit-${stamp}.csv"`,
            'Cache-Control': 'no-store',
          });
          res.end(csv);
          return undefined;
        }
        return result;
      },
    ],
    ['GET', /^\/api\/usage$/, async ({ who }) => usageOf(who.userId, who.email)],
    // ผลงาน: what the AI made for this person, from their own Workspaces only (artifacts.ts).
    [
      'GET',
      /^\/api\/artifacts$/,
      async ({ who }) => ({
        items: files
          ? await listArtifacts(
              {
                workspaces: (actor) => manager.list(actor),
                conversations: (actor, ws) => manager.conversations(actor, ws),
                history: (actor, ws, sid) => manager.conversationForList(actor, ws, sid),
                files: (actor, ws) => files.list(actor, ws),
              },
              who.userId,
            )
          : [],
      }),
    ],
    [
      'GET',
      /^\/api\/presence$/,
      // Show signed-in organization members' display names only. Workspaces and activity details stay private.
      async ({ who }) => {
        const invited = await invites?.list();
        const online = (presence?.online() ?? []).filter((person) => !invited || invited.has(person.email));
        const people = await Promise.all(
          online.map(async (person) => {
            const profile = await profiles?.get(person.userId).catch(() => null);
            const name =
              profile?.display_name ||
              person.name ||
              accounts?.accountName?.(person.userId) ||
              person.email.split('@')[0];
            return { name, you: person.userId === who.userId };
          }),
        );
        return { ok: true, people: people.sort((a, b) => a.name.localeCompare(b.name, 'th')) };
      },
    ],
    [
      'GET',
      /^\/api\/admin\/online$/,
      // Who has the app open now, with the face the member page shows; nothing about what they are doing.
      async ({ who }) => {
        adminOnly(who);
        const today = bangkokDay(now());
        const known = new Map((accounts?.accounts(today, 1) ?? []).map((a) => [a.userId, a]));
        const online = presence?.online() ?? [];
        const people = await Promise.all(
          online.map(async (person) => ({
            email: person.email,
            you: person.userId === who.userId,
            ...(await face(known.get(person.userId) ?? { userId: person.userId })),
          })),
        );
        return { people: people.sort((a, b) => (a.name ?? a.email).localeCompare(b.name ?? b.email, 'th')) };
      },
    ],
    [
      'GET',
      /^\/api\/admin\/photos\/(g[0-9]{1,40})$/,
      async ({ who, params }) => {
        adminOnly(who);
        const today = bangkokDay(now());
        const account = accounts?.accounts(today, 1).find((a) => a.userId === params[0]);
        const src = account?.picture && photos ? await photos.get(account.picture) : null;
        if (!src) throw new GatewayError('NOT_FOUND');
        return { src };
      },
    ],
    [
      'GET',
      /^\/api\/admin\/members$/,
      // Invited people with their usage counts; someone who has not signed in yet has no numbers.
      async ({ who }) => {
        adminOnly(who);
        const today = bangkokDay(now());
        const seen = new Map(
          (accounts?.accounts(today, RECENT_DAYS) ?? []).map((a) => [a.email.toLowerCase(), a]),
        );
        const [inviteList, billing] = await Promise.all([invites?.list(), memberBilling(who)]);
        const invited = [...(inviteList ?? [])].sort();
        const paid = new Map<string, { tokens: number; cachedTokens: number; spentUsd: number }>();
        for (const entry of billing?.users ?? []) {
          const email = entry.email.toLowerCase();
          const sum = paid.get(email) ?? { tokens: 0, cachedTokens: 0, spentUsd: 0 };
          sum.tokens += entry.inputTokens + entry.outputTokens;
          sum.cachedTokens += entry.cachedTokens ?? 0;
          sum.spentUsd += entry.spentUsd;
          paid.set(email, sum);
        }
        return {
          recentDays: RECENT_DAYS,
          editable: Boolean(invites),
          billingMonth: billing?.month ?? null,
          members: await Promise.all(
            invited.map(async (email) => {
              const account = seen.get(email.toLowerCase());
              const entry = paid.get(email.toLowerCase());
              return {
                email,
                admin: admins.has(email),
                you: email === who.email,
                ...(billing && (account || entry)
                  ? {
                      tokens: entry?.tokens ?? 0,
                      ...(entry?.cachedTokens ? { cachedTokens: entry.cachedTokens } : {}),
                      spentUsd: entry?.spentUsd ?? 0,
                    }
                  : {}),
                ...(account
                  ? {
                      ...(await face(account)),
                      lastSeen: account.lastSeen,
                      runsRecent: account.runsRecent,
                      ...(await usageOf(account.userId, email)),
                    }
                  : {}),
              };
            }),
          ),
        };
      },
    ],
    [
      'POST',
      /^\/api\/admin\/invites$/,
      async ({ req, who }) => {
        adminOnly(who);
        const { email } = parseBody(InviteBody, await readJson(req));
        await inviteList().add(email);
        audit({ actor: who.userId, action: 'invite.add', outcome: 'done' });
        return { ok: true };
      },
    ],
    [
      'DELETE',
      /^\/api\/admin\/invites\/([^/]{3,254})$/,
      async ({ who, params }) => {
        adminOnly(who);
        let email: string;
        try {
          email = decodeURIComponent(params[0]).toLowerCase();
        } catch {
          throw new GatewayError('INVITE_INVALID');
        }
        // An administrator stays invited, so no one can lock the organization out from this page.
        if (admins.has(email) || email === who.email) throw new GatewayError('INVITE_PROTECTED');
        await inviteList().remove(email);
        await revokeUserCascade(email, who.userId);
        audit({ actor: who.userId, action: 'invite.remove', outcome: 'done' });
        return { ok: true };
      },
    ],
    [
      'GET',
      /^\/api\/admin\/feedback$/,
      async ({ req, who }) => {
        adminOnly(who);
        const search = new URL(req.url ?? '/', 'http://gateway').searchParams;
        const statusRaw = search.get('status');
        const status: FeedbackStatus | 'all' =
          !statusRaw || statusRaw === 'all'
            ? 'all'
            : FEEDBACK_STATUSES.includes(statusRaw as FeedbackStatus)
              ? (statusRaw as FeedbackStatus)
              : (() => {
                  throw new GatewayError('INVALID_INPUT');
                })();
        const categoryRaw = search.get('category');
        const category: FeedbackCategory | 'all' =
          !categoryRaw || categoryRaw === 'all'
            ? 'all'
            : FEEDBACK_CATEGORIES.includes(categoryRaw as FeedbackCategory)
              ? (categoryRaw as FeedbackCategory)
              : (() => {
                  throw new GatewayError('INVALID_INPUT');
                })();
        const limitRaw = search.get('limit');
        let limit = 100;
        if (limitRaw !== null && limitRaw !== '') {
          const parsed = Number(limitRaw);
          if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 200)
            throw new GatewayError('INVALID_INPUT');
          limit = parsed;
        }
        const today = bangkokDay(now());
        if (!feedbackStore) {
          return {
            enabled: false,
            counts: { total: 0, new: 0, reviewing: 0, resolved: 0, dismissed: 0 },
            ratings: {
              recentDays: RECENT_DAYS,
              today: { good: 0, fix: 0 },
              recent: { good: 0, fix: 0 },
              total: { good: 0, fix: 0 },
            },
            items: [],
          };
        }
        return {
          enabled: true,
          ...feedbackStore.list({ status, category, limit }),
          ratings: feedbackStore.ratingSummary(today, RECENT_DAYS),
        };
      },
    ],
    [
      'PATCH',
      /^\/api\/admin\/feedback\/([0-9a-f-]{36})$/,
      async ({ req, who, params }) => {
        adminOnly(who);
        if (!feedbackStore) throw new GatewayError('NOT_FOUND');
        const patch = parseBody(UpdateFeedback, await readJson(req));
        const updated = feedbackStore.update(params[0], patch, who.email);
        if (!updated) throw new GatewayError('NOT_FOUND');
        audit({ actor: who.userId, action: 'feedback.update', outcome: updated.status });
        return updated;
      },
    ],
    [
      'GET',
      /^\/api\/workspaces$/,
      async ({ who }) => {
        const list = await manager.list(who.userId);
        // The app opens with this list: start the first Workspace now, if there is room, for the first question.
        if (list[0]) manager.prewarm(who.userId, list[0].id);
        return list;
      },
    ],
    [
      'GET',
      /^\/api\/skills$/,
      async ({ who }) => {
        const [organization, personal] = await Promise.all([
          skills?.list() ?? [],
          options.personalSkills?.list(who.userId) ?? [],
        ]);
        return [...organization, ...personal];
      },
    ],
    [
      'POST',
      /^\/api\/skills\/personal$/,
      async ({ req, who }) => {
        if (!options.personalSkills) throw new GatewayError('NOT_FOUND');
        const input = parseBody(ImportPersonalSkill, await readJson(req, 120_000));
        const saved = await options.personalSkills.add(who.userId, input);
        audit({ actor: who.userId, action: 'personal-skill.add', outcome: 'saved' });
        return saved;
      },
    ],
    // "ให้ AI ร่างให้" and "ให้ AI แก้ตามมาตรฐาน": previews only; the person saves them with the routes above and below.
    [
      'POST',
      /^\/api\/skills\/personal\/draft$/,
      async ({ req, who }) => {
        if (!options.skillWriter || !options.personalSkills) throw new GatewayError('NOT_FOUND');
        const answers = parseBody(DraftSkill, await readJson(req, 120_000));
        const taken = (await options.personalSkills.list(who.userId)).map((skill) => skill.skill_key);
        const made = await options.skillWriter.draft(who.userId, answers, taken);
        audit({ actor: who.userId, action: 'personal-skill.draft', outcome: made.review.status });
        return made;
      },
    ],
    [
      'POST',
      new RegExp(`^/api/skills/personal/${MINE}/fix$`),
      async ({ who, params }) => {
        if (!options.skillWriter) throw new GatewayError('NOT_FOUND');
        const made = await options.skillWriter.fix(who.userId, await ownSkill(who, params[0]));
        audit({ actor: who.userId, action: 'personal-skill.fix', outcome: made.review.status });
        return made;
      },
    ],
    [
      'PUT',
      new RegExp(`^/api/skills/personal/${MINE}$`),
      async ({ req, who, params }) => {
        const input = parseBody(ReplacePersonalSkill, await readJson(req, 120_000));
        await ownSkill(who, params[0]);
        const saved = await options.personalSkills!.replace(who.userId, params[0], input);
        audit({ actor: who.userId, action: 'personal-skill.edit', outcome: 'saved' });
        return saved;
      },
    ],
    [
      'DELETE',
      new RegExp(`^/api/skills/personal/${MINE}$`),
      async ({ who, params }) => {
        await ownSkill(who, params[0]);
        const result = await options.personalSkills!.remove(who.userId, params[0]);
        options.skillProposals?.withdraw(who.userId, params[0]);
        audit({ actor: who.userId, action: 'personal-skill.remove', outcome: 'removed' });
        return result;
      },
    ],
    // "เสนอให้องค์กรใช้": exactly the text the person was looking at, with who offers it.
    [
      'POST',
      new RegExp(`^/api/skills/personal/${MINE}/proposal$`),
      async ({ req, who, params }) => {
        const { digest } = parseBody(z.object({ digest: Digest }), await readJson(req));
        const skill = await ownSkill(who, params[0]);
        if (skillDigest(skill) !== digest) throw new GatewayError('PERSONAL_SKILL_CHANGED');
        const profile = await profiles?.get(who.userId);
        const proposerName = profile?.display_name || who.name || '';
        const proposerTeam = (profile?.team || '').toUpperCase();
        proposalStore().propose(
          {
            userId: who.userId,
            name: proposerName,
            team: proposerTeam,
            email: who.email,
          },
          skill,
        );
        audit({ actor: who.userId, action: 'skills.propose', outcome: 'sent' });
        if (options.onSkillProposed) {
          void Promise.resolve(
            options.onSkillProposed({
              pendingCount: proposalStore().pendingCount(),
            }),
          ).catch(() => {});
        }
        return { sent: true };
      },
    ],
    [
      'GET',
      /^\/api\/skills\/([a-z0-9][a-z0-9-]{0,80})$/,
      async ({ who, params }) => {
        if (params[0].startsWith(PERSONAL_SKILL_PREFIX)) {
          const own = await ownSkill(who, params[0]);
          const text = skillFile(own);
          const review = reviewSkill(text);
          return {
            ...own,
            text,
            digest: skillDigest(own),
            review,
            fixable: Boolean(options.skillWriter) && skillFixes(review).length > 0,
            proposable: Boolean(options.skillProposals && skillPublisher) && review.status !== 'fail',
            proposal: options.skillProposals?.state(who.userId, own),
          };
        }
        const skill = await skills?.read(params[0]);
        if (!skill) throw new GatewayError('SKILL_NOT_FOUND');
        return skill;
      },
    ],
    [
      'POST',
      /^\/api\/workspaces$/,
      async ({ req, who }) => {
        const { name } = parseBody(CreateWorkspace, await readJson(req));
        const effective = adminPolicy ? adminPolicy.effectiveQuotas(who.email, quotas) : quotas;
        if ((await manager.list(who.userId)).length >= effective.workspacesPerUser)
          throw new GatewayError('QUOTA_WORKSPACES');
        const workspace = await manager.create(who.userId, { name });
        audit({
          actor: who.userId,
          action: 'workspace.create',
          workspaceId: workspace.id,
          outcome: 'created',
        });
        // Its first conversation follows at once: start it now, if there is room.
        manager.prewarm(who.userId, workspace.id);
        return workspace;
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}$`),
      async ({ who, params }) => manager.get(who.userId, params[0]),
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/start$`),
      async ({ who, params }) => {
        const workspace = await manager.start(who.userId, params[0]);
        audit({
          actor: who.userId,
          action: 'workspace.start',
          workspaceId: params[0],
          outcome: workspace.state,
        });
        return workspace;
      },
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/stop$`),
      async ({ who, params }) => {
        const workspace = await manager.stop(who.userId, params[0]);
        audit({
          actor: who.userId,
          action: 'workspace.stop',
          workspaceId: params[0],
          outcome: workspace.state,
        });
        return workspace;
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/conversations$`),
      async ({ who, params }) => manager.conversations(who.userId, params[0]),
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/conversations$`),
      async ({ req, who, params }) => {
        const hasBody =
          Number(req.headers['content-length'] ?? 0) > 0 || Boolean(req.headers['transfer-encoding']);
        const raw = hasBody ? await readJson(req) : {};
        const parsed = parseBody(
          z.object({
            claimPacketId: z.uuid().optional(),
            title: z.string().trim().max(120).optional(),
          }),
          raw,
        );
        if (parsed.claimPacketId) await packetService().get(who.userId, parsed.claimPacketId);
        const conversation = await manager.newConversation(who.userId, params[0], parsed);
        audit({
          actor: who.userId,
          action: 'conversation.create',
          workspaceId: params[0],
          outcome: 'created',
        });
        return conversation;
      },
    ],
    // "ย้ายข้อมูลจาก STeP Desktop": the web reads the file Desktop saved and sends its chats in batches.
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/conversations/import$`),
      async ({ req, who, params }) => {
        const input = parseBody(ImportConversations, await readJson(req, DRAFT_BODY_LIMIT));
        const counts = await manager.importConversations(who.userId, params[0], input);
        audit({
          actor: who.userId,
          action: 'conversation.import',
          workspaceId: params[0],
          outcome: 'saved',
        });
        return counts;
      },
    ],
    // The conversation's task browser: its tabs, a picture of one, and the employee's own take-over input.
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/browser$`),
      async ({ who, params }) => {
        await manager.get(who.userId, params[0]);
        if (!browserActions) return { enabled: false, tabs: [] };
        return browserActions.tabs(who.userId, params[0], params[1]);
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/browser/${TASK}/screenshot$`),
      async ({ who, params, res }) => {
        await manager.get(who.userId, params[0]);
        if (!browserActions) throw new GatewayError('NOT_FOUND');
        const image = await browserActions.screenshot(who.userId, params[0], params[1], params[2]);
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Cache-Control': 'no-store',
          'Content-Length': String(image.length),
        });
        res.end(image);
        return undefined;
      },
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/browser/${TASK}/input$`),
      async ({ who, params, req }) => {
        await manager.get(who.userId, params[0]);
        if (!browserActions) throw new GatewayError('NOT_FOUND');
        return browserActions.input(who.userId, params[0], params[1], params[2], await readJson(req));
      },
    ],
    [
      'DELETE',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/browser/${TASK}$`),
      async ({ who, params }) => {
        await manager.get(who.userId, params[0]);
        if (!browserActions) throw new GatewayError('NOT_FOUND');
        return browserActions.close(who.userId, params[0], params[1], params[2]);
      },
    ],
    // The Vault form in the chat's web panel: the employee's PIN, sign-in or code, straight to the Gateway.
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/browser/vault/${TASK}$`),
      async ({ who, params, req }) => {
        await manager.get(who.userId, params[0]);
        if (!browserActions) throw new GatewayError('NOT_FOUND');
        return browserActions.answerVault(who.userId, params[0], params[1], params[2], await readJson(req));
      },
    ],
    [
      'DELETE',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/browser/vault/${TASK}$`),
      async ({ who, params }) => {
        await manager.get(who.userId, params[0]);
        if (!browserActions) throw new GatewayError('NOT_FOUND');
        return browserActions.cancelVault(who.userId, params[0], params[1], params[2]);
      },
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/fork$`),
      async ({ who, params }) => {
        const forked = await manager.forkConversation(who.userId, params[0], params[1]);
        audit({ actor: who.userId, action: 'conversation.fork', workspaceId: params[0], outcome: 'created' });
        return forked;
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/messages$`),
      async ({ who, params }) => manager.messages(who.userId, params[0], params[1]),
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/plan$`),
      async ({ who, params }) => ({ plan: await manager.plan(who.userId, params[0], params[1]) }),
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/plan/approve$`),
      async ({ who, params }) => {
        const plan = await manager.approvePlan(who.userId, params[0], params[1]);
        audit({ actor: who.userId, action: 'plan.approve', workspaceId: params[0], outcome: 'approved' });
        return { plan };
      },
    ],
    [
      'PATCH',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/plan/tasks/([0-9]{1,2})$`),
      async ({ req, who, params }) => {
        const taskIndex = Number(params[2]);
        if (!Number.isSafeInteger(taskIndex) || taskIndex < 0 || taskIndex > 19)
          throw new GatewayError('PLAN_TASK_UNKNOWN');
        const { comment } = parseBody(
          z.object({ comment: z.string().max(500) }).strict(),
          await readJson(req),
        );
        const plan = await manager.commentPlanTask(who.userId, params[0], {
          sessionId: params[1],
          taskIndex,
          comment,
        });
        audit({ actor: who.userId, action: 'plan.comment', workspaceId: params[0], outcome: 'saved' });
        return { plan };
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/notes$`),
      async ({ who, params }) => manager.chatNotes(who.userId, params[0], params[1]),
    ],
    [
      'PUT',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/notes$`),
      async ({ req, who, params }) => {
        const { notes } = parseBody(
          z.object({ notes: z.array(z.string().max(2000)).max(20) }).strict(),
          await readJson(req),
        );
        return manager.chatNotesSave(who.userId, params[0], { sessionId: params[1], notes });
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/draft$`),
      async ({ who, params }) => manager.draft(who.userId, params[0], params[1]),
    ],
    [
      'PUT',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/draft$`),
      async ({ req, who, params }) => {
        const edit = parseBody(SaveDraft, await readJson(req, DRAFT_BODY_LIMIT));
        const saved = await manager.saveDraft(who.userId, params[0], {
          sessionId: params[1],
          ...edit,
        });
        // Who and where only: the audit never holds the draft.
        audit({ actor: who.userId, action: 'draft.save', workspaceId: params[0], outcome: 'saved' });
        return saved;
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/draft/versions/([0-9]+)$`),
      async ({ who, params }) =>
        manager.draftVersion(who.userId, params[0], { sessionId: params[1], revision: Number(params[2]) }),
    ],
    [
      'PUT',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/draft/invitation$`),
      async ({ req, who, params }) => {
        const input = parseBody(
          InvitationEdit.omit({ sessionId: true }),
          await readJson(req, DRAFT_BODY_LIMIT),
        );
        const saved = await manager.saveInvitation(who.userId, params[0], { sessionId: params[1], ...input });
        // Who and where only: the register holds the guests' names.
        audit({ actor: who.userId, action: 'draft.invitation', workspaceId: params[0], outcome: 'saved' });
        return saved;
      },
    ],
    [
      // A POST because the draft on screen comes with it, saved or not. The file goes back to its owner only.
      'POST',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/draft/form$`),
      async ({ req, who, params }) => {
        const input = parseBody(FormExport.omit({ sessionId: true }), await readJson(req, DRAFT_BODY_LIMIT));
        const exported = await manager.exportForm(who.userId, params[0], { sessionId: params[1], ...input });
        // Who and where only, as for draft.save: neither the draft nor the form's name.
        audit({ actor: who.userId, action: 'draft.export', workspaceId: params[0], outcome: 'form' });
        return exported;
      },
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/draft/images$`),
      async ({ req, who, params }) => {
        const input = parseBody(
          DraftImageAdd.omit({ sessionId: true }),
          await readJson(req, DRAFT_IMAGE_BODY_LIMIT),
        );
        return manager.addDraftImage(who.userId, params[0], { sessionId: params[1], ...input });
      },
    ],
    [
      'GET',
      new RegExp(
        `^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/draft/images/([A-Fa-f0-9-]{36})$`,
      ),
      async ({ who, params }) =>
        manager.draftImage(who.userId, params[0], { sessionId: params[1], assetId: params[2] }),
    ],
    // Desktop's task-row actions and answer ratings. The audit records who and where, never a title or the answer.
    [
      'PATCH',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})$`),
      async ({ req, who, params }) => {
        const edit = parseBody(EditConversation, await readJson(req));
        const saved = await manager.editConversation(who.userId, params[0], {
          sessionId: params[1],
          ...edit,
        });
        audit({ actor: who.userId, action: 'conversation.edit', workspaceId: params[0], outcome: 'saved' });
        return saved;
      },
    ],
    [
      'DELETE',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})$`),
      async ({ who, params }) => {
        const removed = await manager.deleteConversation(who.userId, params[0], params[1]);
        audit({
          actor: who.userId,
          action: 'conversation.delete',
          workspaceId: params[0],
          outcome: 'deleted',
        });
        return removed;
      },
    ],
    [
      'PUT',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/messages/(\\d{1,6})/feedback$`),
      async ({ req, who, params }) => {
        const { rating } = parseBody(RateAnswer, await readJson(req));
        const saved = await manager.feedback(who.userId, params[0], {
          sessionId: params[1],
          index: Number(params[2]),
          rating,
        });
        feedbackStore?.recordRating(
          { userId: who.userId, workspaceId: params[0], sessionId: params[1], index: Number(params[2]) },
          rating,
        );
        audit({
          actor: who.userId,
          action: 'answer.feedback',
          workspaceId: params[0],
          outcome: rating ?? 'cleared',
        });
        return saved;
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/files$`),
      async ({ who, params }) => (files ? files.list(who.userId, params[0]) : []),
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/files$`),
      async ({ req, res, who, params }) => {
        const name = new URL(req.url ?? '/', 'http://gateway').searchParams.get('name') ?? '';
        if (!name || name.length > 400) throw new GatewayError('INVALID_INPUT');
        const saved = await fileStore().save(who.userId, params[0], name, req);
        // Who and where only: the audit never holds a file name or content.
        audit({ actor: who.userId, action: 'file.upload', workspaceId: params[0], outcome: 'saved' });
        res.statusCode = 201;
        return saved;
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/files/([^/]+)/preview$`),
      async ({ who, params }) => {
        const preview = await fileStore().preview(who.userId, params[0], fileName(params[1]));
        // A web page the AI made: the chat opens it in its closed frame when pages are on, else shows its code.
        return preview.kind === 'html' && options.webApps ? { ...preview, app: true } : preview;
      },
    ],
    [
      'GET',
      new RegExp(`^/apps/${WS}/([^/]+)$`),
      async ({ req, res, who, params }) => {
        if (!options.webApps) throw new GatewayError('NOT_FOUND');
        if (!appFrameRequestAllowed(req.headers)) throw new GatewayError('FORBIDDEN');
        const name = fileName(params[1]);
        if (!/\.html$/i.test(name)) throw new GatewayError('FILE_UNSUPPORTED');
        const raw = await fileStore().read(who.userId, params[0], name, MAX_APP_PAGE_BYTES);
        const page = Buffer.from(prepareAppPage(raw.toString('utf8')), 'utf8');
        res.removeHeader('X-Frame-Options');
        res.writeHead(200, appPageHeaders(origin, page.length));
        res.end(page);
        return undefined;
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/questions$`),
      async ({ who, params }) => {
        await manager.get(who.userId, params[0]);
        return runs.pendingQuestions(who.userId, params[0]);
      },
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/questions/${TASK}$`),
      async ({ req, who, params }) => {
        const { sessionId, answer } = parseBody(AnswerQuestion, await readJson(req));
        return runs.answerQuestion(who.userId, params[0], sessionId, params[1], answer);
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/files/([^/]+)$`),
      async ({ res, who, params }) => {
        const name = fileName(params[1]);
        const file = await fileStore().open(who.userId, params[0], name);
        try {
          res.writeHead(200, {
            'Content-Type': file.mime,
            'Content-Length': String(file.bytes),
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
          });
          await pipeline(file.stream, res);
        } catch (error) {
          if (!file.stream.destroyed) file.stream.destroy();
          if (!res.headersSent) throw error;
          if (!res.destroyed) res.destroy();
        }
        return undefined;
      },
    ],
    [
      'DELETE',
      new RegExp(`^/api/workspaces/${WS}/files/([^/]+)$`),
      async ({ res, who, params }) => {
        await fileStore().remove(who.userId, params[0], fileName(params[1]));
        audit({ actor: who.userId, action: 'file.delete', workspaceId: params[0], outcome: 'deleted' });
        res.statusCode = 204;
        return undefined;
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/runs$`),
      async ({ who, params }) => runs.list(who.userId, params[0]),
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/runs$`),
      async ({ req, res, who, params }) => {
        const { useMemory, useGoogle, ...input } = parseBody(StartRun, await readJson(req, RUN_BODY_LIMIT));
        if (input.claimPacketId) await packetService().get(who.userId, input.claimPacketId);
        if (input.aiSource === 'local' && !options.localAi) throw new GatewayError('LOCAL_AI_NOT_CONFIGURED');
        // The organization's local model reads text only; pictures go to the cloud reader.
        if (input.images && input.aiSource === 'local') throw new GatewayError('VISION_LOCAL_UNSUPPORTED');
        const personal = input.skill?.startsWith(PERSONAL_SKILL_PREFIX)
          ? await options.personalSkills?.get(who.userId, input.skill)
          : undefined;
        const orgSkill = input.skill && !personal ? await skills?.read(input.skill) : undefined;
        if (input.skill && !personal && (!orgSkill || orgSkill.metadata.webUnsupported))
          throw new GatewayError('SKILL_NOT_FOUND');
        // A Harness Skill edited on the web still runs as that Skill, with its references and checks; the runtime reads
        // the new text (RuntimeManager.orgSkills). One that exists only on the web goes along as this turn's workflow.
        const base =
          orgSkill?.metadata.managedOnWeb === true ? await skills?.base?.(orgSkill.skill_key) : undefined;
        const webOnly =
          orgSkill?.metadata.managedOnWeb === true && (!base || base.metadata.webUnsupported === true);
        // An approved plan already holds its steps, and a workflow for one turn is not repeated on it.
        const webOrgSkill =
          orgSkill && webOnly && !input.continuePlan
            ? { title: orgSkill.title, instructions: orgSkill.instructions }
            : undefined;
        if (personal && input.continuePlan) throw new GatewayError('INVALID_INPUT');
        if (input.workflow === 'plan' && input.continuePlan) throw new GatewayError('INVALID_INPUT');
        // Deep Research needs the organization's AI and search, with web reading allowed by the admin policy.
        if (
          input.workflow === 'research' &&
          (!options.research?.enabled ||
            input.aiSource === 'local' ||
            (adminPolicy && !adminPolicy.readSync().tools.webBrowser))
        )
          throw new GatewayError('RESEARCH_UNAVAILABLE');
        // The run may read only what the person's connection allows, and only while it is on.
        const connection = useGoogle === false ? null : await google?.connection(who.userId);
        if (useGoogle && !connection)
          throw new GatewayError(google ? 'GOOGLE_NOT_CONNECTED' : 'GOOGLE_NOT_CONFIGURED');
        // Only the Gateway picks memories & active learned lessons for the owner; never from the request body.
        const chosen = useMemory && memories ? await memories.relevant(who.userId, input.text) : [];
        const keepMemories = Boolean(useMemory && memoryTool && (await memoryTool.isOn(who.userId)));
        const matchedLessons = learning ? await learning.matchForRun(who.userId, input.text) : [];
        if (matchedLessons.length && learning) {
          void learning
            .recordUsage(
              who.userId,
              matchedLessons.map((l) => l.id),
            )
            .catch(() => {});
        }
        if (learning) {
          const candidate = extractLearningCandidate(input.text);
          if (candidate) {
            void learning.propose(who.userId, { ...candidate, source: 'auto' }).catch(() => {});
          }
        }
        const preferences = runPreferences((await profiles?.get(who.userId)) ?? null);
        res.statusCode = 202;
        return runs.start(who.userId, params[0], {
          ...input,
          actorEmail: who.email,
          ...(adminPolicy ? { allowWeb: adminPolicy.readSync().tools.webBrowser } : {}),
          ...(personal
            ? {
                skill: undefined,
                personalSkill: { title: personal.title, instructions: personal.instructions },
              }
            : webOnly
              ? { skill: undefined, ...(webOrgSkill ? { personalSkill: webOrgSkill } : {}) }
              : {}),
          ...(chosen.length ? { memories: chosen.map(({ title, body }) => ({ title, body })) } : {}),
          ...(keepMemories ? { memoryTool: true } : {}),
          ...(matchedLessons.length
            ? {
                lessons: matchedLessons.map(({ id, kind, title, rule }) => ({ id, kind, title, rule })),
              }
            : {}),
          ...(preferences ? { preferences } : {}),
          ...(connection ? { google: { account: connection.email, services: connection.services } } : {}),
        });
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/runs/${RUN}$`),
      async ({ who, params }) => runs.get(who.userId, params[0], params[1]),
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/runs/${RUN}/cancel$`),
      async ({ who, params }) => runs.cancel(who.userId, params[0], params[1]),
    ],
    // Deep Research (docs/deep-research.md): whether "ค้นลึก" is offered and how many are left today.
    [
      'GET',
      /^\/api\/research\/status$/,
      async ({ who }) => {
        const status = options.research?.status(who.userId);
        const allowed = !adminPolicy || adminPolicy.readSync().tools.webBrowser;
        return {
          available: Boolean(status?.enabled && allowed),
          leftToday: status && allowed ? status.leftToday : 0,
          perDay: status?.perDay ?? 0,
        };
      },
    ],
    // Meeting transcription (docs/meeting-audio.md): whether it is offered here and the minutes left today.
    [
      'GET',
      /^\/api\/meeting-audio\/status$/,
      async ({ who }) => meetingAudio?.status(who.userId) ?? { available: false, minutesLeft: 0 },
    ],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/meeting-audio$`),
      // The body is the recording; ?type= its MIME type, ?name= a picked file's own name (none for a recording).
      async ({ req, res, who, params }) => {
        if (!meetingAudio) throw new GatewayError('ASR_NOT_CONFIGURED');
        await manager.get(who.userId, params[0]);
        const query = new URL(req.url ?? '/', 'http://gateway').searchParams;
        const type = query.get('type') ?? '';
        const name = query.get('name') ?? undefined;
        if (type.length > 100 || (name && name.length > 400)) throw new GatewayError('INVALID_INPUT');
        const dictation = query.get('mode') === 'dictation';
        const job = await meetingAudio
          .start(who.userId, params[0], req, { type, name, dictation, note: query.get('mode') === 'note' })
          .catch((error: unknown) => {
            // Codes and sizes only, never the audio or who sent it: a refused or broken upload otherwise leaves no
            // trace, and the browser may show it only as NETWORK_ERROR.
            console.error(
              'meeting audio upload failed',
              error instanceof GatewayError ? error.code : 'UPLOAD_FAILED',
              dictation ? 'dictation' : 'meeting',
              `declared=${Number(req.headers['content-length'] ?? -1)}`,
              `aborted=${req.destroyed && !req.complete}`,
            );
            throw error;
          });
        runs.recordFeatureUsage('meeting', who.userId);
        res.statusCode = 202;
        return job;
      },
    ],
    [
      'GET',
      /^\/api\/meeting-audio\/(aud_[0-9a-f]{32})$/,
      async ({ who, params }) => {
        if (!meetingAudio) throw new GatewayError('NOT_FOUND');
        return meetingAudio.get(who.userId, params[0]);
      },
    ],
    [
      'POST',
      /^\/api\/meeting-audio\/(aud_[0-9a-f]{32})\/cancel$/,
      async ({ who, params }) => {
        if (!meetingAudio) throw new GatewayError('NOT_FOUND');
        return meetingAudio.cancel(who.userId, params[0]);
      },
    ],
    // Account-private. Owner is always derived from the authenticated Gateway session.
    ['GET', /^\/api\/ai-notes\/tasks$/, async ({ who }) => notes().checklists(who.userId)],
    [
      'POST',
      /^\/api\/ai-notes\/tasks\/preview$/,
      async ({ who, req }) => {
        if (!taskExports) throw new GatewayError('GOOGLE_NOT_CONFIGURED');
        const input = parseBody(
          z.object({ id: z.uuid(), revision: z.number().int().positive() }).strict(),
          await readJson(req),
        );
        return taskExports.preview(who.userId, input.id, input.revision);
      },
    ],
    [
      'POST',
      /^\/api\/ai-notes\/tasks\/confirm$/,
      async ({ who, req }) => {
        if (!taskExports) throw new GatewayError('GOOGLE_NOT_CONFIGURED');
        const input = parseBody(noteTaskConfirmation, await readJson(req));
        return taskExports.confirm(who.userId, input);
      },
    ],
    ['GET', /^\/api\/ai-notes$/, async ({ who }) => notes().list(who.userId)],
    [
      'GET',
      /^\/api\/ai-notes\/([a-f0-9-]{36})$/,
      async ({ who, params }) => notes().get(who.userId, params[0]),
    ],
    [
      'POST',
      /^\/api\/ai-notes$/,
      async ({ who, req }) => {
        const input = parseBody(
          z
            .object({
              note: noteBody,
              createId: z.uuid().optional(),
              version: z.object({ id: z.uuid(), revision: z.number().int().positive() }).optional(),
            })
            .strict(),
          await readJson(req, DRAFT_BODY_LIMIT),
        );
        const saved = await notes().save(who.userId, input.note, input.version, input.createId);
        audit({ actor: who.userId, action: 'note.save', outcome: 'saved' });
        return saved;
      },
    ],
    [
      'DELETE',
      /^\/api\/ai-notes\/([a-f0-9-]{36})\/([0-9]+)$/,
      async ({ who, params }) => {
        const result = await notes().remove(who.userId, params[0], Number(params[1]));
        audit({ actor: who.userId, action: 'note.delete', outcome: 'deleted' });
        return result;
      },
    ],
    [
      'POST',
      /^\/api\/ai-notes\/analyze$/,
      async ({ who, req }) => {
        const input = parseBody(
          z.object({ text: z.string().trim().min(1).max(NOTE_CHARS), mode: noteMode }).strict(),
          await readJson(req, DRAFT_BODY_LIMIT),
        );
        const result = await notes().analyze(who.userId, input.text, input.mode);
        runs.recordFeatureUsage('note', who.userId);
        audit({ actor: who.userId, action: 'note.analyze', outcome: 'generated' });
        return result;
      },
    ],
    [
      'POST',
      /^\/api\/ai-notes\/extract$/,
      async ({ who, req }) => notes().extract(who.userId, Buffer.from(await readBytes(req, NOTE_BYTES))),
    ],
    [
      'POST',
      /^\/api\/ai-notes\/captions$/,
      async ({ who, req }) => {
        if (adminPolicy && !adminPolicy.readSync().tools.webBrowser) throw new GatewayError('ACCESS_DENIED');
        const { video } = parseBody(
          z.object({ video: z.string().regex(/^[a-zA-Z0-9_-]{11}$/) }).strict(),
          await readJson(req),
        );
        return notes().captions(who.userId, video);
      },
    ],
    // Whether receipts can be checked here, so the web can say so before anyone uploads one.
    // `pictures`: the picture itself goes to the organization's AI, which the web's consent must say.
    [
      'GET',
      /^\/api\/receipts\/status$/,
      async ({ who }) => ({
        available: Boolean(receipts?.available),
        pictures: receipts?.available ? await receipts.readsPicturesFor(who.userId) : false,
      }),
    ],
    ['GET', /^\/api\/receipts$/, async ({ who }) => (receipts ? receipts.list(who.userId) : [])],
    [
      'POST',
      new RegExp(`^/api/workspaces/${WS}/receipts$`),
      async ({ req, res, who, params }) => {
        const service = receiptService();
        const name = new URL(req.url ?? '/', 'http://gateway').searchParams.get('file') ?? '';
        if (!name || name.length > 400) throw new GatewayError('INVALID_INPUT');
        // The receipt must be one of this Workspace's files. The body, when there is one, is the web's prepared
        // copy of it (straightened, sized for reading); without one the stored file itself is read.
        const original = await fileStore().read(who.userId, params[0], name, RECEIPT_MAX_BYTES);
        const prepared = await readBytes(req, RECEIPT_MAX_BYTES);
        const check = await service.start(who.userId, params[0], name, prepared.length ? prepared : original);
        runs.recordFeatureUsage('receipt', who.userId);
        // Who and where only: the audit never holds the receipt, its name or what was read from it.
        audit({ actor: who.userId, action: 'receipt.start', workspaceId: params[0], outcome: 'accepted' });
        res.statusCode = 202;
        return check;
      },
    ],
    [
      'GET',
      new RegExp(`^/api/receipts/${RCPT}$`),
      async ({ who, params }) => receiptService().get(who.userId, params[0]),
    ],
    [
      'PUT',
      new RegExp(`^/api/receipts/${RCPT}/review$`),
      async ({ req, who, params }) => {
        const { result } = parseBody(
          z.object({ result: z.unknown() }),
          await readJson(req, REVIEW_BODY_LIMIT),
        );
        const saved = await receiptService().review(who.userId, params[0], result);
        audit({
          actor: who.userId,
          action: 'receipt.review',
          workspaceId: saved.workspaceId,
          outcome: 'saved',
        });
        return saved;
      },
    ],
    [
      'GET',
      /^\/api\/schedules$/,
      async ({ who }) => (schedules ? schedules.list(who.userId) : { tasks: [], runs: [] }),
    ],
    [
      'POST',
      /^\/api\/schedules$/,
      // A new task, or an edit when the body names one; what it asks is kept, never written to the audit.
      async ({ req, res, who }) => {
        const input = parseBody(SaveTask, await readJson(req));
        const saved = await scheduleService().save(who.userId, who.email, input);
        if (!input.id) res.statusCode = 201;
        return saved;
      },
    ],
    [
      'DELETE',
      new RegExp(`^/api/schedules/${TASK}$`),
      async ({ res, who, params }) => {
        await scheduleService().remove(who.userId, params[0]);
        res.statusCode = 204;
      },
    ],
    [
      'POST',
      new RegExp(`^/api/schedules/${TASK}/run$`),
      async ({ res, who, params }) => {
        const run = await scheduleService().runNow(who.userId, params[0]);
        res.statusCode = 202;
        return run;
      },
    ],
    [
      'POST',
      new RegExp(`^/api/schedules/${TASK}/cancel$`),
      async ({ who, params }) => scheduleService().cancel(who.userId, params[0]),
    ],
    [
      'GET',
      /^\/api\/google$/,
      async ({ who }) => ({
        configured: Boolean(google),
        ...(google ? await google.state(who.userId) : { status: 'none', services: [] }),
      }),
    ],
    [
      'POST',
      /^\/api\/google\/connect$/,
      async ({ req, who }) => {
        const { services } = parseBody(z.object({ services: GoogleServices }), await readJson(req));
        return googleService().begin(who.userId, who.email, [...new Set(services)]);
      },
    ],
    [
      'PUT',
      /^\/api\/google$/,
      async ({ req, who }) => {
        const { state } = parseBody(
          z.object({ state: z.enum(['ready', 'paused', 'disconnect']) }),
          await readJson(req),
        );
        return googleService().control(who.userId, state);
      },
    ],
    [
      // The answers to the person's own form, for their invitation register. A POST keeps the link out of the logs.
      'POST',
      /^\/api\/google\/form-answers$/,
      async ({ req, who }) => {
        const { link } = parseBody(z.object({ link: z.string().min(1).max(2048) }), await readJson(req));
        try {
          const answers = await googleService().formAnswers(who.userId, link);
          audit({ actor: who.userId, action: 'google.formAnswers', outcome: 'read' });
          return answers;
        } catch (error) {
          audit({
            actor: who.userId,
            action: 'google.formAnswers',
            outcome: 'failed',
            code: codeOf(error),
          });
          throw error;
        }
      },
    ],
    // Apps outside Google (Settings → แอปอื่น): names and status only; no token ever leaves through these routes.
    [
      'GET',
      /^\/api\/connectors$/,
      async ({ who }) =>
        options.mcpConnectors
          ? { configured: true, apps: await options.mcpConnectors.state(who.userId) }
          : { configured: false, apps: [] },
    ],
    [
      'POST',
      /^\/api\/connectors\/([a-z][a-z0-9-]{1,30})\/connect$/,
      async ({ who, params }) => {
        if (!options.mcpConnectors) throw new GatewayError('NOT_FOUND');
        return options.mcpConnectors.begin(who.userId, params[0]!);
      },
    ],
    [
      'DELETE',
      /^\/api\/connectors\/([a-z][a-z0-9-]{1,30})$/,
      async ({ who, params }) => {
        if (!options.mcpConnectors) throw new GatewayError('NOT_FOUND');
        return { apps: await options.mcpConnectors.disconnect(who.userId, params[0]!) };
      },
    ],
    ['GET', /^\/api\/assistant$/, async ({ who }) => assistantService().state(who.userId, who.email)],
    [
      'PUT',
      /^\/api\/assistant$/,
      async ({ req, who }) => {
        const { enabled, automations, quietHours } = parseBody(
          z.strictObject({
            enabled: z.boolean(),
            automations: z
              .strictObject({
                'calendar-conflicts': z.boolean().optional(),
                'morning-brief': z.boolean().optional(),
                'gmail-triage': z.boolean().optional(),
                'tasks-due': z.boolean().optional(),
                'workspace-events': z.boolean().optional(),
                'meeting-auto-prep': z.boolean().optional(),
                'ai-prep': z.boolean().optional(),
              })
              .optional(),
            quietHours: QuietHoursSchema.optional(),
          }),
          await readJson(req),
        );
        return assistantService().setEnabled(who.userId, who.email, enabled, automations, quietHours);
      },
    ],
    [
      'POST',
      /^\/api\/assistant\/meetings\/([a-f0-9]{32})$/,
      async ({ who, params: [key] }) => assistantService().meeting(who.userId, who.email, key),
    ],
    ['POST', /^\/api\/assistant\/run$/, async ({ who }) => assistantService().runNow(who.userId, who.email)],
    [
      'POST',
      /^\/api\/assistant\/suggestions\/([a-f0-9]{32})\/dismiss$/,
      async ({ who, params: [id] }) => assistantService().dismiss(who.userId, who.email, id),
    ],
    [
      'POST',
      /^\/api\/assistant\/suggestions\/([a-f0-9]{32})\/act$/,
      async ({ who, params: [id] }) => assistantService().act(who.userId, who.email, id),
    ],
    [
      'POST',
      /^\/api\/assistant\/suggestions\/([a-f0-9]{32})\/restore$/,
      async ({ who, params: [id] }) => assistantService().restore(who.userId, who.email, id),
    ],
    [
      'POST',
      /^\/api\/assistant\/suggestions\/([a-f0-9]{32})\/rsvp$/,
      async ({ req, who, params: [id] }) => {
        const { response } = parseBody(
          z.strictObject({ response: z.enum(['accepted', 'declined']) }),
          await readJson(req),
        );
        if (adminPolicy && !adminPolicy.readSync().tools.googleWrite)
          throw new GatewayError('GOOGLE_WRITE_DISABLED');
        return assistantService().rsvp(who.userId, who.email, id, response);
      },
    ],
    [
      'POST',
      /^\/api\/assistant\/suggestions\/([a-f0-9]{32})\/mail$/,
      async ({ req, who, params: [id] }) => {
        const text = z.string().min(1).max(4000);
        const input = parseBody(
          z.discriminatedUnion('action', [
            z.strictObject({ action: z.enum(['draft', 'send']), text }),
            z.strictObject({ action: z.literal('undo') }),
            z.strictObject({
              action: z.literal('tone'),
              tone: z.enum(['formal', 'brief', 'friendly']),
              text,
            }),
          ]),
          await readJson(req),
        );
        if (input.action !== 'tone' && adminPolicy && !adminPolicy.readSync().tools.googleWrite)
          throw new GatewayError('GOOGLE_WRITE_DISABLED');
        return assistantService().mail(who.userId, who.email, id, input);
      },
    ],
    [
      'POST',
      /^\/api\/assistant\/suggestions\/([a-f0-9]{32})\/snooze$/,
      async ({ req, who, params: [id] }) => {
        const { preset } = parseBody(
          z.strictObject({ preset: z.enum(['15m', '1h', 'tomorrow']).default('15m') }),
          await readJson(req),
        );
        return assistantService().snooze(who.userId, who.email, id, preset);
      },
    ],
    [
      'POST',
      /^\/api\/assistant\/mutes$/,
      async ({ req, who }) => {
        const input = parseBody(MuteRuleInputSchema, await readJson(req));
        return assistantService().addMuteRule(who.userId, who.email, input);
      },
    ],
    [
      'POST',
      /^\/api\/assistant\/mute-offer\/decline$/,
      async ({ req, who }) => {
        const { from } = parseBody(z.strictObject({ from: z.string().min(1).max(320) }), await readJson(req));
        return assistantService().declineMuteOffer(who.userId, who.email, from);
      },
    ],
    [
      'DELETE',
      /^\/api\/assistant\/mutes\/([a-f0-9]{32})$/,
      async ({ who, params: [id] }) => assistantService().removeMuteRule(who.userId, who.email, id),
    ],
    [
      'POST',
      /^\/api\/assistant\/followups$/,
      async ({ req, who }) => {
        const input = parseBody(FollowUpInputSchema, await readJson(req));
        return assistantService().addFollowUp(who.userId, who.email, input);
      },
    ],
    [
      'POST',
      /^\/api\/assistant\/followups\/([a-f0-9]{32})\/resolve$/,
      async ({ who, params: [id] }) => assistantService().resolveFollowUp(who.userId, who.email, id),
    ],
    ['GET', /^\/api\/brief$/, async ({ who }) => briefService().state(who.userId)],
    [
      'POST',
      /^\/api\/brief\/run$/,
      async ({ req, who }) => {
        const { remember } = parseBody(
          z.object({ remember: z.boolean().default(false) }),
          await readJson(req),
        );
        return briefService().run(who.userId, remember);
      },
    ],
    ['POST', /^\/api\/brief\/dismiss$/, async ({ who }) => briefService().dismiss(who.userId)],
    // Desktop's "แจ้งปัญหา / เสนอแนะ": where it goes (named in the confirmation), then the report itself, signed with
    // the employee's own organization sign-in. The audit keeps who and the outcome, never the text.
    [
      'GET',
      /^\/api\/feedback$/,
      async () => (feedback ? { available: true, host: feedback.host() } : { available: false }),
    ],
    [
      'POST',
      /^\/api\/feedback$/,
      async ({ req, who }) => {
        if (!feedback) throw new GatewayError('FEEDBACK_SUBMIT_UNAVAILABLE');
        const input = parseBody(SendFeedback, await readJson(req));
        const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
        const extra =
          typeof req.headers['x-step-google-id-token'] === 'string'
            ? req.headers['x-step-google-id-token'].trim()
            : '';
        const identity = bearer || extra;
        try {
          const sent = await feedback.send(who.userId, identity, input, who.email);
          audit({ actor: who.userId, action: 'feedback.send', outcome: 'sent' });
          return sent;
        } catch (error) {
          audit({ actor: who.userId, action: 'feedback.send', outcome: 'failed', code: codeOf(error) });
          throw error;
        }
      },
    ],
    [
      'PUT',
      /^\/api\/brief$/,
      async ({ req, who }) =>
        briefService().settings(who.userId, parseBody(BriefSettings, await readJson(req))),
    ],
    // tour: null tells the web this server keeps no record, so the tour does not open by itself.
    [
      'GET',
      /^\/api\/onboarding$/,
      async ({ who }) => (onboarding ? await onboarding.state(who.userId) : { tour: null }),
    ],
    [
      'PUT',
      /^\/api\/onboarding$/,
      async ({ req, who }) => {
        if (!onboarding) throw new GatewayError('NOT_FOUND');
        return onboarding.seeTour(who.userId, parseBody(SeenTour, await readJson(req)).tour);
      },
    ],
    // setup: null tells the web this server keeps no setup-wizard record, so it never auto-opens.
    [
      'GET',
      /^\/api\/onboarding\/setup$/,
      async ({ who }) => (onboarding ? await onboarding.setupState(who.userId) : { setup: null }),
    ],
    [
      'PUT',
      /^\/api\/onboarding\/setup$/,
      async ({ req, who }) => {
        if (!onboarding) throw new GatewayError('NOT_FOUND');
        return onboarding.seeSetup(who.userId, parseBody(SeenSetup, await readJson(req)).setup);
      },
    ],
    // whatsNew: null tells the web this server keeps no record, so the web keeps it in the browser instead.
    [
      'GET',
      /^\/api\/onboarding\/whats-new$/,
      async ({ who }) => (onboarding ? await onboarding.whatsNewState(who.userId) : { whatsNew: null }),
    ],
    [
      'PUT',
      /^\/api\/onboarding\/whats-new$/,
      async ({ req, who }) => {
        if (!onboarding) throw new GatewayError('NOT_FOUND');
        return onboarding.seeWhatsNew(who.userId, parseBody(SeenWhatsNew, await readJson(req)).whatsNew);
      },
    ],
    // announcement: null when there is none today or this person closed it.
    [
      'GET',
      /^\/api\/announcement$/,
      async ({ who }) => {
        const active = adminPolicy?.activeAnnouncement(bangkokDay(now()));
        if (!active || (await onboarding?.dismissedAnnouncement(who.userId)) === active.id)
          return { announcement: null };
        const { id, headline, text, image } = active;
        return { announcement: { id, headline, text, image } };
      },
    ],
    // Only the saved announcement's picture, for anyone signed in (the admin page previews one not showing yet).
    [
      'GET',
      /^\/api\/announcement\/image\/([a-f0-9]{32})$/,
      async ({ params, res }) => {
        const image =
          adminPolicy?.readSync().announcement?.image === params[0]
            ? await adminPolicy.announcementImage(params[0])
            : null;
        if (!image) throw new GatewayError('NOT_FOUND');
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Cache-Control': 'private, max-age=86400, immutable',
          'Content-Length': String(image.length),
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(image);
        return undefined;
      },
    ],
    [
      'POST',
      /^\/api\/announcement\/dismiss$/,
      async ({ req, who }) => {
        if (!onboarding) throw new GatewayError('NOT_FOUND');
        const { id } = parseBody(DismissAnnouncement, await readJson(req));
        await onboarding.dismissAnnouncement(who.userId, id);
        return { announcement: null };
      },
    ],
    // headline: null keeps the fixed "เริ่มจากเรื่องไหนดี"; ask: true shows the one-line question under it.
    [
      'GET',
      /^\/api\/greeting$/,
      async ({ who }) => (greetings ? await greetings.visit(who) : { headline: null, ask: false, on: null }),
    ],
    // available: false hides the Settings switch on a server that turned the headline off.
    [
      'GET',
      /^\/api\/greeting\/consent$/,
      async ({ who }) =>
        greetings
          ? { available: true, ...(await greetings.answer(who.userId)) }
          : { available: false, on: null },
    ],
    [
      'PUT',
      /^\/api\/greeting$/,
      async ({ req, who }) => {
        if (!greetings) throw new GatewayError('NOT_FOUND');
        return greetings.consent(who.userId, parseBody(GreetingConsent, await readJson(req)).on);
      },
    ],
    ['GET', /^\/api\/profile$/, async ({ who }) => (profiles ? await profiles.get(who.userId) : null)],
    [
      'PUT',
      /^\/api\/profile$/,
      async ({ req, who }) => {
        if (!profiles) throw new GatewayError('NOT_FOUND');
        const saved = await profiles.save(who.userId, parseBody(SaveProfile, await readJson(req)));
        audit({ actor: who.userId, action: 'profile.save', outcome: 'saved' });
        return saved;
      },
    ],
    [
      'GET',
      /^\/api\/push\/config$/,
      async ({ who }) =>
        push
          ? push.config(who.userId)
          : {
              enabled: false,
              publicKey: null,
              preferences: DEFAULT_PUSH_PREFERENCES,
              deviceCount: 0,
            },
    ],
    [
      'POST',
      /^\/api\/push\/subscriptions$/,
      async ({ req, res, who }) => {
        if (!push) throw new GatewayError('NOT_FOUND');
        const result = await push.subscribe(who.userId, await readJson(req));
        res.statusCode = 201;
        return result;
      },
    ],
    [
      'PATCH',
      /^\/api\/push\/preferences$/,
      async ({ req, who }) => {
        if (!push) throw new GatewayError('NOT_FOUND');
        return push.updatePreferences(who.userId, await readJson(req));
      },
    ],
    [
      'DELETE',
      /^\/api\/push\/subscriptions$/,
      async ({ req, who }) => {
        if (!push) throw new GatewayError('NOT_FOUND');
        const raw = await readJson(req).catch(() => ({}));
        const endpoint =
          raw && typeof raw === 'object' && typeof (raw as { endpoint?: unknown }).endpoint === 'string'
            ? (raw as { endpoint: string }).endpoint
            : undefined;
        return push.unsubscribe(who.userId, endpoint);
      },
    ],
    [
      'POST',
      /^\/api\/push\/test$/,
      async ({ who }) => {
        if (!push) throw new GatewayError('NOT_FOUND');
        return push.sendTest(who.userId);
      },
    ],
    ['GET', /^\/api\/memories$/, async ({ who }) => (memories ? memories.list(who.userId) : [])],
    [
      'POST',
      /^\/api\/memories$/,
      async ({ req, res, who }) => {
        const input = parseBody(SaveMemory, await readJson(req));
        const saved = await memoryStore().save(who.userId, input);
        // Who and what kind of change only: the audit never holds a memory's title or text.
        audit({ actor: who.userId, action: input.id ? 'memory.edit' : 'memory.create', outcome: 'saved' });
        if (!input.id) res.statusCode = 201;
        return saved;
      },
    ],
    [
      'POST',
      /^\/api\/memories\/import$/,
      async ({ req, who }) => {
        const { memories: rows } = parseBody(
          z.object({
            memories: z
              .array(z.unknown())
              .min(1)
              .max(MEMORY_LIMIT * 2),
          }),
          await readJson(req, DRAFT_BODY_LIMIT),
        );
        const counts = await memoryStore().importRows(who.userId, rows);
        audit({ actor: who.userId, action: 'memory.import', outcome: 'saved' });
        return counts;
      },
    ],
    [
      'DELETE',
      /^\/api\/memories\/([0-9a-f-]{36})$/,
      async ({ res, who, params }) => {
        await memoryStore().remove(who.userId, params[0]);
        audit({ actor: who.userId, action: 'memory.delete', outcome: 'deleted' });
        res.statusCode = 204;
      },
    ],
    // The AI's own memory changes (memory-tool.ts): the person's switch, a chat's "จำไว้แล้ว" lines, and their undo.
    [
      'GET',
      /^\/api\/memories\/auto$/,
      async ({ who }) =>
        memoryTool
          ? { available: true, on: await memoryTool.isOn(who.userId) }
          : { available: false, on: false },
    ],
    [
      'PUT',
      /^\/api\/memories\/auto$/,
      async ({ req, who }) => {
        if (!memoryTool) throw new GatewayError('NOT_FOUND');
        const { on } = parseBody(z.object({ on: z.boolean() }).strict(), await readJson(req));
        const saved = await memoryTool.setOn(who.userId, on);
        audit({ actor: who.userId, action: 'memory.auto', outcome: on ? 'on' : 'off' });
        return { available: true, ...saved };
      },
    ],
    [
      'GET',
      new RegExp(`^/api/workspaces/${WS}/conversations/([A-Za-z0-9_-]{1,200})/memory-changes$`),
      async ({ who, params }) => {
        if (!memoryTool) return [];
        await manager.get(who.userId, params[0]);
        return memoryTool.changes(who.userId, { workspaceId: params[0], sessionId: params[1] });
      },
    ],
    [
      'POST',
      /^\/api\/memories\/changes\/([0-9a-f-]{36})\/undo$/,
      async ({ who, params }) => {
        if (!memoryTool) throw new GatewayError('NOT_FOUND');
        const undone = await memoryTool.undo(who.userId, params[0]);
        audit({ actor: who.userId, action: 'memory.undo', outcome: 'undone' });
        return undone;
      },
    ],
    [
      'POST',
      /^\/api\/memories\/relevant$/,
      // What a run would use, so the chat can show it before the person starts: ids and titles only.
      async ({ req, who }) => {
        const { text } = parseBody(RelevantQuery, await readJson(req));
        return (memories ? await memories.relevant(who.userId, text) : []).map(({ id, title }) => ({
          id,
          title,
        }));
      },
    ],
    [
      'GET',
      /^\/api\/learning$/,
      async ({ who }) =>
        learning ? learning.list(who.userId) : { items: [], pendingCount: 0, activeCount: 0 },
    ],
    [
      'POST',
      /^\/api\/learning$/,
      async ({ req, res, who }) => {
        const body = parseBody(
          z.object({
            kind: z.enum(LEARNING_KINDS).default('preference'),
            title: z.string().max(120),
            rule: z.string().max(1200),
            mode: z.enum(['pending', 'active']).default('active'),
          }),
          await readJson(req),
        );
        const svc = learningService();
        const item =
          body.mode === 'pending'
            ? await svc.propose(who.userId, { ...body, source: 'auto' })
            : await svc.createActive(who.userId, body);
        audit({ actor: who.userId, action: `learning.create.${body.mode}`, outcome: 'saved' });
        res.statusCode = 201;
        return item;
      },
    ],
    [
      'PATCH',
      /^\/api\/learning\/([0-9a-f-]{36})$/,
      async ({ req, who, params }) => {
        const body = parseBody(
          z.object({
            action: z.enum(['approve', 'reject', 'edit', 'rollback', 'archive']),
            kind: z.enum(LEARNING_KINDS).optional(),
            title: z.string().max(120).optional(),
            rule: z.string().max(1200).optional(),
            revisionIndex: z.number().int().min(0).max(20).optional(),
          }),
          await readJson(req),
        );
        const svc = learningService();
        const id = params[0];
        let updated;
        if (body.action === 'approve') {
          updated = await svc.approve(who.userId, id, {
            ...(body.kind ? { kind: body.kind } : {}),
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.rule !== undefined ? { rule: body.rule } : {}),
          });
        } else if (body.action === 'reject') {
          updated = await svc.reject(who.userId, id);
        } else if (body.action === 'archive') {
          updated = await svc.archive(who.userId, id);
        } else if (body.action === 'rollback') {
          if (body.revisionIndex === undefined) throw new GatewayError('LEARNING_INVALID');
          updated = await svc.rollback(who.userId, id, body.revisionIndex);
        } else {
          updated = await svc.update(who.userId, id, {
            ...(body.kind ? { kind: body.kind } : {}),
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.rule !== undefined ? { rule: body.rule } : {}),
          });
        }
        audit({ actor: who.userId, action: `learning.${body.action}`, outcome: 'saved' });
        return updated;
      },
    ],
    [
      'DELETE',
      /^\/api\/learning\/([0-9a-f-]{36})$/,
      async ({ res, who, params }) => {
        await learningService().remove(who.userId, params[0]);
        audit({ actor: who.userId, action: 'learning.delete', outcome: 'deleted' });
        res.statusCode = 204;
      },
    ],
    [
      'GET',
      /^\/api\/knowledge$/,
      async ({ who }) => {
        const overview = await knowledgeService().list();
        return { ...overview, canManage: Boolean(who.admin || admins.has(who.email)) };
      },
    ],
    [
      'GET',
      /^\/api\/knowledge\/([a-z0-9_-]{1,80})$/i,
      async ({ params }) => ({ document: await knowledgeService().read(params[0]) }),
    ],
    [
      'GET',
      /^\/api\/search$/,
      async ({ req, who }) => {
        const searchParams = new URL(req.url ?? '', 'http://gateway.invalid').searchParams;
        const q = (searchParams.get('q') ?? '').trim();
        if (!q || q.length > 200) throw new GatewayError('INVALID_INPUT');
        const rawWs = searchParams.get('workspaceId')?.trim();
        let workspaceId: string | undefined;
        if (rawWs) {
          const parsedWs = WorkspaceId.safeParse(rawWs);
          if (!parsedWs.success) throw new GatewayError('INVALID_INPUT');
          workspaceId = parsedWs.data;
        }
        const rawLimit = searchParams.get('limit');
        let limit = 8;
        if (rawLimit !== null && rawLimit !== '') {
          const n = Number(rawLimit);
          if (!Number.isInteger(n) || n < 1 || n > 30) throw new GatewayError('INVALID_INPUT');
          limit = n;
        }
        return searchService().query(who.userId, q, { workspaceId, limit });
      },
    ],
    [
      'POST',
      /^\/api\/knowledge\/refresh$/,
      async ({ who }) => {
        adminOnly(who);
        const result = await knowledgeService().refresh();
        audit({
          actor: who.userId,
          action: 'knowledge.refresh',
          outcome: result.status.updated ? 'updated' : 'current',
        });
        return result;
      },
    ],
    [
      'POST',
      /^\/api\/knowledge\/reset$/,
      async ({ who }) => {
        adminOnly(who);
        const result = await knowledgeService().reset();
        audit({ actor: who.userId, action: 'knowledge.reset', outcome: 'reset' });
        return result;
      },
    ],
    // Administrators edit organization knowledge here; each change is a new version on this server (knowledge-editor.ts).
    [
      'GET',
      /^\/api\/admin\/knowledge\/history$/,
      async ({ who }) => {
        adminOnly(who);
        return knowledgeService().editor.history();
      },
    ],
    [
      'GET',
      /^\/api\/admin\/knowledge\/documents\/([a-z0-9_-]{1,80})$/,
      async ({ who, params }) => {
        adminOnly(who);
        return knowledgeService().editor.source(params[0]);
      },
    ],
    [
      'POST',
      /^\/api\/admin\/knowledge\/documents$/,
      async ({ req, who }) => saveKnowledge(who, undefined, await readJson(req, DRAFT_BODY_LIMIT)),
    ],
    [
      'PUT',
      /^\/api\/admin\/knowledge\/documents\/([a-z0-9_-]{1,80})$/,
      async ({ req, who, params }) => saveKnowledge(who, params[0], await readJson(req, DRAFT_BODY_LIMIT)),
    ],
    [
      'DELETE',
      /^\/api\/admin\/knowledge\/documents\/([a-z0-9_-]{1,80})$/,
      async ({ who, params }) => {
        adminOnly(who);
        const result = await knowledgeService().editor.withdraw(params[0], who.email);
        audit({ actor: who.userId, action: 'knowledge.withdraw', outcome: `v${result.version}` });
        return result;
      },
    ],
    [
      'POST',
      /^\/api\/admin\/knowledge\/restore$/,
      async ({ req, who }) => {
        adminOnly(who);
        const { version } = parseBody(RestoreKnowledge, await readJson(req));
        const result = await knowledgeService().editor.restore(version, who.email);
        audit({ actor: who.userId, action: 'knowledge.restore', outcome: `v${result.version}` });
        return result;
      },
    ],
    [
      'GET',
      /^\/api\/admin\/skill-proposals$/,
      async ({ who }) => {
        adminOnly(who);
        return { items: options.skillProposals?.pending() ?? [] };
      },
    ],
    [
      'GET',
      /^\/api\/admin\/skill-proposals\/count$/,
      async ({ who }) => {
        adminOnly(who);
        return { count: options.skillProposals?.pendingCount() ?? 0 };
      },
    ],
    [
      'POST',
      /^\/api\/admin\/skill-proposals\/([0-9a-f-]{36})\/decline$/,
      async ({ req, who, params }) => {
        adminOnly(who);
        const { note } = parseBody(DeclineProposal, await readJson(req));
        proposalStore().decide(params[0], who.email, { note });
        audit({ actor: who.userId, action: 'skills.proposal', outcome: 'declined' });
        return { declined: true };
      },
    ],
    // Administrators publish and update organization Skills from the web without redeploying (skill-publisher.ts).
    [
      'GET',
      /^\/api\/admin\/skills$/,
      async ({ who }) => {
        adminOnly(who);
        const list = skills?.adminList ? await skills.adminList() : { currentVersion: undefined, skills: [] };
        return { ...list, canManage: Boolean(skillPublisher) };
      },
    ],
    [
      'GET',
      /^\/api\/admin\/skills\/history$/,
      async ({ who }) => {
        adminOnly(who);
        return publisherService().history();
      },
    ],
    [
      'GET',
      /^\/api\/admin\/skills\/([a-z0-9][a-z0-9-]{0,79})$/,
      async ({ who, params }) => {
        adminOnly(who);
        const key = params[0];
        const overrides = await publisherService().overrides();
        const override = overrides.get(key);
        const base = await skills?.base?.(key);
        if (override?.action === 'upsert') {
          return {
            key: override.key,
            title: override.title,
            description: override.description,
            instructions: override.instructions,
            owner: override.owner,
            teams: override.teams,
            triggers: override.triggers,
            managedOnWeb: true,
            withdrawn: false,
          };
        }
        if (base) {
          return {
            key: base.skill_key,
            title: base.title,
            description: base.description,
            instructions: base.instructions,
            owner: String(base.metadata.owner ?? 'common'),
            teams: Array.isArray(base.metadata.teams) ? base.metadata.teams : [],
            triggers: Array.isArray(base.metadata.triggers) ? base.metadata.triggers : [],
            managedOnWeb: false,
            withdrawn: override?.action === 'withdraw',
          };
        }
        throw new GatewayError('SKILL_NOT_FOUND');
      },
    ],
    [
      'POST',
      /^\/api\/admin\/skills$/,
      async ({ req, who }) => saveAdminSkill(who, undefined, await readJson(req, DRAFT_BODY_LIMIT)),
    ],
    [
      'PUT',
      /^\/api\/admin\/skills\/([a-z0-9][a-z0-9-]{0,79})$/,
      async ({ req, who, params }) => saveAdminSkill(who, params[0], await readJson(req, DRAFT_BODY_LIMIT)),
    ],
    [
      'DELETE',
      /^\/api\/admin\/skills\/([a-z0-9][a-z0-9-]{0,79})$/,
      async ({ who, params }) => {
        adminOnly(who);
        const result = await publisherService().withdraw(params[0], who.email);
        audit({ actor: who.userId, action: 'skills.withdraw', outcome: `v${result.version}` });
        return result;
      },
    ],
    [
      'POST',
      /^\/api\/admin\/skills\/restore$/,
      async ({ req, who }) => {
        adminOnly(who);
        const { version } = parseBody(RestoreKnowledge, await readJson(req));
        const result = await publisherService().restore(version, who.email);
        audit({ actor: who.userId, action: 'skills.restore', outcome: `v${result.version}` });
        return result;
      },
    ],
    ['GET', /^\/api\/receipt-packets$/, async ({ who }) => packetService().list(who.userId)],
    [
      'POST',
      /^\/api\/receipt-packets$/,
      async ({ res, who }) => {
        const created = await packetService().create(who.userId);
        audit({ actor: who.userId, action: 'receipt-packet.create', outcome: 'created' });
        res.statusCode = 201;
        return created;
      },
    ],
    [
      'POST',
      /^\/api\/receipt-packets\/privacy-preview$/,
      async ({ req }) => {
        const { text } = parseBody(z.object({ text: z.string().max(4000) }), await readJson(req));
        return packetService().privacyPreview(text);
      },
    ],
    [
      'GET',
      new RegExp(`^/api/receipt-packets/${TASK}$`),
      async ({ who, params }) => packetService().get(who.userId, params[0]),
    ],
    [
      'PUT',
      new RegExp(`^/api/receipt-packets/${TASK}$`),
      async ({ req, who, params }) => {
        const body = (await readJson(req, DRAFT_BODY_LIMIT)) as { packet?: unknown };
        const candidate = body && typeof body === 'object' && 'packet' in body ? body.packet : body;
        if (
          !candidate ||
          typeof candidate !== 'object' ||
          Array.isArray(candidate) ||
          Object.hasOwn(candidate, '__proto__') ||
          Object.hasOwn(candidate, 'constructor')
        )
          throw new GatewayError('INVALID_INPUT');
        const packet = parseBody(PacketSaveEnvelope, candidate) as any;
        if (packet.id !== params[0]) throw new GatewayError('INVALID_INPUT');
        return packetService().save(who.userId, packet);
      },
    ],
    [
      'DELETE',
      new RegExp(`^/api/receipt-packets/${TASK}$`),
      async ({ who, params }) => {
        await packetService().delete(who.userId, params[0]);
        audit({ actor: who.userId, action: 'receipt-packet.delete', outcome: 'deleted' });
        return true;
      },
    ],
    [
      'POST',
      new RegExp(`^/api/receipt-packets/${TASK}/sources$`),
      async ({ req, who, params }) => {
        const svc = packetService();
        const url = new URL(req.url ?? '/', 'http://gateway');
        const ctype = String(req.headers['content-type'] || '');
        if (ctype.includes('application/json')) {
          const parsed = parseBody(
            z.object({
              revision: z.number().int().min(0),
              workspaceId: WorkspaceId,
              fileName: z.string().min(1).max(400),
              review: z.any().optional(),
            }),
            await readJson(req, REVIEW_BODY_LIMIT),
          );
          const bytes = await fileStore().read(
            who.userId,
            parsed.workspaceId,
            fileName(parsed.fileName),
            PACKET_LIMITS.sourceBytes,
          );
          return svc.addSources(
            who.userId,
            params[0],
            parsed.revision,
            [{ name: parsed.fileName, bytes }],
            parsed.review,
          );
        }
        const revision = Number(url.searchParams.get('revision') ?? NaN);
        const name = url.searchParams.get('name') ?? '';
        if (!Number.isSafeInteger(revision) || revision < 0 || !name || name.length > 400)
          throw new GatewayError('INVALID_INPUT');
        const bytes = Buffer.from(await readBytes(req, PACKET_LIMITS.sourceBytes));
        return svc.addSources(who.userId, params[0], revision, [{ name, bytes }]);
      },
    ],
    [
      'DELETE',
      new RegExp(`^/api/receipt-packets/${TASK}/sources/${TASK}$`),
      async ({ req, who, params }) => {
        const revision = Number(
          new URL(req.url ?? '/', 'http://gateway').searchParams.get('revision') ?? NaN,
        );
        if (!Number.isSafeInteger(revision) || revision < 0) throw new GatewayError('INVALID_INPUT');
        return packetService().removeSource(who.userId, params[0], revision, params[1]);
      },
    ],
    [
      'GET',
      new RegExp(`^/api/receipt-packets/${TASK}/sources/${TASK}$`),
      async ({ res, who, params }) => {
        const source = await packetService().source(who.userId, params[0], params[1]);
        // Always a download: a file someone uploaded is never opened as a page of this site.
        res.writeHead(200, {
          'Content-Type': source.mime,
          'Content-Length': String(source.bytes.length),
          'Content-Disposition': `attachment; filename="${sanitizeDownloadFilename(source.name)}"; filename*=UTF-8''${encodeURIComponent(source.name)}`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        });
        res.end(source.bytes);
        return undefined;
      },
    ],
    [
      'POST',
      new RegExp(`^/api/receipt-packets/${TASK}/sources/${TASK}/read$`),
      async ({ who, params }) => packetService().readSource(who.userId, params[0], params[1]),
    ],
    [
      'POST',
      new RegExp(`^/api/receipt-packets/${TASK}/import-disbursement$`),
      async ({ req, who, params }) => {
        const { revision } = parseBody(PacketImportBody, await readJson(req));
        return packetService().importDisbursement(who.userId, params[0], revision);
      },
    ],
    [
      'POST',
      new RegExp(`^/api/receipt-packets/${TASK}/export$`),
      async ({ req, res, who, params }) => {
        const { revision, format } = parseBody(PacketExportBody, await readJson(req));
        const inflight = activeExportsPerUser.get(who.userId) ?? 0;
        if (inflight >= MAX_EXPORTS_PER_USER) throw new GatewayError('RATE_LIMITED');
        activeExportsPerUser.set(who.userId, inflight + 1);
        try {
          const exported = await packetService().exportPacket(
            who.userId,
            params[0],
            revision,
            format as PacketExportFormat,
          );
          const safeName = sanitizeDownloadFilename(exported.filename);
          res.writeHead(200, {
            'Content-Type': exported.mime,
            'Content-Length': String(exported.bytes.length),
            'Content-Disposition': `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
          });
          res.end(exported.bytes);
          return undefined;
        } finally {
          const next = (activeExportsPerUser.get(who.userId) ?? 1) - 1;
          if (next > 0) activeExportsPerUser.set(who.userId, next);
          else activeExportsPerUser.delete(who.userId);
        }
      },
    ],
    [
      'GET',
      /^\/api\/admin\/health$/,
      async ({ who }) => {
        if (!who.admin) throw new GatewayError('FORBIDDEN');
        // Counts only: no Workspace names, owners, emails, prompts or answers.
        const today = bangkokDay(now());
        const seen = accounts?.accounts(today, 1) ?? [];
        const invited = invites ? (await invites.list()).size : null;
        return {
          ok: true,
          uptimeSeconds: Math.round((now() - startedAt) / 1000),
          runtimes: manager.stats(),
          runs: runs.stats(),
          quotas,
          people: {
            invited,
            signedIn: seen.length,
            activeToday: seen.filter((a) => bangkokDayOfIso(a.lastSeen) === today).length,
            aiActiveToday: runs.aiActiveToday(),
          },
          system: system ? await system() : null,
        };
      },
    ],
  ];

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const url = new URL(req.url ?? '/', 'http://gateway');
    try {
      if (req.method === 'GET' && url.pathname === '/healthz') {
        if (isDraining()) {
          res.setHeader('Retry-After', '5');
          return send(res, 503, { ok: false, draining: true });
        }
        return send(res, 200, { ok: true });
      }
      // Google sends the person's browser back here from its consent page: no credential comes with it, so the
      // one-time state ties it to who started. Either way the browser goes back to the app's Google settings.
      if (req.method === 'GET' && url.pathname === '/api/google/callback') {
        let result = 'connected';
        try {
          await googleService().callback(url.searchParams);
        } catch (error) {
          result = error instanceof GatewayError ? error.code : 'GOOGLE_LOGIN_FAILED';
        }
        res.statusCode = 303;
        res.setHeader('Location', `${origin ?? ''}/settings?tab=google&google=${encodeURIComponent(result)}`);
        return res.end();
      }
      // The same for an app outside Google: the one-time state ties the sign-in to who started it.
      if (req.method === 'GET' && url.pathname === '/api/connectors/callback' && options.mcpConnectors) {
        let result = 'connected';
        let app = '';
        try {
          app = await options.mcpConnectors.callback(url.searchParams);
        } catch (error) {
          result = error instanceof GatewayError ? error.code : 'MCP_LOGIN_FAILED';
        }
        res.statusCode = 303;
        res.setHeader(
          'Location',
          `${origin ?? ''}/settings?tab=apps&connector=${encodeURIComponent(result)}${app ? `&app=${encodeURIComponent(app)}` : ''}`,
        );
        return res.end();
      }
      // Libraries for the AI's web pages (three.js, Chart.js): public package files, loaded by a page whose
      // origin is opaque (Origin: null), so before the origin check and without a sign-in.
      if (req.method === 'GET' && options.webApps && url.pathname.startsWith('/apps/lib/'))
        return sendAppLibrary(res, await appLibraryFile(url.pathname));
      const requestOrigin = req.headers.origin;
      if (requestOrigin !== undefined) {
        if (!origin || requestOrigin !== origin) throw new GatewayError('ORIGIN_DENIED');
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type, Last-Event-ID, X-Step-Request, X-Step-Google-Id-Token',
        );
        res.setHeader('Access-Control-Max-Age', '600');
        return send(res, 204);
      }
      const sessions = options.sessions;
      const cookieSecure = sessions?.secure ?? (origin ?? '').startsWith('https://');
      const requireCsrf = () => {
        if (origin && req.headers.origin !== origin) throw new GatewayError('ORIGIN_DENIED');
        if (req.headers['x-step-request'] !== '1') throw new GatewayError('ORIGIN_DENIED');
      };
      if (sessions && url.pathname === '/api/auth/session') {
        if (req.method === 'POST') {
          requireCsrf();
          checkAuthRate(req);
          const { credential } = parseBody(SessionLoginBody, await readJson(req));
          const who = await authenticate(`Bearer ${credential}`);
          if (!who) {
            // Someone else's failures never lock a person with a valid Google sign-in out (they share an address).
            if (tooManyFailures(req)) throw new GatewayError('RATE_LIMITED');
            recordAuthFailure(req);
            throw new GatewayError('UNAUTHENTICATED');
          }
          // Rotate away any prior session cookie presented on re-login (SEC-011).
          const priorToken = parseCookie(req.headers.cookie);
          if (priorToken) {
            sessions.store.revoke(priorToken);
            markRotated(priorToken);
          }
          const created = sessions.store.create({ userId: who.userId, email: who.email });
          trackIdentity(who);
          sessions.onAuthenticated?.(who);
          presence?.touch(who);
          res.setHeader(
            'Set-Cookie',
            sessionCookieHeader(created.token, {
              maxAgeSeconds: Math.floor(sessions.store.ttlMs / 1000),
              secure: cookieSecure,
            }),
          );
          audit({ actor: who.userId, action: 'session.login', outcome: 'ok' });
          return send(res, 200, { ...who, expiresAt: new Date(created.expiresAt).toISOString() });
        }
        if (req.method === 'DELETE') {
          requireCsrf();
          const cookieToken = parseCookie(req.headers.cookie);
          if (cookieToken) {
            const existing = sessions.store.peek(cookieToken);
            sessions.store.revoke(cookieToken);
            if (existing) audit({ actor: existing.userId, action: 'session.logout', outcome: 'ok' });
          }
          res.setHeader('Set-Cookie', clearSessionCookieHeader({ secure: cookieSecure }));
          return send(res, 204);
        }
      }
      let who: Identity | null = null;
      if (sessions && !req.headers.authorization) {
        const cookieToken = parseCookie(req.headers.cookie);
        if (cookieToken) {
          if (req.method && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) requireCsrf();
          const verified = sessions.store.verify(cookieToken);
          if (!verified) {
            if (!wasRecentlyRotated(cookieToken)) {
              res.setHeader('Set-Cookie', clearSessionCookieHeader({ secure: cookieSecure }));
            }
            throw new GatewayError('UNAUTHENTICATED');
          }
          if (!(await sessions.invited()).has(verified.email)) {
            await revokeUserCascade(verified.email, verified.userId);
            res.setHeader('Set-Cookie', clearSessionCookieHeader({ secure: cookieSecure }));
            throw new GatewayError('UNAUTHENTICATED');
          }
          who = {
            userId: verified.userId,
            email: verified.email,
            admin: Boolean(sessions.admins?.has(verified.email)),
          };
          sessions.onAuthenticated?.(who);
          if (verified.renewed) {
            res.setHeader(
              'Set-Cookie',
              sessionCookieHeader(cookieToken, {
                maxAgeSeconds: Math.floor(sessions.store.ttlMs / 1000),
                secure: cookieSecure,
              }),
            );
          }
        }
      }
      const assistantRequest =
        (['GET', 'PUT'].includes(req.method ?? '') && url.pathname === '/api/assistant') ||
        (req.method === 'DELETE' && /^\/api\/assistant\/mutes\/[a-f0-9]{32}$/.test(url.pathname)) ||
        (req.method === 'POST' &&
          (url.pathname === '/api/assistant/run' ||
            url.pathname === '/api/assistant/mutes' ||
            url.pathname === '/api/assistant/followups' ||
            /^\/api\/assistant\/followups\/[a-f0-9]{32}\/resolve$/.test(url.pathname) ||
            /^\/api\/assistant\/meetings\/[a-f0-9]{32}$/.test(url.pathname) ||
            /^\/api\/assistant\/suggestions\/[a-f0-9]{32}\/(dismiss|snooze|act|restore)$/.test(
              url.pathname,
            )));
      if (!who && assistantRequest && !requestOrigin && options.authenticateAssistantDesktop)
        who = await options.authenticateAssistantDesktop(req.headers.authorization);
      if (!who) who = await authenticate(req.headers.authorization);
      if (!who) throw new GatewayError('UNAUTHENTICATED');
      trackIdentity(who);
      presence?.touch(who);

      const events = new RegExp(`^/api/workspaces/${WS}/events$`).exec(url.pathname);
      if (req.method === 'GET' && events) return await stream(req, res, who, events[1], url);

      for (const [method, pattern, handler] of routes) {
        const match = req.method === method ? pattern.exec(url.pathname) : null;
        if (!match) continue;
        const result = await handler({ req, res, who, params: match.slice(1) });
        // A download has already been written.
        if (res.headersSent) return;
        return send(res, res.statusCode, result);
      }
      throw new GatewayError('NOT_FOUND');
    } catch (error) {
      const code =
        error instanceof WorkspaceError || error instanceof GatewayError ? error.code : codeOf(error);
      if (code === 'GATEWAY_DRAINING') res.setHeader('Retry-After', '5');
      if (!res.headersSent) send(res, STATUS[code] ?? (code === 'RUN_FAILED' ? 500 : 502), { code });
      else res.end();
    }
  });

  /**
   * Server-sent events of one Workspace. A client that reconnects with Last-Event-ID gets what it missed; the run
   * itself never depends on this connection.
   */
  async function stream(
    req: IncomingMessage,
    res: ServerResponse,
    who: Identity,
    workspaceId: string,
    url: URL,
  ) {
    const after = Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) throw new WorkspaceError('INVALID_INPUT');
    if (isDraining() && runs.stats().active === 0) throw new GatewayError('GATEWAY_DRAINING');
    const currentStreams = activeSsePerUser.get(who.userId) ?? 0;
    if (currentStreams >= MAX_SSE_PER_USER) throw new GatewayError('RATE_LIMITED');
    activeSsePerUser.set(who.userId, currentStreams + 1);
    let released = false;
    const releaseSse = () => {
      if (released) return;
      released = true;
      const next = (activeSsePerUser.get(who.userId) ?? 1) - 1;
      if (next > 0) activeSsePerUser.set(who.userId, next);
      else activeSsePerUser.delete(who.userId);
    };
    const buffered: string[] = [];
    let open = false;
    let closed = false;
    const write = (chunk: string) => {
      if (closed) return;
      if (open) res.write(chunk);
      else buffered.push(chunk);
    };
    let stop: () => void;
    try {
      stop = await runs.follow(who.userId, workspaceId, after, (event) =>
        write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`),
      );
    } catch (error) {
      releaseSse();
      throw error;
    }
    const cookieToken =
      options.sessions && !req.headers.authorization ? parseCookie(req.headers.cookie) : undefined;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
    open = true;
    res.write(': connected\n\n' + buffered.join(''));
    let streams = activeStreams.get(who.userId);
    if (!streams) {
      streams = new Set();
      activeStreams.set(who.userId, streams);
    }
    const closeStream = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      stop();
      releaseSse();
      streams?.delete(closeStream);
      if (streams && !streams.size && activeStreams.get(who.userId) === streams) {
        activeStreams.delete(who.userId);
      }
      if (isDraining() && !res.writableEnded && !res.destroyed) res.write('retry: 2000\n\n');
      if (!res.writableEnded) res.end();
    };
    const heartbeat = setInterval(() => {
      if (closed) return;
      if (options.sessions) {
        if (cookieToken && !options.sessions.store.peek(cookieToken)) {
          closeStream();
          return;
        }
        void Promise.resolve(options.sessions.invited())
          .then((list) => {
            if (!list.has(who.email.toLowerCase())) closeStream();
            else if (!closed) res.write(': heartbeat\n\n');
          })
          .catch(() => closeStream());
        return;
      }
      res.write(': heartbeat\n\n');
    }, heartbeatMs);
    heartbeat.unref?.();
    streams.add(closeStream);
    res.on('close', closeStream);
  }

  return Object.assign(server, { beginDrain, closeStreams }) as GatewayServer;
}

function isLoopback(address: string) {
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}

function send(res: ServerResponse, status: number, body?: unknown) {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit = BODY_LIMIT) {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new GatewayError('INVALID_JSON');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new GatewayError('BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new GatewayError('INVALID_JSON');
  }
}

/** A raw request body up to `limit` bytes; an empty body is an empty array. */
async function readBytes(req: IncomingMessage, limit: number) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new GatewayError('FILE_TOO_LARGE');
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new GatewayError('INVALID_INPUT');
  return result.data;
}
