// A short video made on this server from a Workspace's own pictures, an optional voice-over and Thai captions
// (Workspace tool `media_create`, kind video). No AI makes the video and nothing leaves the machine: ffmpeg lays the
// pictures out one after another, burns the captions in with a Thai font and adds the sound. AI video services were
// left out on purpose: OpenRouter does not offer them with Zero Data Retention.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type Slide = {
  /** Picture bytes (PNG, JPEG or WebP, checked by the caller); none = a plain card with the caption on it. */
  picture?: { bytes: Uint8Array; ext: '.png' | '.jpg' | '.webp' };
  caption?: string;
};
export type SlideshowInput = {
  slides: Slide[];
  /** MP3 voice-over; the slides share its length unless `seconds` is given. */
  audio?: Uint8Array;
  /** Seconds each slide shows (1–30); default 4 without sound. */
  seconds?: number;
  aspectRatio?: '16:9' | '9:16' | '1:1';
};
export type MediaTools = {
  /** ffmpeg program; unset = video off. */
  ffmpeg: string;
  /** A folder holding the Thai font file(s) for captions. */
  fontDir?: string;
  /** The font family name inside fontDir. */
  fontName?: string;
  timeoutMs?: number;
  threads?: number;
};

export const MAX_SLIDES = 20;
export const MAX_VIDEO_SECONDS = 180;
/** Largest video kept; a Workspace file over the web's 25 MB file limit could not be downloaded as one. */
export const MAX_VIDEO_BYTES = 24 * 1024 * 1024;
const SIZES = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [960, 960] } as const;
const FPS = 25;

/** The ffmpeg this server uses: STEP_FFMPEG, else the system one; undefined (video off) when there is none. */
export function findFfmpeg(env: Record<string, string | undefined> = process.env) {
  const set = env.STEP_FFMPEG?.trim();
  if (set === 'off') return undefined;
  if (set) return existsSync(set) ? set : undefined;
  return ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((path) => existsSync(path));
}

/** A folder with a Thai font (Ubuntu's fonts-thai-tlwg), unless STEP_MEDIA_FONT_DIR names one. */
export function findThaiFont(env: Record<string, string | undefined> = process.env) {
  const dir = env.STEP_MEDIA_FONT_DIR?.trim();
  if (dir) return existsSync(dir) ? { fontDir: dir, fontName: env.STEP_MEDIA_FONT?.trim() || 'Loma' } : {};
  for (const candidate of ['/usr/share/fonts/opentype/tlwg', '/usr/share/fonts/truetype/tlwg']) {
    try {
      if (readdirSync(candidate).some((name) => /^Loma\./i.test(name)))
        return { fontDir: candidate, fontName: 'Loma' };
    } catch {
      // not installed here
    }
  }
  return {};
}

/** Breaks a caption into lines of about `width` characters at Thai word boundaries (Thai has no spaces). */
export function wrapThai(text: string, width: number, maxLines = 3) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const words = [...new Intl.Segmenter('th', { granularity: 'word' }).segment(clean)].map((s) => s.segment);
  // Combining vowel and tone marks take no width of their own.
  const visible = (s: string) => s.replace(/[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g, '').length;
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && visible(line + word) > width) {
      lines.push(line.trim());
      line = word.trimStart();
    } else line += word;
  }
  if (line.trim()) lines.push(line.trim());
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = kept[maxLines - 1].replace(/\s*\S?$/, '') + '…';
  return kept;
}

const assText = (s: string) => s.replace(/[{}\\]/g, '').replace(/\n/g, ' ');
const assTime = (seconds: number) => {
  const cs = Math.round(seconds * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};

/** Captions as an ASS file: under a picture in a dark band, or large in the middle of a plain card. */
export function captionsAss(
  slides: Slide[],
  seconds: number,
  [w, h]: readonly [number, number],
  font: string,
) {
  const size = Math.round(h * 0.052);
  const card = Math.round(h * 0.075);
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${w}
PlayResY: ${h}
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Under,${font},${size},&H00FFFFFF,&H00FFFFFF,&H64000000,&H64000000,0,0,0,0,100,100,0,0,3,${Math.round(size * 0.35)},0,2,${Math.round(w * 0.06)},${Math.round(w * 0.06)},${Math.round(h * 0.06)},222
Style: Card,${font},${card},&H00403A33,&H00403A33,&H00FFFFFF,&H00FFFFFF,1,0,0,0,100,100,0,0,1,0,0,5,${Math.round(w * 0.08)},${Math.round(w * 0.08)},0,222

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const events = slides.flatMap((slide, i) => {
    if (!slide.caption?.trim()) return [];
    const style = slide.picture ? 'Under' : 'Card';
    const fontPx = slide.picture ? size : card;
    // About how many Thai characters fit across, with the side margins.
    const width = Math.max(8, Math.floor((w * (slide.picture ? 0.84 : 0.8)) / (fontPx * 0.55)));
    const lines = wrapThai(slide.caption, width, slide.picture ? 2 : 4).map(assText);
    if (!lines.length) return [];
    return [
      `Dialogue: 0,${assTime(i * seconds)},${assTime((i + 1) * seconds)},${style},,0,0,0,,${lines.join('\\N')}`,
    ];
  });
  return header + events.join('\n') + '\n';
}

function run(
  program: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs: number,
  signal: AbortSignal,
) {
  return new Promise<{ code: number | null; stderr: string }>((done, fail) => {
    const child = spawn(program, args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 16_000) stderr += chunk.toString('utf8');
    });
    const stop = () => child.kill('SIGKILL');
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    child.on('error', (error) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      fail(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      done({ code, stderr });
    });
  });
}

/** How long an MP3 plays, as ffmpeg reports it ("Duration: 00:00:12.34"); 0 when it cannot tell. */
async function audioSeconds(
  tools: MediaTools,
  path: string,
  env: Record<string, string>,
  signal: AbortSignal,
) {
  const { stderr } = await run(
    tools.ffmpeg,
    ['-hide_banner', '-nostdin', '-protocol_whitelist', 'file', '-i', path],
    env,
    20_000,
    signal,
  );
  const m = /Duration:\s*(\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(stderr);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

export async function makeSlideshow(input: SlideshowInput, tools: MediaTools, signal: AbortSignal) {
  const slides = input.slides.slice(0, MAX_SLIDES);
  if (!slides.length || slides.some((s) => !s.picture && !s.caption?.trim()))
    throw new Error('INVALID_INPUT');
  const [w, h] = SIZES[input.aspectRatio ?? '16:9'];
  const work = await mkdtemp(join(tmpdir(), 'step-media-'));
  try {
    const fontconf = join(work, 'fonts.conf');
    await writeFile(
      fontconf,
      `<?xml version="1.0"?><fontconfig>${tools.fontDir ? `<dir>${tools.fontDir}</dir>` : ''}<cachedir>${work}/fc</cachedir></fontconfig>`,
    );
    const env = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', FONTCONFIG_FILE: fontconf, HOME: work };
    let audioPath: string | undefined;
    let seconds = input.seconds;
    if (input.audio) {
      audioPath = join(work, 'voice.mp3');
      await writeFile(audioPath, input.audio);
      if (!seconds) {
        const total = await audioSeconds(tools, audioPath, env, signal);
        if (!total) throw new Error('AUDIO_UNREADABLE');
        seconds = total / slides.length;
      }
    }
    seconds = Math.min(30, Math.max(1, seconds ?? 4));
    if (seconds * slides.length > MAX_VIDEO_SECONDS) throw new Error('VIDEO_TOO_LONG');

    const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
    const chains: string[] = [];
    for (const [i, slide] of slides.entries()) {
      if (slide.picture) {
        // Each picture is first drawn once at the video's size: a broken file fails here in a moment, instead of
        // stalling the looped input below until the time limit.
        const source = join(work, `source${i}${slide.picture.ext}`);
        const file = join(work, `slide${i}.png`);
        await writeFile(source, slide.picture.bytes);
        const drawn = await run(
          tools.ffmpeg,
          [
            '-hide_banner',
            '-nostdin',
            '-loglevel',
            'error',
            '-y',
            '-protocol_whitelist',
            'file',
            '-i',
            source,
            '-frames:v',
            '1',
            '-vf',
            `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=0x1F1D1A`,
            file,
          ],
          env,
          20_000,
          signal,
        );
        if (signal.aborted) throw new Error('CANCELLED');
        if (drawn.code !== 0 || !existsSync(file)) throw new Error('ATTACH_UNSUPPORTED');
        args.push(
          '-protocol_whitelist',
          'file',
          '-loop',
          '1',
          '-framerate',
          String(FPS),
          '-t',
          seconds.toFixed(3),
          '-i',
          file,
        );
        chains.push(`[${i}:v]setsar=1,format=yuv420p[v${i}]`);
      } else {
        args.push('-f', 'lavfi', '-t', seconds.toFixed(3), '-i', `color=c=0xF4F1EA:s=${w}x${h}:r=${FPS}`);
        chains.push(`[${i}:v]setsar=1,format=yuv420p[v${i}]`);
      }
    }
    const captioned = slides.some((s) => s.caption?.trim());
    let graph =
      chains.join(';') + ';' + slides.map((_, i) => `[v${i}]`).join('') + `concat=n=${slides.length}:v=1:a=0`;
    if (captioned) {
      const ass = join(work, 'captions.ass');
      await writeFile(ass, captionsAss(slides, seconds, [w, h], tools.fontName || 'Loma'));
      graph += `[base];[base]subtitles=filename=${ass}${tools.fontDir ? `:fontsdir=${tools.fontDir}` : ''}[out]`;
    } else graph += '[out]';
    if (audioPath) args.push('-protocol_whitelist', 'file', '-i', audioPath);
    const out = join(work, 'video.mp4');
    args.push(
      '-filter_complex',
      graph,
      '-map',
      '[out]',
      ...(audioPath ? ['-map', `${slides.length}:a`, '-c:a', 'aac', '-b:a', '128k', '-shortest'] : []),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '26',
      '-pix_fmt',
      'yuv420p',
      '-threads',
      String(tools.threads ?? 2),
      '-movflags',
      '+faststart',
      '-t',
      (seconds * slides.length).toFixed(3),
      '-fs',
      String(MAX_VIDEO_BYTES),
      out,
    );
    const result = await run(tools.ffmpeg, args, env, tools.timeoutMs ?? 180_000, signal);
    if (signal.aborted) throw new Error('CANCELLED');
    if (result.code !== 0) {
      console.error('slideshow ffmpeg', result.code, result.stderr.slice(0, 600));
      throw new Error('VIDEO_FAILED');
    }
    const info = await stat(out);
    if (!info.size || info.size >= MAX_VIDEO_BYTES) throw new Error('VIDEO_TOO_LARGE');
    return {
      bytes: await readFile(out),
      seconds: Math.round(seconds * slides.length * 10) / 10,
      width: w,
      height: h,
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
