// Cloud Workspace mode (ADR 0001 phase 3b): the same screens, served by the Gateway instead of Supabase.
// Every call goes to the Gateway with the employee's Google ID token; the browser never reaches a runtime.
import type { FormRevisionCheck } from '../../harness/desktop/src/qs-register.ts';
import type {
  ChatMessage,
  Conversation,
  DocumentRecord,
  MemberProfile,
  Memory,
  Run,
  Skill,
  Snapshot,
  SourceRef,
  Workspace,
} from '../../packages/harness-core/src/contracts.ts';
import {
  ApiError,
  saveBlob,
  type Host,
  type HostQuestion,
  type HostWorkspaceEvent,
  type WorkPlanView,
  type ChatNotebook,
} from './host.ts';
import { RUN_EFFORTS, type RunEffort } from '../../packages/harness-core/src/contracts.ts';
import { isDocumentTool } from '../../packages/harness-core/src/document-context.ts';
import { FileCache, InFlightMap, RamCache } from './ram-cache.ts';
import { organizationDomain } from './sign-in-account.ts';
import { sendFile, type UploadOptions } from './upload-request.ts';
import type { Page } from './routes.ts';
import { toArtifact, type GatewayArtifact } from './artifacts.ts';

const isRunEffort = (value: unknown): value is RunEffort => RUN_EFFORTS.some((effort) => effort === value);

export type GatewayConfig = {
  baseUrl: string;
  clientId: string;
  /** The organization's one Google Workspace domain (VITE_GOOGLE_HD): Google then lists only its accounts. */
  domain?: string;
};

/** Cloud Workspace mode is chosen at build time; without both values the app stays on Supabase. */
export function gatewayConfig(): GatewayConfig | null {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
  const baseUrl = env.VITE_GATEWAY_URL;
  const clientId = env.VITE_GOOGLE_CLIENT_ID;
  const domain = organizationDomain(env.VITE_GOOGLE_HD);
  return baseUrl && clientId
    ? { baseUrl: baseUrl.replace(/\/$/, ''), clientId, ...(domain ? { domain } : {}) }
    : null;
}

/**
 * Pages the Gateway can serve today. Forms and Google come with the server's tool host (ADR 0001 phases 4–5);
 * until then they are hidden rather than shown broken.
 */
export const GATEWAY_PAGES: ReadonlySet<Page> = new Set([
  'chat',
  'history',
  'help',
  'skills',
  'documents',
  'document-tools',
  'media',
  'memory',
  'settings',
  'receipt',
  'schedules',
  'artifacts',
]);
/**
 * Pages only the Gateway can serve: scheduled tasks need a server that keeps time, ผลงาน reads what the AI made in
 * the person's Workspaces.
 */
const CLOUD_ONLY_PAGES: ReadonlySet<Page> = new Set(['schedules', 'artifacts']);

export const pageAvailable = (page: Page) =>
  gatewayConfig() ? GATEWAY_PAGES.has(page) : !CLOUD_ONLY_PAGES.has(page);

/** Choosing documents for one question and shared Workspace memories are not in Cloud Workspace; hidden there. */
export const cloudMode = () => Boolean(gatewayConfig());

/** The one organization a Cloud Workspace user belongs to; the Gateway checks membership itself. */
/** The Google a person allowed, as the consent dialog names it. */
const GOOGLE_LABELS: Record<string, string> = {
  'calendar-read': 'Calendar',
  calendar: 'Calendar',
  'tasks-read': 'Tasks',
  tasks: 'Tasks',
  'gmail-read': 'Gmail',
  'gmail-draft': 'Gmail',
  'gmail-send': 'Gmail',
  'drive-read': 'Drive',
  drive: 'Drive',
  'apps-script': 'Apps Script',
};
export const CLOUD_TENANT = 'cloud';

const LEGACY_CREDENTIAL_KEY = 'step-gateway-credential';
const HOME_NAME = 'งานของฉัน';
/** Kept only briefly in tab memory (max 10 min) so "แจ้งปัญหา / เสนอแนะ" can forward a fresh Google ID token (SEC-011). */
const MAX_RECENT_GOOGLE_TOKEN_MS = 10 * 60_000;
let recentGoogleToken: { value: string; storedAt: number } | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    recentGoogleToken = null;
  });
}

function removeLegacyStoredCredential() {
  try {
    sessionStorage.removeItem(LEGACY_CREDENTIAL_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

function validRecentGoogleToken(now = Date.now()): string | null {
  if (!recentGoogleToken) return null;
  if (now - recentGoogleToken.storedAt > MAX_RECENT_GOOGLE_TOKEN_MS) {
    recentGoogleToken = null;
    return null;
  }
  const claims = credentialClaims(recentGoogleToken.value);
  if (!claims || claims.exp * 1000 < now + 60_000) {
    recentGoogleToken = null;
    return null;
  }
  return recentGoogleToken.value;
}

export async function exchangeGatewaySession(
  baseUrl: string,
  credential: string,
  fetcher: typeof fetch = fetch.bind(globalThis),
): Promise<{ userId: string; email: string; admin: boolean; expiresAt: string }> {
  if (!credentialClaims(credential)) throw new ApiError('GOOGLE_LOGIN_FAILED');
  let response: Response;
  try {
    response = await fetcher(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Step-Request': '1' },
      body: JSON.stringify({ credential }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError('NETWORK_ERROR');
  }
  if (!response.ok) {
    const result = await response.json().catch(() => ({ code: 'GOOGLE_LOGIN_FAILED' }));
    const code = typeof result.code === 'string' ? result.code : 'GOOGLE_LOGIN_FAILED';
    throw new ApiError(code === 'UNAUTHENTICATED' ? 'GOOGLE_LOGIN_FAILED' : code);
  }
  recentGoogleToken = { value: credential, storedAt: Date.now() };
  removeLegacyStoredCredential();
  const me = (await response.json()) as {
    userId: string;
    email: string;
    admin: boolean;
    expiresAt: string;
  };
  cachedSessionIdentity = {
    baseUrl,
    me: { userId: me.userId, email: me.email, admin: me.admin },
    at: Date.now(),
  };
  return me;
}

/** Recently verified session identity from fetchGatewaySession so snapshot() avoids a duplicate GET /api/me. */
let cachedSessionIdentity: {
  baseUrl: string;
  me: { userId: string; email: string; admin: boolean };
  at: number;
} | null = null;
const SESSION_IDENTITY_TTL_MS = 30_000;

export async function fetchGatewaySession(
  baseUrl: string,
  fetcher: typeof fetch = fetch.bind(globalThis),
  retryDelayMs = 400,
): Promise<{ userId: string; email: string; admin: boolean } | null> {
  removeLegacyStoredCredential();
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    try {
      response = await fetcher(`${baseUrl}/api/me`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      if (attempt === 0) {
        if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
        continue;
      }
      throw new ApiError('NETWORK_ERROR');
    }
    if (response.status === 401) {
      cachedSessionIdentity = null;
      return null;
    }
    if (response.status >= 502 && response.status <= 504 && attempt === 0) {
      if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
      continue;
    }
    if (!response.ok) throw new ApiError('SERVER_ERROR');
    const me = (await response.json()) as { userId: string; email: string; admin: boolean };
    cachedSessionIdentity = { baseUrl, me, at: Date.now() };
    return me;
  }
  throw new ApiError('NETWORK_ERROR');
}

export async function clearGatewaySession(
  baseUrl: string,
  fetcher: typeof fetch = fetch.bind(globalThis),
): Promise<void> {
  recentGoogleToken = null;
  cachedSessionIdentity = null;
  removeLegacyStoredCredential();
  try {
    await fetcher(`${baseUrl}/api/auth/session`, {
      method: 'DELETE',
      credentials: 'include',
      headers: { 'X-Step-Request': '1' },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // Clearing locally is enough when offline.
  }
}

/** Reads, does not verify: the Gateway verifies the signature. Used only to show who is signed in and when it ends. */
export function credentialClaims(token: string): { sub: string; email: string; exp: number } | null {
  try {
    const body = token.split('.')[1];
    const claims = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof claims.sub !== 'string' || typeof claims.exp !== 'number') return null;
    return { sub: claims.sub, email: String(claims.email ?? ''), exp: claims.exp };
  } catch {
    return null;
  }
}

type GatewayWorkspace = { id: string; name: string; createdAt: string; state: string };
type GatewayRun = {
  id: string;
  workspaceId: string;
  sessionId: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  code?: string;
  startedAt: string;
};
type Finished = { answer?: string; sources: string[] };
type GatewayFile = { name: string; bytes: number; modifiedAt: string; mime: string; reference?: string };
type GatewayDraft = {
  sourceIndex?: number;
  text: string;
  revision: number;
  documentTool?: string;
  documentVariant?: string;
  document?: Conversation['draft_document'];
  form?: Conversation['draft_form'];
  invitation?: Conversation['draft_invitation'];
  versions?: Conversation['draft_versions'];
};
/** A draft laid into the task's agency form: the .docx in base64, before its fonts are embedded. */
export type FormExport = {
  data: string;
  name: string;
  font: string;
  draftPending?: number;
  revision?: FormRevisionCheck;
};
type GatewayReceipt = {
  id: string;
  workspaceId: string;
  file: string;
  status: 'running' | 'done' | 'failed';
  code?: string;
  startedAt: string;
  finishedAt?: string;
  ocr?: { engine: string };
  reading?: { model?: string; ocrReason?: string };
  result?: unknown;
  review?: unknown;
  reviewedAt?: string;
};
const RECEIPT_STATUS: Record<GatewayReceipt['status'], Run['status']> = {
  running: 'running',
  done: 'completed',
  failed: 'failed',
};
const isReceiptId = (id: string) => /^rcpt_[0-9a-f]{32}$/.test(id);

/** A scheduled task ("งานตั้งเวลา") as the Gateway keeps it; its cron is in UTC, as on Desktop. */
export type ScheduledTask = {
  id: string;
  name: string;
  query: string;
  schedule: string;
  enabled: boolean;
  workspaceId: string;
  at: string;
  nextAt: number;
  running: boolean;
};
/** One run of a task; `conversation` is the web's id of the conversation holding its draft. */
export type ScheduledRun = {
  id: string;
  taskId: string;
  status: 'running' | 'review' | 'error' | 'cancelled' | 'interrupted';
  at: string;
  code?: string;
  conversation?: string;
};
type GatewayScheduledRun = Omit<ScheduledRun, 'conversation'> & {
  workspaceId: string;
  runId?: string;
  sessionId?: string;
};
const isTaskId = (id: unknown): id is string =>
  typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);

/** The Workspace counts draft revisions from 0; the web's conversation version starts at 1. */
const draftFields = (draft: GatewayDraft) => ({
  draft: draft.text,
  has_draft: Boolean(draft.text.trim()),
  version: draft.revision + 1,
  draft_document: draft.document,
  draft_source_index: draft.sourceIndex,
  draft_versions: draft.versions,
  draft_form: draft.form,
  draft_invitation: draft.invitation,
});

export type GatewayHostOptions = GatewayConfig & {
  /** Optional Bearer credential provider for tests/CLI; browsers authenticate via HttpOnly session cookie. */
  credential?: () => string | null;
  /** Called when the Gateway no longer accepts the session. */
  onUnauthorized?: () => void;
  fetch?: typeof fetch;
  /** Wait before reopening a dropped event stream. */
  reconnectMs?: number;
};

const STATUS: Record<GatewayRun['status'], Run['status']> = {
  running: 'running',
  done: 'completed',
  failed: 'failed',
  cancelled: 'cancelled',
};

/** Conversations are named `<workspace>.<session>` so one id finds both. */
const conversationId = (workspaceId: string, sessionId: string) => `${workspaceId}.${sessionId}`;
function splitConversation(id: unknown) {
  const match = /^(ws_[0-9a-f]{32})\.([A-Za-z0-9_-]{1,200})$/.exec(String(id));
  if (!match) throw new ApiError('ACCESS_DENIED');
  return { workspaceId: match[1], sessionId: match[2] };
}
const source = (label: string): SourceRef => ({
  id: label,
  title: label,
  location: '',
  kind: 'organization',
});

/** Kept in RAM once sent or opened. Text and Office files are not: the AI edits those in place. */
const KEPT_FILE = /\.(?:png|jpe?g|webp|pdf)$/i;

export function gatewayHost(options: GatewayHostOptions): Host {
  const http = options.fetch ?? fetch.bind(globalThis);
  const reconnectMs = options.reconnectMs ?? 2_000;
  /** Workspace of each run this tab knows about. */
  const runWorkspace = new Map<string, string>();
  const partial = new Map<string, string>();
  /** The latest short progress line of each followed run (Desktop's working line). */
  const activity = new Map<string, string>();
  const finished = new Map<string, Finished>();
  const streams = new Map<string, AbortController>();
  /** Workspaces whose event stream is connected now: their runs' text and end arrive as events. */
  const liveStreams = new Set<string>();
  /** The last status read of each running run, reused while its event stream is live (load test: half the calls). */
  const runReads = new Map<string, { at: number; run: GatewayRun }>();
  const textListeners = new Map<string, Set<(text: string) => void>>();
  const notifyText = (id: string) => textListeners.get(id)?.forEach((fn) => fn(partial.get(id) ?? ''));
  const openQuestions = new Map<string, HostQuestion>();
  const questionListeners = new Set<(questions: HostQuestion[]) => void>();
  const notifyQuestions = () => {
    const list = [...openQuestions.values()];
    questionListeners.forEach((fn) => fn(list));
  };
  const eventListeners = new Set<(event: HostWorkspaceEvent) => void>();
  /** Uploads begun with document.create: provisional path → where it goes, then the file as saved. */
  const pendingUploads = new Map<string, { workspaceId: string; name: string; saved?: DocumentRecord }>();
  /**
   * The receipt page's prepared copy of a receipt (straightened and sized for reading), kept in this tab and sent
   * with the check instead of being stored beside the original: pending path → its original, then original → copy.
   */
  const pendingCopies = new Map<string, string>();
  const preparedCopies = new Map<string, Blob>();
  /** Short-lived RAM-only read cache and in-flight request coalescing (never persisted; wiped on 401/signOut). */
  const readCache = new RamCache<unknown>({ maxEntries: 40, ttlMs: 30_000 });
  const inFlight = new InFlightMap();
  /** Pictures and PDFs already sent or opened here, so a chat does not fetch the same file again. */
  const fileCache = new FileCache();
  let fileCacheEpoch = 0;
  const clearTransientCaches = () => {
    readCache.clear();
    inFlight.clear();
    fileCache.clear();
    fileCacheEpoch++;
  };
  /** The signed-in employee, as the Gateway sees them; reuses the fresh fetchGatewaySession result when available. */
  let identity: Promise<{ userId: string; email: string; admin: boolean }> | undefined;
  const whoAmI = () => {
    if (!identity && !options.credential && cachedSessionIdentity) {
      const fresh =
        cachedSessionIdentity.baseUrl === options.baseUrl &&
        Date.now() - cachedSessionIdentity.at < SESSION_IDENTITY_TTL_MS;
      if (fresh) {
        identity = Promise.resolve(cachedSessionIdentity.me);
        return identity;
      }
    }
    identity ??= request<{ userId: string; email: string; admin: boolean }>('GET', '/api/me').catch(
      (error) => {
        identity = undefined;
        throw error;
      },
    );
    return identity;
  };

  /** One authenticated call; a refused credential signs the tab out, other refusals become the Gateway's code. */
  async function gatewayFetch(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: { json: unknown } | { file: Blob; options?: UploadOptions },
    timeoutMs = 25_000,
  ): Promise<Response> {
    const token = options.credential ? options.credential() : null;
    if (options.credential && !token) throw new ApiError('UNAUTHENTICATED');
    const googleIdToken =
      !token && method === 'POST' && path === '/api/feedback' ? validRecentGoogleToken() : null;
    let response: Response;
    try {
      const headers: Record<string, string> = {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(googleIdToken ? { 'X-Step-Google-Id-Token': googleIdToken } : {}),
        'X-Step-Request': '1',
        ...(body && 'json' in body ? { 'Content-Type': 'application/json' } : {}),
        ...(body && 'file' in body ? { 'Content-Type': 'application/octet-stream' } : {}),
      };
      response =
        body && 'file' in body && body.options && !options.fetch && typeof XMLHttpRequest !== 'undefined'
          ? await sendFile(options.baseUrl + path, headers, body.file, body.options)
          : await http(options.baseUrl + path, {
              method,
              credentials: 'include',
              headers,
              body: !body ? undefined : 'json' in body ? JSON.stringify(body.json) : body.file,
              cache: 'no-store',
              signal: AbortSignal.timeout(timeoutMs),
            });
    } catch {
      if (body && 'file' in body && body.options?.signal?.aborted) throw new ApiError('CANCELLED');
      throw new ApiError('NETWORK_ERROR');
    }
    if (response.status === 401) {
      const result = await response.json().catch(() => ({ code: 'UNAUTHENTICATED' }));
      const code = typeof result.code === 'string' ? result.code : 'UNAUTHENTICATED';
      if (code === 'UNAUTHENTICATED') {
        recentGoogleToken = null;
        cachedSessionIdentity = null;
        identity = undefined;
        clearTransientCaches();
        options.onUnauthorized?.();
      }
      throw new ApiError(code);
    }
    if (!response.ok) {
      const result = await response.json().catch(() => ({ code: 'SERVER_ERROR' }));
      const code = typeof result.code === 'string' ? result.code : 'SERVER_ERROR';
      // A draft saved meanwhile in another tab reads as the web's own edit conflict.
      throw new ApiError(code === 'DRAFT_CONFLICT' ? 'VERSION_CONFLICT' : code);
    }
    return response;
  }

  async function request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<T> {
    const response = await gatewayFetch(
      method,
      path,
      body === undefined ? undefined : { json: body },
      timeoutMs,
    );
    if (response.status === 204) return undefined as T;
    return (await response.json().catch(() => {
      throw new ApiError('SERVER_ERROR');
    })) as T;
  }

  /** Each file stays private to its owner. The UI uses null for the home Workspace. */
  function documentRecord(
    workspaceId: string,
    userId: string,
    file: GatewayFile,
    selectedWorkspaceId: string | null = null,
  ): DocumentRecord {
    const id = `${workspaceId}/${encodeURIComponent(file.name)}`;
    fileCache.verify(id, file.bytes);
    return {
      id,
      tenant_id: CLOUD_TENANT,
      owner_id: userId,
      workspace_id: selectedWorkspaceId,
      visibility: 'private',
      name: file.name,
      mime: file.mime.split(';')[0],
      bytes: file.bytes,
      source_kind: 'upload',
      drive_file_id: null,
      object_path: id,
      ...(file.reference ? { file_reference: file.reference } : {}),
      status: 'ready',
      error_code: null,
      created_at: file.modifiedAt,
    };
  }

  async function toReceiptRun(check: GatewayReceipt): Promise<Run> {
    const elapsedMs = Date.parse(check.finishedAt ?? '') - Date.parse(check.startedAt);
    return {
      id: check.id,
      tenant_id: CLOUD_TENANT,
      actor_id: (await whoAmI()).userId,
      session_id: null,
      document_id: `${check.workspaceId}/${encodeURIComponent(check.file)}`,
      kind: 'receipt',
      status: RECEIPT_STATUS[check.status],
      error_code: check.code ?? null,
      partial: '',
      result: check.result
        ? {
            receipt: check.result,
            receiptReading: {
              source: check.ocr ? 'ocr' : 'image',
              model: check.reading?.model,
              ocrReason: check.reading?.ocrReason,
              elapsedMs: Number.isFinite(elapsedMs) && elapsedMs >= 0 ? elapsedMs : undefined,
            },
          }
        : null,
      created_at: check.startedAt,
    };
  }

  /** `<workspace>/<encoded name>` back to its parts, refusing anything else. */
  function splitDocument(value: unknown) {
    const match = /^(ws_[0-9a-f]{32})\/([^/]+)$/.exec(String(value ?? ''));
    if (!match) throw new ApiError('ACCESS_DENIED');
    return { workspaceId: match[1], encoded: match[2] };
  }

  /** Follows one Workspace's events while it has a run this tab is watching, resuming after a dropped connection. */
  function follow(workspaceId: string) {
    if (streams.has(workspaceId)) return;
    const controller = new AbortController();
    streams.set(workspaceId, controller);
    let lastId = 0;
    let failures = 0;
    const watching = () => [...runWorkspace].some(([run, ws]) => ws === workspaceId && !finished.has(run));
    void (async () => {
      while (!controller.signal.aborted && watching()) {
        try {
          const token = options.credential ? options.credential() : null;
          if (options.credential && !token) break;
          const response = await http(`${options.baseUrl}/api/workspaces/${workspaceId}/events`, {
            credentials: 'include',
            headers: {
              ...(token ? { Authorization: 'Bearer ' + token } : {}),
              'Last-Event-ID': String(lastId),
            },
            cache: 'no-store',
            signal: controller.signal,
          });
          if (response.status === 401) {
            options.onUnauthorized?.();
            break;
          }
          if (!response.ok || !response.body) throw new Error('STREAM');
          liveStreams.add(workspaceId);
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += value;
            let end: number;
            while ((end = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              const field = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(block)?.[1];
              const type = field('event');
              if (!type) continue;
              lastId = Number(field('id')) || lastId;
              apply(workspaceId, type, JSON.parse(field('data') || '{}'));
            }
            if (!watching()) {
              await reader.cancel();
              break;
            }
          }
          failures = 0;
        } catch {
          liveStreams.delete(workspaceId);
          if (controller.signal.aborted) break;
          failures++;
        }
        liveStreams.delete(workspaceId);
        // A Gateway that keeps refusing the stream is retried less and less often, up to half a minute.
        if (watching())
          await new Promise((done) => setTimeout(done, Math.min(reconnectMs * 2 ** failures, 30_000)));
      }
      streams.delete(workspaceId);
      liveStreams.delete(workspaceId);
    })();
  }

  function apply(workspaceId: string, type: string, data: any) {
    const runId = typeof data.runId === 'string' ? data.runId : typeof data.id === 'string' ? data.id : '';
    const fullSession =
      typeof data.sessionId === 'string' && data.sessionId
        ? conversationId(workspaceId, data.sessionId)
        : undefined;
    if (type === 'activity' && runId && typeof data.text === 'string')
      activity.set(runId, data.text.slice(0, 200));
    else if (type === 'delta' && runId)
      partial.set(runId, (partial.get(runId) ?? '') + String(data.text ?? ''));
    else if (type === 'discard' && runId) {
      const text = partial.get(runId) ?? '';
      partial.set(runId, text.slice(0, Math.max(0, text.length - Number(data.count ?? 0))));
    } else if (type === 'question' && data.question && fullSession) {
      openQuestions.set(data.question.id, { ...data.question, sessionId: fullSession });
      notifyQuestions();
    } else if (type === 'question-close' && typeof data.questionId === 'string') {
      if (openQuestions.delete(data.questionId)) notifyQuestions();
    } else if (type === 'run' && runId && data.status && data.status !== 'running') {
      finished.set(runId, { answer: data.answer, sources: Array.isArray(data.sources) ? data.sources : [] });
      if (fullSession) {
        let changed = false;
        for (const [qid, q] of openQuestions) {
          if (q.sessionId === fullSession) {
            openQuestions.delete(qid);
            changed = true;
          }
        }
        if (changed) notifyQuestions();
      }
    }
    // A reset means older events are gone; finished results are read from the conversation instead.
    else if (type === 'reset') {
      for (const [id, ws] of runWorkspace) {
        if (ws !== workspaceId) continue;
        partial.delete(id);
        activity.delete(id);
        notifyText(id);
      }
    }
    if (runId && (type === 'delta' || type === 'discard')) notifyText(runId);
    eventListeners.forEach((fn) =>
      fn({
        type,
        sessionId: fullSession,
        ...(runId ? { runId } : {}),
        ...(typeof data.text === 'string' ? { text: data.text } : {}),
        ...(typeof data.count === 'number' ? { count: data.count } : {}),
        ...(typeof data.status === 'string' ? { status: data.status } : {}),
        ...(typeof data.code === 'string' ? { code: data.code } : {}),
        ...(type === 'plan' && data.plan && typeof data.plan === 'object' ? { plan: data.plan } : {}),
        ...(type === 'memory' && data.change && typeof data.change === 'object'
          ? { memory: data.change }
          : {}),
        ...(type === 'tool' && data.step && typeof data.step === 'object' ? { step: data.step } : {}),
      }),
    );
  }

  async function toRun(run: GatewayRun, result: unknown = null): Promise<Run> {
    return {
      id: run.id,
      tenant_id: CLOUD_TENANT,
      actor_id: (await whoAmI()).userId,
      session_id: conversationId(run.workspaceId, run.sessionId),
      document_id: null,
      kind: 'chat',
      status: STATUS[run.status],
      error_code: run.code ?? null,
      partial: partial.get(run.id) ?? '',
      result,
      created_at: run.startedAt,
      document_tool: null,
      ...(run.status === 'running' && activity.get(run.id) ? { activity: activity.get(run.id) } : {}),
    };
  }

  async function messages(workspaceId: string, sessionId: string): Promise<ChatMessage[]> {
    const rows = await request<
      {
        draftSummary?: boolean;
        documentTool?: string;
        documentVariant?: string;
        role: 'user' | 'assistant';
        text: string;
        at?: string;
        index?: number;
        feedback?: 'good' | 'fix';
        ms?: number;
        thinking?: unknown;
        tools?: ChatMessage['tools'];
        check?: ChatMessage['check'];
        checkPending?: string;
      }[]
    >('GET', `/api/workspaces/${workspaceId}/conversations/${sessionId}/messages`);
    return rows.map((m, position) => ({
      id: `${sessionId}:${m.index ?? position}`,
      role: m.role,
      body: m.text,
      ...(m.draftSummary && {
        draftSummary: true,
        documentTool: m.documentTool,
        documentVariant: m.documentVariant,
      }),
      sources: [],
      created_at: m.at ?? '',
      ...(typeof m.index === 'number' ? { index: m.index } : {}),
      ...(m.feedback ? { feedback: m.feedback } : {}),
      ...(typeof m.ms === 'number' ? { ms: m.ms } : {}),
      ...(m.thinking ? { thinking: m.thinking } : {}),
      ...(m.tools?.length ? { tools: m.tools } : {}),
      ...(m.check ? { check: m.check } : {}),
      ...(m.checkPending ? { checkPending: m.checkPending } : {}),
    }));
  }

  async function snapshot(): Promise<Snapshot> {
    const workspaces = request<GatewayWorkspace[]>('GET', '/api/workspaces');
    const [me, list, groups, files, skills, memories, profile] = await Promise.all([
      whoAmI(),
      workspaces,
      workspaces.then((rows) =>
        Promise.all(
          rows.map((ws) =>
            request<
              {
                id: string;
                title: string;
                status?: string;
                updatedAt?: string;
                pinned?: boolean;
                claimPacketId?: string;
                hasDraft?: boolean;
              }[]
            >('GET', `/api/workspaces/${ws.id}/conversations`),
          ),
        ),
      ),
      workspaces.then((rows) =>
        Promise.all(rows.map((ws) => request<GatewayFile[]>('GET', `/api/workspaces/${ws.id}/files`))),
      ),
      request<Skill[]>('GET', '/api/skills'),
      request<Memory[]>('GET', '/api/memories'),
      request<MemberProfile | null>('GET', '/api/profile'),
    ]);
    const home = list[0]?.id;
    const sessions = groups.flatMap((group, i) =>
      group
        .filter((c: { claimPacketId?: string }) => !c.claimPacketId)
        .map((c): Conversation => ({
          id: conversationId(list[i].id, c.id),
          tenant_id: CLOUD_TENANT,
          owner_id: me.userId,
          workspace_id: list[i].id === home ? null : list[i].id,
          visibility: 'private',
          title: c.title || 'เริ่มงานใหม่',
          version: 1,
          draft: '',
          // The list carries no draft text; the flag shows Desktop's document icon until the task is opened.
          has_draft: c.hasDraft === true,
          created_at: c.updatedAt ?? list[i].createdAt,
          ...(c.status ? { status: c.status } : {}),
          ...(c.pinned ? { pinned: true } : {}),
        })),
    );
    sessions.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return {
      user: { id: me.userId, email: me.email, name: me.email.split('@')[0] },
      tenants: [
        {
          id: CLOUD_TENANT,
          name: 'STeP Cloud Workspace',
          active: true,
          storage_limit: 0,
          member_storage_limit: 0,
          monthly_ai_budget_cents: 0,
          input_cents_per_million: null,
          output_cents_per_million: null,
        },
      ],
      memberships: [
        {
          tenant_id: CLOUD_TENANT,
          user_id: me.userId,
          // STEP_ADMINS on the Gateway: the member page shows only for them, and the Gateway checks again.
          role: me.admin ? 'admin' : 'member',
          active: true,
          email: me.email,
        },
      ],
      workspaces: list
        .filter((ws) => ws.id !== home)
        .map((ws): Workspace => ({
          id: ws.id,
          tenant_id: CLOUD_TENANT,
          created_by: me.userId,
          name: ws.name,
          description: '',
        })),
      sessions,
      memories,
      documents: files.flatMap((group, i) =>
        group.map((file) => documentRecord(list[i].id, me.userId, file, i === 0 ? null : list[i].id)),
      ),
      skills,
      profiles: profile ? [profile] : [],
    };
  }

  async function homeWorkspace() {
    // Files sent together share one answer, so a new person never gets two home Workspaces.
    return inFlight.dedupe('workspace.home', async () => {
      const list = await request<GatewayWorkspace[]>('GET', '/api/workspaces');
      return (
        list[0]?.id ?? (await request<GatewayWorkspace>('POST', '/api/workspaces', { name: HOME_NAME })).id
      );
    });
  }

  return {
    demo: false,
    watchRunText(id, listener) {
      const listeners = textListeners.get(id) ?? new Set();
      listeners.add(listener);
      textListeners.set(id, listeners);
      listener(partial.get(id) ?? '');
      return () => {
        listeners.delete(listener);
        if (!listeners.size) textListeners.delete(id);
      };
    },
    watchQuestions(listener) {
      questionListeners.add(listener);
      listener([...openQuestions.values()]);
      return () => void questionListeners.delete(listener);
    },
    watchEvents(listener) {
      eventListeners.add(listener);
      return () => void eventListeners.delete(listener);
    },
    async signIn() {
      // Signing in happens in the Google button on the sign-in screen (see GoogleSignIn in App.tsx).
    },
    async signOut() {
      // Stops following runs; the runs themselves go on in their Workspaces.
      for (const controller of streams.values()) controller.abort();
      for (const map of [
        streams,
        runWorkspace,
        partial,
        activity,
        finished,
        textListeners,
        pendingCopies,
        preparedCopies,
      ])
        map.clear();
      identity = undefined;
      clearTransientCaches();
      await clearGatewaySession(options.baseUrl, http);
    },
    async upload(path: string, file: File, uploadOptions?: UploadOptions) {
      const original = pendingCopies.get(path);
      if (original) {
        pendingCopies.delete(path);
        preparedCopies.set(original, file);
        return;
      }
      const pending = pendingUploads.get(path);
      if (!pending) throw new ApiError('ACCESS_DENIED');
      const response = await gatewayFetch(
        'POST',
        `/api/workspaces/${pending.workspaceId}/files?name=${encodeURIComponent(pending.name)}`,
        { file, options: uploadOptions },
        120_000,
      );
      const me = await whoAmI();
      const saved = documentRecord(pending.workspaceId, me.userId, (await response.json()) as GatewayFile);
      if (KEPT_FILE.test(saved.name)) fileCache.set(saved.id, file);
      pending.saved = saved;
    },
    async download(path: string) {
      const { workspaceId, encoded } = splitDocument(path);
      const key = `${workspaceId}/${encoded}`;
      const load = async () =>
        (
          await gatewayFetch('GET', `/api/workspaces/${workspaceId}/files/${encoded}`, undefined, 120_000)
        ).blob();
      if (!KEPT_FILE.test(key)) return load();
      const held = fileCache.get(key);
      if (held) return held;
      return inFlight.dedupe(`file:${key}`, async () => {
        const epoch = fileCacheEpoch;
        const file = await load();
        // Signed out (or refused) while it loaded: nothing of this person stays behind.
        if (epoch === fileCacheEpoch) fileCache.set(key, file);
        return file;
      });
    },
    async call<T>(action: string, input: Record<string, unknown> = {}): Promise<T> {
      const result = await (async (): Promise<unknown> => {
        switch (action) {
          case 'snapshot':
            return snapshot();
          case 'workspace.create': {
            // The first workspace is the personal inbox. A new user's first named project must appear in the switcher.
            await homeWorkspace();
            const ws = await request<GatewayWorkspace>('POST', '/api/workspaces', {
              name: String(input.name ?? ''),
            });
            return { id: ws.id, tenant_id: CLOUD_TENANT, created_by: '', name: ws.name, description: '' };
          }
          case 'session.create': {
            const workspaceId = typeof input.workspace === 'string' ? input.workspace : await homeWorkspace();
            const { sessionId } = await request<{ sessionId: string }>(
              'POST',
              `/api/workspaces/${workspaceId}/conversations`,
            );
            const row: Conversation = {
              id: conversationId(workspaceId, sessionId),
              tenant_id: CLOUD_TENANT,
              owner_id: '',
              workspace_id: typeof input.workspace === 'string' ? workspaceId : null,
              visibility: 'private',
              title: String(input.title || 'เริ่มงานใหม่'),
              version: 1,
              draft: '',
              created_at: new Date().toISOString(),
            };
            return row;
          }
          case 'session.read': {
            const cacheKey = `session.read:${String(input.id ?? '')}`;
            return inFlight.dedupe(cacheKey, async () => {
              const { workspaceId, sessionId } = splitConversation(input.id);
              const [rows, runs, list, draft, conversations] = await Promise.all([
                messages(workspaceId, sessionId),
                request<GatewayRun[]>('GET', `/api/workspaces/${workspaceId}/runs`),
                request<GatewayWorkspace[]>('GET', '/api/workspaces'),
                request<GatewayDraft>(
                  'GET',
                  `/api/workspaces/${workspaceId}/conversations/${sessionId}/draft`,
                ),
                request<{ id: string; title: string }[]>(
                  'GET',
                  `/api/workspaces/${workspaceId}/conversations`,
                ),
              ]);
              const mine = runs.filter((run) => run.sessionId === sessionId).reverse();
              for (const run of mine) runWorkspace.set(run.id, workspaceId);
              if (mine.some((run) => run.status === 'running')) follow(workspaceId);
              return {
                session: {
                  id: String(input.id),
                  tenant_id: CLOUD_TENANT,
                  owner_id: '',
                  workspace_id: list[0]?.id === workspaceId ? null : workspaceId,
                  visibility: 'private',
                  title: conversations.find((c) => c.id === sessionId)?.title || 'เริ่มงานใหม่',
                  ...draftFields(draft),
                } satisfies Conversation,
                messages: rows,
                documentTool: draft.documentTool,
                documentVariant: draft.documentVariant,
                // A reopened drafting task keeps its document tool; the Workspace remembers it with the draft.
                runs: await Promise.all(
                  mine.map(async (run) => ({
                    ...(await toRun(run)),
                    document_tool: draft.documentTool ?? null,
                  })),
                ),
              };
            });
          }
          case 'session.fork': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            const forked = await request<{ sessionId: string }>(
              'POST',
              `/api/workspaces/${workspaceId}/conversations/${sessionId}/fork`,
            );
            return { id: conversationId(workspaceId, forked.sessionId) };
          }
          // Desktop's task-row actions and answer ratings.
          case 'session.rename':
          case 'session.pin': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            return request('PATCH', `/api/workspaces/${workspaceId}/conversations/${sessionId}`, {
              ...(action === 'session.rename' ? { title: String(input.title ?? '') } : {}),
              ...(action === 'session.pin' ? { pinned: input.pinned === true } : {}),
            });
          }
          case 'session.delete': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            await request('DELETE', `/api/workspaces/${workspaceId}/conversations/${sessionId}`);
            return { ok: true };
          }
          case 'session.plan': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            return (
              await request<{ plan: WorkPlanView | null }>(
                'GET',
                `/api/workspaces/${workspaceId}/conversations/${sessionId}/plan`,
              )
            ).plan;
          }
          case 'session.plan.approve': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            return (
              await request<{ plan: WorkPlanView }>(
                'POST',
                `/api/workspaces/${workspaceId}/conversations/${sessionId}/plan/approve`,
              )
            ).plan;
          }
          case 'session.plan.comment': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            const taskIndex = Number(input.taskIndex);
            return (
              await request<{ plan: WorkPlanView }>(
                'PATCH',
                `/api/workspaces/${workspaceId}/conversations/${sessionId}/plan/tasks/${taskIndex}`,
                { comment: String(input.comment ?? '') },
              )
            ).plan;
          }
          case 'session.notes': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            return request<ChatNotebook>(
              'GET',
              `/api/workspaces/${workspaceId}/conversations/${sessionId}/notes`,
            );
          }
          case 'session.notesSave': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            return request<ChatNotebook>(
              'PUT',
              `/api/workspaces/${workspaceId}/conversations/${sessionId}/notes`,
              {
                notes: input.notes,
              },
            );
          }
          case 'message.feedback': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            return request<{ rating: 'good' | 'fix' | null }>(
              'PUT',
              `/api/workspaces/${workspaceId}/conversations/${sessionId}/messages/${Number(input.index)}/feedback`,
              { rating: input.rating === 'good' || input.rating === 'fix' ? input.rating : null },
            );
          }
          // Desktop's "แจ้งปัญหา / เสนอแนะ", sent by the Gateway to the same intake as Desktop.
          case 'feedback.state': {
            const hit = readCache.peekFresh('feedback.state');
            if (hit !== undefined) return hit;
            return inFlight.dedupe('feedback.state', async () => {
              const res = await request<{ available: boolean; host?: string }>('GET', '/api/feedback');
              readCache.set('feedback.state', res, 60_000);
              return res;
            });
          }
          case 'feedback.send': {
            const answer =
              typeof input.answerOf === 'string' && typeof input.index === 'number'
                ? { ...splitConversation(input.answerOf), index: input.index }
                : undefined;
            return request<{ reference: string; delivery?: 'local' }>('POST', '/api/feedback', {
              category: input.category,
              text: String(input.text ?? ''),
              includeName: input.includeName === true,
              ...(answer ? { answer } : {}),
            });
          }
          case 'artifacts.list':
            return (await request<{ items: GatewayArtifact[] }>('GET', '/api/artifacts')).items.map(
              toArtifact,
            );
          case 'session.search': {
            const query = String(input.query ?? '').toLowerCase();
            return (await snapshot()).sessions
              .filter((s) => s.title.toLowerCase().includes(query))
              .slice(0, 50);
          }
          case 'context.plan': {
            // The request, STeP's own documents, when asked the person's memories that apply, and their Google when
            // it is connected: reading it is offered, never required, and only for this request.
            const google = await request<{ status?: string; services?: string[] }>(
              'GET',
              '/api/google',
            ).catch(() => null);
            const googleServices = google?.status === 'ready' ? (google.services ?? []) : [];
            return {
              provider: 'AI ขององค์กร ผ่าน STeP Cloud Workspace',
              providerConsent: 'cloud-workspace',
              documents: [],
              memories: input.useMemory
                ? await request<{ id: string; title: string }[]>('POST', '/api/memories/relevant', {
                    text: String(input.message ?? ''),
                  })
                : [],
              google: googleServices.length > 0,
              googleOptional: true,
              googleLabel: [...new Set(googleServices.map((s) => GOOGLE_LABELS[s] ?? s))].join(', '),
              // The saved profile goes with every run, as Desktop's settings do.
              profile: Boolean(await request<MemberProfile | null>('GET', '/api/profile')),
            };
          }
          case 'profile.save': {
            const { tenant: _tenant, ...profile } = input;
            return request<MemberProfile>('PUT', '/api/profile', profile);
          }
          case 'memory.save':
            return request<Memory>('POST', '/api/memories', {
              ...(typeof input.id === 'string' && input.id ? { id: input.id } : {}),
              title: String(input.title ?? ''),
              body: String(input.body ?? ''),
              kind: input.kind ?? 'preference',
              ...(typeof input.ttlDays === 'number' ? { ttlDays: input.ttlDays } : {}),
              origin: input.origin === 'chat' ? 'chat' : 'manual',
            });
          // "ย้ายงานจาก STeP Desktop" (desktop-move.ts). A Workspace may have to start first, hence the longer wait.
          case 'desktop.chats':
            return request(
              'POST',
              `/api/workspaces/${await homeWorkspace()}/conversations/import`,
              { chats: input.chats },
              120_000,
            );
          case 'desktop.memories':
            return request('POST', '/api/memories/import', { memories: input.memories }, 120_000);
          case 'memory.delete':
            await request('DELETE', `/api/memories/${encodeURIComponent(String(input.id ?? ''))}`);
            return { ok: true };
          case 'session.draft': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            const saved = await request<GatewayDraft>(
              'PUT',
              `/api/workspaces/${workspaceId}/conversations/${sessionId}/draft`,
              {
                text: String(input.draft ?? ''),
                revision: Math.max(0, Number(input.version) - 1),
                document: input.document,
                sourceIndex: input.sourceIndex,
              },
            );
            const [conversations, list] = await Promise.all([
              request<{ id: string; title: string }[]>('GET', `/api/workspaces/${workspaceId}/conversations`),
              request<GatewayWorkspace[]>('GET', '/api/workspaces'),
            ]);
            return {
              id: String(input.id),
              tenant_id: CLOUD_TENANT,
              owner_id: '',
              workspace_id: list[0]?.id === workspaceId ? null : workspaceId,
              visibility: 'private',
              title: conversations.find((c) => c.id === sessionId)?.title || 'เริ่มงานใหม่',
              ...draftFields(saved),
            } satisfies Conversation;
          }
          case 'session.invitation': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            const saved = await request<GatewayDraft>(
              'PUT',
              `/api/workspaces/${workspaceId}/conversations/${sessionId}/draft/invitation`,
              { invitation: input.invitation },
            );
            return saved.invitation;
          }
          case 'session.exportForm': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            return await request<FormExport>(
              'POST',
              `/api/workspaces/${workspaceId}/conversations/${sessionId}/draft/form`,
              {
                text: String(input.text ?? ''),
                document: input.document,
                thaiBreaks: input.thaiBreaks === true,
              },
              // The .docx comes back in one answer, which is slow on the public address.
              120_000,
            );
          }
          case 'session.draftVersion':
          case 'session.draftImage':
          case 'session.addDraftImage': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            const path = `/api/workspaces/${workspaceId}/conversations/${sessionId}/draft`;
            if (action === 'session.addDraftImage')
              return request('POST', path + '/images', { data: input.data });
            if (action === 'session.draftImage')
              return request('GET', path + '/images/' + encodeURIComponent(String(input.assetId ?? '')));
            return request('GET', path + '/versions/' + encodeURIComponent(String(input.revision ?? '')));
          }
          case 'cloud.aiSources': {
            const hit = readCache.peekFresh('cloud.aiSources');
            if (hit !== undefined) return hit;
            return inFlight.dedupe('cloud.aiSources', async () => {
              const res = await request('GET', '/api/ai-sources');
              readCache.set('cloud.aiSources', res, 30_000);
              return res;
            });
          }
          case 'cloud.aiEfforts': {
            const hit = readCache.peekFresh('cloud.aiEfforts');
            if (hit !== undefined) return hit;
            return inFlight.dedupe('cloud.aiEfforts', async () => {
              const res = await request('GET', '/api/ai-efforts');
              readCache.set('cloud.aiEfforts', res, 30_000);
              return res;
            });
          }
          case 'cloud.usage':
            return request('GET', '/api/usage');
          case 'cloud.members':
            return request('GET', '/api/admin/members');
          case 'cloud.presence':
            return request('GET', '/api/presence');
          case 'cloud.online':
            return request('GET', '/api/admin/online');
          case 'cloud.photo':
            return request('GET', `/api/admin/photos/${encodeURIComponent(String(input.id ?? ''))}`);
          case 'cloud.openrouter':
            return request('GET', '/api/admin/openrouter');
          case 'cloud.openrouter.model':
            return request('PUT', '/api/admin/openrouter', { model: input.model });
          case 'cloud.openrouter.key':
            return request(
              'PUT',
              '/api/admin/openrouter/key',
              { apiKey: String(input.apiKey ?? '') },
              15_000,
            );
          case 'cloud.aiProviders': {
            const catalog = typeof input.catalog === 'string' ? input.catalog.trim() : '';
            const qs = catalog ? `?catalog=${encodeURIComponent(catalog)}` : '';
            return request('GET', `/api/admin/ai-providers${qs}`, undefined, 15_000);
          }
          case 'cloud.aiProviders.save':
            return request('PUT', '/api/admin/ai-providers', input.payload ?? input, 15_000);
          case 'cloud.aiProviders.remove':
            return request(
              'DELETE',
              `/api/admin/ai-providers?id=${encodeURIComponent(String(input.id ?? ''))}`,
            );
          case 'cloud.aiProviders.test':
            return request('POST', '/api/admin/ai-providers/test', input.payload ?? input, 22_000);
          case 'images.models':
            return request('GET', '/api/images/models');
          case 'images.generate': {
            // With no Workspace open, the picture goes to the personal one that เอกสาร shows, so it is never lost.
            const workspaceId =
              typeof input.workspaceId === 'string' && input.workspaceId
                ? input.workspaceId
                : await homeWorkspace();
            const image = await request<Record<string, unknown>>(
              'POST',
              '/api/images/generate',
              {
                prompt: String(input.prompt ?? ''),
                ...(typeof input.model === 'string' && input.model ? { model: input.model } : {}),
                ...(typeof input.aspectRatio === 'string' && input.aspectRatio
                  ? { aspectRatio: input.aspectRatio }
                  : {}),
                workspaceId,
              },
              125_000,
            );
            return { ...image, workspaceId };
          }
          case 'cloud.adminUsage': {
            const params = new URLSearchParams();
            if (typeof input.month === 'string' && input.month) params.set('month', input.month);
            const qs = params.toString();
            return request('GET', `/api/admin/usage${qs ? `?${qs}` : ''}`);
          }
          case 'cloud.adminAssistantStats':
            return request('GET', '/api/admin/assistant-stats');
          case 'cloud.adminOrgCalendar':
            return request('GET', '/api/admin/org-calendar');
          case 'cloud.adminSaveOrgCalendar':
            return request('PUT', '/api/admin/org-calendar', { dates: input.dates });
          case 'cloud.adminPolicy':
            return request('GET', '/api/admin/policy');
          case 'cloud.adminPolicy.save':
            return request('PUT', '/api/admin/policy', input.tools);
          case 'cloud.adminAsr':
            return request('GET', '/api/admin/asr');
          case 'cloud.adminAsr.save':
            return request('PUT', '/api/admin/asr', { model: input.model ?? null });
          case 'cloud.adminAnnouncement':
            return request('GET', '/api/admin/announcement');
          case 'cloud.adminAnnouncement.save':
            return request('PUT', '/api/admin/announcement', {
              headline: String(input.headline ?? ''),
              text: String(input.text ?? ''),
              image: typeof input.image === 'string' && input.image ? input.image : null,
              from: String(input.from ?? ''),
              until: String(input.until ?? ''),
            });
          case 'cloud.adminAnnouncement.image': {
            if (!(input.file instanceof Blob)) throw new ApiError('INVALID_INPUT');
            const response = await gatewayFetch(
              'PUT',
              '/api/admin/announcement/image',
              { file: input.file },
              60_000,
            );
            return response.json();
          }
          case 'cloud.adminAnnouncement.remove':
            return request('DELETE', '/api/admin/announcement');
          case 'cloud.adminQuota.set':
            return request('PUT', '/api/admin/quotas', {
              email: input.email,
              ...(input.runsPerDay !== undefined ? { runsPerDay: input.runsPerDay } : {}),
              ...(input.maxWorkspaces !== undefined ? { maxWorkspaces: input.maxWorkspaces } : {}),
            });
          case 'cloud.adminQuota.clear':
            return request(
              'DELETE',
              `/api/admin/quotas?email=${encodeURIComponent(String(input.email ?? ''))}`,
            );
          case 'cloud.adminTeams.save':
            return request('PUT', '/api/admin/ai-teams', { teams: input.teams });
          case 'cloud.adminBudget.save':
            return request('PUT', '/api/admin/ai-budget', {
              orgMonthlyUsd: input.orgMonthlyUsd,
              userMonthlyUsd: input.userMonthlyUsd,
            });
          case 'cloud.adminRouting':
            return request('GET', '/api/admin/routing');
          case 'cloud.adminRouting.save':
            return request('PUT', '/api/admin/routing', input.routing);
          case 'cloud.adminAudit':
          case 'cloud.adminAudit.csv': {
            const params = new URLSearchParams();
            if (typeof input.day === 'string' && input.day) params.set('day', input.day);
            if (typeof input.days === 'number') params.set('days', String(input.days));
            if (typeof input.actor === 'string' && input.actor) params.set('actor', input.actor);
            if (typeof input.action === 'string' && input.action) params.set('action', input.action);
            if (input.onlyFailures) params.set('onlyFailures', '1');
            if (action === 'cloud.adminAudit.csv') {
              params.set('format', 'csv');
              const response = await gatewayFetch('GET', `/api/admin/audit?${params.toString()}`);
              if (!response.ok) {
                const payload = (await response.json().catch(() => ({}))) as { code?: string };
                throw new ApiError(payload.code || 'SERVER_ERROR');
              }
              return { csv: await response.text() };
            }
            const qs = params.toString();
            return request('GET', `/api/admin/audit${qs ? `?${qs}` : ''}`);
          }
          case 'cloud.health':
            return request('GET', '/api/admin/health');
          case 'cloud.invite':
            return request('POST', '/api/admin/invites', { email: String(input.email ?? '') });
          case 'cloud.uninvite':
            return request('DELETE', `/api/admin/invites/${encodeURIComponent(String(input.email ?? ''))}`);
          case 'cloud.feedback': {
            const params = new URLSearchParams();
            if (typeof input.status === 'string' && input.status && input.status !== 'all')
              params.set('status', input.status);
            if (typeof input.category === 'string' && input.category && input.category !== 'all')
              params.set('category', input.category);
            if (typeof input.limit === 'number' && Number.isFinite(input.limit))
              params.set('limit', String(input.limit));
            const qs = params.toString();
            return request('GET', `/api/admin/feedback${qs ? `?${qs}` : ''}`);
          }
          case 'cloud.feedback.update': {
            const body: { status?: unknown; adminNote?: unknown } = {};
            if (input.status !== undefined) body.status = input.status;
            if (input.adminNote !== undefined) body.adminNote = input.adminNote;
            return request(
              'PATCH',
              `/api/admin/feedback/${encodeURIComponent(String(input.id ?? ''))}`,
              body,
            );
          }
          case 'google.state':
            return inFlight.dedupe('google.state', () => request('GET', '/api/google'));
          case 'google.formAnswers':
            return request('POST', '/api/google/form-answers', { link: input.link });
          case 'google.connect':
            return request<{ url: string }>('POST', '/api/google/connect', {
              services: Array.isArray(input.services) ? input.services : [],
            });
          case 'google.control':
            return request('PUT', '/api/google', { state: input.state });
          case 'connectors.state':
            return request('GET', '/api/connectors');
          case 'connectors.connect':
            return request<{ url: string }>(
              'POST',
              `/api/connectors/${encodeURIComponent(String(input.id ?? ''))}/connect`,
            );
          case 'connectors.disconnect':
            return request('DELETE', `/api/connectors/${encodeURIComponent(String(input.id ?? ''))}`);
          case 'assistant.state':
            return request('GET', '/api/assistant');
          case 'assistant.setEnabled':
            return request('PUT', '/api/assistant', {
              enabled: input.enabled,
              ...(input.automations ? { automations: input.automations } : {}),
              ...(input.quietHours ? { quietHours: input.quietHours } : {}),
            });
          case 'assistant.run':
            return request('POST', '/api/assistant/run');
          case 'assistant.meeting':
            if (typeof input.id !== 'string' || !/^[a-f0-9]{32}$/.test(input.id))
              throw new ApiError('ACCESS_DENIED');
            return request('POST', `/api/assistant/meetings/${input.id}`);
          case 'assistant.dismiss':
            if (!/^[a-f0-9]{32}$/.test(String(input.id))) throw new ApiError('ACCESS_DENIED');
            return request('POST', `/api/assistant/suggestions/${input.id}/dismiss`);
          case 'assistant.act':
            if (!/^[a-f0-9]{32}$/.test(String(input.id))) throw new ApiError('ACCESS_DENIED');
            return request('POST', `/api/assistant/suggestions/${input.id}/act`);
          case 'assistant.restore':
            if (!/^[a-f0-9]{32}$/.test(String(input.id))) throw new ApiError('ACCESS_DENIED');
            return request('POST', `/api/assistant/suggestions/${input.id}/restore`);
          case 'assistant.rsvp':
            if (!/^[a-f0-9]{32}$/.test(String(input.id))) throw new ApiError('ACCESS_DENIED');
            return request('POST', `/api/assistant/suggestions/${input.id}/rsvp`, {
              response: input.response === 'accepted' ? 'accepted' : 'declined',
            });
          case 'assistant.mail': {
            if (!/^[a-f0-9]{32}$/.test(String(input.id))) throw new ApiError('ACCESS_DENIED');
            const action = String(input.action ?? '');
            const body =
              action === 'undo'
                ? { action }
                : action === 'tone'
                  ? { action, tone: String(input.tone ?? ''), text: String(input.text ?? '') }
                  : { action, text: String(input.text ?? '') };
            return request('POST', `/api/assistant/suggestions/${input.id}/mail`, body);
          }
          case 'assistant.snooze':
            if (!/^[a-f0-9]{32}$/.test(String(input.id))) throw new ApiError('ACCESS_DENIED');
            return request('POST', `/api/assistant/suggestions/${input.id}/snooze`, {
              preset: input.preset === '1h' || input.preset === 'tomorrow' ? input.preset : '15m',
            });
          case 'assistant.mute':
            return request('POST', '/api/assistant/mutes', {
              type: input.type === 'sender' ? 'sender' : 'topic',
              value: String(input.value ?? ''),
              ...(typeof input.label === 'string' && input.label ? { label: input.label } : {}),
              ...(typeof input.kind === 'string' ? { kind: input.kind } : {}),
            });
          case 'assistant.declineMuteOffer':
            return request('POST', '/api/assistant/mute-offer/decline', { from: String(input.from ?? '') });
          case 'assistant.unmute':
            if (!/^[a-f0-9]{32}$/.test(String(input.id))) throw new ApiError('ACCESS_DENIED');
            return request('DELETE', `/api/assistant/mutes/${input.id}`);
          case 'assistant.addFollowUp':
            return request('POST', '/api/assistant/followups', {
              title: String(input.title ?? ''),
              ...(typeof input.waitingOn === 'string' && input.waitingOn.trim()
                ? { waitingOn: input.waitingOn.trim() }
                : {}),
              ...(typeof input.afterHours === 'number' ? { afterHours: input.afterHours } : {}),
              ...(typeof input.sourceKind === 'string' ? { sourceKind: input.sourceKind } : {}),
              ...(typeof input.workspaceId === 'string' ? { workspaceId: input.workspaceId } : {}),
              ...(typeof input.sessionId === 'string' ? { sessionId: input.sessionId } : {}),
            });
          case 'assistant.resolveFollowUp':
            if (!/^[a-f0-9]{32}$/.test(String(input.id))) throw new ApiError('ACCESS_DENIED');
            return request('POST', `/api/assistant/followups/${input.id}/resolve`);
          case 'onboarding.state':
            return request('GET', '/api/onboarding');
          case 'onboarding.seen':
            return request('PUT', '/api/onboarding', { tour: input.tour });
          case 'onboarding.setup.state':
            return request('GET', '/api/onboarding/setup');
          case 'onboarding.setup.seen':
            return request('PUT', '/api/onboarding/setup', { setup: input.setup });
          case 'whatsNew.state':
            return request('GET', '/api/onboarding/whats-new');
          case 'whatsNew.seen':
            return request('PUT', '/api/onboarding/whats-new', { whatsNew: input.whatsNew });
          case 'announcement.state':
            return request('GET', '/api/announcement');
          case 'announcement.dismiss':
            if (!/^[a-f0-9]{32}$/.test(String(input.id))) throw new ApiError('ACCESS_DENIED');
            return request('POST', '/api/announcement/dismiss', { id: input.id });
          case 'announcement.image': {
            if (!/^[a-f0-9]{32}$/.test(String(input.image))) throw new ApiError('NOT_FOUND');
            return (await gatewayFetch('GET', `/api/announcement/image/${input.image}`)).blob();
          }
          case 'greeting.state':
            return request('GET', '/api/greeting');
          case 'greeting.consent':
            return request('GET', '/api/greeting/consent');
          // The AI's own memory changes (docs/memory-tool.md): the switch, a conversation's changes, and undo.
          case 'memory.auto':
            return request('GET', '/api/memories/auto');
          case 'memory.autoSet':
            return request('PUT', '/api/memories/auto', { on: input.on === true });
          case 'memory.changes': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            return request('GET', `/api/workspaces/${workspaceId}/conversations/${sessionId}/memory-changes`);
          }
          case 'memory.undo':
            return request(
              'POST',
              `/api/memories/changes/${encodeURIComponent(String(input.id ?? ''))}/undo`,
            );
          case 'greeting.answer':
            return request('PUT', '/api/greeting', { on: input.on === true });
          case 'brief.state':
            return request('GET', '/api/brief');
          case 'brief.run':
            return request('POST', '/api/brief/run', { remember: input.remember === true });
          case 'brief.dismiss':
            return request('POST', '/api/brief/dismiss');
          case 'brief.settings':
            return request('PUT', '/api/brief', {
              ...(typeof input.enabled === 'boolean' ? { enabled: input.enabled } : {}),
              ...(typeof input.time === 'string' ? { time: input.time } : {}),
              ...(input.remembered === false ? { remembered: false } : {}),
            });
          case 'schedule.list':
            return inFlight.dedupe('schedule.list', async () => {
              const listed = await request<{ tasks: ScheduledTask[]; runs: GatewayScheduledRun[] }>(
                'GET',
                '/api/schedules',
              );
              return {
                tasks: listed.tasks,
                runs: listed.runs.map(({ workspaceId, sessionId, runId: _runId, ...run }): ScheduledRun => ({
                  ...run,
                  ...(sessionId ? { conversation: conversationId(workspaceId, sessionId) } : {}),
                })),
              };
            });
          case 'schedule.save':
            return request<ScheduledTask>('POST', '/api/schedules', {
              ...(isTaskId(input.id) ? { id: input.id } : {}),
              name: String(input.name ?? ''),
              query: String(input.query ?? ''),
              schedule: String(input.schedule ?? ''),
              enabled: input.enabled !== false,
              workspaceId: typeof input.workspace === 'string' ? input.workspace : await homeWorkspace(),
            });
          case 'schedule.delete':
          case 'schedule.run':
          case 'schedule.cancel': {
            if (!isTaskId(input.id)) throw new ApiError('ACCESS_DENIED');
            if (action === 'schedule.delete') {
              await request('DELETE', `/api/schedules/${input.id}`);
              return { ok: true };
            }
            return request(
              'POST',
              `/api/schedules/${input.id}/${action === 'schedule.run' ? 'run' : 'cancel'}`,
            );
          }
          case 'aiNote.tasks':
            return request('GET', '/api/ai-notes/tasks');
          case 'aiNote.preview':
            return request('POST', '/api/ai-notes/tasks/preview', input);
          case 'aiNote.confirm':
            return request('POST', '/api/ai-notes/tasks/confirm', input, 130000);
          case 'aiNote.list':
            return request('GET', '/api/ai-notes');
          case 'aiNote.get':
            return request('GET', '/api/ai-notes/' + encodeURIComponent(String(input.id)));
          case 'aiNote.save':
            return request('POST', '/api/ai-notes', input);
          case 'aiNote.remove':
            return request(
              'DELETE',
              '/api/ai-notes/' + encodeURIComponent(String(input.id)) + '/' + Number(input.revision),
            );
          case 'aiNote.analyze':
            return request('POST', '/api/ai-notes/analyze', input, 130000);
          case 'aiNote.captions':
            return request('POST', '/api/ai-notes/captions', input, 25000);
          case 'aiNote.extract': {
            if (!(input.file instanceof Blob)) throw new ApiError('FILE_UNSUPPORTED');
            return (await gatewayFetch('POST', '/api/ai-notes/extract', { file: input.file }, 210000)).json();
          }
          case 'research.status':
            return request<{ available: boolean; leftToday: number }>('GET', '/api/research/status');
          case 'meeting.status':
            return request<{ available: boolean; minutesLeft: number }>('GET', '/api/meeting-audio/status');
          case 'meeting.start': {
            // The recording goes once to the task's Workspace (the transcript is saved there), else the home one.
            const workspaceId =
              typeof input.workspace === 'string' && /^ws_[0-9a-f]{32}$/.test(input.workspace)
                ? input.workspace
                : await homeWorkspace();
            if (!(input.file instanceof Blob)) throw new ApiError('AUDIO_FORMAT_INVALID');
            const query = new URLSearchParams({ type: String(input.type ?? '').slice(0, 100) });
            if (input.name) query.set('name', String(input.name).slice(0, 400));
            if (input.dictation === true) query.set('mode', 'dictation');
            else if (input.note === true) query.set('mode', 'note');
            const response = await gatewayFetch(
              'POST',
              `/api/workspaces/${workspaceId}/meeting-audio?${query}`,
              { file: input.file },
              // A dictation clip is at most ~1.9 MB; on a slow phone uplink (~50 KB/s) that alone takes ~40 s, so the
              // wait grows with the clip instead of cutting the upload off at a flat 30 s (seen as NETWORK_ERROR).
              input.dictation === true
                ? Math.min(120_000, 30_000 + Math.ceil(input.file.size / 50_000) * 1000)
                : 10 * 60_000,
            );
            return response.json();
          }
          case 'meeting.read':
          case 'meeting.cancel': {
            const id = String(input.id ?? '');
            if (!/^aud_[0-9a-f]{32}$/.test(id)) throw new ApiError('ACCESS_DENIED');
            return action === 'meeting.read'
              ? request('GET', `/api/meeting-audio/${id}`)
              : request('POST', `/api/meeting-audio/${id}/cancel`);
          }
          case 'receipt.status':
            return request<{ available: boolean; pictures?: boolean }>('GET', '/api/receipts/status');
          case 'receipt.history':
            return Promise.all((await request<GatewayReceipt[]>('GET', '/api/receipts')).map(toReceiptRun));
          case 'receipt.review': {
            const id = String(input.id ?? '');
            if (!isReceiptId(id)) throw new ApiError('ACCESS_DENIED');
            await request('PUT', `/api/receipts/${id}/review`, { result: input.result });
            return { ok: true };
          }
          case 'receipt.read-review': {
            const id = String(input.id ?? '');
            if (!isReceiptId(id)) throw new ApiError('ACCESS_DENIED');
            const check = await request<GatewayReceipt>('GET', `/api/receipts/${id}`);
            return check.review ? { review: check.review, reviewed_at: check.reviewedAt } : null;
          }
          case 'knowledge.list':
            return inFlight.dedupe('knowledge.list', () => request('GET', '/api/knowledge'));
          case 'learning.list':
            return inFlight.dedupe('learning.list', () => request('GET', '/api/learning'));
          case 'learning.create':
            return request('POST', '/api/learning', {
              kind: input.kind ?? 'preference',
              title: input.title,
              rule: input.rule,
              mode: input.mode ?? 'active',
            });
          case 'learning.update':
            return request('PATCH', `/api/learning/${encodeURIComponent(String(input.id ?? ''))}`, {
              action: input.action,
              ...(input.kind ? { kind: input.kind } : {}),
              ...(input.title !== undefined ? { title: input.title } : {}),
              ...(input.rule !== undefined ? { rule: input.rule } : {}),
              ...(input.revisionIndex !== undefined ? { revisionIndex: input.revisionIndex } : {}),
            });
          case 'learning.delete':
            return request('DELETE', `/api/learning/${encodeURIComponent(String(input.id ?? ''))}`);
          case 'knowledge.read':
            return request('GET', `/api/knowledge/${encodeURIComponent(String(input.id ?? ''))}`);
          case 'search.query': {
            const params = new URLSearchParams({ q: String(input.q ?? '') });
            if (typeof input.workspaceId === 'string' && input.workspaceId)
              params.set('workspaceId', input.workspaceId);
            if (typeof input.limit === 'number') params.set('limit', String(input.limit));
            return request('GET', `/api/search?${params.toString()}`);
          }
          case 'knowledge.refresh':
            return request('POST', '/api/knowledge/refresh', {});
          case 'knowledge.reset':
            return request('POST', '/api/knowledge/reset', {});
          case 'knowledge.history':
            return request('GET', '/api/admin/knowledge/history');
          case 'knowledge.source':
            return request(
              'GET',
              `/api/admin/knowledge/documents/${encodeURIComponent(String(input.id ?? ''))}`,
            );
          case 'knowledge.save': {
            const body = {
              title: input.title,
              keywords: input.keywords,
              ...(input.owner ? { owner: input.owner } : {}),
              content: input.content,
              ...(input.privacyConfirmed ? { privacyConfirmed: true } : {}),
            };
            return input.id
              ? request('PUT', `/api/admin/knowledge/documents/${encodeURIComponent(String(input.id))}`, body)
              : request('POST', '/api/admin/knowledge/documents', body);
          }
          case 'knowledge.withdraw':
            return request(
              'DELETE',
              `/api/admin/knowledge/documents/${encodeURIComponent(String(input.id ?? ''))}`,
            );
          case 'knowledge.restore':
            return request('POST', '/api/admin/knowledge/restore', { version: input.version });
          case 'adminSkills.list':
            return request('GET', '/api/admin/skills');
          case 'adminSkills.history':
            return request('GET', '/api/admin/skills/history');
          case 'adminSkills.source':
            return request('GET', `/api/admin/skills/${encodeURIComponent(String(input.key ?? ''))}`);
          case 'adminSkills.save': {
            const body = {
              key: input.key,
              title: input.title,
              description: input.description ?? '',
              instructions: input.instructions,
              ...(input.owner ? { owner: input.owner } : {}),
              teams: input.teams ?? [],
              triggers: input.triggers ?? [],
              ...(input.note ? { note: input.note } : {}),
              ...(input.privacyConfirmed ? { privacyConfirmed: true } : {}),
              ...(input.proposalId ? { proposalId: input.proposalId } : {}),
            };
            return input.isEdit
              ? request('PUT', `/api/admin/skills/${encodeURIComponent(String(input.key ?? ''))}`, body)
              : request('POST', '/api/admin/skills', body);
          }
          case 'adminSkills.proposals':
            return request('GET', '/api/admin/skill-proposals');
          case 'adminSkills.pendingCount':
            return request('GET', '/api/admin/skill-proposals/count');
          case 'adminSkills.decline':
            return request(
              'POST',
              `/api/admin/skill-proposals/${encodeURIComponent(String(input.id))}/decline`,
              {
                note: input.note,
              },
            );
          case 'adminSkills.withdraw':
            return request('DELETE', `/api/admin/skills/${encodeURIComponent(String(input.key ?? ''))}`);
          case 'adminSkills.restore':
            return request('POST', '/api/admin/skills/restore', { version: input.version });
          case 'document.preview': {
            const { workspaceId, encoded } = splitDocument(input.id);
            const preview = (await request(
              'GET',
              `/api/workspaces/${workspaceId}/files/${encoded}/preview`,
            )) as { kind?: string; app?: boolean } & Record<string, unknown>;
            // A web page the AI made runs in the Gateway's closed frame (server/src/gateway/web-apps.ts).
            return preview?.kind === 'html' && preview.app
              ? { ...preview, appUrl: `${options.baseUrl}/apps/${workspaceId}/${encoded}` }
              : preview;
          }
          // The conversation's task browser (docs/browser-actions.md): its tabs, a picture of one, the employee's
          // own take-over input and closing a tab.
          case 'browser.tabs': {
            const { workspaceId, sessionId } = splitConversation(input.sessionId);
            return request(
              'GET',
              `/api/workspaces/${workspaceId}/conversations/${encodeURIComponent(sessionId)}/browser`,
            );
          }
          case 'browser.screenshot': {
            const { workspaceId, sessionId } = splitConversation(input.sessionId);
            const response = await gatewayFetch(
              'GET',
              `/api/workspaces/${workspaceId}/conversations/${encodeURIComponent(sessionId)}/browser/${encodeURIComponent(String(input.tab ?? ''))}/screenshot`,
              undefined,
              10_000,
            );
            return response.blob();
          }
          case 'browser.input': {
            const { workspaceId, sessionId } = splitConversation(input.sessionId);
            return request(
              'POST',
              `/api/workspaces/${workspaceId}/conversations/${encodeURIComponent(sessionId)}/browser/${encodeURIComponent(String(input.tab ?? ''))}/input`,
              input.event,
            );
          }
          case 'browser.close': {
            const { workspaceId, sessionId } = splitConversation(input.sessionId);
            return request(
              'DELETE',
              `/api/workspaces/${workspaceId}/conversations/${encodeURIComponent(sessionId)}/browser/${encodeURIComponent(String(input.tab ?? ''))}`,
            );
          }
          // The Vault form in the web panel (PIN, sign-in to save, one-time code) and the person's Vault in Settings.
          case 'browser.vaultAnswer': {
            const { workspaceId, sessionId } = splitConversation(input.sessionId);
            return request(
              'POST',
              `/api/workspaces/${workspaceId}/conversations/${encodeURIComponent(sessionId)}/browser/vault/${encodeURIComponent(String(input.id ?? ''))}`,
              input.answer,
            );
          }
          case 'browser.vaultCancel': {
            const { workspaceId, sessionId } = splitConversation(input.sessionId);
            return request(
              'DELETE',
              `/api/workspaces/${workspaceId}/conversations/${encodeURIComponent(sessionId)}/browser/vault/${encodeURIComponent(String(input.id ?? ''))}`,
            );
          }
          case 'vault.state':
            return request('GET', '/api/vault');
          case 'vault.setup':
          case 'vault.unlock':
          case 'vault.lock':
          case 'vault.pin':
            return request('POST', `/api/vault/${action.slice('vault.'.length)}`, {
              ...(typeof input.pin === 'string' ? { pin: input.pin } : {}),
              ...(typeof input.newPin === 'string' ? { newPin: input.newPin } : {}),
            });
          case 'vault.reset':
            return request('DELETE', '/api/vault');
          case 'vault.save':
            return request('POST', '/api/vault/entries', input.entry);
          case 'vault.remove':
            return request('DELETE', `/api/vault/entries/${encodeURIComponent(String(input.id ?? ''))}`);
          case 'question.list': {
            const { workspaceId } = splitConversation(input.sessionId);
            const rows = await request<HostQuestion[]>('GET', `/api/workspaces/${workspaceId}/questions`);
            const normalized = rows.map((q) => ({
              ...q,
              sessionId: conversationId(workspaceId, q.sessionId),
            }));
            for (const q of normalized) openQuestions.set(q.id, q);
            notifyQuestions();
            return normalized;
          }
          case 'question.respond': {
            const { workspaceId, sessionId } = splitConversation(input.sessionId);
            const id = String(input.questionId ?? '');
            const res = await request(
              'POST',
              `/api/workspaces/${workspaceId}/questions/${encodeURIComponent(id)}`,
              {
                sessionId,
                answer: input.answer === null ? null : String(input.answer ?? ''),
              },
            );
            openQuestions.delete(id);
            notifyQuestions();
            return res;
          }
          case 'receiptPacketList':
            return request('GET', '/api/receipt-packets');
          case 'receiptPacketCreate':
            return request('POST', '/api/receipt-packets', {});
          case 'receiptPacketGet':
            return request('GET', `/api/receipt-packets/${encodeURIComponent(String(input.id ?? ''))}`);
          case 'receiptPacketSave': {
            const packet = input.packet as { id?: string } | undefined;
            if (!packet?.id) throw new ApiError('INVALID_INPUT');
            return request('PUT', `/api/receipt-packets/${encodeURIComponent(packet.id)}`, { packet });
          }
          case 'receiptPacketDelete':
            return request('DELETE', `/api/receipt-packets/${encodeURIComponent(String(input.id ?? ''))}`);
          case 'receiptPacketRemoveSource':
            return request(
              'DELETE',
              `/api/receipt-packets/${encodeURIComponent(String(input.id ?? ''))}/sources/${encodeURIComponent(String(input.sourceId ?? ''))}?revision=${Number(input.revision)}`,
            );
          case 'receiptPacketSource': {
            const response = await gatewayFetch(
              'GET',
              `/api/receipt-packets/${encodeURIComponent(String(input.id ?? ''))}/sources/${encodeURIComponent(String(input.sourceId ?? ''))}`,
              undefined,
              120_000,
            );
            return response.blob();
          }
          case 'receiptPacketRead':
            return request(
              'POST',
              `/api/receipt-packets/${encodeURIComponent(String(input.id ?? ''))}/sources/${encodeURIComponent(String(input.sourceId ?? ''))}/read`,
              {},
            );
          case 'receiptPacketImportDisbursement':
            return request(
              'POST',
              `/api/receipt-packets/${encodeURIComponent(String(input.id ?? ''))}/import-disbursement`,
              { revision: Number(input.revision) },
            );
          case 'receiptPacketPrivacyPreview':
            return request('POST', '/api/receipt-packets/privacy-preview', {
              text: String(input.text ?? ''),
            });
          case 'receiptPacketAdd': {
            const packetId = encodeURIComponent(String(input.id ?? ''));
            const files = Array.isArray(input.files)
              ? (input.files as { name: string; bytes: Uint8Array }[])
              : [];
            if (!files.length) throw new ApiError('INVALID_INPUT');
            let revision = Number(input.revision);
            let latestPacket: any = null;
            const skipped: string[] = [];
            for (const file of files) {
              try {
                const res = await gatewayFetch(
                  'POST',
                  `/api/receipt-packets/${packetId}/sources?name=${encodeURIComponent(file.name)}&revision=${revision}`,
                  { file: new Blob([new Uint8Array(file.bytes)]) },
                  120_000,
                );
                const payload = (await res.json()) as { packet: { revision: number }; skipped?: string[] };
                latestPacket = payload.packet;
                revision = latestPacket.revision;
                if (payload.skipped?.length) skipped.push(...payload.skipped);
              } catch (err) {
                if (err instanceof ApiError && err.code === 'PACKET_DUPLICATE_SOURCE') {
                  skipped.push(file.name);
                  continue;
                }
                throw err;
              }
            }
            if (!latestPacket) throw new ApiError('PACKET_DUPLICATE_SOURCE');
            return { packet: latestPacket, skipped };
          }
          case 'receiptPacketAddReview': {
            const packetId = encodeURIComponent(String(input.id ?? ''));
            const { workspaceId, encoded } = splitDocument(input.documentId);
            return request('POST', `/api/receipt-packets/${packetId}/sources`, {
              revision: Number(input.revision),
              workspaceId,
              fileName: decodeURIComponent(encoded),
              review: input.review,
            });
          }
          case 'receiptPacketExport': {
            const packetId = encodeURIComponent(String(input.id ?? ''));
            const response = await gatewayFetch(
              'POST',
              `/api/receipt-packets/${packetId}/export`,
              { json: { revision: Number(input.revision), format: String(input.format ?? '') } },
              120_000,
            );
            const disposition = response.headers.get('content-disposition') ?? '';
            const filename =
              /filename="([^"]+)"/.exec(disposition)?.[1] ||
              (String(input.format).endsWith('docx') ? 'document.docx' : 'receipt-packet.pdf');
            saveBlob(await response.blob(), filename);
            return { path: filename };
          }
          case 'claimChat.list': {
            const ws = await homeWorkspace();
            const list = await request<
              { id: string; title: string; status: string; updatedAt?: string; claimPacketId?: string }[]
            >('GET', `/api/workspaces/${ws}/conversations`);
            const mine = list.filter((c) => Boolean(c.claimPacketId));
            const runs = await request<GatewayRun[]>('GET', `/api/workspaces/${ws}/runs`).catch(() => []);
            const activeIds = new Set(runs.filter((r) => r.status === 'running').map((r) => r.sessionId));
            if (activeIds.size) {
              for (const r of runs.filter((run) => run.status === 'running')) runWorkspace.set(r.id, ws);
              follow(ws);
            }
            // The newest run of each case chat: one that failed after the last answer is shown where the answer
            // would be, so a person who left the page and came back sees what happened and can ask again.
            const latest = new Map<string, GatewayRun>();
            for (const r of runs)
              if (!latest.has(r.sessionId) || latest.get(r.sessionId)!.startedAt < r.startedAt)
                latest.set(r.sessionId, r);
            return Promise.all(
              mine.map(async (c) => {
                const msgs = await messages(ws, c.id).catch(() => []);
                const id = conversationId(ws, c.id);
                const last = latest.get(c.id);
                const answeredAt = msgs.findLast((m) => m.role === 'assistant')?.created_at ?? '';
                const failed =
                  !activeIds.has(c.id) && last?.status === 'failed' && last.startedAt > answeredAt
                    ? last.code || 'RUN_FAILED'
                    : '';
                return {
                  id,
                  connectionId: 'organization',
                  project: 'ผู้ช่วยเบิกจ่าย',
                  title: c.title || 'เรื่องเบิกจ่าย',
                  claimPacketId: c.claimPacketId,
                  status: activeIds.has(c.id) ? 'running' : failed ? 'error' : c.status || 'idle',
                  messages: [
                    ...msgs.map((m) => ({
                      role: m.role,
                      text: m.body,
                      at: m.created_at,
                      ...(m.ms ? { ms: m.ms } : {}),
                      ...(m.thinking ? { thinking: m.thinking } : {}),
                      ...(m.feedback ? { feedback: m.feedback } : {}),
                    })),
                    ...(failed ? [{ role: 'status', text: failed, at: last!.startedAt }] : []),
                  ],
                  draft: '',
                  proposals: [],
                  versions: [],
                  revision: 0,
                };
              }),
            );
          }
          case 'claimChat.open': {
            const ws = await homeWorkspace();
            const created = await request<{ sessionId: string }>(
              'POST',
              `/api/workspaces/${ws}/conversations`,
              {
                claimPacketId: String(input.packetId ?? ''),
                ...(typeof input.title === 'string' && input.title.trim()
                  ? { title: input.title.trim() }
                  : {}),
              },
            );
            return conversationId(ws, created.sessionId);
          }
          case 'claimChat.send': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            const run = await request<GatewayRun>('POST', `/api/workspaces/${workspaceId}/runs`, {
              text: String(input.text ?? ''),
              sessionId,
              claimPacketId: String(input.packetId ?? ''),
              sourceText: String(input.sourceText ?? ''),
              useMemory: false,
            });
            runWorkspace.set(run.id, workspaceId);
            follow(workspaceId);
            return run;
          }
          case 'claimChat.cancel': {
            const { workspaceId, sessionId } = splitConversation(input.id);
            const runs = await request<GatewayRun[]>('GET', `/api/workspaces/${workspaceId}/runs`);
            const active = runs.find((r) => r.sessionId === sessionId && r.status === 'running');
            if (active) await request('POST', `/api/workspaces/${workspaceId}/runs/${active.id}/cancel`);
            return { ok: true };
          }
          case 'run.start': {
            if (input.kind === 'receipt') {
              const document = String(input.document ?? '');
              const { workspaceId, encoded } = splitDocument(document);
              const copy = preparedCopies.get(document);
              const response = await gatewayFetch(
                'POST',
                `/api/workspaces/${workspaceId}/receipts?file=${encoded}`,
                copy ? { file: copy } : undefined,
                120_000,
              );
              return toReceiptRun((await response.json()) as GatewayReceipt);
            }
            const { workspaceId, sessionId } = splitConversation(input.session);
            const form = input.documentForm === undefined ? undefined : splitDocument(input.documentForm);
            // The engine reads the form from the task's own Workspace.
            if (form && form.workspaceId !== workspaceId) throw new ApiError('ACCESS_DENIED');
            const pictures = Array.isArray(input.images) && input.images.length > 0;
            const run = await request<GatewayRun>(
              'POST',
              `/api/workspaces/${workspaceId}/runs`,
              {
                text: String(input.message ?? ''),
                sessionId,
                ...(typeof input.skill === 'string' && input.skill ? { skill: input.skill } : {}),
                ...(isDocumentTool(input.documentTool) ? { documentTool: input.documentTool } : {}),
                ...(isDocumentTool(input.documentTool) &&
                typeof input.documentVariant === 'string' &&
                /^[a-z]{1,20}$/.test(input.documentVariant)
                  ? { documentVariant: input.documentVariant }
                  : {}),
                ...(form ? { documentForm: decodeURIComponent(form.encoded) } : {}),
                ...(input.documentInvitation ? { documentInvitation: input.documentInvitation } : {}),
                useMemory: input.useMemory === true,
                ...(input.aiSource !== undefined ? { aiSource: input.aiSource } : {}),
                ...(isRunEffort(input.effort) ? { effort: input.effort } : {}),
                ...(typeof input.googleConsent === 'boolean' ? { useGoogle: input.googleConsent } : {}),
                ...(pictures ? { images: input.images } : {}),
                ...(input.continuePlan === true ? { continuePlan: true } : {}),
                ...(input.workflow === 'plan' || input.workflow === 'execute' || input.workflow === 'research'
                  ? { workflow: input.workflow }
                  : {}),
              },
              // Pictures of a scanned PDF can be several megabytes on a slow connection.
              pictures ? 120_000 : undefined,
            );
            runWorkspace.set(run.id, workspaceId);
            follow(workspaceId);
            return toRun(run);
          }
          case 'document.create': {
            if (input.parent) {
              // A receipt's prepared copy stays in this tab and goes with the check (see preparedCopies).
              const original = String(input.parent);
              splitDocument(original);
              const path = `copy:${crypto.randomUUID()}`;
              pendingCopies.set(path, original);
              return { id: path, object_path: path, status: 'uploading' } as DocumentRecord;
            }
            // Nothing is stored until the file itself arrives (upload); the Gateway names it safely then. A file attached in
            // a task goes to that task's Workspace, so its AI can read it; anything else to the home Workspace.
            const workspaceId =
              typeof input.workspace === 'string' && /^ws_[0-9a-f]{32}$/.test(input.workspace)
                ? input.workspace
                : await homeWorkspace();
            const path = `pending:${crypto.randomUUID()}`;
            const name = String(input.name ?? '').slice(0, 400);
            pendingUploads.set(path, { workspaceId, name });
            const me = await whoAmI();
            return {
              ...documentRecord(workspaceId, me.userId, {
                name,
                bytes: Number(input.bytes) || 0,
                modifiedAt: new Date().toISOString(),
                mime: String(input.mime ?? ''),
              }),
              id: path,
              object_path: path,
              status: 'uploading',
            } satisfies DocumentRecord;
          }
          case 'document.commit': {
            if (String(input.id).startsWith('copy:')) return { id: String(input.id), status: 'ready' };
            const saved = pendingUploads.get(String(input.id))?.saved;
            if (!saved) throw new ApiError('UPLOAD_FAILED');
            pendingUploads.delete(String(input.id));
            return saved;
          }
          case 'document.delete': {
            const id = String(input.id ?? '');
            if (id.startsWith('copy:')) {
              pendingCopies.delete(id);
              return { ok: true };
            }
            preparedCopies.delete(id);
            const pending = pendingUploads.get(id);
            if (pending) {
              pendingUploads.delete(id);
              if (!pending.saved) return { ok: true };
            }
            const { workspaceId, encoded } = splitDocument(pending?.saved?.id ?? id);
            await request('DELETE', `/api/workspaces/${workspaceId}/files/${encoded}`);
            fileCache.delete(`${workspaceId}/${encoded}`);
            return { ok: true };
          }
          case 'skill.read':
            return request<Skill>('GET', `/api/skills/${encodeURIComponent(String(input.key ?? ''))}`);
          case 'skill.import':
            return request<Skill>('POST', '/api/skills/personal', {
              text: input.text,
              fileName: input.fileName,
            });
          case 'skill.draft':
            return request(
              'POST',
              '/api/skills/personal/draft',
              { task: input.task, steps: input.steps, example: input.example },
              190_000,
            );
          case 'skill.fix':
            return request(
              'POST',
              `/api/skills/personal/${encodeURIComponent(String(input.key))}/fix`,
              {},
              190_000,
            );
          case 'skill.save':
            return request('PUT', `/api/skills/personal/${encodeURIComponent(String(input.key))}`, {
              text: input.text,
              digest: input.digest,
            });
          case 'skill.remove':
            return request('DELETE', `/api/skills/personal/${encodeURIComponent(String(input.key))}`);
          case 'skill.propose':
            return request('POST', `/api/skills/personal/${encodeURIComponent(String(input.key))}/proposal`, {
              digest: input.digest,
            });
          case 'run.read': {
            const id = String(input.id);
            if (isReceiptId(id))
              return toReceiptRun(await request<GatewayReceipt>('GET', `/api/receipts/${id}`));
            const workspaceId = runWorkspace.get(id);
            if (!workspaceId) throw new ApiError('ACCESS_DENIED');
            // While the event stream is live and has not ended this run, a status read under 6 s old still holds:
            // the text comes from events, and the run's end (an event) makes the next read go to the Gateway.
            const recent = runReads.get(id);
            if (recent && liveStreams.has(workspaceId) && !finished.has(id) && Date.now() - recent.at < 6000)
              return toRun(recent.run);
            const run = await request<GatewayRun>('GET', `/api/workspaces/${workspaceId}/runs/${id}`);
            if (run.status === 'running') {
              runReads.set(id, { at: Date.now(), run });
              follow(workspaceId);
              return toRun(run);
            }
            runReads.delete(id);
            let done = finished.get(id);
            if (!done && run.status === 'done') {
              // The event was missed (another tab, a reset): the answer is the conversation's last reply.
              const last = (await messages(workspaceId, run.sessionId))
                .filter((m) => m.role === 'assistant')
                .at(-1);
              done = { answer: last?.body, sources: [] };
            }
            finished.set(id, done ?? { sources: [] });
            return toRun(
              run,
              run.status === 'done'
                ? { text: done?.answer ?? '', sources: (done?.sources ?? []).map(source) }
                : null,
            );
          }
          case 'run.cancel': {
            const id = String(input.id);
            const workspaceId = runWorkspace.get(id);
            if (!workspaceId) throw new ApiError('ACCESS_DENIED');
            await request('POST', `/api/workspaces/${workspaceId}/runs/${id}/cancel`);
            return { ok: true };
          }
          case 'push.config':
            return request('GET', '/api/push/config');
          case 'push.subscribe':
            return request('POST', '/api/push/subscriptions', {
              endpoint: input.endpoint,
              keys: input.keys,
              ...(typeof input.label === 'string' && input.label ? { label: input.label } : {}),
            });
          case 'push.preferences':
            return request('PATCH', '/api/push/preferences', input);
          case 'push.unsubscribe':
            return request(
              'DELETE',
              '/api/push/subscriptions',
              input.endpoint ? { endpoint: input.endpoint } : {},
            );
          case 'push.test':
            return request('POST', '/api/push/test', {});
          default:
            throw new ApiError('CLOUD_NOT_AVAILABLE');
        }
      })();
      return result as T;
    },
  };
}
