// The runtime's side of an isolated network (network-broker.ts). Inside its own network namespace the runtime answers
// on the same 127.0.0.1 ports the Gateway's services use, and pipes each connection to that service's broker socket,
// so the engine and tools keep calling the addresses they were given. Public web pages go through fetchPublic's proxy
// path (policy.network.proxyUrl), and DNS goes to the Gateway over the private IPC channel.
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import { connect, createServer, isIP, type Server } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';

const Manifest = z.object({
  dir: z.string().regex(/^\/[A-Za-z0-9/_-]{1,200}$/),
  services: z
    .array(
      z.object({ id: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/), port: z.number().int().min(1).max(65535) }),
    )
    .max(8),
  egressPort: z.number().int().min(1024).max(65535).optional(),
});
export type RuntimeBrokerManifest = z.infer<typeof Manifest>;

/** STEP_RUNTIME_BROKER as the Gateway wrote it; undefined = host network (no broker). A bad value stops the runtime. */
export function brokerManifest(raw: string | undefined): RuntimeBrokerManifest | undefined {
  if (raw === undefined) return undefined;
  return Manifest.parse(JSON.parse(raw));
}

function relay(port: number, host: string, socketPath: string) {
  const server = createServer((client) => {
    const upstream = connect(socketPath);
    const stop = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('error', stop);
    upstream.on('error', stop);
    client.once('close', stop);
    upstream.once('close', stop);
    client.pipe(upstream);
    upstream.pipe(client);
  });
  return new Promise<Server | undefined>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      // ::1 may not exist in the namespace; 127.0.0.1 must.
      host === '::1' ? resolve(undefined) : reject(error),
    );
    server.listen({ port, host, exclusive: true }, () => resolve(server));
  });
}

/** Starts the in-sandbox relays. Returns the public web proxy URL when the Gateway offers one. */
export async function startRelays(manifest: RuntimeBrokerManifest) {
  const servers: Server[] = [];
  const add = async (port: number, socket: string) => {
    for (const host of ['127.0.0.1', '::1']) {
      const server = await relay(port, host, join(manifest.dir, socket));
      if (server) servers.push(server);
    }
  };
  for (const service of manifest.services) await add(service.port, `${service.id}.sock`);
  if (manifest.egressPort) await add(manifest.egressPort, 'public-web.sock');
  return {
    proxyUrl: manifest.egressPort ? `http://127.0.0.1:${manifest.egressPort}` : undefined,
    close: () => Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(undefined))))),
  };
}

type Answer = { address: string; family: 4 | 6 }[];
const LOOPBACK: Record<string, Answer> = {
  localhost: [
    { address: '127.0.0.1', family: 4 },
    { address: '::1', family: 6 },
  ],
};

/**
 * Replaces the process's DNS lookups (node:dns and node:dns/promises, including modules that imported `lookup` by
 * name) with the Gateway's. An IP literal answers itself; localhost is the namespace's own loopback.
 */
export function installBrokerDns(ask: (hostname: string) => Promise<unknown>) {
  const resolveAll = async (hostname: string): Promise<Answer> => {
    const family = isIP(hostname);
    if (family) return [{ address: hostname, family: family as 4 | 6 }];
    const local = LOOPBACK[hostname.toLowerCase().replace(/\.$/, '')];
    if (local) return local;
    const notFound = () =>
      Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    const answer = await ask(hostname).catch((error: Error) => {
      // The Gateway refused a private or organization address: keep the code the web tools already report.
      throw error?.message === 'WEB_ADDRESS_BLOCKED' ? new Error('WEB_ADDRESS_BLOCKED') : notFound();
    });
    if (!Array.isArray(answer) || !answer.length) throw notFound();
    return answer.map((a) => {
      const address = String((a as { address?: unknown }).address ?? '');
      const f = isIP(address);
      if (!f) throw notFound();
      return { address, family: f as 4 | 6 };
    });
  };
  const pick = (all: Answer, options: unknown) => {
    const o = (typeof options === 'number' ? { family: options } : (options ?? {})) as {
      family?: number | string;
      all?: boolean;
    };
    const want = o.family === 'IPv4' ? 4 : o.family === 'IPv6' ? 6 : Number(o.family) || 0;
    const list = want ? all.filter((a) => a.family === want) : all;
    if (!list.length) throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    return o.all ? list : list[0]!;
  };
  const promised = async (hostname: string, options?: unknown) => pick(await resolveAll(hostname), options);
  const callback = (hostname: string, options: unknown, done?: unknown) => {
    const cb = (typeof options === 'function' ? options : done) as (
      error: Error | null,
      address?: unknown,
      family?: number,
    ) => void;
    const opts = typeof options === 'function' ? undefined : options;
    promised(hostname, opts).then(
      (result) =>
        Array.isArray(result)
          ? cb(null, result)
          : cb(null, (result as Answer[0]).address, (result as Answer[0]).family),
      (error: Error & { code?: string }) => cb(error),
    );
  };
  (dnsPromises as { lookup: unknown }).lookup = promised;
  (dns.promises as { lookup: unknown }).lookup = promised;
  (dns as { lookup: unknown }).lookup = callback;
  syncBuiltinESMExports();
}
