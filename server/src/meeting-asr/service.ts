// Thai meeting transcription (docs/meeting-audio.md). ffmpeg converts input to 16 kHz mono WAV;
// pieces of at most 25 seconds cut at pauses go to the selected model in batches. The result has the same
// timestamped paragraphs as Desktop.
//
// One caller only: the Gateway, over a Unix socket. The container has no network, keeps the audio in its private
// /tmp only while reading it and logs no file name, words or audio. One recording is read at a time.
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ASR_MODEL_HEADER } from './models.ts';

/** One hour, as Desktop records; a longer file is read up to here and the answer says so. */
export const MAX_AUDIO_SECONDS = 3600;
/** A phone's hour of 128 kbps AAC is about 60 MB; this leaves room for higher bitrates. */
export const MAX_AUDIO_BYTES = 200 * 1024 * 1024;
const RATE = 16_000;
/** 20 ms frames for finding pauses. */
const FRAME = 320;
export const SEGMENT = { minSeconds: 8, maxSeconds: 25 };
/** Loudness (10·log10 of mean square + 1) of a sound at -40 dBFS. */
const QUIET_DB = 10 * Math.log10((32768 * 0.01) ** 2 + 1);
/** A new paragraph (with its time) starts at the first piece after every 2 minutes, Desktop's piece length. */
export const PARAGRAPH_SECONDS = 120;
/** Pieces per reading process: each process loads the model once; 8 pieces stay near 2 GB of memory. */
export const BATCH = 8;

/** An installed model: reads pieces, and lets go of its memory when another model is about to read. */
export type InstalledModel = { read: Reader; release: () => void };

/**
 * One reader per installed model that first makes every other model let go of its memory, so only one is ever
 * loaded (VISAI alone holds about 4 GB). Readings never overlap: the server reads one recording at a time.
 */
export function oneLoaded(models: Map<string, InstalledModel>): Record<string, Reader> {
  return Object.fromEntries(
    [...models.keys()].map((id) => [
      id,
      ((pieces, signal) => {
        for (const [other, model] of models) if (other !== id) model.release();
        return models.get(id)!.read(pieces, signal);
      }) satisfies Reader,
    ]),
  );
}

export type Progress = { chunk: number; totalChunks: number; percent: number };

/** Reads 16 kHz mono 16-bit WAV pieces, one text per piece in the same order (main.ts runs sherpa-onnx). */
export type Reader = (pieces: Buffer[], signal: AbortSignal) => Promise<string[]>;

/** Turns any audio file into 16 kHz mono 16-bit WAV, cut at `maxSeconds`. */
export type Converter = (
  input: string,
  output: string,
  maxSeconds: number,
  signal: AbortSignal,
) => Promise<void>;

export const ffmpegConvert: Converter = (input, output, maxSeconds, signal) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-protocol_whitelist',
        'file',
        '-i',
        input,
        '-t',
        String(maxSeconds),
        '-vn',
        '-map_metadata',
        '-1',
        '-fflags',
        '+bitexact',
        '-ac',
        '1',
        '-ar',
        String(RATE),
        '-c:a',
        'pcm_s16le',
        '-f',
        'wav',
        output,
      ],
      { stdio: ['ignore', 'ignore', 'ignore'], signal },
    );
    child.on('error', () => reject(new Error(signal.aborted ? 'CANCELLED' : 'AUDIO_FORMAT_INVALID')));
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(signal.aborted ? 'CANCELLED' : 'AUDIO_FORMAT_INVALID')),
    );
  });

/** The samples of a 16 kHz mono 16-bit PCM WAV, whatever chunks come before them; null for anything else. */
export function pcmOf(wav: Buffer): Int16Array | null {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE')
    return null;
  let offset = 12;
  let formatOk = false;
  while (offset + 8 <= wav.length) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === 'fmt ') {
      if (size < 16 || start + 16 > wav.length) return null;
      formatOk =
        wav.readUInt16LE(start) === 1 &&
        wav.readUInt16LE(start + 2) === 1 &&
        wav.readUInt32LE(start + 4) === RATE &&
        wav.readUInt16LE(start + 14) === 16;
    } else if (id === 'data') {
      if (!formatOk) return null;
      // A size left unset (a stream) means everything that follows.
      const end = Math.min(wav.length, size === 0xffffffff || size === 0 ? wav.length : start + size);
      const bytes = (end - start) & ~1;
      const copy = Buffer.alloc(bytes);
      wav.copy(copy, 0, start, start + bytes);
      return new Int16Array(copy.buffer, copy.byteOffset, bytes / 2);
    }
    offset = start + size + (size % 2);
  }
  return null;
}

/** A standard 44-byte header around 16 kHz mono 16-bit samples, as Desktop's buildPcm16kWav writes. */
export function wavOf(samples: Int16Array): Buffer {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export type Segment = { start: number; end: number; silent: boolean };

/**
 * Cuts the recording at its quietest moment between 8 and 25 seconds after each cut (loudness over 300 ms), so a
 * piece ends in a pause, not inside a word. Pieces with nothing above the room's noise are marked silent.
 */
export function segmentsOf(samples: Int16Array): Segment[] {
  const frames = Math.floor(samples.length / FRAME);
  if (frames === 0) return samples.length ? [{ start: 0, end: samples.length, silent: true }] : [];
  const level = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * FRAME; i < (f + 1) * FRAME; i++) sum += samples[i] * samples[i];
    level[f] = 10 * Math.log10(sum / FRAME + 1);
  }
  // Loudness around each frame over 300 ms (15 frames), so a short click is not a pause.
  const half = 7;
  const prefix = new Float64Array(frames + 1);
  for (let f = 0; f < frames; f++) prefix[f + 1] = prefix[f] + level[f];
  const smooth = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    const lo = Math.max(0, f - half);
    const hi = Math.min(frames - 1, f + half);
    smooth[f] = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
  }
  const sorted = Float64Array.from(level).sort();
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const minF = Math.round((SEGMENT.minSeconds * RATE) / FRAME);
  const maxF = Math.round((SEGMENT.maxSeconds * RATE) / FRAME);
  const cuts: number[] = [0];
  let at = 0;
  while (frames - at > maxF) {
    let best = at + minF;
    for (let f = at + minF; f <= at + maxF; f++) if (smooth[f] < smooth[best]) best = f;
    cuts.push(best);
    at = best;
  }
  cuts.push(frames);
  const segments: Segment[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    let loudest = -Infinity;
    for (let f = cuts[i]; f < cuts[i + 1]; f++) loudest = Math.max(loudest, smooth[f]);
    segments.push({
      start: cuts[i] * FRAME,
      end: i + 2 === cuts.length ? samples.length : cuts[i + 1] * FRAME,
      // Near the room's own noise and quiet in itself (below -40 dBFS): a steady loud voice is never skipped.
      silent: loudest < floor + 6 && loudest < QUIET_DB,
    });
  }
  return segments;
}

function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const p = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h > 0
    ? `${h}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`
    : `${p(Math.floor(s / 60))}:${p(s % 60)}`;
}

type NotePiece = { start: number; end: number; speaker?: number };

// Split existing ASR windows only at changes of voice. Preserve every sample including gaps
// and never duplicate overlapping speech or infer a person's name from the transcript.
export function speakerPieces(windows: NotePiece[], turns: unknown): NotePiece[] {
  if (
    !Array.isArray(turns) ||
    !turns.length ||
    turns.length > 15000 ||
    !turns.every(
      (t) =>
        Array.isArray(t) &&
        t.length === 3 &&
        t.every(Number.isSafeInteger) &&
        t[0] >= 0 &&
        t[1] > t[0] &&
        t[2] >= 1,
    )
  )
    return windows;
  const changes: { at: number; id: number }[] = [];
  let last = 0;
  for (const [start, end, id] of turns) {
    const prev = changes.at(-1);
    if (!prev || prev.id !== id) changes.push({ at: prev ? Math.round((start + last) / 2) : 0, id });
    last = Math.max(last, end);
  }
  const out: NotePiece[] = [];
  let i = 0;
  for (const window of windows) {
    let begin = window.start;
    while (i + 1 < changes.length && changes[i + 1].at <= begin) i++;
    while (i + 1 < changes.length && changes[i + 1].at < window.end) {
      const at = changes[i + 1].at;
      if (at > begin) out.push({ start: begin, end: at, speaker: changes[i].id });
      begin = Math.max(begin, at);
      i++;
    }
    out.push({ start: begin, end: window.end, speaker: changes[i].id });
  }
  return out;
}

/** Desktop's transcript shape: paragraphs that start with `[mm:ss]`, a new one about every 2 minutes. */
export function joinTranscript(pieces: { start: number; text: string }[]): string {
  const paragraphs: { start: number; texts: string[] }[] = [];
  for (const piece of pieces) {
    const text = piece.text.trim();
    if (!text) continue;
    const last = paragraphs.at(-1);
    const seconds = piece.start / RATE;
    if (last && Math.floor(seconds / PARAGRAPH_SECONDS) === Math.floor(last.start / PARAGRAPH_SECONDS))
      last.texts.push(text);
    else paragraphs.push({ start: seconds, texts: [text] });
  }
  return paragraphs.map((p) => `[${clock(p.start)}]\n${p.texts.join(' ')}`).join('\n\n');
}

/**
 * sherpa-onnx-offline writes each file's path to stderr and its result, one JSON line per file in the order the files
 * were given, to stdout (measured on the server 2026-12-05: 8 files, 8 paths on stderr, 8 JSON lines on stdout).
 * One text per file, put through Desktop's normalizeThaiAsrText (passed in), or null when the count is off.
 */
export function resultsOf(
  stdout: string,
  count: number,
  normalize: (text: string) => string,
): string[] | null {
  const texts: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed?.text !== 'string') continue;
      texts.push(normalize(parsed.text));
    } catch {
      return null;
    }
  }
  return texts.length === count ? texts : null;
}

const KNOWN = new Set([
  'ASR_MODEL_UNAVAILABLE',
  'AUDIO_FORMAT_INVALID',
  'AUDIO_TOO_LARGE',
  'AUDIO_EMPTY',
  'AUDIO_TRANSCRIPTION_FAILED',
  'WHISPER_NOT_INSTALLED',
  'WHISPER_CHECKSUM_FAILED',
  'CANCELLED',
]);
const codeOf = (error: unknown) => {
  const message = error instanceof Error ? error.message : '';
  return KNOWN.has(message) ? message : 'AUDIO_TRANSCRIPTION_FAILED';
};

/**
 * POST /transcribe with the recording as the body answers one JSON line per batch read
 * (`{"type":"progress","chunk":…,"totalChunks":…,"percent":…}`) and then
 * `{"type":"done","transcript":…,"durationSec":…,"truncated":…}` or `{"type":"error","code":…}`.
 * Closing the request stops the reading. GET /health answers `{ ok: true, busy, model, models }`: the default model
 * and every installed one. The header `X-Step-Asr-Model` asks for an installed model other than the default (the
 * administrator's choice); an unknown or uninstalled one is refused with ASR_MODEL_UNAVAILABLE before any audio is
 * sent, so the Gateway can ask again without it.
 */
export function asrServer(options: {
  read: Reader;
  /** Other installed models, by name, that a request may ask for. */
  others?: Record<string, Reader>;
  convert?: Converter;
  workDir: string;
  speakers?: (wav: string, signal: AbortSignal) => Promise<unknown>;
  maxBytes?: number;
  batch?: number;
  model?: string;
}): Server {
  const convert = options.convert ?? ffmpegConvert;
  const maxBytes = options.maxBytes ?? MAX_AUDIO_BYTES;
  const batch = options.batch ?? BATCH;
  let busy = false;

  async function transcribe(req: IncomingMessage, res: ServerResponse) {
    const declared = Number(req.headers['content-length'] ?? NaN);
    if (Number.isFinite(declared) && declared > maxBytes)
      return answer(res, 413, { code: 'AUDIO_TOO_LARGE' });
    const asked = String(req.headers[ASR_MODEL_HEADER] ?? '').trim();
    const read =
      !asked || asked === options.model
        ? options.read
        : Object.hasOwn(options.others ?? {}, asked)
          ? options.others![asked]
          : undefined;
    if (!read) return answer(res, 400, { code: 'ASR_MODEL_UNAVAILABLE' });
    if (busy) return answer(res, 503, { code: 'ASR_BUSY' });
    busy = true;
    if (req.headers.expect?.toLowerCase() === '100-continue') res.writeContinue();
    const controller = new AbortController();
    const stop = () => {
      if (!res.writableFinished) controller.abort();
    };
    res.on('close', stop);
    const work = join(options.workDir, 'job-' + randomUUID());
    try {
      await mkdir(work, { recursive: true, mode: 0o700 });
      const input = join(work, 'in');
      const output = join(work, 'out.wav');
      let size = 0;
      const cap = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length;
          done(size > maxBytes ? new Error('AUDIO_TOO_LARGE') : null, chunk);
        },
      });
      try {
        await pipeline(req, cap, createWriteStream(input, { flags: 'wx', mode: 0o600 }));
      } catch (error) {
        if (codeOf(error) === 'AUDIO_TOO_LARGE') return refuse(req, res, 413, 'AUDIO_TOO_LARGE');
        throw error;
      }
      if (size < 12) return answer(res, 400, { code: 'AUDIO_EMPTY' });

      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      const line = (value: unknown) => {
        if (!res.writableEnded) res.write(JSON.stringify(value) + '\n');
      };
      try {
        // One second past the hour tells a longer file apart from one exactly an hour long.
        await convert(input, output, MAX_AUDIO_SECONDS + 1, controller.signal);
        await rm(input, { force: true });
        const all = pcmOf(await readFile(output));
        if (!all) throw new Error('AUDIO_FORMAT_INVALID');
        const truncated = all.length > MAX_AUDIO_SECONDS * RATE;
        const samples = truncated ? all.subarray(0, MAX_AUDIO_SECONDS * RATE) : all;
        let segments: NotePiece[] = segmentsOf(samples).filter((s) => !s.silent);
        if (segments.length && req.headers['x-step-note'] === '1' && options.speakers && !truncated) {
          const turns = await options.speakers(output, controller.signal).catch(() => null);
          controller.signal.throwIfAborted();
          segments = speakerPieces(segments, turns);
        }
        await rm(output, { force: true });
        if (!segments.length) throw new Error('AUDIO_EMPTY');
        const batches = Math.ceil(segments.length / batch);
        const texts: string[] = [];
        for (let b = 0; b < batches; b++) {
          controller.signal.throwIfAborted();
          const part = segments.slice(b * batch, (b + 1) * batch);
          const got = await read(
            part.map((s) => wavOf(samples.subarray(s.start, s.end))),
            controller.signal,
          );
          if (got.length !== part.length) throw new Error('AUDIO_TRANSCRIPTION_FAILED');
          texts.push(...got);
          line({
            type: 'progress',
            chunk: b + 1,
            totalChunks: batches,
            percent: Math.round(((b + 1) / batches) * 100),
          });
        }
        const transcript = segments[0].speaker
          ? segments
              .map((s, i) =>
                texts[i].trim()
                  ? '[' + clock(s.start / RATE) + '] ผู้พูด ' + s.speaker + '\n' + texts[i].trim()
                  : '',
              )
              .filter(Boolean)
              .join('\n\n')
          : joinTranscript(segments.map((s, i) => ({ start: s.start, text: texts[i] })));
        if (!transcript) throw new Error('AUDIO_TRANSCRIPTION_FAILED');
        line({
          type: 'done',
          transcript,
          durationSec: Math.round(samples.length / RATE),
          truncated,
          ...(asked || options.model ? { model: asked || options.model } : {}),
        });
      } catch (error) {
        line({ type: 'error', code: controller.signal.aborted ? 'CANCELLED' : codeOf(error) });
      }
      // The working folder goes before the answer ends, so nothing of the recording outlives the request.
      await rm(work, { recursive: true, force: true }).catch(() => {});
      res.end();
    } finally {
      res.off('close', stop);
      busy = false;
      await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? '/', 'http://asr').pathname;
    if (req.method === 'GET' && path === '/health')
      return answer(res, 200, {
        ok: true,
        busy,
        ...(options.model
          ? { model: options.model, models: [options.model, ...Object.keys(options.others ?? {})] }
          : {}),
      });
    if (req.method === 'POST' && path === '/transcribe')
      return void transcribe(req, res).catch(() => {
        if (!res.headersSent) answer(res, 500, { code: 'AUDIO_TRANSCRIPTION_FAILED' });
        else res.end();
      });
    answer(res, 404, { code: 'NOT_FOUND' });
  };
  return createServer(handle).on('checkContinue', handle);
}

/** Answers only after the sender has finished sending, so the sender is never cut off mid-write. */
function refuse(req: IncomingMessage, res: ServerResponse, status: number, code: string) {
  const reply = () => answer(res, status, { code });
  if (req.readableEnded || req.destroyed) return reply();
  req.on('end', reply);
  req.on('error', () => res.destroy());
  req.resume();
}

function answer(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
