// Backup and alternative OpenAI-compatible AI providers managed from the web admin page, with OpenCode Zen
// (pay-as-you-go) and OpenCode Go (monthly subscription) as first-class presets. Provider metadata lives in
// <dataRoot>/ai-providers.json (0600) while API keys live separately in <dataRoot>/ai-keys/<id>.key (0600) and are
// write-only: no GET response, log line or audit record ever returns a full key.
import { lookup } from 'node:dns/promises';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { privateAddress } from '../gateway/mcp-connectors.ts';
import { readSettingsFile, writeSettingsFile } from './settings-file.ts';

export const OPENROUTER_KEY_PATTERN = /^sk-or-[\w-]{10,200}$/;
export const PROVIDER_KEY_PATTERN = /^[\x21-\x7e]{8,500}$/;
export const ProviderId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/);
export const ProviderModelName = z
  .string()
  .trim()
  .regex(/^[a-z0-9][\w.:/-]{0,159}$/i);

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const CATALOG_TTL_MS = 5 * 60_000;
const RESPONSE_LIMIT = 4 * 1024 * 1024;
const Usd = z.number().nonnegative().max(100_000);

export const PresetId = z.enum(['opencode-zen', 'opencode-go', 'gemini', 'openai', 'deepseek', 'custom']);
export type PresetId = z.infer<typeof PresetId>;

export type ProviderPreset = {
  id: PresetId;
  label: string;
  description: string;
  baseUrl: string;
  catalogUrl: string | null;
  defaults: {
    chatModel: string;
    documentModel: string | null;
    visionModel: string | null;
  };
  defaultPrice: { input: number; output: number };
  defaultMaxOutputTokens: number;
  countInBudget: boolean;
  keyPlaceholder: string;
  privacyNote: string;
};

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'opencode-zen',
    label: 'OpenCode Zen (เติมเงิน — แนะนำ)',
    description:
      'คิดตามจริงแบบเติมเงิน รองรับ DeepSeek V4.1 Flash (ข้อความ + เครื่องมือ + อ่านรูปภาพ) และดึงรายชื่อโมเดลสดอัตโนมัติ',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    catalogUrl: 'https://opencode.ai/zen/v1/models',
    defaults: {
      chatModel: 'deepseek-v4.1-flash',
      documentModel: 'deepseek-v4.1-flash',
      visionModel: 'deepseek-v4.1-flash',
    },
    defaultPrice: { input: 0.12, output: 0.48 },
    defaultMaxOutputTokens: 32_000,
    countInBudget: true,
    keyPlaceholder: 'วาง OpenCode API Key',
    privacyNote:
      'OpenCode ระบุว่าโมเดลส่วนใหญ่ไม่เก็บคำขอและไม่นำไปฝึก แต่มีข้อยกเว้น (รุ่นฟรี และบางค่ายเก็บ 30–55 วัน) ใช้บัญชีแบบชำระเงิน และตรวจเงื่อนไขของโมเดลที่เลือกที่ opencode.ai/docs/zen ก่อนเปิดใช้',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go (เหมาจ่ายรายเดือน)',
    description: 'แพ็กเกจเหมาจ่ายรายเดือนของ OpenCode พร้อมแคตตาล็อกโมเดลตระกูล Flash',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    catalogUrl: 'https://opencode.ai/zen/go/v1/models',
    defaults: {
      chatModel: 'deepseek-v4.1-flash',
      documentModel: 'deepseek-v4.1-flash',
      visionModel: 'deepseek-v4.1-flash',
    },
    defaultPrice: { input: 0.15, output: 0.6 },
    defaultMaxOutputTokens: 32_000,
    countInBudget: true,
    keyPlaceholder: 'วาง OpenCode API Key',
    privacyNote:
      'ตรวจเงื่อนไขการเก็บข้อมูลของโมเดลที่เลือกที่ opencode.ai/docs/zen ก่อนใช้งาน และเลือกได้ว่าจะนำมานับในงบรายเดือนหรือไม่',
  },
  {
    id: 'gemini',
    label: 'Google Gemini API',
    description: 'OpenAI-compatible endpoint ของ Google AI Studio (รองรับข้อความและรูปภาพ)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    catalogUrl: null,
    defaults: {
      chatModel: 'gemini-2.5-flash',
      documentModel: 'gemini-2.5-flash',
      visionModel: 'gemini-2.5-flash',
    },
    defaultPrice: { input: 0.3, output: 2.5 },
    defaultMaxOutputTokens: 32_000,
    countInBudget: true,
    keyPlaceholder: 'AIza...',
    privacyNote: 'ควรใช้บัญชี Paid Tier ของ Google AI / Cloud เพื่อไม่ให้ข้อมูลถูกนำไปฝึกโมเดล',
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    description: 'เรียก OpenAI API โดยตรง (รองรับข้อความ เครื่องมือ และอ่านรูปภาพ)',
    baseUrl: 'https://api.openai.com/v1',
    catalogUrl: null,
    defaults: {
      chatModel: 'gpt-4.1-mini',
      documentModel: 'gpt-4.1-mini',
      visionModel: 'gpt-4.1-mini',
    },
    defaultPrice: { input: 0.4, output: 1.6 },
    defaultMaxOutputTokens: 32_000,
    countInBudget: true,
    keyPlaceholder: 'sk-proj-...',
    privacyNote: 'OpenAI API ปิดการนำข้อมูลจาก API ไปฝึกโมเดลเป็นค่าเริ่มต้น',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek API',
    description: 'เรียก DeepSeek API โดยตรง (รองรับเฉพาะข้อความและงานร่างเอกสาร)',
    baseUrl: 'https://api.deepseek.com/v1',
    catalogUrl: null,
    defaults: {
      chatModel: 'deepseek-chat',
      documentModel: 'deepseek-chat',
      visionModel: null,
    },
    defaultPrice: { input: 0.27, output: 1.1 },
    defaultMaxOutputTokens: 8_192,
    countInBudget: true,
    keyPlaceholder: 'sk-...',
    privacyNote: 'ไม่รองรับการอ่านรูปภาพโดยตรง ตรวจนโยบายข้อมูลของบัญชีผู้ให้บริการก่อนเปิดใช้',
  },
  {
    id: 'custom',
    label: 'OpenAI-Compatible อื่น (HTTPS)',
    description: 'ผู้ให้บริการภายนอกอื่นที่รองรับ /chat/completions ผ่าน HTTPS',
    baseUrl: '',
    catalogUrl: null,
    defaults: {
      chatModel: '',
      documentModel: null,
      visionModel: null,
    },
    defaultPrice: { input: 0.2, output: 0.8 },
    defaultMaxOutputTokens: 16_384,
    countInBudget: true,
    keyPlaceholder: 'วาง API Key',
    privacyNote: 'ระบบอนุญาตเฉพาะ HTTPS ภายนอกองค์กร และบล็อกหมายเลขเครื่องภายในทุกชนิด',
  },
];

export function presetById(id: PresetId): ProviderPreset {
  return PROVIDER_PRESETS.find((p) => p.id === id) ?? PROVIDER_PRESETS[0];
}

/** Masks a secret key to its last 4 characters only, never revealing prefixes such as sk-or- or sk-. */
export function maskKeyHint(key: string | undefined): string | null {
  if (!key) return null;
  if (key.length < 12) return '••••••••';
  return `••••${key.slice(-4)}`;
}

export async function atomicSecretWrite(file: string, content: string) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}`;
  try {
    await writeFile(temp, content, { mode: 0o600, flag: 'wx' });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

export type UrlSafetyOptions = {
  /** Unit-test seam only: permits http://127.0.0.1:<port> fake provider servers. Never set in production. */
  allowLoopback?: boolean;
  /** Unit-test seam for offline synthetic DNS resolution (including deterministic SSRF rebinding tests). */
  lookup?: (host: string) => Promise<readonly { address: string }[]>;
};

/** Validates an external provider URL: HTTPS only (no credentials, query, hash, or private/Tailscale/loopback IP). */
export async function assertSafeProviderUrl(raw: string, options: UrlSafetyOptions = {}): Promise<string> {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.length > 400) throw new Error('PROVIDER_URL_INVALID');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('PROVIDER_URL_INVALID');
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('PROVIDER_URL_INVALID');
  if (options.allowLoopback && url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return trimmed;
  if (url.protocol !== 'https:') throw new Error('PROVIDER_URL_INVALID');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const resolveHost = options.lookup ?? ((h: string) => lookup(h, { all: true }));
  const addresses = isIP(host) ? [{ address: host }] : await resolveHost(host).catch(() => []);
  if (!addresses.length || addresses.some((a) => privateAddress(a.address))) {
    throw new Error('PROVIDER_URL_PRIVATE');
  }
  return trimmed;
}

export const SavedProvider = z
  .object({
    id: ProviderId,
    preset: PresetId,
    label: z.string().trim().min(1).max(80),
    baseUrl: z.string().trim().min(1).max(400),
    catalogUrl: z.string().trim().min(1).max(400).nullable().default(null),
    enabled: z.boolean(),
    chatModel: ProviderModelName,
    documentModel: ProviderModelName.nullable().default(null),
    visionModel: ProviderModelName.nullable().default(null),
    price: z.object({ input: Usd, output: Usd }).strict(),
    maxOutputTokens: z.number().int().min(256).max(128_000).default(32_000),
    countInBudget: z.boolean().default(true),
    updatedAt: z.string().max(40),
    updatedBy: z.string().max(320).optional(),
  })
  .strict();
export type SavedProvider = z.infer<typeof SavedProvider>;

export const ProviderRoutingMode = z.enum(['failover', 'primary']);
export type ProviderRoutingMode = z.infer<typeof ProviderRoutingMode>;

export const SavedProvidersState = z
  .object({
    mode: ProviderRoutingMode.default('failover'),
    primaryId: ProviderId.nullable().default(null),
    providers: z.array(SavedProvider).max(10).default([]),
    updatedAt: z.string().max(40).optional(),
    updatedBy: z.string().max(320).optional(),
  })
  .strict();
export type SavedProvidersState = z.infer<typeof SavedProvidersState>;

export const ProviderUpsertInput = z
  .object({
    id: ProviderId.optional(),
    preset: PresetId,
    label: z.string().trim().min(1).max(80).optional(),
    baseUrl: z.string().trim().max(400).optional(),
    catalogUrl: z.string().trim().max(400).nullable().optional(),
    enabled: z.boolean().default(true),
    chatModel: ProviderModelName,
    documentModel: ProviderModelName.nullable().optional(),
    visionModel: ProviderModelName.nullable().optional(),
    price: z.object({ input: Usd, output: Usd }).strict().optional(),
    maxOutputTokens: z.number().int().min(256).max(128_000).optional(),
    countInBudget: z.boolean().optional(),
    /** Write-only secret; omit or leave blank on an existing provider to keep its saved key. */
    apiKey: z.string().max(600).optional(),
    mode: ProviderRoutingMode.optional(),
  })
  .strict();
export type ProviderUpsertInput = z.infer<typeof ProviderUpsertInput>;

export const ProviderModeInput = z
  .object({
    mode: ProviderRoutingMode,
    primaryId: ProviderId.nullable().optional(),
  })
  .strict();

export const ProviderTestInput = z
  .object({
    id: ProviderId.optional(),
    preset: PresetId.optional(),
    baseUrl: z.string().trim().max(400).optional(),
    apiKey: z.string().max(600).optional(),
    model: ProviderModelName.optional(),
  })
  .strict();

export type PublicBackupProvider = SavedProvider & {
  keyConfigured: boolean;
  keyHint: string | null;
};

export type BackupCatalogModel = {
  id: string;
  label: string;
  vision: boolean;
  maxOutputTokens: number;
  contextWindow?: number;
  price: { input: number; output: number };
};

export type ReadyBackupProvider = SavedProvider & { apiKey: string };

async function readLimitedText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw new Error('CATALOG_TOO_LARGE');
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Parses OpenCode Zen / Go catalogs (or a standard /v1/models list), keeping only models that speak OpenAI
 * `chat-completions` and excluding `-free` / `:free` models (which train on data or reject external API keys with 403).
 */
export function parseBackupCatalog(raw: unknown): BackupCatalogModel[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { data?: unknown })?.data)
      ? (raw as { data: unknown[] }).data
      : [];
  const out: BackupCatalogModel[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, any>;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    if (!ProviderModelName.safeParse(id).success) continue;
    if (/[-:]free$/i.test(id)) continue;
    if (row.api && typeof row.api === 'object') {
      const chatApi = (row.api as Record<string, any>)['chat-completions'];
      if (typeof chatApi?.base_url !== 'string' || !chatApi.base_url.trim()) continue;
    }
    const label = typeof row.name === 'string' && row.name.trim() ? row.name.trim().slice(0, 160) : id;
    const inputModalities: unknown[] = Array.isArray(row.modalities?.input)
      ? row.modalities.input
      : Array.isArray(row.architecture?.input_modalities)
        ? row.architecture.input_modalities
        : [];
    const vision = inputModalities.some((m) => typeof m === 'string' && m.toLowerCase().startsWith('image'));
    const rawOut = Number(row.limit?.output ?? row.top_provider?.max_completion_tokens);
    const maxOutputTokens =
      Number.isFinite(rawOut) && rawOut >= 256 ? Math.min(128_000, Math.floor(rawOut)) : 32_000;
    const rawCtx = Number(row.limit?.context ?? row.context_length);
    const contextWindow =
      Number.isFinite(rawCtx) && rawCtx >= 16_384 ? Math.min(2_000_000, Math.floor(rawCtx)) : undefined;
    const rawInPrice = Number(row.cost?.text?.input?.price ?? 0);
    const rawOutPrice = Number(row.cost?.text?.output?.price ?? 0);
    const price = {
      input: Number.isFinite(rawInPrice) && rawInPrice >= 0 && rawInPrice <= 100_000 ? rawInPrice : 0,
      output: Number.isFinite(rawOutPrice) && rawOutPrice >= 0 && rawOutPrice <= 100_000 ? rawOutPrice : 0,
    };
    out.push({
      id,
      label,
      vision,
      maxOutputTokens,
      ...(contextWindow ? { contextWindow } : {}),
      price,
    });
  }
  return out.sort((a, b) => {
    if (a.id === 'deepseek-v4.1-flash') return -1;
    if (b.id === 'deepseek-v4.1-flash') return 1;
    return a.label.localeCompare(b.label);
  });
}

export class ProvidersStore {
  private readonly file;
  private readonly keysDir: string;
  private readonly keyCache = new Map<string, { at: string; key?: string }>();
  private readonly catalogCache = new Map<string, { expires: number; models: BackupCatalogModel[] }>();
  private readonly catalogInFlight = new Map<string, Promise<BackupCatalogModel[] | null>>();

  constructor(providersFile: string, keysDir: string) {
    this.file = readSettingsFile(providersFile, SavedProvidersState);
    this.keysDir = keysDir;
  }

  private keyPath(id: string) {
    return join(this.keysDir, `${id}.key`);
  }

  async readState(): Promise<SavedProvidersState> {
    try {
      const saved = await this.file.read();
      return saved ?? { mode: 'failover', primaryId: null, providers: [] };
    } catch (error) {
      console.error('ai-providers.json ไม่ถูกต้อง ข้ามผู้ให้บริการสำรองชั่วคราว', (error as Error).name);
      return { mode: 'failover', primaryId: null, providers: [] };
    }
  }

  async readKey(id: string): Promise<string | undefined> {
    if (!ProviderId.safeParse(id).success) return undefined;
    const path = this.keyPath(id);
    const info = await stat(path).catch(() => null);
    if (!info) {
      this.keyCache.delete(id);
      return undefined;
    }
    const at = `${info.mtimeMs}:${info.ino}:${info.size}:${info.mode}`;
    const hit = this.keyCache.get(id);
    if (hit?.at === at) return hit.key;
    let key: string | undefined;
    if (process.platform !== 'win32' && info.mode & 0o077) {
      console.error(`ไฟล์ key ของ ${id} ต้อง chmod 600 จึงยังไม่ใช้`);
    } else {
      const text = (await readFile(path, 'utf8').catch(() => '')).trim();
      if (PROVIDER_KEY_PATTERN.test(text)) key = text;
    }
    this.keyCache.set(id, { at, key });
    return key;
  }

  async readyProviders(): Promise<{
    mode: ProviderRoutingMode;
    primaryId: string | null;
    providers: ReadyBackupProvider[];
  }> {
    const state = await this.readState();
    const ready: ReadyBackupProvider[] = [];
    for (const p of state.providers) {
      if (!p.enabled) continue;
      const apiKey = await this.readKey(p.id);
      if (apiKey) ready.push({ ...p, apiKey });
    }
    return { mode: state.mode, primaryId: state.primaryId, providers: ready };
  }

  async publicView() {
    const state = await this.readState();
    const providers: PublicBackupProvider[] = await Promise.all(
      state.providers.map(async (p) => {
        const key = await this.readKey(p.id);
        return {
          ...p,
          keyConfigured: Boolean(key),
          keyHint: maskKeyHint(key),
        };
      }),
    );
    return {
      editable: true,
      mode: state.mode,
      primaryId: state.primaryId,
      updatedAt: state.updatedAt ?? null,
      presets: PROVIDER_PRESETS,
      providers,
    };
  }

  private allocateId(preset: PresetId, existing: SavedProvider[]): string {
    const taken = new Set(existing.map((p) => p.id));
    if (!taken.has(preset)) return preset;
    for (let i = 2; i <= 20; i++) {
      const candidate = `${preset}-${i}`;
      if (!taken.has(candidate)) return candidate;
    }
    throw new Error('TOO_MANY_PROVIDERS');
  }

  async upsert(
    input: ProviderUpsertInput,
    actorEmail: string,
    nowIso: string,
    urlSafety: UrlSafetyOptions = {},
  ): Promise<void> {
    const state = await this.readState();
    const preset = presetById(input.preset);
    const existing = input.id ? state.providers.find((p) => p.id === input.id) : undefined;
    const id = existing?.id ?? input.id ?? this.allocateId(input.preset, state.providers);
    if (!existing && state.providers.length >= 10) throw new Error('TOO_MANY_PROVIDERS');

    const rawBaseUrl = (input.baseUrl?.trim() || existing?.baseUrl || preset.baseUrl).trim();
    const baseUrl = await assertSafeProviderUrl(rawBaseUrl, urlSafety);

    const rawCatalogUrl =
      input.catalogUrl !== undefined
        ? input.catalogUrl?.trim() || null
        : existing
          ? existing.catalogUrl
          : preset.catalogUrl;
    const catalogUrl = rawCatalogUrl ? await assertSafeProviderUrl(rawCatalogUrl, urlSafety) : null;

    const trimmedKey = input.apiKey?.trim();
    if (trimmedKey) {
      if (!PROVIDER_KEY_PATTERN.test(trimmedKey)) throw new Error('PROVIDER_KEY_INVALID');
    }
    const existingKey = await this.readKey(id);
    const willHaveKey = Boolean(trimmedKey || existingKey);
    if (input.enabled && !willHaveKey) throw new Error('PROVIDER_KEY_REQUIRED');

    if (trimmedKey) {
      await atomicSecretWrite(this.keyPath(id), `${trimmedKey}\n`);
      this.keyCache.delete(id);
    }

    const nextProvider: SavedProvider = SavedProvider.parse({
      id,
      preset: input.preset,
      label: input.label?.trim() || existing?.label || preset.label.replace(/\s*\(.*\)$/, ''),
      baseUrl,
      catalogUrl,
      enabled: input.enabled,
      chatModel: input.chatModel,
      documentModel:
        input.documentModel !== undefined
          ? input.documentModel
          : (existing?.documentModel ?? preset.defaults.documentModel),
      visionModel:
        input.visionModel !== undefined
          ? input.visionModel
          : (existing?.visionModel ?? preset.defaults.visionModel),
      price: input.price ?? existing?.price ?? preset.defaultPrice,
      maxOutputTokens: input.maxOutputTokens ?? existing?.maxOutputTokens ?? preset.defaultMaxOutputTokens,
      countInBudget: input.countInBudget ?? existing?.countInBudget ?? preset.countInBudget,
      updatedAt: nowIso,
      updatedBy: actorEmail,
    });

    const providers = existing
      ? state.providers.map((p) => (p.id === id ? nextProvider : p))
      : [...state.providers, nextProvider];

    let mode = input.mode ?? state.mode;
    let primaryId = state.primaryId;
    if (input.mode === 'primary') {
      if (!nextProvider.enabled || !willHaveKey) throw new Error('PRIMARY_NOT_READY');
      primaryId = id;
    } else if (input.mode === 'failover' && primaryId === id) {
      primaryId = null;
    }
    if (!nextProvider.enabled && primaryId === id) {
      mode = 'failover';
      primaryId = null;
    }

    await writeSettingsFile(
      this.file.path,
      SavedProvidersState.parse({
        mode,
        primaryId,
        providers,
        updatedAt: nowIso,
        updatedBy: actorEmail,
      }),
    );
  }

  async setMode(input: z.infer<typeof ProviderModeInput>, actorEmail: string, nowIso: string): Promise<void> {
    const state = await this.readState();
    let primaryId: string | null = null;
    if (input.mode === 'primary') {
      const targetId =
        input.primaryId ?? state.primaryId ?? state.providers.find((p) => p.enabled)?.id ?? null;
      const target = targetId ? state.providers.find((p) => p.id === targetId) : undefined;
      const hasKey = target ? Boolean(await this.readKey(target.id)) : false;
      if (!target || !target.enabled || !hasKey) throw new Error('PRIMARY_NOT_READY');
      primaryId = target.id;
    }
    await writeSettingsFile(
      this.file.path,
      SavedProvidersState.parse({
        ...state,
        mode: input.mode,
        primaryId,
        updatedAt: nowIso,
        updatedBy: actorEmail,
      }),
    );
  }

  async remove(id: string, actorEmail: string, nowIso: string): Promise<void> {
    const state = await this.readState();
    const providers = state.providers.filter((p) => p.id !== id);
    const wasPrimary = state.primaryId === id;
    await writeSettingsFile(
      this.file.path,
      SavedProvidersState.parse({
        mode: wasPrimary ? 'failover' : state.mode,
        primaryId: wasPrimary ? null : state.primaryId,
        providers,
        updatedAt: nowIso,
        updatedBy: actorEmail,
      }),
    );
    this.keyCache.delete(id);
    await rm(this.keyPath(id), { force: true });
  }

  async loadCatalog(
    target: string,
    fetcher: typeof fetch,
    now: () => number,
    urlSafety: UrlSafetyOptions = {},
  ): Promise<BackupCatalogModel[] | null> {
    const state = await this.readState();
    const saved = state.providers.find((p) => p.id === target);
    const preset = PresetId.safeParse(target).success ? presetById(target as PresetId) : undefined;
    const rawUrl = saved?.catalogUrl ?? preset?.catalogUrl ?? null;
    if (!rawUrl) return null;
    const catalogUrl = await assertSafeProviderUrl(rawUrl, urlSafety);
    const hit = this.catalogCache.get(catalogUrl);
    if (hit && hit.expires > now()) return hit.models;
    const running = this.catalogInFlight.get(catalogUrl);
    if (running) return running;

    const load = (async () => {
      try {
        const response = await fetcher(catalogUrl, {
          redirect: 'error',
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) {
          await response.body?.cancel();
          return null;
        }
        const parsed = JSON.parse(await readLimitedText(response, RESPONSE_LIMIT));
        const models = parseBackupCatalog(parsed);
        if (!models.length) return null;
        this.catalogCache.set(catalogUrl, { expires: now() + CATALOG_TTL_MS, models });
        return models;
      } catch {
        return null;
      } finally {
        this.catalogInFlight.delete(catalogUrl);
      }
    })();

    this.catalogInFlight.set(catalogUrl, load);
    return load;
  }
}
