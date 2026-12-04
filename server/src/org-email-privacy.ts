// Preserves official organization work emails (e.g. *@step.cmu.ac.th) when scanning prompts, knowledge tool
// results, or workspace outputs through the privacy gate, while keeping all personal emails, phones, IDs, and
// credentials redacted as before.

const DEFAULT_ORG_EMAIL_DOMAINS = ['step.cmu.ac.th'];
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function parseOrgEmailDomains(raw = process.env.STEP_ORG_EMAIL_DOMAINS): string[] {
  if (typeof raw !== 'string') return [...DEFAULT_ORG_EMAIL_DOMAINS];
  const parsed = [
    ...new Set(
      raw
        .split(',')
        .map((part) => part.trim().toLowerCase())
        .filter((part) => DOMAIN_RE.test(part)),
    ),
  ];
  return parsed.length ? parsed : [...DEFAULT_ORG_EMAIL_DOMAINS];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Pure-alphabetic token so neither digit/ID/phone/email/credential heuristics ever match the placeholder. */
function makeToken(index: number): string {
  let n = index;
  let code = '';
  do {
    code = String.fromCharCode(65 + (n % 26)) + code;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `STEPORGEMAILREF${code}END`;
}

export function wrapOrgEmailPrivacy<T extends (text: string, options?: any) => any>(
  basePrivacy: T,
  domains: string[] = parseOrgEmailDomains(),
): T {
  const validDomains = domains.map((d) => d.trim().toLowerCase()).filter((d) => DOMAIN_RE.test(d));
  if (!validDomains.length) return basePrivacy;
  const domainGroup = validDomains.map(escapeRegex).join('|');
  const orgEmailRegex = new RegExp(`\\b[A-Z0-9._%+-]+@(?:${domainGroup})\\b`, 'gi');

  return ((text: string, options?: any) => {
    const input = String(text ?? '');
    if (!input.includes('@')) return basePrivacy(text, options);
    const tokens: [string, string][] = [];
    const masked = input.replace(orgEmailRegex, (match) => {
      const token = makeToken(tokens.length);
      tokens.push([token, match]);
      return token;
    });
    if (!tokens.length) return basePrivacy(text, options);
    const result = basePrivacy(masked, options);
    if (!result || typeof result.redactedText !== 'string') return result;
    let restored = result.redactedText;
    for (const [token, original] of tokens) {
      restored = restored.replace(token, () => original);
    }
    return { ...result, redactedText: restored };
  }) as T;
}
