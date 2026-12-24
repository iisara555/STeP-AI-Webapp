// The web's task browser, as STeP Desktop's browser_control works (harness/desktop/electron/browser-agent.ts) but on
// this server: the AI in a run asks through its runtime (host call `browser`), the Gateway checks the switch, the run,
// the day's limit and the employee's approval, and only then calls the browser sidecar with its own token, which no
// runtime holds. The employee sees each tab in the chat and can take over to sign in (tabs/screenshot/input below,
// for the signed-in owner of the conversation only).
//
// Approvals follow Desktop's auto mode: opening a new site asks once per conversation, a different address with a
// query or fragment asks again, a final step (send, pay, order, confirm, delete…) always asks; reading, ordinary
// clicks and filling text go ahead, and the employee watches them in the chat's web panel.
import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { z } from 'zod';
import type { Audit } from './audit.ts';
import { GatewayError } from './runs.ts';
import type { WebVault } from './vault.ts';

export type BrowserActionsMode = 'owner' | 'all';

export const BrowserHostCall = z.object({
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
    'upload',
    'download',
  ]),
  /** upload: names of files in this Workspace's files folder (top level), at most five. */
  files: z.array(z.string().min(1).max(255)).min(1).max(5).optional(),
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
});
export type BrowserHostCall = z.infer<typeof BrowserHostCall>;

export const TakeoverEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('click'), x: z.number().min(0).max(1280), y: z.number().min(0).max(800) }),
  z.object({ type: z.literal('text'), text: z.string().min(1).max(500) }),
  z.object({ type: z.literal('key'), key: z.string().min(1).max(20) }),
  z.object({ type: z.literal('scroll'), dy: z.number().min(-2000).max(2000) }),
]);

/** The employee's own Workspace files (gateway/files.ts FileStore), for uploads and downloads. */
export type BrowserFiles = {
  read: (ownerId: string, workspaceId: string, name: string, limit: number) => Promise<Buffer>;
  save: (
    ownerId: string,
    workspaceId: string,
    name: string,
    bytes: Buffer,
  ) => Promise<{ name: string; bytes: number }>;
};

/** Kinds of file the AI may attach to a web form or keep from a download: the Workspace's own upload types. */
export const BROWSER_FILE_TYPES = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.txt',
  '.md',
  '.csv',
  '.docx',
  '.xlsx',
  '.pptx',
]);
const TEXT_TYPES = new Set(['.txt', '.md', '.csv']);
export const BROWSER_FILE_LIMITS = {
  fileBytes: 10 * 1024 * 1024,
  uploadBytes: 20 * 1024 * 1024,
  downloadBytes: 20 * 1024 * 1024,
} as const;
/** The sidecar waits up to 20 s for a download to start and 90 s for it to finish (sessions.ts DOWNLOAD_LIMITS). */
const FILE_TIMEOUT_MS = 120_000;
const megabytes = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

type Confirm = (
  ownerId: string,
  workspaceId: string,
  sessionId: string,
  runId: string,
  input: { question: string; options: string[]; approveValue: string; digest: string },
) => Promise<boolean>;

export type BrowserActionsOptions = {
  /** Loopback URL of the browser sidecar. */
  url: string;
  /** STEP_BROWSER_ACTION_TOKEN: the Gateway's own token for task browsers. */
  token: string;
  /** owner: administrators only (a trial); all: every signed-in employee. */
  mode: BrowserActionsMode;
  audit: Audit;
  /** The active, non-scheduled run of this conversation, if any. */
  activeRun: (ownerId: string, workspaceId: string, sessionId: string) => string | undefined;
  confirm: Confirm;
  /** Whether the person is an administrator (STEP_ADMIN_EMAILS). */
  isAdmin: (ownerId: string) => boolean;
  /** Whether the administrator's tool policy allows the web browser now. */
  policyAllows?: () => boolean;
  actionsPerDay?: number;
  /** Each person's saved sign-ins (gateway/vault.ts); without it the Vault actions are refused. */
  vault?: WebVault;
  /**
   * Attaching Workspace files to web forms and keeping downloads (STEP_BROWSER_FILES=on). Off, or without the file
   * store, both actions are refused and runs are not told about them.
   */
  fileActions?: boolean;
  files?: BrowserFiles;
  /** Desktop's privacy gate, to warn on the approval card when a text file or a file name looks personal. */
  privacy?: (text: string) => { action: string; redactedText?: string };
  /** Tests only: a local http page may take files (the web's uploads go to https sites only). */
  allowHttpUploads?: boolean;
  /** How long a Vault form in the web panel waits for the employee. */
  promptMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
};

/**
 * What the chat's web panel asks the employee for, in its own masked form (Desktop's vault prompt): the Vault PIN,
 * a sign-in to save, or a one-time code. The answer goes from the employee's browser to the Gateway and the sidecar
 * only; the AI hears that it worked, never what was typed.
 */
export type VaultPromptKind = 'unlock' | 'login' | 'code';
export type VaultPromptView = {
  id: string;
  kind: VaultPromptKind;
  origin: string;
  /** unlock: the Vault PIN is needed too; setup: a new PIN is made with this answer. */
  pin: 'none' | 'unlock' | 'setup';
  error?: string;
};
type VaultAnswer = { username?: string; password?: string; code?: string };
type VaultPrompt = VaultPromptView & {
  owner: string;
  ownerId: string;
  resolve: (answer: VaultAnswer | undefined) => void;
};
const VaultAnswerBody = z.object({
  pin: z.string().max(128).optional(),
  username: z.string().max(320).optional(),
  password: z.string().max(1024).optional(),
  code: z.string().max(16).optional(),
});
type VaultExpected = { origin: string; url: string; generation: number; fingerprint: string };
type Grant = { owner: string; ownerId: string; entryId: string; origin: string; expires: number };
const HANDLE_MS = 30 * 60_000;

const HOST_TIMEOUT_MS = 45_000;
const short = (text: string, max = 160) => (text.length > max ? text.slice(0, max - 1) + '…' : text);

export class BrowserActions {
  /** Sites the employee let this conversation open: owner key → origins. */
  private approved = new Map<string, Set<string>>();
  private daily = new Map<string, number>();
  private prompts = new Map<string, VaultPrompt>();
  private handles = new Map<string, Grant>();
  private readonly http: typeof fetch;
  private readonly now: () => number;

  constructor(private options: BrowserActionsOptions) {
    this.http = options.fetch ?? fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
  }

  /** Whether this person's runs get the browser tools (the switch, the trial group and the admin policy). */
  enabledFor(ownerId: string) {
    if (this.options.policyAllows && !this.options.policyAllows()) return false;
    return this.options.mode === 'all' || this.options.isAdmin(ownerId);
  }

  /** Whether this person's task browser may also attach files and keep downloads. */
  filesFor(ownerId: string) {
    return Boolean(this.options.fileActions && this.options.files && this.enabledFor(ownerId));
  }

  /** The browser of one conversation: another person or another chat never reaches it. */
  ownerKey(ownerId: string, workspaceId: string, sessionId: string) {
    return createHash('sha256')
      .update(['step-browser', ownerId, workspaceId, sessionId].join('\u0000'))
      .digest('hex')
      .slice(0, 32);
  }

  private async call<T>(
    route: string,
    body: Record<string, unknown>,
    raw = false,
    timeoutMs = HOST_TIMEOUT_MS,
  ): Promise<T> {
    let res: Response;
    try {
      res = await this.http(`${this.options.url.replace(/\/$/, '')}/session/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.options.token}` },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new GatewayError('BROWSER_UNAVAILABLE');
    }
    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { error?: unknown };
      const code =
        typeof payload.error === 'string' && /^[A-Z_]{3,60}$/.test(payload.error) ? payload.error : '';
      throw new GatewayError(code || 'BROWSER_FAILED');
    }
    return (raw ? Buffer.from(await res.arrayBuffer()) : await res.json()) as T;
  }

  private count(ownerId: string) {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const key = `${day}|${ownerId}`;
    for (const k of this.daily.keys()) if (!k.startsWith(day)) this.daily.delete(k);
    const used = this.daily.get(key) ?? 0;
    if (used >= (this.options.actionsPerDay ?? 400)) throw new GatewayError('BROWSER_DAILY_LIMIT');
    this.daily.set(key, used + 1);
  }

  private digest(value: unknown) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }

  /** A runtime's browser request during a run. */
  async host(ownerId: string, workspaceId: string, params: unknown) {
    const parsed = BrowserHostCall.safeParse(params);
    if (!parsed.success) throw new GatewayError('INVALID_INPUT');
    const request = parsed.data;
    const audit = (outcome: string, runId?: string, code?: string) =>
      this.options.audit({
        actor: ownerId,
        action: `browser.${request.action}`,
        workspaceId,
        ...(runId ? { runId } : {}),
        outcome,
        ...(code ? { code } : {}),
      });
    if (!this.enabledFor(ownerId)) {
      audit('denied', undefined, 'BROWSER_ACTIONS_DISABLED');
      throw new GatewayError('BROWSER_ACTIONS_DISABLED');
    }
    const runId = this.options.activeRun(ownerId, workspaceId, request.sessionId);
    if (!runId) throw new GatewayError('BROWSER_NOT_ALLOWED');
    const owner = this.ownerKey(ownerId, workspaceId, request.sessionId);
    const ask = async (question: string, approveValue: string, digest: unknown) => {
      const ok = await this.options.confirm(ownerId, workspaceId, request.sessionId, runId, {
        question,
        options: [approveValue, 'ยกเลิก'],
        approveValue,
        digest: this.digest(digest),
      });
      if (!ok) {
        audit('cancelled', runId, 'BROWSER_ACTION_DECLINED');
        throw new GatewayError('BROWSER_ACTION_DECLINED');
      }
      // The switch or the policy may have changed while the card was open.
      if (
        !this.enabledFor(ownerId) ||
        this.options.activeRun(ownerId, workspaceId, request.sessionId) !== runId
      )
        throw new GatewayError('BROWSER_NOT_ALLOWED');
    };
    try {
      let result: unknown;
      if (request.action === 'open') {
        let target: URL;
        try {
          target = new URL(String(request.url || ''));
          if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password)
            throw new Error();
        } catch {
          throw new GatewayError('INVALID_URL');
        }
        this.count(ownerId);
        const sites = this.approved.get(owner) ?? new Set<string>();
        const { tab } = await this.call<{ tab: string | null }>('existing', { owner, url: target.href });
        const explicit = Boolean(target.search || target.hash);
        if ((!tab && !sites.has(target.origin)) || explicit) {
          await ask(
            `ให้ผู้ช่วยเปิดเว็บไซต์นี้?\n${short(decodeURI(target.href), 300)}\n` +
              'เปิดในเบราว์เซอร์ของ STeP บนเครื่ององค์กร แยกจากบัญชีส่วนตัว ดูหรือควบคุมเองได้ในแผงเว็บของแชตนี้',
            'เปิดเว็บ',
            { action: 'open', url: target.href },
          );
        }
        result = await this.call('open', { owner, url: target.href });
        sites.add(target.origin);
        this.approved.set(owner, sites);
      } else if (request.action === 'read') {
        result = await this.call('read', { owner, tab: request.tab });
      } else if (request.action === 'close') {
        result = await this.call('close', { owner, tab: request.tab });
      } else if (request.action === 'click') {
        if (!request.snapshot || !request.ref) throw new GatewayError('INVALID_BROWSER_TARGET');
        this.count(ownerId);
        const info = await this.call<{ url: string; labels: string[]; final: boolean }>('describe', {
          owner,
          tab: request.tab,
          snapshot: request.snapshot,
          refs: [request.ref],
        });
        if (info.final) {
          await ask(
            `ให้ผู้ช่วยกดขั้นสุดท้ายนี้?\n${short(info.url, 300)}\n“${short(info.labels[0] || '')}”\n` +
              'นี่คือการส่งหรือยืนยันรายการบนเว็บ ตรวจข้อมูลในแผงเว็บให้ครบก่อนอนุญาต',
            'กดเลย',
            { action: 'click', tab: request.tab, snapshot: request.snapshot, ref: request.ref },
          );
        }
        result = await this.call('click', {
          owner,
          tab: request.tab,
          snapshot: request.snapshot,
          ref: request.ref,
        });
      } else if (request.action === 'upload') {
        result = await this.upload(ownerId, workspaceId, request, owner, ask);
      } else if (request.action === 'download') {
        result = await this.download(ownerId, workspaceId, request, owner, ask);
      } else if (request.action.startsWith('vault_')) {
        result = await this.vaultAction(ownerId, workspaceId, request, owner, runId);
      } else {
        const fields =
          request.fields ?? (request.ref ? [{ ref: request.ref, value: request.value ?? '' }] : []);
        if (!request.snapshot || !fields.length) throw new GatewayError('INVALID_BROWSER_TARGET');
        this.count(ownerId);
        result = await this.call('fill', { owner, tab: request.tab, snapshot: request.snapshot, fields });
      }
      audit('done', runId);
      return result;
    } catch (error) {
      const code = error instanceof GatewayError ? error.code : 'BROWSER_FAILED';
      if (code !== 'BROWSER_ACTION_DECLINED') audit('failed', runId, code);
      throw error instanceof GatewayError ? error : new GatewayError(code);
    }
  }

  /**
   * Attaches the employee's own Workspace files to a file box of the page. The page can read a file the moment it is
   * attached, before any send, so this always asks, naming the site, the box and every file; the send itself is the
   * final step and asks again.
   */
  private async upload(
    ownerId: string,
    workspaceId: string,
    request: BrowserHostCall,
    owner: string,
    ask: (question: string, approveValue: string, digest: unknown) => Promise<void>,
  ) {
    if (!this.filesFor(ownerId)) throw new GatewayError('BROWSER_FILES_DISABLED');
    const names = [...new Set(request.files ?? [])];
    if (!request.snapshot || !request.ref || !names.length) throw new GatewayError('INVALID_BROWSER_TARGET');
    this.count(ownerId);
    const info = await this.call<{ url: string; labels: string[]; upload?: boolean; multiple?: boolean }>(
      'describe',
      { owner, tab: request.tab, snapshot: request.snapshot, refs: [request.ref] },
    );
    if (!info.upload) throw new GatewayError('BROWSER_NOT_UPLOAD');
    const site = new URL(info.url);
    if (site.protocol !== 'https:' && !(this.options.allowHttpUploads && site.protocol === 'http:'))
      throw new GatewayError('UPLOAD_NEEDS_HTTPS');
    if (names.length > 1 && !info.multiple) throw new GatewayError('BROWSER_ONE_FILE_ONLY');
    const loaded: { name: string; bytes: Buffer }[] = [];
    let total = 0;
    for (const name of names) {
      if (!BROWSER_FILE_TYPES.has(extname(name).toLowerCase()))
        throw new GatewayError('UPLOAD_TYPE_UNSUPPORTED');
      const bytes = await this.options.files!.read(ownerId, workspaceId, name, BROWSER_FILE_LIMITS.fileBytes);
      total += bytes.length;
      if (total > BROWSER_FILE_LIMITS.uploadBytes) throw new GatewayError('UPLOAD_TOO_LARGE');
      loaded.push({ name, bytes });
    }
    const looksPersonal = (text: string) => {
      if (!this.options.privacy) return false;
      const review = this.options.privacy(text);
      return review.action !== 'pass' || review.redactedText !== text;
    };
    const personal = loaded.filter(
      (f) =>
        looksPersonal(f.name) ||
        (TEXT_TYPES.has(extname(f.name).toLowerCase()) && looksPersonal(f.bytes.toString('utf8'))),
    );
    const unchecked = loaded.some((f) => !TEXT_TYPES.has(extname(f.name).toLowerCase()));
    await ask(
      `ให้ผู้ช่วยแนบไฟล์ไปที่เว็บไซต์นี้?\n${short(decodeURI(info.url), 300)}\nช่อง “${short(info.labels[0] || '')}”\n` +
        loaded.map((f) => `• ${short(f.name, 120)} (${megabytes(f.bytes.length)})`).join('\n') +
        '\nเว็บไซต์นี้ได้เนื้อหาไฟล์ทันทีที่แนบ แม้ยังไม่กดส่ง' +
        (personal.length
          ? '\nอาจมีข้อมูลส่วนบุคคลใน: ' + personal.map((f) => short(f.name, 60)).join(', ')
          : '') +
        (unchecked
          ? '\nไฟล์ PDF, Word, Excel, PowerPoint และรูป ระบบยังตรวจข้างในไม่ได้ ดูให้แน่ใจก่อนอนุญาต'
          : ''),
      'แนบไฟล์',
      {
        action: 'upload',
        tab: request.tab,
        snapshot: request.snapshot,
        ref: request.ref,
        files: loaded.map((f) => [f.name, createHash('sha256').update(f.bytes).digest('hex')]),
      },
    );
    await this.call(
      'upload',
      {
        owner,
        tab: request.tab,
        snapshot: request.snapshot,
        ref: request.ref,
        files: loaded.map((f) => ({ name: f.name, data: f.bytes.toString('base64') })),
      },
      false,
      FILE_TIMEOUT_MS,
    );
    // The AI hears how many went in, not the names (a name it was shown as a reference stays one).
    return { performed: true, action: 'upload', attached: loaded.length, readAgain: true };
  }

  /**
   * Clicks a link or button and keeps the file it downloads in this Workspace (a new name, never over a file). The
   * file is from the web: the AI treats what it reads in it as untrusted, as any page. A final-step button still asks.
   */
  private async download(
    ownerId: string,
    workspaceId: string,
    request: BrowserHostCall,
    owner: string,
    ask: (question: string, approveValue: string, digest: unknown) => Promise<void>,
  ) {
    if (!this.filesFor(ownerId)) throw new GatewayError('BROWSER_FILES_DISABLED');
    if (!request.snapshot || !request.ref) throw new GatewayError('INVALID_BROWSER_TARGET');
    this.count(ownerId);
    const info = await this.call<{ url: string; labels: string[]; final: boolean; upload?: boolean }>(
      'describe',
      {
        owner,
        tab: request.tab,
        snapshot: request.snapshot,
        refs: [request.ref],
      },
    );
    if (info.upload) throw new GatewayError('BROWSER_USE_UPLOAD');
    if (info.final) {
      await ask(
        `ให้ผู้ช่วยกดขั้นสุดท้ายนี้?\n${short(info.url, 300)}\n“${short(info.labels[0] || '')}”\n` +
          'นี่คือการส่งหรือยืนยันรายการบนเว็บ ตรวจข้อมูลในแผงเว็บให้ครบก่อนอนุญาต',
        'กดเลย',
        { action: 'download', tab: request.tab, snapshot: request.snapshot, ref: request.ref },
      );
    }
    const got = await this.call<{ name: string; data: string }>(
      'download',
      {
        owner,
        tab: request.tab,
        snapshot: request.snapshot,
        ref: request.ref,
        maxBytes: BROWSER_FILE_LIMITS.downloadBytes,
      },
      false,
      FILE_TIMEOUT_MS,
    );
    const name = typeof got?.name === 'string' && got.name ? got.name : 'download';
    if (!BROWSER_FILE_TYPES.has(extname(name).toLowerCase()))
      throw new GatewayError('DOWNLOAD_TYPE_UNSUPPORTED');
    const saved = await this.options.files!.save(
      ownerId,
      workspaceId,
      name,
      Buffer.from(String(got.data || ''), 'base64'),
    );
    return {
      performed: true,
      action: 'download',
      saved: saved.name,
      bytes: saved.bytes,
      provenance: 'external-untrusted',
      readAgain: true,
    };
  }

  /** The conversation's open tabs, for its web panel, with the Vault form waiting for the employee, if any. */
  async tabs(ownerId: string, workspaceId: string, sessionId: string) {
    if (!this.enabledFor(ownerId)) return { enabled: false, tabs: [] };
    const owner = this.ownerKey(ownerId, workspaceId, sessionId);
    const { tabs } = await this.call<{ tabs: unknown[] }>('tabs', { owner });
    const prompt = this.prompts.get(owner);
    return {
      enabled: true,
      tabs,
      ...(prompt
        ? {
            vault: {
              id: prompt.id,
              kind: prompt.kind,
              origin: prompt.origin,
              pin: prompt.pin,
              ...(prompt.error ? { error: prompt.error } : {}),
            } satisfies VaultPromptView,
          }
        : {}),
    };
  }

  // ---- Vault (Desktop's browser_vault: list, fill, save_login, enter_code) ----

  private grant(ownerId: string, owner: string, entryId: string, origin: string) {
    const now = this.now();
    for (const [key, grant] of this.handles) if (grant.expires <= now) this.handles.delete(key);
    for (const [key, grant] of this.handles)
      if (grant.owner === owner && grant.entryId === entryId && grant.origin === origin) {
        grant.expires = now + HANDLE_MS;
        return key;
      }
    if (this.handles.size >= 5000) throw new GatewayError('VAULT_LIMIT');
    const handle = randomUUID();
    this.handles.set(handle, { owner, ownerId, entryId, origin, expires: now + HANDLE_MS });
    return handle;
  }

  /** Waits for the employee's answer in the web panel; undefined when they cancel, the run ends or time runs out. */
  private prompt(
    ownerId: string,
    workspaceId: string,
    sessionId: string,
    runId: string,
    owner: string,
    view: Omit<VaultPromptView, 'id'>,
  ) {
    if (this.prompts.has(owner)) throw new GatewayError('VAULT_PROMPT_OPEN');
    return new Promise<VaultAnswer | undefined>((resolve) => {
      const id = randomUUID();
      const started = this.now();
      let watch: ReturnType<typeof setInterval> | undefined;
      const settle = (answer: VaultAnswer | undefined) => {
        if (watch) clearInterval(watch);
        if (this.prompts.get(owner)?.id === id) this.prompts.delete(owner);
        resolve(answer);
      };
      this.prompts.set(owner, { ...view, id, owner, ownerId, resolve: settle });
      watch = setInterval(() => {
        if (
          this.now() - started > (this.options.promptMs ?? 5 * 60_000) ||
          this.options.activeRun(ownerId, workspaceId, sessionId) !== runId ||
          !this.enabledFor(ownerId)
        )
          settle(undefined);
      }, 500);
      watch.unref?.();
    });
  }

  /** The employee's answer to a Vault form; a wrong PIN keeps the form open with a note. */
  async answerVault(ownerId: string, workspaceId: string, sessionId: string, id: string, body: unknown) {
    const owner = this.ownerKey(ownerId, workspaceId, sessionId);
    const prompt = this.prompts.get(owner);
    if (!prompt || prompt.id !== id || prompt.ownerId !== ownerId) throw new GatewayError('NOT_FOUND');
    const vault = this.options.vault;
    if (!vault) throw new GatewayError('VAULT_UNAVAILABLE');
    const parsed = VaultAnswerBody.safeParse(body);
    if (!parsed.success) throw new GatewayError('INVALID_INPUT');
    const answer = parsed.data;
    if (prompt.kind === 'login' && (!answer.username?.trim() || !answer.password))
      throw new GatewayError('INVALID_INPUT');
    if (prompt.kind === 'code' && !/^[0-9A-Za-z]{4,10}$/.test(answer.code?.trim() ?? ''))
      throw new GatewayError('INVALID_INPUT');
    if (prompt.pin !== 'none') {
      try {
        if (prompt.pin === 'setup') await vault.setUp(ownerId, answer.pin);
        else await vault.unlock(ownerId, answer.pin);
      } catch (error) {
        const code = error instanceof GatewayError ? error.code : 'VAULT_FAILED';
        // The PIN was set up or unlocked elsewhere meanwhile: carry on.
        if (!(code === 'VAULT_EXISTS' && vault.unlocked(ownerId))) {
          prompt.error = code;
          throw error instanceof GatewayError ? error : new GatewayError(code);
        }
      }
    }
    prompt.resolve({
      ...(answer.username !== undefined ? { username: answer.username.trim() } : {}),
      ...(answer.password !== undefined ? { password: answer.password } : {}),
      ...(answer.code !== undefined ? { code: answer.code.trim() } : {}),
    });
    return { done: true };
  }

  cancelVault(ownerId: string, workspaceId: string, sessionId: string, id: string) {
    const prompt = this.prompts.get(this.ownerKey(ownerId, workspaceId, sessionId));
    if (!prompt || prompt.id !== id || prompt.ownerId !== ownerId) throw new GatewayError('NOT_FOUND');
    prompt.resolve(undefined);
    return { cancelled: true };
  }

  /** Forgets every handle of a person (their Vault was locked, deleted or got a new PIN). */
  forgetVault(ownerId: string) {
    for (const [key, grant] of this.handles) if (grant.ownerId === ownerId) this.handles.delete(key);
  }

  private async vaultAction(
    ownerId: string,
    workspaceId: string,
    request: BrowserHostCall,
    owner: string,
    runId: string,
  ) {
    const vault = this.options.vault;
    if (!vault) throw new GatewayError('VAULT_UNAVAILABLE');
    if (!request.tab) throw new GatewayError('BROWSER_CLOSED');
    const target = await this.call<{ origin: string; url: string; generation: number }>('vault-target', {
      owner,
      tab: request.tab,
    });
    const ask = (view: Omit<VaultPromptView, 'id'>) =>
      this.prompt(ownerId, workspaceId, request.sessionId, runId, owner, view);
    const cancelled = (): never => {
      throw new GatewayError('VAULT_CANCELLED');
    };
    /** Unlocks with the employee's PIN in the panel when the Vault is locked. */
    const unlocked = async () => {
      if (vault.unlocked(ownerId)) return;
      const state = await vault.state(ownerId);
      if (!state.setUp) throw new GatewayError('VAULT_EMPTY');
      if (!(await ask({ kind: 'unlock', origin: target.origin, pin: 'unlock' }))) cancelled();
    };
    /** The page the sidecar checked, handed back as is so it can tell whether anything changed since. */
    const form = async (kind: 'login' | 'code'): Promise<VaultExpected> => {
      const { origin, url, generation, fingerprint } = await this.call<VaultExpected>('vault-form', {
        owner,
        tab: request.tab,
        kind,
      });
      if (origin !== target.origin) throw new GatewayError('VAULT_ORIGIN_CHANGED');
      return { origin, url, generation, fingerprint };
    };
    const fill = async (entryId: string, submit: boolean) => {
      const expected = await form('login');
      const secret = await vault.secret(ownerId, entryId, target.origin);
      return this.call<Record<string, unknown>>('vault-fill', {
        owner,
        tab: request.tab,
        expected,
        username: secret.username,
        password: secret.password,
        submit,
      });
    };
    const typeCode = async (code: string) => {
      const expected = await form('code');
      return this.call<Record<string, unknown>>('vault-code', { owner, tab: request.tab, expected, code });
    };

    if (request.action === 'vault_list') {
      const state = await vault.state(ownerId);
      if (!state.entries.some((e) => e.origin === target.origin))
        return { origin: target.origin, entries: [] };
      await unlocked();
      const entries = await vault.forSite(ownerId, target.origin);
      return {
        origin: target.origin,
        entries: entries.map((e) => ({
          handle: this.grant(ownerId, owner, e.id, target.origin),
          label: e.label,
          identifier: e.identifier,
          twoFactor: e.twoFactor,
        })),
      };
    }
    this.count(ownerId);
    const held = request.handle ? this.handles.get(request.handle) : undefined;
    if (request.handle && (!held || held.owner !== owner || held.expires <= this.now()))
      throw new GatewayError('VAULT_ACCESS_DENIED');
    if (held && held.origin !== target.origin) throw new GatewayError('VAULT_ORIGIN_CHANGED');

    if (request.action === 'vault_fill') {
      if (!held) throw new GatewayError('VAULT_ACCESS_DENIED');
      await unlocked();
      held.expires = this.now() + HANDLE_MS;
      return { ...(await fill(held.entryId, request.submit !== false)), handle: request.handle };
    }
    if (request.action === 'vault_save') {
      // Check the page has one sign-in form before the employee types anything.
      await form('login');
      const state = await vault.state(ownerId);
      const pin = !state.setUp ? 'setup' : vault.unlocked(ownerId) ? 'none' : 'unlock';
      const answer = await ask({ kind: 'login', origin: target.origin, pin });
      if (!answer?.username || !answer.password) cancelled();
      const saved = await vault.save(ownerId, {
        origin: target.origin,
        secret: { username: answer!.username!, password: answer!.password! },
      });
      const handle = this.grant(ownerId, owner, saved.id, target.origin);
      return { saved: true, ...(await fill(saved.id, true)), handle };
    }
    // vault_code: a saved authenticator makes the code here; otherwise the employee types it in the panel.
    let code: string | undefined;
    if (held) {
      await unlocked();
      code = await vault.code(ownerId, held.entryId, target.origin);
    }
    if (!code) {
      await form('code');
      const answer = await ask({ kind: 'code', origin: target.origin, pin: 'none' });
      code = answer?.code || cancelled();
    }
    return typeCode(code!);
  }

  async screenshot(ownerId: string, workspaceId: string, sessionId: string, tab: string) {
    if (!this.enabledFor(ownerId)) throw new GatewayError('BROWSER_ACTIONS_DISABLED');
    return this.call<Buffer>(
      'screenshot',
      { owner: this.ownerKey(ownerId, workspaceId, sessionId), tab },
      true,
    );
  }

  /** The employee's own click, typing or key while they take over; never logged beyond a count. */
  async input(ownerId: string, workspaceId: string, sessionId: string, tab: string, event: unknown) {
    if (!this.enabledFor(ownerId)) throw new GatewayError('BROWSER_ACTIONS_DISABLED');
    const parsed = TakeoverEvent.safeParse(event);
    if (!parsed.success) throw new GatewayError('INVALID_INPUT');
    return this.call('input', {
      owner: this.ownerKey(ownerId, workspaceId, sessionId),
      tab,
      event: parsed.data,
    });
  }

  async close(ownerId: string, workspaceId: string, sessionId: string, tab: string) {
    const result = await this.call('close', { owner: this.ownerKey(ownerId, workspaceId, sessionId), tab });
    this.options.audit({ actor: ownerId, action: 'browser.close', workspaceId, outcome: 'done' });
    return result;
  }

  /** Closes a conversation's browser (deleted chat, revoked person). */
  async forget(ownerId: string, workspaceId: string, sessionId: string) {
    const owner = this.ownerKey(ownerId, workspaceId, sessionId);
    this.approved.delete(owner);
    this.prompts.get(owner)?.resolve(undefined);
    for (const [key, grant] of this.handles) if (grant.owner === owner) this.handles.delete(key);
    await this.call('close-owner', { owner }).catch(() => {});
  }
}
