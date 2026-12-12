// One synthetic browser: its own cookie, its own keep-alive connections (six, like a browser per host), the
// headers the web app sends, and a server-sent-events reader that resumes with Last-Event-ID.
import { Agent, request, type IncomingMessage } from 'node:http';

export type Timing = { name: string; ms: number; status: number; code?: string; at: number };

export class LoadClient {
  private cookie = '';
  /** GETs sent again after a kept-alive connection closed under them, as browsers do (Node docs: reusedSocket). */
  resent = 0;
  readonly agent = new Agent({ keepAlive: true, maxSockets: 6 });

  constructor(
    readonly baseUrl: string,
    readonly origin: string,
    private readonly record: (timing: Timing) => void,
  ) {}

  get signedIn() {
    return Boolean(this.cookie);
  }

  /** The cookie as sent now; `restore` puts an old one back to replay a signed-out or expired session. */
  get session() {
    return this.cookie;
  }

  restore(cookie: string) {
    this.cookie = cookie;
  }

  /** One API call, timed under `name` (the route, not the URL, so ids do not split the statistics). */
  async call<T = any>(
    name: string,
    method: string,
    path: string,
    body?: unknown,
    options: { raw?: Buffer; timeoutMs?: number; expect?: string[] } = {},
  ): Promise<{ status: number; body: T; code?: string }> {
    const started = performance.now();
    const payload = options.raw ?? (body === undefined ? undefined : Buffer.from(JSON.stringify(body)));
    try {
      const send = (fresh = false) =>
        new Promise<{
          status: number;
          data: Buffer;
          headers: IncomingMessage['headers'];
        }>((done, fail) => {
          const req = request(
            this.baseUrl + path,
            {
              method,
              agent: fresh ? false : this.agent,
              timeout: options.timeoutMs ?? 30_000,
              headers: {
                origin: this.origin,
                'x-step-request': '1',
                ...(this.cookie ? { cookie: this.cookie } : {}),
                ...(payload
                  ? {
                      'content-type': options.raw ? 'application/octet-stream' : 'application/json',
                      'content-length': String(payload.length),
                    }
                  : {}),
              },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (chunk: Buffer) => chunks.push(chunk));
              res.on('end', () =>
                done({ status: res.statusCode ?? 0, data: Buffer.concat(chunks), headers: res.headers }),
              );
              res.on('error', fail);
            },
          );
          req.on('timeout', () =>
            req.destroy(Object.assign(new Error('timeout'), { code: 'CLIENT_TIMEOUT' })),
          );
          req.on('error', (error: NodeJS.ErrnoException) =>
            fail(Object.assign(error, { reused: req.reusedSocket })),
          );
          req.end(payload);
        });
      // The Gateway closes connections idle for 5 s; a GET that picked one up as it closed is sent again on a new
      // connection, as browsers do. Not from the pool: under full CPU the next pooled socket can be just as stale.
      const response = await send().catch((error: NodeJS.ErrnoException & { reused?: boolean }) => {
        if (method !== 'GET' || !error.reused || error.code !== 'ECONNRESET') throw error;
        this.resent++;
        return send(true);
      });
      const setCookie = response.headers['set-cookie']?.find((c) => c.startsWith('step_session='));
      if (setCookie) {
        const value = setCookie.split(';')[0]!;
        this.cookie = value === 'step_session=' ? '' : value;
      }
      let parsed: any = response.data;
      const type = String(response.headers['content-type'] ?? '');
      if (type.includes('application/json')) {
        try {
          parsed = JSON.parse(response.data.toString('utf8'));
        } catch {
          parsed = {};
        }
      }
      const code =
        response.status >= 400
          ? typeof parsed?.code === 'string'
            ? parsed.code
            : `HTTP_${response.status}`
          : undefined;
      this.record({
        name,
        ms: performance.now() - started,
        status: response.status,
        at: Date.now(),
        ...(code && !options.expect?.includes(code) ? { code } : {}),
      });
      return { status: response.status, body: parsed as T, ...(code ? { code } : {}) };
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'CLIENT_ERROR';
      this.record({ name, ms: performance.now() - started, status: 0, code, at: Date.now() });
      return { status: 0, body: {} as T, code };
    }
  }

  /**
   * Follows a Workspace's event stream from `after`. Calls `onEvent` for each event; resolves when `until` says so,
   * the server closes, `abort` fires, or `timeoutMs` passes. Returns the last event id seen.
   */
  stream(
    workspaceId: string,
    after: number,
    onEvent: (event: { id: number; type: string; data: any }) => boolean | void,
    options: { timeoutMs: number; abort?: AbortSignal },
  ): Promise<{ lastId: number; status: number; ended: 'done' | 'closed' | 'timeout' | 'aborted' | 'error' }> {
    return new Promise((done) => {
      let lastId = after;
      let settled = false;
      const finish = (ended: 'done' | 'closed' | 'timeout' | 'aborted' | 'error', status = 200) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.destroy();
        done({ lastId, status, ended });
      };
      const req = request(this.baseUrl + `/api/workspaces/${workspaceId}/events`, {
        method: 'GET',
        // Streams get their own connection, as a browser's EventSource-like fetch does.
        agent: false,
        headers: {
          origin: this.origin,
          'last-event-id': String(after),
          ...(this.cookie ? { cookie: this.cookie } : {}),
        },
      });
      const timer = setTimeout(() => finish('timeout'), options.timeoutMs);
      options.abort?.addEventListener('abort', () => finish('aborted'), { once: true });
      req.on('response', (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          finish('error', res.statusCode ?? 0);
          return;
        }
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          let end: number;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const field = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(block)?.[1];
            const type = field('event');
            if (!type) continue;
            lastId = Number(field('id')) || lastId;
            let data: any = {};
            try {
              data = JSON.parse(field('data') || '{}');
            } catch {
              // A broken event is counted by the caller as missing text.
            }
            if (onEvent({ id: lastId, type, data }) === true) {
              finish('done');
              return;
            }
          }
        });
        res.on('end', () => finish('closed'));
        res.on('error', () => finish('error'));
      });
      req.on('error', () => finish('error', 0));
      req.end();
    });
  }

  close() {
    this.agent.destroy();
  }
}
