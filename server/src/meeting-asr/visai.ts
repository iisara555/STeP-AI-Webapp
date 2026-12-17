// VISAI OpenSpeech (VISAI AI, https://huggingface.co/VISAI-AI/visai-openspeech-offline-flash-preview, CC BY-SA 4.0)
// in Performance mode: FastConformer encoder + attention decoder, beam 4, with punctuation and numbers as digits.
// It runs through VISAI's own ONNX runtime (github.com/visai-ai/visai-openspeech-inference-server, Apache-2.0)
// with Python and onnxruntime from the image (deploy/thai-asr/Dockerfile), driven by visai_runner.py.
// Measured 2026-12-11 on 100 FLEURS Thai test sentences (4 CPU threads): 7.6% character errors against Typhoon ASR's
// 13.6% (5.5% against 7.5% on the 70 sentences without numbers), about the same speed, about 4 GB of memory.
// The install step downloads only the graphs beam search needs (about 1.75 GB), every file pinned by SHA-256.
import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import {
  downloadSha256Verified,
  normalizeThaiAsrText,
} from '../../../harness/desktop/electron/local-whisper.ts';
import type { Reader } from './service.ts';

export const VISAI_MODEL = 'visai-openspeech-beam4';
export const VISAI_MODEL_REVISION = '3305a4c99d3a6d33aa0a28a1faa88b3fd78959f5';
export const VISAI_RUNTIME_COMMIT = '0e972c61dd02bb498faddd049de19e304f999ffe';

type Pinned = readonly [path: string, sha256: string, bytes: number];

const MODEL_BASE = `https://huggingface.co/VISAI-AI/visai-openspeech-offline-flash-preview/resolve/${VISAI_MODEL_REVISION}`;
export const VISAI_MODEL_FILES: readonly Pinned[] = [
  ['spec.json', 'dbffe1b3eb828259fae4aa581bc51bb5b897a01f63eadbfc13a003c4f6c802f2', 213_429],
  ['mel_stats.json', '0bcee66f50909bee5fdabd865bbbd427d3a32e194f4d09854c6808d06b4e847a', 3_468],
  ['tokenizer.model', '09932f3fff6cd869cc91de5bfb4f76599bff373e22bc1d26fe334a21dba3775f', 437_113],
  ['encoder5.fp32.onnx', '1968147fc2b1bb89e7d4e1cb6fed236a36dcccde36814104a5ec8277911fd514', 1_055_311_297],
  ['cross_kv3.fp32.onnx', '2be9d200a3e34daefee02a29148dabb9ea10e6fd6745de46437e091c75b5492d', 28_375_997],
  [
    'dec_prefill_topk.fp32.onnx',
    'f46af1f219ea55a4b7f7284cfae9f174327ce5e3c594015a79d5072b6fa23537',
    334_949_078,
  ],
  [
    'dec_lean_topk.fp32.onnx',
    '8fb822ff5c771cda95683aac03fa10119922fbac101d5abd6861e571b67ba293',
    334_897_157,
  ],
  ['gather.fp32.onnx', 'fa6b22c724a673a876d9ff99d037832537f0897ded6005156f810aa55871fcb6', 266],
  ['gather_layers.fp32.onnx', 'ee5e55d0741d660a9e3e4d3e17e53af6413c3657649a437147426f135624cdca', 1_305],
];

const RUNTIME_BASE = `https://raw.githubusercontent.com/visai-ai/visai-openspeech-inference-server/${VISAI_RUNTIME_COMMIT}`;
/** The modules the offline decoder and CTC engines import; the HTTP server, CLI and downloader are left out. */
export const VISAI_RUNTIME_FILES: readonly Pinned[] = [
  ['LICENSE', 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30', 11_358],
  ['speech_server/__init__.py', '40851e117501933af8532e5462419a2f5fb0612fa2146a71712fe48996784929', 68],
  ['speech_server/align.py', 'f9f9e242aea88da69d23872ad02b378df48c684eccba26544a3b74c0d1902549', 18_070],
  ['speech_server/audio.py', 'f109474b60c617e6c23baa42ad7c60308de435c44f8a36bd41d3f275bd550c39', 18_623],
  ['speech_server/boost.py', 'da3aa411aa66754c758b9054b9503e83ff581b346f2ffd763c7a7799155339dd', 20_251],
  ['speech_server/device.py', 'c4f3c3c3c10f43be37a3169aed9f8c4fd1e75aaed3c6de228c72f1eb89b37fdd', 4_311],
  ['speech_server/runtime.py', '0063e19344e60eee973dec758aa870e0d2630399312019d0b411affe3b2cebe0', 111_604],
  ['speech_server/spec.py', '3d70d8f6acc4bd50d9bfa9ff308bc93bf5bab6a88a6b95598b781ebc450daa4f', 6_445],
  ['speech_server/stream.py', 'ac76a8d7a3f68df2b78d02cc03d2d0037a0461e3bed23ecd4e2242ef5725510e', 28_258],
  ['speech_server/text.py', '0a3790b336c0ed552ff098462a8fbbf6c9441b31800a8ca2532ce64d6724a707', 695],
];

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), 'visai_runner.py');
const folderOf = (root: string) => join(root, VISAI_MODEL);
const modelDir = (root: string) => join(folderOf(root), 'model');
const runtimeDir = (root: string) => join(folderOf(root), 'runtime');

export async function sameFile(path: string, sha256: string, bytes: number) {
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile() || info.size !== bytes) return false;
  const hash = createHash('sha256');
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest('hex') === sha256;
}

/** Every pinned file is present with its size and SHA-256; throws otherwise. */
export async function verifyVisai(root: string) {
  for (const [dir, files] of [
    [modelDir(root), VISAI_MODEL_FILES],
    [runtimeDir(root), VISAI_RUNTIME_FILES],
  ] as const)
    for (const [path, sha256, bytes] of files)
      if (!(await sameFile(join(dir, path), sha256, bytes))) throw new Error('WHISPER_CHECKSUM_FAILED');
}

/** Downloads the pinned model graphs and runtime into a staging folder, then swaps it in whole. */
export async function installVisai(root: string, log: (line: string) => void = () => {}) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (
    await verifyVisai(root).then(
      () => true,
      () => false,
    )
  )
    return;
  const stage = await mkdtemp(join(root, '.visai-'));
  try {
    for (const [base, sub, files] of [
      [MODEL_BASE, 'model', VISAI_MODEL_FILES],
      [RUNTIME_BASE, 'runtime', VISAI_RUNTIME_FILES],
    ] as const)
      for (const [path, sha256, bytes] of files) {
        const destPath = join(stage, sub, path);
        await mkdir(dirname(destPath), { recursive: true, mode: 0o700 });
        log(`${sub} ${path}`);
        await downloadSha256Verified({ url: `${base}/${path}`, sha256, maxBytes: bytes, destPath });
      }
    await rm(folderOf(root), { recursive: true, force: true });
    await rename(stage, folderOf(root));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** The model stays loaded between readings and is let go after this long without one. */
const IDLE_MS = 10 * 60_000;
const START_MS = 3 * 60_000;
const READ_MS = 15 * 60_000;
const MAX_LINE = 4_000_000;

/**
 * One long-lived visai_runner.py: loading takes about 5 seconds and 3.5 GB, so it is paid once per busy spell, not
 * once per piece (a dictated chat message would otherwise wait for the load every time). Readings go one at a time.
 */
export class VisaiWorker {
  private child?: ChildProcess;
  private lines: string[] = [];
  private waiting?: (line: string | undefined) => void;
  private idle?: NodeJS.Timeout;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly command: { python: string; args: string[] },
    private readonly idleMs = IDLE_MS,
  ) {}

  read(paths: string[], signal: AbortSignal): Promise<string[]> {
    const run = this.queue.then(() => this.readNow(paths, signal));
    this.queue = run.catch(() => {});
    return run;
  }

  stop() {
    clearTimeout(this.idle);
    this.child?.kill('SIGKILL');
    this.child = undefined;
  }

  private async readNow(paths: string[], signal: AbortSignal) {
    signal.throwIfAborted();
    clearTimeout(this.idle);
    const onAbort = () => this.stop();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      if (!this.child) await this.start();
      this.child!.stdin!.write(JSON.stringify({ paths }) + '\n');
      const line = await this.next(READ_MS);
      const parsed = line ? JSON.parse(line) : undefined;
      const texts = parsed?.texts;
      if (!Array.isArray(texts) || texts.length !== paths.length || texts.some((t) => typeof t !== 'string'))
        throw new Error('AUDIO_TRANSCRIPTION_FAILED');
      return texts as string[];
    } catch {
      this.stop();
      throw new Error(signal.aborted ? 'CANCELLED' : 'AUDIO_TRANSCRIPTION_FAILED');
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (this.child) this.idle = setTimeout(() => this.stop(), this.idleMs).unref();
    }
  }

  private async start() {
    const child = spawn(this.command.python, this.command.args, {
      cwd: tmpdir(),
      env: { PATH: '/usr/bin:/bin', OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.lines = [];
    const decoder = new StringDecoder('utf8');
    let partial = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      partial += decoder.write(chunk);
      if (partial.length > MAX_LINE) return child.kill('SIGKILL');
      let at: number;
      while ((at = partial.indexOf('\n')) >= 0) {
        this.push(partial.slice(0, at));
        partial = partial.slice(at + 1);
      }
    });
    // Only stdout holds answers; stderr (the runtime's notes) is drained and dropped.
    child.stderr!.resume();
    child.stdin!.on('error', () => {});
    child.on('error', () => {});
    child.on('close', () => {
      if (this.child === child) this.child = undefined;
      this.waiting?.(undefined);
    });
    const ready = await this.next(START_MS);
    if (!ready || JSON.parse(ready)?.ready !== true) throw new Error('AUDIO_TRANSCRIPTION_FAILED');
  }

  private push(line: string) {
    if (!line.trim()) return;
    const waiting = this.waiting;
    if (waiting) {
      this.waiting = undefined;
      waiting(line);
    } else this.lines.push(line);
  }

  private next(ms: number) {
    const queued = this.lines.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (!this.child) return Promise.resolve(undefined);
    return new Promise<string | undefined>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting = undefined;
        resolve(undefined);
      }, ms);
      this.waiting = (line) => {
        clearTimeout(timer);
        this.waiting = undefined;
        resolve(line);
      };
    });
  }
}

export function visaiWorker(root: string, python: string, threads: number, idleMs?: number) {
  return new VisaiWorker(
    { python, args: ['-I', '-B', '-X', 'utf8', RUNNER, runtimeDir(root), modelDir(root), String(threads)] },
    idleMs,
  );
}

/** Writes 16 kHz mono WAV pieces to an owner-only folder, reads them with a worker, and deletes them. */
export function readWithWorker(worker: VisaiWorker, prefix = 'asr-'): Reader {
  return async (pieces, signal) => {
    const work = await mkdtemp(join(tmpdir(), prefix));
    try {
      const paths = pieces.map((_, i) => join(work, `${i}.wav`));
      await Promise.all(pieces.map((wav, i) => writeFile(paths[i], wav, { mode: 0o600 })));
      return (await worker.read(paths, signal)).map(normalizeThaiAsrText);
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  };
}

export async function visaiReader(root: string, python: string, threads: number): Promise<Reader> {
  await verifyVisai(root);
  return readWithWorker(visaiWorker(root, python, threads), 'visai-');
}
