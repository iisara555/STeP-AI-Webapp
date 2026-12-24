// Isolated public-web headless Chromium rendering sidecar (reads public URLs only; never accesses loopback,
// private networks, metadata endpoints, the organization's intranet (web-scope.ts), local files, or user
// credentials/cookies). Chromium's every connection goes through egress-proxy.ts, which checks the address it
// actually connects to; page.route below is a first, earlier refusal.
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { extractWeb } from '../../../harness/desktop/electron/web-extract.ts';
import {
  privateHostName,
  publicUrl,
  resolvePublic,
  type Resolve,
} from '../../../harness/desktop/electron/web-fetch.ts';
import { webScope, webScopeFromEnv } from '../web-scope.ts';
import { createEgressProxy } from './egress-proxy.ts';
import {
  BrowserSessions,
  UPLOAD_LIMITS,
  type TakeoverInput,
  type UploadFile,
  type VaultTarget,
} from './sessions.ts';

export type BrowserRenderRequest = {
  url: string;
  clickText?: string;
  waitMs?: number;
};

export type BrowserRenderResult = ReturnType<typeof extractWeb> & {
  renderedBy: 'chromium';
  description?: string;
};

export function smartExtractWeb(html: string, url: string) {
  const mainOnly = extractWeb(html, url);
  if (mainOnly.text.length >= 500 && mainOnly.links.length >= 3) return mainOnly;
  const full = extractWeb(html, url, { preserveDocumentContent: true });
  return full.text.length > mainOnly.text.length ? full : mainOnly;
}

const MAX_BODY = 16_384;
const MAX_SESSION_BODY = 65_536;
/** An upload's files travel as base64 in the request (20 MB of files is about 27 MB). */
const MAX_UPLOAD_BODY = Math.ceil((UPLOAD_LIMITS.bytes * 4) / 3) + 65_536;
const MAX_WAIT_MS = 3_000;
const NAV_TIMEOUT_MS = 15_000;
const MAX_CONCURRENT = 2;
/** A printed document's HTML carries its Thai fonts as data: URLs (about 1.5 MB); nothing else may be fetched. */
const MAX_PDF_BODY = 8_000_000;
const MAX_PDF_TEMPLATE = 400_000;
/** Desktop's printToPDF margins (harness/desktop/electron/export.ts PDF_MARGINS), in inches. */
const PDF_MARGINS = { top: 2.5 / 2.54, bottom: 2 / 2.54, left: 3 / 2.54, right: 2 / 2.54 };

export type PdfPrintRequest = {
  html: string;
  settings?: { displayHeaderFooter: boolean; headerTemplate: string; footerTemplate: string };
};

export type BrowserServerOptions = {
  /** Test seam replacing Playwright Chromium navigation. */
  renderPage?: (req: BrowserRenderRequest, signal: AbortSignal) => Promise<BrowserRenderResult>;
  chromiumPath?: string;
  /** Hosts Chromium may reach; STEP_WEB_* env by default (web-scope.ts). */
  scope?: ReturnType<typeof webScope>;
  /** DNS seam for tests. */
  resolve?: Resolve;
  /** Optional shared bearer token required on POST /render (SEC-002). */
  authToken?: string;
  /**
   * The Gateway's own token for task browsers (/session/*): clicking, filling, the employee's take-over. Without it
   * those routes do not exist. Never the render token, which Workspace runtimes hold.
   */
  actionToken?: string;
  /** Test seam: the task browsers, instead of ones on this sidecar's Chromium. */
  sessions?: BrowserSessions;
  /** Test seam replacing Chromium printing for /pdf. */
  printPdf?: (req: PdfPrintRequest, signal: AbortSignal) => Promise<Uint8Array>;
};

/** The page settings of a /pdf request, or undefined; anything malformed is refused, not repaired. */
export function pdfRequest(body: Record<string, unknown>): PdfPrintRequest {
  if (typeof body.html !== 'string' || !body.html.trim() || body.html.includes('\0'))
    throw new Error('INVALID_INPUT');
  const settings = body.settings as Record<string, unknown> | undefined;
  if (settings === undefined) return { html: body.html };
  if (
    !settings ||
    typeof settings !== 'object' ||
    typeof settings.displayHeaderFooter !== 'boolean' ||
    typeof settings.headerTemplate !== 'string' ||
    typeof settings.footerTemplate !== 'string' ||
    settings.headerTemplate.length > MAX_PDF_TEMPLATE ||
    settings.footerTemplate.length > MAX_PDF_TEMPLATE
  )
    throw new Error('INVALID_INPUT');
  return {
    html: body.html,
    settings: {
      displayHeaderFooter: settings.displayHeaderFooter,
      headerTemplate: settings.headerTemplate,
      footerTemplate: settings.footerTemplate,
    },
  };
}

/** The page a Vault step checked, as the Gateway hands it back. */
function vaultExpected(value: unknown): VaultTarget {
  const v = (value ?? {}) as Record<string, unknown>;
  if (
    typeof v.origin !== 'string' ||
    typeof v.url !== 'string' ||
    typeof v.fingerprint !== 'string' ||
    !Number.isInteger(v.generation)
  )
    throw new Error('INVALID_INPUT');
  return { origin: v.origin, url: v.url, generation: v.generation as number, fingerprint: v.fingerprint };
}

function matchesBearer(header: string | undefined, expected: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const given = header.slice('Bearer '.length).trim();
  if (!given) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function createBrowserServer(options: BrowserServerOptions = {}) {
  let sharedBrowser: Promise<Browser> | undefined;
  let active = 0;
  const scope = options.scope ?? webScope(webScopeFromEnv(), options.resolve);
  const proxy = createEgressProxy({ scope, ...(options.resolve ? { resolve: options.resolve } : {}) });
  let proxyUrl: Promise<string> | undefined;
  let downloadsDir: string | undefined;

  const assertPublicDestination = async (rawUrl: string) => {
    let pre: URL;
    try {
      pre = new URL(rawUrl);
    } catch {
      throw new Error('INVALID_URL');
    }
    if (privateHostName(pre.hostname)) throw new Error('WEB_ADDRESS_BLOCKED');
    const parsed = publicUrl(rawUrl);
    scope.assertUrl(parsed.href);
    await resolvePublic(parsed, options.resolve ?? scope.resolve);
    return parsed.href;
  };

  const getBrowser = async () => {
    if (sharedBrowser) {
      const existing = await sharedBrowser.catch(() => undefined);
      if (existing?.isConnected()) return existing;
      sharedBrowser = undefined;
    }
    const executablePath = options.chromiumPath || process.env.CHROMIUM_PATH || undefined;
    proxyUrl ??= proxy.listen();
    // Task browsers keep a download only when the AI asked for one (sessions.ts download); the folder is on /tmp.
    downloadsDir ??= options.actionToken ? mkdtempSync(join(tmpdir(), 'step-downloads-')) : undefined;
    const pending = proxyUrl
      .then((server) =>
        chromium.launch({
          headless: true,
          ...(executablePath ? { executablePath } : {}),
          proxy: { server, bypass: '<-loopback>' },
          ...(downloadsDir ? { downloadsPath: downloadsDir } : {}),
          // Chromium reads file names in the locale's encoding: without UTF-8 a Thai file name is not attached.
          env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' },
          args: [
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--disable-background-networking',
            // WebRTC may not open UDP around the proxy.
            '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
            '--webrtc-ip-handling-policy=disable_non_proxied_udp',
          ],
        }),
      )
      .then((browser) => {
        browser.once('disconnected', () => {
          if (sharedBrowser === pending) sharedBrowser = undefined;
        });
        return browser;
      })
      .catch((error) => {
        if (sharedBrowser === pending) sharedBrowser = undefined;
        throw error;
      });
    sharedBrowser = pending;
    return pending;
  };

  const defaultRender = async (
    req: BrowserRenderRequest,
    signal: AbortSignal,
  ): Promise<BrowserRenderResult> => {
    const startUrl = await assertPublicDestination(req.url);
    const browser = await getBrowser();
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (compatible; STeP-Desktop-Browser/1.0)',
      locale: 'th-TH',
      viewport: { width: 1280, height: 800 },
      javaScriptEnabled: true,
      acceptDownloads: false,
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(NAV_TIMEOUT_MS);
    try {
      await page.route('**/*', async (route) => {
        const reqUrl = route.request().url();
        if (reqUrl.startsWith('data:') || reqUrl === 'about:blank') {
          await route.continue();
          return;
        }
        try {
          await assertPublicDestination(reqUrl);
          await route.continue();
        } catch {
          await route.abort('blockedbyclient');
        }
      });
      if (signal.aborted) throw new Error('CANCELLED');
      await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      await page.waitForLoadState('networkidle', { timeout: 4_000 }).catch(() => {});
      const waitMs = Math.min(Math.max(Number(req.waitMs || 0), 0), MAX_WAIT_MS);
      if (waitMs > 0) await page.waitForTimeout(waitMs);
      if (typeof req.clickText === 'string' && req.clickText.trim()) {
        const needle = req.clickText.trim().slice(0, 120);
        // Links and plain buttons only: a button inside a form could submit it, and this browser only reads.
        const locator = page
          .locator('a[href], button:not([type="submit"]):not(form *)')
          .filter({ hasText: needle })
          .first();
        if ((await locator.count()) > 0) {
          await locator.click({ timeout: 4_000 }).catch(() => {});
          await page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
          await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
        }
      }
      const finalUrl = await assertPublicDestination(page.url());
      const html = await page.content();
      const extracted = smartExtractWeb(html, finalUrl);
      const description = await page
        .locator('meta[name="description"], meta[property="og:description"]')
        .first()
        .getAttribute('content')
        .catch(() => null);
      return {
        ...extracted,
        ...(description ? { description: description.slice(0, 500) } : {}),
        renderedBy: 'chromium',
      };
    } finally {
      await context.close().catch(() => {});
    }
  };

  const renderFn = options.renderPage ?? defaultRender;

  /**
   * Prints a document page as Desktop's export does (printToPDF, JavaScript off, A4, its margins). The page is the
   * Workspace's own exporter output; it still gets no network: every request but a data: URL is refused and the
   * context is offline, so a crafted page cannot reach the proxy, the intranet or loopback.
   */
  const defaultPrint = async (req: PdfPrintRequest, signal: AbortSignal) => {
    const browser = await getBrowser();
    const context = await browser.newContext({
      javaScriptEnabled: false,
      offline: true,
      acceptDownloads: false,
      serviceWorkers: 'block',
      locale: 'th-TH',
    });
    try {
      await context.route('**/*', async (route) => {
        const url = route.request().url();
        if (url.startsWith('data:') || url === 'about:blank') await route.continue();
        else await route.abort('blockedbyclient');
      });
      const page = await context.newPage();
      page.setDefaultTimeout(NAV_TIMEOUT_MS);
      if (signal.aborted) throw new Error('CANCELLED');
      await page.setContent(req.html, { waitUntil: 'load', timeout: NAV_TIMEOUT_MS });
      if (signal.aborted) throw new Error('CANCELLED');
      return await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        margin: {
          top: `${PDF_MARGINS.top}in`,
          bottom: `${PDF_MARGINS.bottom}in`,
          left: `${PDF_MARGINS.left}in`,
          right: `${PDF_MARGINS.right}in`,
        },
        ...(req.settings ?? {}),
      });
    } finally {
      await context.close().catch(() => {});
    }
  };
  const printFn = options.printPdf ?? defaultPrint;

  const json = (res: ServerResponse, status: number, body: unknown) => {
    const raw = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(raw);
  };

  const sessions =
    options.sessions ??
    (options.actionToken
      ? new BrowserSessions({
          browser: getBrowser,
          assertDestination: assertPublicDestination,
          get downloadsDir() {
            return downloadsDir;
          },
        })
      : undefined);

  const readJson = (req: IncomingMessage, limit = MAX_BODY) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      req.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > limit) reject(new Error('INVALID_INPUT'));
        else chunks.push(chunk);
      });
      req.on('error', reject);
      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            reject(new Error('INVALID_INPUT'));
          else resolve(parsed as Record<string, unknown>);
        } catch {
          reject(new Error('INVALID_INPUT'));
        }
      });
    });

  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') {
        json(res, 200, {
          ok: true,
          engine: 'chromium',
          active,
          blocked: proxy.blocked(),
          ...(sessions ? { tasks: sessions.active() } : {}),
        });
        return;
      }
      if (req.method === 'POST' && req.url?.startsWith('/session/') && sessions && options.actionToken) {
        if (!matchesBearer(req.headers.authorization, options.actionToken)) {
          json(res, 401, { error: 'UNAUTHENTICATED' });
          return;
        }
        const route = req.url.slice('/session/'.length);
        const body = await readJson(req, route === 'upload' ? MAX_UPLOAD_BODY : MAX_SESSION_BODY);
        const owner = typeof body.owner === 'string' ? body.owner : '';
        const tab = typeof body.tab === 'string' ? body.tab : '';
        const snapshot = typeof body.snapshot === 'string' ? body.snapshot : '';
        if (route === 'screenshot') {
          const image = await sessions.screenshot(owner, tab);
          res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' });
          res.end(image);
          return;
        }
        const result =
          route === 'tabs'
            ? { tabs: await sessions.tabsWithTitles(owner) }
            : route === 'existing'
              ? { tab: sessions.existing(owner, String(body.url || 'about:blank'))?.id ?? null }
              : route === 'open'
                ? await sessions.open(owner, String(body.url || ''))
                : route === 'read'
                  ? await sessions.read(owner, tab)
                  : route === 'describe'
                    ? await sessions.describe(
                        owner,
                        tab,
                        snapshot,
                        Array.isArray(body.refs) ? body.refs.map(String) : [],
                      )
                    : route === 'click'
                      ? await sessions.click(owner, tab, snapshot, String(body.ref || ''))
                      : route === 'fill'
                        ? await sessions.fill(
                            owner,
                            tab,
                            snapshot,
                            Array.isArray(body.fields)
                              ? body.fields.map((f: any) => ({ ref: String(f?.ref), value: f?.value }))
                              : [],
                          )
                        : route === 'upload'
                          ? await sessions.upload(
                              owner,
                              tab,
                              snapshot,
                              String(body.ref || ''),
                              Array.isArray(body.files) ? (body.files as UploadFile[]) : [],
                            )
                          : route === 'download'
                            ? await sessions.download(
                                owner,
                                tab,
                                snapshot,
                                String(body.ref || ''),
                                Number(body.maxBytes) || undefined,
                              )
                            : route === 'input'
                              ? await sessions.input(owner, tab, body.event as TakeoverInput)
                              : route === 'close'
                                ? await sessions.close(owner, tab)
                                : route === 'close-owner'
                                  ? (await sessions.closeOwner(owner), { closed: true })
                                  : route === 'vault-target'
                                    ? sessions.vaultTarget(owner, tab)
                                    : route === 'vault-form'
                                      ? await sessions.vaultForm(
                                          owner,
                                          tab,
                                          body.kind === 'code' ? 'code' : 'login',
                                        )
                                      : route === 'vault-fill'
                                        ? await sessions.vaultFill(
                                            owner,
                                            tab,
                                            vaultExpected(body.expected),
                                            {
                                              username: body.username as string,
                                              password: body.password as string,
                                            },
                                            body.submit === true,
                                          )
                                        : route === 'vault-code'
                                          ? await sessions.vaultCode(
                                              owner,
                                              tab,
                                              vaultExpected(body.expected),
                                              body.code as string,
                                            )
                                          : undefined;
        if (result === undefined) json(res, 404, { error: 'NOT_FOUND' });
        else json(res, 200, result);
        return;
      }
      if (req.method === 'POST' && req.url === '/render') {
        if (options.authToken && !matchesBearer(req.headers.authorization, options.authToken)) {
          json(res, 401, { error: 'UNAUTHENTICATED' });
          return;
        }
        if (active >= MAX_CONCURRENT) {
          json(res, 429, { error: 'BROWSER_BUSY' });
          return;
        }
        // Counted before any await, so two requests arriving together cannot both pass the limit.
        active++;
        try {
          const body = await readJson(req);
          if (typeof body.url !== 'string' || !body.url.trim()) {
            json(res, 400, { error: 'INVALID_URL' });
            return;
          }
          // Always enforce SSRF/private-IP blocking upfront, even if a test seam is injected.
          await assertPublicDestination(body.url.trim());
          const ctrl = new AbortController();
          res.on('close', () => ctrl.abort());
          const rendered = await renderFn(
            {
              url: body.url.trim(),
              ...(typeof body.clickText === 'string' ? { clickText: body.clickText } : {}),
              ...(typeof body.waitMs === 'number' ? { waitMs: body.waitMs } : {}),
            },
            ctrl.signal,
          );
          json(res, 200, rendered);
        } finally {
          active--;
        }
        return;
      }
      if (req.method === 'POST' && req.url === '/pdf') {
        if (options.authToken && !matchesBearer(req.headers.authorization, options.authToken)) {
          json(res, 401, { error: 'UNAUTHENTICATED' });
          return;
        }
        if (active >= MAX_CONCURRENT) {
          json(res, 429, { error: 'BROWSER_BUSY' });
          return;
        }
        active++;
        try {
          const request = pdfRequest(await readJson(req, MAX_PDF_BODY));
          const ctrl = new AbortController();
          res.on('close', () => ctrl.abort());
          const pdf = await printFn(request, ctrl.signal);
          res.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'no-store' });
          res.end(Buffer.from(pdf));
        } finally {
          active--;
        }
        return;
      }
      json(res, 404, { error: 'NOT_FOUND' });
    } catch (error: any) {
      const code = String(error?.message || 'BROWSER_FAILED');
      const status =
        code === 'WEB_ADDRESS_BLOCKED'
          ? 403
          : code === 'INVALID_URL' || code === 'INVALID_INPUT' || code === 'INVALID_BROWSER_TARGET'
            ? 400
            : code === 'BROWSER_BUSY' || code === 'TASK_LIMIT' || code === 'UPLOAD_LIMIT'
              ? 429
              : code === 'UPLOAD_TOO_LARGE' || code === 'DOWNLOAD_TOO_LARGE'
                ? 413
                : /^(BROWSER_(CLOSED|STALE_TARGET|NOT_EDITABLE|PAGE_CHANGED|ORIGIN_CHANGED|VAULT_SENSITIVE|USE_UPLOAD|NOT_UPLOAD|ONE_FILE_ONLY|OPTION_NOT_FOUND|NO_DOWNLOAD)|VAULT_(ORIGIN_CHANGED|FORM_UNSUPPORTED)|DOWNLOAD_(FAILED|TIMEOUT)|DOWNLOADS_DISABLED|UPLOAD_FAILED)$/.test(
                      code,
                    )
                  ? 409
                  : 502;
      json(res, status, { error: code });
    }
  });

  const close = async () => {
    await new Promise<void>((done) => server.close(() => done()));
    await sessions?.closeAll();
    if (sharedBrowser) {
      const b = await sharedBrowser.catch(() => undefined);
      await b?.close().catch(() => {});
      sharedBrowser = undefined;
    }
    if (proxyUrl) await proxy.close();
  };

  return { server, close };
}
