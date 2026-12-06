// Which public web hosts the server may open for the AI. The server sits inside the organization's network, where
// intranet systems often use public IP addresses and trust the network they are called from, so blocking private
// addresses (web-fetch.ts) is not enough: the organization's own domains and address ranges are blocked too, except
// the public sites listed as allowed. The owner chose this on 2026-12-04 ("Block CMU internal").
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { Resolve } from '../../harness/desktop/electron/web-fetch.ts';

/** Chiang Mai University's domain. */
export const DEFAULT_BLOCKED_DOMAINS = ['cmu.ac.th'];
/** Prefixes announced by AS17479 (Chiang Mai University), checked 2026-12-04 at ipregistry.co / ipinfo.io. */
export const DEFAULT_BLOCKED_RANGES = [
  '202.28.24.0/22',
  '202.28.244.0/22',
  '202.28.248.0/22',
  '192.203.247.0/24',
  '202.44.145.0/24',
  '2001:3c8:5007::/48',
];
/** Public sites of the organization the AI may still open. */
export const DEFAULT_ALLOWED_HOSTS = ['www.step.cmu.ac.th', 'step.cmu.ac.th'];

export type WebScope = {
  blockedDomains: string[];
  blockedRanges: string[];
  allowedHosts: string[];
};

const list = (raw: string | undefined, fallback: string[]) =>
  raw === undefined
    ? fallback
    : raw
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);

/** STEP_WEB_BLOCK_DOMAINS, STEP_WEB_BLOCK_RANGES and STEP_WEB_ALLOW_HOSTS (comma lists; empty turns one off). */
export function webScopeFromEnv(env: NodeJS.ProcessEnv = process.env): WebScope {
  return {
    blockedDomains: list(env.STEP_WEB_BLOCK_DOMAINS, DEFAULT_BLOCKED_DOMAINS),
    blockedRanges: list(env.STEP_WEB_BLOCK_RANGES, DEFAULT_BLOCKED_RANGES),
    allowedHosts: list(env.STEP_WEB_ALLOW_HOSTS, DEFAULT_ALLOWED_HOSTS),
  };
}

const bare = (host: string) =>
  host
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();

function blockList(ranges: string[]) {
  const blocked = new BlockList();
  for (const range of ranges) {
    const [address, bits] = range.split('/');
    const family = isIP(address) === 6 ? 'ipv6' : isIP(address) === 4 ? 'ipv4' : undefined;
    const prefix = Number(bits);
    if (!family || !Number.isInteger(prefix))
      throw new Error(`STEP_WEB_BLOCK_RANGES: invalid range ${range}`);
    blocked.addSubnet(address, prefix, family);
  }
  return blocked;
}

/**
 * Checks a host by name before any connection, and gives fetchPublic a resolver that refuses the organization's
 * address ranges, so the check holds for the address actually connected to (fetchPublic pins it).
 */
export function webScope(
  scope: WebScope,
  resolve: Resolve = (host) => lookup(host, { all: true, verbatim: true }),
) {
  const blocked = blockList(scope.blockedRanges);
  const allowed = new Set(scope.allowedHosts.map(bare));
  const inRange = (address: string) => {
    const family = isIP(address) === 6 ? 'ipv6' : isIP(address) === 4 ? 'ipv4' : undefined;
    return Boolean(family && blocked.check(address, family));
  };
  const hostAllowed = (hostname: string) => {
    const host = bare(hostname);
    if (allowed.has(host)) return true;
    if (scope.blockedDomains.some((domain) => host === domain || host.endsWith('.' + domain))) return false;
    return !(isIP(host) && inRange(host));
  };
  return {
    /** Throws WEB_ADDRESS_BLOCKED for a URL whose host the organization keeps from the AI. */
    assertUrl(url: string) {
      let host: string;
      try {
        host = new URL(url).hostname;
      } catch {
        throw new Error('INVALID_URL');
      }
      if (!hostAllowed(host)) throw new Error('WEB_ADDRESS_BLOCKED');
    },
    /** A DNS resolver for fetchPublic: allowed sites resolve as usual; any other name in the ranges is refused. */
    resolve: (async (hostname: string) => {
      const host = bare(hostname);
      if (!hostAllowed(host)) throw new Error('WEB_ADDRESS_BLOCKED');
      const addresses = await resolve(host);
      if (!allowed.has(host) && addresses.some((a) => inRange(a.address)))
        throw new Error('WEB_ADDRESS_BLOCKED');
      return addresses;
    }) as Resolve,
    /** Whether a resolved address may be connected to for this host (used by the browser sidecar's proxy). */
    addressAllowed(hostname: string, address: string) {
      return hostAllowed(hostname) && (allowed.has(bare(hostname)) || !inRange(address));
    },
  };
}
