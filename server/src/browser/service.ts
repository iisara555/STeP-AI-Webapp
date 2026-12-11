// Isolated public-web headless Chromium rendering sidecar (reads public URLs only; never accesses loopback,
// private networks, metadata endpoints, the organization's intranet (web-scope.ts), local files, or user
// credentials/cookies). Chromium's every connection goes through egress-proxy.ts, which checks the address it
// actually connects to; page.route below is a first, earlier refusal.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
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
const MAX_WAIT_MS = 3_000;
const NAV_TIMEOUT_MS = 15_000;
const MAX_CONCURRENT = 2;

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
};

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
    const pending = proxyUrl
      .then((server) =>
        chromium.launch({
          headless: true,
          ...(executablePath ? { executablePath } : {}),
          proxy: { server, bypass: '<-loopback>' },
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

  const json = (res: ServerResponse, status: number, body: unknown) => {
    const raw = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(raw);
  };

  const readJson = (req: IncomingMessage) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      req.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_BODY) reject(new Error('INVALID_INPUT'));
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
        json(res, 200, { ok: true, engine: 'chromium', active, blocked: proxy.blocked() });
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
      json(res, 404, { error: 'NOT_FOUND' });
    } catch (error: any) {
      const code = String(error?.message || 'BROWSER_FAILED');
      const status =
        code === 'WEB_ADDRESS_BLOCKED'
          ? 403
          : code === 'INVALID_URL' || code === 'INVALID_INPUT'
            ? 400
            : code === 'BROWSER_BUSY'
              ? 429
              : 502;
      json(res, status, { error: code });
    }
  });

  const close = async () => {
    await new Promise<void>((done) => server.close(() => done()));
    if (sharedBrowser) {
      const b = await sharedBrowser.catch(() => undefined);
      await b?.close().catch(() => {});
      sharedBrowser = undefined;
    }
    if (proxyUrl) await proxy.close();
  };

  return { server, close };
}
