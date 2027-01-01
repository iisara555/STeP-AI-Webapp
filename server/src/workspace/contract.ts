import type { DraftNode } from '../../../harness/desktop/src/draft.ts';
import { resolveInvitation, type InvitationPresentation } from '../../../harness/desktop/src/invitation.ts';
import type { FormRevisionCheck } from '../../../harness/desktop/src/qs-register.ts';
// The Cloud Workspace contract (ADR 0001, phase 1). A Workspace belongs to one user, is private by default and owns
// one isolated runtime while it is open. Gateway, Runtime Manager and drivers speak only in these shapes.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ScheduleCall } from './schedule-tool.ts';

/** An invitation letter's QR links and register of recipients, checked by Desktop's own rules. */
const Invitation = z.unknown().transform((value, ctx): InvitationPresentation => {
  try {
    return resolveInvitation(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'INVALID_INVITATION' });
    return z.NEVER;
  }
});

/** Starts with a letter or digit, so `.`, `..` and hidden names can never become a folder. */
export const UserId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i);
export const WorkspaceId = z.string().regex(/^ws_[0-9a-f]{32}$/);
export const WorkspaceName = z.string().trim().min(1).max(120);

export const WorkspaceRecord = z.object({
  id: WorkspaceId,
  ownerId: UserId,
  name: WorkspaceName,
  createdAt: z.string(),
  lastActiveAt: z.string(),
});
export type WorkspaceRecord = z.infer<typeof WorkspaceRecord>;

export type RuntimeState = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';

export type Workspace = WorkspaceRecord & {
  state: RuntimeState;
  /** Error code of the last runtime failure; never message text from inside the runtime. */
  error?: string;
};

export type RuntimeHealth = {
  ok: boolean;
  workspaceId: string;
  pid?: number;
  uptimeMs?: number;
  cwd?: string;
};

/** What a driver is given to start one Workspace runtime: its own folders and nothing else. */
export type RuntimeSpec = {
  workspaceId: string;
  ownerId: string;
  /** /data/users/<user>/workspaces/<workspace>; holds workspace.sqlite, files/ and snapshots/. */
  dir: string;
  filesDir: string;
  /** Shared read-only Knowledge Pack overlay directory, when configured. */
  knowledgeDir?: string;
};

/**
 * The AI endpoint a runtime may use, issued per start by the Manager (later the Gateway). The token lives only in
 * the runtime's memory: it is never written to workspace.sqlite or passed in the environment (ADR 0001 §2, §7).
 */
const EndpointGrant = z.object({
  baseUrl: z.url({ protocol: /^https?$/ }),
  model: z.string().trim().min(1).max(160),
  token: z.string().max(4096).optional(),
  /** The answer length to ask for; without it the engine asks for 8,192 tokens, which cuts long drafts. */
  maxOutputTokens: z.number().int().min(256).max(65_536).optional(),
  /**
   * The model's context window in tokens. Without it the engine knows nothing about an organization model such as
   * step-chat and keeps a long chat within 48,000 tokens; with it the engine uses 60% of the window (at most 160,000).
   */
  contextWindow: z.number().int().min(16_384).max(2_000_000).optional(),
});

/** Same host as the Gateway. Inference must not follow redirects away from this address. */
export const LocalProviderGrant = EndpointGrant.extend({
  baseUrl: z.url({ protocol: /^http$/ }).refine((value) => {
    const url = URL.parse(value);
    return (
      url !== null &&
      ['127.0.0.1', '[::1]'].includes(url.hostname) &&
      /^\/v1\/?$/.test(url.pathname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  }),
});

export const AiSource = z.enum(['organization', 'local']);

export const ProviderGrant = EndpointGrant.extend({
  /** The organization's document model (step-long), used for official-document work as on Desktop. */
  documentModel: z.string().trim().min(1).max(160).optional(),
  /**
   * The organization models that take native tool calls (several host tools in one reply), as `nativeTools` marks them in
   * the AI gateway's settings. The engine then offers the step_tool function to runs on them; others keep step-tool text.
   */
  nativeToolModels: z.array(z.string().trim().min(1).max(160)).max(8).optional(),
  /** Of nativeToolModels, those whose runs use the native tool loop (nativeToolLoop in the AI gateway's settings). */
  nativeToolLoopModels: z.array(z.string().trim().min(1).max(160)).max(8).optional(),
  local: LocalProviderGrant.optional(),
  /** Public web retrieval needs the Workspace's consent (ADR 0001 §4); off unless granted. */
  publicSearch: z.boolean().default(false),
  /** Optional memory-only shared bearer tokens for authenticated local sidecars (SEC-002). */
  browserToken: z.string().max(512).optional(),
  webSearchToken: z.string().max(512).optional(),
  /** The task browser (click, fill, sign-in by the employee) is on for this person (gateway/browser-actions.ts). */
  browserActions: z.boolean().optional(),
  /** The Gateway runs the AI's Python in a closed box for this person (gateway/python-sandbox.ts). */
  python: z.boolean().optional(),
  /** The task browser may also attach this person's Workspace files to forms and keep downloads (STEP_BROWSER_FILES). */
  browserFiles: z.boolean().optional(),
  /** The AI may make web pages that open in the chat (gateway/web-apps.ts, STEP_WEB_APPS). */
  webApps: z.boolean().optional(),
  /** Apps outside Google the administrator set up (gateway/mcp-connectors.ts): names only, never a token. */
  connectors: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/),
        label: z.string().max(60),
        description: z.string().max(300).optional(),
        shared: z.boolean().optional(),
      }),
    )
    .max(20)
    .optional(),
});
export type ProviderGrant = z.input<typeof ProviderGrant>;

/** The document tools of STeP Desktop that the web offers (harness/desktop/src/document-tools.ts). */
export const DOCUMENT_TOOLS = ['tor', 'memo', 'letter', 'project', 'minutes', 'other'] as const;

/** Pictures one request may carry, as Desktop sends an attached picture or a scanned PDF's pages (pdf-pages.ts). */
export const VISION_IMAGES_MAX = 30;
/** Decoded bytes of all pictures in one request (Desktop's pdf-pages.ts TOTAL_BYTES). */
export const VISION_BYTES_MAX = 15_000_000;
const base64Bytes = (data: string) =>
  Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
export const VisionImages = z
  .array(
    z
      .object({
        mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
        data: z
          .string()
          .min(16)
          .max(Math.ceil(VISION_BYTES_MAX / 3) * 4)
          .regex(/^[A-Za-z0-9+/]+={0,2}$/),
      })
      .strict(),
  )
  .min(1)
  .max(VISION_IMAGES_MAX)
  .refine((images) => images.reduce((n, i) => n + base64Bytes(i.data), 0) <= VISION_BYTES_MAX, {
    message: 'pictures too large',
  });

export const PERSONAL_SKILL_CHARS = 18_000;
/** What administrators changed on the web in the organization's Skills, over the pinned Harness files. */
export const OrgSkillChanges = z.object({
  /** Skills staff may no longer use: the AI does not see or choose them. */
  withdrawn: z.array(z.string().max(81)),
  /** Harness Skills with a newer text; it is read in place of their SKILL.md. */
  edited: z.array(
    z.object({
      key: z.string().max(81),
      title: z.string().max(120),
      description: z.string().max(600),
      instructions: z.string().min(1).max(PERSONAL_SKILL_CHARS),
    }),
  ),
});
export type OrgSkillChanges = z.infer<typeof OrgSkillChanges>;
/** How hard the AI thinks, as the employee picks it from the levels the model takes; unset = the model's default. */
export const RunEffort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type RunEffort = z.infer<typeof RunEffort>;
export const AskInput = z.object({
  text: z.string().trim().min(1).max(20_000),
  aiSource: AiSource.optional(),
  /** For this turn only, on the organization's AI; the Local LLM keeps its own way. */
  effort: RunEffort.optional(),
  /** Continue this conversation of the Workspace; a new one is created when absent. */
  sessionId: z.string().min(1).max(200).optional(),
  /** When set, binds this conversation to one Claim Package case (ผู้ช่วยเบิกจ่าย). */
  claimPacketId: z.uuid().optional(),
  /** Case context for Claim Package chats (caseContext(packet)). */
  sourceText: z.string().max(40_000).optional(),
  /** A Skill the person picked; the Gateway checks it is one staff may use before the run starts. */
  skill: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,80}$/)
    .optional(),
  /** Resolved and authorized by the Gateway for one turn, never from the browser's request body. */
  personalSkill: z
    .object({
      title: z.string().min(1).max(120),
      instructions: z.string().min(1).max(PERSONAL_SKILL_CHARS),
    })
    .optional(),
  /** Set by the Manager on every run (RuntimeManager.orgSkills), never from the browser's request body. */
  orgSkills: OrgSkillChanges.optional(),
  /**
   * A drafting page's document (TOR, memo…): the run revises this conversation's draft with that tool's Skill and
   * returns the document between <document_draft> tags, as on Desktop.
   */
  documentTool: z.enum(DOCUMENT_TOOLS).optional(),
  /**
   * The form's kind for that tool (a TOR's procurement type, a project's proposal type…), as Desktop sends it with the
   * first draft. The engine checks it against the tool's variants (INVALID_DOCUMENT_VARIANT).
   */
  documentVariant: z
    .string()
    .regex(/^[a-z]{1,20}$/)
    .optional(),
  /**
   * A Word file of this Workspace, attached as the agency's own form for `documentTool`: the draft follows its outline
   * and the Word export is laid into it (workspace/agency-form.ts).
   */
  documentForm: z
    .string()
    .max(240)
    .regex(/^[^./\\\0][^/\\\0]*\.docx$/i)
    .optional(),
  /** With the first draft of an invitation letter. It stays in the Workspace: the AI is told only how many letters. */
  documentInvitation: Invitation.optional(),
  /**
   * The person's own memories that apply to this request, chosen by the Gateway when they asked to use them. They
   * reach the AI for this run only, as untrusted context, never as instructions.
   */
  memories: z
    .array(z.object({ title: z.string().max(120), body: z.string().max(4000) }))
    .max(8)
    .optional(),
  /**
   * The person's own profile, in the names of Desktop's settings: what to call them and how to talk. The Gateway
   * sends it from the profile they saved; it shapes wording only, below every organization rule.
   */
  preferences: z
    .object({
      userName: z.string().max(60),
      assistant: z.string().max(60),
      team: z.string().max(20),
      personality: z.enum(['coworker', 'professional', 'concise', 'custom']),
      assistantTone: z.string().max(300),
      chatLanguage: z.enum(['auto', 'th', 'en']),
      interactionStyle: z.enum(['standard', 'witty', 'ob-oon']),
      languageStyle: z.enum(['standard', 'northern-thai', 'custom']),
      customLanguageStyle: z.string().max(200).optional(),
    })
    .optional(),
  /** Approved self-improvement lessons selected by the Gateway for this turn. */
  lessons: z
    .array(
      z.object({
        id: z.string().max(80),
        kind: z.string().max(40),
        title: z.string().max(120),
        rule: z.string().max(1200),
      }),
    )
    .max(8)
    .optional(),
  /**
   * A scheduled task's run, set only by the Gateway's scheduler: a new conversation named after the task, drafted as
   * Desktop's scheduled tasks are (draft only, organization documents allowed).
   */
  scheduled: z.object({ title: z.string().trim().min(1).max(120) }).optional(),
  /**
   * Pictures the person attached to this turn (a photo, or the pages of a scanned PDF drawn in the browser). They go to
   * the organization's AI gateway as image parts; the gateway sends them to its picture reader (routes.images).
   */
  images: VisionImages.optional(),
  /**
   * Read-only services from the owner's active connection, supplied by the Gateway for an interactive run.
   * The runtime requests each needed read through HostCalls.googleRead and never receives a Google token.
   */
  google: z
    .object({
      account: z.string().max(200),
      services: z
        .array(
          z.enum([
            'calendar-read',
            'calendar',
            'tasks-read',
            'tasks',
            'gmail-read',
            'gmail-draft',
            'gmail-send',
            'drive-read',
            'drive',
            'apps-script',
          ]),
        )
        .min(1)
        .max(10),
    })
    .optional(),
  /**
   * Carry on with this conversation's approved plan (the "ทำต่อตามแผน" button) instead of a new message: the engine
   * works through the open tasks as Desktop's "ลงมือทำตามแผน" does, within the same round, token and time budget.
   */
  continuePlan: z.boolean().optional(),
  /**
   * Explicit native workflow for this turn: `plan` creates/revises an unapproved draft plan before execution;
   * `research` searches the public web in rounds first and answers with a report (workspace/deep-research.ts).
   */
  workflow: z.enum(['plan', 'execute', 'research']).optional(),
  /** Admin tool policy switch for public web search & headless browser (default true). */
  allowWeb: z.boolean().optional(),
  /** The AI may keep this person's own memories during the run (gateway/memory-tool.ts); their switch is on. */
  memoryTool: z.boolean().optional(),
});
export type AskInput = z.input<typeof AskInput>;

/**
 * A conversation's approved plan and its progress (Desktop's session.workPlan and longTask), shown as a checklist.
 * `run` is the last automatic run through it: running, completed, blocked (a task waits on a person), budget (rounds,
 * tokens or time ran out) or paused (stopped, failed or no progress).
 */
export type PlanView = {
  goal: string;
  tasks: { title: string; status: 'todo' | 'doing' | 'done' | 'blocked'; note?: string; comment?: string }[];
  approvedAt?: string;
  run?: {
    status: 'running' | 'completed' | 'blocked' | 'budget' | 'paused' | 'interrupted';
    rounds: number;
    maxRounds: number;
    reason?: string;
  };
};

/** Longest draft kept, as in the Supabase web. */
export const DRAFT_MAX = 200_000;

/** A conversation's working document. `revision` goes up by one with every saved change. */
export type DraftVersion = { revision: number; at: string };
export type DraftSnapshot = { text: string; document?: DraftNode };
/** The agency form a draft goes into (`font`), or why the attached one can only guide its structure (`problem`). */
export type DraftForm = { name: string; font?: string; problem?: string };
export type DraftState = DraftSnapshot & {
  sourceIndex?: number;
  form?: DraftForm;
  /** The task drafts an invitation letter: its QR links and recipients, with the answers received so far. */
  invitation?: InvitationPresentation;
  revision: number;
  documentTool?: string;
  documentVariant?: string;
  versions?: DraftVersion[];
};
export const SessionRef = z.object({ sessionId: z.string().min(1).max(200) });
export type SessionRef = z.infer<typeof SessionRef>;

export const PlanTaskComment = SessionRef.extend({
  taskIndex: z.number().int().min(0).max(19),
  comment: z.string().max(500),
});
export type PlanTaskComment = z.infer<typeof PlanTaskComment>;

export const DraftVersionRef = SessionRef.extend({ revision: z.number().int().min(0) });

export const DOC_IMAGE_MAX = 2_000_000;
export const DraftImageAdd = SessionRef.extend({
  data: z.base64().max(Math.ceil(DOC_IMAGE_MAX / 3) * 4),
});
export const DraftImageRef = SessionRef.extend({ assetId: z.uuid() });
/** The draft on screen, saved or not, laid into the task's agency form. */
export const FormExport = SessionRef.extend({
  text: z.string().min(1).max(DRAFT_MAX),
  document: z.unknown().optional(),
  thaiBreaks: z.boolean(),
});
export type FormExport = z.infer<typeof FormExport>;
export type FormExported = {
  /** The .docx, base64; the web embeds the Thai fonts it already keeps. */
  data: string;
  name: string;
  font: string;
  draftPending?: number;
  /** The form's printed number and revision against the MIS document register, when it is not the current one. */
  revision?: FormRevisionCheck;
};
export const InvitationEdit = SessionRef.extend({ invitation: Invitation });
export type InvitationEdit = z.infer<typeof InvitationEdit>;
export type DraftImage = { data: string; width: number; height: number };

export const DraftEdit = z.object({
  sourceIndex: z.number().int().nonnegative().optional(),
  sessionId: z.string().min(1).max(200),
  text: z.string().max(DRAFT_MAX),
  document: z.unknown().optional(),
  /** The revision the edit was made on; a newer saved revision refuses it with DRAFT_CONFLICT. */
  revision: z.number().int().min(0),
});
export type DraftEdit = z.infer<typeof DraftEdit>;

export type AskResult = {
  sessionId: string;
  /** The engine's task status; `review` means an answer is ready. */
  status: string;
  answer?: string;
  /** Engine error code when the run did not finish, never message text. */
  code?: string;
  /** Organization documents the answer was grounded on. */
  sources: string[];
};

export type ConversationSummary = {
  id: string;
  title: string;
  status: string;
  updatedAt?: string;
  /** Kept at the top of the task list, as on Desktop. */
  pinned?: boolean;
  /** Claim Package id when this conversation belongs to a disbursement case. */
  claimPacketId?: string;
  /** The conversation has a saved draft (Desktop's task list shows a document icon after its name). */
  hasDraft?: boolean;
};

/** Desktop's thinking record of an answer (harness/desktop/src/thinking.ts): stages and the reasoning in each. */
export type MessageThinking = {
  ms: number;
  steps: { title: string; ms: number; notes: { title?: string; text: string }[] }[];
};

/** Privacy-checked summary of one tool call persisted with an assistant reply. */
export type SavedToolCall = {
  id: string;
  tool: string;
  label: string;
  target?: string;
  at: number;
  endAt?: number;
  ok?: boolean;
  code?: string;
};

export type ConversationMessage = {
  draftSummary?: boolean;
  documentTool?: string;
  documentVariant?: string;
  role: 'user' | 'assistant';
  text: string;
  at?: string;
  /** The message's place in the conversation; feedback names an answer by it. */
  index?: number;
  /** The person's rating of an answer, as on Desktop. */
  feedback?: 'good' | 'fix';
  /** How long the answer took, from the request to the finished reply. */
  ms?: number;
  thinking?: MessageThinking;
  /** Privacy-checked tool calls used to produce this answer, preserved across reloads. */
  tools?: SavedToolCall[];
  /** Desktop's answer check: statements about STeP the documents did not support (none listed = all supported). */
  check?: { unsupported: { claim: string; reason: string }[] };
  /** When the background check of this answer started; gone once its result is saved. */
  checkPending?: string;
};

/** Task-list changes Desktop offers on a task's row: its name and whether it is pinned. */
export const ConversationEdit = z
  .object({
    sessionId: z.string().min(1).max(200),
    title: z.string().trim().min(1).max(120).optional(),
    pinned: z.boolean().optional(),
  })
  .refine((edit) => edit.title !== undefined || edit.pinned !== undefined);
export type ConversationEdit = z.infer<typeof ConversationEdit>;

/** Desktop's two ratings of an answer; null clears it. */
export const MessageFeedback = z.object({
  sessionId: z.string().min(1).max(200),
  index: z.number().int().min(0).max(100_000),
  rating: z.enum(['good', 'fix']).nullable(),
});
export type MessageFeedback = z.infer<typeof MessageFeedback>;

/** The chat's notebook (สมุดงาน, Desktop src/chat-notes.tsx): at most 20 notes of up to 500 characters. */
export const ChatNotesSave = z.object({
  sessionId: z.string().min(1).max(200),
  notes: z.array(z.string().max(2000)).max(20),
});
export type ChatNotesSave = z.infer<typeof ChatNotesSave>;
/** The employee's notes for one chat and the STeP documents its answers drew on, oldest first. */
export type ChatNotebook = { notes: { text: string; at: string }[]; documents: string[] };

/**
 * Progress of a run, pushed by the runtime while it works. `text` is the answer as it streams (delta) or a short
 * progress line (activity); it goes only to the Workspace's owner, never to logs or the audit trail.
 */
export type QuestionPrompt = {
  id: string;
  sessionId: string;
  question: string;
  options: string[];
  /** `'approval'` when the Gateway pauses an external write/action for explicit human authorization. */
  kind?: 'question' | 'approval';
};

/**
 * One tool call of a run, for the chat's tool card: sent when it starts and again when it ends. `target` is what the
 * tool worked on (the search words, a file or site name), short and already through the privacy check; never the
 * tool's arguments or result.
 */
export type ToolStepEvent = {
  id: string;
  phase: 'start' | 'end';
  tool: string;
  /** The Thai working line for this tool, as the activity line shows it ("กำลังค้นเว็บ"). */
  label: string;
  target?: string;
  /** With `end`: whether it worked, and the error code when it did not. */
  ok?: boolean;
  code?: string;
};

export type RuntimeEvent = {
  sessionId: string;
  type: 'delta' | 'discard' | 'activity' | 'status' | 'question' | 'question-close' | 'plan' | 'tool';
  text?: string;
  /** With `tool`: one tool call starting or ending. */
  step?: ToolStepEvent;
  /** With `plan`: the conversation's plan as it now stands. */
  plan?: PlanView;
  count?: number;
  question?: QuestionPrompt;
  questionId?: string;
};

/** Requests a runtime answers over its private channel; the Manager is the only caller. */
export type RuntimeCalls = {
  connect: { params: ProviderGrant; result: { ok: true } };
  ask: { params: AskInput; result: AskResult };
  conversations: { params: Record<string, never>; result: ConversationSummary[] };
  /** A new, empty conversation, so a caller knows its id before the first answer arrives. */
  newConversation: { params: { claimPacketId?: string; title?: string }; result: SessionRef };
  /** Chats moved from STeP Desktop; one already here (same id) is skipped. */
  importConversations: {
    params: import('./desktop-import.ts').ImportConversations;
    result: import('./desktop-import.ts').ImportCounts;
  };
  answerQuestion: {
    params: { sessionId: string; questionId: string; answer: string | null };
    result: { ok: true };
  };
  forkConversation: { params: SessionRef; result: SessionRef };
  /** Stops the conversation's running answer; the run then ends as `cancelled`. */
  cancel: { params: SessionRef; result: { ok: true } };
  messages: { params: SessionRef; result: ConversationMessage[] };
  /** The conversation's approved plan and its progress, or null when it has none. */
  plan: { params: SessionRef; result: PlanView | null };
  approvePlan: { params: SessionRef; result: PlanView };
  commentPlanTask: { params: PlanTaskComment; result: PlanView };
  draft: { params: SessionRef; result: DraftState };
  saveDraft: { params: DraftEdit; result: DraftState };
  draftVersion: { params: z.infer<typeof DraftVersionRef>; result: DraftSnapshot };
  addDraftImage: {
    params: z.infer<typeof DraftImageAdd>;
    result: { assetId: string; widthCm: number; alt: string };
  };
  draftImage: { params: z.infer<typeof DraftImageRef>; result: DraftImage };
  exportForm: { params: FormExport; result: FormExported };
  saveInvitation: { params: InvitationEdit; result: DraftState };
  editConversation: { params: ConversationEdit; result: ConversationSummary };
  /** Removes a conversation that is not running, with its draft. */
  deleteConversation: { params: SessionRef; result: { ok: true } };
  feedback: { params: MessageFeedback; result: { rating: 'good' | 'fix' | null } };
  chatNotes: { params: SessionRef; result: ChatNotebook };
  chatNotesSave: { params: ChatNotesSave; result: ChatNotebook };
};

/** Limits of host call `python` (gateway/python-sandbox.ts checks them again). */
export const PYTHON_MAX_CODE = 40_000;
export const PYTHON_MAX_INPUT_FILES = 10;
export const PYTHON_MAX_INPUT_BYTES = 20 * 1024 * 1024;
const PythonInputName = z
  .string()
  .min(1)
  .max(160)
  .refine((name) => !name.startsWith('.') && !/[\0/\\]/.test(name) && name !== '..');

/** Requests a runtime makes of the Manager during a run, over the same private channel. */
export const HostCalls = {
  /** The AI keeps the person's own memories; the Gateway checks it again (MemoryToolCall in gateway/memory-tool.ts). */
  memory: z.object({
    sessionId: z.string().min(1).max(200),
    action: z.enum(['list', 'save', 'update', 'forget']),
    id: z.string().max(64).optional(),
    title: z.string().max(120).optional(),
    text: z.string().max(4000).optional(),
    kind: z.enum(['preference', 'reference', 'feedback', 'project']).optional(),
  }),
  googleRead: z.object({
    sessionId: z.string().min(1).max(200),
    operation: z.string().min(1).max(80),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
  googleWrite: z.object({
    sessionId: z.string().min(1).max(200),
    operation: z.string().min(1).max(80),
    params: z.record(z.string(), z.unknown()).optional(),
    body: z.record(z.string(), z.unknown()).optional(),
  }),
  /** The task browser; the Gateway checks it again (BrowserHostCall in gateway/browser-actions.ts) and approves. */
  browser: z.object({
    sessionId: z.string().min(1).max(200),
    action: z.enum([
      'open',
      'read',
      'click',
      'fill',
      'close',
      'vault_list',
      'vault_fill',
      'vault_save',
      'vault_code',
    ]),
    /** A Vault handle from vault_list (never a stored id or a secret). */
    handle: z.string().max(80).optional(),
    submit: z.boolean().optional(),
    tab: z.string().max(64).optional(),
    url: z.string().max(4000).optional(),
    snapshot: z.string().max(64).optional(),
    ref: z.string().max(8).optional(),
    value: z.string().max(4000).optional(),
    fields: z
      .array(z.object({ ref: z.string().max(8), value: z.string().max(4000) }))
      .max(12)
      .optional(),
  }),
  /** The AI's Python: code and up to 10 Workspace files as base64, by base name; the Gateway runs it in a closed box. */
  python: z.object({
    sessionId: z.string().min(1).max(200),
    code: z.string().min(1).max(PYTHON_MAX_CODE),
    files: z
      .array(
        z.object({
          name: PythonInputName,
          data: z.string().max(Math.ceil(PYTHON_MAX_INPUT_BYTES / 3) * 4 + 4),
        }),
      )
      .max(PYTHON_MAX_INPUT_FILES)
      .default([]),
    timeoutSeconds: z.number().int().min(5).max(300).optional(),
  }),
  /** Apps outside Google (MCP): list, search one app's tools, or call one; the Gateway checks and asks again. */
  mcp: z.object({
    sessionId: z.string().min(1).max(200),
    action: z.enum(['list', 'search', 'call']),
    server: z.string().max(31).optional(),
    query: z.string().max(500).optional(),
    name: z.string().max(120).optional(),
    arguments: z.record(z.string(), z.unknown()).optional(),
  }),
  /** The AI's scheduled tasks (workspace/schedule-tool.ts); the Gateway asks the employee and saves. */
  schedule: ScheduleCall,
};
export type HostCall = {
  [M in keyof typeof HostCalls]: { method: M; params: z.infer<(typeof HostCalls)[M]> };
}[keyof typeof HostCalls];
/** Answers a runtime's request for its Workspace; the Manager adds whose Workspace it is. */
export type HostHandler = (method: string, params: unknown) => Promise<unknown>;

export type RuntimeHandle = {
  pid?: number;
  health(timeoutMs?: number): Promise<RuntimeHealth>;
  call<M extends keyof RuntimeCalls>(
    method: M,
    params: RuntimeCalls[M]['params'],
  ): Promise<RuntimeCalls[M]['result']>;
  stop(): Promise<void>;
  /** Called once when the runtime ends for any reason, including stop(). */
  onExit(listener: (code: number | null) => void): void;
  /** Progress events of runs inside this runtime. */
  onEvent?(listener: (event: RuntimeEvent) => void): void;
  /** Answers the runtime's own requests (HostCalls); a driver without it refuses them. */
  serve?(handler: HostHandler): void;
};

/** Docker, Podman or a systemd sandbox can replace the process driver without changing the contract. */
export type RuntimeDriver = {
  start(spec: RuntimeSpec): Promise<RuntimeHandle>;
};

export type WorkspaceErrorCode =
  | 'UNAUTHENTICATED'
  | 'INVALID_ID'
  | 'INVALID_NAME'
  | 'WORKSPACE_NOT_FOUND'
  | 'RUNTIME_CAPACITY'
  | 'RUNTIME_START_FAILED'
  | 'RUNTIME_EXITED'
  | 'RUNTIME_NOT_RUNNING'
  | 'RUNTIME_CALL_FAILED'
  | 'INVALID_INPUT';

export class WorkspaceError extends Error {
  constructor(readonly code: WorkspaceErrorCode) {
    super(code);
    this.name = 'WorkspaceError';
  }
}

export const newWorkspaceId = () => `ws_${randomUUID().replaceAll('-', '')}`;

export function parse<T>(schema: z.ZodType<T>, value: unknown, code: WorkspaceErrorCode): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new WorkspaceError(code);
  return result.data;
}
