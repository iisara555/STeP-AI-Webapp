// Task-owned browsers for the web, as STeP Desktop's agent browser (harness/desktop/electron/browser-agent.ts) runs
// them on an employee's PC: one Chromium context per conversation (its own cookies, so a sign-in in one tab carries
// to the next tab of that chat and to no one else), at most two tabs each, a tab locked to the site it opened,
// no pop-ups, downloads, permissions or dialogs. The AI acts only through snapshot references; the employee can see
// the page and take over (a click, typing, a key) to sign in or solve a CAPTCHA. Nothing is written to disk.
// Approvals are not made here: the Gateway asks the employee before it calls an action (gateway/browser-actions.ts).
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, CDPSession, Download, Page } from 'playwright-core';
import {
  clickScript,
  describeScript,
  fillScript,
  settleScript,
  snapshotScript,
  uploadTargetScript,
  type FillField,
  type PageSnapshot,
} from './page-scripts.ts';
import {
  codeFillFunction,
  codeFormScript,
  loginFillFunction,
  loginFormScript,
  passwordsClearScript,
} from './vault-scripts.ts';

export const VIEWPORT = { width: 1280, height: 800 } as const;
const OWNER = /^[a-f0-9]{32,64}$/;
const TAB = /^[0-9a-f-]{36}$/;
const REF = /^e\d{1,3}$/;
const SCRIPT_TIMEOUT_MS = 10_000;
const NAV_TIMEOUT_MS = 20_000;
/** One upload: files the Gateway read from the employee's Workspace after they approved it. */
export const UPLOAD_LIMITS = { files: 5, bytes: 20 * 1024 * 1024, perTab: 40 * 1024 * 1024 } as const;
export const DOWNLOAD_LIMITS = { bytes: 20 * 1024 * 1024, startMs: 20_000, doneMs: 90_000 } as const;
export type UploadFile = { name: string; data: string };
/** Keys the employee may press while they take over; text goes in as typed text, never as key codes. */
export const TAKEOVER_KEYS = new Set([
  'Enter',
  'Tab',
  'Shift+Tab',
  'Backspace',
  'Delete',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Space',
]);

type Tab = {
  id: string;
  page: Page;
  cdp: CDPSession;
  origin: string;
  opened: string;
  busy: boolean;
  world?: number;
  usedAt: number;
  /** Counts the main frame's navigations, so a Vault fill knows the page is the one it checked. */
  generation: number;
  /** A saved password was typed here: the AI may not click or type on this page until it moves on. */
  vaultSensitive?: boolean;
  /** Folders holding files attached to this page's file boxes (Chromium reads them when the form is sent). */
  uploads: { dir: string; bytes: number }[];
  /** Set only while the AI's download click waits: any other download the page starts is cancelled. */
  onDownload?: (download: Download) => void;
};
/** What an action would touch, for the Gateway's approval card. */
export type Described = {
  url: string;
  labels: string[];
  final: boolean;
  editable: boolean[];
  /** A file box: only upload may use it. */
  upload?: boolean;
  multiple?: boolean;
};
export type VaultTarget = { origin: string; url: string; generation: number; fingerprint: string };
type Owner = { context: BrowserContext; tabs: Map<string, Tab>; usedAt: number };

export type TabSnapshot = PageSnapshot & { tab: string; origin: string; reused?: boolean };
export type TabInfo = { tab: string; url: string; title: string; origin: string; busy: boolean };
export type TakeoverInput =
  | { type: 'click'; x: number; y: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string }
  | { type: 'scroll'; dy: number };

export type BrowserSessionsOptions = {
  browser: () => Promise<Browser>;
  /** Refuses a URL outside the public web (loopback, LAN, the intranet); returns the URL to load. */
  assertDestination: (url: string) => Promise<string>;
  maxOwners?: number;
  maxTabs?: number;
  idleMs?: number;
  now?: () => number;
  /** Tests only (a local http page): the Vault types into https pages alone, and main.ts never sets this. */
  allowHttpVault?: boolean;
  /**
   * The folder Chromium was launched to download into (launch option downloadsPath). Unset: downloads stay off, as
   * before. Set: a download the AI asked for (download action) is kept; any other is cancelled at once.
   */
  downloadsDir?: string;
};

const safeName = (name: string) =>
  name
    .replace(/[\\/\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 200) || 'file';

async function folderBytes(dir: string) {
  let total = 0;
  for (const name of await readdir(dir).catch(() => [] as string[]))
    total += (await stat(join(dir, name)).catch(() => undefined))?.size ?? 0;
  return total;
}

const fail = (code: string): never => {
  throw new Error(code);
};

export class BrowserSessions {
  private owners = new Map<string, Owner>();
  private readonly maxOwners: number;
  private readonly maxTabs: number;
  private readonly idleMs: number;
  private readonly now: () => number;
  private sweeper?: ReturnType<typeof setInterval>;
  /** One download at a time on this machine, so the download folder's growth is that one download. */
  private downloading = false;

  constructor(private options: BrowserSessionsOptions) {
    this.maxOwners = options.maxOwners ?? 8;
    this.maxTabs = options.maxTabs ?? 2;
    this.idleMs = options.idleMs ?? 15 * 60_000;
    this.now = options.now ?? Date.now;
    this.sweeper = setInterval(() => void this.sweep(), 60_000);
    this.sweeper.unref?.();
  }

  /** Conversations with an open browser now, for the sidecar's health line. */
  active() {
    return this.owners.size;
  }

  private owner(owner: string) {
    if (!OWNER.test(owner)) fail('INVALID_INPUT');
    return this.owners.get(owner);
  }

  private tab(owner: string, tab: string) {
    if (!TAB.test(tab)) fail('BROWSER_CLOSED');
    const state = this.owner(owner);
    const entry = state?.tabs.get(tab);
    if (!state || !entry || entry.page.isClosed()) fail('BROWSER_CLOSED');
    entry!.usedAt = state!.usedAt = this.now();
    return entry!;
  }

  tabs(owner: string): TabInfo[] {
    const state = this.owner(owner);
    if (!state) return [];
    return [...state.tabs.values()]
      .filter((t) => !t.page.isClosed())
      .map((t) => ({ tab: t.id, url: t.page.url(), title: '', origin: t.origin, busy: t.busy }));
  }

  /** As tabs, with each page's title (a small read of the page, not of the AI's world). */
  async tabsWithTitles(owner: string): Promise<TabInfo[]> {
    const list = this.tabs(owner);
    const state = this.owners.get(owner);
    return Promise.all(
      list.map(async (info) => ({
        ...info,
        title:
          (await state?.tabs
            .get(info.tab)
            ?.page.title()
            .catch(() => '')) ?? '',
      })),
    );
  }

  private async context(owner: string) {
    const existing = this.owner(owner);
    if (existing) return existing;
    await this.sweep();
    if (this.owners.size >= this.maxOwners) fail('BROWSER_BUSY');
    const browser = await this.options.browser();
    const major = browser.version().split('.')[0] || '140';
    const context = await browser.newContext({
      viewport: VIEWPORT,
      locale: 'th-TH',
      timezoneId: 'Asia/Bangkok',
      userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
      acceptDownloads: Boolean(this.options.downloadsDir),
      serviceWorkers: 'block',
      permissions: [],
    });
    if (this.owners.has(owner)) {
      await context.close().catch(() => {});
      return this.owners.get(owner)!;
    }
    const state: Owner = { context, tabs: new Map(), usedAt: this.now() };
    this.owners.set(owner, state);
    return state;
  }

  private async world(tab: Tab) {
    if (tab.world !== undefined) return tab.world;
    const { frameTree } = await tab.cdp.send('Page.getFrameTree');
    const { executionContextId } = await tab.cdp.send('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
      worldName: 'step-agent',
      grantUniveralAccess: false,
    });
    tab.world = executionContextId;
    return executionContextId;
  }

  private async script<T>(tab: Tab, expression: string, retry = true): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const contextId = await this.world(tab);
      const result = await Promise.race([
        tab.cdp.send('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('BROWSER_TIMEOUT')), SCRIPT_TIMEOUT_MS);
        }),
      ]);
      if (result.exceptionDetails) throw new Error('BROWSER_PAGE_CHANGED');
      return result.result.value as T;
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'BROWSER_TIMEOUT') throw error;
      // The document was replaced (navigation): its world went with it. A fresh world has no snapshot, so an action
      // reads as a stale target and the AI reads again.
      tab.world = undefined;
      if (retry && !tab.page.isClosed()) return this.script<T>(tab, expression, false);
      throw new Error('BROWSER_PAGE_CHANGED');
    } finally {
      clearTimeout(timer);
    }
  }

  private async settle(tab: Tab) {
    await tab.page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
    await tab.page.waitForLoadState('networkidle', { timeout: 2_500 }).catch(() => {});
    await this.script(tab, settleScript(300, 2_000)).catch(() => {});
  }

  private async snapshot(tab: Tab): Promise<TabSnapshot> {
    await this.settle(tab);
    const result = await this.script<PageSnapshot>(tab, snapshotScript(randomUUID()));
    if (!result || typeof result !== 'object') fail('BROWSER_PAGE_CHANGED');
    return { tab: tab.id, origin: tab.origin, ...result };
  }

  private async locked<T>(tab: Tab, work: () => Promise<T>) {
    if (tab.busy) fail('BROWSER_BUSY');
    tab.busy = true;
    try {
      return await work();
    } finally {
      tab.busy = false;
    }
  }

  /** The open tab of this conversation on the URL's site, if any (the Gateway asks before it navigates one). */
  existing(owner: string, url: string) {
    const origin = new URL(url).origin;
    const state = this.owner(owner);
    return state
      ? [...state.tabs.values()].find((t) => t.origin === origin && !t.page.isClosed())
      : undefined;
  }

  async open(owner: string, rawUrl: string): Promise<TabSnapshot> {
    const url = await this.options.assertDestination(rawUrl);
    const target = new URL(url);
    const found = this.existing(owner, url);
    if (found) {
      return this.locked(found, async () => {
        const continueHere =
          url === found.opened || (!target.search && !target.hash && target.pathname === '/');
        if (!continueHere && url !== found.page.url()) {
          await found.page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }).catch(() => {
            fail('BROWSER_LOAD_FAILED');
          });
        }
        return { ...(await this.snapshot(found)), reused: true };
      });
    }
    const state = await this.context(owner);
    if (state.tabs.size >= this.maxTabs) fail('TASK_LIMIT');
    const page = await state.context.newPage();
    const id = randomUUID();
    const cdp = await state.context.newCDPSession(page);
    const tab: Tab = {
      id,
      page,
      cdp,
      origin: target.origin,
      opened: url,
      busy: true,
      usedAt: this.now(),
      generation: 0,
      uploads: [],
    };
    state.tabs.set(id, tab);
    page.on('close', () => {
      state.tabs.delete(id);
      for (const { dir } of tab.uploads) void rm(dir, { recursive: true, force: true }).catch(() => {});
      tab.uploads = [];
    });
    page.on('download', (download) => {
      const take = tab.onDownload;
      tab.onDownload = undefined;
      if (take) take(download);
      // Cancel stops a file still arriving; delete removes one that already arrived.
      else
        void download
          .cancel()
          .then(() => download.delete())
          .catch(() => {});
    });
    page.on('popup', (popup) => void popup.close().catch(() => {}));
    page.on('dialog', (dialog) => void dialog.dismiss().catch(() => {}));
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      tab.world = undefined;
      tab.generation++;
    });
    await page.route('**/*', async (route) => {
      const request = route.request();
      const next = request.url();
      if (next.startsWith('data:') || next.startsWith('blob:') || next === 'about:blank')
        return route.continue();
      try {
        // A tab stays on the site it opened (Desktop: a different site needs a new open and its approval).
        // While the AI's download waits, the file may come from another site (a file server): download() puts the
        // tab back on its own site if that address turned out to be a page.
        if (
          request.isNavigationRequest() &&
          request.frame() === page.mainFrame() &&
          new URL(next).origin !== tab.origin &&
          !tab.onDownload
        )
          throw new Error('BROWSER_ORIGIN_CHANGED');
        await this.options.assertDestination(next);
        await route.continue();
      } catch {
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      return await this.snapshot(tab);
    } catch (error) {
      await page.close().catch(() => {});
      const code = error instanceof Error ? error.message : '';
      throw new Error(code.startsWith('BROWSER_') ? code : 'BROWSER_LOAD_FAILED');
    } finally {
      tab.busy = false;
    }
  }

  async read(owner: string, id: string) {
    const tab = this.tab(owner, id);
    return this.locked(tab, () => this.snapshot(tab));
  }

  async describe(owner: string, id: string, snapshot: string, refs: string[]) {
    if (!refs.length || refs.length > 12 || refs.some((r) => !REF.test(r))) fail('INVALID_BROWSER_TARGET');
    const tab = this.tab(owner, id);
    return this.locked(tab, async () => {
      const info = await this.script<{ error: string } | Described>(tab, describeScript(snapshot, refs));
      if ('error' in info) fail(info.error);
      return info as Described;
    });
  }

  /** While a saved password sits in the page, the AI waits (Desktop's vaultSensitive); a cleared box ends it. */
  private async guardVault(tab: Tab) {
    if (!tab.vaultSensitive) return;
    const clear = await this.script<boolean>(tab, passwordsClearScript).catch(() => false);
    if (!clear) fail('BROWSER_VAULT_SENSITIVE');
    tab.vaultSensitive = false;
  }

  async click(owner: string, id: string, snapshot: string, ref: string) {
    if (!REF.test(ref)) fail('INVALID_BROWSER_TARGET');
    const tab = this.tab(owner, id);
    return this.locked(tab, async () => {
      await this.guardVault(tab);
      const result = await this.script<{ error?: string; final?: boolean; performed?: boolean }>(
        tab,
        clickScript(snapshot, ref),
      );
      if (typeof result?.error === 'string') fail(result.error);
      // A click that loads a page: wait for it, so the next read sees that page.
      await tab.page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
      return { ...result, url: tab.page.url() };
    });
  }

  async fill(owner: string, id: string, snapshot: string, fields: FillField[]) {
    if (
      !fields.length ||
      fields.length > 12 ||
      new Set(fields.map((f) => f.ref)).size !== fields.length ||
      fields.some((f) => !REF.test(f.ref) || typeof f.value !== 'string' || f.value.length > 4000)
    )
      fail('INVALID_INPUT');
    const tab = this.tab(owner, id);
    return this.locked(tab, async () => {
      await this.guardVault(tab);
      const result = await this.script<Record<string, unknown>>(tab, fillScript(snapshot, fields));
      if (typeof result?.error === 'string') fail(result.error);
      return result;
    });
  }

  /**
   * Attaches files to a file box from the latest snapshot. The Gateway has already asked the employee and read the
   * files from their Workspace; here they are written to a private folder of this tab (Chromium reads a file box's
   * files from disk) and set through DevTools, as a person choosing them would. The form is not sent.
   */
  async upload(owner: string, id: string, snapshot: string, ref: string, files: UploadFile[]) {
    if (!REF.test(ref) || !Array.isArray(files) || !files.length || files.length > UPLOAD_LIMITS.files)
      fail('INVALID_INPUT');
    const decoded = files.map((f) => {
      if (typeof f?.name !== 'string' || !f.name || typeof f.data !== 'string') fail('INVALID_INPUT');
      return { name: safeName(f.name), bytes: Buffer.from(f.data, 'base64') };
    });
    if (new Set(decoded.map((f) => f.name)).size !== decoded.length) fail('INVALID_INPUT');
    const total = decoded.reduce((sum, f) => sum + f.bytes.length, 0);
    if (!total || decoded.some((f) => !f.bytes.length) || total > UPLOAD_LIMITS.bytes)
      fail('UPLOAD_TOO_LARGE');
    const tab = this.tab(owner, id);
    return this.locked(tab, async () => {
      await this.guardVault(tab);
      if (tab.uploads.reduce((sum, u) => sum + u.bytes, 0) + total > UPLOAD_LIMITS.perTab)
        fail('UPLOAD_LIMIT');
      const contextId = await this.world(tab);
      const found = await tab.cdp.send('Runtime.evaluate', {
        expression: uploadTargetScript(snapshot, ref, decoded.length),
        contextId,
        returnByValue: false,
      });
      if (found.exceptionDetails || !found.result.objectId) fail('BROWSER_PAGE_CHANGED');
      if (found.result.subtype !== 'node') {
        const { result } = await tab.cdp.send('Runtime.callFunctionOn', {
          objectId: found.result.objectId,
          functionDeclaration: 'function () { return this; }',
          returnByValue: true,
        });
        fail(typeof result.value?.error === 'string' ? result.value.error : 'BROWSER_PAGE_CHANGED');
      }
      const dir = await mkdtemp(join(tmpdir(), 'step-upload-'));
      tab.uploads.push({ dir, bytes: total });
      const paths: string[] = [];
      for (const file of decoded) {
        const path = join(dir, file.name);
        await writeFile(path, file.bytes, { mode: 0o600, flag: 'wx' });
        paths.push(path);
      }
      try {
        await tab.cdp.send('DOM.setFileInputFiles', { files: paths, objectId: found.result.objectId });
      } catch {
        fail('BROWSER_PAGE_CHANGED');
      }
      // Chromium drops a file it cannot read (a Thai name under a non-UTF-8 locale) without an error: check the box.
      const { result: attached } = await tab.cdp.send('Runtime.callFunctionOn', {
        objectId: found.result.objectId,
        functionDeclaration: 'function () { return Array.from(this.files || []).map(f => f.name); }',
        returnByValue: true,
      });
      if (!Array.isArray(attached.value) || attached.value.length !== decoded.length) fail('UPLOAD_FAILED');
      return {
        performed: true,
        action: 'upload',
        files: decoded.map((f) => f.name),
        readAgain: true,
      };
    });
  }

  /**
   * Clicks a link or button from the latest snapshot and keeps the file it downloads (at most 20 MB, checked while it
   * arrives). Downloads are off unless Chromium was launched with a download folder; one runs at a time.
   */
  async download(
    owner: string,
    id: string,
    snapshot: string,
    ref: string,
    maxBytes: number = DOWNLOAD_LIMITS.bytes,
  ) {
    const dir = this.options.downloadsDir;
    if (!dir) fail('DOWNLOADS_DISABLED');
    if (!REF.test(ref)) fail('INVALID_BROWSER_TARGET');
    const limit = Math.min(Math.max(1, Number(maxBytes) || 0), DOWNLOAD_LIMITS.bytes);
    const tab = this.tab(owner, id);
    return this.locked(tab, async () => {
      await this.guardVault(tab);
      if (this.downloading) fail('BROWSER_BUSY');
      this.downloading = true;
      const before = tab.page.url();
      let download: Download | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const baseline = await folderBytes(dir!);
        const started = new Promise<Download | undefined>((resolve) => {
          tab.onDownload = resolve;
          timer = setTimeout(() => resolve(undefined), DOWNLOAD_LIMITS.startMs);
        });
        const clicked = await this.script<{ error?: string }>(tab, clickScript(snapshot, ref));
        if (typeof clicked?.error === 'string') fail(clicked.error);
        download = await started;
        clearTimeout(timer);
        if (!download) fail('BROWSER_NO_DOWNLOAD');
        const deadline = this.now() + DOWNLOAD_LIMITS.doneMs;
        let finished = false;
        const done = download!.path().then(
          (path) => ((finished = true), path),
          () => ((finished = true), null),
        );
        while (!finished) {
          if ((await folderBytes(dir!)) - baseline > limit) {
            await download!.cancel().catch(() => {});
            fail('DOWNLOAD_TOO_LARGE');
          }
          if (this.now() > deadline) {
            await download!.cancel().catch(() => {});
            fail('DOWNLOAD_TIMEOUT');
          }
          await Promise.race([done, new Promise((wait) => setTimeout(wait, 200))]);
        }
        const path = await done;
        if (!path || (await download!.failure())) fail('DOWNLOAD_FAILED');
        const size = (await stat(path!)).size;
        if (!size) fail('DOWNLOAD_FAILED');
        if (size > limit) fail('DOWNLOAD_TOO_LARGE');
        const bytes = await readFile(path!);
        return {
          performed: true,
          action: 'download',
          name: safeName(download!.suggestedFilename()),
          bytes: size,
          data: bytes.toString('base64'),
          readAgain: true,
        };
      } finally {
        clearTimeout(timer);
        tab.onDownload = undefined;
        this.downloading = false;
        await download?.delete().catch(() => {});
        await this.backOnSite(tab, before);
      }
    });
  }

  /** After a download the tab must still be on its own site; a file link that was a page elsewhere is undone. */
  private async backOnSite(tab: Tab, before: string) {
    if (tab.page.isClosed()) return;
    await tab.page.waitForLoadState('domcontentloaded', { timeout: 3_000 }).catch(() => {});
    if (new URL(tab.page.url()).origin === tab.origin) return;
    await tab.page.goto(before, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }).catch(() => {});
    if (new URL(tab.page.url()).origin !== tab.origin) await tab.page.close().catch(() => {});
  }

  private secure(url: URL) {
    return url.protocol === 'https:' || (this.options.allowHttpVault === true && url.protocol === 'http:');
  }

  /** The tab's page for a Vault step: still on its own https site and not in use. */
  vaultTarget(owner: string, id: string) {
    const tab = this.tab(owner, id);
    const url = new URL(tab.page.url());
    if (!this.secure(url) || url.origin !== tab.origin || tab.busy) fail('VAULT_ORIGIN_CHANGED');
    return { origin: url.origin, url: url.href, generation: tab.generation };
  }

  /** Checks the page has one sign-in form (or one code box) before anyone is asked for a secret. */
  async vaultForm(
    owner: string,
    id: string,
    kind: 'login' | 'code',
  ): Promise<VaultTarget & { fields: unknown }> {
    const target = this.vaultTarget(owner, id);
    const tab = this.tab(owner, id);
    return this.locked(tab, async () => {
      await this.settle(tab);
      const form = await this.script<{ fingerprint: string; fields: unknown } | null>(
        tab,
        kind === 'login' ? loginFormScript : codeFormScript,
      );
      if (!form) fail('VAULT_FORM_UNSUPPORTED');
      if (tab.generation !== target.generation) fail('VAULT_ORIGIN_CHANGED');
      return { ...target, ...form! };
    });
  }

  /** Runs a Vault function in a fresh isolated world with its secrets as arguments, never as script text. */
  private async vaultCall<T>(tab: Tab, expected: VaultTarget, declaration: string, args: unknown[]) {
    const url = new URL(tab.page.url());
    if (
      !this.secure(url) ||
      url.origin !== tab.origin ||
      url.href !== expected.url ||
      url.origin !== expected.origin ||
      tab.generation !== expected.generation
    )
      fail('VAULT_ORIGIN_CHANGED');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const { frameTree } = await tab.cdp.send('Page.getFrameTree');
      const world = await tab.cdp.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: 'step-vault',
        grantUniveralAccess: false,
      });
      if (tab.generation !== expected.generation) fail('VAULT_ORIGIN_CHANGED');
      const reply = await Promise.race([
        tab.cdp.send('Runtime.callFunctionOn', {
          executionContextId: world.executionContextId,
          functionDeclaration: declaration,
          arguments: args.map((value) => ({ value })),
          returnByValue: true,
          awaitPromise: true,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('VAULT_OUTCOME_UNKNOWN')), SCRIPT_TIMEOUT_MS);
        }),
      ]);
      if (reply.exceptionDetails || !reply.result?.value) fail('VAULT_OUTCOME_UNKNOWN');
      return reply.result.value as T;
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      throw new Error(code === 'VAULT_ORIGIN_CHANGED' ? code : 'VAULT_OUTCOME_UNKNOWN');
    } finally {
      clearTimeout(timer);
    }
  }

  /** Types a saved sign-in into the checked form and, when asked, presses its sign-in button. */
  async vaultFill(
    owner: string,
    id: string,
    expected: VaultTarget,
    secret: { username: string; password: string },
    submit: boolean,
  ) {
    if (typeof secret?.username !== 'string' || typeof secret.password !== 'string') fail('INVALID_INPUT');
    const tab = this.tab(owner, id);
    return this.locked(tab, async () => {
      tab.vaultSensitive = true;
      const before = tab.generation;
      const value = await this.vaultCall<{ status: string; filledFields: string[]; submitted?: boolean }>(
        tab,
        expected,
        loginFillFunction,
        [secret.username, secret.password, expected, submit],
      );
      if (
        !['filled', 'partial', 'changed'].includes(value.status) ||
        !Array.isArray(value.filledFields) ||
        value.filledFields.some((f) => !['username', 'password'].includes(f))
      )
        fail('VAULT_OUTCOME_UNKNOWN');
      if (!submit || value.submitted !== true)
        return {
          status: value.status,
          filledFields: value.filledFields,
          ...(submit ? { submitted: false } : {}),
        };
      // Signing in loads the next page; wait for it so the AI's next read sees that page, not this form.
      const deadline = this.now() + 15_000;
      while (tab.generation === before && this.now() < deadline && !tab.page.isClosed())
        await new Promise((done) => setTimeout(done, 250));
      let moved = tab.generation !== before;
      await tab.page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
      if (!moved && !tab.page.isClosed())
        moved = await this.script<boolean>(tab, passwordsClearScript).catch(() => false);
      if (moved) tab.vaultSensitive = false;
      return { status: value.status, filledFields: value.filledFields, submitted: true, navigated: moved };
    });
  }

  /** Types a one-time code into the checked box(es). */
  async vaultCode(owner: string, id: string, expected: VaultTarget, code: string) {
    if (typeof code !== 'string' || !/^[0-9A-Za-z]{4,10}$/.test(code)) fail('INVALID_INPUT');
    const tab = this.tab(owner, id);
    return this.locked(tab, async () => {
      const value = await this.vaultCall<{ status: string }>(tab, expected, codeFillFunction, [
        expected,
        code,
      ]);
      if (!['filled', 'changed'].includes(value.status)) fail('VAULT_OUTCOME_UNKNOWN');
      return { status: value.status, filledFields: value.status === 'filled' ? ['code'] : [] };
    });
  }

  async screenshot(owner: string, id: string) {
    const tab = this.tab(owner, id);
    return tab.page.screenshot({ type: 'jpeg', quality: 60, timeout: 5_000 });
  }

  /** The employee's own click, typing or key on the page (taking over to sign in); never from the AI. */
  async input(owner: string, id: string, event: TakeoverInput) {
    const tab = this.tab(owner, id);
    if (tab.busy) fail('BROWSER_BUSY');
    const page = tab.page;
    if (event.type === 'click') {
      const x = Number(event.x),
        y = Number(event.y);
      if (!(x >= 0 && x <= VIEWPORT.width && y >= 0 && y <= VIEWPORT.height)) fail('INVALID_INPUT');
      await page.mouse.click(x, y);
    } else if (event.type === 'text') {
      if (typeof event.text !== 'string' || !event.text || event.text.length > 500) fail('INVALID_INPUT');
      await page.keyboard.insertText(event.text);
    } else if (event.type === 'key') {
      if (!TAKEOVER_KEYS.has(event.key)) fail('INVALID_INPUT');
      await page.keyboard.press(event.key);
    } else if (event.type === 'scroll') {
      const dy = Number(event.dy);
      if (!Number.isFinite(dy)) fail('INVALID_INPUT');
      await page.mouse.wheel(0, Math.max(-2000, Math.min(2000, dy)));
    } else fail('INVALID_INPUT');
    return { done: true };
  }

  async close(owner: string, id: string) {
    const tab = this.tab(owner, id);
    await tab.page.close().catch(() => {});
    const state = this.owners.get(owner);
    if (state && !state.tabs.size) await this.closeOwner(owner);
    return { closed: true };
  }

  async closeOwner(owner: string) {
    const state = this.owners.get(owner);
    if (!state) return;
    this.owners.delete(owner);
    await state.context.close().catch(() => {});
  }

  /** Closes tabs nobody used for a while, and conversations left without a tab. */
  async sweep() {
    const cutoff = this.now() - this.idleMs;
    for (const [owner, state] of [...this.owners]) {
      for (const tab of [...state.tabs.values()])
        if (tab.page.isClosed() || (!tab.busy && tab.usedAt < cutoff)) {
          state.tabs.delete(tab.id);
          await tab.page.close().catch(() => {});
        }
      if (!state.tabs.size) await this.closeOwner(owner);
    }
  }

  async closeAll() {
    if (this.sweeper) clearInterval(this.sweeper);
    await Promise.all([...this.owners.keys()].map((o) => this.closeOwner(o)));
  }
}
