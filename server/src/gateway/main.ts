// Gateway entry: npm run gateway (behind the HTTPS reverse proxy; listens on loopback by default).
// Settings come from the environment only; the provider key never reaches a browser, a prompt or a Workspace file.
import { mkdir } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { browserActionToken, gatewaySidecarTokens, ocrToken, withOcrAuth } from '../sidecar-auth-config.ts';
import { BrowserActions } from './browser-actions.ts';
import { WebVault } from './vault.ts';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RuntimeManager } from '../workspace/manager.ts';
import {
  probeRuntimeNetwork,
  probeRuntimeSandbox,
  processDriver,
  runtimeSandboxConfig,
} from '../workspace/process-driver.ts';
import { runtimeNetworkConfig } from '../workspace/network-broker.ts';
import { LocalProviderGrant } from '../workspace/contract.ts';
import { AdminPolicyStore } from './admin-policy.ts';
import { fileAudit } from './audit.ts';
import { internalTokens } from '../ai-proxy/internal-token.ts';
import { googleIdTokenAuth, type Authenticator } from './auth.ts';
import { createGateway } from './http.ts';
import { FeedbackService } from './feedback.ts';
import { FeedbackStore } from './feedback-store.ts';
import { QuotaStore } from './quota-store.ts';
import { DEFAULT_SESSION_TTL_DAYS, SessionStore } from './sessions.ts';
import { ResearchLimits, researchLimitsFromEnv } from './research-limits.ts';
import { DEFAULT_QUOTAS, RunService } from './runs.ts';
import { RunStore } from './run-store.ts';
import { skillLibrary } from './skills.ts';
import { SkillPublisher } from './skill-publisher.ts';
import { PersonalSkillStore } from './personal-skills.ts';
import { DEFAULT_FILE_LIMITS, FileStore } from './files.ts';
import { MemoryStore } from './memories.ts';
import { MemoryTool, memoryAutoDefault } from './memory-tool.ts';
import { AiNotes } from './ai-notes.ts';
import { SkillProposalStore } from './skill-proposals.ts';
import { SkillWriter } from './skill-writer.ts';
import { formatSkillProposalAlert, readTelegramConfig, sendTelegramMessage } from './telegram.ts';
import { LearningStore } from './learning.ts';
import { ProfileStore, runPreferences } from './profiles.ts';
import { PushService } from './push.ts';
import { OnboardingStore } from './onboarding.ts';
import { GreetingService } from './greetings.ts';
import { AssistantPrep } from './assistant-prep.ts';
import { OrgCalendar } from './org-calendar.ts';
import { ReceiptService } from './receipts.ts';
import { DEFAULT_MINUTES_PER_DAY, MeetingAudioService } from './meeting-audio.ts';
import { ReceiptPacketService } from './receipt-packets.ts';
import { SIDECAR_BACKGROUND_WAIT_MS, SIDECAR_WAIT_MS, SidecarQueue } from './sidecar-queue.ts';
import { SearchService } from './search.ts';
import { KnowledgeService } from './knowledge.ts';
import { ScheduleService } from './schedules.ts';
import { GoogleService } from './google.ts';
import { MorningBriefService } from './morning-brief.ts';
import { ActiveAssistant } from './active-assistant.ts';
import { fileInvites } from './invites.ts';
import { domainJoin, parseJoinDomains } from './domain-join.ts';
import { systemStatus } from './system-status.ts';
import { Presence } from './presence.ts';
import { PhotoCache } from './photos.ts';
import { bangkokDay } from './thai-time.ts';
import { probePythonSandbox, PythonSandbox, pythonSandboxConfig } from './python-sandbox.ts';
import { webAppsEnabled } from './web-apps.ts';
import { loadConnectorConfig, McpConnectors } from './mcp-connectors.ts';

const env = (name: string, fallback?: string) => {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    console.error(`ต้องตั้ง ${name}`);
    process.exit(2);
  }
  return value;
};
const list = (value: string) =>
  new Set(
    value
      .split(/[\s,]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );
const number = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1) {
    console.error(`${name} ต้องเป็นจำนวนเต็มบวก`);
    process.exit(2);
  }
  return value;
};

// Fail before creating stores or starting listeners when production credentials are missing.
const { browserToken, webSearchToken } = gatewaySidecarTokens(process.env);
// The Thai OCR refuses callers without this shared token (deploy/thai-ocr/step_ocr_auth.py); never sent to a runtime.
const ocrAuthToken = ocrToken(process.env);
// The task browser (docs/browser-actions.md): STEP_BROWSER_ACTIONS=admins (a trial) or all; unset/off = read-only.
const browserActionsMode = (() => {
  const value = (process.env.STEP_BROWSER_ACTIONS ?? 'off').trim().toLowerCase();
  if (!['off', 'admins', 'all'].includes(value)) {
    console.error('STEP_BROWSER_ACTIONS ต้องเป็น off, admins หรือ all');
    process.exit(2);
  }
  return value as 'off' | 'admins' | 'all';
})();
const browserActionsToken = browserActionsMode === 'off' ? undefined : browserActionToken(process.env);
const browserFilesOn = (() => {
  const value = (process.env.STEP_BROWSER_FILES ?? 'off').trim().toLowerCase();
  if (!['off', 'on'].includes(value)) {
    console.error('STEP_BROWSER_FILES ต้องเป็น off หรือ on');
    process.exit(2);
  }
  return value === 'on';
})();
// Web pages the AI writes, opened in the chat (docs/web-apps.md). Needs the reverse proxy's /gateway/apps/ block.
const webAppsOn = (() => {
  try {
    return webAppsEnabled(process.env);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
})();
if (webAppsOn) console.log('Web pages: on');
if (browserActionsMode !== 'off' && (!browserActionsToken || !process.env.STEP_BROWSER_URL?.trim())) {
  console.error('STEP_BROWSER_ACTIONS เปิดได้เมื่อตั้ง STEP_BROWSER_URL และ STEP_BROWSER_ACTION_TOKEN');
  process.exit(2);
}
const dataRoot = resolve(env('STEP_DATA_ROOT'));
await mkdir(dataRoot, { recursive: true, mode: 0o700 });
// Runs per user per day, kept across restarts so a restart does not hand everyone a fresh day.
const quotaStore = new QuotaStore(join(dataRoot, 'gateway-quotas.sqlite'));
const runStore = new RunStore(join(dataRoot, 'gateway-runs.sqlite'));
const sessionTtlDays = number('STEP_SESSION_TTL_DAYS', DEFAULT_SESSION_TTL_DAYS);
if (sessionTtlDays > 90) {
  console.error('STEP_SESSION_TTL_DAYS ต้องอยู่ระหว่าง 1 ถึง 90');
  process.exit(2);
}
const sessionStore = new SessionStore(join(dataRoot, 'gateway-sessions.sqlite'), {
  ttlMs: sessionTtlDays * 86_400_000,
});
const feedbackStore = new FeedbackStore(join(dataRoot, 'gateway-feedback.sqlite'));
const skillProposals = new SkillProposalStore(join(dataRoot, 'gateway-skill-proposals.sqlite'));
const telegram = readTelegramConfig();
if (telegram) console.log('Telegram admin alerts enabled');
const invitesFile = resolve(env('STEP_INVITES_FILE'));
const aiKey = process.env.STEP_AI_KEY;
// With the organization AI gateway (npm run ai-gateway) each runtime gets a token in its owner's name instead of a
// shared key, so its AI use counts against that person's and department's monthly cap.
const internalSecret = process.env.STEP_AI_INTERNAL_SECRET;
const tokens = internalSecret ? internalTokens(internalSecret) : undefined;
/** Email of each signed-in user id, filled in by every authenticated request (a runtime only starts on one). */
const emails = new Map<string, string>();
const runtimeToken = (ownerId: string) => {
  if (!tokens) return aiKey ? { token: aiKey } : {};
  const email = emails.get(ownerId);
  if (!email) throw new Error('PROVIDER_NOT_CONNECTED');
  return { token: tokens.sign({ userId: ownerId, email }) };
};

// Official-document work uses the organization's document model (step-long), as Desktop does on "AI ขององค์กร". On with
// the organization's AI gateway; STEP_AI_DOCUMENT_MODEL=none keeps every run on STEP_AI_MODEL.
const documentModel =
  tokens && process.env.STEP_AI_DOCUMENT_MODEL?.trim() !== 'none' ? 'step-long' : undefined;
// The answer length the AI gateway allows for STEP_AI_MODEL (its maxOutputTokens); unset keeps the engine's 8,192.
const aiMaxOutputTokens = process.env.STEP_AI_MAX_OUTPUT_TOKENS
  ? Math.min(Math.max(number('STEP_AI_MAX_OUTPUT_TOKENS', 8192), 256), 65_536)
  : undefined;
// The context window of the organization's models (their contextWindow in ai-gateway.json; with two models, the smaller).
// When the organization AI gateway is active and STEP_AI_CONTEXT_WINDOW is unset, default to 128,000 tokens so long
// drafts and TOR tasks are not cut early at the engine's unknown-model 48,000 fallback (PERF-004).
const aiContextWindow = process.env.STEP_AI_CONTEXT_WINDOW
  ? Math.min(Math.max(number('STEP_AI_CONTEXT_WINDOW', 128_000), 16_384), 2_000_000)
  : tokens
    ? 128_000
    : undefined;
// The organization models set to nativeTools in the AI gateway's settings (e.g. STEP_AI_NATIVE_TOOLS=step-chat): runs on
// them ask for several tools in one reply. Unset = tool requests stay step-tool text.
const nativeToolModels = (process.env.STEP_AI_NATIVE_TOOLS ?? '')
  .split(',')
  .map((id) => id.trim())
  .filter((id) => /^[a-z0-9][a-z0-9._-]{0,62}$/.test(id))
  .slice(0, 8);
// Of those, the models whose runs use the native tool loop (STEP_AI_NATIVE_TOOL_LOOP=step-chat, as nativeToolLoop marks
// them in the AI gateway's settings): one function per tool, results as tool messages. A model not in
// STEP_AI_NATIVE_TOOLS is ignored here, as the gateway lists the loop only with native tool calls.
const nativeToolLoopModels = (process.env.STEP_AI_NATIVE_TOOL_LOOP ?? '')
  .split(',')
  .map((id) => id.trim())
  .filter((id) => nativeToolModels.includes(id));
const grant = (ownerId: string) => ({
  baseUrl: env('STEP_AI_BASE_URL'),
  model: env('STEP_AI_MODEL'),
  ...(documentModel ? { documentModel } : {}),
  ...(nativeToolModels.length ? { nativeToolModels } : {}),
  ...(nativeToolLoopModels.length ? { nativeToolLoopModels } : {}),
  ...(aiMaxOutputTokens ? { maxOutputTokens: aiMaxOutputTokens } : {}),
  ...(aiContextWindow ? { contextWindow: aiContextWindow } : {}),
  ...(browserToken ? { browserToken } : {}),
  ...(webSearchToken ? { webSearchToken } : {}),
  ...(browserActions?.enabledFor(ownerId) ? { browserActions: true } : {}),
  ...(pythonSandbox?.enabled() ? { python: true } : {}),
  ...(browserActions?.filesFor(ownerId) ? { browserFiles: true } : {}),
  ...(webAppsOn ? { webApps: true } : {}),
  ...(mcpConnectors ? { connectors: mcpConnectors.list() } : {}),
  ...runtimeToken(ownerId),
});
const localUrl = process.env.STEP_LOCAL_AI_BASE_URL;
const localModel = process.env.STEP_LOCAL_AI_MODEL;
const localKey = process.env.STEP_LOCAL_AI_KEY;
const localAi = (() => {
  if (!localUrl && !localModel && !localKey) return undefined;
  const parsed = LocalProviderGrant.safeParse({ baseUrl: localUrl, model: localModel, token: localKey });
  if (!parsed.success) {
    console.error(
      'Local LLM: ตั้ง STEP_LOCAL_AI_BASE_URL เป็น http://127.0.0.1:<port>/v1 และตั้ง STEP_LOCAL_AI_MODEL',
    );
    process.exit(2);
  }
  return parsed.data;
})();
// Each Workspace runtime in its own sandbox (docs/runtime-sandbox.md). Asked for and not working = refuse to start.
const runtimeSandbox = (() => {
  try {
    return runtimeSandboxConfig(process.env);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
})();
if (runtimeSandbox.sandbox === 'none') {
  console.warn('STEP_RUNTIME_SANDBOX=none: runtime ของแต่ละ Workspace ไม่ได้แยกระดับ OS (ใช้ได้เฉพาะทดลอง)');
} else {
  const probe = probeRuntimeSandbox(runtimeSandbox.sandbox, runtimeSandbox.limits);
  if (!probe.ok) {
    console.error(`STEP_RUNTIME_SANDBOX=${runtimeSandbox.sandbox} เปิดไม่ได้: ${probe.detail}`);
    process.exit(2);
  }
  console.log(`Runtime sandbox: ${runtimeSandbox.sandbox} (${JSON.stringify(runtimeSandbox.limits)})`);
}
// Each runtime's network (docs/runtime-sandbox.md): host = the machine's own (as before), isolated = a namespace of its
// own that reaches only the registered services, public web and DNS through the Gateway. Isolated and not working =
// refuse to start; never fall back to the host network.
const runtimeNetwork = await (async () => {
  let network: ReturnType<typeof runtimeNetworkConfig>;
  try {
    network = runtimeNetworkConfig(process.env, runtimeSandbox.sandbox);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
  if (network.mode === 'host') {
    if (runtimeSandbox.sandbox !== 'none')
      console.warn('Runtime network: host (runtime ยังต่อบริการบนเครื่องและ LAN ได้ ห้ามเชื่อมระบบ MIS)');
    return network;
  }
  const probe = await probeRuntimeNetwork(runtimeSandbox.sandbox, runtimeSandbox.limits, network);
  if (!probe.ok) {
    console.error(`STEP_RUNTIME_NETWORK=isolated เปิดไม่ได้: ${probe.detail}`);
    process.exit(2);
  }
  console.log(
    `Runtime network: isolated (${network.services.map((s) => s.id).join(', ')}; public web ${network.publicWeb ? 'on' : 'off'})`,
  );
  return network;
})();
// The AI's Python in a closed box (docs/python-sandbox.md). Off unless STEP_PYTHON_SANDBOX is set. A box that cannot
// start or leaks keeps the tool off and says why; the Gateway itself still starts.
const pythonConfig = (() => {
  try {
    const config = pythonSandboxConfig(process.env);
    if (config.mode === 'bwrap' && process.env.STEP_REQUIRE_RUNTIME_SANDBOX === '1')
      throw new Error('STEP_PYTHON_SANDBOX=bwrap ไม่มีเพดานหน่วยความจำ ใช้ systemd บนเครื่องจริง');
    return config;
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
})();
let pythonReady = false;
if (pythonConfig.mode !== 'off') {
  const probe = await probePythonSandbox(pythonConfig.mode, pythonConfig.home, pythonConfig.limits);
  if (probe.ok) {
    pythonReady = true;
    console.log(`Python sandbox: ${pythonConfig.mode} (Thai font: ${probe.thaiFont ?? 'none'})`);
  } else {
    console.error(
      `STEP_PYTHON_SANDBOX=${pythonConfig.mode} เปิดไม่ได้ จึงปิดเครื่องมือ Python ไว้: ${probe.detail}`,
    );
  }
}
// Each Workspace may grow to its own MemoryMax, so a count alone can promise more memory than the machine has. A new one
// starts only while this much stays free (default: a tenth of the machine's memory, 0 = off). freemem() is the kernel's
// MemAvailable on Linux: the whole machine, not this service's own limit.
const minFreeMb =
  process.env.STEP_MIN_FREE_MEMORY_MB === '0'
    ? 0
    : number('STEP_MIN_FREE_MEMORY_MB', Math.floor(totalmem() / 2 ** 20 / 10));
const manager = new RuntimeManager({
  dataRoot,
  driver: processDriver({ ...runtimeSandbox, network: runtimeNetwork }),
  maxRunning: number('STEP_MAX_RUNNING', 8),
  memoryRoom: () => freemem() / 2 ** 20 >= minFreeMb,
  queueTimeoutMs: number('STEP_RUNTIME_QUEUE_TIMEOUT_MS', 30_000),
  maxQueued: number('STEP_RUNTIME_QUEUE_MAX', 64),
  idleMs: number('STEP_IDLE_MINUTES', 30) * 60_000,
  // Opening the app starts the first Workspace while under this share of STEP_MAX_RUNNING is taken (0 = off).
  prewarmShare:
    process.env.STEP_RUNTIME_PREWARM_PERCENT === '0' ? 0 : number('STEP_RUNTIME_PREWARM_PERCENT', 80) / 100,
  grant: (ownerId) => ({ ...grant(ownerId), local: localAi }),
});
const audit = fileAudit(dataRoot);
const quotas = {
  workspacesPerUser: number('STEP_QUOTA_WORKSPACES', DEFAULT_QUOTAS.workspacesPerUser),
  activeRunsPerUser: number('STEP_QUOTA_ACTIVE_RUNS', DEFAULT_QUOTAS.activeRunsPerUser),
  runsPerUserPerDay: number('STEP_QUOTA_DAILY_RUNS', DEFAULT_QUOTAS.runsPerUserPerDay),
};
const adminPolicy = new AdminPolicyStore(dataRoot);
/** When each person was last written down as seen; at most once every few minutes, not on every request. */
const lastSeen = new Map<string, number>();
const SEEN_EVERY_MS = 5 * 60_000;
/** The Google name and photo last written per person, so a sign-in rewrites them only when they changed. */
const googleProfiles = new Map<string, string>();
function recordIdentity(who: { userId: string; email: string; name?: string; picture?: string }) {
  emails.set(who.userId, who.email);
  const at = Date.now();
  const google = who.name || who.picture ? JSON.stringify([who.name ?? '', who.picture ?? '']) : '';
  if (google && googleProfiles.get(who.userId) !== google) {
    googleProfiles.set(who.userId, google);
    lastSeen.set(who.userId, at);
    try {
      quotaStore.profile(who.userId, who.email, new Date(at).toISOString(), who);
    } catch {
      // The page shows the person's initial instead; signing in never fails because of it.
    }
  } else if (at - (lastSeen.get(who.userId) ?? 0) >= SEEN_EVERY_MS) {
    lastSeen.set(who.userId, at);
    try {
      quotaStore.seen(who.userId, who.email, new Date(at).toISOString());
    } catch {
      // The member page shows an older time; signing in never fails because of it.
    }
  }
}
function remember(authenticate: Authenticator): Authenticator {
  return async (authorization) => {
    const who = await authenticate(authorization);
    if (who) recordIdentity(who);
    return who;
  };
}

const runs = new RunService(
  manager,
  audit,
  quotas,
  Date.now,
  quotaStore,
  (_actor, email) => adminPolicy.effectiveQuotas(email, quotas),
  runStore,
);
// The organization's Thai OCR on this machine (docs/receipts.md); unset means receipts cannot be checked here.
const ocrUrl = process.env.STEP_OCR_URL || undefined;
if (ocrUrl && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(ocrUrl)) {
  console.error('STEP_OCR_URL ต้องเป็น http://127.0.0.1:<port> บนเครื่องนี้');
  process.exit(2);
}
// The organization's meeting transcriber on this machine (deploy/thai-asr); unset means recording is not offered.
const asrSocket = process.env.STEP_ASR_SOCKET || undefined;
if (asrSocket && !asrSocket.startsWith('/')) {
  console.error(
    'STEP_ASR_SOCKET ต้องเป็นที่อยู่เต็มของ socket บนเครื่องนี้ เช่น /home/<user>/step-thai-asr/run/asr.sock',
  );
  process.exit(2);
}
const domains = list(env('STEP_ALLOWED_DOMAINS'));
const invites = fileInvites(invitesFile, domains);
const invited = () => invites.list();
// Organization domains whose staff may sign in to the web without an invite (domain-join.ts); unset = invites only.
const joinDomains = (() => {
  try {
    return parseJoinDomains(process.env.STEP_JOIN_DOMAINS, domains);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
})();
if (joinDomains.size) console.log(`Join without invite: ${[...joinDomains].join(', ')}`);
const admins = list(process.env.STEP_ADMINS ?? '');
// Saved web sign-ins come with the task browser: no browser, no Vault (STEP_WEB_VAULT=off turns it off alone).
const vault =
  browserActionsToken && (process.env.STEP_WEB_VAULT ?? 'on').trim() !== 'off'
    ? new WebVault(dataRoot)
    : undefined;
const browserActions = browserActionsToken
  ? new BrowserActions({
      ...(vault ? { vault } : {}),
      url: process.env.STEP_BROWSER_URL!.trim(),
      token: browserActionsToken,
      mode: browserActionsMode === 'all' ? 'all' : 'owner',
      audit,
      activeRun: (ownerId, workspaceId, sessionId) => runs.browserRun(ownerId, workspaceId, sessionId),
      confirm: (ownerId, workspaceId, sessionId, runId, input) =>
        runs.confirmHostAction(ownerId, workspaceId, sessionId, runId, input),
      isAdmin: (ownerId) => admins.has(emails.get(ownerId) ?? ''),
      policyAllows: () => adminPolicy.readSync().tools.webBrowser,
      actionsPerDay: number('STEP_BROWSER_ACTIONS_PER_DAY', 400),
      // Attaching Workspace files to web forms and keeping downloads: off unless STEP_BROWSER_FILES=on.
      fileActions: browserFilesOn,
      files: {
        read: (ownerId, workspaceId, name, limit) => files.read(ownerId, workspaceId, name, limit),
        save: (ownerId, workspaceId, name, bytes) => files.saveBytes(ownerId, workspaceId, name, bytes),
      },
      privacy: (text) => privacy.evaluatePrivacyGate(text),
    })
  : undefined;
const pythonSandbox =
  pythonReady && pythonConfig.mode !== 'off'
    ? new PythonSandbox({
        mode: pythonConfig.mode,
        home: pythonConfig.home,
        limits: pythonConfig.limits,
        maxRunning: pythonConfig.maxRunning,
        runsPerDay: pythonConfig.runsPerDay,
        audit,
        activeRun: (ownerId, workspaceId, sessionId) => runs.toolRun(ownerId, workspaceId, sessionId),
        policyAllows: () => adminPolicy.readSync().tools.python,
      })
    : undefined;
if (browserActions)
  console.log(
    `Task browser: ${browserActionsMode}${vault ? ' (Vault on)' : ''}${browserFilesOn ? ' (files on)' : ''}`,
  );
const profiles = new ProfileStore(dataRoot);
const push = new PushService({
  dataRoot,
  audit,
  vapidPublicKey: process.env.STEP_VAPID_PUBLIC_KEY,
  vapidPrivateKey: process.env.STEP_VAPID_PRIVATE_KEY,
  vapidSubject: process.env.STEP_VAPID_SUBJECT,
  enabled: process.env.STEP_PUSH !== 'off',
});
runs.setNotifier((userId, kind) => void push.notify(userId, kind));
// Deep Research (docs/deep-research.md) searches through the organization's own search front; none means not offered.
const research = process.env.STEP_WEB_SEARCH_URL?.trim()
  ? new ResearchLimits(researchLimitsFromEnv())
  : undefined;
if (research) {
  runs.setResearchLimits(research);
  const { perDay } = research.status('');
  console.log(perDay ? `Deep Research: ${perDay} a day per person` : 'Deep Research: off');
}
const memories = new MemoryStore(dataRoot);
const learning = new LearningStore(dataRoot);
// Desktop's privacy gate, from the same Harness checkout the runtimes use (engine.ts HARNESS_ROOT).
const privacy = await import(
  pathToFileURL(resolve(import.meta.dirname, '../../../harness/src/modules/privacy/index.js')).href
);
// The AI keeps people's own memories during a chat (docs/memory-tool.md). STEP_MEMORY_TOOL=off removes the tool;
// STEP_MEMORY_AUTO=off leaves each person's switch off until they turn it on (default: on until they turn it off).
const memoryTool =
  process.env.STEP_MEMORY_TOOL === 'off'
    ? undefined
    : new MemoryTool({
        memories,
        dataRoot,
        privacy: (text) => privacy.evaluatePrivacyGate(text),
        defaultOn: memoryAutoDefault(process.env.STEP_MEMORY_AUTO),
      });
console.log(
  `Memory tool: ${memoryTool ? (memoryAutoDefault(process.env.STEP_MEMORY_AUTO) ? 'on by default' : 'off until each person turns it on') : 'off'}`,
);
const schedules = new ScheduleService({
  dataRoot,
  runs,
  workspace: (actor, workspaceId) => manager.get(actor, workspaceId),
  privacy: (text) => privacy.evaluatePrivacyGate(text),
  invited: async (email) => (await invited()).has(email),
  remember: (userId, email) => emails.set(userId, email),
  preferences: async (userId) => runPreferences(await profiles.get(userId)),
  audit,
});
await schedules.start();
// People's own Google accounts, read-only (docs/google.md). Unset client id = Google is not offered here.
const googleClientId = process.env.STEP_GOOGLE_WORKSPACE_CLIENT_ID || undefined;
const google = googleClientId
  ? new GoogleService({
      dataRoot,
      clientId: googleClientId,
      clientSecret: env('STEP_GOOGLE_WORKSPACE_CLIENT_SECRET'),
      redirectUri:
        process.env.STEP_GOOGLE_REDIRECT_URI || `${env('STEP_APP_ORIGIN')}/gateway/api/google/callback`,
      tokenKey: (() => {
        const key = Buffer.from(env('STEP_GOOGLE_TOKEN_KEY'), 'base64');
        if (key.length !== 32) {
          console.error('STEP_GOOGLE_TOKEN_KEY ต้องเป็น base64 ของ 32 ไบต์ (openssl rand -base64 32)');
          process.exit(2);
        }
        return key;
      })(),
      audit,
    })
  : undefined;
// Per-file and per-person limits in MB; documents live in each Workspace's files folder.
const files = new FileStore(manager, {
  fileBytes: number('STEP_FILE_MAX_MB', DEFAULT_FILE_LIMITS.fileBytes / 1048576) * 1048576,
  userBytes: number('STEP_STORAGE_PER_USER_MB', DEFAULT_FILE_LIMITS.userBytes / 1048576) * 1048576,
});
const listUserWorkspaceFiles = async (userId: string) => {
  const workspaces = await manager.list(userId).catch(() => []);
  const collected: { name: string; workspaceId: string; modifiedAt?: string }[] = [];
  for (const ws of workspaces.slice(0, 6)) {
    const listed = await files.list(userId, ws.id).catch(() => []);
    for (const file of listed) {
      collected.push({ name: file.name, workspaceId: ws.id, modifiedAt: file.modifiedAt });
    }
  }
  return collected.sort((a, b) => (b.modifiedAt ?? '').localeCompare(a.modifiedAt ?? '')).slice(0, 30);
};
const orgCalendar = new OrgCalendar(dataRoot);
const assistant =
  process.env.STEP_ASSISTANT_ACTIVE === 'on'
    ? new ActiveAssistant({
        dataRoot,
        orgCalendar,
        ...(google ? { google } : {}),
        googleWriteAllowed: () => adminPolicy.readSync().tools.googleWrite,
        invited: async (email) => (await invited()).has(email),
        audit,
        listWorkspaceFiles: listUserWorkspaceFiles,
        onNotify: (userId) => void push.notify(userId, 'proactive'),
        // AI drafts for email cards and points for meeting cards: STEP_ASSISTANT_PREP=on, and each person's own switch.
        ...(process.env.STEP_ASSISTANT_PREP === 'on'
          ? {
              prep: new AssistantPrep({
                dataRoot,
                ai: grant,
                privacy: (text) => privacy.evaluatePrivacyGate(text),
                audit,
                onUrgent: (userId) => void push.notify(userId, 'proactive'),
              }),
            }
          : {}),
      })
    : undefined;
const desktopAssistantClient = process.env.STEP_ASSISTANT_DESKTOP_CLIENT_ID;
const knowledge = new KnowledgeService({ dataRoot });
// Knowledge managed from the web still follows the Harness this Gateway is pinned to, so a deploy brings its updates.
void knowledge
  .followHarness()
  .then((result) => {
    if (result)
      console.log(
        `knowledge: version ${result.version} follows the Harness (${result.changed.length} files)`,
      );
  })
  .catch((error) => console.error('knowledge: could not follow the Harness', (error as Error).message));
const skillPublisher = new SkillPublisher({ dataRoot });
await skillPublisher.recoverProposals(skillProposals);
const skills = skillLibrary(undefined, skillPublisher);
const search = new SearchService({
  knowledge,
  skills,
  files,
  directoryMembers: async () => {
    const today = bangkokDay();
    const activeAccounts = quotaStore.accounts(today, 90);
    const members: { id: string; name: string; team?: string }[] = [];
    for (const acc of activeAccounts) {
      const profile = await profiles.get(acc.userId).catch(() => null);
      const name = profile?.display_name?.trim() || acc.name?.trim();
      if (!name) continue;
      members.push({
        id: acc.userId,
        name,
        ...(profile?.team?.trim() ? { team: profile.team.trim() } : {}),
      });
    }
    return members;
  },
});
// Apps outside Google (docs/mcp-connectors.md): the administrator's list of MCP servers, in a file outside the
// repository. Unset = no apps. A wrong file or a missing secret stops the Gateway with the reason.
const mcpConnectors = (() => {
  const path = process.env.STEP_MCP_CONNECTORS;
  if (!path) return undefined;
  try {
    const connectors = loadConnectorConfig(path);
    const keyText = process.env.STEP_MCP_TOKEN_KEY;
    const tokenKey = keyText ? Buffer.from(keyText, 'base64') : undefined;
    if (connectors.some((c) => c.auth.type === 'oauth') && tokenKey?.length !== 32)
      throw new Error('STEP_MCP_TOKEN_KEY ต้องเป็น base64 ของ 32 ไบต์ (openssl rand -base64 32)');
    const service = new McpConnectors({
      connectors,
      dataRoot,
      redirectUri:
        process.env.STEP_MCP_REDIRECT_URI || `${env('STEP_APP_ORIGIN')}/gateway/api/connectors/callback`,
      ...(tokenKey ? { tokenKey } : {}),
      audit,
      privacy: (text) => privacy.evaluatePrivacyGate(text),
      activeRun: (ownerId, workspaceId, sessionId) => runs.browserRun(ownerId, workspaceId, sessionId),
      confirm: (ownerId, workspaceId, sessionId, runId, input) =>
        runs.confirmHostAction(ownerId, workspaceId, sessionId, runId, input),
      journal: runStore,
    });
    console.log(`Apps outside Google: ${connectors.map((c) => c.id).join(', ') || 'none'}`);
    return service;
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
})();
const ocrQueue = new SidecarQueue({
  maxConcurrent: Number(process.env.STEP_OCR_MAX_CONCURRENT || 1),
  maxQueued: Number(process.env.STEP_OCR_MAX_QUEUED || 12),
  waitMs: Number(process.env.STEP_OCR_QUEUE_WAIT_MS || SIDECAR_WAIT_MS),
  // Receipt checks and the reading of claim files go on without the person: they may wait longer.
  backgroundWaitMs: Number(process.env.STEP_OCR_BACKGROUND_WAIT_MS || SIDECAR_BACKGROUND_WAIT_MS),
  busyCode: 'OCR_BUSY',
});
const server = createGateway({
  ...(research ? { research } : {}),
  ...(browserActions ? { browserActions } : {}),
  ...(pythonSandbox ? { pythonSandbox } : {}),
  ...(webAppsOn ? { webApps: true } : {}),
  ...(mcpConnectors ? { mcpConnectors } : {}),
  ...(vault ? { vault } : {}),
  externalActionJournal: runStore,
  manager,
  runs,
  receipts: new ReceiptService({
    dataRoot,
    ocrUrl,
    ocrToken: ocrAuthToken,
    ocrQueue,
    // The AI reads the receipt picture when its model takes pictures; STEP_RECEIPT_VISION=off keeps it to the OCR.
    vision: process.env.STEP_RECEIPT_VISION !== 'off',
    allowVision: () => adminPolicy.readSync().tools.receiptVision,
    ai: grant,
    reserve: (ownerId) => runs.reserveDaily(ownerId, emails.get(ownerId)),
    onReceiptChecked: assistant
      ? (event) =>
          assistant.recordWorkspaceEvent(event.userId, {
            kind: 'receipt-review',
            workspaceId: event.workspaceId,
            receiptId: event.receiptId,
            fileName: event.fileName,
            complete: event.complete,
            issueCount: event.issueCount,
            missingFields: event.missingFields,
          })
      : undefined,
  }),
  receiptPackets: new ReceiptPacketService({
    dataRoot,
    ocrUrl,
    ocrQueue,
    // This service calls only the OCR with it, so the token goes on every request it makes.
    ...(ocrAuthToken
      ? {
          http: (url, init) =>
            fetch(url, {
              ...init,
              headers: withOcrAuth({ ...(init?.headers as Record<string, string>) }, ocrAuthToken),
            }),
        }
      : {}),
    privacy: (text) => privacy.evaluatePrivacyGate(text),
  }),
  knowledge,
  search,
  adminPolicy,
  auditRoot: dataRoot,
  audit,
  quotas,
  origin: env('STEP_APP_ORIGIN'),
  skills,
  skillPublisher,
  personalSkills: new PersonalSkillStore(dataRoot),
  skillProposals,
  ...(telegram
    ? {
        onSkillProposed: async (event) => {
          try {
            await sendTelegramMessage(telegram, formatSkillProposalAlert(event, env('STEP_APP_ORIGIN')));
          } catch (error) {
            console.error(
              'Telegram skill proposal alert failed:',
              error instanceof Error ? error.message : String(error),
            );
          }
        },
      }
    : {}),
  skillWriter: new SkillWriter({
    ai: grant,
    privacy: (text) => privacy.evaluatePrivacyGate(text),
    reserve: (owner) => runs.reserveDaily(owner, emails.get(owner)),
  }),
  memories,
  ...(memoryTool ? { memoryTool } : {}),
  learning,
  aiNotes: new AiNotes({
    dataRoot,
    ocrUrl,
    ocrToken: ocrAuthToken,
    ocrQueue,
    ai: grant,
    privacy: (text) => privacy.evaluatePrivacyGate(text),
    reserve: (owner) => runs.reserveDaily(owner, emails.get(owner)),
  }),
  profiles,
  push,
  onboarding: new OnboardingStore(dataRoot),
  // The start page headline from each person's memories (Desktop's greetings); STEP_GREETING=off keeps the fixed text.
  ...(process.env.STEP_GREETING === 'off'
    ? {}
    : {
        greetings: new GreetingService({
          dataRoot,
          memories,
          profiles,
          ai: grant,
          privacy: (text) => privacy.evaluatePrivacyGate(text),
          audit,
        }),
      }),
  schedules,
  // "แจ้งปัญหา / เสนอแนะ" goes to Desktop's intake unless STEP_FEEDBACK=off; STEP_FEEDBACK_URL names another one.
  ...(process.env.STEP_FEEDBACK === 'off'
    ? {}
    : {
        feedback: new FeedbackService({
          manager,
          profiles,
          store: feedbackStore,
          privacy: (text) => privacy.evaluatePrivacyGate(text),
          url: process.env.STEP_FEEDBACK_URL || undefined,
        }),
      }),
  feedbackStore,
  ...(google ? { google, morningBrief: new MorningBriefService({ dataRoot, google, audit }) } : {}),
  ...(assistant ? { assistant, orgCalendar } : {}),
  ...(assistant && desktopAssistantClient
    ? {
        authenticateAssistantDesktop: googleIdTokenAuth({
          clientId: desktopAssistantClient,
          domains: [...domains],
          invited,
        }),
      }
    : {}),
  files,
  ...(asrSocket
    ? {
        meetingAudio: new MeetingAudioService({
          dataRoot,
          files,
          socket: asrSocket,
          // The administrator's choice on the admin page; read again for every recording, no restart.
          model: () => adminPolicy.readSync().asr.model,
          audit,
          onTranscriptSaved: assistant
            ? (event) =>
                assistant.recordWorkspaceEvent(event.userId, {
                  kind: 'meeting-transcript',
                  workspaceId: event.workspaceId,
                  fileName: event.fileName,
                  durationSec: event.durationSec,
                  truncated: event.truncated,
                })
            : undefined,
          minutesPerDay: number('STEP_ASR_MINUTES_PER_DAY', DEFAULT_MINUTES_PER_DAY),
        }),
      }
    : {}),
  authenticate: remember(
    googleIdTokenAuth({
      clientId: env('STEP_GOOGLE_CLIENT_ID'),
      domains: [...domains],
      // One email per line; read on every request so removing a line revokes access without a restart.
      invited,
      admins,
      // Web sign-in only; Desktop's assistant sign-in above still needs an invite.
      ...(joinDomains.size ? { join: domainJoin({ domains: joinDomains, invites, audit }) } : {}),
    }),
  ),
  sessions: { store: sessionStore, invited, admins, onAuthenticated: recordIdentity },
  onUserRevoked: (userId) => {
    emails.delete(userId);
    lastSeen.delete(userId);
    googleProfiles.delete(userId);
  },
  accounts: quotaStore,
  presence: new Presence(),
  photos: new PhotoCache(),
  localAi: localAi && { model: localAi.model },
  organizationAi: tokens
    ? {
        baseUrl: env('STEP_AI_BASE_URL'),
        model: env('STEP_AI_MODEL'),
        adminToken: (who) => tokens.signAdmin(who),
        userToken: (who) => tokens.sign(who, 5 * 60_000),
      }
    : undefined,
  system: systemStatus({
    dataRoot,
    aiBaseUrl: env('STEP_AI_BASE_URL'),
    aiModel: env('STEP_AI_MODEL'),
    ocrUrl,
    webSearchUrl: process.env.STEP_WEB_SEARCH_URL || undefined,
    browserUrl: process.env.STEP_BROWSER_URL || undefined,
    knowledge: async () => {
      const ov = await knowledge.list();
      return {
        source: ov.status.managedHere ? 'web-managed' : ov.status.source,
        version: ov.status.packVersion ?? 'bundled',
        documentCount: ov.status.documentCount,
      };
    },
  }),
  invites,
  admins,
  // Listening on loopback means only a local proxy can connect; its X-Forwarded-For then names the person's address.
  trustProxy:
    process.env.STEP_TRUST_PROXY !== '0' &&
    /^(127\.|::1$|localhost$)/.test(process.env.STEP_GATEWAY_HOST ?? '127.0.0.1'),
});

// Once a minute, when anything changed: runtime counts only (no names, ids or content), for journalctl and capacity
// planning (docs/performance/CAPACITY_PLAN.md: evictions every minute in working hours = STEP_MAX_RUNNING too low).
let lastStats = '';
const sweep = setInterval(() => {
  void manager.sweepIdle().catch(() => {});
  const { running, max, busy, queued, starts, evictions, memoryHolds, historyReads, prewarms } =
    manager.stats();
  const line = `runtimes running=${running}/${max} busy=${busy} queued=${queued} starts=${starts} evictions=${evictions} memory-holds=${memoryHolds} history-reads=${historyReads} prewarms=${prewarms}`;
  if (line !== lastStats) console.log(line);
  lastStats = line;
}, 60_000);
const checkAssistant = () =>
  void assistant?.sweep().catch(() => console.error('ตรวจปฏิทินให้ผู้ช่วย Active ไม่สำเร็จ'));
const assistantSweep = assistant ? setInterval(checkAssistant, 60_000) : undefined;
checkAssistant();
const host = process.env.STEP_GATEWAY_HOST ?? '127.0.0.1';
const port = number('STEP_GATEWAY_PORT', 8787);
const drainTimeoutMs = number('STEP_DRAIN_TIMEOUT_MS', 45_000);
server.listen(port, host, () => console.log(`STeP Gateway: http://${host}:${port}`));

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(sweep);
  clearInterval(assistantSweep);
  server.beginDrain();
  console.log(`gateway draining (activeRuns=${runs.stats().active} busyRuntimes=${manager.stats().busy})`);
  void (async () => {
    try {
      await schedules.stop();
      const deadline = Date.now() + drainTimeoutMs;
      await runs.waitForIdle(drainTimeoutMs);
      while (manager.stats().busy > 0 && Date.now() < deadline) {
        await new Promise((done) => setTimeout(done, 100));
      }
      server.closeStreams();
      await new Promise<void>((done) => {
        const force = setTimeout(() => {
          server.closeAllConnections();
          done();
        }, 5_000);
        force.unref?.();
        server.close(() => {
          clearTimeout(force);
          done();
        });
        server.closeIdleConnections();
      });
      await manager.shutdown();
    } finally {
      sessionStore.close();
      quotaStore.close();
      runStore.close();
      feedbackStore.close();
      skillProposals.close();
      console.log('gateway drained');
      process.exit(0);
    }
  })();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
