// Every connection the sidecar's Chromium makes goes through this proxy (--proxy-server, with loopback no longer
// bypassed). The proxy resolves each host once, refuses private addresses and the organization's intranet
// (web-scope.ts), and connects to that same address. So a page cannot reach the host or the intranet through a
// WebSocket, a worker or a DNS answer that changes after the check (DNS rebinding), which page.route alone misses.
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { publicAddress, type Resolve } from '../../../harness/desktop/electron/web-fetch.ts';
import type { webScope } from '../web-scope.ts';

const PORTS = new Set([80, 443]);

export type EgressProxyOptions = {
  scope: ReturnType<typeof webScope>;
  /** DNS seam for tests; the scope's resolver (system DNS, intranet ranges refused) by default. */
  resolve?: Resolve;
};

function splitHostPort(authority: string) {
  const match = /^\[([^\]]+)\]:(\d+)$/.exec(authority) ?? /^([^:]+):(\d+)$/.exec(authority);
  if (!match) throw new Error('INVALID_URL');
  return { host: match[1].toLowerCase(), port: Number(match[2]) };
}

export function createEgressProxy(options: EgressProxyOptions) {
  const resolve = options.resolve ?? options.scope.resolve;
  let blocked = 0;

  /** One checked address to connect to: public, outside the intranet, and the one that was checked. */
  const destination = async (host: string, port: number) => {
    if (!PORTS.has(port)) throw new Error('WEB_ADDRESS_BLOCKED');
    options.scope.assertUrl(`http://${isIP(host) === 6 ? `[${host}]` : host}/`);
    const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host);
    if (!addresses.length) throw new Error('WEB_ADDRESS_BLOCKED');
    for (const a of addresses) {
      if (!publicAddress(a.address) || !options.scope.addressAllowed(host, a.address))
        throw new Error('WEB_ADDRESS_BLOCKED');
    }
    return addresses[0].address;
  };

  const refuse = (socket: Duplex) => {
    blocked++;
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  };

  const server: Server = createServer(async (req: IncomingMessage, res) => {
    // Plain http:// requests arrive in absolute form.
    let target: URL;
    try {
      target = new URL(req.url || '');
      if (target.protocol !== 'http:') throw new Error('INVALID_URL');
    } catch {
      res.writeHead(400).end();
      return;
    }
    try {
      const address = await destination(target.hostname.replace(/^\[|\]$/g, ''), Number(target.port || 80));
      const headers = { ...req.headers };
      delete headers['proxy-connection'];
      delete headers['proxy-authorization'];
      const upstream = httpRequest(
        {
          host: address,
          port: Number(target.port || 80),
          method: req.method,
          path: target.pathname + target.search,
          headers,
          setHost: false,
        },
        (answer) => {
          res.writeHead(answer.statusCode || 502, answer.headers);
          answer.pipe(res);
        },
      );
      upstream.on('error', () => res.destroy());
      req.pipe(upstream);
    } catch {
      blocked++;
      res.writeHead(403).end();
    }
  });

  // https:// and ws(s):// arrive as CONNECT tunnels.
  server.on('connect', async (req: IncomingMessage, client: Socket, head: Buffer) => {
    client.on('error', () => {});
    let upstream: Socket | undefined;
    try {
      const { host, port } = splitHostPort(req.url || '');
      const address = await destination(host, port);
      upstream = connect({ host: address, port });
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream!.write(head);
        upstream!.pipe(client);
        client.pipe(upstream!);
      });
      upstream.on('error', () => client.destroy());
      client.on('close', () => upstream?.destroy());
    } catch {
      upstream?.destroy();
      refuse(client);
    }
  });

  return {
    server,
    /** Connections refused so far (health check, tests). */
    blocked: () => blocked,
    listen: () =>
      new Promise<string>((done) =>
        server.listen(0, '127.0.0.1', () => {
          const { port } = server.address() as { port: number };
          done(`http://127.0.0.1:${port}`);
        }),
      ),
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}
