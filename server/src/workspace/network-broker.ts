// The Gateway's side of an isolated runtime network (docs/runtime-sandbox.md, A1). A runtime with
// STEP_RUNTIME_NETWORK=isolated has a network namespace of its own with only a loopback interface: it cannot reach the
// host's loopback services, the LAN, DNS or the internet. What it may reach comes through this broker, one per runtime:
//
// - one Unix socket per registered service (the AI gateway, the local model, the search front, the browser sidecar),
//   each a byte pipe to one fixed 127.0.0.1 port taken from the Gateway's own settings. The runtime names no address;
//   a socket it was not given does not exist inside its sandbox.
// - when public web reading is on, one socket that accepts only CONNECT to a public IP address on port 80 or 443
//   (fetchPublic's proxy path). Loopback, private, link-local, metadata, the organization's blocked ranges and every
//   other port are refused. No plain HTTP forwarding.
// - DNS answered by the Gateway over the runtime's private IPC channel (`dns` host call), with the same public-only and
//   organization scope checks as the runtime applied before. Only addresses it handed out (or public IP literals that
//   pass the scope) may be CONNECTed to afterwards.
//
// Nothing is forwarded by URL, no redirect is followed here and no credential is added or read: each upstream service
// keeps checking the short-lived, scoped token the runtime was granted at start (ADR 0001 §2). Closing the broker ends
// every connection at once, which is how a stopped or crashed runtime loses its network.
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { connect, createServer, isIP, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { publicAddress, type Resolve } from '../../../harness/desktop/electron/web-fetch.ts';
import { webScope, webScopeFromEnv, type WebScope } from '../web-scope.ts';

/** Where the broker folder appears inside the sandbox (read-only bind). */
export const BROKER_MOUNT = '/run/step-broker';
const SERVICE_ID = /^[a-z][a-z0-9-]{1,30}$/;
const EGRESS_ID = 'public-web';

export type BrokerService = { id: string; port: number };
export type RuntimeNetwork =
  { mode: 'host' } | { mode: 'isolated'; services: BrokerService[]; publicWeb: boolean; scope?: WebScope };

/** What the runtime is told (STEP_RUNTIME_BROKER): socket names and the loopback ports to answer on. */
export type BrokerManifest = {
  dir: string;
  services: BrokerService[];
  /** The in-sandbox port of the public web proxy, when public web reading is on. */
  egressPort?: number;
};

export type BrokerLimits = {
  /** Open sockets per runtime, both ends of every service pipe and tunnel together. */
  maxSockets: number;
  /** A service connection with no bytes either way for this long is closed (long AI steps stay well under it). */
  serviceIdleMs: number;
  /** Public web tunnels: at most this many at once, idle limit and whole-life limit. */
  maxTunnels: number;
  tunnelIdleMs: number;
  tunnelLifeMs: number;
  connectTimeoutMs: number;
  /** DNS lookups in flight at once, and how long an answer stays usable for CONNECT. */
  maxLookups: number;
  pinMs: number;
};
export const DEFAULT_BROKER_LIMITS: BrokerLimits = {
  maxSockets: 128,
  serviceIdleMs: 30 * 60_000,
  maxTunnels: 16,
  tunnelIdleMs: 120_000,
  tunnelLifeMs: 10 * 60_000,
  connectTimeoutMs: 15_000,
  maxLookups: 8,
  pinMs: 5 * 60_000,
};

/** The loopback port of an http://127.0.0.1:<port>/… setting, or an error naming the setting. */
function loopbackPort(name: string, value: string): number {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} ต้องเป็น http://127.0.0.1:<port> เมื่อ STEP_RUNTIME_NETWORK=isolated`);
  }
  const port = Number(url.port);
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    url.username ||
    url.password
  )
    throw new Error(`${name} ต้องเป็น http://127.0.0.1:<port> เมื่อ STEP_RUNTIME_NETWORK=isolated`);
  return port;
}

/**
 * STEP_RUNTIME_NETWORK (host | isolated, default host), STEP_RUNTIME_PUBLIC_WEB (on | off, default on) and
 * STEP_REQUIRE_RUNTIME_NETWORK (1 = refuse anything but isolated). Isolated needs a sandbox and every service the runtime calls on 127.0.0.1; anything else is refused at start, not guessed.
 */
export function runtimeNetworkConfig(
  env: Record<string, string | undefined>,
  sandbox: 'none' | 'bwrap' | 'systemd',
): RuntimeNetwork {
  const mode = (env.STEP_RUNTIME_NETWORK || 'host').trim();
  if (mode !== 'host' && mode !== 'isolated')
    throw new Error('STEP_RUNTIME_NETWORK ต้องเป็น host หรือ isolated');
  const required = env.STEP_REQUIRE_RUNTIME_NETWORK;
  if (required !== undefined && required !== '0' && required !== '1')
    throw new Error('STEP_REQUIRE_RUNTIME_NETWORK ต้องเป็น 0 หรือ 1');
  // Set before connecting anything sensitive (MIS): never start runtimes on the host network by mistake.
  if (required === '1' && mode !== 'isolated') throw new Error('ISOLATED_RUNTIME_NETWORK_REQUIRED');
  if (mode === 'host') return { mode };
  if (sandbox === 'none')
    throw new Error('STEP_RUNTIME_NETWORK=isolated ต้องใช้คู่กับ STEP_RUNTIME_SANDBOX=bwrap หรือ systemd');
  const publicWeb = (env.STEP_RUNTIME_PUBLIC_WEB || 'on').trim();
  if (publicWeb !== 'on' && publicWeb !== 'off')
    throw new Error('STEP_RUNTIME_PUBLIC_WEB ต้องเป็น on หรือ off');
  const services: BrokerService[] = [];
  const add = (id: string, name: string, required = false) => {
    const value = env[name]?.trim();
    if (!value) {
      if (required) throw new Error(`${name} ต้องตั้งไว้เมื่อ STEP_RUNTIME_NETWORK=isolated`);
      return;
    }
    const port = loopbackPort(name, value);
    // Two settings on one port share one socket: the runtime answers on that port once.
    if (!services.some((s) => s.port === port)) services.push({ id, port });
  };
  add('ai', 'STEP_AI_BASE_URL', true);
  add('local-ai', 'STEP_LOCAL_AI_BASE_URL');
  add('web-search', 'STEP_WEB_SEARCH_URL');
  add('browser', 'STEP_BROWSER_URL');
  return { mode, services, publicWeb: publicWeb === 'on', scope: webScopeFromEnv(env as NodeJS.ProcessEnv) };
}

export type DnsAnswer = { address: string; family: 4 | 6 }[];

export type RuntimeBroker = {
  /** Host folder to bind read-only at BROKER_MOUNT. */
  dir: string;
  manifest: BrokerManifest;
  /** The runtime's `dns` host call. Throws a code (WEB_ADDRESS_BLOCKED, DNS_FAILED, DNS_BUSY, INVALID_HOST). */
  lookup(params: unknown): Promise<DnsAnswer>;
  /** Open connections right now (tests and health). */
  open(): number;
  close(): Promise<void>;
};

export type BrokerOptions = {
  services: BrokerService[];
  publicWeb: boolean;
  scope?: WebScope;
  limits?: Partial<BrokerLimits>;
  /** Tests: the Gateway's resolver and how a public address is connected to (defaults: system DNS, net.connect). */
  resolve?: Resolve;
  connectPublic?: (address: string, port: number) => Socket;
};

const HOSTNAME =
  /^(?=.{1,253}$)([a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)(\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*\.?$/i;

/** Splits "1.2.3.4:443" or "[2001:db8::1]:443" (the CONNECT target fetchPublic sends); anything else is undefined. */
export function connectTarget(raw: string | undefined): { address: string; port: number } | undefined {
  const match = /^(?:\[([0-9a-f:.]+)\]|([0-9.]+)):([0-9]{1,5})$/i.exec(raw ?? '');
  if (!match) return undefined;
  const address = (match[1] ?? match[2])!.toLowerCase();
  const port = Number(match[3]);
  if (!isIP(address) || (isIP(address) === 6) !== Boolean(match[1])) return undefined;
  return { address, port };
}

/** Starts one runtime's broker. Close it when the runtime exits; a start failure leaves nothing behind. */
export async function startRuntimeBroker(options: BrokerOptions): Promise<RuntimeBroker> {
  const limits = { ...DEFAULT_BROKER_LIMITS, ...options.limits };
  for (const service of options.services)
    if (
      !SERVICE_ID.test(service.id) ||
      service.id === EGRESS_ID ||
      !(service.port >= 1 && service.port <= 65535)
    )
      throw new Error('BROKER_SERVICE_INVALID');
  const scope = webScope(options.scope ?? webScopeFromEnv({}), options.resolve);
  const dir = await mkdtemp(join(tmpdir(), 'step-broker-'));
  const servers: (Server | HttpServer)[] = [];
  const live = new Set<Duplex>();
  let tunnels = 0;
  let lookups = 0;
  let closed = false;
  /** Public addresses this runtime's own lookups returned, until when they may be connected to. */
  const pinned = new Map<string, number>();

  const track = (socket: Duplex) => {
    live.add(socket);
    socket.once('close', () => live.delete(socket));
  };
  const pipeBoth = (a: Socket, b: Socket, idleMs: number) => {
    for (const s of [a, b]) {
      s.setTimeout(idleMs, () => {
        a.destroy();
        b.destroy();
      });
      s.on('error', () => {
        a.destroy();
        b.destroy();
      });
      s.once('close', () => {
        a.destroy();
        b.destroy();
      });
    }
    a.pipe(b);
    b.pipe(a);
  };

  const listen = (server: Server | HttpServer, name: string) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(join(dir, name), () => {
        server.off('error', reject);
        resolve();
      });
    });

  try {
    for (const service of options.services) {
      const server = createServer((client) => {
        track(client);
        if (closed || live.size > limits.maxSockets) return void client.destroy();
        const upstream = connect({ host: '127.0.0.1', port: service.port });
        track(upstream);
        upstream.setTimeout(limits.connectTimeoutMs, () => upstream.destroy());
        upstream.once('connect', () => upstream.setTimeout(0));
        pipeBoth(client, upstream, limits.serviceIdleMs);
      });
      servers.push(server);
      await listen(server, `${service.id}.sock`);
    }
    if (options.publicWeb) {
      const proxy = createHttpServer((req, res) => {
        // Plain requests are never forwarded: the runtime tunnels to a public address it resolved here, or nothing.
        res.writeHead(405, { connection: 'close' }).end();
        req.resume();
      });
      proxy.on('connect', (req, client: Socket, head: Buffer) => {
        track(client);
        const refuse = (status: number) => {
          client.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
          client.destroySoon?.();
        };
        const target = connectTarget(req.url);
        const until = target ? pinned.get(target.address) : undefined;
        if (
          closed ||
          !target ||
          (target.port !== 443 && target.port !== 80) ||
          !publicAddress(target.address) ||
          // An address it looked up here recently, or a public IP literal the organization's scope allows.
          !(
            (until !== undefined && until > Date.now()) ||
            scope.addressAllowed(target.address, target.address)
          )
        )
          return refuse(403);
        if (tunnels >= limits.maxTunnels || live.size > limits.maxSockets) return refuse(429);
        tunnels++;
        const upstream = options.connectPublic
          ? options.connectPublic(target.address, target.port)
          : connect({ host: target.address, port: target.port });
        track(upstream);
        let released = false;
        const release = () => {
          if (!released) tunnels--;
          released = true;
        };
        upstream.once('close', release);
        client.once('close', release);
        const life = setTimeout(() => {
          upstream.destroy();
          client.destroy();
        }, limits.tunnelLifeMs).unref();
        upstream.once('close', () => clearTimeout(life));
        upstream.setTimeout(limits.connectTimeoutMs, () => upstream.destroy());
        upstream.once('error', () => refuse(502));
        upstream.once('connect', () => {
          upstream.setTimeout(0);
          upstream.removeAllListeners('error');
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length) upstream.write(head);
          pipeBoth(client, upstream, limits.tunnelIdleMs);
        });
      });
      proxy.headersTimeout = 10_000;
      proxy.requestTimeout = 15_000;
      proxy.maxHeadersCount = 32;
      servers.push(proxy);
      await listen(proxy, `${EGRESS_ID}.sock`);
    }
  } catch (error) {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(undefined)))));
    await rm(dir, { recursive: true, force: true });
    throw error;
  }

  const servicePorts = new Set(options.services.map((s) => s.port));
  // Any free port inside the sandbox will do; it only has to differ from the services' own ports.
  let egressPort = 3128;
  while (servicePorts.has(egressPort)) egressPort++;

  return {
    dir,
    manifest: {
      dir: BROKER_MOUNT,
      services: options.services.map(({ id, port }) => ({ id, port })),
      ...(options.publicWeb ? { egressPort } : {}),
    },
    open: () => live.size,
    async lookup(params) {
      const hostname = (params as { hostname?: unknown } | null)?.hostname;
      if (typeof hostname !== 'string' || isIP(hostname) || !HOSTNAME.test(hostname))
        throw Object.assign(new Error('INVALID_HOST'), { code: 'INVALID_HOST' });
      if (!options.publicWeb || closed)
        throw Object.assign(new Error('WEB_ADDRESS_BLOCKED'), { code: 'WEB_ADDRESS_BLOCKED' });
      if (lookups >= limits.maxLookups) throw Object.assign(new Error('DNS_BUSY'), { code: 'DNS_BUSY' });
      lookups++;
      try {
        const answer = await Promise.race([
          scope.resolve(hostname.toLowerCase()),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('DNS_FAILED')), 5_000).unref()),
        ]).catch((error: Error) => {
          throw Object.assign(new Error(error.message), {
            code: error.message === 'WEB_ADDRESS_BLOCKED' ? 'WEB_ADDRESS_BLOCKED' : 'DNS_FAILED',
          });
        });
        const addresses = answer
          .filter((a) => isIP(a.address))
          .slice(0, 16)
          .map((a) => ({
            address: a.address.toLowerCase(),
            family: (isIP(a.address) === 6 ? 6 : 4) as 4 | 6,
          }));
        // A name with any private answer is refused as a whole, as fetchPublic does: no partial answers.
        if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
          throw Object.assign(new Error('WEB_ADDRESS_BLOCKED'), { code: 'WEB_ADDRESS_BLOCKED' });
        const until = Date.now() + limits.pinMs;
        for (const a of addresses) pinned.set(a.address, until);
        // Bounded: expired answers go first, then the oldest (a Map keeps insertion order).
        if (pinned.size > 4096) for (const [k, t] of pinned) if (t <= Date.now()) pinned.delete(k);
        for (const k of pinned.keys()) {
          if (pinned.size <= 4096) break;
          pinned.delete(k);
        }
        return addresses;
      } finally {
        lookups--;
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const socket of live) socket.destroy();
      await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(undefined)))));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
