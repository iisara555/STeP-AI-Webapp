// Hardened Static vs. Interactive HTML/SVG preview utilities for STeP AI Webapp (SEC-006).
// Immune to `<!-- <head> -->` comment-injection CSP bypasses, SVG event handlers, and main-DOM injection.

export const STATIC_PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none';";

export const INTERACTIVE_PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none';";

const MAX_HTML_PREVIEW_CHARS = 250_000;

/**
 * Strips dangerous CSS patterns (external URLs, @import, legacy expression()) inside inline styles.
 */
function sanitizeCssText(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@import\b[^;]*(?:;|$)/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, 'none')
    .replace(/url\s*\(\s*(['"]?)(?!\s*data:image\/(?:png|jpeg|jpg|webp|gif);base64,)[^)]*\1\s*\)/gi, 'none');
}

/**
 * Removes HTML comments, active/executable tags, event handler attributes, and unsafe/external URLs
 * before wrapping inside a fresh static document with CSP pinned at the true <head> root.
 */
export function sanitizeStaticMarkup(raw: string, allowStyleTag = true): string {
  let out = String(raw || '').slice(0, MAX_HTML_PREVIEW_CHARS);
  // Strip all HTML comments first (eliminates `<!-- <head> -->` and conditional comment tricks).
  out = out.replace(/<!--[\s\S]*?-->/g, '');
  out = out.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  // Strip executable and external-loading elements with their bodies.
  const blockTags = [
    'script',
    'iframe',
    'object',
    'embed',
    'applet',
    'noscript',
    'template',
    'foreignobject',
    'handler',
    'audio',
    'video',
    'source',
    'track',
    ...(allowStyleTag ? [] : ['style']),
  ];
  for (const tag of blockTags) {
    out = out.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '');
    out = out.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), '');
  }
  // Strip self-closing/void dangerous tags (base, link, meta, animate*, set, use, form/input).
  out = out.replace(
    /<(?:base|link|meta|animate\w*|set|use|mpath|feimage|form|input|button|select|textarea)\b[^>]*\/?>/gi,
    '',
  );
  out = out.replace(/<\/(?:form|animate\w*|set|use|mpath|feimage)\s*>/gi, '');

  // Sanitize inline <style> blocks if kept.
  if (allowStyleTag) {
    out = out.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_m, css: string) => {
      return `<style>${sanitizeCssText(css)}</style>`;
    });
  }

  // Strip event handler attributes (`on*` even after `/` or whitespace/newline) and dangerous URL schemes.
  out = out.replace(
    /<([a-z][a-z0-9:_-]*)([\s\S]*?)(\/?)>/gi,
    (_full, tag: string, rawAttrs: string, close: string) => {
      const cleanedAttrs = rawAttrs
        // Remove all on* event attributes (quoted, single-quoted, or unquoted)
        .replace(/(?:^|[\s/])on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi, ' ')
        // Remove srcdoc and formaction
        .replace(/(?:^|[\s/])(?:srcdoc|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi, ' ')
        // Neutralize javascript:/vbscript:/external http(s):/protocol-relative URLs in src/href/xlink:href/poster/action
        .replace(
          /(?:^|[\s/])((?:xlink:)?href|src|poster|action)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
          (_m, attr: string, dq?: string, sq?: string, uq?: string) => {
            const val = (dq ?? sq ?? uq ?? '').trim();
            const normalized = val.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
            if (
              normalized.startsWith('#') ||
              /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(normalized)
            ) {
              return ` ${attr}="${val.replace(/"/g, '&quot;')}"`;
            }
            return '';
          },
        )
        // Sanitize inline style="" attribute values
        .replace(/(?:^|[\s/])style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_m, dq?: string, sq?: string) => {
          const clean = sanitizeCssText(dq ?? sq ?? '').replace(/"/g, '&quot;');
          return clean ? ` style="${clean}"` : '';
        });
      return `<${tag}${cleanedAttrs}${close}>`;
    },
  );

  return out;
}

/**
 * Strict static SVG sanitizer (SEC-006): removes scripts, comments, foreignObject, SMIL animations,
 * external references, and all event handlers (including `<svg/onload=...>`).
 */
export function sanitizeStaticSvgStrict(rawSvg: string): string {
  const cleaned = sanitizeStaticMarkup(rawSvg, true);
  const start = cleaned.search(/<svg\b/i);
  const end = cleaned.toLowerCase().lastIndexOf('</svg>');
  if (start < 0 || end < start) return '';
  return cleaned.slice(start, end + 6);
}

/**
 * Builds a complete Static Preview HTML document with CSP unconditionally placed at the real <head> root.
 * Safe for `<iframe sandbox="" srcDoc={...}>`.
 */
export function buildStaticHtmlDocument(rawHtml: string): string {
  let fragment = sanitizeStaticMarkup(rawHtml, true);
  // Extract body/style if caller passed a full HTML document, so we never nest <html>/<head>.
  const styles: string[] = [];
  fragment = fragment.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_m, css: string) => {
    styles.push(`<style>${sanitizeCssText(css)}</style>`);
    return '';
  });
  const bodyMatch = fragment.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i);
  const bodyContent = bodyMatch
    ? bodyMatch[1]
    : fragment
        .replace(/<!doctype[^>]*>/gi, '')
        .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, '')
        .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, '');

  return [
    '<!doctype html>',
    '<html lang="th">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${STATIC_PREVIEW_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    '<style>html,body{margin:0;padding:12px;font-family:system-ui,-apple-system,sans-serif;box-sizing:border-box;}*{box-sizing:border-box;max-width:100%;}</style>',
    ...styles,
    '</head>',
    `<body>${bodyContent}</body>`,
    '</html>',
  ].join('\n');
}

/**
 * Builds a locked-down Interactive HTML document for rendering ONLY inside a separated-origin sandbox
 * (`<iframe sandbox="allow-scripts">` without `allow-same-origin`).
 * Prepends INTERACTIVE_PREVIEW_CSP unconditionally at the real document root (immune to `<!-- <head> -->`).
 */
export function buildInteractiveHtmlDocument(rawHtml: string): string {
  let src = String(rawHtml || '').slice(0, MAX_HTML_PREVIEW_CHARS);
  // Strip comments before any <head>/<html> and remove attacker-supplied CSP/refresh/base overrides.
  src = src
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:content-security-policy|refresh|set-cookie)[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '');
  const cspMeta = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${INTERACTIVE_PREVIEW_CSP}"><meta name="referrer" content="no-referrer">`;
  const withoutLeadingComments = src.replace(/^(?:\s|<!--[\s\S]*?-->)+/, '');
  if (/^<!doctype\b/i.test(withoutLeadingComments) || /^<html\b/i.test(withoutLeadingComments)) {
    // Strip comments prior to the real <head> tag so `<!-- <head> -->` can never hijack injection.
    const stripped = withoutLeadingComments.replace(/<!--[\s\S]*?-->/g, '');
    if (/<head\b[^>]*>/i.test(stripped)) {
      return stripped.replace(/<head\b[^>]*>/i, (m) => `${m}\n${cspMeta}\n`);
    }
    if (/<html\b[^>]*>/i.test(stripped)) {
      return stripped.replace(/<html\b[^>]*>/i, (m) => `${m}\n<head>${cspMeta}</head>`);
    }
  }
  return `<!doctype html><html lang="th"><head>${cspMeta}</head><body>${src}</body></html>`;
}

/**
 * Validates that the configured Interactive HTML Sandbox origin is a well-formed origin
 * strictly DIFFERENT from the main application origin (fail-closed: never allow same-origin scripts).
 */
export function resolveSandboxOrigin(configured?: string, appOrigin?: string): string | null {
  const raw = (configured ?? '').trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const isLocalDev =
    parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !isLocalDev) return null;
  if (appOrigin) {
    try {
      const app = new URL(appOrigin);
      if (app.origin.toLowerCase() === parsed.origin.toLowerCase()) return null;
    } catch {
      return null;
    }
  }
  return parsed.origin;
}

/**
 * Checks whether a URL targets localhost, loopback, RFC1918 private network, link-local, or cloud metadata.
 */
export function isForbiddenNetworkUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return true;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return true;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host === 'metadata.google.internal' ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd')
  ) {
    return true;
  }
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  }
  return false;
}

export type MarkdownSegment =
  { kind: 'markdown'; text: string } | { kind: 'preview'; language: 'html' | 'svg'; code: string };

/**
 * Splits fenced ```html / ```htm / ```svg blocks out of Markdown so the Webapp renders them exclusively
 * through the hardened HtmlPreviewFrame instead of Desktop's regex-based inline-preview.ts.
 * When `untrusted` is true (e.g. uploaded .md files in FilePreviewPane), also neutralizes ```mermaid
 * fences to plain ```text so untrusted files never inject SVG into the main DOM.
 */
export function splitMarkdownHtmlBlocks(
  markdown: string,
  options: { untrusted?: boolean } = {},
): MarkdownSegment[] {
  const lines = String(markdown || '').split('\n');
  const segments: MarkdownSegment[] = [];
  let mdBuf: string[] = [];
  const flushMd = () => {
    if (!mdBuf.length) return;
    segments.push({ kind: 'markdown', text: mdBuf.join('\n') });
    mdBuf = [];
  };

  let i = 0;
  while (i < lines.length) {
    const open = lines[i].match(/^(\s*)(`{3,}|~{3,})\s*([a-z0-9_-]*)\s*$/i);
    if (!open) {
      mdBuf.push(lines[i]);
      i++;
      continue;
    }
    const fence = open[2];
    const lang = (open[3] || '').toLowerCase();
    const isHtmlOrSvg = lang === 'html' || lang === 'htm' || lang === 'svg';
    const isUntrustedMermaid = Boolean(options.untrusted && lang === 'mermaid');
    if (!isHtmlOrSvg && !isUntrustedMermaid) {
      mdBuf.push(lines[i]);
      i++;
      continue;
    }
    const fenceChar = fence[0];
    const fenceLen = fence.length;
    const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
    const body: string[] = [];
    let j = i + 1;
    let closed = false;
    while (j < lines.length) {
      if (closeRe.test(lines[j])) {
        closed = true;
        break;
      }
      body.push(lines[j]);
      j++;
    }
    if (!closed) {
      mdBuf.push(lines[i]);
      i++;
      continue;
    }
    if (isUntrustedMermaid) {
      mdBuf.push(`${open[1]}${fence}text`, ...body, lines[j]);
      i = j + 1;
      continue;
    }
    flushMd();
    segments.push({
      kind: 'preview',
      language: lang === 'svg' ? 'svg' : 'html',
      code: body.join('\n'),
    });
    i = j + 1;
  }
  flushMd();
  return segments;
}
