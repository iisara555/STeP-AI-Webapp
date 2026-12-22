// What stands between a person and the organization sign-in before the Gateway is asked: a browser Google refuses
// (the in-app browser of LINE or Facebook) or a personal Google account picked by mistake. The Gateway still decides;
// these only let the page say what to do instead of a generic failure.

/** The single organization domain the web was built for (VITE_GOOGLE_HD), or undefined when there is none or several. */
export function organizationDomain(value: string | undefined): string | undefined {
  const domain = value?.trim().toLowerCase();
  return domain && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? domain : undefined;
}

/** True when Google returned an account outside the organization's domain (a personal Gmail, most often). */
export function outsideDomain(email: string, domain: string | undefined): boolean {
  if (!domain) return false;
  return email.toLowerCase().split('@')[1] !== domain;
}

/**
 * Google refuses sign-in inside apps' own browsers ("disallowed_useragent"). LINE opens a link in the phone's own
 * browser when the address carries openExternalBrowser=1; other apps need the person to open the link themselves.
 * Only apps that say so in their user agent are named: an installed web app on a phone must never be caught here.
 */
export function inAppBrowser(userAgent: string): 'line' | 'other' | null {
  if (/\bLine\/\d/i.test(userAgent)) return 'line';
  if (/FBAN|FBAV|FB_IAB|FBIOS|Instagram|MicroMessenger|; wv\)/.test(userAgent)) return 'other';
  return null;
}

const LINE_EXTERNAL = 'openExternalBrowser';

/** The same page with LINE's open-outside flag, or null when it already has it (LINE did not act on it). */
export function lineExternalUrl(href: string): string | null {
  const url = new URL(href);
  if (url.searchParams.has(LINE_EXTERNAL)) return null;
  url.searchParams.set(LINE_EXTERNAL, '1');
  return url.toString();
}

/** The page's address without LINE's flag, once the page has opened in the phone's own browser. */
export function withoutLineFlag(href: string): string | null {
  const url = new URL(href);
  if (!url.searchParams.has(LINE_EXTERNAL)) return null;
  url.searchParams.delete(LINE_EXTERNAL);
  return url.toString();
}
