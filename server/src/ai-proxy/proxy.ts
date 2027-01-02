// The organization AI gateway: one OpenAI-compatible endpoint that STeP Desktop and the Cloud Workspace runtimes call
// instead of holding an OpenRouter key. The key stays on this server. Every request needs an invited organization
// Google account (or a runtime token issued for one); the gateway picks the real model from the settings file, forces
// Zero Data Retention, and stops a person, department or the whole organization at its monthly cap.
// Prompts and answers pass through in memory only: nothing here logs or stores their text.
import { randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { z } from 'zod';
import type { KnowledgeFeedFile } from './knowledge-feed.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { assertSafeText } from '../../../packages/harness-core/src/index.ts';
import type { Authenticator, Identity } from '../gateway/auth.ts';
import {
  budgetSpend,
  departmentOf,
  UNASSIGNED,
  isTestUser,
  userCapUsd,
  defaultModel,
  defaultImageModel,
  defaultSpeechModel,
  inputModalities,
  readerFor,
  openTo,
  OpenRouterModelId,
  type AiGatewayConfig,
  type AiImageModel,
  type AiModel,
  type AiSpeechModel,
} from './config.ts';
import type { InternalIdentity } from './internal-token.ts';
import { CatalogReasoning, modelReasoning, reasoningFor, type ModelReasoning } from './reasoning.ts';
import { applyPromptCache } from './prompt-cache.ts';
import { monthOf, type FeatureTally, type UsageEntry, type UsageLedger } from './ledger.ts';
import {
  nextTeams,
  readTeams,
  ReportRequest,
  reportTeams,
  TeamsUpdate,
  writeTeams,
  withTeams,
  type ChosenTeams,
  type TeamsFile,
} from './teams.ts';
import { BudgetUpdate, readBudget, withBudget, writeBudget, type BudgetFile } from './budget.ts';
import {
  assertSafeProviderUrl,
  atomicSecretWrite,
  maskKeyHint,
  OPENROUTER_KEY_PATTERN,
  parseBackupCatalog,
  presetById,
  PROVIDER_KEY_PATTERN,
  PROVIDER_PRESETS,
  ProviderId,
  ProviderModeInput,
  ProvidersStore,
  ProviderTestInput,
  ProviderUpsertInput,
  type ReadyBackupProvider,
} from './providers.ts';
import { chatFeature, continuesTool, featureName, ToolNames, type Feature } from './usage-kind.ts';

export const OPENROUTER_API = 'https://openrouter.ai/api/v1';
/** Desktop sends whole conversations plus page images of scanned PDFs. */
const BODY_LIMIT = 24 * 1024 * 1024;
const RESPONSE_LIMIT = 8 * 1024 * 1024;
const CATALOG_TTL_MS = 5 * 60_000;
/** One upstream chat call; longer than Desktop's 20-minute model step so the step decides when to stop. */
export const UPSTREAM_TIMEOUT_MS = 30 * 60_000;
const pricePerMillion = z
  .string()
  .trim()
  .regex(/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i)
  .transform((price) => Number(price) * 1_000_000)
  .pipe(z.number().min(0).max(100_000));
const CatalogModel = z.object({
  id: OpenRouterModelId,
  name: z.string().trim().min(1).max(200),
  architecture: z.object({ input_modalities: z.array(z.string()), output_modalities: z.array(z.string()) }),
  pricing: z.object({
    prompt: pricePerMillion,
    completion: pricePerMillion,
    input_cache_read: pricePerMillion.optional().catch(undefined),
    input_cache_write: pricePerMillion.optional().catch(undefined),
  }),
  top_provider: z.object({ max_completion_tokens: z.number().int().positive().nullish() }).nullish(),
  reasoning: CatalogReasoning,
});
const TrialRequest = z.object({ consent: z.literal(true) }).strict();
const TrialCatalogModel = CatalogModel.extend({
  pricing: z.record(z.string(), pricePerMillion),
});
const TrialResponse = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().trim().min(1).max(12000) }) })).min(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    cost: z.number().nonnegative().optional(),
  }),
});
/** One picture as base64 (a 4K PNG can pass 20 MB). */
const IMAGE_RESPONSE_LIMIT = 48 * 1024 * 1024;
/** Picture options a client may set on POST /v1/images; the count, format, routing and model are ours. */
const IMAGE_OPTIONS = [
  'size',
  'aspect_ratio',
  'resolution',
  'quality',
  'background',
  'output_format',
  'seed',
] as const;
/** Pictures a request may hand the picture model to edit or work from (OpenRouter `input_references`). */
const MAX_IMAGE_REFERENCES = 3;
/** One picture to edit, as the web sends it: never a web address, which the provider would fetch itself. */
const IMAGE_REFERENCE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
/** Longest text read aloud in one request (a few minutes of Thai speech). */
const SPEECH_INPUT_LIMIT = 4_000;
/** One speech answer as MP3 (four minutes at 128 kbit/s is under 4 MB). */
const SPEECH_RESPONSE_LIMIT = 16 * 1024 * 1024;

/** The pictures of an image request checked, or undefined when it names none. */
export function imageReferences(value: unknown) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > MAX_IMAGE_REFERENCES)
    throw new ProxyError(400, 'invalid_request', `แนบรูปต้นฉบับได้ 1–${MAX_IMAGE_REFERENCES} รูป`);
  return value.map((item) => {
    const url = item?.type === 'image_url' ? item?.image_url?.url : undefined;
    if (typeof url !== 'string' || !IMAGE_REFERENCE.test(url))
      throw new ProxyError(400, 'invalid_request', 'รูปต้นฉบับต้องเป็น PNG, JPEG หรือ WebP');
    return { type: 'image_url', image_url: { url } };
  });
}

/** Fields a client may set; everything else (provider routing, plugins, transforms, models fallback) is ours. */
const PASS_THROUGH = [
  'messages',
  'stream',
  'temperature',
  'top_p',
  'stop',
  'seed',
  'response_format',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'reasoning',
] as const;

export type AiProxyOptions = {
  authenticate: Authenticator;
  /** Runtime tokens from the Cloud Workspace Gateway; checked against the invite list like a Google sign-in. */
  internal?: { verify(token: string): InternalIdentity | null };
  invited: () => Set<string> | Promise<Set<string>>;
  config: () => Promise<AiGatewayConfig>;
  ledger: UsageLedger;
  /**
   * The organization's OpenRouter key, never sent anywhere but OpenRouter. A function is asked on every request, so the
   * gateway can be installed before the key exists and starts answering once the key file is in place.
   */
  key: string | (() => Promise<string | undefined>);
  /** Path to the 0600 OpenRouter key file so administrators can rotate the key on the web admin page. */
  openRouterKeyFile?: string;
  managementKey?: () => Promise<string | undefined>;
  freeTrialKey?: () => Promise<string | undefined>;
  cloudModelFile?: string;
  routingFile?: string;
  /** Teams an administrator set on the web admin page; replaces the settings file's departments when present. */
  teamsFile?: string;
  /** Where the monthly budget set on the web admin page is kept; without it the page cannot change the budget. */
  budgetFile?: string;
  /** Backup/alternative OpenAI-compatible AI providers (e.g. OpenCode Zen / Go) and their 0600 key directory. */
  providersFile?: string;
  providerKeysDir?: string;
  /** Unit-test seam only: permits http://127.0.0.1 fake backup providers. Never set in production. */
  allowLoopbackProviders?: boolean;
  /** Unit-test seam for offline synthetic DNS checks on backup provider URLs. */
  dnsLookup?: (host: string) => Promise<readonly { address: string }[]>;
  upstream?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Delays before asking OpenRouter for the cost of a request whose stream ended early (tests shorten them). */
  admins?: Set<string>;
  settleDelaysMs?: number[];
  /** How long a stream may stay silent before its first event and between events (tests shorten these). */
  streamQuietMs?: { firstMs: number; nextMs: number };
  /** Web-edited organization knowledge for Desktop (knowledge-feed.ts); unset = no knowledge feed here. */
  knowledge?: (path: string) => Promise<KnowledgeFeedFile | undefined>;
};

type Who = Identity & { cloud?: boolean; adminOnly?: boolean };

class ProxyError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly thai: string,
    readonly retryAfter?: number,
  ) {
    super(code);
  }
}

const usd = (n: number) => Math.round(n * 1_000_000) / 1_000_000;

/** OpenRouter answers 404 when no provider meets the request's data rules, 429/5xx when providers are busy or down. */
const retryable = (status: number) => status === 404 || status === 408 || status === 429 || status >= 500;
/** Upstream failures where an enabled backup provider (e.g. OpenCode Zen) should take over, including 402 no credits. */
const failoverStatus = (status: number) =>
  status === 401 ||
  status === 402 ||
  status === 403 ||
  status === 404 ||
  status === 408 ||
  status === 429 ||
  status >= 500;

/**
 * OpenRouter's `reasoning: { effort }` as the standard `reasoning_effort` for an OpenAI-compatible backup provider.
 * Levels above high travel as high, minimal as low. `{ enabled: false }` and anything else send no level.
 */
export function backupEffort(reasoning: unknown): 'low' | 'medium' | 'high' | undefined {
  const effort = (reasoning as { effort?: unknown } | null)?.effort;
  if (effort === 'minimal' || effort === 'low') return 'low';
  if (effort === 'medium') return 'medium';
  if (effort === 'high' || effort === 'xhigh' || effort === 'max') return 'high';
  return undefined;
}

/** True when any message holds a picture or a file part (OpenAI image_url, input_image, or OpenRouter file/PDF). */
function carriesAttachment(messages: unknown[]) {
  return messages.some(
    (m) =>
      Array.isArray((m as { content?: unknown })?.content) &&
      (m as { content: unknown[] }).content.some((part) =>
        ['image_url', 'input_image', 'file'].includes((part as { type?: unknown })?.type as string),
      ),
  );
}

export function createAiProxy(options: AiProxyOptions) {
  const upstream = (options.upstream ?? OPENROUTER_API).replace(/\/$/, '');
  const request = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const settleDelays = options.settleDelaysMs ?? [3_000, 10_000, 30_000];
  // Shorter than the engine's own limits (10 and 3 minutes), so the retry happens here, behind the same answer.
  const quiet = options.streamQuietMs ?? { firstMs: 300_000, nextMs: 120_000 };
  const active = new Map<string, number>();
  let trialInFlight = false;
  const keyOf = typeof options.key === 'string' ? async () => options.key as string : options.key;
  async function openRouterKey() {
    const key = await keyOf().catch(() => undefined);
    if (!key) throw new ProxyError(503, 'ai_not_ready', 'ระบบ AI ขององค์กรยังไม่เปิดใช้ แจ้งผู้ดูแล');
    return key;
  }

  async function identify(req: IncomingMessage): Promise<Who> {
    const header = req.headers.authorization;
    const bearer = /^Bearer (\S{1,20000})$/.exec(header ?? '')?.[1];
    if (bearer && options.internal && bearer.startsWith('stepint.')) {
      const who = options.internal.verify(bearer);
      // A test account of budget.testing needs no invitation: with none it cannot sign in with Google anywhere, so only
      // a token this server signs reaches its budget. Admin tokens always need the invitation.
      const known =
        who &&
        ((await options.invited()).has(who.email) ||
          (who.scope !== 'admin' && isTestUser(await settings(), who.email)));
      if (who && known) {
        if (who.scope === 'admin') {
          if (!options.admins?.has(who.email)) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
          return { userId: who.userId, email: who.email, admin: true, adminOnly: true };
        }
        return { userId: who.userId, email: who.email, admin: false, cloud: true };
      }
      throw new ProxyError(401, 'unauthenticated', 'ลงชื่อเข้าใช้ใหม่');
    }
    let who: Identity | null = null;
    try {
      who = await options.authenticate(header);
    } catch {
      throw new ProxyError(503, 'auth_unavailable', 'ตรวจบัญชี Google ไม่ได้ชั่วคราว ลองใหม่อีกครั้ง');
    }
    if (!who) throw new ProxyError(401, 'unauthenticated', 'ลงชื่อเข้าใช้ด้วยบัญชี Google ขององค์กรใหม่');
    return who;
  }

  const teamsStore: TeamsFile | undefined = options.teamsFile ? readTeams(options.teamsFile) : undefined;
  const budgetStore: BudgetFile | undefined = options.budgetFile ? readBudget(options.budgetFile) : undefined;
  const providersStore: ProvidersStore | undefined =
    options.providersFile && options.providerKeysDir
      ? new ProvidersStore(options.providersFile, options.providerKeysDir)
      : undefined;
  const urlSafety = {
    allowLoopback: Boolean(options.allowLoopbackProviders),
    ...(options.dnsLookup ? { lookup: options.dnsLookup } : {}),
  };

  type BackupCandidate = {
    provider: ReadyBackupProvider;
    modelName: string;
    billedModel: AiModel;
  };

  async function backupCandidatesFor(asked: AiModel, hasAttachment: boolean) {
    if (!providersStore) {
      return {
        mode: 'failover' as const,
        usePrimaryFirst: false,
        candidates: [] as BackupCandidate[],
      };
    }
    const ready = await providersStore.readyProviders();
    const slot = hasAttachment ? 'vision' : asked.id === 'step-long' ? 'document' : 'chat';
    const mapped: BackupCandidate[] = [];
    for (const p of ready.providers) {
      const modelName =
        slot === 'vision'
          ? p.visionModel
          : slot === 'document'
            ? (p.documentModel ?? p.chatModel)
            : p.chatModel;
      if (!modelName) continue;
      mapped.push({
        provider: p,
        modelName,
        billedModel: {
          id: asked.id,
          label: `${p.label} (${modelName})`,
          upstream: `${p.id}/${modelName}`,
          endpoint: { baseUrlFile: p.id, connectTimeoutSeconds: 90 },
          price: p.countInBudget ? p.price : { input: 0, output: 0 },
          maxOutputTokens: Math.min(p.maxOutputTokens, asked.maxOutputTokens),
        },
      });
    }
    if (ready.mode === 'primary' && ready.primaryId) {
      const primaryIdx = mapped.findIndex((c) => c.provider.id === ready.primaryId);
      if (primaryIdx >= 0) {
        const [primary] = mapped.splice(primaryIdx, 1);
        return {
          mode: 'primary' as const,
          usePrimaryFirst: true,
          candidates: [primary, ...mapped],
        };
      }
    }
    return {
      mode: ready.mode,
      usePrimaryFirst: false,
      candidates: mapped,
    };
  }

  function backupBody(input: Record<string, unknown>, candidate: BackupCandidate, withEffort = true) {
    const body: Record<string, unknown> = {};
    for (const field of PASS_THROUGH) {
      if (field === 'reasoning') continue;
      if (input[field] !== undefined) body[field] = input[field];
    }
    const asked = [input.max_tokens, input.max_completion_tokens].find((n) => Number.isSafeInteger(n)) as
      number | undefined;
    const limit = candidate.billedModel.maxOutputTokens;
    body.model = candidate.modelName;
    body.max_tokens = Math.max(1, Math.min(asked ?? limit, limit));
    if (body.stream === true) body.stream_options = { include_usage: true };
    // OpenRouter's `reasoning` field means nothing to a plain OpenAI-compatible service, so the level goes as the standard
    // `reasoning_effort`. Without it the engine's small calls (the stray-word fix, the answer check) thought at the
    // model's default on OpenCode Zen and the stray-word fix ran out of time (2027-01-02).
    const effort = withEffort ? backupEffort(input.reasoning) : undefined;
    if (effort) body.reasoning_effort = effort;
    return body;
  }

  function backupCost(candidate: BackupCandidate, usage: unknown): Cost {
    const computed = costOf(candidate.billedModel, usage);
    if (!candidate.provider.countInBudget) {
      return { ...computed, costUsd: 0, costSource: 'price' };
    }
    return computed;
  }

  async function callBackup(
    candidate: BackupCandidate,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Response | undefined> {
    const down = (code: string) =>
      new Response(JSON.stringify({ error: { code, message: code } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    let safeBase: string;
    try {
      safeBase = await assertSafeProviderUrl(candidate.provider.baseUrl, urlSafety);
    } catch {
      return down('provider_url_blocked');
    }
    const connect = new AbortController();
    const timer = setTimeout(() => connect.abort(), 90_000);
    const post = (withEffort: boolean) =>
      request(`${safeBase}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${candidate.provider.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(backupBody(input, candidate, withEffort)),
        redirect: 'error',
        signal: AbortSignal.any([signal, connect.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
      });
    try {
      const first = await post(true);
      // A service that refuses the level is asked once more without it, as the engine does with its own connections.
      if ((first.status === 400 || first.status === 422) && backupEffort(input.reasoning)) {
        await first.body?.cancel();
        return await post(false);
      }
      return first;
    } catch {
      if (signal.aborted) return undefined;
      return down(connect.signal.aborted ? 'backup_timeout' : 'backup_unreachable');
    } finally {
      clearTimeout(timer);
    }
  }
  async function settings() {
    let config: AiGatewayConfig;
    try {
      config = await options.config();
    } catch {
      throw new ProxyError(503, 'ai_config_invalid', 'ระบบ AI ขององค์กรยังตั้งค่าไม่ถูกต้อง แจ้งผู้ดูแล');
    }
    // A damaged teams file is ignored (the settings file's departments count) rather than stopping AI for everyone.
    const saved = await teamsStore?.read().catch((error) => {
      console.error('ai-teams.json ไม่ถูกต้อง ใช้หน่วยงานจากไฟล์ตั้งค่าแทน', (error as Error).name);
      return undefined;
    });
    if (saved) config = withTeams(config, saved);
    // The same for a damaged budget file: the settings file's budget counts.
    const budget = await budgetStore?.read().catch((error) => {
      console.error('ai-budget.json ไม่ถูกต้อง ใช้งบจากไฟล์ตั้งค่าแทน', (error as Error).name);
      return undefined;
    });
    return budget ? withBudget(config, budget) : config;
  }

  type StoredRouting = {
    chatModel: string | null;
    documentModel: string | null;
    visionModel: string | null;
    updatedAt?: string;
  };
  const RoutingOverride = z
    .object({
      chatModel: z.string().min(1).max(160).nullable().optional(),
      documentModel: z.string().min(1).max(160).nullable().optional(),
      visionModel: z.string().min(1).max(160).nullable().optional(),
    })
    .strict();

  async function selectedCloudModelId() {
    if (!options.cloudModelFile) return null;
    try {
      return (await readFile(options.cloudModelFile, 'utf8')).trim() || null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async function readRouting(): Promise<StoredRouting> {
    const cloudModel = await selectedCloudModelId();
    if (!options.routingFile) return { chatModel: cloudModel, documentModel: null, visionModel: null };
    try {
      const parsed = JSON.parse(await readFile(options.routingFile, 'utf8')) as Partial<StoredRouting>;
      return {
        chatModel: typeof parsed.chatModel === 'string' ? parsed.chatModel : cloudModel,
        documentModel: typeof parsed.documentModel === 'string' ? parsed.documentModel : null,
        visionModel: typeof parsed.visionModel === 'string' ? parsed.visionModel : null,
        ...(typeof parsed.updatedAt === 'string' ? { updatedAt: parsed.updatedAt } : {}),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { chatModel: cloudModel, documentModel: null, visionModel: null };
      throw error;
    }
  }

  async function atomicWrite(file: string, content: string) {
    const temp = file + '.' + randomUUID();
    try {
      await writeFile(temp, content, { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }

  async function writeRouting(next: StoredRouting) {
    if (options.routingFile) {
      await atomicWrite(options.routingFile, JSON.stringify(next, null, 2) + '\n');
    }
    if (options.cloudModelFile) {
      await atomicWrite(options.cloudModelFile, (next.chatModel ?? '') + '\n');
    }
  }

  async function resolveRoutingModel(config: AiGatewayConfig, id: string, key: string | undefined) {
    const configured = config.models.find((m) => m.id === id || m.upstream === id);
    if (configured) return configured;
    return cloudModel(config, id, key);
  }

  /**
   * A catalog model an administrator picked in place of `asked` answers up to the limit staff apps were told for `asked`
   * (or its own, when smaller), so a long document is not cut. A model from the settings file keeps its own limit.
   */
  function standIn(config: AiGatewayConfig, picked: AiModel, asked: AiModel): AiModel {
    if (config.models.includes(picked)) return picked;
    return { ...picked, maxOutputTokens: Math.min(picked.maxOutputTokens, asked.maxOutputTokens) };
  }

  async function providerData(path: 'key' | 'credits' | 'models', key: string | undefined) {
    if (!key) return undefined;
    try {
      const response = await request(`${upstream}/${path}`, {
        headers: { authorization: `Bearer ${key}` },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok)
        return JSON.parse(await readLimited(response, path === 'models' ? RESPONSE_LIMIT : 65536))?.data;
      await response.body?.cancel();
    } catch {
      // Each panel section can load independently of the others.
    }
    return undefined;
  }

  let catalog: { key: string; expires: number; models: Map<string, AiModel> } | undefined;
  /** Thinking levels by OpenRouter model id, from the last catalog read; kept past its expiry, as they rarely change. */
  let reasoningOf = new Map<string, ModelReasoning>();
  let catalogRequest: { key: string; load: Promise<Map<string, AiModel> | null> } | undefined;
  function openRouterCatalog(key: string | undefined) {
    if (!key) return Promise.resolve(null);
    if (catalog?.key === key && catalog.expires > now()) return Promise.resolve(catalog.models);
    if (catalogRequest?.key === key) return catalogRequest.load;
    const load = providerData('models', key)
      .then((data: unknown) => {
        if (!Array.isArray(data)) return null;
        const models = new Map<string, AiModel>();
        const reasoning = new Map<string, ModelReasoning>();
        for (const row of data) {
          const parsed = CatalogModel.safeParse(row);
          if (!parsed.success) continue;
          const { id, name, architecture, pricing, top_provider } = parsed.data;
          if (
            !architecture.input_modalities.includes('text') ||
            !architecture.output_modalities.includes('text')
          )
            continue;
          reasoning.set(id, modelReasoning(parsed.data.reasoning));
          models.set(id, {
            id,
            label: name,
            upstream: id,
            price: {
              input: pricing.prompt,
              output: pricing.completion,
              ...(pricing.input_cache_read !== undefined ? { cachedInput: pricing.input_cache_read } : {}),
              ...(pricing.input_cache_write !== undefined ? { cacheWrite: pricing.input_cache_write } : {}),
            },
            // The model's own limit; standIn() then holds it to the limit of the model it stands in for.
            maxOutputTokens: Math.min(128_000, top_provider?.max_completion_tokens ?? 8192),
          });
        }
        if (!models.size) return null;
        reasoningOf = reasoning;
        if (catalogRequest?.load === load) catalog = { key, expires: now() + CATALOG_TTL_MS, models };
        return models;
      })
      .finally(() => {
        if (catalogRequest?.load === load) catalogRequest = undefined;
      });
    catalogRequest = { key, load };
    return load;
  }

  /**
   * The model with cache read/write prices filled in from the last OpenRouter catalog where the settings file sets
   * none, so a request's cache saving can be estimated. Never waits for the catalog.
   */
  function priced(model: AiModel): AiModel {
    const { cachedInput, cacheWrite } = model.price;
    if (model.endpoint || (cachedInput !== undefined && cacheWrite !== undefined)) return model;
    const live = catalog?.models.get(model.upstream)?.price;
    if (!live || (live.cachedInput === undefined && live.cacheWrite === undefined)) return model;
    return {
      ...model,
      price: {
        ...model.price,
        ...(cachedInput === undefined && live.cachedInput !== undefined
          ? { cachedInput: live.cachedInput }
          : {}),
        ...(cacheWrite === undefined && live.cacheWrite !== undefined ? { cacheWrite: live.cacheWrite } : {}),
      },
    };
  }

  async function cloudModel(config: AiGatewayConfig, id: string, key: string | undefined) {
    const configured = config.models.find((m) => m.id === id || m.upstream === id);
    if (configured) return configured;
    if (!OpenRouterModelId.safeParse(id).success) return undefined;
    const live = await openRouterCatalog(key);
    if (!live) throw new ProxyError(503, 'catalog_unavailable', 'โหลดรายการโมเดลจาก OpenRouter ไม่สำเร็จ');
    return live.get(id);
  }

  /**
   * The model that answers a request without pictures: the administrator's routing over the asked model. The Workspace
   * model replaces the default chat model only; a model asked for on purpose (the document model for official
   * documents) is kept.
   */
  async function textModel(config: AiGatewayConfig, asked: AiModel, who: Who, key: string | undefined) {
    const routing = await readRouting();
    if (asked.id === 'step-long' && routing.documentModel) {
      const picked = await resolveRoutingModel(config, routing.documentModel, key);
      if (picked && openTo(picked, who.email)) return standIn(config, picked, asked);
    }
    const selected = who.cloud && asked === defaultModel(config) ? routing.chatModel : null;
    if (!selected) return asked;
    const picked = await resolveRoutingModel(config, selected, key);
    if (selected.includes('/') && !picked)
      throw new ProxyError(400, 'model_not_allowed', 'โมเดล Cloud Workspace นี้ไม่มีใน OpenRouter แล้ว');
    // A trial model an administrator picked for the Workspace still reaches only the people it is open to.
    return picked && openTo(picked, who.email) ? standIn(config, picked, asked) : asked;
  }

  /** The thinking levels a Workspace may offer for this model now; none when unknown, so the web shows no choice. */
  async function thinkingLevels(config: AiGatewayConfig, asked: AiModel, who: Who) {
    const key = await keyOf().catch(() => undefined);
    const model = await textModel(config, asked, who, key).catch(() => undefined);
    if (!model || model.endpoint) return undefined;
    await openRouterCatalog(key);
    const levels = reasoningOf.get(model.upstream);
    return levels?.efforts.length
      ? { supported_efforts: levels.efforts, ...(levels.default ? { default_effort: levels.default } : {}) }
      : undefined;
  }

  /**
   * What answers this person now, for the AI's own answer to "ตอนนี้ใช้โมเดลอะไร": the model the routing picks for a
   * text request to `askedId` (the administrator's Workspace or document model included), what reads a picture, the
   * stand-in tried when its providers are down, the thinking levels it takes, and this person's own month so far. The
   * real model name comes from the OpenRouter catalog when it loads; otherwise its OpenRouter id stands in.
   */
  async function statusOf(config: AiGatewayConfig, who: Who, askedId: string | null) {
    const asked = config.models.find((m) => m.id === askedId && openTo(m, who.email)) ?? defaultModel(config);
    const key = await keyOf().catch(() => undefined);
    const routing = await readRouting();
    const text = await textModel(config, asked, who, key).catch(() => asked);
    let pictures: AiModel | undefined;
    if (routing.visionModel) {
      const picked = await resolveRoutingModel(config, routing.visionModel, key).catch(() => undefined);
      if (picked && openTo(picked, who.email)) pictures = picked;
    }
    pictures ??= readerFor(config, asked);
    const fallback = config.models.find((m) => m.id === text.fallback && openTo(m, who.email));
    const backup = await backupCandidatesFor(asked, false);
    const live = await openRouterCatalog(key).catch(() => null);
    const named = (m: AiModel) => ({
      name: m.endpoint ? m.upstream : (live?.get(m.upstream)?.label ?? m.upstream),
      upstream: m.upstream,
      ...(m.endpoint ? { ownServer: true } : {}),
    });
    const primaryBackup = backup.usePrimaryFirst ? backup.candidates[0] : undefined;
    const backupFallback = !backup.usePrimaryFirst ? backup.candidates[0] : undefined;
    const levels = primaryBackup || text.endpoint ? undefined : reasoningOf.get(text.upstream);
    return {
      model: {
        id: asked.id,
        label: asked.label,
        ...(primaryBackup
          ? { name: primaryBackup.billedModel.label, upstream: primaryBackup.billedModel.upstream }
          : named(text)),
        maxOutputTokens: primaryBackup ? primaryBackup.billedModel.maxOutputTokens : text.maxOutputTokens,
        ...((text.contextWindow ?? asked.contextWindow)
          ? { contextWindow: text.contextWindow ?? asked.contextWindow }
          : {}),
      },
      pictures: pictures && pictures.upstream !== text.upstream ? named(pictures) : null,
      fallback: fallback
        ? named(fallback)
        : backupFallback
          ? { name: backupFallback.billedModel.label, upstream: backupFallback.billedModel.upstream }
          : null,
      thinking: levels?.efforts.length
        ? { levels: levels.efforts, ...(levels.default ? { default: levels.default } : {}) }
        : null,
      usage: await usageOf(config, who),
    };
  }

  async function cloudSettings(config: AiGatewayConfig) {
    const [management, runtimeKey] = await Promise.all([
      options.managementKey?.().catch(() => undefined),
      keyOf().catch(() => undefined),
    ]);
    const [model, keyData, creditsData, live] = await Promise.all([
      selectedCloudModelId(),
      providerData('key', runtimeKey),
      providerData('credits', management ?? runtimeKey),
      openRouterCatalog(runtimeKey),
    ]);
    const key = z
      .object({ usage: z.number(), limit: z.number().nullable(), limit_remaining: z.number().nullable() })
      .safeParse(keyData);
    const account = z.object({ total_credits: z.number(), total_usage: z.number() }).safeParse(creditsData);
    return {
      models: config.models.map(({ id, label, upstream }) => ({ id, label, upstream })),
      catalog: live
        ? [...live.values()].map(({ id, label, upstream, price }) => ({ id, label, upstream, price }))
        : null,
      model,
      key: key.success
        ? { used: key.data.usage, limit: key.data.limit, remaining: key.data.limit_remaining }
        : null,
      account: account.success
        ? {
            used: account.data.total_usage,
            remaining: usd(account.data.total_credits - account.data.total_usage),
          }
        : null,
      managementConfigured: Boolean(management),
      keyEditable: Boolean(options.openRouterKeyFile),
      keyConfigured: Boolean(runtimeKey),
      keyHint: maskKeyHint(runtimeKey),
    };
  }

  /** Refuses before calling an upstream provider when the person, their department or the organization is at its cap. */
  async function admit(config: AiGatewayConfig, who: Who, skipCashCaps = false) {
    const totals = await options.ledger.totals(monthOf(now()));
    const department = departmentOf(config, who.email);
    if (!skipCashCaps) {
      const testing = isTestUser(config, who.email) ? config.budget.testing : undefined;
      const spent = budgetSpend(config, totals);
      if (testing) {
        if (spent.testUsd >= testing.monthlyUsd)
          throw new ProxyError(429, 'quota_exceeded', 'งบทดสอบ AI เดือนนี้หมดแล้ว แจ้งผู้ดูแล');
      } else if (spent.staffUsd >= config.budget.orgMonthlyUsd)
        throw new ProxyError(429, 'quota_exceeded', 'งบ AI ขององค์กรเดือนนี้หมดแล้ว แจ้งผู้ดูแล');
      if (
        !testing &&
        department?.monthlyUsd !== undefined &&
        (totals.departments.get(department.id)?.usd ?? 0) >= department.monthlyUsd
      )
        throw new ProxyError(429, 'quota_exceeded', `งบ AI ของ${department.name}เดือนนี้หมดแล้ว`);
      if (!testing && (totals.users.get(who.userId)?.usd ?? 0) >= userCapUsd(config, who.email))
        throw new ProxyError(429, 'quota_exceeded', 'โควตา AI ของคุณเดือนนี้หมดแล้ว');
    }
    if ((active.get(who.userId) ?? 0) >= config.budget.userConcurrency)
      throw new ProxyError(429, 'too_many_requests', 'มีงานที่กำลังทำอยู่หลายงาน รอสักครู่', 5);
    return department?.id ?? UNASSIGNED.id;
  }

  function upstreamBody(input: Record<string, unknown>, model: AiModel, config: AiGatewayConfig, who: Who) {
    const body: Record<string, unknown> = {};
    for (const field of PASS_THROUGH) if (input[field] !== undefined) body[field] = input[field];
    const asked = [input.max_tokens, input.max_completion_tokens].find((n) => Number.isSafeInteger(n)) as
      number | undefined;
    body.model = model.upstream;
    body.max_tokens = Math.max(1, Math.min(asked ?? model.maxOutputTokens, model.maxOutputTokens));
    if (body.stream === true) body.stream_options = { include_usage: true };
    if (model.endpoint) {
      // The organization's own server: plain OpenAI fields only, nothing OpenRouter-specific and no pseudonym.
      delete body.reasoning;
      if (model.endpoint.reasoningEffort) body.reasoning_effort = model.endpoint.reasoningEffort;
      return body;
    }
    const levels = reasoningOf.get(model.upstream);
    if (levels && body.reasoning !== undefined) {
      const reasoning = reasoningFor(body.reasoning, levels);
      if (reasoning === undefined) delete body.reasoning;
      else body.reasoning = reasoning;
    }
    body.usage = { include: true };
    // Zero Data Retention and no training on our prompts, on every request, whatever the account settings are.
    const providers = model.providers ?? config.providers;
    body.provider = {
      zdr: true,
      data_collection: 'deny',
      ...(providers?.length ? { only: providers } : {}),
      ...(model.quantizations ? { quantizations: model.quantizations } : {}),
    };
    // A stable pseudonym lets OpenRouter tell people apart for abuse limits without learning who they are.
    body.user = createHash('sha256').update(`step:${who.userId}`).digest('hex').slice(0, 32);
    // Cache prices from the catalog tell which models cache only when asked.
    applyPromptCache(body, input, priced(model), who.userId);
    return body;
  }

  /** After a stream ends early OpenRouter has still billed what it generated; ask for the figure, else estimate. */
  async function settle(
    generationId: string | undefined,
    model: AiModel,
    estimateTokens: number,
  ): Promise<Cost> {
    if (!model.endpoint && generationId && /^[\w-]{1,120}$/.test(generationId)) {
      for (const delay of settleDelays) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        try {
          const response = await request(`${upstream}/generation?id=${encodeURIComponent(generationId)}`, {
            headers: { authorization: `Bearer ${await openRouterKey()}` },
            signal: AbortSignal.timeout(10_000),
          });
          if (!response.ok) {
            await response.body?.cancel();
            continue;
          }
          const data = ((await response.json()) as any)?.data;
          if (typeof data?.total_cost === 'number') {
            const cachedTokens = Number(data.native_tokens_cached) || 0;
            const saved = data.cache_discount;
            return {
              inputTokens: Number(data.tokens_prompt) || 0,
              outputTokens: Number(data.tokens_completion) || 0,
              cachedTokens: cachedTokens > 0 ? cachedTokens : 0,
              costUsd: usd(data.total_cost),
              costSource: 'provider' as const,
              ...(typeof saved === 'number' && Number.isFinite(saved) && saved !== 0
                ? { cacheSavedUsd: usd(saved) }
                : {}),
            };
          }
        } catch {
          // try again after the next delay
        }
      }
    }
    return costOf(model, { prompt_tokens: estimateTokens, completion_tokens: 0 });
  }

  async function freeTrial(req: IncomingMessage, res: ServerResponse, who: Who) {
    if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
    const config = await settings();
    const trial = config.freeTrial;
    if (!trial?.approved)
      throw new ProxyError(403, 'free_trial_disabled', 'ผู้ดูแลระบบยังไม่อนุมัติให้ทดลองโมเดลฟรี');
    if (!TrialRequest.safeParse(await readJson(req, 1024)).success)
      throw new ProxyError(400, 'free_trial_consent_required', 'ยืนยันว่าผู้ให้บริการอาจเก็บข้อความทดลอง');
    try {
      assertSafeText(trial.syntheticPrompt);
    } catch {
      throw new ProxyError(400, 'free_trial_prompt_blocked', 'ข้อความทดลองมีรูปแบบข้อมูลที่ไม่อนุญาต');
    }
    if (trialInFlight) throw new ProxyError(429, 'too_many_requests', 'มีการทดลองอยู่ รอสักครู่', 5);
    trialInFlight = true;
    try {
      const key = await options.freeTrialKey?.().catch(() => undefined);
      if (!key) throw new ProxyError(503, 'free_trial_not_ready', 'ยังไม่ได้ตั้งค่า key สำหรับทดลอง');
      const catalog: unknown = await providerData('models', key);
      if (!Array.isArray(catalog))
        throw new ProxyError(503, 'catalog_unavailable', 'โหลดรายการโมเดลจาก OpenRouter ไม่สำเร็จ');
      const eligible = catalog.some((entry: unknown) => {
        const model = TrialCatalogModel.safeParse(entry);
        if (!model.success) return false;
        const { id, pricing, architecture } = model.data;
        return (
          id === trial.upstream &&
          pricing.prompt === 0 &&
          pricing.completion === 0 &&
          Object.values(pricing).every((price) => price === 0) &&
          architecture.input_modalities.includes('text') &&
          architecture.output_modalities.includes('text')
        );
      });
      if (!eligible)
        throw new ProxyError(
          400,
          'free_trial_model_unavailable',
          'โมเดลทดลองต้องรองรับข้อความและมีราคาศูนย์',
        );
      const response = await request(`${upstream}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: trial.upstream,
          messages: [{ role: 'user', content: trial.syntheticPrompt }],
          max_tokens: 1024,
          stream: false,
          provider: {
            data_collection: 'allow',
            allow_fallbacks: false,
            max_price: { prompt: 0, completion: 0, request: 0, image: 0 },
          },
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      }).catch(() => {
        throw new ProxyError(502, 'upstream_unreachable', 'ติดต่อผู้ให้บริการ AI ไม่ได้ ลองใหม่อีกครั้ง');
      });
      if (!response.ok) {
        const reason = await upstreamError(response);
        throw mapUpstream(response, reason.contextTooLong);
      }
      const result = TrialResponse.safeParse(
        await readLimited(response, 65536)
          .then(JSON.parse)
          .catch(() => undefined),
      );
      if (!result.success) throw new ProxyError(502, 'upstream_invalid', 'ผู้ให้บริการ AI ตอบกลับผิดรูปแบบ');
      const { choices, usage } = result.data;
      const model = { id: 'openrouter-free-trial', upstream: trial.upstream, price: { input: 0, output: 0 } };
      const charged = usage.cost !== undefined && usage.cost !== 0;
      await recorder(who, departmentOf(config, who.email)?.id ?? UNASSIGNED.id, model, {
        feature: 'trial',
      })(charged ? 'error' : 'ok', costOf(model, usage));
      if (charged)
        throw new ProxyError(502, 'free_trial_unexpected_cost', 'ผู้ให้บริการรายงานค่าใช้จ่ายสำหรับการทดลอง');
      return send(res, 200, { text: choices[0].message.content, usage, data_policy: 'free-may-train' });
    } finally {
      trialInFlight = false;
    }
  }

  async function chat(req: IncomingMessage, res: ServerResponse, who: Who) {
    const config = await settings();
    const input = await readJson(req);
    const asked = config.models.find((m) => m.id === input.model && openTo(m, who.email));
    if (!asked) throw new ProxyError(400, 'model_not_allowed', 'องค์กรไม่ได้เปิดโมเดลนี้');
    if (!Array.isArray(input.messages) || !input.messages.length || input.messages.length > 1_000)
      throw new ProxyError(400, 'invalid_request', 'คำขอไม่ถูกต้อง');
    const hasAttachment = carriesAttachment(input.messages);
    const key = await keyOf().catch(() => undefined);
    const backup = await backupCandidatesFor(asked, hasAttachment);
    if (!key && !backup.candidates.length) {
      throw new ProxyError(503, 'ai_not_ready', 'ระบบ AI ขององค์กรยังไม่เปิดใช้ แจ้งผู้ดูแล');
    }
    const routing = await readRouting();
    let imageModel: AiModel | undefined;
    if (hasAttachment && routing.visionModel) {
      const picked = await resolveRoutingModel(config, routing.visionModel, key).catch(() => undefined);
      if (picked && openTo(picked, who.email)) imageModel = standIn(config, picked, asked);
    }
    if (!imageModel && hasAttachment) imageModel = readerFor(config, asked);
    const first = imageModel ?? (key ? await textModel(config, asked, who, key) : asked);
    // The levels each model takes are needed only when one was asked for, and one read of them is enough. A request for
    // the organization's own server or a primary override backup provider never reaches out to OpenRouter first.
    if (
      input.reasoning !== undefined &&
      key &&
      !backup.usePrimaryFirst &&
      !first.endpoint &&
      !reasoningOf.size
    )
      await openRouterCatalog(key);
    const kind = { feature: chatFeature(asked.id, hasAttachment), toolStep: continuesTool(input.messages) };
    const skipCashCaps = Boolean(
      backup.usePrimaryFirst && backup.candidates[0] && !backup.candidates[0].provider.countInBudget,
    );
    const department = await admit(config, who, skipCashCaps);
    active.set(who.userId, (active.get(who.userId) ?? 0) + 1);
    const abort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abort.abort();
    };
    res.on('close', onClose);

    const tryBackupChain = async (
      candidates: BackupCandidate[],
      streamStarted: boolean,
    ): Promise<{ handled: boolean; lastError?: ProxyError; streamTail?: string[] }> => {
      let lastError: ProxyError | undefined;
      let streamTail: string[] | undefined;
      for (const candidate of candidates) {
        if (abort.signal.aborted) return { handled: true };
        const response = await callBackup(candidate, input, abort.signal);
        if (!response) return { handled: true };
        const recordBackup = (outcome: UsageEntry['outcome'], cost: Cost, extra: { tools?: string[] } = {}) =>
          recorder(
            who,
            department,
            candidate.billedModel,
            kind,
          )(
            outcome,
            candidate.provider.countInBudget ? cost : { ...cost, costUsd: 0, costSource: 'price' },
            extra,
          );
        if (!response.ok) {
          const reason = await upstreamError(response);
          console.error('ai backup upstream', response.status, reason.code, candidate.billedModel.upstream);
          await recordBackup('error', NO_COST);
          lastError = mapUpstream(response, reason.contextTooLong);
          if (!failoverStatus(response.status)) throw lastError;
          continue;
        }
        const estimateTokens = Math.ceil(JSON.stringify(backupBody(input, candidate)).length / 3);
        if (input.stream === true) {
          const result = await stream(
            response,
            res,
            abort.signal,
            candidate.billedModel,
            recordBackup,
            estimateTokens,
            settle,
            streamStarted || res.headersSent,
            quiet,
          );
          streamStarted = true;
          if (result.empty || result.failed) {
            streamTail = result.tail;
            continue;
          }
          res.end();
          return { handled: true };
        }
        const text = await readLimited(response, RESPONSE_LIMIT);
        let data: any;
        try {
          data = JSON.parse(text);
        } catch {
          lastError = new ProxyError(502, 'upstream_invalid', 'ผู้ให้บริการ AI ตอบกลับผิดรูปแบบ');
          await recordBackup('error', NO_COST);
          continue;
        }
        const tools = new ToolNames();
        tools.addMessage(data?.choices?.[0]?.message);
        await recordBackup('ok', backupCost(candidate, data?.usage), { tools: tools.names() });
        send(res, 200, data);
        return { handled: true };
      }
      return { handled: false, lastError, streamTail };
    };

    try {
      if (backup.usePrimaryFirst && backup.candidates.length > 0) {
        const primaryAttempt = await tryBackupChain(backup.candidates, false);
        if (primaryAttempt.handled) return;
        if (!key) {
          if (primaryAttempt.streamTail) {
            for (const event of primaryAttempt.streamTail) res.write(event);
            res.end();
            return;
          }
          throw (
            primaryAttempt.lastError ??
            new ProxyError(502, 'upstream_failed', 'ผู้ให้บริการ AI สำรองขัดข้อง ลองใหม่อีกครั้ง')
          );
        }
        // Primary override failed before streaming an answer and OpenRouter has a key: fall back to OpenRouter below.
      }

      if (!key && !first.endpoint) {
        const onlyBackup = await tryBackupChain(backup.candidates, false);
        if (onlyBackup.handled) return;
        if (onlyBackup.streamTail) {
          for (const event of onlyBackup.streamTail) res.write(event);
          res.end();
          return;
        }
        throw (
          onlyBackup.lastError ??
          new ProxyError(502, 'upstream_failed', 'ผู้ให้บริการ AI สำรองขัดข้อง ลองใหม่อีกครั้ง')
        );
      }

      let model = first;
      for (let attempt = 0; ; attempt++) {
        let response: Response | undefined;
        try {
          response = await callUpstream(input, model, config, who, abort.signal);
        } catch (err) {
          if (!backup.usePrimaryFirst && backup.candidates.length > 0 && !abort.signal.aborted) {
            const failover = await tryBackupChain(backup.candidates, false);
            if (failover.handled) return;
            if (failover.streamTail) {
              for (const event of failover.streamTail) res.write(event);
              res.end();
              return;
            }
          }
          throw err;
        }
        if (!response) return;
        const record = recorder(who, department, model, kind);
        const billed = priced(model);
        if (!response.ok) {
          const reason = await upstreamError(response);
          console.error('ai upstream', response.status, reason.code, model.id);
          await record('error', costOf(billed, {}));
          const fallback = config.models.find((m) => m.id === model.fallback && openTo(m, who.email));
          // Providers down, overloaded or none left under our data rules: try the stand-in once.
          if (fallback && attempt === 0 && retryable(response.status) && !abort.signal.aborted) {
            model = fallback;
            continue;
          }
          // OpenRouter credit exhausted (402), rate limited, or down: fail over automatically to OpenCode Zen / backups.
          if (
            !backup.usePrimaryFirst &&
            backup.candidates.length > 0 &&
            failoverStatus(response.status) &&
            !abort.signal.aborted
          ) {
            const failover = await tryBackupChain(backup.candidates, false);
            if (failover.handled) return;
            if (failover.streamTail) {
              for (const event of failover.streamTail) res.write(event);
              res.end();
              return;
            }
          }
          throw mapUpstream(response, reason.contextTooLong);
        }
        const body = upstreamBody(input, model, config, who);
        // Rough size of the prompt in tokens, only for estimating a request OpenRouter never reported on.
        const estimateTokens = Math.ceil(JSON.stringify(body).length / 3);
        if (input.stream === true) {
          let result = await stream(
            response,
            res,
            abort.signal,
            billed,
            record,
            estimateTokens,
            settle,
            // A primary-override backup may already have opened the stream before it failed.
            res.headersSent,
            quiet,
          );
          // A normal stream with no answer (reasoning only) is asked again behind the same response: first with
          // reasoning off (or told to answer, after tool results), then on the model's emptyAnswerFallback. A provider error inside the stream before any
          // answer text (OpenRouter sends it as an event in a 200 stream) is asked again as it was, then on the
          // model's stand-in. Either way the client sees one stream that ends in an answer.
          const plan = result.empty
            ? emptyAnswerPlan(input, model, config)
            : result.failed
              ? streamErrorPlan(input, model, config, who.email)
              : [];
          for (const next of plan) {
            if (!(result.empty || result.failed) || abort.signal.aborted) break;
            const again = await callUpstream(next.input, next.model, config, who, abort.signal).catch(
              () => undefined,
            );
            if (!again) break;
            const recordAgain = recorder(who, department, next.model, kind);
            if (!again.ok) {
              const reason = await upstreamError(again);
              console.error('ai upstream', again.status, reason.code, next.model.id, 'retry');
              await recordAgain('error', costOf(next.model, {}));
              continue;
            }
            const estimateAgain = Math.ceil(
              JSON.stringify(upstreamBody(next.input, next.model, config, who)).length / 3,
            );
            result = await stream(
              again,
              res,
              abort.signal,
              priced(next.model),
              recordAgain,
              estimateAgain,
              settle,
              true,
              quiet,
            );
          }
          // Still no answer after OpenRouter retries: try enabled backup providers behind the same open SSE response.
          if (
            (result.empty || result.failed) &&
            !backup.usePrimaryFirst &&
            backup.candidates.length > 0 &&
            !abort.signal.aborted
          ) {
            const failover = await tryBackupChain(backup.candidates, true);
            if (failover.handled) return;
          }
          // Out of tries: the held end of the last stream goes out as it came, so the client reports it as before.
          if (result.empty || result.failed) for (const event of result.tail) res.write(event);
          res.end();
        } else {
          const text = await readLimited(response, RESPONSE_LIMIT);
          let data: any;
          try {
            data = JSON.parse(text);
          } catch {
            throw new ProxyError(502, 'upstream_invalid', 'ผู้ให้บริการ AI ตอบกลับผิดรูปแบบ');
          }
          const tools = new ToolNames();
          tools.addMessage(data?.choices?.[0]?.message);
          await record('ok', costOf(billed, data?.usage), { tools: tools.names() });
          send(res, 200, data);
        }
        return;
      }
    } finally {
      res.off('close', onClose);
      const left = (active.get(who.userId) ?? 1) - 1;
      if (left > 0) active.set(who.userId, left);
      else active.delete(who.userId);
    }
  }

  /**
   * One picture through OpenRouter's Images API. The person's money cap still applies, plus a monthly picture count
   * (budget.userMonthlyImages). OpenRouter bills a picture only when it is delivered, so a failure is recorded at $0.
   */
  async function image(req: IncomingMessage, res: ServerResponse, who: Who) {
    const config = await settings();
    const input = await readJson(req);
    if (!config.imageModels.length)
      throw new ProxyError(403, 'images_disabled', 'องค์กรยังไม่เปิดการสร้างรูป แจ้งผู้ดูแล');
    const model =
      input.model === undefined
        ? defaultImageModel(config)
        : config.imageModels.find((m) => m.id === input.model);
    if (!model) throw new ProxyError(400, 'model_not_allowed', 'องค์กรไม่ได้เปิดโมเดลนี้');
    if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 32_000)
      throw new ProxyError(400, 'invalid_request', 'คำขอไม่ถูกต้อง');
    if (input.n !== undefined && input.n !== 1)
      throw new ProxyError(400, 'invalid_request', 'สร้างได้ครั้งละ 1 รูป');
    const key = await openRouterKey();
    const department = await admit(config, who);
    const made = (await options.ledger.totals(monthOf(now()))).users.get(who.userId)?.images ?? 0;
    if (made >= config.budget.userMonthlyImages)
      throw new ProxyError(429, 'quota_exceeded', 'โควตาสร้างรูปของคุณเดือนนี้หมดแล้ว');
    const body: Record<string, unknown> = { model: model.upstream, prompt: input.prompt };
    for (const field of IMAGE_OPTIONS) if (input[field] !== undefined) body[field] = input[field];
    const references = imageReferences(input.input_references);
    if (references) body.input_references = references;
    body.n = 1;
    body.response_format = 'b64_json';
    // Zero Data Retention on every picture request too. The Images API documents `zdr` but not every model takes
    // `data_collection`, so ZDR (which already rules out training on the prompt) is the one rule sent.
    const providers = model.providers ?? config.providers;
    body.provider = { zdr: true, ...(providers?.length ? { only: providers } : {}) };
    body.user = createHash('sha256').update(`step:${who.userId}`).digest('hex').slice(0, 32);
    const record = recorder(who, department, model, { feature: 'image' });
    active.set(who.userId, (active.get(who.userId) ?? 0) + 1);
    const abort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abort.abort();
    };
    res.on('close', onClose);
    try {
      let response: Response;
      try {
        response = await request(`${upstream}/images`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${key}`,
            'content-type': 'application/json',
            'x-title': 'STeP AI',
          },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(300_000)]),
        });
      } catch {
        if (abort.signal.aborted) return void (await record('cancelled', NO_COST));
        throw new ProxyError(502, 'upstream_unreachable', 'ติดต่อผู้ให้บริการ AI ไม่ได้ ลองใหม่อีกครั้ง');
      }
      if (!response.ok) {
        const reason = await upstreamError(response);
        console.error('ai upstream', response.status, reason.code, model.id);
        await record('error', NO_COST);
        // 404: no provider of this model meets Zero Data Retention (or the settings' provider list).
        if (response.status === 404)
          throw new ProxyError(
            502,
            'image_unavailable',
            'ไม่มีผู้ให้บริการโมเดลภาพนี้ที่ไม่เก็บข้อมูล แจ้งผู้ดูแล',
          );
        throw mapUpstream(response, false);
      }
      let data: any;
      try {
        data = JSON.parse(await readLimited(response, IMAGE_RESPONSE_LIMIT));
      } catch (error) {
        if (error instanceof ProxyError) throw error;
        throw new ProxyError(502, 'upstream_invalid', 'ผู้ให้บริการ AI ตอบกลับผิดรูปแบบ');
      }
      const picture = data?.data?.[0];
      if (typeof picture?.b64_json !== 'string' || !picture.b64_json)
        throw new ProxyError(502, 'upstream_invalid', 'ผู้ให้บริการ AI ตอบกลับผิดรูปแบบ');
      const reported = data?.usage?.cost;
      const provider = typeof reported === 'number' && Number.isFinite(reported) && reported >= 0;
      await record('ok', {
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        costUsd: usd(provider ? reported : model.pricePerImageUsd),
        costSource: provider ? 'provider' : 'price',
        images: 1,
      });
      // Only the picture goes back: no upstream ids, providers or anything else OpenRouter added.
      send(res, 200, {
        created: Number.isSafeInteger(data.created) ? data.created : Math.floor(now() / 1000),
        model: model.id,
        data: [
          {
            b64_json: picture.b64_json,
            ...(typeof picture.media_type === 'string' ? { media_type: picture.media_type } : {}),
          },
        ],
      });
    } finally {
      res.off('close', onClose);
      const left = (active.get(who.userId) ?? 1) - 1;
      if (left > 0) active.set(who.userId, left);
      else active.delete(who.userId);
    }
  }

  /**
   * Text read aloud through OpenRouter's speech API, always with Zero Data Retention. The answer is MP3 bytes, so the
   * cost is estimated from the configured price per 1,000 characters; a monthly character count caps each person.
   */
  async function speech(req: IncomingMessage, res: ServerResponse, who: Who) {
    const config = await settings();
    const input = await readJson(req, 64 * 1024);
    if (!config.speechModels.length)
      throw new ProxyError(403, 'speech_disabled', 'องค์กรยังไม่เปิดการทำเสียงพูด แจ้งผู้ดูแล');
    const model: AiSpeechModel | undefined =
      input.model === undefined
        ? defaultSpeechModel(config)
        : config.speechModels.find((m) => m.id === input.model);
    if (!model) throw new ProxyError(400, 'model_not_allowed', 'องค์กรไม่ได้เปิดโมเดลนี้');
    const text = typeof input.input === 'string' ? input.input.trim() : '';
    if (!text || text.length > SPEECH_INPUT_LIMIT)
      throw new ProxyError(400, 'invalid_request', `ข้อความต้องยาว 1–${SPEECH_INPUT_LIMIT} ตัวอักษร`);
    const voice =
      input.voice === undefined
        ? model.voice
        : typeof input.voice === 'string' &&
            (input.voice === model.voice || model.voices?.includes(input.voice))
          ? input.voice
          : null;
    if (voice === null) throw new ProxyError(400, 'invalid_request', 'องค์กรไม่ได้เปิดเสียงนี้');
    if (
      input.instructions !== undefined &&
      (typeof input.instructions !== 'string' || input.instructions.length > 500)
    )
      throw new ProxyError(400, 'invalid_request', 'คำขอไม่ถูกต้อง');
    const key = await openRouterKey();
    const department = await admit(config, who);
    const used = (await options.ledger.totals(monthOf(now()))).users.get(who.userId)?.speechChars ?? 0;
    if (used + text.length > config.budget.userMonthlySpeechChars)
      throw new ProxyError(429, 'quota_exceeded', 'โควตาทำเสียงพูดของคุณเดือนนี้หมดแล้ว');
    const providers = model.providers ?? config.providers;
    const body: Record<string, unknown> = {
      model: model.upstream,
      input: text,
      response_format: 'mp3',
      ...(voice ? { voice } : {}),
      ...(typeof input.instructions === 'string' && input.instructions.trim()
        ? { instructions: input.instructions.trim() }
        : {}),
      provider: { zdr: true, data_collection: 'deny', ...(providers?.length ? { only: providers } : {}) },
      user: createHash('sha256').update(`step:${who.userId}`).digest('hex').slice(0, 32),
    };
    const record = recorder(who, department, model, { feature: 'speech' });
    active.set(who.userId, (active.get(who.userId) ?? 0) + 1);
    const abort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abort.abort();
    };
    res.on('close', onClose);
    try {
      let response: Response;
      try {
        response = await request(`${upstream}/audio/speech`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${key}`,
            'content-type': 'application/json',
            'x-title': 'STeP AI',
          },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(180_000)]),
        });
      } catch {
        if (abort.signal.aborted) return void (await record('cancelled', NO_COST));
        throw new ProxyError(502, 'upstream_unreachable', 'ติดต่อผู้ให้บริการ AI ไม่ได้ ลองใหม่อีกครั้ง');
      }
      if (!response.ok) {
        const reason = await upstreamError(response);
        console.error('ai upstream', response.status, reason.code, model.id);
        await record('error', NO_COST);
        if (response.status === 404)
          throw new ProxyError(
            502,
            'speech_unavailable',
            'ไม่มีผู้ให้บริการเสียงพูดนี้ที่ไม่เก็บข้อมูล แจ้งผู้ดูแล',
          );
        throw mapUpstream(response, false);
      }
      const type = response.headers.get('content-type') ?? '';
      if (/json|text\//i.test(type)) {
        await response.body?.cancel().catch(() => {});
        await record('error', NO_COST);
        throw new ProxyError(502, 'upstream_invalid', 'ผู้ให้บริการ AI ตอบกลับผิดรูปแบบ');
      }
      const audio = await readLimitedBytes(response, SPEECH_RESPONSE_LIMIT);
      if (!audio.length) {
        await record('error', NO_COST);
        throw new ProxyError(502, 'upstream_invalid', 'ผู้ให้บริการ AI ตอบกลับผิดรูปแบบ');
      }
      await record('ok', {
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        costUsd: usd((text.length / 1000) * model.pricePer1kCharsUsd),
        costSource: 'price',
        speechChars: text.length,
      });
      res.writeHead(200, {
        'content-type': 'audio/mpeg',
        'content-length': String(audio.length),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-step-model': model.id,
      });
      res.end(audio);
    } finally {
      res.off('close', onClose);
      const left = (active.get(who.userId) ?? 1) - 1;
      if (left > 0) active.set(who.userId, left);
      else active.delete(who.userId);
    }
  }

  function recorder(
    who: Who,
    department: string,
    model: Pick<AiModel, 'id' | 'upstream'>,
    kind: { feature: Feature; toolStep?: boolean },
  ) {
    const base = {
      userId: who.userId,
      email: who.email,
      department,
      model: model.id,
      upstream: model.upstream,
      feature: kind.feature,
      source: who.cloud ? ('web' as const) : ('desktop' as const),
      ...(kind.toolStep ? { toolStep: true } : {}),
    };
    return (outcome: UsageEntry['outcome'], cost: Cost, extra: { tools?: string[] } = {}) => {
      // The cache saving needs a cache read price; when the settings file has none, load OpenRouter's catalog in the
      // background so the next requests can be estimated (priced() reads it, never waiting).
      if ((cost.cachedTokens > 0 || (cost.cacheWriteTokens ?? 0) > 0) && cost.cacheSavedUsd === undefined)
        void openRouterKey()
          .then(openRouterCatalog)
          .catch(() => null);
      return options.ledger
        .record({
          at: new Date(now()).toISOString(),
          ...base,
          ...cost,
          outcome,
          ...(extra.tools?.length ? { tools: extra.tools } : {}),
        })
        .catch(() => {});
    };
  }

  /** Undefined when the employee went away before OpenRouter answered. */
  async function callUpstream(
    input: Record<string, unknown>,
    model: AiModel,
    config: AiGatewayConfig,
    who: Who,
    signal: AbortSignal,
  ): Promise<Response | undefined> {
    if (model.endpoint) return ownServer(input, model, config, who, signal);
    const key = await openRouterKey();
    try {
      return await request(`${upstream}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          'x-title': 'STeP AI',
        },
        body: JSON.stringify(upstreamBody(input, model, config, who)),
        redirect: 'error',
        // A long draft (a TOR past 30,000 tokens) can stream for many minutes on a slow provider.
        signal: AbortSignal.any([signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
      });
    } catch {
      if (signal.aborted) return undefined;
      throw new ProxyError(502, 'upstream_unreachable', 'ติดต่อผู้ให้บริการ AI ไม่ได้ ลองใหม่อีกครั้ง');
    }
  }

  /**
   * One call to the organization's own server. A missing address, a server that does not start answering in time or
   * cannot be reached comes back as a 503 response, so the model's fallback answers instead of the person seeing an
   * error. Undefined when the employee went away.
   */
  async function ownServer(
    input: Record<string, unknown>,
    model: AiModel,
    config: AiGatewayConfig,
    who: Who,
    signal: AbortSignal,
  ): Promise<Response | undefined> {
    const endpoint = model.endpoint!;
    const down = (code: string) =>
      new Response(JSON.stringify({ error: { code, message: code } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    const base = await ownServerUrl(endpoint.baseUrlFile);
    if (!base) return down('endpoint_not_set');
    const key = endpoint.keyFile ? await ownServerKey(endpoint.keyFile) : undefined;
    if (endpoint.keyFile && !key) return down('endpoint_key_missing');
    const connect = new AbortController();
    const timer = setTimeout(() => connect.abort(), endpoint.connectTimeoutSeconds * 1000);
    try {
      return await request(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          ...(key ? { authorization: `Bearer ${key}` } : {}),
          'content-type': 'application/json',
        },
        body: JSON.stringify(upstreamBody(input, model, config, who)),
        redirect: 'error',
        signal: AbortSignal.any([signal, connect.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
      });
    } catch {
      if (signal.aborted) return undefined;
      return down(connect.signal.aborted ? 'endpoint_timeout' : 'endpoint_unreachable');
    } finally {
      // Only the wait for the first answer is limited; a long answer may stream on.
      clearTimeout(timer);
    }
  }

  async function usageOf(config: AiGatewayConfig, who: Who) {
    const month = monthOf(now());
    const totals = await options.ledger.totals(month);
    const mine = totals.users.get(who.userId);
    // Test accounts share one cap, so each sees the shared figure.
    const testing = isTestUser(config, who.email) ? config.budget.testing : undefined;
    const cap = testing?.monthlyUsd ?? userCapUsd(config, who.email);
    const spent = testing ? budgetSpend(config, totals).testUsd : (mine?.usd ?? 0);
    return {
      month,
      spentUsd: usd(spent),
      capUsd: cap,
      requests: mine?.requests ?? 0,
      images: mine?.images ?? 0,
      imageCap: config.imageModels.length ? config.budget.userMonthlyImages : 0,
      ...(config.budget.thbPerUsd
        ? {
            thbPerUsd: config.budget.thbPerUsd,
            spentThb: Math.round(spent * config.budget.thbPerUsd),
          }
        : {}),
    };
  }

  async function report(config: AiGatewayConfig, month: string, chosen: ChosenTeams = []) {
    const totals = await options.ledger.totals(month);
    const thb = (n: number) =>
      config.budget.thbPerUsd ? Math.round(n * config.budget.thbPerUsd) : undefined;
    const { names, teamOf: teamOfEmail } = reportTeams(config.departments, chosen);
    names.set(UNASSIGNED.id, UNASSIGNED.name);
    const featureRows = (map: Map<string, FeatureTally>) =>
      [...map]
        .sort((a, b) => b[1].requests - a[1].requests || b[1].usd - a[1].usd)
        .map(([id, t]) => ({
          id,
          name: featureName(id),
          requests: t.requests,
          spentUsd: usd(t.usd),
          spentThb: thb(t.usd),
          toolSteps: t.toolSteps,
        }));
    // Merge multiple userIds that share the same lowercase email so reports never split or overwrite a person.
    type MergedUser = {
      email: string;
      usd: number;
      requests: number;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      images: number;
      features: Map<string, FeatureTally>;
    };
    const mergedUsers = new Map<string, MergedUser>();
    for (const u of totals.users.values()) {
      const email = u.email.trim().toLowerCase();
      const merged = mergedUsers.get(email) ?? {
        email,
        usd: 0,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        images: 0,
        features: new Map<string, FeatureTally>(),
      };
      merged.usd += u.usd;
      merged.requests += u.requests;
      merged.inputTokens += u.inputTokens;
      merged.outputTokens += u.outputTokens;
      merged.cachedTokens += u.cachedTokens;
      merged.images += u.images;
      for (const [feature, f] of u.features) {
        const sum = merged.features.get(feature) ?? {
          ...f,
          usd: 0,
          requests: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          images: 0,
          speechChars: 0,
          toolSteps: 0,
        };
        sum.usd += f.usd;
        sum.requests += f.requests;
        sum.inputTokens += f.inputTokens;
        sum.outputTokens += f.outputTokens;
        sum.cachedTokens += f.cachedTokens;
        sum.images += f.images;
        sum.speechChars += f.speechChars;
        sum.toolSteps += f.toolSteps;
        merged.features.set(feature, sum);
      }
      mergedUsers.set(email, merged);
    }
    // Teams follow who is in which team now, so a team made mid-month also shows what its people used before.
    const teamOf = (email: string) => teamOfEmail.get(email) ?? UNASSIGNED.id;
    type TeamTally = { usd: number; requests: number; people: number; features: Map<string, FeatureTally> };
    const teams = new Map<string, TeamTally>(
      config.departments.map((d) => [d.id, { usd: 0, requests: 0, people: 0, features: new Map() }]),
    );
    for (const u of mergedUsers.values()) {
      const id = teamOf(u.email);
      const team = teams.get(id) ?? { usd: 0, requests: 0, people: 0, features: new Map() };
      team.usd += u.usd;
      team.requests += u.requests;
      team.people += 1;
      for (const [feature, f] of u.features) {
        const sum = team.features.get(feature) ?? {
          ...f,
          usd: 0,
          requests: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          images: 0,
          speechChars: 0,
          toolSteps: 0,
        };
        sum.usd += f.usd;
        sum.requests += f.requests;
        sum.inputTokens += f.inputTokens;
        sum.outputTokens += f.outputTokens;
        sum.cachedTokens += f.cachedTokens;
        sum.images += f.images;
        sum.speechChars += f.speechChars;
        sum.toolSteps += f.toolSteps;
        team.features.set(feature, sum);
      }
      teams.set(id, team);
    }
    const source = (id: 'desktop' | 'web' | 'unknown') => {
      const t = totals.sources.get(id);
      return { requests: t?.requests ?? 0, spentUsd: usd(t?.usd ?? 0), spentThb: thb(t?.usd ?? 0) };
    };
    const saved = await teamsSaved();
    // With a test budget the organization's figure is what its cap is checked against: staff only.
    const spent = budgetSpend(config, totals);
    return {
      month,
      ...(config.budget.testing
        ? {
            testing: {
              spentUsd: usd(spent.testUsd),
              spentThb: thb(spent.testUsd),
              capUsd: config.budget.testing.monthlyUsd,
            },
          }
        : {}),
      org: {
        spentUsd: usd(spent.staffUsd),
        capUsd: config.budget.orgMonthlyUsd,
        budget: {
          editable: Boolean(options.budgetFile),
          userCapUsd: config.budget.userMonthlyUsd,
          ...(config.budget.orgMonthlyMaxUsd ? { ceilingUsd: config.budget.orgMonthlyMaxUsd } : {}),
          ...(config.budget.thbPerUsd ? { thbPerUsd: config.budget.thbPerUsd } : {}),
        },
        spentThb: thb(spent.staffUsd),
        requests: totals.org.requests,
        // Prompt cache this month: input tokens read from / written to the cache and the estimated saving.
        cache: {
          inputTokens: totals.org.inputTokens,
          cachedTokens: totals.org.cachedTokens,
          cacheWriteTokens: totals.org.cacheWriteTokens,
          savedUsd: usd(totals.org.cacheSavedUsd),
          savedThb: thb(totals.org.cacheSavedUsd),
        },
      },
      eval: {
        requests: totals.eval.requests,
        spentUsd: usd(totals.eval.usd),
        spentThb: thb(totals.eval.usd),
      },
      departments: [...teams]
        .sort((a, b) => b[1].usd - a[1].usd || b[1].requests - a[1].requests)
        .map(([id, t]) => ({
          id,
          name: names.get(id) ?? id,
          spentUsd: usd(t.usd),
          spentThb: thb(t.usd),
          capUsd: config.departments.find((d) => d.id === id)?.monthlyUsd,
          requests: t.requests,
          people: t.people,
          features: featureRows(t.features).slice(0, 3),
        })),
      features: featureRows(totals.features),
      tools: [...totals.tools]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([name, calls]) => ({ name, calls })),
      sources: { desktop: source('desktop'), web: source('web'), unknown: source('unknown') },
      users: [...mergedUsers.values()]
        .sort((a, b) => b.usd - a.usd)
        .map((u) => ({
          email: u.email,
          department: names.get(teamOf(u.email)) ?? teamOf(u.email),
          spentUsd: usd(u.usd),
          spentThb: thb(u.usd),
          capUsd:
            config.budget.testing && isTestUser(config, u.email)
              ? config.budget.testing.monthlyUsd
              : userCapUsd(config, u.email),
          requests: u.requests,
          inputTokens: u.inputTokens,
          outputTokens: u.outputTokens,
          ...(u.cachedTokens > 0 ? { cachedTokens: u.cachedTokens } : {}),
          images: u.images,
          ...(u.features.size ? { topFeature: featureRows(u.features)[0].name } : {}),
        })),
      teams: {
        editable: Boolean(options.teamsFile),
        ...(saved?.updatedAt ? { updatedAt: saved.updatedAt } : {}),
        list: config.departments.map((d) => ({ id: d.id, name: d.name, members: d.members })),
      },
    };
  }

  async function teamsSaved() {
    return teamsStore?.read().catch(() => undefined);
  }

  return createServer(async (req, res) => {
    try {
      // Desktop and the runtimes call from Node, never from a web page; a browser origin is not a client here.
      if (req.headers.origin) throw new ProxyError(403, 'origin_denied', 'ไม่อนุญาต');
      const url = new URL(req.url ?? '/', 'http://localhost');
      // Served either at the root or under /ai when it shares a host name with the web app.
      const path = url.pathname.replace(/^\/ai(?=\/)/, '');
      if (req.method === 'GET' && path === '/healthz') {
        const orReady = Boolean(await keyOf().catch(() => undefined));
        const backupReady = orReady
          ? false
          : Boolean(
              await providersStore
                ?.readyProviders()
                .then((r) => r.providers.length > 0)
                .catch(() => false),
            );
        return send(res, 200, { ok: true, ready: orReady || backupReady });
      }
      const who = await identify(req);
      if (who.adminOnly && !path.startsWith('/v1/admin/'))
        throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
      if (req.method === 'GET' && path === '/v1/models') {
        const config = await settings();
        const first = defaultModel(config);
        const models = [first, ...config.models.filter((m) => m !== first && openTo(m, who.email))];
        // For the web's thinking-level choice. Desktop is not sent it: its own list has no such choice for these models.
        const levels = who.cloud
          ? new Map(
              await Promise.all(
                models.map(async (m) => [m.id, await thinkingLevels(config, m, who)] as const),
              ),
            )
          : undefined;
        return send(res, 200, {
          object: 'list',
          // The answer limit, in OpenRouter's shape, so Desktop asks for it instead of its 8,192-token default.
          data: models.map((m) => {
            const inputs = inputModalities(config, m);
            return {
              id: m.id,
              name: m.label,
              object: 'model',
              owned_by: 'step',
              max_completion_tokens: m.maxOutputTokens,
              // The window staff apps may fill, so Desktop keeps long chats within it instead of its 48,000 default.
              ...(m.contextWindow ? { context_length: m.contextWindow } : {}),
              top_provider: {
                max_completion_tokens: m.maxOutputTokens,
                ...(m.contextWindow ? { context_length: m.contextWindow } : {}),
              },
              // Desktop offers reading a picture or a scanned PDF only on a model listed with "image".
              ...(inputs ? { architecture: { input_modalities: inputs, output_modalities: ['text'] } } : {}),
              // Desktop and the web then send tool requests as native calls, several in one reply.
              ...(m.nativeTools
                ? {
                    supports_tools: true,
                    native_tool_calls: true,
                    ...(m.nativeToolLoop ? { native_tool_loop: true } : {}),
                  }
                : {}),
              ...(levels?.get(m.id) ? { reasoning: levels.get(m.id) } : {}),
            };
          }),
        });
      }
      if (req.method === 'POST' && path === '/v1/chat/completions') return await chat(req, res, who);
      if (req.method === 'GET' && path.startsWith('/v1/knowledge/')) {
        // 404 tells Desktop this server does not manage knowledge, so it keeps its usual Knowledge Pack source.
        const file = await options.knowledge?.(path.slice('/v1/knowledge/'.length));
        if (!file)
          throw new ProxyError(404, 'knowledge_not_managed', 'ไม่มีคลังความรู้ขององค์กรบนเครื่องนี้');
        res.writeHead(200, {
          'content-type': file.type,
          'content-length': String(file.body.length),
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        return void res.end(file.body);
      }
      if (req.method === 'GET' && path === '/v1/images/models') {
        const config = await settings();
        const first = defaultImageModel(config);
        const models = first ? [first, ...config.imageModels.filter((m) => m !== first)] : [];
        return send(res, 200, {
          object: 'list',
          data: models.map((m) => ({ id: m.id, name: m.label, object: 'model', owned_by: 'step' })),
        });
      }
      if (req.method === 'POST' && path === '/v1/images') return await image(req, res, who);
      if (req.method === 'GET' && path === '/v1/audio/models') {
        const config = await settings();
        const first = defaultSpeechModel(config);
        const models = first ? [first, ...config.speechModels.filter((m) => m !== first)] : [];
        return send(res, 200, {
          object: 'list',
          data: models.map((m) => ({
            id: m.id,
            name: m.label,
            object: 'model',
            owned_by: 'step',
            voices: [...new Set([m.voice, ...(m.voices ?? [])].filter(Boolean))],
          })),
        });
      }
      if (req.method === 'POST' && path === '/v1/audio/speech') return await speech(req, res, who);
      if (req.method === 'GET' && path === '/v1/usage')
        return send(res, 200, await usageOf(await settings(), who));
      if (req.method === 'GET' && path === '/v1/status')
        return send(res, 200, await statusOf(await settings(), who, url.searchParams.get('model')));
      if (req.method === 'POST' && path === '/v1/admin/openrouter/free-trial')
        return await freeTrial(req, res, who);
      if (req.method === 'PUT' && path === '/v1/admin/openrouter/key') {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        if (!options.openRouterKeyFile)
          throw new ProxyError(
            503,
            'ai_not_ready',
            'เซิร์ฟเวอร์นี้ไม่ได้เปิดให้เปลี่ยน OpenRouter Key ผ่านเว็บ',
          );
        const body = await readJson(req, 8_192);
        const candidate = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
        if (!OPENROUTER_KEY_PATTERN.test(candidate))
          throw new ProxyError(
            400,
            'invalid_api_key',
            'รูปแบบ OpenRouter API Key ไม่ถูกต้อง (ต้องขึ้นต้นด้วย sk-or-)',
          );
        const probe = await request(`${upstream}/key`, {
          headers: { authorization: `Bearer ${candidate}` },
          redirect: 'error',
          signal: AbortSignal.timeout(8_000),
        }).catch(() => {
          throw new ProxyError(502, 'upstream_unreachable', 'ติดต่อ OpenRouter เพื่อตรวจสอบ Key ไม่ได้');
        });
        await probe.body?.cancel().catch(() => {});
        if (probe.status === 401 || probe.status === 403)
          throw new ProxyError(400, 'invalid_api_key', 'OpenRouter ปฏิเสธ API Key นี้ กรุณาตรวจสอบอีกครั้ง');
        if (!probe.ok)
          throw new ProxyError(502, 'upstream_failed', 'OpenRouter ตอบกลับผิดพลาดขณะตรวจสอบ Key');
        await atomicSecretWrite(options.openRouterKeyFile, `${candidate}\n`);
        catalog = undefined;
        catalogRequest = undefined;
        return send(res, 200, await cloudSettings(await settings()));
      }
      if (path === '/v1/admin/providers' && req.method === 'GET') {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        const catalogTarget = url.searchParams.get('catalog')?.trim();
        if (catalogTarget) {
          if (providersStore) {
            const models = await providersStore
              .loadCatalog(catalogTarget, request, now, urlSafety)
              .catch(() => null);
            return send(res, 200, { catalog: models });
          }
          const preset = PROVIDER_PRESETS.find((p) => p.id === catalogTarget);
          if (!preset?.catalogUrl) return send(res, 200, { catalog: null });
          try {
            const safeUrl = await assertSafeProviderUrl(preset.catalogUrl, urlSafety);
            const resp = await request(safeUrl, { redirect: 'error', signal: AbortSignal.timeout(8_000) });
            if (!resp.ok) {
              await resp.body?.cancel();
              return send(res, 200, { catalog: null });
            }
            const models = parseBackupCatalog(JSON.parse(await readLimited(resp, 4 * 1024 * 1024)));
            return send(res, 200, { catalog: models.length ? models : null });
          } catch {
            return send(res, 200, { catalog: null });
          }
        }
        if (!providersStore) {
          return send(res, 200, {
            editable: false,
            mode: 'failover',
            primaryId: null,
            updatedAt: null,
            presets: PROVIDER_PRESETS,
            providers: [],
          });
        }
        return send(res, 200, await providersStore.publicView());
      }
      if (path === '/v1/admin/providers' && req.method === 'PUT') {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        if (!providersStore)
          throw new ProxyError(503, 'ai_not_ready', 'เซิร์ฟเวอร์นี้ยังไม่เปิดการตั้งค่าผู้ให้บริการสำรอง');
        const raw = await readJson(req, 32_768);
        const nowIso = new Date(now()).toISOString();
        const mapStoreError = (err: unknown): never => {
          const code = err instanceof Error ? err.message : '';
          if (code === 'PROVIDER_URL_INVALID')
            throw new ProxyError(
              400,
              'invalid_provider_url',
              'URL ของผู้ให้บริการไม่ถูกต้อง (ต้องเป็น https://)',
            );
          if (code === 'PROVIDER_URL_PRIVATE')
            throw new ProxyError(
              400,
              'invalid_provider_url',
              'ไม่อนุญาตให้ชี้ URL ไปยังเครือข่ายภายในองค์กร',
            );
          if (code === 'PROVIDER_KEY_INVALID')
            throw new ProxyError(400, 'invalid_api_key', 'รูปแบบ API Key ไม่ถูกต้อง');
          if (code === 'PROVIDER_KEY_REQUIRED')
            throw new ProxyError(400, 'invalid_api_key', 'กรุณากรอก API Key ก่อนเปิดใช้งานผู้ให้บริการสำรอง');
          if (code === 'PRIMARY_NOT_READY')
            throw new ProxyError(
              400,
              'invalid_request',
              'ต้องเปิดใช้งานและตั้งค่า API Key ก่อนตั้งเป็นผู้ให้บริการหลัก',
            );
          if (code === 'TOO_MANY_PROVIDERS')
            throw new ProxyError(400, 'invalid_request', 'เพิ่มผู้ให้บริการสำรองได้สูงสุด 10 รายการ');
          throw err;
        };
        if ('mode' in raw && !('preset' in raw)) {
          const parsed = ProviderModeInput.safeParse(raw);
          if (!parsed.success) throw new ProxyError(400, 'invalid_request', 'คำขอไม่ถูกต้อง');
          await providersStore.setMode(parsed.data, who.email, nowIso).catch(mapStoreError);
          return send(res, 200, await providersStore.publicView());
        }
        const parsed = ProviderUpsertInput.safeParse(raw);
        if (!parsed.success)
          throw new ProxyError(400, 'invalid_request', 'ข้อมูลผู้ให้บริการสำรองไม่ถูกต้อง');
        await providersStore.upsert(parsed.data, who.email, nowIso, urlSafety).catch(mapStoreError);
        return send(res, 200, await providersStore.publicView());
      }
      if (path === '/v1/admin/providers' && req.method === 'DELETE') {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        if (!providersStore)
          throw new ProxyError(503, 'ai_not_ready', 'เซิร์ฟเวอร์นี้ยังไม่เปิดการตั้งค่าผู้ให้บริการสำรอง');
        const id = url.searchParams.get('id') ?? '';
        if (!ProviderId.safeParse(id).success)
          throw new ProxyError(400, 'invalid_request', 'รหัสผู้ให้บริการไม่ถูกต้อง');
        await providersStore.remove(id, who.email, new Date(now()).toISOString());
        return send(res, 200, await providersStore.publicView());
      }
      if (path === '/v1/admin/providers/test' && req.method === 'POST') {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        const parsed = ProviderTestInput.safeParse(await readJson(req, 16_384));
        if (!parsed.success) throw new ProxyError(400, 'invalid_request', 'คำขอทดสอบไม่ถูกต้อง');
        const state = providersStore ? await providersStore.readState() : undefined;
        const saved = parsed.data.id ? state?.providers.find((p) => p.id === parsed.data.id) : undefined;
        const preset = parsed.data.preset
          ? presetById(parsed.data.preset)
          : saved
            ? presetById(saved.preset)
            : undefined;
        const rawUrl = (parsed.data.baseUrl?.trim() || saved?.baseUrl || preset?.baseUrl || '').trim();
        let safeBase: string;
        try {
          safeBase = await assertSafeProviderUrl(rawUrl, urlSafety);
        } catch (err) {
          const msg =
            err instanceof Error && err.message === 'PROVIDER_URL_PRIVATE'
              ? 'ไม่อนุญาตให้ชี้ URL ไปยังเครือข่ายภายในองค์กร'
              : 'URL ของผู้ให้บริการไม่ถูกต้อง (ต้องเป็น https://)';
          throw new ProxyError(400, 'invalid_provider_url', msg);
        }
        const candidateKey =
          parsed.data.apiKey?.trim() ||
          (saved && providersStore ? await providersStore.readKey(saved.id) : undefined) ||
          '';
        if (!PROVIDER_KEY_PATTERN.test(candidateKey))
          throw new ProxyError(400, 'invalid_api_key', 'กรุณากรอก API Key ที่ถูกต้องก่อนทดสอบ');
        const testModel = parsed.data.model?.trim() || saved?.chatModel || preset?.defaults.chatModel || '';
        if (!testModel) throw new ProxyError(400, 'invalid_request', 'กรุณาเลือกโมเดลสำหรับทดสอบ');
        const startedAt = now();
        const probe = await request(`${safeBase}/chat/completions`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${candidateKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: testModel,
            messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
            max_tokens: 16,
            temperature: 0,
            stream: false,
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        }).catch(() => {
          throw new ProxyError(502, 'upstream_unreachable', 'ติดต่อผู้ให้บริการสำรองไม่ได้ กรุณาตรวจ URL');
        });
        if (!probe.ok) {
          await probe.body?.cancel().catch(() => {});
          if (probe.status === 401 || probe.status === 403)
            throw new ProxyError(400, 'invalid_api_key', 'ผู้ให้บริการปฏิเสธ API Key นี้ (401/403)');
          if (probe.status === 402)
            throw new ProxyError(400, 'credit_balance_exhausted', 'บัญชีผู้ให้บริการสำรองนี้เครดิตหมด (402)');
          if (probe.status === 404)
            throw new ProxyError(
              400,
              'model_not_allowed',
              `ไม่พบโมเดล ${testModel} หรือ URL ปลายทางนี้ (404)`,
            );
          throw new ProxyError(502, 'upstream_failed', `ผู้ให้บริการตอบกลับสถานะ ${probe.status}`);
        }
        let data: any;
        try {
          data = JSON.parse(await readLimited(probe, 65_536));
        } catch {
          throw new ProxyError(502, 'upstream_invalid', 'ผู้ให้บริการตอบกลับผิดรูปแบบ');
        }
        if (!Array.isArray(data?.choices) || !data.choices.length)
          throw new ProxyError(502, 'upstream_invalid', 'ผู้ให้บริการไม่ได้ส่งคำตอบกลับมา');
        return send(res, 200, {
          ok: true,
          latencyMs: Math.max(0, now() - startedAt),
          model: typeof data.model === 'string' && data.model ? data.model : testModel,
        });
      }
      if (path === '/v1/admin/openrouter' && (req.method === 'GET' || req.method === 'PUT')) {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        const config = await settings();
        if (req.method === 'GET') return send(res, 200, await cloudSettings(config));
        const file = options.cloudModelFile;
        if (!file) throw new ProxyError(503, 'ai_not_ready', 'ยังไม่เปิดการตั้งค่าโมเดล');
        const { model: requested } = await readJson(req);
        const selected =
          typeof requested === 'string'
            ? await cloudModel(config, requested, await keyOf().catch(() => undefined))
            : undefined;
        if (requested !== null && !selected)
          throw new ProxyError(400, 'model_not_allowed', 'ไม่พบโมเดลสำหรับแชตใน OpenRouter');
        const model = selected?.id ?? null;
        await atomicWrite(file, (model ?? '') + '\n');
        if (options.routingFile) {
          const cur = await readRouting();
          await atomicWrite(
            options.routingFile,
            JSON.stringify({ ...cur, chatModel: model, updatedAt: new Date(now()).toISOString() }, null, 2) +
              '\n',
          );
        }
        return send(res, 200, { model });
      }
      if (path === '/v1/admin/routing' && (req.method === 'GET' || req.method === 'PUT')) {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        const config = await settings();
        const key = await keyOf().catch(() => undefined);
        const live = await openRouterCatalog(key);
        const defaults = {
          chatModel: defaultModel(config).id,
          documentModel: config.models.find((m) => m.id === 'step-long')?.id ?? defaultModel(config).id,
          visionModel: config.routes?.images ?? null,
        };
        const formatRouting = (r: StoredRouting) => ({
          chatModel: r.chatModel,
          documentModel: r.documentModel,
          visionModel: r.visionModel,
          updatedAt: r.updatedAt ?? null,
          defaults,
          models: config.models.map((m) => ({
            id: m.id,
            label: m.label,
            upstream: m.upstream,
            vision: Boolean(inputModalities(config, m)?.includes('image')),
          })),
          catalog: live
            ? [...live.values()].map(({ id, label, upstream, price }) => ({ id, label, upstream, price }))
            : null,
        });
        if (req.method === 'GET') return send(res, 200, formatRouting(await readRouting()));
        if (!options.routingFile) throw new ProxyError(503, 'ai_not_ready', 'ยังไม่เปิดการตั้งค่า Routing');
        const parsed = RoutingOverride.safeParse(await readJson(req));
        if (!parsed.success) throw new ProxyError(400, 'invalid_request', 'คำขอไม่ถูกต้อง');
        const cur = await readRouting();
        const resolveOpt = async (val: string | null | undefined, prev: string | null) => {
          if (val === undefined) return prev;
          if (val === null) return null;
          const m = await resolveRoutingModel(config, val, key);
          if (!m) throw new ProxyError(400, 'model_not_allowed', 'ไม่พบโมเดลนี้');
          return OpenRouterModelId.safeParse(val).success && m.upstream === val ? val : m.id;
        };
        const next: StoredRouting = {
          chatModel: await resolveOpt(parsed.data.chatModel, cur.chatModel),
          documentModel: await resolveOpt(parsed.data.documentModel, cur.documentModel),
          visionModel: await resolveOpt(parsed.data.visionModel, cur.visionModel),
          updatedAt: new Date(now()).toISOString(),
        };
        await writeRouting(next);
        return send(res, 200, formatRouting(next));
      }
      if (req.method === 'PUT' && path === '/v1/admin/teams') {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        if (!options.teamsFile) throw new ProxyError(503, 'ai_not_ready', 'ยังไม่เปิดการตั้งค่าทีม');
        const parsed = TeamsUpdate.safeParse(await readJson(req));
        if (!parsed.success) throw new ProxyError(400, 'invalid_request', 'ข้อมูลทีมไม่ถูกต้อง');
        const config = await settings();
        const next = nextTeams(config.departments, parsed.data, who.email, new Date(now()).toISOString());
        if (!next.teams) throw new ProxyError(400, 'invalid_request', next.problem ?? 'ข้อมูลทีมไม่ถูกต้อง');
        await writeTeams(options.teamsFile, next.teams);
        return send(res, 200, {
          teams: next.teams.teams.map((t) => ({ id: t.id, name: t.name, members: t.members })),
          updatedAt: next.teams.updatedAt,
        });
      }
      if (req.method === 'PUT' && path === '/v1/admin/budget') {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        if (!options.budgetFile) throw new ProxyError(503, 'ai_not_ready', 'ยังไม่เปิดการตั้งงบ');
        const parsed = BudgetUpdate.safeParse(await readJson(req));
        const ceilingUsd = (await settings()).budget.orgMonthlyMaxUsd ?? Infinity;
        if (!parsed.success || parsed.data.orgMonthlyUsd > ceilingUsd)
          throw new ProxyError(400, 'invalid_request', 'งบที่ตั้งไม่ถูกต้องหรือเกินเพดานของเซิร์ฟเวอร์');
        const updatedAt = new Date(now()).toISOString();
        await writeBudget(options.budgetFile, { ...parsed.data, updatedAt, updatedBy: who.email });
        return send(res, 200, { ...parsed.data, updatedAt });
      }
      if (req.method === 'GET' && path === '/v1/admin/usage') {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        const month = url.searchParams.get('month') ?? monthOf(now());
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
          throw new ProxyError(400, 'invalid_request', 'เดือนไม่ถูกต้อง');
        return send(res, 200, await report(await settings(), month));
      }
      // The same report from the web Gateway, with the teams people picked in their own settings.
      if (req.method === 'POST' && path === '/v1/admin/usage') {
        if (!who.admin) throw new ProxyError(403, 'forbidden', 'เฉพาะผู้ดูแล');
        const parsed = ReportRequest.safeParse(await readJson(req));
        if (!parsed.success) throw new ProxyError(400, 'invalid_request', 'คำขอไม่ถูกต้อง');
        const { month = monthOf(now()), chosenTeams } = parsed.data;
        return send(res, 200, await report(await settings(), month, chosenTeams));
      }
      throw new ProxyError(404, 'not_found', 'ไม่พบ');
    } catch (error) {
      const e =
        error instanceof ProxyError
          ? error
          : error instanceof Error && error.message === 'BODY_TOO_LARGE'
            ? new ProxyError(413, 'request_too_large', 'คำขอใหญ่เกินไป')
            : error instanceof Error && error.message === 'INVALID_JSON'
              ? new ProxyError(400, 'invalid_request', 'คำขอไม่ถูกต้อง')
              : new ProxyError(500, 'internal_error', 'เกิดข้อผิดพลาดในระบบ AI ขององค์กร');
      if (e.status === 500) console.error('ai gateway', error instanceof Error ? error.name : 'error');
      if (res.headersSent) return void res.end();
      if (e.retryAfter) res.setHeader('retry-after', String(e.retryAfter));
      send(res, e.status, { error: { code: e.code, type: e.code, message: e.thai } });
    }
  });
}

/**
 * Pass one upstream stream to the client, event by event, watching for the final usage figure and for an empty answer.
 * When the stream ends normally with no answer text and no tool call, its end (the finish event and [DONE]) is held
 * back and returned, so the caller can ask again behind the same response. A provider error event that arrives before
 * any answer text or tool call is held back the same way (`failed`); one after the answer has started goes through, as
 * the client has already shown part of it. A provider that goes silent (`quiet`) counts as such an error. The caller
 * ends the response.
 */
async function stream(
  response: Response,
  res: ServerResponse,
  signal: AbortSignal,
  model: AiModel,
  record: (outcome: UsageEntry['outcome'], cost: Cost, extra?: { tools?: string[] }) => Promise<void>,
  estimateTokens: number,
  settle: (id: string | undefined, model: AiModel, estimate: number) => Promise<Cost>,
  started: boolean,
  quiet: { firstMs: number; nextMs: number },
): Promise<{ empty: boolean; failed: boolean; tail: string[] }> {
  if (!started)
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    });
  let usage: unknown;
  let generationId: string | undefined;
  // Sizes only, never the text: enough to tell an empty answer (reasoning and no reply) from a cut stream in the log.
  let answerChars = 0;
  let reasoningChars = 0;
  let toolCalls = false;
  // Names of the host tools the answer asks for, for the monthly report; the text itself is dropped at the end.
  const toolNames = new ToolNames();
  let finishReason = '';
  let ended = false;
  // A provider failure reported inside the stream: OpenRouter keeps HTTP 200 and sends {"error": {...}}.
  let streamError: { code: string; afterAnswer: boolean } | undefined;
  let holding = false;
  const tail: string[] = [];
  let pending = '';
  const decoder = new TextDecoder();
  const reader = response.body!.getReader();
  // A provider that goes silent without closing holds the person's answer until the upstream limit (30 minutes). Only
  // real events count as life: OpenRouter's ": PROCESSING" comment lines keep coming while nothing is written.
  let quietSince = Date.now();
  let speaking = false;
  let silent = false;
  // The clock runs only while waiting for the provider, so a slow client is not taken for a silent provider.
  const nextChunk = async () => {
    const limit = speaking ? quiet.nextMs : quiet.firstMs;
    const timer = setTimeout(
      () => {
        silent = true;
        void reader.cancel().catch(() => {});
      },
      Math.max(0, quietSince + limit - Date.now()),
    );
    try {
      return await reader.read();
    } finally {
      clearTimeout(timer);
    }
  };
  const write = async (event: string) => {
    if (holding) {
      tail.push(event);
      return;
    }
    if (!res.write(event)) await new Promise((resolve) => res.once('drain', resolve));
  };
  // Events reach the client unchanged; only an empty answer's end is held back.
  const take = async (event: string) => {
    for (const line of event.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      speaking = true;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') {
        ended = true;
        continue;
      }
      if (!data.startsWith('{')) continue;
      try {
        const parsed = JSON.parse(data);
        if (typeof parsed.id === 'string') generationId ??= parsed.id;
        if ((parsed.error || parsed.type === 'error') && !streamError) {
          streamError = { code: streamErrorCode(parsed.error), afterAnswer: answerChars > 0 || toolCalls };
          if (!streamError.afterAnswer) holding = true;
        }
        if (parsed.usage) usage = parsed.usage;
        for (const choice of Array.isArray(parsed.choices) ? parsed.choices : []) {
          const delta = choice?.delta;
          if (typeof delta?.content === 'string') {
            answerChars += delta.content.length;
            toolNames.addText(delta.content);
          }
          if (typeof delta?.reasoning === 'string') reasoningChars += delta.reasoning.length;
          else if (typeof delta?.reasoning_content === 'string')
            reasoningChars += delta.reasoning_content.length;
          if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length) {
            toolCalls = true;
            toolNames.addToolCalls(delta.tool_calls);
          }
          if (delta?.function_call) toolCalls = true;
          if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason;
        }
      } catch {
        // not ours to judge; the client parses the stream
      }
    }
    if (!holding && (finishReason === 'stop' || ended) && !answerChars && !toolCalls) holding = true;
    await write(event);
    if (/^data:/m.test(event)) quietSince = Date.now();
  };
  let finished = false;
  try {
    for (;;) {
      const chunk = await nextChunk();
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, '\n');
      let boundary: number;
      while ((boundary = pending.indexOf('\n\n')) >= 0) {
        await take(pending.slice(0, boundary + 2));
        pending = pending.slice(boundary + 2);
      }
      // A single event this large is not a chat delta; pass it on rather than hold it in memory.
      if (pending.length > 1_000_000) {
        await write(pending);
        pending = '';
      }
    }
    pending += decoder.decode();
    if (pending) await take(pending);
    finished = true;
  } catch {
    // the client went away or the upstream stream broke
  } finally {
    await reader.cancel().catch(() => {});
  }
  // With [DONE] seen, everything arrived and only the connection stayed open: a complete answer, not a failure.
  if (silent && !ended && !streamError)
    streamError = { code: 'silent', afterAnswer: answerChars > 0 || toolCalls };
  // Recording happens after the stream has ended so a slow cost lookup never holds the client.
  const outcome = signal.aborted ? 'cancelled' : finished && !streamError ? 'ok' : 'error';
  const failed = !signal.aborted && !!streamError && !streamError.afterAnswer;
  const empty = outcome === 'ok' && holding;
  if (streamError)
    console.error(
      'ai stream error',
      model.id,
      streamError.code,
      streamError.afterAnswer ? 'after-answer' : 'before-answer',
      `reasoning=${reasoningChars}`,
    );
  if (failed) {
    // held for the caller's retry
  } else if (empty)
    console.error(
      'ai stream empty answer',
      model.id,
      finishReason || 'no-finish',
      `reasoning=${reasoningChars}`,
    );
  else if (holding) for (const event of tail.splice(0)) if (!res.writableEnded) res.write(event);
  void (usage ? Promise.resolve(costOf(model, usage)) : settle(generationId, model, estimateTokens)).then(
    (cost) => record(outcome, cost, { tools: toolNames.names() }),
  );
  return { empty, failed, tail };
}

/** The provider's error code (or HTTP-like status) from an in-stream error, short and safe for the log. */
function streamErrorCode(error: unknown) {
  const code = (error as { code?: unknown } | undefined)?.code;
  const text = typeof code === 'number' || typeof code === 'string' ? String(code) : 'unknown';
  return text.replace(/[^\w.-]/g, '').slice(0, 40) || 'unknown';
}

/**
 * The base URL of the organization's own server, from a file an administrator updates when the tunnel address changes.
 * Only https, or http to this machine, so a typo cannot send prompts in the clear across the network.
 */
async function ownServerUrl(path: string) {
  const text = (await readFile(path, 'utf8').catch(() => '')).trim().replace(/\/+$/, '');
  if (!text || text.length > 400) return undefined;
  try {
    const url = new URL(text);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash) return undefined;
    if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return text;
  } catch {
    // not a URL
  }
  return undefined;
}

/** The own server's key: one line, from a file only its owner can read (like the OpenRouter key file). */
async function ownServerKey(path: string) {
  const info = await stat(path).catch(() => null);
  if (!info || info.mode & 0o077) {
    if (info) console.error('ไฟล์ key ของเซิร์ฟเวอร์ AI ต้อง chmod 600 จึงยังไม่ใช้');
    return undefined;
  }
  const text = (await readFile(path, 'utf8').catch(() => '')).trim();
  return /^[\x21-\x7e]{8,500}$/.test(text) ? text : undefined;
}

/** Harness says the same at its last tool round (compatible.js LAST_ROUND) from the Desktop release after 0.6.75. */
const ANSWER_NOW =
  '\n[No more tools are available for this question. Do not request tools: write the answer now from the results above, and say what remains unconfirmed.]';

/**
 * The tries after an empty answer: the same model with reasoning off, then its emptyAnswerFallback if set. An empty
 * reply right after tool results is a model that wants to read on while tools are switched off: the provider drops the
 * call it writes, with reasoning on or off (12 of 12 on 2026-12-26). Told in words to answer, it does (12 of 12), so
 * those tries carry the words and leave reasoning as it was.
 */
function emptyAnswerPlan(input: Record<string, unknown>, model: AiModel, config: AiGatewayConfig) {
  const told = input.tool_choice === 'none' ? answerNow(input) : undefined;
  const plan: { input: Record<string, unknown>; model: AiModel }[] = [
    { input: told ?? { ...input, reasoning: { enabled: false } }, model },
  ];
  const fallback = config.models.find((m) => m.id === model.emptyAnswerFallback);
  if (fallback) plan.push({ input: told ?? input, model: fallback });
  return plan;
}

/** The request with ANSWER_NOW at the end of its last tool result, or undefined when it does not end in one. */
function answerNow(input: Record<string, unknown>) {
  const messages = Array.isArray(input.messages) ? input.messages : [];
  const last = messages.at(-1);
  if (last?.role !== 'tool' || typeof last.content !== 'string') return undefined;
  const content = last.content.endsWith(ANSWER_NOW) ? last.content : last.content + ANSWER_NOW;
  return { ...input, messages: [...messages.slice(0, -1), { ...last, content }] };
}

/**
 * The tries after a provider error inside the stream, before any answer text: the same request once more (these are
 * usually a provider hiccup), then the model's stand-in for outages, or its emptyAnswerFallback, if open to the person.
 */
function streamErrorPlan(
  input: Record<string, unknown>,
  model: AiModel,
  config: AiGatewayConfig,
  email: string,
) {
  const plan: { input: Record<string, unknown>; model: AiModel }[] = [{ input, model }];
  const standIn = config.models.find(
    (m) => m.id === (model.fallback ?? model.emptyAnswerFallback) && openTo(m, email),
  );
  if (standIn) plan.push({ input, model: standIn });
  return plan;
}

type Cost = Pick<
  UsageEntry,
  'inputTokens' | 'outputTokens' | 'cachedTokens' | 'costUsd' | 'costSource' | 'images' | 'speechChars'
> &
  Partial<Pick<UsageEntry, 'cacheWriteTokens' | 'cacheSavedUsd'>>;
const NO_COST: Cost = {
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  costUsd: 0,
  costSource: 'provider',
};

export function costOf(model: Pick<AiModel, 'price'>, usage: any): Cost {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const inputTokens = n(usage?.prompt_tokens);
  const outputTokens = n(usage?.completion_tokens);
  const cachedTokens = n(usage?.prompt_tokens_details?.cached_tokens);
  const cacheWriteTokens = n(usage?.prompt_tokens_details?.cache_write_tokens);
  const provider = typeof usage?.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0;
  const cached = Math.min(cachedTokens, inputTokens);
  const written = Math.min(cacheWriteTokens, inputTokens - cached);
  const plain = Math.max(0, inputTokens - cached - written);
  const { input, output, cachedInput, cacheWrite } = model.price;
  const fallbackUsd =
    (plain * input +
      cached * (cachedInput ?? input) +
      written * (cacheWrite ?? input) +
      outputTokens * output) /
    1e6;
  // What the cache saved against sending the same tokens uncached; a Claude cache write costs more, so it can be < 0.
  // Known only with a cache read price (settings file or OpenRouter catalog).
  const savedUsd =
    cachedInput !== undefined && (cached > 0 || written > 0)
      ? (cached * (input - cachedInput) - written * ((cacheWrite ?? input) - input)) / 1e6
      : undefined;
  return {
    inputTokens,
    outputTokens,
    cachedTokens,
    ...(written > 0 ? { cacheWriteTokens: written } : {}),
    ...(savedUsd !== undefined && savedUsd !== 0 ? { cacheSavedUsd: usd(savedUsd) } : {}),
    costUsd: usd(provider ? usage.cost : fallbackUsd),
    costSource: provider ? 'provider' : 'price',
  } satisfies Cost;
}

function mapUpstream(response: Response, contextTooLong: boolean) {
  const retry = Number(response.headers.get('retry-after'));
  switch (response.status) {
    case 400:
    case 413:
      return contextTooLong
        ? new ProxyError(400, 'context_length_exceeded', 'ข้อความยาวเกินกว่าที่โมเดลรับได้')
        : new ProxyError(400, 'invalid_request', 'ผู้ให้บริการ AI ไม่รับคำขอนี้');
    case 402:
      return new ProxyError(429, 'credit_balance_exhausted', 'เครดิต AI ขององค์กรหมด แจ้งผู้ดูแลเติมเครดิต');
    case 403:
      return new ProxyError(429, 'quota_exceeded', 'ผู้ให้บริการ AI ปฏิเสธคำขอตามข้อจำกัดขององค์กร');
    case 429:
      return new ProxyError(
        429,
        'rate_limited',
        'ผู้ให้บริการ AI ใช้งานหนาแน่น ลองใหม่อีกครั้ง',
        retry > 0 ? retry : 10,
      );
    default:
      // 401 here means the organization's key is wrong or revoked: not something the employee can fix by signing in.
      return new ProxyError(502, 'upstream_failed', 'ผู้ให้บริการ AI ขัดข้อง ลองใหม่อีกครั้ง');
  }
}

/**
 * Only the structured code of an upstream error is kept for the log; its message may echo the prompt, so it is read
 * for one fact (the prompt was too long) and dropped.
 */
async function upstreamError(response: Response) {
  try {
    const data = JSON.parse(await readLimited(response, 16_384));
    const code = data?.error?.code ?? data?.error?.type;
    const message = typeof data?.error?.message === 'string' ? data.error.message : '';
    return {
      code: typeof code === 'string' || typeof code === 'number' ? String(code).slice(0, 60) : '',
      contextTooLong:
        /context.{0,20}(length|window)|too long|maximum.{0,20}tokens/i.test(message) ||
        /context_length/.test(String(code)),
    };
  } catch {
    return { code: '', contextTooLong: false };
  }
}

async function readLimited(response: Response, limit: number) {
  return (await readLimitedBytes(response, limit)).toString('utf8');
}

async function readLimitedBytes(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw new ProxyError(502, 'upstream_invalid', 'ผู้ให้บริการ AI ตอบกลับใหญ่เกินไป');
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit = BODY_LIMIT): Promise<Record<string, unknown>> {
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new Error('BODY_TOO_LARGE');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('BODY_TOO_LARGE');
    chunks.push(chunk as Buffer);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new Error('INVALID_JSON');
  }
}

function send(res: ServerResponse, status: number, value: unknown) {
  if (res.headersSent) return void res.end();
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(value));
}
