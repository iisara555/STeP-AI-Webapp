// The organization AI gateway's settings file (models staff may use, spending caps, departments). It holds no key:
// the OpenRouter key comes from the environment or a 0600 file. The file is read again whenever it changes, so an
// administrator can raise a cap or move someone to another department without a restart.
import { stat, readFile } from 'node:fs/promises';
import { z } from 'zod';

const Email = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[^\s@]+@[^\s@]+$/);
/** US dollars; OpenRouter bills in USD. */
const Usd = z.number().nonnegative().max(100_000);

const ProviderSlugs = z.array(z.string().regex(/^[a-z0-9-]{1,60}$/)).max(30);

/** Shared by manually configured models and the live OpenRouter catalog. */
export const OpenRouterModelId = z
  .string()
  .max(160)
  .regex(/^[a-z0-9~][a-z0-9._-]*\/[a-z0-9._:-]+$/i);

/**
 * A model served by the organization's own OpenAI-compatible server (e.g. Ollama behind a Cloudflare tunnel) instead of
 * OpenRouter. The address and key live in files on this server, read again on every request, so a new tunnel address
 * needs no restart and neither value passes through the settings file, chat or a repository. Such a server gives no
 * Zero Data Retention promise: keep it to people listed in the model's `allowUsers`.
 */
const Endpoint = z
  .object({
    /** File holding the server's base URL, e.g. https://name.trycloudflare.com/v1 (https, or http to this machine). */
    baseUrlFile: z.string().min(1).max(400),
    /** File holding the server's API key, readable by its owner only (chmod 600); unset = no key sent. */
    keyFile: z.string().min(1).max(400).optional(),
    /** Seconds to wait for the server to start answering before the model's fallback is tried. */
    connectTimeoutSeconds: z.number().int().min(5).max(600).default(90),
    /** Sent as reasoning_effort (Ollama: "none" turns thinking off for a faster answer). */
    reasoningEffort: z.enum(['none', 'low', 'medium', 'high']).optional(),
  })
  .strict();

/** A model name on the organization's own server, e.g. qwen3.5:9b or org/model:tag. */
const OwnModelName = z.string().regex(/^[a-z0-9][\w.:/-]{0,159}$/i);

const Model = z
  .object({
    /** The name staff and Desktop see (e.g. step-chat). The upstream model can change without touching Desktop. */
    id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/),
    label: z.string().trim().min(1).max(120),
    /** OpenRouter model id, e.g. anthropic/claude-haiku-5.5; with `endpoint`, the server's own name (qwen3.5:9b). */
    upstream: z.string().max(160),
    /** Serve this model from the organization's own server instead of OpenRouter. */
    endpoint: Endpoint.optional(),
    /** Only these people see and may use the model (e.g. a trial); unset = everyone invited. */
    allowUsers: z.array(Email).min(1).max(500).optional(),
    /**
     * USD per million tokens. input/output price a request only when OpenRouter reports no cost for it. cachedInput
     * (a cache read) and cacheWrite also estimate what the prompt cache saved; unset = OpenRouter's catalog price.
     */
    price: z
      .object({ input: Usd, output: Usd, cachedInput: Usd.optional(), cacheWrite: Usd.optional() })
      .strict(),
    /**
     * Prompt cache, on for every model by default. auto: a session id keeps a chat on the provider holding its cache;
     * models that cache by themselves (DeepSeek, Gemini, OpenAI) need nothing more; one that caches only when asked
     * (Claude, Qwen) gets cache_control on a request that continues a conversation or tool loop, so a one-off request
     * (reading one picture) pays no cache write it never reads. always = cache_control on every request; off = none.
     */
    promptCache: z.enum(['auto', 'always', 'off']).optional(),
    maxOutputTokens: z.number().int().min(256).max(128_000).default(8192),
    /**
     * The context window staff apps may fill, in tokens (at most the upstream model's own). Listed to Desktop as
     * context_length, so a long chat keeps more of its history before it is shortened; unset = the app's 48,000 default.
     */
    contextWindow: z.number().int().min(16_384).max(2_000_000).optional(),
    default: z.boolean().optional(),
    /** Providers allowed for this model only (replaces the top-level list), e.g. FP8 hosts for an open model. */
    providers: ProviderSlugs.optional(),
    /** Only endpoints serving these precisions (OpenRouter `provider.quantizations`), e.g. ["fp8"] to skip FP4. */
    quantizations: z
      .array(z.enum(['int4', 'int8', 'fp4', 'fp6', 'fp8', 'fp16', 'bf16', 'fp32']))
      .min(1)
      .max(8)
      .optional(),
    /** Another model id tried once when this one's providers are down or overloaded (never for quota errors). */
    fallback: z.string().optional(),
    /**
     * Another model id that answers a streamed request when this one twice ends a normal stream with no answer (only
     * reasoning, no text and no tool call): once as asked, once with reasoning off. Unset = no third try.
     */
    emptyAnswerFallback: z.string().optional(),
    /**
     * Whether the upstream model reads pictures (and scanned PDF pages sent as pictures) itself. false sends a request
     * carrying one to routes.images even when this model was picked on purpose; unset keeps the older rule (only the
     * default model is routed). Desktop sees it as the model's input_modalities.
     */
    vision: z.boolean().optional(),
    /**
     * Whether staff apps offer this model native tool calls (the OpenAI `tools` field), so it can ask for several host
     * tools in one reply (parallel tool calls, e.g. DeepSeek V4.1 Flash 1214) instead of one per turn. Desktop and the
     * web see it as the model's native_tool_calls; unset = tool requests stay text (step-tool fences).
     */
    nativeTools: z.boolean().optional(),
    /**
     * With nativeTools: staff apps also run the native tool loop on this model (STeP-AI-Harness native-tools.ts): one
     * function per core tool and each result sent back as a role "tool" message, instead of one growing user message.
     * Desktop and the web see it as native_tool_loop; unset = the single step_tool function as before.
     */
    nativeToolLoop: z.boolean().optional(),
  })
  .strict();

/**
 * A picture model on OpenRouter's Images API (POST /images), e.g. openai/gpt-image-2.5-sunburst. Staff and Desktop see
 * only `id`; one request makes one picture.
 */
const ImageModel = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/),
    label: z.string().trim().min(1).max(120),
    upstream: z
      .string()
      .max(160)
      .regex(/^[a-z0-9~][a-z0-9._-]*\/[a-z0-9._:-]+$/i),
    /** USD per picture; used only when OpenRouter reports no cost for a request. */
    pricePerImageUsd: Usd,
    default: z.boolean().optional(),
    /** Providers allowed for this model only (replaces the top-level list). */
    providers: ProviderSlugs.optional(),
  })
  .strict();

/**
 * A speech model on OpenRouter's speech API (POST /audio/speech), e.g. inworld/inworld-tts-2 or
 * google/gemini-3.8-flash-lite-tts. Staff see only `id`; every request is sent with Zero Data Retention.
 */
const SpeechModel = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/),
    label: z.string().trim().min(1).max(120),
    upstream: z
      .string()
      .max(160)
      .regex(/^[a-z0-9~][a-z0-9._-]*\/[a-z0-9._:-]+$/i),
    /** The provider's voice used when the request names none (models without a default voice need one). */
    voice: z.string().trim().min(1).max(80).optional(),
    /** Voices staff may pick by name, besides `voice`; unset = only `voice`. */
    voices: z.array(z.string().trim().min(1).max(80)).max(40).optional(),
    /** USD per 1,000 characters read aloud; the speech answer is audio only, so the cost is always estimated. */
    pricePer1kCharsUsd: Usd,
    default: z.boolean().optional(),
    /** Providers allowed for this model only (replaces the top-level list). */
    providers: ProviderSlugs.optional(),
  })
  .strict();

export const Department = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,40}$/),
    name: z.string().trim().min(1).max(120),
    /** The department's own monthly cap; without one only the organization and per-person caps apply. */
    monthlyUsd: Usd.optional(),
    /** Overrides budget.userMonthlyUsd for this department's members. */
    userMonthlyUsd: Usd.optional(),
    members: z.array(Email).max(2_000),
  })
  .strict();

export const AiGatewayConfig = z
  .object({
    models: z.array(Model).min(1).max(20),
    /** A separate, operator-approved OpenRouter test with a fixed synthetic prompt. */
    freeTrial: z
      .object({
        approved: z.boolean().default(false),
        upstream: OpenRouterModelId.refine((id) => id.endsWith(':free'), 'expected a free model'),
        syntheticPrompt: z.string().trim().min(1).max(2000),
      })
      .strict()
      .optional(),
    /** Picture models; empty (the default) turns picture creation off for the whole organization. */
    imageModels: z.array(ImageModel).max(10).default([]),
    /** Speech (read-aloud) models; empty (the default) turns speech off for the whole organization. */
    speechModels: z.array(SpeechModel).max(10).default([]),
    /** OpenRouter provider slugs allowed to serve requests (e.g. google-vertex, amazon-bedrock); empty = any ZDR one. */
    providers: ProviderSlugs.optional(),
    /**
     * Picks the model by what the request holds, when the client asked for the default model or for a model marked
     * `vision: false` (another model chosen on purpose is kept): `images` serves requests carrying a picture or a PDF,
     * e.g. receipts and scanned documents. The image model itself should be marked `vision: true`.
     */
    routes: z.object({ images: z.string().optional() }).strict().default({}),
    budget: z
      .object({
        /** The whole organization's monthly cap; keep it a little under the OpenRouter key's own limit. */
        orgMonthlyUsd: Usd,
        /** The most an administrator can set the organization's cap to on the web page (no ceiling when not given). */
        orgMonthlyMaxUsd: Usd.optional(),
        userMonthlyUsd: Usd,
        /** Requests one person may have in flight (Desktop runs a few small checks beside the answer). */
        userConcurrency: z.number().int().min(1).max(10).default(3),
        /** Pictures one person may create a month, on top of the money cap (pictures cost far more than text). */
        userMonthlyImages: z.number().int().min(0).max(10_000).default(20),
        /** Characters one person may have read aloud a month (about 15 minutes of Thai speech by default). */
        userMonthlySpeechChars: z.number().int().min(0).max(10_000_000).default(20_000),
        /**
         * Test and evaluation accounts with a monthly cap of their own, shared by all of them. What they spend is not
         * counted in the organization's cap, so tests never use up the staff's money (and a full staff budget does
         * not stop them). The OpenRouter key's own limit must cover both caps.
         */
        testing: z
          .object({ monthlyUsd: Usd, users: z.array(Email).min(1).max(50) })
          .strict()
          .optional(),
        /** Only for showing baht in reports. */
        thbPerUsd: z.number().positive().max(1_000).optional(),
      })
      .strict(),
    departments: z.array(Department).max(100).default([]),
  })
  .strict()
  .superRefine((config, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (new Set(config.models.map((m) => m.id)).size !== config.models.length)
      issue('model ids must be unique');
    if (config.models.filter((m) => m.default).length > 1) issue('at most one default model');
    const ids = new Set(config.models.map((m) => m.id));
    for (const m of config.models) {
      const pattern = m.endpoint ? OwnModelName : OpenRouterModelId;
      if (!pattern.safeParse(m.upstream).success) issue(`model ${m.id}: upstream is not a valid model name`);
      if (m.allowUsers && m.default) issue(`model ${m.id}: the default model must be open to everyone`);
      if (m.allowUsers && config.routes.images === m.id) issue('routes.images must be open to everyone');
      const stand = config.models.find((f) => f.id === m.fallback || f.id === m.emptyAnswerFallback);
      if (stand?.allowUsers && !m.allowUsers) issue(`model ${m.id}: a fallback must be open to its users`);
    }
    for (const m of config.models)
      if (m.fallback !== undefined && (m.fallback === m.id || !ids.has(m.fallback)))
        issue(`model ${m.id}: fallback must be another model id`);
    for (const m of config.models)
      if (
        m.emptyAnswerFallback !== undefined &&
        (m.emptyAnswerFallback === m.id || !ids.has(m.emptyAnswerFallback))
      )
        issue(`model ${m.id}: emptyAnswerFallback must be another model id`);
    const imageIds = new Set(config.imageModels.map((m) => m.id));
    if (imageIds.size !== config.imageModels.length) issue('image model ids must be unique');
    if ([...imageIds].some((id) => ids.has(id)))
      issue('an image model id must differ from every text model id');
    if (config.imageModels.filter((m) => m.default).length > 1) issue('at most one default image model');
    const speechIds = new Set(config.speechModels.map((m) => m.id));
    if (speechIds.size !== config.speechModels.length) issue('speech model ids must be unique');
    if ([...speechIds].some((id) => ids.has(id) || imageIds.has(id)))
      issue('a speech model id must differ from every text and image model id');
    if (config.speechModels.filter((m) => m.default).length > 1) issue('at most one default speech model');
    if (config.routes.images !== undefined && !ids.has(config.routes.images))
      issue('routes.images must be a model id');
    if (config.models.find((m) => m.id === config.routes.images)?.vision === false)
      issue('routes.images must be a model that reads pictures');
    if (new Set(config.departments.map((d) => d.id)).size !== config.departments.length)
      issue('department ids must be unique');
    const members = config.departments.flatMap((d) => d.members);
    if (new Set(members).size !== members.length) issue('a person belongs to at most one department');
  });
export type AiGatewayConfig = z.infer<typeof AiGatewayConfig>;
export type AiModel = AiGatewayConfig['models'][number];
export type AiImageModel = AiGatewayConfig['imageModels'][number];
export type AiSpeechModel = AiGatewayConfig['speechModels'][number];

/** Staff not listed under a department are counted here, under the organization-wide per-person cap. */
export const UNASSIGNED = { id: 'unassigned', name: 'ไม่ระบุทีม' } as const;

export function departmentOf(config: AiGatewayConfig, email: string) {
  return config.departments.find((d) => d.members.includes(email.toLowerCase()));
}

export function userCapUsd(config: AiGatewayConfig, email: string) {
  return departmentOf(config, email)?.userMonthlyUsd ?? config.budget.userMonthlyUsd;
}

/** Whether this account is one of the test accounts, which spend from budget.testing instead of the staff budget. */
export function isTestUser(config: Pick<AiGatewayConfig, 'budget'>, email: string) {
  return Boolean(config.budget.testing?.users.includes(email.trim().toLowerCase()));
}

/** A month's spending split between the staff budget and the test budget, by who is a test account now. */
export function budgetSpend(
  config: Pick<AiGatewayConfig, 'budget'>,
  totals: { org: { usd: number }; users: Map<string, { usd: number; email: string }> },
) {
  let testUsd = 0;
  if (config.budget.testing)
    for (const user of totals.users.values()) if (isTestUser(config, user.email)) testUsd += user.usd;
  return { staffUsd: Math.max(0, totals.org.usd - testUsd), testUsd };
}

/** Whether this person may see and use the model (a model without `allowUsers` is open to everyone invited). */
export function openTo(model: AiModel, email: string) {
  return !model.allowUsers || model.allowUsers.includes(email.toLowerCase());
}

export function defaultModel(config: AiGatewayConfig) {
  return config.models.find((m) => m.default) ?? config.models[0];
}

/** The model that reads a picture or PDF sent to `model`: itself, or the configured reader when it cannot. */
export function readerFor(config: AiGatewayConfig, model: AiModel): AiModel | undefined {
  const reader = config.models.find((m) => m.id === config.routes.images);
  if (!reader || model === reader) return undefined;
  return model === defaultModel(config) || model.vision === false ? reader : undefined;
}

/** What /v1/models tells Desktop a model takes; undefined when not configured (Desktop then asks the person). */
export function inputModalities(config: AiGatewayConfig, model: AiModel): string[] | undefined {
  if (model.vision === true || readerFor(config, model)) return ['text', 'image', 'file'];
  return model.vision === false ? ['text'] : undefined;
}

export function defaultImageModel(config: AiGatewayConfig) {
  return config.imageModels.find((m) => m.default) ?? config.imageModels[0];
}

export function defaultSpeechModel(config: AiGatewayConfig) {
  return config.speechModels.find((m) => m.default) ?? config.speechModels[0];
}

/**
 * Reads the settings file again when its modification time changes. An invalid file fails closed (every AI request
 * is refused with AI_CONFIG_INVALID) rather than falling back to looser limits.
 */
export function configFile(path: string) {
  let cached: { mtimeMs: number; size: number; config: AiGatewayConfig } | undefined;
  return async (): Promise<AiGatewayConfig> => {
    let info;
    try {
      info = await stat(path);
    } catch {
      throw new Error('AI_CONFIG_INVALID');
    }
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.config;
    try {
      const config = AiGatewayConfig.parse(JSON.parse(await readFile(path, 'utf8')));
      cached = { mtimeMs: info.mtimeMs, size: info.size, config };
      return config;
    } catch {
      cached = undefined;
      throw new Error('AI_CONFIG_INVALID');
    }
  };
}
