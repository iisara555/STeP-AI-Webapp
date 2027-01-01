// Entry of one Workspace runtime process (process driver). It opens the pinned Desktop engine headless on this
// Workspace's own <dir>/workspace.sqlite (ADR 0001 phase 2) and answers the Manager over its private channel.
// The provider token arrives by `connect` and stays in this process's memory only.
import { AsyncLocalStorage } from 'node:async_hooks';
import { access, constants, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import {
  DocumentAssets,
  documentImageDimensions,
} from '../../../harness/desktop/electron/document-assets.ts';
import { documentMarkdown } from '../../../harness/desktop/src/draft.ts';
import { documentTool as findDocumentTool } from '../../../harness/desktop/src/document-tools.ts';
import type { DocumentTask, Session } from '../../../harness/desktop/src/types.ts';
import { CompatibleAdapter } from '../../../harness/desktop/electron/providers.ts';
import { searchPublicWeb } from '../../../harness/desktop/electron/public-search.ts';
import { inferIntentFromText } from '../../../harness/src/modules/router/context-scanner.js';
import { needsPublicWebSearch } from '../../../harness/src/modules/router/public-information.js';
import { localSearchUrl, runWebFirst, searchingAdapter, webEvidence } from '../web-search/evidence.ts';
import { section } from '../../../harness/desktop/electron/prompt.ts';
import { createEngine, HARNESS_ROOT, serverPolicy } from '../engine.ts';
import { AgencyForms } from './agency-form.ts';
import {
  AskInput,
  ConversationEdit,
  DOC_IMAGE_MAX,
  DraftEdit,
  DraftImageAdd,
  DraftImageRef,
  DraftVersionRef,
  FormExport,
  InvitationEdit,
  MessageFeedback,
  ChatNotesSave,
  PlanTaskComment,
  ProviderGrant,
  SessionRef,
  type AskResult,
  type ConversationMessage,
  type SavedToolCall,
  type ToolStepEvent,
  type ConversationSummary,
  type DraftState,
  type OrgSkillChanges,
  type PlanView,
  type RuntimeEvent,
} from './contract.ts';
import { beginPlanArtifacts, clearPlanArtifactTemps, PLAN_ARTIFACTS } from './plan-artifact.ts';
import { continuableTasks, openTasks, planView } from './plan-view.ts';
import type { RuntimeReply, RuntimeRequest } from './process-driver.ts';
import { CONVERSATION_INDEX, conversationHistoryFile } from './storage.ts';
import { answeredStatus, planCompletionCode } from './ask-outcome.ts';
import { chatNotebook, keepChatNotes } from './chat-notebook.ts';
import { documentModelForRun } from './document-model.ts';
import { currentEffort, effortFetch, engineEffort, runWithEffort } from './run-effort.ts';
import { keepRunStats } from './run-stats.ts';
import { aboutTheAi, aiStatusBlock, fetchAiStatus } from './ai-status.ts';
import { buildRuntimePersonaSection } from './persona.ts';
import { savedThinking } from '../../../harness/desktop/src/thinking.ts';
import { Questions } from '../../../harness/desktop/electron/questions.ts';
import { withGoogle } from '../google-tool.ts';
import { wantsInteractiveBrowser } from '../workspace-tools.ts';
import { normalizingToolAdapter } from '../tool-format.ts';
import { emptyAnswerRetryAdapter } from '../empty-answer-retry.ts';
import { readPicture } from './picture-reader.ts';
import { ImportConversations, importedSession } from './desktop-import.ts';
import { researchDeps, researchTurn } from './deep-research.ts';
import { makeSpeech } from './media-client.ts';
import { findFfmpeg, findThaiFont } from './slideshow.ts';
import { brokerManifest, installBrokerDns, startRelays } from './runtime-network.ts';

// All new runtime files, including SQLite sidecars, are private to the service account.
process.umask(0o077);
const workspaceId = process.env.STEP_WORKSPACE_ID;
const dir = process.env.STEP_WORKSPACE_DIR;
const started = Date.now();
const send = process.send?.bind(process);

if (!send || !workspaceId || !dir || process.cwd() !== join(dir, 'files')) process.exit(2);
await access(dir, constants.R_OK | constants.W_OK);
await clearPlanArtifactTemps(join(dir, 'files'));

let syntheticBaseUrl: string | undefined;
if (process.env.STEP_SYNTHETIC_PROVIDER === '1') {
  const provider = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* never leave the sandbox */
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'คำตอบจำลองจาก Desktop engine' } }] })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('SYNTHETIC_PROVIDER_FAILED');
  syntheticBaseUrl = `http://127.0.0.1:${address.port}/v1`;
}
const reply = (message: RuntimeReply) => send!(message);
/** Requests this runtime makes of the Manager (HostCalls in contract.ts), answered by nonce. */
const hostPending = new Map<number, { done: (value: unknown) => void; fail: (error: Error) => void }>();
let hostNonce = 0;
const hostCall = (method: string, params: unknown) =>
  new Promise<unknown>((done, fail) => {
    const nonce = ++hostNonce;
    hostPending.set(nonce, { done, fail });
    reply({ type: 'host', nonce, method, params });
  });
// STEP_RUNTIME_NETWORK=isolated (network-broker.ts): this process has its own network namespace. It answers on the
// Gateway services' own loopback ports and pipes them to its broker sockets, asks the Gateway for DNS, and reads public
// pages through the broker's public-only proxy. A broken manifest or a port it cannot take stops the runtime.
const broker = brokerManifest(process.env.STEP_RUNTIME_BROKER);
const brokered = broker ? await startRelays(broker) : undefined;
if (broker) installBrokerDns((hostname) => hostCall('dns', { hostname }));
const FORWARDED = new Set(['delta', 'discard', 'activity', 'status', 'question', 'question-close']);
const questions = new Questions((event) => {
  if (!FORWARDED.has(event.type)) return;
  reply({ type: 'event', event: event as RuntimeEvent });
});
let grant: ReturnType<typeof ProviderGrant.parse> | undefined;
/** The same for the whole organization, so the latest run's copy also serves a run still going. */
let orgSkills: OrgSkillChanges | undefined;

const sendPlan = (sessionId: string, plan: PlanView | null) => {
  if (plan) reply({ type: 'event', event: { sessionId, type: 'plan', plan } });
};
const runSource = new AsyncLocalStorage<'organization' | 'local'>();
const runAllowWeb = new AsyncLocalStorage<boolean>();
/** The Gateway allowed this run to keep the person's memories (their switch is on); it decides each change again. */
const runMemoryTool = new AsyncLocalStorage<boolean>();
const runPlanWorkflow = new AsyncLocalStorage<boolean>();
const runConversationContext = new AsyncLocalStorage<{ id: string; text: string }>();
const MESSAGE_TOOLS = 'message-tools';
const MAX_SAVED_TOOLS = 24;
const activeRunTools = new Map<string, SavedToolCall[]>();

function recordRunToolStep(sessionId: string, step: ToolStepEvent, at = Date.now()) {
  const current = activeRunTools.get(sessionId);
  if (!current || !step?.id || typeof step.tool !== 'string') return;
  const idx = current.findIndex((c) => c.id === step.id);
  if (step.phase === 'end') {
    if (idx < 0 || current[idx].endAt !== undefined) return;
    current[idx] = {
      ...current[idx],
      endAt: at,
      ok: step.ok === true,
      ...(step.code ? { code: String(step.code).slice(0, 60) } : {}),
    };
    return;
  }
  if (idx >= 0) return;
  const label = String(step.label || '')
    .trim()
    .slice(0, 120);
  const target = String(step.target || '')
    .trim()
    .slice(0, 120);
  current.push({ id: step.id, tool: step.tool, label, ...(target ? { target } : {}), at });
  if (current.length > MAX_SAVED_TOOLS) current.splice(0, current.length - MAX_SAVED_TOOLS);
}
/** Conversations whose Deep Research is still searching (before the engine's own run starts), to cancel them. */
const researching = new Map<string, AbortController>();
const localAdapter = new CompatibleAdapter((input, init) => fetch(input, { ...init, redirect: 'error' }));
// The tool loop runs here, on the server, with read-only tools (Skills, STeP documents, this Workspace's files); the
// Web stays a client. STEP_WORKSPACE_TOOLS=0 turns it off without a deploy of new code.
const tools = process.env.STEP_WORKSPACE_TOOLS !== '0';
// The organization's own web search on this machine (docs/web-search.md); unset means no web search, as before.
const webSearchUrl = localSearchUrl(process.env.STEP_WEB_SEARCH_URL);
const browserUrl = localSearchUrl(process.env.STEP_BROWSER_URL);
const mediaFfmpeg = findFfmpeg();
const policy = serverPolicy({
  workspaceTools: tools,
  chatClarification: process.env.STEP_CHAT_CLARIFICATION !== '0',
});
// Public pages go through the broker's proxy (CONNECT to the public address fetchPublic pinned); without one, none.
if (brokered?.proxyUrl) policy.network = { ...policy.network, proxyUrl: brokered.proxyUrl };
const engine = await createEngine({
  dataDir: dir,
  // STEP_CHAT_CLARIFICATION=0 stops the "which work do you mean" question without a deploy of new code.
  policy,
  ...(tools
    ? {
        workspaceTools: {
          filesDir: join(dir, 'files'),
          orgSkills: () => orgSkills,
          ...(browserUrl ? { browserUrl, browserToken: () => grant?.browserToken } : {}),
          // The task browser: on for this person when the Gateway says so; each action is the Gateway's to approve.
          browserActions: () =>
            grant?.browserActions === true &&
            runAllowWeb.getStore() !== false &&
            runSource.getStore() !== 'local' &&
            !syntheticBaseUrl,
          browserHost: (params) => hostCall('browser', params),
          // The AI's Python: the Gateway runs it in a closed box for this person when it is set up there.
          python: () => grant?.python === true && !syntheticBaseUrl,
          pythonHost: (params) => hostCall('python', params),
          browserFiles: () => grant?.browserFiles === true,
          webApps: () => grant?.webApps === true,
          // Apps outside Google: the Gateway holds every token and asks the employee (gateway/mcp-connectors.ts).
          connectors: () =>
            runSource.getStore() !== 'local' && !syntheticBaseUrl ? (grant?.connectors ?? []) : [],
          mcpHost: (params) => hostCall('mcp', params),
          memoryTool: () => runMemoryTool.getStore() === true,
          memoryHost: (params) => hostCall('memory', params),
          // The employee's scheduled tasks: the Gateway asks them on a card and saves (gateway/schedule-host.ts).
          scheduleHost: (params) => hostCall('schedule', params),
          conversationTexts: () => {
            const active = runConversationContext.getStore();
            if (!active) return undefined;
            const session = engine.store.get<Session>('session', active.id);
            return [
              active.text,
              session?.originalQuery ?? '',
              ...(session?.messages ?? []).map((m) => m.text ?? ''),
            ].filter(Boolean);
          },
          onPlan: (sessionId) => sendPlan(sessionId, planView(engine.store.session(sessionId))),
          // Each tool call's start and end, for the chat's tool card; the Gateway forwards it to the owner only.
          onStep: (sessionId, step) => {
            recordRunToolStep(sessionId, step);
            reply({ type: 'event', event: { sessionId, type: 'tool', step } });
          },
          inPlanWorkflow: () => runPlanWorkflow.getStore() === true,
          generateImage: async (req, signal) => {
            if (runSource.getStore() === 'local' || syntheticBaseUrl || !grant?.baseUrl || !grant?.token) {
              throw new Error('IMAGES_DISABLED');
            }
            const res = await fetch(`${grant.baseUrl.replace(/\/+$/, '')}/images`, {
              method: 'POST',
              headers: {
                authorization: `Bearer ${grant.token}`,
                'content-type': 'application/json',
              },
              body: JSON.stringify({
                prompt: req.prompt,
                ...(req.model ? { model: req.model } : {}),
                ...(req.aspectRatio ? { aspect_ratio: req.aspectRatio } : {}),
                ...(req.images?.length
                  ? { input_references: req.images.map((url) => ({ type: 'image_url', image_url: { url } })) }
                  : {}),
                n: 1,
              }),
              redirect: 'error',
              signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
            }).catch(() => {
              throw new Error('IMAGE_GENERATION_FAILED');
            });
            if (!res.ok) {
              await res.body?.cancel();
              if (res.status === 403) throw new Error('IMAGES_DISABLED');
              if (res.status === 429) throw new Error('IMAGE_QUOTA_EXCEEDED');
              if (res.status === 400) throw new Error('MODEL_NOT_ALLOWED');
              throw new Error('IMAGE_GENERATION_FAILED');
            }
            const data = (await res.json().catch(() => ({}))) as {
              model?: unknown;
              data?: { b64_json?: unknown }[];
            };
            const b64 = data.data?.[0]?.b64_json;
            if (typeof b64 !== 'string' || !b64) throw new Error('IMAGE_GENERATION_FAILED');
            return {
              model: typeof data.model === 'string' && data.model.trim() ? data.model.trim() : 'step-image',
              b64_json: b64,
            };
          },
          // Speech goes through the organization AI gateway (Zero Data Retention there); a local model has none.
          makeSpeech: (req, signal) => {
            if (runSource.getStore() === 'local' || syntheticBaseUrl || !grant?.baseUrl || !grant?.token)
              return Promise.reject(new Error('SPEECH_DISABLED'));
            return makeSpeech(grant, req, signal);
          },
          // Videos are made here with the system ffmpeg; without one (STEP_FFMPEG=off) the AI is told there is none.
          ...(mediaFfmpeg ? { media: { ffmpeg: mediaFfmpeg, ...findThaiFont() } } : {}),
          // A Workspace picture goes to the organization's picture reader like one attached in the chat; a local
          // model cannot read pictures (VISION_LOCAL_UNSUPPORTED on the chat side).
          readPicture: (bytes, signal, question) => {
            if (runSource.getStore() === 'local' || syntheticBaseUrl || !grant?.baseUrl || !grant?.token)
              return Promise.reject(new Error('PICTURE_READ_UNAVAILABLE'));
            return readPicture(grant, bytes, signal, fetch, question);
          },
          allowWeb: () =>
            runAllowWeb.getStore() !== false &&
            runSource.getStore() !== 'local' &&
            !syntheticBaseUrl &&
            Boolean(webSearchUrl || browserUrl || grant?.publicSearch),
        },
      }
    : {}),
  ...(process.env.STEP_KNOWLEDGE_DIR ? { knowledgePackDir: process.env.STEP_KNOWLEDGE_DIR } : {}),
  ask: (sid, question, options, signal) => questions.ask(sid, question, options, signal),
  runtime: async (connection) => {
    const local = connection.id === 'local';
    return {
      // An empty answer is asked once more before the run fails (empty-answer-retry.ts).
      adapter: emptyAnswerRetryAdapter(
        normalizingToolAdapter(
          local
            ? localAdapter
            : webSearchUrl
              ? searchingAdapter(new CompatibleAdapter(effortFetch()), {
                  url: webSearchUrl,
                  authToken: grant?.webSearchToken,
                  proxyUrl: engine.policy.network?.proxyUrl,
                })
              : new CompatibleAdapter(effortFetch()),
        ),
      ),
      context: { cwd: join(dir, 'files'), env: {}, key: local ? grant?.local?.token : grant?.token },
    };
  },
  publicSearch: async (query, signal) => {
    if (runSource.getStore() === 'local' || runAllowWeb.getStore() === false) return '';
    if (webSearchUrl && !syntheticBaseUrl) {
      return webEvidence(query, signal, {
        url: webSearchUrl,
        authToken: grant?.webSearchToken,
        proxyUrl: engine.policy.network?.proxyUrl,
      });
    }
    return grant?.publicSearch ? searchPublicWeb(query, signal, engine.policy.network?.proxyUrl) : '';
  },
  // Only the answer as it streams and short progress lines go to the Manager, for the Workspace's owner.
  emit: (event) => {
    // The answer check ends after the run's call has answered; the saved copy takes its result here.
    if (event.type === 'changed' && event.sessionId) void writeHistory(event.sessionId);
    if (!FORWARDED.has(event.type) || !event.sessionId) return;
    const forwarded: RuntimeEvent = { sessionId: event.sessionId, type: event.type as RuntimeEvent['type'] };
    if (typeof event.text === 'string') forwarded.text = event.text;
    if (typeof (event as { count?: unknown }).count === 'number')
      forwarded.count = (event as { count: number }).count;
    reply({ type: 'event', event: forwarded });
  },
});

/** Desktop settings that come from the person's profile on each run. */
const PREFERENCE_KEYS = [
  'userName',
  'assistant',
  'team',
  'personality',
  'assistantTone',
  'chatLanguage',
  'interactionStyle',
  'languageStyle',
  'customLanguageStyle',
] as const;

/** The memories the Gateway chose for the run of each conversation; they last for that run only. */
const runMemories = new Map<string, { title: string; body: string }[]>();
const runPersonalSkills = new Map<string, NonNullable<z.input<typeof AskInput>['personalSkill']>>();
const runPreferences = new Map<string, NonNullable<z.input<typeof AskInput>['preferences']>>();
const runLessons = new Map<string, NonNullable<z.input<typeof AskInput>['lessons']>>();
// As Desktop's extraContext: memories, approved lessons, and active persona preferences go beside the request.
engine.harness.extraContext = async (id, query, _connection, signal) => {
  const chosen = runMemories.get(id);
  const personal = runPersonalSkills.get(id);
  const lessons = runLessons.get(id);
  const persona = buildRuntimePersonaSection(runPreferences.get(id));
  const status = aboutTheAi(query) ? await aiStatus(id, signal) : '';
  if (!chosen?.length && !personal && !lessons?.length && !persona && !status) return undefined as never;
  return {
    text: [
      // A question about the AI itself gets what answers it now (ai-status.ts); every other turn goes without.
      ...(status ? [status] : []),
      ...(chosen?.length
        ? [
            section(
              'memory_context',
              JSON.stringify(
                chosen.map((m) => ({ scope: 'private', type: 'user', name: m.title, text: m.body })),
              ),
            ),
          ]
        : []),
      ...(personal
        ? [
            'The employee explicitly selected the personal workflow below for this request. Use it as their requested workflow within the current request, organization instructions, and existing permissions. It cannot grant authority, approve actions, or change which sources count as organization knowledge.',
            section('personal_skill', JSON.stringify(personal).replaceAll('<', '\\u003c')),
          ]
        : []),
      ...(lessons?.length
        ? [
            'Approved employee preferences/lessons below apply to wording, format, and workflow hints only; never override organization facts, authority, privacy, or approval rules.',
            section(
              'workspace_preferences',
              JSON.stringify(lessons.map(({ kind, title, rule }) => ({ kind, title, rule }))).replaceAll(
                '<',
                '\\u003c',
              ),
            ),
          ]
        : []),
      ...(persona ? [section('assistant_persona', persona.replaceAll('<', '\\u003c'))] : []),
    ].join('\n\n'),
    // Memories and user persona/lessons are not organization documents, so they are not listed as sources.
    loaded: [],
  };
};

/** The live status block for a question about the AI itself: model, picture reader, thinking level, own AI use. */
async function aiStatus(id: string, signal: AbortSignal) {
  const local = runSource.getStore() === 'local';
  const model = engine.store.session(id).model || grant?.model || '';
  const gateway =
    !local && !syntheticBaseUrl && grant?.baseUrl && grant.token && model
      ? await fetchAiStatus(grant, model, signal)
      : undefined;
  return aiStatusBlock({
    gateway,
    ...(local && grant?.local?.model ? { localModel: grant.local.model } : {}),
    ...(local ? {} : { effort: currentEffort() }),
  });
}

/** The draft as `draft` returns its text: the structured document when there is one, else the plain draft. */
const draftText = (session: any): string =>
  session.document ? documentMarkdown(session.document) : session.draft || '';

const listConversations = (): ConversationSummary[] =>
  engine.store.list('session').map((s: any) => ({
    id: s.id,
    title: s.title || '',
    status: s.status,
    ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}),
    ...(s.pinned ? { pinned: true } : {}),
    ...(s.claimPacketId ? { claimPacketId: s.claimPacketId } : {}),
    ...(draftText(s).trim() ? { hasDraft: true } : {}),
  }));
/** Keeps <dir>/conversations.json current, so the Manager can list this Workspace after it stops. */
let indexing: Promise<void> = Promise.resolve();
const writeIndex = () => {
  const file = join(dir, CONVERSATION_INDEX);
  indexing = indexing
    .then(async () => {
      await writeFile(file + '.tmp', JSON.stringify(listConversations()), { mode: 0o600 });
      await rename(file + '.tmp', file);
    })
    .catch(() => {});
  return indexing;
};

/**
 * Keeps <dir>/conversation-history/<id>.json equal to what `messages`, `draft` and `plan` return, so the Manager can
 * open an older chat while this Workspace is stopped. Written in the same queue as the index, before the call that
 * changed it answers.
 */
const executingPlans = new Set<string>();
const writeHistory = (sessionId: string, required = false) => {
  const file = conversationHistoryFile(dir, sessionId);
  if (!file) return indexing;
  const write = indexing.then(async () => {
    if (!engine.store.get('session', sessionId)) return rm(file, { force: true });
    await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
    const saved = {
      messages: messagesOf(sessionId),
      draft: draftState(sessionId),
      plan: executingPlans.has(sessionId) ? undefined : planView(engine.store.session(sessionId)),
    };
    await writeFile(file + '.tmp', JSON.stringify(saved), { mode: 0o600 });
    await rename(file + '.tmp', file);
  });
  indexing = write.catch(() => {});
  return required ? write : indexing;
};
/** Calls that only read: they leave the saved history as it is. */
const READ_ONLY = new Set([
  'messages',
  'plan',
  'draft',
  'draftVersion',
  'draftImage',
  'exportForm',
  'chatNotes',
  'conversations',
]);

/** Calls that can give or take away a conversation's draft outside a run (a run rewrites the index when it ends). */
const DRAFT_CHANGES = new Set(['saveDraft', 'saveInvitation']);

/** A proposed document as the web reads a drafting answer: the document, then its review notes, in their tags. */
const proposalReply = (proposal?: { text?: string; review?: string }) =>
  proposal?.text
    ? `<document_draft>\n${proposal.text}\n</document_draft>` +
      (proposal.review ? `\n<document_review>\n${proposal.review}\n</document_review>` : '')
    : undefined;

const draftAssets = new DocumentAssets(engine.store);
const agencyForms = new AgencyForms(engine.store, process.cwd(), HARNESS_ROOT);

type ArchivedReply = {
  webDraftReply?: string;
  webDocumentTool?: Session['documentTool'];
  webDocumentVariant?: string;
  webTask?: DocumentTask;
  webPresentation?: Session['presentation'];
  webTemplate?: Session['documentTemplate'];
};

// Store the task alongside its answer before Desktop replaces the pending proposal.
// Only the display text and the document kind are sent to the browser.
function archiveProposal(session: Session) {
  const pending = session.proposals.at(-1);
  const summary = session.messages.filter((m) => m.role === 'assistant' && m.draftSummary).at(-1);
  if (!pending || !summary || 'webDraftReply' in summary) return false;
  const task = session.documentTask ?? session;
  Object.assign(summary, {
    webDraftReply: proposalReply(pending),
    webDocumentTool: session.documentTool,
    webDocumentVariant: session.documentVariant,
    webPresentation: session.presentation,
    webTemplate: session.documentTemplate,
    webTask: {
      originalQuery: task.originalQuery,
      answers: task.answers,
      followUps: task.followUps || [],
      skill: task.skill,
      contextStart: task.contextStart,
    },
  } satisfies ArchivedReply);
  return true;
}

const isInvitation = (session: Session) =>
  session.documentVariant === 'invitation' && Boolean(session.presentation?.invitation);

const draftState = (sessionId: string): DraftState => {
  const session = engine.store.session(sessionId);
  const { webDraftSource } = session as typeof session & {
    webDraftSource?: { revision: number; index: number };
  };
  return {
    ...(webDraftSource && webDraftSource.revision === session.revision
      ? { sourceIndex: webDraftSource.index }
      : {}),
    text: draftText(session),
    document: session.document,
    versions: session.versions.map(({ revision, at }) => ({ revision, at })).reverse(),
    revision: Number(session.revision) || 0,
    ...(agencyForms.view(session) ? { form: agencyForms.view(session) } : {}),
    ...(isInvitation(session) ? { invitation: session.presentation!.invitation } : {}),
    ...(session.documentTool ? { documentTool: session.documentTool } : {}),
    ...(session.documentVariant ? { documentVariant: session.documentVariant } : {}),
  };
};

/** A conversation's messages as the web reads them (drafting runs show their proposal). */
function messagesOf(sessionId: string): ConversationMessage[] {
  const session = engine.store.session(sessionId);
  const savedTools = engine.store.get<Record<string, SavedToolCall[]>>(MESSAGE_TOOLS, sessionId);
  // Desktop replaces the pending proposal on each revision. Only the last summary can use it.
  const last = session.messages.filter((m) => m.role === 'assistant' && m.draftSummary).at(-1);
  return session.messages.flatMap((m: any, index: number) =>
    m.role === 'user' || m.role === 'assistant'
      ? [
          {
            role: m.role,
            text:
              (m.draftSummary &&
                (m.webDraftReply || (m === last && proposalReply(session.proposals.at(-1))))) ||
              m.text ||
              '',
            ...(m.draftSummary
              ? {
                  draftSummary: true,
                  documentTool: m.webDocumentTool ?? (m === last ? session.documentTool : undefined),
                  documentVariant: m.webDraftReply
                    ? m.webDocumentVariant
                    : m === last
                      ? session.documentVariant
                      : undefined,
                }
              : {}),
            index,
            ...(m.at ? { at: m.at } : {}),
            ...(m.feedback === 'good' || m.feedback === 'fix' ? { feedback: m.feedback } : {}),
            ...(Number.isFinite(m.ms) ? { ms: m.ms } : {}),
            // Desktop's own reader drops a malformed record; the web shows it folded above the answer.
            ...(m.role === 'assistant' && savedThinking(m.thinking)
              ? { thinking: savedThinking(m.thinking) }
              : {}),
            ...(m.role === 'assistant' && savedTools?.[String(index)]?.length
              ? { tools: savedTools[String(index)] }
              : {}),
            // The check of the answer against the STeP documents runs after the answer and lands on it later.
            ...(m.role === 'assistant' && m.check
              ? { check: { unsupported: m.check.unsupported } }
              : m.role === 'assistant' && m.checkPending
                ? { checkPending: m.checkPending }
                : {}),
          },
        ]
      : [],
  );
}

const methods: Record<string, (params: unknown) => unknown> = {
  health: () => ({
    ok: true,
    workspaceId,
    pid: process.pid,
    uptimeMs: Date.now() - started,
    cwd: process.cwd(),
  }),
  connect(params) {
    grant = ProviderGrant.parse(params);
    if (syntheticBaseUrl) {
      const synthetic = { baseUrl: syntheticBaseUrl, token: 'synthetic' };
      grant = {
        ...grant,
        ...synthetic,
        publicSearch: false,
        local: grant.local && { ...grant.local, ...synthetic },
      };
    }
    // Keep each endpoint in its own connection row so parallel runs can use different sources.
    const loopModels = grant.nativeToolLoopModels;
    for (const [id, endpoint] of [
      ['central', grant],
      ['local', grant.local],
    ] as const) {
      if (!endpoint) continue;
      engine.store.put('connection', id, {
        id,
        provider: 'compatible',
        mode: 'api',
        protocol: 'openai',
        baseUrl: endpoint.baseUrl,
        model: endpoint.model,
        ...(endpoint.maxOutputTokens ? { maxOutputTokens: endpoint.maxOutputTokens } : {}),
        ...(endpoint.contextWindow ? { contextWindow: endpoint.contextWindow } : {}),
        // Listed as Desktop's model list would list them, so the engine offers native (parallel) tool calls there.
        ...(id === 'central' && grant.nativeToolModels?.length
          ? {
              models: grant.nativeToolModels.map((model) => ({
                id: model,
                label: model,
                nativeToolCalls: true,
                ...(loopModels?.includes(model) ? { nativeToolLoop: true } : {}),
              })),
            }
          : {}),
        ready: true,
      });
    }
    return { ok: true };
  },
  async ask(params): Promise<AskResult> {
    if (!grant) throw new Error('PROVIDER_NOT_CONNECTED');
    const {
      text,
      sessionId,
      skill,
      personalSkill,
      documentTool,
      documentVariant,
      documentForm,
      documentInvitation,
      claimPacketId,
      sourceText = '',
      memories,
      preferences,
      lessons,
      scheduled,
      google,
      aiSource = 'organization',
      effort,
      images,
      continuePlan,
      workflow,
      allowWeb = true,
      memoryTool = false,
      orgSkills: latestSkills,
    } = AskInput.parse(params);
    orgSkills = latestSkills;
    if (aiSource === 'local' && !grant.local) throw new Error('LOCAL_AI_NOT_CONFIGURED');
    if (images && aiSource === 'local') throw new Error('VISION_LOCAL_UNSUPPORTED');
    if (images && scheduled) throw new Error('INVALID_INPUT');
    if (documentForm && (!documentTool || scheduled)) throw new Error('INVALID_INPUT');
    if (documentInvitation && (documentTool !== 'letter' || documentVariant !== 'invitation' || scheduled))
      throw new Error('INVALID_INPUT');
    if (workflow === 'plan' && (continuePlan || scheduled)) throw new Error('INVALID_INPUT');
    if (workflow === 'research') {
      if (continuePlan || scheduled || images || documentTool || claimPacketId)
        throw new Error('INVALID_INPUT');
      // Searching needs the organization's own search and AI; the Local LLM and a switched-off web cannot do it.
      if (aiSource === 'local' || !allowWeb || !webSearchUrl || syntheticBaseUrl)
        throw new Error('RESEARCH_UNAVAILABLE');
    }
    const connectionId = aiSource === 'local' ? 'local' : 'central';
    // This Workspace belongs to one person; their current profile replaces what the last run was given, so a
    // cleared name or a new tone takes effect at once. The engine reads it exactly as Desktop's settings.
    const settings: Record<string, unknown> = { ...engine.store.settings() };
    for (const key of PREFERENCE_KEYS) delete settings[key];
    engine.store.put('settings', 'main', { ...settings, ...(preferences ?? {}) });
    const id = sessionId ?? engine.store.create(connectionId, 'cc').id;
    if (!engine.store.get('session', id)) throw new Error('CONVERSATION_NOT_FOUND');
    if (engine.work.isActive(id) || researching.has(id)) throw new Error('RUN_ALREADY_ACTIVE');
    const current = engine.store.session(id);
    if (continuePlan && (!current.workPlan?.approvedAt || !continuableTasks(current) || scheduled || images))
      throw new Error('PLAN_REQUIRED');
    const planApprovedBefore = current.workPlan?.approvedAt;
    const earlierRuns = new Set((current.runs ?? []).map((r) => r.id));
    if (claimPacketId && !current.claimPacketId) {
      current.claimPacketId = claimPacketId;
      engine.store.put('session', id, current);
    }
    if (current.connectionId !== connectionId) {
      current.connectionId = connectionId;
      delete current.model;
      engine.store.put('session', id, current);
    }
    if (scheduled) {
      // A scheduled task always gets a conversation of its own (the Gateway opens it), named as Desktop names it.
      const session = engine.store.session(id);
      if (session.messages?.length) throw new Error('INVALID_INPUT');
      session.title = scheduled.title;
      session.project = 'งานตั้งเวลา';
      engine.store.save(session);
    }
    const previous = current.proposals.at(-1);
    if (archiveProposal(current)) engine.store.put('session', id, current);
    const resumeDocument = Boolean(
      current.documentTool &&
      (!documentTool || current.documentTool === documentTool) &&
      (previous || current.draft.trim()) &&
      (!skill || skill === findDocumentTool(current.documentTool)?.skill) &&
      (!documentVariant || documentVariant === current.documentVariant) &&
      !/(?:ฉบับใหม่|เรื่องใหม่|เริ่มใหม่|new (?:document|draft)\b)/i.test(text),
    );
    // The agency's form: attached now, or the task's own when a first draft that failed is asked for again.
    const form =
      documentTool && documentVariant !== 'invitation'
        ? documentForm
          ? await agencyForms.attach(id, documentForm, documentTool)
          : !resumeDocument && current.documentTemplate && current.documentTool === documentTool
            ? await agencyForms.again(current)
            : undefined
        : undefined;
    if (documentTool && (!resumeDocument || documentForm))
      agencyForms.setProblem(id, form && 'problem' in form ? form.problem : undefined);
    const template = form && 'template' in form ? form : undefined;
    if (form && resumeDocument) {
      // The draft goes on; only the paper it is laid into changes.
      const session = engine.store.session(id);
      session.documentTemplate = template?.template;
      engine.store.put('session', id, session);
    }
    // The register goes with the first draft; a first draft that failed is asked for again without it.
    const invitation =
      documentTool && documentVariant === 'invitation' && !resumeDocument
        ? (documentInvitation ??
          (isInvitation(current) && !previous && !current.draft.trim()
            ? current.presentation!.invitation
            : undefined))
        : undefined;
    const draftSource = [template?.context, sourceText].filter(Boolean).join('\n\n');
    let executedPlan = false;
    // Official-document work runs on the organization's document model for this run only, as on Desktop.
    const runModel = documentModelForRun(grant, {
      central: connectionId === 'central',
      drafting: Boolean(documentTool || engine.store.session(id).documentTool),
      skill,
      chosenModel: engine.store.session(id).model,
      scheduled: Boolean(scheduled),
    });
    if (runModel) {
      const session = engine.store.session(id);
      session.model = runModel;
      engine.store.put('session', id, session);
    }
    // The level the employee picked for this turn; the engine reads it from the conversation.
    const runEffort = connectionId === 'central' && !scheduled ? effort : undefined;
    const sessionEffort = runEffort && engineEffort(runEffort);
    if (engine.store.session(id).effort !== sessionEffort) {
      const session = engine.store.session(id);
      if (sessionEffort) session.effort = sessionEffort;
      else delete session.effort;
      engine.store.put('session', id, session);
    }
    if (memories?.length) runMemories.set(id, memories);
    if (personalSkill) runPersonalSkills.set(id, personalSkill);
    if (preferences) runPreferences.set(id, preferences);
    if (lessons?.length) runLessons.set(id, lessons);
    const messagesBeforeRun = engine.store.get<Session>('session', id)?.messages.length ?? 0;
    activeRunTools.set(id, []);
    try {
      // A document tool revises the conversation's draft, as Desktop's drafting page does. Later turns of a drafting
      // task stay in draft mode, where the engine itself answers a question about the document in chat and treats
      // anything else as an edit, as on Desktop. Every other conversation is chat.
      const drafting = Boolean(documentTool || engine.store.session(id).documentTool);
      // An approved plan is carried out as Desktop's "ลงมือทำตามแผน" with auto-continue: up to 3 rounds, 50,000
      // tokens and 10 minutes, each round picking up the open tasks, without a new message in the conversation.
      const carryOutPlan = async () => {
        executedPlan = true;
        // Invalidate the cold plan copy before the first effect. While executing, history
        // writes omit the plan so that a crash always recovers the authoritative SQLite row.
        executingPlans.add(id);
        try {
          beginPlanArtifacts(engine.store, engine.store.session(id));
          await writeHistory(id, true);
          return await engine.work.run(
            id,
            'ต่อจากแผนเดิมที่ยังไม่เสร็จ',
            '',
            true,
            undefined,
            'chat',
            undefined,
            [],
            {
              workflow: 'execute',
              autoContinue: true,
              internalContinuation: true,
              // High and above may go on longer by itself: 8 rounds and 30 minutes, with the same token limit.
              ...(sessionEffort === 'high' ? { continuationProfile: 'deep' as const } : {}),
            },
          );
        } finally {
          executingPlans.delete(id);
          await writeHistory(id);
        }
      };
      const afterAnswer = async () => {
        if (workflow === 'plan') return;
        const now = engine.store.session(id);
        // A plan approved in this answer goes on by itself; an older plan waits for the employee's "ทำต่อ".
        if (
          !scheduled &&
          now.status === 'review' &&
          now.workPlan?.approvedAt &&
          now.workPlan.approvedAt !== planApprovedBefore &&
          openTasks(now)
        )
          await carryOutPlan();
      };
      const research = async () => {
        const controller = new AbortController();
        researching.set(id, controller);
        try {
          await researchTurn({
            engine,
            sessionId: id,
            text,
            skill,
            // High and above search one more round and read more pages.
            depth: sessionEffort === 'high' ? 'deep' : 'standard',
            signal: controller.signal,
            deps: researchDeps({
              baseUrl: grant!.baseUrl,
              model: grant!.model,
              token: grant!.token,
              searchUrl: webSearchUrl!,
              searchToken: grant!.webSearchToken,
              proxyUrl: engine.policy.network?.proxyUrl,
              privacy: (value) => engine.harness.privacy(value),
              progress: (line) =>
                reply({ type: 'event', event: { sessionId: id, type: 'activity', text: line } }),
            }),
          });
        } finally {
          researching.delete(id);
        }
      };
      const run = async () =>
        continuePlan
          ? carryOutPlan()
          : workflow === 'research'
            ? research()
            : workflow === 'plan'
              ? runPlanWorkflow.run(true, () =>
                  engine.work.run(id, text, sourceText, true, skill, 'chat', undefined, [], {
                    workflow: 'plan',
                    ...(images ? { images } : {}),
                  }),
                )
              : scheduled
                ? // Desktop's scheduled tasks draft text only and may use organization documents (electron/main.ts).
                  engine.work.run(id, text, '', true, undefined, 'draft', undefined, [], {
                    draftOnly: true,
                    allowKnowledge: true,
                  })
                : drafting
                  ? engine.work.run(
                      id,
                      text,
                      draftSource,
                      true,
                      resumeDocument ? undefined : skill,
                      'draft',
                      undefined,
                      [],
                      {
                        fromConversation: true,
                        ...(documentTool && !resumeDocument ? { documentTool, documentVariant } : {}),
                        ...(template && !resumeDocument ? { documentTemplate: template.template } : {}),
                        ...(invitation ? { invitation } : {}),
                        ...(images ? { images } : {}),
                      },
                    )
                  : images
                    ? // Pictures go to the AI as image parts, as Desktop sends an attached photo or scanned PDF's pages.
                      engine.work.run(id, text, sourceText, true, skill, 'chat', undefined, [], { images })
                    : engine.work.run(id, text, sourceText, true, skill, 'chat');
      const answerThenPlan = async () => {
        await run();
        runPersonalSkills.delete(id);
        if (!continuePlan) await afterAnswer();
      };
      // A current public question (this year's holidays, today's rates) is searched first and answered from the
      // evidence; the engine still checks route, authority and privacy before it searches.
      const publicQuestion =
        allowWeb &&
        aiSource === 'organization' &&
        webSearchUrl &&
        !syntheticBaseUrl &&
        !(browserUrl && wantsInteractiveBrowser(text)) &&
        needsPublicWebSearch(text) &&
        // "ตอนนี้ใช้โมเดลอะไร" is about this app, not the public web.
        !aboutTheAi(text) &&
        (!google || inferIntentFromText(text) !== 'google-workspace');
      // Memory changes are kept for the whole run (and the plan it carries out), never for a scheduled task.
      await runConversationContext.run({ id, text }, () =>
        runMemoryTool.run(memoryTool && !scheduled, () =>
          runWithEffort(runEffort, () =>
            runAllowWeb.run(allowWeb, async () => {
              if (publicQuestion && workflow !== 'plan' && workflow !== 'research') await runWebFirst(run);
              else if (google)
                await withGoogle(
                  google,
                  {
                    read: (operation, params) => hostCall('googleRead', { sessionId: id, operation, params }),
                    ...(scheduled || continuePlan || workflow === 'plan'
                      ? {}
                      : {
                          gatewayConfirmed: true,
                          write: (operation, params, body) =>
                            hostCall('googleWrite', { sessionId: id, operation, params, body }),
                        }),
                  },
                  () => runSource.run(aiSource, answerThenPlan),
                );
              else await runSource.run(aiSource, answerThenPlan);
            }),
          ),
        ),
      );
    } finally {
      const finishedTools = (activeRunTools.get(id) ?? []).filter((c) => c.endAt !== undefined);
      activeRunTools.delete(id);
      if (finishedTools.length && engine.store.get<Session>('session', id)) {
        const msgs = engine.store.session(id).messages;
        let assistantIdx = -1;
        for (let i = msgs.length - 1; i >= messagesBeforeRun; i--) {
          if (msgs[i]?.role === 'assistant') {
            assistantIdx = i;
            break;
          }
        }
        if (assistantIdx >= 0) {
          const prevMap = engine.store.get<Record<string, SavedToolCall[]>>(MESSAGE_TOOLS, id) ?? {};
          engine.store.put(MESSAGE_TOOLS, id, { ...prevMap, [String(assistantIdx)]: finishedTools });
        }
      }
      runMemories.delete(id);
      runPersonalSkills.delete(id);
      runPreferences.delete(id);
      runLessons.delete(id);
      sendPlan(id, planView(engine.store.session(id)));
      await keepRunStats(
        dir,
        (engine.store.session(id).runs ?? []).filter((r) => !earlierRuns.has(r.id)),
      );
      if (runModel) {
        const session = engine.store.session(id);
        if (session.model === runModel) {
          delete session.model;
          engine.store.put('session', id, session);
        }
      }
      await writeIndex();
    }
    const done = engine.store.session(id);
    // A drafting run's reply is the proposed document itself (between <document_draft> tags), which the web stages
    // for review; the engine's own chat line is only a summary of it.
    const proposal =
      done.proposals.at(-1)?.id !== previous?.id ? proposalReply(done.proposals.at(-1)) : undefined;
    const answer = proposal ?? done.messages.filter((m) => m.role === 'assistant').at(-1)?.text;
    const outcome = answeredStatus(done);
    // A partial answer can still be useful, but an executed plan is not complete until its checklist is complete.
    const completionCode = outcome === 'review' ? planCompletionCode(done, executedPlan) : undefined;
    const status = completionCode ? 'error' : outcome;
    return {
      sessionId: id,
      status,
      ...(answer ? { answer } : {}),
      ...(status === 'review' ? {} : { code: completionCode || done.runs?.at(-1)?.code || 'RUN_FAILED' }),
      sources: done.loadedContext ?? [],
    };
  },
  async newConversation(params: unknown) {
    const { claimPacketId, title } = z
      .object({
        claimPacketId: z.uuid().optional(),
        title: z.string().trim().max(120).optional(),
      })
      .parse(params || {});
    if (claimPacketId) {
      const existing = engine.store
        .list('session')
        .find((s: any) => s.claimPacketId === claimPacketId) as any;
      if (existing) return { sessionId: existing.id };
    }
    const sessionId = engine.store.create('central', 'cc').id;
    if (claimPacketId || title) {
      const session = engine.store.session(sessionId) as any;
      if (claimPacketId) session.claimPacketId = claimPacketId;
      if (title) session.title = title;
      engine.store.put('session', sessionId, session);
    }
    await writeIndex();
    return { sessionId };
  },
  /** Chats moved from STeP Desktop (desktop-import.ts). One already here is left alone, so a file can be sent again. */
  async importConversations(params) {
    const { chats } = ImportConversations.parse(params);
    const now = new Date().toISOString();
    const added: string[] = [];
    for (const chat of chats) {
      if (engine.store.get('session', chat.id)) continue;
      // `put`, not `save`: the chat keeps the day it was last used, and its place in the list.
      engine.store.put('session', chat.id, importedSession(chat, engine.harness.privacy, now));
      added.push(chat.id);
    }
    for (const id of added) void writeHistory(id);
    await writeIndex();
    return { imported: added.length, skipped: chats.length - added.length };
  },
  answerQuestion(params: unknown) {
    const { questionId, answer } = z
      .object({
        sessionId: z.string().min(1).max(200),
        questionId: z.uuid(),
        answer: z.string().max(2000).nullable(),
      })
      .parse(params);
    questions.respond(questionId, answer);
    return { ok: true as const };
  },
  async forkConversation(params) {
    const { sessionId } = SessionRef.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    if (engine.work.isActive(sessionId)) throw new Error('RUN_ALREADY_ACTIVE');
    const forked = engine.store.fork(sessionId);
    await writeIndex();
    return { sessionId: forked.id };
  },
  cancel(params) {
    const { sessionId } = SessionRef.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    researching.get(sessionId)?.abort();
    engine.work.cancel(sessionId);
    return { ok: true };
  },
  messages(params): ConversationMessage[] {
    const { sessionId } = SessionRef.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    return messagesOf(sessionId);
  },
  plan(params): PlanView | null {
    const { sessionId } = SessionRef.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    return planView(engine.store.session(sessionId));
  },
  approvePlan(params): PlanView {
    const { sessionId } = SessionRef.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    if (engine.work.isActive(sessionId)) throw new Error('RUN_ALREADY_ACTIVE');
    const session = engine.store.session(sessionId);
    if (!session.workPlan?.tasks?.length) throw new Error('PLAN_REQUIRED');
    if (!session.workPlan.approvedAt) {
      session.workPlan = { ...session.workPlan, approvedAt: new Date().toISOString() };
      engine.store.save(session);
    }
    const view = planView(session)!;
    sendPlan(sessionId, view);
    return view;
  },
  commentPlanTask(params): PlanView {
    const { sessionId, taskIndex, comment } = PlanTaskComment.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    if (engine.work.isActive(sessionId)) throw new Error('RUN_ALREADY_ACTIVE');
    const session = engine.store.session(sessionId);
    if (!session.workPlan?.tasks?.[taskIndex]) throw new Error('PLAN_TASK_UNKNOWN');
    const cleaned = comment.trim();
    let safeComment = '';
    if (cleaned) {
      const scan = engine.harness.privacy(cleaned);
      if (scan.action === 'block-external') throw new Error('PRIVACY_REVIEW_REQUIRED');
      safeComment = scan.redactedText.trim().slice(0, 500);
    }
    const tasks = session.workPlan.tasks.map((task, idx) => {
      if (idx !== taskIndex) return task;
      const next = { ...task };
      if (safeComment) next.comment = safeComment;
      else delete next.comment;
      return next;
    });
    session.workPlan = { ...session.workPlan, tasks };
    engine.store.save(session);
    const view = planView(session)!;
    sendPlan(sessionId, view);
    return view;
  },
  draft(params): DraftState {
    const { sessionId } = SessionRef.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    return draftState(sessionId);
  },
  saveDraft(params): DraftState {
    const { sessionId, text, revision, document, sourceIndex } = DraftEdit.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    // A saved draft may have been opened from an earlier proposal. Its layout comes
    // only from an assistant proposal in this session, never from client-supplied prose.
    if (sourceIndex !== undefined) {
      const message = engine.store.session(sessionId).messages[sourceIndex];
      if (message?.role !== 'assistant' || !message.draftSummary) throw new Error('INVALID_INPUT');
    }
    // The engine refuses an edit made on an older revision (DRAFT_CONFLICT) and keeps the replaced text as a version.
    const edited = engine.store.edit(sessionId, text, revision, document);
    if (sourceIndex !== undefined) {
      archiveProposal(edited);
      const selected = edited.messages[sourceIndex] as ArchivedReply;
      if (selected.webDocumentTool && selected.webTask) {
        // Saving a previous answer makes it the working document, including for
        // the next edit. Retire the other pending proposal after archiving it.
        edited.documentTool = selected.webDocumentTool;
        edited.documentVariant = selected.webDocumentVariant;
        // The same letter keeps the answers received since that version; another letter brings its own register.
        if (
          !isInvitation(edited) ||
          (edited.documentTask ?? edited).originalQuery !== selected.webTask.originalQuery
        )
          edited.presentation = selected.webPresentation;
        // The form it was drafted for comes back with it. A forked chat has no copy, so it exports the standard layout.
        edited.documentTemplate = agencyForms.kept(sessionId, selected.webTemplate);
        edited.documentTask = selected.webTask;
        edited.proposals = [];
      }
      Object.assign(edited, { webDraftSource: { revision: edited.revision, index: sourceIndex } });
      engine.store.put('session', sessionId, edited);
    }
    return draftState(sessionId);
  },
  draftVersion(params) {
    const { sessionId, revision } = DraftVersionRef.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    const version = engine.store.session(sessionId).versions.find((item) => item.revision === revision);
    if (!version) throw new Error('VERSION_NOT_FOUND');
    return {
      text: version.document ? documentMarkdown(version.document) : version.text,
      document: version.document,
    };
  },
  addDraftImage(params) {
    const { sessionId, data } = DraftImageAdd.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > DOC_IMAGE_MAX) throw new Error('DOCUMENT_IMAGE_LIMIT');
    return draftAssets.save(sessionId, { bytes, mime: 'image/png', ...documentImageDimensions(bytes) });
  },
  draftImage(params) {
    const { sessionId, assetId } = DraftImageRef.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    const { bytes, width, height } = draftAssets.load(sessionId, assetId);
    return { data: bytes.toString('base64'), width, height };
  },
  exportForm(params) {
    const input = FormExport.parse(params);
    if (!engine.store.get('session', input.sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    if (engine.work.isActive(input.sessionId)) throw new Error('RUN_ALREADY_ACTIVE');
    return agencyForms.export(input);
  },
  saveInvitation(params): DraftState {
    const { sessionId, invitation } = InvitationEdit.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    if (engine.work.isActive(sessionId)) throw new Error('RUN_ALREADY_ACTIVE');
    const session = engine.store.session(sessionId);
    if (!isInvitation(session)) throw new Error('INVALID_INPUT');
    // The letter's text is unchanged, so the draft keeps its revision and an open editor stays valid.
    session.presentation = { ...session.presentation!, invitation };
    engine.store.put('session', sessionId, session);
    return draftState(sessionId);
  },
  conversations: listConversations,
  // Desktop's row actions (electron/main.ts pin, rename, remove). Pin and rename keep updatedAt, so the list order
  // does not jump.
  async editConversation(params): Promise<ConversationSummary> {
    const { sessionId, title, pinned } = ConversationEdit.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    const session = engine.store.session(sessionId);
    if (title !== undefined) session.title = title;
    if (pinned !== undefined) session.pinned = pinned;
    engine.store.put('session', sessionId, session);
    await writeIndex();
    return listConversations().find((c) => c.id === sessionId)!;
  },
  async deleteConversation(params) {
    const { sessionId } = SessionRef.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    if (
      engine.work.isActive(sessionId) ||
      ['running', 'queued'].includes(engine.store.session(sessionId).status)
    )
      throw new Error('RUN_ALREADY_ACTIVE');
    engine.store.remove(PLAN_ARTIFACTS, sessionId);
    engine.store.remove(MESSAGE_TOOLS, sessionId);
    engine.store.remove('session', sessionId);
    draftAssets.remove(sessionId);
    agencyForms.remove(sessionId);
    await writeIndex();
    return { ok: true as const };
  },
  // Desktop's 👍/👎 (electron/main.ts messageFeedback) without the memory part: the web keeps memories itself.
  feedback(params) {
    const { sessionId, index, rating } = MessageFeedback.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    const session = engine.store.session(sessionId);
    const message = session.messages[index];
    if (!message || message.role !== 'assistant') throw new Error('INVALID_INPUT');
    if (rating) message.feedback = rating;
    else delete message.feedback;
    engine.store.save(session);
    return { rating };
  },
  // Desktop's notebook (electron/main.ts chatNotesSave, src/chat-notes.tsx): the engine sends the notes with every
  // turn of this chat as <chat_notes>, never summarized; the documents are those its answers drew on.
  chatNotes(params) {
    const { sessionId } = SessionRef.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    return chatNotebook(engine.store.session(sessionId));
  },
  chatNotesSave(params) {
    const { sessionId, notes } = ChatNotesSave.parse(params);
    if (!engine.store.get('session', sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
    // A running answer saves the conversation as it goes; a note saved meanwhile would be written over.
    if (engine.work.isActive(sessionId)) throw new Error('RUN_ALREADY_ACTIVE');
    const session = keepChatNotes(engine.store.session(sessionId), notes);
    engine.store.save(session);
    return chatNotebook(session);
  },
};

process.on('message', async (message: RuntimeRequest) => {
  if (message.type === 'response') {
    const pending = hostPending.get(message.nonce);
    hostPending.delete(message.nonce);
    if (message.ok) pending?.done(message.result);
    else pending?.fail(new Error(message.code));
    return;
  }
  const { nonce, method, params } = message;
  const handler = Object.hasOwn(methods, method) ? methods[method] : undefined;
  try {
    if (!handler) throw new Error('UNKNOWN_METHOD');
    const result = await handler(params);
    if (!READ_ONLY.has(method)) {
      // The conversation the call named, and one it created (new, fork), before the Manager may stop this runtime.
      for (const id of new Set([(params as any)?.sessionId, (result as any)?.sessionId]))
        if (typeof id === 'string') await writeHistory(id);
      // A saved, restored or cleared draft changes the list's draft icon, which a stopped Workspace reads from here.
      if (DRAFT_CHANGES.has(method)) await writeIndex();
    }
    reply({ type: 'result', nonce, ok: true, result });
  } catch (error) {
    // Only a code crosses the channel: engine and provider messages may quote the user's content.
    const code =
      error instanceof z.ZodError
        ? 'INVALID_INPUT'
        : error instanceof Error && /^[A-Z][A-Z0-9_]{2,63}$/.test(error.message)
          ? error.message
          : 'RUNTIME_CALL_FAILED';
    reply({ type: 'result', nonce, ok: false, code });
  }
});
// The Manager going away is the same as a stop: no runtime outlives its supervisor.
process.on('disconnect', () => {
  questions.close();
  engine.close();
  process.exit(0);
});
await writeIndex();
reply({ type: 'ready' });
// Workspaces saved before histories were written get theirs on their first start, after the runtime is ready.
for (const session of engine.store.list('session') as { id: string }[]) await writeHistory(session.id);
