// The web's task browser, as STeP Desktop's browser_control works (harness/desktop/electron/browser-agent.ts) but on
// this server: the AI in a run asks through its runtime (host call `browser`), the Gateway checks the switch, the run,
// the day's limit and the employee's approval, and only then calls the browser sidecar with its own token, which no
// runtime holds. The employee sees each tab in the chat and can take over to sign in (tabs/screenshot/input below,
// for the signed-in owner of the conversation only).
//
// Approvals follow Desktop's auto mode: opening a new site asks once per conversation, a different address with a
// query or fragment asks again, a final step (send, pay, order, confirm, delete…) always asks; reading, ordinary
// clicks and filling text go ahead, and the employee watches them in the chat's web panel.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Audit } from './audit.ts';
import { GatewayError } from './runs.ts';

export type BrowserActionsMode = 'owner' | 'all';

export const BrowserHostCall = z.object({
  sessionId: z.string().min(1).max(200),
  action: z.enum(['open', 'read', 'click', 'fill', 'close']),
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
  fetch?: typeof fetch;
  now?: () => number;
};

const HOST_TIMEOUT_MS = 45_000;
const short = (text: string, max = 160) => (text.length > max ? text.slice(0, max - 1) + '…' : text);

export class BrowserActions {
  /** Sites the employee let this conversation open: owner key → origins. */
  private approved = new Map<string, Set<string>>();
  private daily = new Map<string, number>();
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

  /** The browser of one conversation: another person or another chat never reaches it. */
  ownerKey(ownerId: string, workspaceId: string, sessionId: string) {
    return createHash('sha256')
      .update(['step-browser', ownerId, workspaceId, sessionId].join('\u0000'))
      .digest('hex')
      .slice(0, 32);
  }

  private async call<T>(route: string, body: Record<string, unknown>, raw = false): Promise<T> {
    let res: Response;
    try {
      res = await this.http(`${this.options.url.replace(/\/$/, '')}/session/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.options.token}` },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(HOST_TIMEOUT_MS),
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

  /** The conversation's open tabs, for its web panel. */
  async tabs(ownerId: string, workspaceId: string, sessionId: string) {
    if (!this.enabledFor(ownerId)) return { enabled: false, tabs: [] };
    const owner = this.ownerKey(ownerId, workspaceId, sessionId);
    const { tabs } = await this.call<{ tabs: unknown[] }>('tabs', { owner });
    return { enabled: true, tabs };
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
    await this.call('close-owner', { owner }).catch(() => {});
  }
}
