import { z } from 'zod';
import { NOTE_CHARS } from '../../../packages/harness-core/src/ai-note.ts';
import { GatewayError } from './runs.ts';

const origin = 'https://www.youtube.com';
const tracks = z.array(
  z.object({ baseUrl: z.string(), languageCode: z.string(), kind: z.string().optional() }),
);
const captions = z.object({
  events: z.array(z.object({ segs: z.array(z.object({ utf8: z.string() })).optional() })),
});

// Track names can contain nested runs and literal brackets. Read only the bounded JSON array.
function captionTracks(page: string) {
  const start = /"captionTracks"\s*:\s*(?=\[)/g;
  if (!start.test(page)) throw new Error();
  const offset = start.lastIndex;
  let quoted = false,
    depth = 0;
  for (let i = offset; i < Math.min(page.length, offset + 200000); i++) {
    const c = page[i];
    if (quoted && c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === '[') depth++;
    else if (!quoted && c === ']' && --depth === 0)
      return tracks.parse(JSON.parse(page.slice(offset, i + 1)));
  }
  throw new Error();
}

// Public caption tracks only. Never accept a client URL, follow redirects, forward tokens or fetch a video.
export async function publicCaptions(id: string, http: typeof fetch) {
  if (!/^[\w-]{11}$/.test(id)) throw new GatewayError('INVALID_INPUT');
  const signal = AbortSignal.timeout(18000);
  async function read(url: string, max: number) {
    const res = await http(url, { signal, redirect: 'error', credentials: 'omit' });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new Error();
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > max) throw new Error();
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  try {
    const page = await read(origin + '/watch?v=' + id, 4000000);
    const available = captionTracks(page);
    const rank = (t: (typeof available)[number]) =>
      (t.languageCode === 'th' ? 0 : t.languageCode === 'en' ? 2 : 4) + (t.kind === 'asr' ? 1 : 0);
    const track = available.sort((a, b) => rank(a) - rank(b))[0];
    const url = new URL(track.baseUrl);
    if (
      url.origin !== origin ||
      url.username ||
      url.password ||
      url.pathname !== '/api/timedtext' ||
      url.searchParams.getAll('v').length !== 1 ||
      url.searchParams.get('v') !== id
    )
      throw new Error();
    url.searchParams.set('fmt', 'json3');
    const { events } = captions.parse(JSON.parse(await read(url.href, 3000000)));
    const original = events
      .map((e) =>
        e.segs
          ?.map((s) => s.utf8)
          .join('')
          .trim(),
      )
      .filter(Boolean)
      .join('\n');
    if (!original) throw new Error();
    if (original.length > NOTE_CHARS) throw new GatewayError('NOTE_TOO_LONG');
    return { original };
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError('NOTE_NO_CAPTIONS');
  }
}
