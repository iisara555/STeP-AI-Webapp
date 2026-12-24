// Workspace tool `media_create` (web only): Thai speech as MP3 through the organization's speech model, or a short
// MP4 made on this server from the Workspace's own pictures, a voice-over and captions (workspace/slideshow.ts).
// Kept apart from workspace-tools.ts, which only hands it the Workspace helpers and saves what comes back.
import { extname } from 'node:path';
import type { SpeechRequest, SpeechResult } from './workspace/media-client.ts';
import { isMp3 } from './workspace/media-client.ts';
import {
  MAX_SLIDES,
  MAX_VIDEO_SECONDS,
  makeSlideshow,
  type MediaTools,
  type Slide,
} from './workspace/slideshow.ts';

/** Longest text read aloud in one call (the gateway's own limit is the same). */
export const MAX_SPEECH_CHARS = 4_000;
/** Speech and videos one run may make. */
export const MAX_MEDIA_PER_RUN = 3;
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
const RATIOS = new Set(['16:9', '9:16', '1:1']);
const VOICE = /^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,63}$/;

export const MEDIA_INSTRUCTIONS =
  "\n- media_create(args.kind=speech, content=Thai text to read aloud up to 4000 characters, args.voice=optional): makes an MP3 voice recording in this Workspace with the organization's speech model. media_create(args.kind=video, args.images=[Workspace picture paths, in order], args.captions=[one short Thai caption per slide; a slide with a caption and no picture is a plain title card], args.audio=optional Workspace .mp3 such as one media_create speech made, args.seconds=optional seconds per slide 1-30, args.aspect_ratio=16:9|9:16|1:1): makes a short MP4 slideshow on the organization's own server (no AI video service; at most 20 slides and 3 minutes). For a narrated video, first make the speech, then the video with that .mp3 as args.audio. After success, put the returned markdown link in your answer verbatim so it plays in the chat. Never put personal data in speech text or captions.";

export type MediaContext = {
  /** The picture's bytes and Workspace path, after the Workspace's own path checks; throws for anything else. */
  picture: (path: string) => Promise<{ bytes: Uint8Array; within: string }>;
  /** A Workspace .mp3's bytes, after the same checks. */
  audio: (path: string) => Promise<Uint8Array>;
  /** Text that leaves for the speech model: passes the privacy check unchanged or throws. */
  outbound: (text: string) => string;
  save: (name: string, bytes: Uint8Array) => Promise<string>;
  uniqueName: (stem: string, ext: string) => string;
  /** Called once the request is checked, before the speech model or ffmpeg runs; throws past the run's limit. */
  spend: () => void;
  makeSpeech?: (req: SpeechRequest, signal: AbortSignal) => Promise<SpeechResult>;
  tools?: MediaTools;
};

/** The picture kind by its first bytes, never by its name. */
export function pictureKind(bytes: Uint8Array): '.png' | '.jpg' | '.webp' | undefined {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return '.png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return '.jpg';
  if (
    String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP'
  )
    return '.webp';
  return undefined;
}

const strings = (value: unknown, max: number) => {
  if (value === undefined) return [];
  const list = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(list) || list.length > max || list.some((v) => typeof v !== 'string'))
    throw new Error('INVALID_INPUT');
  return list as string[];
};

export async function mediaCreate(
  request: { input: string; content?: string; args?: Record<string, unknown> },
  ctx: MediaContext,
  signal: AbortSignal,
) {
  const a = request.args || {};
  const kind = String(a.kind || (a.images || a.captions ? 'video' : 'speech'));
  if (kind === 'speech') {
    if (!ctx.makeSpeech) throw new Error('SPEECH_DISABLED');
    const text = ((typeof request.content === 'string' && request.content) || request.input || '').trim();
    if (!text || text.length > MAX_SPEECH_CHARS) throw new Error('INVALID_INPUT');
    const voice = typeof a.voice === 'string' && a.voice.trim() ? a.voice.trim() : undefined;
    if (voice && !VOICE.test(voice)) throw new Error('INVALID_INPUT');
    const model = typeof a.model === 'string' && a.model.trim() ? a.model.trim().slice(0, 64) : undefined;
    ctx.outbound(text);
    ctx.spend();
    const made = await ctx.makeSpeech(
      { text, ...(voice ? { voice } : {}), ...(model ? { model } : {}) },
      signal,
    );
    const saved = await ctx.save(ctx.uniqueName('speech', '.mp3'), made.bytes);
    return {
      path: saved,
      model: made.model,
      characters: text.length,
      bytes: made.bytes.length,
      markdown: `[เสียงพูด](step-file://${encodeURIComponent(saved)})`,
    };
  }
  if (kind !== 'video') throw new Error('INVALID_INPUT');
  if (!ctx.tools) throw new Error('VIDEO_DISABLED');
  const images = strings(a.images, MAX_SLIDES);
  const captions = strings(a.captions, MAX_SLIDES);
  const count = Math.max(images.length, captions.length);
  if (!count || count > MAX_SLIDES) throw new Error('INVALID_INPUT');
  if (captions.some((c) => c.length > 300)) throw new Error('INVALID_INPUT');
  const ratio = a.aspect_ratio === undefined ? '16:9' : String(a.aspect_ratio);
  if (!RATIOS.has(ratio)) throw new Error('INVALID_INPUT');
  const seconds = a.seconds === undefined ? undefined : Number(a.seconds);
  if (seconds !== undefined && (!Number.isFinite(seconds) || seconds < 1 || seconds > 30))
    throw new Error('INVALID_INPUT');
  const slides: Slide[] = [];
  for (let i = 0; i < count; i++) {
    const path = images[i]?.trim();
    const caption = captions[i]?.trim() || undefined;
    let picture: Slide['picture'];
    if (path) {
      if (!['.png', '.jpg', '.jpeg', '.webp'].includes(extname(path).toLowerCase()))
        throw new Error('ATTACH_UNSUPPORTED');
      const { bytes } = await ctx.picture(path);
      const ext = pictureKind(bytes);
      if (!ext) throw new Error('ATTACH_UNSUPPORTED');
      picture = { bytes, ext };
    }
    if (!picture && !caption) throw new Error('INVALID_INPUT');
    slides.push({ ...(picture ? { picture } : {}), ...(caption ? { caption } : {}) });
  }
  let audio: Uint8Array | undefined;
  if (typeof a.audio === 'string' && a.audio.trim()) {
    if (extname(a.audio.trim()).toLowerCase() !== '.mp3') throw new Error('ATTACH_UNSUPPORTED');
    audio = await ctx.audio(a.audio.trim());
    if (audio.length > MAX_AUDIO_BYTES || !isMp3(audio)) throw new Error('ATTACH_UNSUPPORTED');
  } else if (a.audio !== undefined && a.audio !== '') throw new Error('INVALID_INPUT');
  if ((seconds ?? 0) * slides.length > MAX_VIDEO_SECONDS) throw new Error('VIDEO_TOO_LONG');
  ctx.spend();
  const video = await makeSlideshow(
    {
      slides,
      ...(audio ? { audio } : {}),
      ...(seconds ? { seconds } : {}),
      aspectRatio: ratio as '16:9' | '9:16' | '1:1',
    },
    ctx.tools,
    signal,
  );
  const saved = await ctx.save(ctx.uniqueName('video', '.mp4'), video.bytes);
  return {
    path: saved,
    seconds: video.seconds,
    size: `${video.width}x${video.height}`,
    slides: slides.length,
    bytes: video.bytes.length,
    markdown: `[วิดีโอ](step-file://${encodeURIComponent(saved)})`,
  };
}
