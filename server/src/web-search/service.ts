// Shared front for the organization's own SearXNG (deploy/web-search). Every Workspace runtime on this machine asks
// here, never SearXNG directly, so one cache and one pace protect the search engines SearXNG queries from being
// flooded (they block a machine that searches too fast). Binds to loopback only; the result is public data.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export type SearchResult = {
  title: string;
  url: string;
  snippet: string;
  domain: string;
  trusted: boolean;
};
export type SearchAnswer = { query: string; results: SearchResult[]; cached: boolean; at: string };

/** Counts only, never query text: what /stats reports and the daily log line says. */
export type SearchStats = {
  day: string;
  searches: number;
  cached: number;
  upstream: number;
  failed: number;
  busy: number;
  /** Per engine: answered with results, and blocked or timed out. */
  engines: Record<string, { ok: number; blocked: number }>;
};

export type SearchServiceOptions = {
  /** SearXNG on loopback, for example http://127.0.0.1:8888. */
  searxngUrl: string;
  /** Domains ranked first (suffix match): government, universities, the organization itself. */
  trusted?: string[];
  /** How long one query's results are reused. */
  cacheMs?: number;
  cacheEntries?: number;
  /** Minimum gap between two calls to SearXNG, and the most calls in one minute. */
  minGapMs?: number;
  perMinute?: number;
  /** A caller waits at most this long for its turn, then gets WEB_SEARCH_BUSY instead of queueing forever. */
  maxWaitMs?: number;
  /**
   * SearXNG engine names asked one at a time, in turn. The server shares the university's address, and a keyless
   * engine blocks an address that searches often; asking one engine per search spreads the load so each sees a
   * fraction of it. Empty: SearXNG's own enabled engines, all at once.
   */
  engines?: string[];
  /** How many engines one search tries before it reports WEB_SEARCH_UNAVAILABLE. */
  enginesPerSearch?: number;
  /** A blocked engine rests this long, doubling on each block in a row up to restMaxMs. */
  restMs?: number;
  restMaxMs?: number;
  log?: (line: string) => void;
  fetchJson?: (url: string, signal: AbortSignal) => Promise<any>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export const DEFAULT_TRUSTED = [
  'go.th',
  'ac.th',
  'or.th',
  'mi.th',
  'cmu.ac.th',
  'step.cmu.ac.th',
  'tmd.go.th',
  'bot.or.th',
  'ratchakitcha.soc.go.th',
];

const loopback = (url: URL) => ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);

export function trustedDomain(host: string, trusted: string[] = DEFAULT_TRUSTED) {
  const name = host.toLowerCase().replace(/^www\./, '');
  return trusted.some((suffix) => name === suffix || name.endsWith('.' + suffix));
}

/** One search query as sent upstream: trimmed, single spaces, bounded, no control characters. */
export function normalizeQuery(value: unknown) {
  const query = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!query || query.length > 300 || /[\u0000-\u001f\u007f]/.test(query))
    throw new Error('WEB_SEARCH_QUERY_LIMIT');
  return query;
}

const plain = (value: unknown, limit: number) =>
  String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\[\]\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);

/**
 * SearXNG's own order, with trusted domains moved to the front (their order kept). Only http(s) links, one per URL,
 * at most `limit`.
 */
export function rankResults(raw: any[], trusted: string[] = DEFAULT_TRUSTED, limit = 8): SearchResult[] {
  const seen = new Set<string>();
  const results: SearchResult[] = [];
  for (const item of Array.isArray(raw) ? raw.slice(0, 60) : []) {
    let url: URL;
    try {
      url = new URL(String(item?.url ?? ''));
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
    url.hash = '';
    if (seen.has(url.href)) continue;
    const title = plain(item?.title, 300);
    if (!title) continue;
    seen.add(url.href);
    results.push({
      title,
      url: url.href,
      snippet: plain(item?.content, 600),
      domain: url.hostname.replace(/^www\./, ''),
      trusted: trustedDomain(url.hostname, trusted),
    });
  }
  return [...results.filter((r) => r.trusted), ...results.filter((r) => !r.trusted)].slice(0, limit);
}

const THAI = /[\u0e00-\u0e7f]/;
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const emptyStats = (day: string): SearchStats => ({
  day,
  searches: 0,
  cached: 0,
  upstream: 0,
  failed: 0,
  busy: 0,
  engines: {},
});

export class SearchFront {
  private cache = new Map<string, { at: number; answer: SearchAnswer }>();
  private inflight = new Map<string, Promise<SearchAnswer>>();
  private calls: number[] = [];
  private queue: Promise<void> = Promise.resolve();
  private next = 0;
  private rest = new Map<string, { until: number; strikes: number }>();
  private today: SearchStats;
  private readonly o: Required<Omit<SearchServiceOptions, 'fetchJson'>> & {
    fetchJson: NonNullable<SearchServiceOptions['fetchJson']>;
  };

  constructor(options: SearchServiceOptions) {
    const upstream = new URL(options.searxngUrl);
    if (!loopback(upstream) || upstream.protocol !== 'http:')
      throw new Error('WEB_SEARCH_UPSTREAM_NOT_LOCAL');
    this.o = {
      trusted: DEFAULT_TRUSTED,
      cacheMs: 6 * 60 * 60 * 1000,
      cacheEntries: 500,
      minGapMs: 2000,
      perMinute: 20,
      maxWaitMs: 15_000,
      engines: [],
      enginesPerSearch: 3,
      restMs: 10 * 60 * 1000,
      restMaxMs: 6 * 60 * 60 * 1000,
      log: (line) => console.log(line),
      now: Date.now,
      sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
      fetchJson: async (url, signal) => {
        const response = await fetch(url, { signal, headers: { accept: 'application/json' } });
        if (!response.ok) throw new Error('WEB_SEARCH_UNAVAILABLE');
        return response.json();
      },
      ...options,
    };
    this.today = emptyStats(utcDay(this.o.now()));
  }

  /** Today's counts (UTC day) and which engines are resting. When the day changes, the old day goes to the log. */
  stats() {
    this.roll();
    const now = this.o.now();
    const resting = Object.fromEntries(
      [...this.rest]
        .filter(([, r]) => r.until > now)
        .map(([name, r]) => [name, Math.ceil((r.until - now) / 1000)]),
    );
    return { ...this.today, rotation: this.o.engines, resting };
  }

  private roll() {
    const day = utcDay(this.o.now());
    if (day === this.today.day) return;
    if (this.today.searches) this.o.log(`web search day ${JSON.stringify(this.today)}`);
    this.today = emptyStats(day);
  }

  private tally(engine: string, ok: boolean) {
    const row = (this.today.engines[engine] ??= { ok: 0, blocked: 0 });
    if (ok) row.ok++;
    else row.blocked++;
  }

  /** The engines to try for one search: the next ones in turn that are not resting. */
  private pick() {
    const names = this.o.engines;
    const now = this.o.now();
    const order = names.map((_, i) => names[(this.next + i) % names.length]);
    this.next = (this.next + 1) % Math.max(names.length, 1);
    const awake = order.filter((name) => (this.rest.get(name)?.until ?? 0) <= now);
    // Everything resting: try the one whose rest ends first rather than fail without asking.
    const chosen = awake.length
      ? awake
      : [...order].sort((a, b) => this.rest.get(a)!.until - this.rest.get(b)!.until).slice(0, 1);
    return chosen.slice(0, Math.max(1, this.o.enginesPerSearch));
  }

  private block(engine: string) {
    const strikes = (this.rest.get(engine)?.strikes ?? 0) + 1;
    const ms = Math.min(this.o.restMs * 2 ** (strikes - 1), this.o.restMaxMs);
    this.rest.set(engine, { until: this.o.now() + ms, strikes });
  }

  /** Waits for a free slot under both limits; refuses when the wait would be longer than maxWaitMs. */
  private turn() {
    const mine = this.queue.then(async () => {
      for (;;) {
        const now = this.o.now();
        this.calls = this.calls.filter((at) => now - at < 60_000);
        const last = this.calls.at(-1);
        const gap = last === undefined ? 0 : Math.max(0, last + this.o.minGapMs - now);
        const full = this.calls.length >= this.o.perMinute ? this.calls[0] + 60_000 - now : 0;
        const wait = Math.max(gap, full);
        if (wait <= 0) {
          this.calls.push(now);
          return;
        }
        if (wait > this.o.maxWaitMs) throw new Error('WEB_SEARCH_BUSY');
        await this.o.sleep(wait);
      }
    });
    this.queue = mine.catch(() => {});
    return mine;
  }

  private async upstream(query: string, signal: AbortSignal): Promise<SearchResult[]> {
    if (!this.o.engines.length) return this.ask(query, '', signal);
    for (const engine of this.pick()) {
      if (signal.aborted) throw new Error('CANCELLED');
      try {
        const results = await this.ask(query, engine, signal);
        this.tally(engine, true);
        this.rest.delete(engine);
        return results;
      } catch (error) {
        if ((error as Error)?.message !== 'WEB_SEARCH_UNAVAILABLE') throw error;
        this.tally(engine, false);
        this.block(engine);
      }
    }
    throw new Error('WEB_SEARCH_UNAVAILABLE');
  }

  /** One call to SearXNG, with one engine or SearXNG's own enabled set. */
  private async ask(query: string, engine: string, signal: AbortSignal) {
    try {
      await this.turn();
    } catch (error) {
      this.today.busy++;
      throw error;
    }
    this.today.upstream++;
    const url = new URL('/search', this.o.searxngUrl);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'json');
    url.searchParams.set('language', 'th');
    url.searchParams.set('safesearch', '1');
    if (engine) url.searchParams.set('engines', engine);
    let body: any;
    try {
      body = await this.o.fetchJson(url.href, AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error('WEB_SEARCH_UNAVAILABLE');
    }
    const results = rankResults(body?.results, this.o.trusted);
    // No results because the engine was blocked, suspended or timed out is a failure, not an empty web: the next
    // engine gets the question, and at the end the AI is told it could not check instead of "nothing found".
    if (!results.length && Array.isArray(body?.unresponsive_engines) && body.unresponsive_engines.length)
      throw new Error('WEB_SEARCH_UNAVAILABLE');
    return results;
  }

  async search(value: unknown, signal: AbortSignal = new AbortController().signal): Promise<SearchAnswer> {
    const query = normalizeQuery(value);
    const key = query.toLowerCase();
    this.roll();
    this.today.searches++;
    const hit = this.cache.get(key);
    if (hit && this.o.now() - hit.at < this.o.cacheMs) {
      this.today.cached++;
      return { ...hit.answer, cached: true };
    }
    const running = this.inflight.get(key);
    if (running) return running;
    const job = (async () => {
      let results = await this.upstream(query, signal).catch((error) => {
        this.today.failed++;
        throw error;
      });
      // A Thai question with no official page in the first results: ask once more within government sites only.
      // Other questions (a product, a foreign site) rarely have a go.th answer, and each call wears the engines out.
      if (!results.some((r) => r.trusted) && THAI.test(query) && !/\bsite:/i.test(query)) {
        const official = await this.upstream(query + ' site:go.th', signal).catch(() => []);
        const urls = new Set(results.map((r) => r.url));
        results = [...official.filter((r) => r.trusted && !urls.has(r.url)).slice(0, 3), ...results].slice(
          0,
          8,
        );
      }
      const answer: SearchAnswer = {
        query,
        results,
        cached: false,
        at: new Date(this.o.now()).toISOString(),
      };
      if (results.length) {
        this.cache.delete(key);
        this.cache.set(key, { at: this.o.now(), answer });
        while (this.cache.size > this.o.cacheEntries) this.cache.delete(this.cache.keys().next().value!);
      }
      return answer;
    })();
    this.inflight.set(key, job);
    try {
      return await job;
    } finally {
      this.inflight.delete(key);
    }
  }
}

const reply = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

function matchesBearer(header: string | undefined, expected: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const given = header.slice('Bearer '.length).trim();
  if (!given) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** GET /search?q=… and GET /healthz on loopback. Query text is never logged. */
export function searchServer(front: SearchFront, options: { authToken?: string } = {}): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method !== 'GET') return reply(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    if (url.pathname === '/healthz') return reply(res, 200, { ok: true });
    if (url.pathname !== '/search' && url.pathname !== '/stats')
      return reply(res, 404, { error: 'NOT_FOUND' });
    if (options.authToken && !matchesBearer(req.headers.authorization, options.authToken)) {
      return reply(res, 401, { error: 'UNAUTHENTICATED' });
    }
    if (url.pathname === '/stats') return reply(res, 200, front.stats());
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      reply(res, 200, await front.search(url.searchParams.get('q'), controller.signal));
    } catch (error) {
      const code =
        error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'WEB_SEARCH_UNAVAILABLE';
      reply(res, code === 'WEB_SEARCH_QUERY_LIMIT' ? 400 : code === 'WEB_SEARCH_BUSY' ? 429 : 502, {
        error: code,
      });
    }
  });
}
