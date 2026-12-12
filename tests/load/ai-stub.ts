// An OpenAI-compatible streaming stub on loopback for load tests: no AI provider is called and no credit is spent.
// It streams like the organization's model (first token after a delay, then a steady rate) and can inject the
// failures the Webapp must survive: HTTP 429 and 5xx, a slow first token, and a stream cut part-way through.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export type StubFaults = {
  /** Share of calls answered with HTTP 429 (0–1). */
  rate429: number;
  /** Share of calls answered with HTTP 503 (0–1). */
  rate5xx: number;
  /** Share of calls whose stream is cut after a few tokens (0–1). */
  rateCut: number;
  /** Share of calls whose first token comes `slowSeconds` late (0–1). */
  rateSlow: number;
  slowSeconds: number;
};

export type StubOptions = {
  tokens: number;
  tokensPerSecond: number;
  firstTokenSeconds: number;
  faults: StubFaults;
};

export const NO_FAULTS: StubFaults = { rate429: 0, rate5xx: 0, rateCut: 0, rateSlow: 0, slowSeconds: 0 };

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function aiStub(initial: StubOptions) {
  let options = initial;
  let streaming = 0;
  let peak = 0;
  const counts = { calls: 0, ok: 0, r429: 0, r5xx: 0, cut: 0, slow: 0 };
  const server = createServer(async (req, res) => {
    for await (const _ of req);
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'load-test-stub', context_length: 128_000 }] }));
      return;
    }
    counts.calls++;
    const { faults } = options;
    const roll = Math.random();
    if (roll < faults.rate429) {
      counts.r429++;
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
      res.end('{"error":{"message":"rate limited (load-test stub)","code":429}}');
      return;
    }
    if (roll < faults.rate429 + faults.rate5xx) {
      counts.r5xx++;
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"unavailable (load-test stub)","code":503}}');
      return;
    }
    const cut = Math.random() < faults.rateCut;
    const slow = Math.random() < faults.rateSlow;
    streaming++;
    peak = Math.max(peak, streaming);
    try {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      await sleep(options.firstTokenSeconds * 1000 + (slow ? faults.slowSeconds * 1000 : 0));
      if (slow) counts.slow++;
      const gap = 1000 / Math.max(1, options.tokensPerSecond);
      const stopAt = cut ? Math.min(options.tokens, 5 + Math.floor(Math.random() * 20)) : options.tokens;
      for (let i = 0; i < stopAt && !res.destroyed; i++) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `คำ${i % 10} ` } }] })}\n\n`);
        await sleep(gap);
      }
      if (cut) {
        counts.cut++;
        res.destroy();
        return;
      }
      const final = process.env.STEP_LOAD_STUB_FINAL ?? 'both';
      const chunk: Record<string, unknown> = {
        choices: [{ delta: {}, ...(final === 'stop' || final === 'both' ? { finish_reason: 'stop' } : {}) }],
      };
      if (final === 'usage' || final === 'both')
        chunk.usage = { prompt_tokens: 1000, completion_tokens: options.tokens };
      if (final !== 'none') res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.end('data: [DONE]\n\n');
      counts.ok++;
    } finally {
      streaming--;
    }
  });
  return {
    server,
    listen: () =>
      new Promise<string>((done) =>
        server.listen(0, '127.0.0.1', () =>
          done(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`),
        ),
      ),
    set: (next: Partial<StubOptions>) => void (options = { ...options, ...next }),
    streaming: () => streaming,
    counts: () => ({ ...counts }),
    takePeak: () => {
      const value = peak;
      peak = streaming;
      return value;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}
