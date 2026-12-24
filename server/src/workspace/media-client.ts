// Speech (read-aloud) through the organization AI gateway's POST /v1/audio/speech (ai-proxy/proxy.ts), for the
// Workspace tool `media_create`. The gateway forces Zero Data Retention and counts characters per person; this side
// only maps its answers to the tool's error codes. The text has already passed the privacy check.
import type { ProviderGrant } from './contract.ts';

export type SpeechRequest = { text: string; voice?: string; model?: string; instructions?: string };
export type SpeechResult = { model: string; bytes: Uint8Array };

type Grant = Pick<ProviderGrant, 'baseUrl' | 'token'>;

/** MP3 starts with an ID3 tag or an MPEG frame sync; anything else is not kept as an .mp3 file. */
export function isMp3(bytes: Uint8Array) {
  return (
    bytes.length > 3 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
      (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))
  );
}

export async function makeSpeech(
  grant: Grant,
  req: SpeechRequest,
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<SpeechResult> {
  if (!grant.baseUrl || !grant.token) throw new Error('SPEECH_DISABLED');
  const res = await request(`${grant.baseUrl.replace(/\/+$/, '')}/audio/speech`, {
    method: 'POST',
    headers: { authorization: `Bearer ${grant.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      input: req.text,
      ...(req.model ? { model: req.model } : {}),
      ...(req.voice ? { voice: req.voice } : {}),
      ...(req.instructions ? { instructions: req.instructions } : {}),
    }),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(200_000)]),
  }).catch(() => {
    if (signal.aborted) throw new Error('CANCELLED');
    throw new Error('SPEECH_FAILED');
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    if (res.status === 403) throw new Error('SPEECH_DISABLED');
    if (res.status === 429) throw new Error('SPEECH_QUOTA_EXCEEDED');
    if (res.status === 400) throw new Error('MODEL_NOT_ALLOWED');
    throw new Error('SPEECH_FAILED');
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!isMp3(bytes)) throw new Error('SPEECH_FAILED');
  return { model: res.headers.get('x-step-model') || 'step-speech', bytes };
}
