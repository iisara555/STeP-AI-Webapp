// Who is calling the Gateway (ADR 0001 §3): a Google account of the organization's domain that has been invited.
// The bearer is a Google ID token; the Gateway keeps no password and no Google access to the user's data.
import { createPublicKey, verify, type webcrypto } from 'node:crypto';
import { googlePhotoUrl } from './photos.ts';
import type { DomainJoin } from './domain-join.ts';

export type Identity = {
  /** Stable id from Google's `sub`; the folder name under users/ (UserId in workspace/contract.ts). */
  userId: string;
  email: string;
  admin: boolean;
  /** The Google account's name and photo, present only when the caller signed in with an ID token just now. */
  name?: string;
  picture?: string;
};

/** Returns the caller, or null when the request carries no acceptable credential. */
export type Authenticator = (authorization: string | undefined) => Promise<Identity | null>;

type Jwk = webcrypto.JsonWebKey & { kid?: string };

export type GoogleAuthOptions = {
  /**
   * The OAuth client id(s) allowed as the token's audience: the web app's, and for the organization AI gateway also
   * STeP Desktop's installed-app client. The audience must equal one of them exactly.
   */
  clientId: string | string[];
  /** Organization domains, checked against the token's `hd` claim and the email's domain. */
  domains: string[];
  /** Invited emails (lowercase), read on every request so a removal takes effect at once. */
  invited: () => Set<string> | Promise<Set<string>>;
  admins?: Set<string>;
  /**
   * Asked only after every check above has passed, for a verified organization account that is not invited: true lets
   * it in (domain-join.ts adds it to the invite list). Unset = an invite is required.
   */
  join?: DomainJoin;
  /** Google's signing keys; tests pass their own. */
  keys?: () => Promise<Jwk[]>;
  now?: () => number;
};

const ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const SKEW_SECONDS = 60;

export function googleIdTokenAuth(options: GoogleAuthOptions): Authenticator {
  const keys = options.keys ?? googleKeys();
  const now = options.now ?? Date.now;
  const domains = new Set(options.domains.map((d) => d.toLowerCase()));
  const admins = options.admins ?? new Set<string>();
  const audiences = new Set(Array.isArray(options.clientId) ? options.clientId : [options.clientId]);
  return async (authorization) => {
    const token = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorization ?? '')?.[1];
    if (!token) return null;
    const [head, body, signature] = token.split('.');
    let header: { alg?: string; kid?: string }, claims: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8'));
      claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (header.alg !== 'RS256' || !header.kid) return null;
    const jwk = (await keys()).find((key) => key.kid === header.kid);
    if (!jwk) return null;
    const valid = verify(
      'RSA-SHA256',
      Buffer.from(`${head}.${body}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(signature, 'base64url'),
    );
    if (!valid) return null;
    const seconds = Math.floor(now() / 1000);
    const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : '';
    if (
      !ISSUERS.has(String(claims.iss)) ||
      typeof claims.aud !== 'string' ||
      !audiences.has(claims.aud) ||
      typeof claims.exp !== 'number' ||
      claims.exp + SKEW_SECONDS < seconds ||
      (typeof claims.iat === 'number' && claims.iat - SKEW_SECONDS > seconds) ||
      claims.email_verified !== true ||
      typeof claims.sub !== 'string' ||
      !/^[0-9]{1,40}$/.test(claims.sub) ||
      !domains.has(String(claims.hd ?? '').toLowerCase()) ||
      !domains.has(email.split('@')[1] ?? '')
    )
      return null;
    if (
      !(await options.invited()).has(email) &&
      !(await options.join?.({
        userId: `g${claims.sub}`,
        email,
        hd: claims.hd,
        emailVerified: claims.email_verified,
      }))
    )
      return null;
    const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 100) : '';
    const picture = googlePhotoUrl(claims.picture);
    return {
      userId: `g${claims.sub}`,
      email,
      admin: admins.has(email),
      ...(name ? { name } : {}),
      ...(picture ? { picture } : {}),
    };
  };
}

/** Google's published keys, cached for as long as Google's response allows (at most a day). */
function googleKeys(url = 'https://www.googleapis.com/oauth2/v3/certs') {
  let cached: { keys: Jwk[]; until: number } | undefined;
  return async () => {
    if (cached && cached.until > Date.now()) return cached.keys;
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error('AUTH_KEYS_UNAVAILABLE');
    const { keys } = (await response.json()) as { keys: Jwk[] };
    const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1] ?? 3600);
    cached = { keys, until: Date.now() + Math.min(maxAge, 86_400) * 1000 };
    return keys;
  };
}
