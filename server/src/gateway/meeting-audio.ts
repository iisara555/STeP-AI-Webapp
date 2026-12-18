// Meeting transcription in Cloud Workspace, as STeP Desktop's "อัดเสียงประชุม" does (docs/meeting-audio.md). The
// web sends the recording (or an audio file) once; it waits here, readable by the service user only, until the
// organization's transcriber on this machine (server/src/meeting-asr) reads it, one recording at a
// time. The transcript is saved as a file in the person's Workspace, in Desktop's transcript layout, and the
// recording is deleted as soon as it has been read, cancelled or has failed. Nothing about the audio or the words
// goes to the audit or the log.
import { NOTE_CHARS } from '../../../packages/harness-core/src/ai-note.ts';
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { request, type IncomingMessage } from 'node:http';
import { extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { ASR_MODEL_HEADER } from '../meeting-asr/models.ts';
import { pcmOf } from '../meeting-asr/service.ts';
import type { Audit } from './audit.ts';
import type { FileStore, StoredFile } from './files.ts';
import { GatewayError } from './runs.ts';

export type MeetingAudioStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export type MeetingAudioJob = {
  id: string;
  workspaceId: string;
  status: MeetingAudioStatus;
  /** Recordings waiting before this one; only while queued. */
  ahead?: number;
  progress?: { chunk: number; totalChunks: number; percent: number };
  /** The transcript as saved in the Workspace. */
  file?: StoredFile;
  /** Plain text returned only to the person dictating a chat message. */
  text?: string;
  durationSec?: number;
  /** The recording ran past an hour; only the first hour was read. */
  truncated?: boolean;
  code?: string;
  createdAt: string;
  finishedAt?: string;
};

type Job = MeetingAudioJob & {
  ownerId: string;
  path: string;
  bytes: number;
  /** The person's own file name, for a picked file; a recording has none. */
  source?: string;
  dictation: boolean;
  note: boolean;
  controller: AbortController;
  cancelling?: Promise<void>;
};

/** Answers the transcriber gives, one JSON line each. */
type Line =
  | { type: 'progress'; chunk: number; totalChunks: number; percent: number }
  | { type: 'done'; transcript: string; durationSec: number; truncated: boolean }
  | { type: 'error'; code: string };

/** Sends the recording to the transcriber; yields its answers. Tests replace it. */
export type Transcribe = (
  audio: Readable,
  bytes: number,
  signal: AbortSignal,
  note?: boolean,
  /** An installed model other than the transcriber's default (the administrator's choice). */
  model?: string,
) => AsyncIterable<Line>;

/** The transcriber's GET /health: its default model and every installed one. */
export type AsrHealth = { ok: boolean; busy: boolean; model?: string; models: string[] };

export type MeetingAudioOptions = {
  dataRoot: string;
  files: FileStore;
  /** The transcriber's Unix socket (STEP_ASR_SOCKET); without it nothing can be transcribed here. */
  socket?: string;
  transcribe?: Transcribe;
  /** Reads the transcriber's health; tests replace it. Defaults to GET /health over `socket`. */
  health?: () => Promise<AsrHealth | null>;
  /** The model the administrator chose (admin page), read when each recording starts; empty = default. */
  model?: () => string | null | undefined;
  audit?: Audit;
  /** Largest recording accepted: an hour from a phone at a high bitrate. */
  maxBytes?: number;
  /** Minutes of audio one person may have read a day (STEP_ASR_MINUTES_PER_DAY). */
  minutesPerDay?: number;
  /** Recordings waiting at once across everyone. */
  queueLimit?: number;
  now?: () => number;
  /** Called after a non-dictation meeting transcript file has been saved (metadata only, never transcript text). */
  onTranscriptSaved?: (event: {
    userId: string;
    workspaceId: string;
    fileName: string;
    durationSec: number;
    truncated: boolean;
  }) => void | Promise<void>;
};

export const MEETING_AUDIO_MAX_BYTES = 200 * 1024 * 1024;
const DICTATION_MAX_BYTES = 60 * 16_000 * 2 + 44;
const KEEP_DICTATION_MS = 5 * 60_000;
export const DEFAULT_MINUTES_PER_DAY = 240;
const QUEUE_LIMIT = 10;
const ASR_TIMEOUT_MS = 15 * 60_000;
const ASR_BUSY_WAIT_MS = 15_000;
const ASR_BUSY_RETRY_MS = 250;
/** Finished jobs answer status reads this long, so a tab that was asleep still finds its transcript. */
const KEEP_FINISHED_MS = 6 * 60 * 60_000;
const ID = /^aud_[0-9a-f]{32}$/;
/** Recording types the web and phones make; ffmpeg in the transcriber reads them all. */
const AUDIO_TYPES: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'video/webm': 'webm',
  'video/mp4': 'm4a',
};
export const AUDIO_EXTENSIONS = new Set(['webm', 'ogg', 'm4a', 'aac', 'mp3', 'wav', 'flac', 'mp4']);

/** The extension a recording of this type or name is saved under, or AUDIO_UNSUPPORTED. */
export function audioExtension(type: string, name = ''): string {
  const base = type.split(';')[0].trim().toLowerCase();
  if (AUDIO_TYPES[base]) return AUDIO_TYPES[base];
  const ext = extname(name).slice(1).toLowerCase();
  if (AUDIO_EXTENSIONS.has(ext)) return ext === 'mp4' ? 'm4a' : ext;
  throw new GatewayError('AUDIO_UNSUPPORTED');
}

/** The transcriber over its Unix socket: POST /transcribe, one JSON line per answer. */
export function socketTranscribe(socketPath: string): Transcribe {
  return async function* (audio, bytes, signal, note, model) {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(
        {
          socketPath,
          path: '/transcribe',
          method: 'POST',
          // One request per recording; nothing to keep open between them.
          agent: false,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(bytes),
            Expect: '100-continue',
            ...(note ? { 'X-Step-Note': '1' } : {}),
            ...(model ? { [ASR_MODEL_HEADER]: model } : {}),
          },
          signal,
        },
        resolve,
      );
      req.on('error', () => reject(new GatewayError(signal.aborted ? 'CANCELLED' : 'ASR_UNAVAILABLE')));
      audio.on('error', () => req.destroy());
      req.once('continue', () => audio.pipe(req));
      req.flushHeaders();
    });
    response.on('error', () => {});
    response.setEncoding('utf8');
    if (response.statusCode !== 200) {
      let body = '';
      for await (const chunk of response) if (body.length < 4096) body += chunk;
      let code = 'ASR_UNAVAILABLE';
      try {
        const parsed = JSON.parse(body);
        if (typeof parsed?.code === 'string') code = parsed.code;
      } catch {
        // Keep ASR_UNAVAILABLE.
      }
      throw new GatewayError(code);
    }
    let buffer = '';
    for await (const chunk of response) {
      buffer += chunk;
      if (buffer.length > 4 * 1024 * 1024) throw new GatewayError('AUDIO_TRANSCRIPTION_FAILED');
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const raw = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (raw) yield JSON.parse(raw) as Line;
      }
    }
  };
}

/** GET /health over the transcriber's socket; null when it does not answer within 3 seconds. */
export function socketHealth(socketPath: string): () => Promise<AsrHealth | null> {
  return () =>
    new Promise((resolve) => {
      const req = request(
        { socketPath, path: '/health', method: 'GET', agent: false, timeout: 3000 },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            if (body.length < 4096) body += chunk;
          });
          res.on('end', () => {
            try {
              const parsed = JSON.parse(body);
              resolve({
                ok: parsed?.ok === true,
                busy: parsed?.busy === true,
                ...(typeof parsed?.model === 'string' ? { model: parsed.model } : {}),
                models: Array.isArray(parsed?.models)
                  ? parsed.models.filter((m: unknown): m is string => typeof m === 'string').slice(0, 20)
                  : typeof parsed?.model === 'string'
                    ? [parsed.model]
                    : [],
              });
            } catch {
              resolve(null);
            }
          });
          res.on('error', () => resolve(null));
        },
      );
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve(null));
      req.end();
    });
}

/** Desktop's transcript layout (harness/desktop/electron/meeting-audio.ts formatMeetingTranscript). */
export function transcriptDocument(input: {
  title: string;
  bytes: number;
  durationSec: number;
  truncated: boolean;
  transcript: string;
}) {
  const size =
    input.bytes >= 1024 * 1024
      ? `${(input.bytes / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(input.bytes / 1024))} KB`;
  const minutes = `${Math.floor(input.durationSec / 60)}:${String(Math.floor(input.durationSec % 60)).padStart(2, '0')}`;
  return [
    `[บทถอดความจากไฟล์เสียงประชุม: ${input.title}]`,
    `- ขนาดไฟล์เสียง: ${size}`,
    `- ระยะเวลาเสียง: ${minutes} นาที${input.truncated ? ' (ถอดเฉพาะชั่วโมงแรก)' : ''}`,
    '- ช่องทางถอดเสียง: ตัวถอดเสียงบนเครื่องขององค์กร',
    '- หมายเหตุ: ถอดข้อความอัตโนมัติจากไฟล์เสียง โปรดตรวจทานชื่อบุคคล ตัวเลข และมติให้ตรงกับข้อเท็จจริงก่อนนำไปเผยแพร่หรืออ้างอิง',
    '',
    '### เนื้อหาที่ถอดจากบันทึกเสียง',
    input.transcript.trim(),
    '',
  ].join('\n');
}

/** Bangkok time for file names, as staff read the clock. */
function stamp(at: number) {
  const d = new Date(at + 7 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}

export class MeetingAudioService {
  private readonly jobs = new Map<string, Job>();
  private readonly queue: Job[] = [];
  /** Reserves one place per person before reading any upload bytes. */
  private readonly activeActors = new Set<string>();
  private running?: Job;
  /** Minutes read per person per Bangkok day: `<owner>:<day>` → minutes. */
  private readonly minutes = new Map<string, number>();
  private readonly dir: string;
  private readonly transcribe?: Transcribe;
  private readonly readHealth?: () => Promise<AsrHealth | null>;
  private readonly maxBytes: number;
  private readonly minutesPerDay: number;
  private readonly queueLimit: number;
  private readonly now: () => number;
  private ready: Promise<void>;

  constructor(private readonly options: MeetingAudioOptions) {
    this.dir = join(options.dataRoot, 'meeting-audio');
    this.transcribe = options.transcribe ?? (options.socket ? socketTranscribe(options.socket) : undefined);
    this.readHealth = options.health ?? (options.socket ? socketHealth(options.socket) : undefined);
    this.maxBytes = options.maxBytes ?? MEETING_AUDIO_MAX_BYTES;
    this.minutesPerDay = options.minutesPerDay ?? DEFAULT_MINUTES_PER_DAY;
    this.queueLimit = options.queueLimit ?? QUEUE_LIMIT;
    this.now = options.now ?? Date.now;
    // Recordings left by a restart are never read: nobody is waiting for them any more.
    this.ready = mkdir(this.dir, { recursive: true, mode: 0o700 })
      .then(() => readdir(this.dir))
      .then((names) => Promise.all(names.map((n) => rm(join(this.dir, n), { force: true }))))
      .then(() => {});
  }

  get available() {
    return Boolean(this.transcribe);
  }

  /** The transcriber's default and installed models, for the administrator; null when it does not answer. */
  async health(): Promise<AsrHealth | null> {
    return this.readHealth ? this.readHealth().catch(() => null) : null;
  }

  private day() {
    return new Date(this.now() + 7 * 3600_000).toISOString().slice(0, 10);
  }

  /** Whether transcription is offered here, and the minutes this person has left today. */
  status(actor: string) {
    const used = this.minutes.get(`${actor}:${this.day()}`) ?? 0;
    return { available: this.available, minutesLeft: Math.max(0, this.minutesPerDay - used) };
  }

  async start(
    actor: string,
    workspaceId: string,
    body: Readable & { headers?: IncomingMessage['headers'] },
    input: { type: string; name?: string; dictation?: boolean; note?: boolean },
  ): Promise<MeetingAudioJob> {
    if (!this.transcribe) throw new GatewayError('ASR_NOT_CONFIGURED');
    const ext = audioExtension(input.type, input.name);
    if (this.status(actor).minutesLeft <= 0) throw new GatewayError('QUOTA_DAILY_AUDIO');
    if (this.activeActors.has(actor)) throw new GatewayError('AUDIO_BUSY');
    if (this.activeActors.size >= this.queueLimit + Number(Boolean(this.running)))
      throw new GatewayError('ASR_QUEUE_FULL');
    const declared = Number(body.headers?.['content-length'] ?? NaN);
    const max = input.dictation ? Math.min(this.maxBytes, DICTATION_MAX_BYTES) : this.maxBytes;
    if (input.dictation && ext !== 'wav') throw new GatewayError('AUDIO_UNSUPPORTED');
    if (Number.isFinite(declared) && declared > max) throw new GatewayError('AUDIO_TOO_LARGE');
    this.activeActors.add(actor);
    const id = 'aud_' + randomBytes(16).toString('hex');
    const path = join(this.dir, `${id}.${ext}`);
    let size = 0;
    const cap = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        done(size > max ? new GatewayError('AUDIO_TOO_LARGE') : null, chunk);
      },
    });
    try {
      await this.ready;
      await pipeline(body, cap, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
      if (size < 12) throw new GatewayError('AUDIO_EMPTY');
      if (input.dictation && !pcmOf(await readFile(path))?.length)
        throw new GatewayError('AUDIO_FORMAT_INVALID');
    } catch (error) {
      try {
        await rm(path, { force: true });
      } finally {
        this.activeActors.delete(actor);
      }
      throw error instanceof GatewayError ? error : new GatewayError('UPLOAD_FAILED');
    }
    const job: Job = {
      id,
      ownerId: actor,
      workspaceId,
      status: 'queued',
      createdAt: new Date(this.now()).toISOString(),
      path,
      bytes: size,
      source: input.name ? input.name.slice(0, 120) : undefined,
      dictation: Boolean(input.dictation),
      note: Boolean(input.note && !input.dictation),
      controller: new AbortController(),
    };
    this.prune();
    this.jobs.set(id, job);
    this.queue.push(job);
    this.options.audit?.({ actor, action: 'meeting.transcribe', workspaceId, outcome: 'queued' });
    void this.pump();
    return this.view(job);
  }

  get(actor: string, id: string): MeetingAudioJob {
    return this.view(this.own(actor, id));
  }

  async cancel(actor: string, id: string): Promise<MeetingAudioJob> {
    const job = this.own(actor, id);
    if (job.status === 'queued') {
      if (!job.cancelling) {
        this.queue.splice(this.queue.indexOf(job), 1);
        job.cancelling = this.finish(job, { status: 'cancelled', code: 'CANCELLED' });
      }
      await job.cancelling;
    } else if (job.status === 'running') {
      job.controller.abort();
    }
    return this.view(job);
  }

  /** Cancels every queued or running transcription belonging to a revoked user. */
  async cancelUser(actor: string): Promise<number> {
    const active = [...this.jobs.values()].filter(
      (job) => job.ownerId === actor && (job.status === 'queued' || job.status === 'running'),
    );
    await Promise.all(active.map((job) => this.cancel(actor, job.id).catch(() => {})));
    return active.length;
  }

  private own(actor: string, id: string) {
    const job = ID.test(id) ? this.jobs.get(id) : undefined;
    // Someone else's recording reads as missing, never as forbidden.
    if (
      !job ||
      job.ownerId !== actor ||
      ((job.dictation || job.note) &&
        job.finishedAt &&
        this.now() - Date.parse(job.finishedAt) >= KEEP_DICTATION_MS)
    )
      throw new GatewayError('NOT_FOUND');
    return job;
  }

  private view(job: Job): MeetingAudioJob {
    const {
      ownerId: _o,
      path: _p,
      bytes: _b,
      source: _s,
      controller: _c,
      cancelling: _x,
      dictation: _d,
      note: _n,
      ...shown
    } = job;
    return job.status === 'queued'
      ? { ...shown, ahead: Math.max(0, this.queue.indexOf(job) + Number(Boolean(this.running))) }
      : shown;
  }

  private prune() {
    const cutoff = this.now() - KEEP_FINISHED_MS;
    for (const [id, job] of this.jobs)
      if (job.finishedAt && Date.parse(job.finishedAt) < cutoff) this.jobs.delete(id);
    const today = this.day();
    for (const key of this.minutes.keys()) if (!key.endsWith(today)) this.minutes.delete(key);
  }

  private async finish(job: Job, patch: Partial<MeetingAudioJob>) {
    // The audio goes first, so a job never reads as finished while its recording is still on disk.
    await rm(job.path, { force: true }).catch(() => {});
    Object.assign(job, patch, { finishedAt: new Date(this.now()).toISOString() });
    if (job.dictation || job.note) {
      const id = job.id;
      setTimeout(() => this.jobs.delete(id), KEEP_DICTATION_MS).unref();
    }
    delete job.progress;
    this.activeActors.delete(job.ownerId);
    this.options.audit?.({
      actor: job.ownerId,
      action: 'meeting.transcribe',
      workspaceId: job.workspaceId,
      outcome: job.status,
      ...(job.code ? { code: job.code } : {}),
    });
  }

  private async pump() {
    if (this.running) return;
    const job = this.queue.shift();
    if (!job) return;
    this.running = job;
    job.status = 'running';
    try {
      await this.read(job);
    } finally {
      this.running = undefined;
      void this.pump();
    }
  }

  private async read(job: Job) {
    const timeout = AbortSignal.timeout(ASR_TIMEOUT_MS);
    const signal = AbortSignal.any([job.controller.signal, timeout]);
    try {
      const done = await this.transcribeJob(job, signal);
      signal.throwIfAborted();
      if (!done?.transcript?.trim()) throw new GatewayError('AUDIO_TRANSCRIPTION_FAILED');
      const key = `${job.ownerId}:${this.day()}`;
      if (job.note) {
        // Return privately to the recorder. Never create an attachment or publish a Workspace event.
        this.minutes.set(key, (this.minutes.get(key) ?? 0) + Math.max(1, Math.ceil(done.durationSec / 60)));
        if (done.truncated || done.transcript.length > NOTE_CHARS) throw new GatewayError('NOTE_TOO_LONG');
        await this.finish(job, {
          status: 'done',
          text: done.transcript.trim(),
          durationSec: done.durationSec,
        });
        return;
      }
      if (job.dictation) {
        const text = done.transcript.replace(/^\[\d{2}:\d{2}\]\s*/gm, '').trim();
        if (!text || text.length > 20_000 || done.durationSec > 60 || done.truncated)
          throw new GatewayError('AUDIO_TRANSCRIPTION_FAILED');
        this.minutes.set(key, (this.minutes.get(key) ?? 0) + Math.max(1, Math.ceil(done.durationSec / 60)));
        await this.finish(job, { status: 'done', text, durationSec: done.durationSec });
        return;
      }
      const at = this.now();
      const title = job.source ?? `บันทึกเสียงประชุม-${stamp(Date.parse(job.createdAt))}`;
      const stem = job.source ? job.source.replace(/\.[^.]+$/, '') : `ถอดเสียงประชุม-${stamp(at)}`;
      const document = transcriptDocument({
        title,
        bytes: job.bytes,
        durationSec: done.durationSec,
        truncated: done.truncated,
        transcript: done.transcript,
      });
      const bytes = Buffer.from(document, 'utf8');
      const stream = Object.assign(Readable.from([bytes]), {
        headers: { 'content-length': String(bytes.length) },
      }) as unknown as IncomingMessage;
      const file = await this.options.files.save(
        job.ownerId,
        job.workspaceId,
        job.source ? `${stem} (ถอดเสียง).md` : `${stem}.md`,
        stream,
      );
      this.minutes.set(key, (this.minutes.get(key) ?? 0) + Math.ceil(done.durationSec / 60));
      await this.finish(job, {
        status: 'done',
        file,
        durationSec: done.durationSec,
        truncated: done.truncated,
      });
      void Promise.resolve(
        this.options.onTranscriptSaved?.({
          userId: job.ownerId,
          workspaceId: job.workspaceId,
          fileName: file.name,
          durationSec: done.durationSec,
          truncated: done.truncated,
        }),
      ).catch(() => {});
    } catch (error) {
      const cancelled = job.controller.signal.aborted;
      const code = cancelled
        ? 'CANCELLED'
        : !timeout.aborted && error instanceof GatewayError
          ? error.code
          : 'AUDIO_TRANSCRIPTION_FAILED';
      await this.finish(job, { status: cancelled ? 'cancelled' : 'failed', code });
    }
  }

  private async transcribeJob(job: Job, signal: AbortSignal) {
    const size = (await lstat(job.path)).size;
    const waitUntil = Date.now() + ASR_BUSY_WAIT_MS;
    // The choice applies from the next recording on; one already being read keeps its model to the end.
    let model = this.options.model?.() || undefined;
    for (;;) {
      signal.throwIfAborted();
      const audio = createReadStream(job.path);
      let done: Extract<Line, { type: 'done' }> | undefined;
      try {
        for await (const line of this.transcribe!(audio, size, signal, job.note, model)) {
          if (line.type === 'progress')
            job.progress = { chunk: line.chunk, totalChunks: line.totalChunks, percent: line.percent };
          else if (line.type === 'error') throw new GatewayError(line.code);
          else done = line;
        }
        return done;
      } catch (error) {
        // The chosen model is no longer installed there: read with the transcriber's default instead.
        if (
          model &&
          error instanceof GatewayError &&
          error.code === 'ASR_MODEL_UNAVAILABLE' &&
          !job.progress &&
          !done
        ) {
          model = undefined;
          continue;
        }
        // After cancellation the worker may still be releasing the previous recording.
        if (
          !(error instanceof GatewayError) ||
          error.code !== 'ASR_BUSY' ||
          job.progress ||
          done ||
          Date.now() >= waitUntil
        )
          throw error;
      } finally {
        audio.destroy();
      }
      await delay(ASR_BUSY_RETRY_MS, undefined, { signal, ref: false });
    }
  }
}
