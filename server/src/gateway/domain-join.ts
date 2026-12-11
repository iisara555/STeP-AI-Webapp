// Joining without an invite (STEP_JOIN_DOMAINS): a Google account of a listed organization domain that signs in to the
// web is added to the invite list on its first sign-in, so it gets exactly what an invited staff member gets (the same
// quotas, no admin rights) and shows on the administrator's member page. Off unless the variable is set.
//
// The match is exact and uses only Google's signed claims: `email_verified` must be true, `hd` (the Workspace domain
// Google puts in the token) must be a listed domain, and the email's domain must equal `hd`. A subdomain or a look-alike
// such as evil-step.ac.th or step.ac.th.evil.com never matches unless it is listed itself.
import type { Audit } from './audit.ts';
import type { InviteList } from './invites.ts';

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Reads STEP_JOIN_DOMAINS. Unset or blank = nobody joins without an invite. Every entry must be a plain domain that is
 * also in STEP_ALLOWED_DOMAINS; anything else (a wildcard, an `@`, a domain sign-in does not accept) is an error, so a
 * typo stops the server instead of quietly opening or closing the door.
 */
export function parseJoinDomains(raw: string | undefined, allowed: Set<string>): Set<string> {
  const domains = new Set<string>();
  for (const item of (raw ?? '').split(/[\s,]+/)) {
    const domain = item.trim().toLowerCase();
    if (!domain) continue;
    if (!DOMAIN.test(domain)) throw new Error(`STEP_JOIN_DOMAINS: "${item}" ไม่ใช่ชื่อโดเมน`);
    if (!allowed.has(domain))
      throw new Error(`STEP_JOIN_DOMAINS: ${domain} ต้องอยู่ใน STEP_ALLOWED_DOMAINS ด้วย`);
    domains.add(domain);
  }
  return domains;
}

export type JoinClaims = { email: unknown; hd: unknown; emailVerified: unknown };

/** True only when Google verified the email and both its domain and `hd` equal one listed domain exactly. */
export function joinsByDomain(claims: JoinClaims, domains: Set<string>): boolean {
  if (claims.emailVerified !== true) return false;
  if (typeof claims.email !== 'string' || typeof claims.hd !== 'string') return false;
  const email = claims.email.trim().toLowerCase();
  const parts = email.split('@');
  if (parts.length !== 2 || !parts[0]) return false;
  const hd = claims.hd.trim().toLowerCase();
  return parts[1] === hd && domains.has(hd);
}

export type DomainJoin = (claims: JoinClaims & { userId: string }) => Promise<boolean>;

/**
 * Adds a matching person to the invite list once and records `invite.auto_join` in the audit log (the user id, never
 * the email). Someone an administrator removed stays out until an administrator invites them again.
 */
export function domainJoin(options: {
  domains: Set<string>;
  invites: InviteList;
  audit?: Audit;
}): DomainJoin {
  return async (claims) => {
    if (!options.domains.size || !joinsByDomain(claims, options.domains)) return false;
    const email = String(claims.email).trim().toLowerCase();
    if (await options.invites.blocked(email)) {
      options.audit?.({
        actor: claims.userId,
        action: 'invite.auto_join',
        outcome: 'refused',
        code: 'REMOVED',
      });
      return false;
    }
    await options.invites.add(email, { auto: true });
    options.audit?.({ actor: claims.userId, action: 'invite.auto_join', outcome: 'done' });
    console.log(`auto-joined ${claims.userId} via ${String(claims.hd).toLowerCase()}`);
    return true;
  };
}
