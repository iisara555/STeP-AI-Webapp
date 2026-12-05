// Google profile photos for the administrator's page. The Google ID token names a photo on googleusercontent.com;
// the Gateway fetches a small copy and hands it to the page as a data: URL, so the page's CSP stays 'self' + data:
// and staff browsers never contact Google for it. Only Google's photo host is ever fetched.
const PHOTO_URL = /^https:\/\/lh[3-6]\.googleusercontent\.com\/[A-Za-z0-9._~/=-]{1,1500}$/;
const SIZE = 96;
const MAX_BYTES = 256 * 1024;
const TTL_MS = 6 * 3600_000;
const MAX_ENTRIES = 500;
const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/** The token's `picture` claim when it is a Google profile photo URL, else undefined. */
export function googlePhotoUrl(value: unknown): string | undefined {
  return typeof value === 'string' && PHOTO_URL.test(value) ? value : undefined;
}

/** The same photo at SIZE px, square: Google's size suffix (`=s96-c`) replaces any size the token named. */
function sized(url: string) {
  const base = url.replace(/=[a-z0-9-]*$/i, '');
  return `${base}=s${SIZE}-c`;
}

export class PhotoCache {
  private readonly cache = new Map<string, { src: string | null; at: number }>();

  constructor(
    private readonly fetchPhoto: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** A data: URL of the photo, or null when it cannot be fetched (the page then shows the person's initial). */
  async get(url: string): Promise<string | null> {
    if (!googlePhotoUrl(url)) return null;
    const hit = this.cache.get(url);
    if (hit && this.now() - hit.at < TTL_MS) return hit.src;
    const src = await this.load(sized(url));
    if (this.cache.size >= MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(url, { src, at: this.now() });
    return src;
  }

  private async load(url: string): Promise<string | null> {
    try {
      const response = await this.fetchPhoto(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (!response.ok || !TYPES.has(type)) return null;
      if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_BYTES) return null;
      return `data:${type};base64,${bytes.toString('base64')}`;
    } catch {
      return null;
    }
  }
}
