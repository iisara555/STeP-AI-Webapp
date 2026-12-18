// The meeting transcription service (service.ts, docs/meeting-audio.md), run in deploy/thai-asr.
//   --install            install the selected model in STEP_ASR_ENGINE (SHA-256 checked); needs the network once
//   STEP_ASR_MODEL       paxa-poopeyasr-50m-int8 (default, poopey.ts), visai-openspeech-beam4 (visai.ts),
//                        or typhoon-asr-realtime (Desktop's installer)
//   STEP_ASR_PYTHON      the Python with onnxruntime for PoopeyASR / VISAI (default /opt/visai-venv/bin/python)
//   (no argument)        serve on the Unix socket STEP_ASR_SOCKET; the engine folder may be read-only
//   STEP_ASR_ENGINE      the installed engine (default /opt/asr)
//   STEP_ASR_SOCKET      the socket the Gateway calls (default /run/asr/asr.sock)
//   STEP_ASR_THREADS     threads per reading (default 4: 8 measured no faster on the server)
import { createHash } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createReadStream } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LOCAL_WHISPER_MODELS,
  LocalWhisperManager,
  normalizeThaiAsrText,
} from '../../../harness/desktop/electron/local-whisper.ts';
import { installPoopey, POOPEY_MODEL, poopeyReader } from './poopey.ts';
import { asrServer, resultsOf, type Reader } from './service.ts';
import { installVisai, VISAI_MODEL, visaiReader } from './visai.ts';

const MODEL = 'typhoon-asr-realtime' as const;
const selectedModel = process.env.STEP_ASR_MODEL || POOPEY_MODEL;
if (selectedModel !== POOPEY_MODEL && selectedModel !== VISAI_MODEL && selectedModel !== MODEL)
  throw new Error('INVALID_ASR_MODEL');
const root = process.env.STEP_ASR_ENGINE || '/opt/asr';
const socket = process.env.STEP_ASR_SOCKET || '/run/asr/asr.sock';
const threads = Math.max(1, Math.min(16, Number(process.env.STEP_ASR_THREADS) || 4));
const spec = LOCAL_WHISPER_MODELS[MODEL];
const modelDir = join(root, 'models', MODEL);
const runtime = join(root, 'runtime-sherpa');
const binary = join(runtime, 'bin', 'sherpa-onnx-offline');

if (process.argv.includes('--install')) {
  if (selectedModel === POOPEY_MODEL) await installPoopey(root, console.log);
  else if (selectedModel === VISAI_MODEL) await installVisai(root, console.log);
  else {
    const manager = new LocalWhisperManager(root, () => ({ features: { localWhisper: true } }) as never);
    await manager.install(MODEL, (p) => console.log(`${p.phase} ${p.percent ?? ''}`.trim()));
  }
  console.log('ติดตั้งตัวถอดเสียงแล้ว');
  process.exit(0);
}

async function sha256(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function typhoonReader(): Promise<Reader> {
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  if (
    manifest.modelId !== MODEL ||
    !manifest.runtimeSha256 ||
    (await sha256(binary)) !== manifest.runtimeSha256
  ) {
    console.error('ตัวถอดเสียงยังไม่ได้ติดตั้งหรือไฟล์ไม่ตรง: รัน --install ใหม่');
    process.exit(2);
  }
  for (const file of spec.files)
    if ((await sha256(join(modelDir, file.fileName))) !== file.sha256) {
      console.error('ไฟล์โมเดลไม่ตรงกับที่ Desktop กำหนด: รัน --install ใหม่');
      process.exit(2);
    }

  return async (pieces, signal) => {
    const work = await mkdtemp(join(tmpdir(), 'read-'));
    try {
      const paths = pieces.map((_, i) => join(work, `${i}.wav`));
      await Promise.all(pieces.map((wav, i) => writeFile(paths[i], wav, { mode: 0o600 })));
      const output = await new Promise<string>((resolve, reject) => {
        const child = spawn(
          binary,
          [
            `--encoder=${join(modelDir, 'encoder.int8.onnx')}`,
            `--decoder=${join(modelDir, 'decoder.int8.onnx')}`,
            `--joiner=${join(modelDir, 'joiner.int8.onnx')}`,
            `--tokens=${join(modelDir, 'tokens.txt')}`,
            '--model-type=nemo_transducer',
            `--num-threads=${threads}`,
            ...paths,
          ],
          {
            cwd: work,
            env: { PATH: '/usr/bin:/bin', LD_LIBRARY_PATH: join(runtime, 'lib') },
            stdio: ['ignore', 'pipe', 'pipe'],
            signal,
            timeout: 10 * 60_000,
          },
        );
        // Only stdout holds the results; stderr (paths and progress) is drained and dropped.
        let text = '';
        child.stdout.on('data', (chunk: Buffer) => {
          if (text.length < 2_000_000) text += chunk.toString('utf8');
        });
        child.stderr.resume();
        child.on('error', () =>
          reject(new Error(signal.aborted ? 'CANCELLED' : 'AUDIO_TRANSCRIPTION_FAILED')),
        );
        child.on('close', (code) =>
          code === 0
            ? resolve(text)
            : reject(new Error(signal.aborted ? 'CANCELLED' : 'AUDIO_TRANSCRIPTION_FAILED')),
        );
      });
      const texts = resultsOf(output, paths.length, normalizeThaiAsrText);
      if (!texts) throw new Error('AUDIO_TRANSCRIPTION_FAILED');
      return texts;
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  };
}

const python = process.env.STEP_ASR_PYTHON || '/opt/visai-venv/bin/python';
const read =
  selectedModel === POOPEY_MODEL
    ? await poopeyReader(root, python, threads)
    : selectedModel === VISAI_MODEL
      ? await visaiReader(root, python, threads)
      : await typhoonReader();

await unlink(socket).catch(() => {});
const server = asrServer({
  read,
  workDir: tmpdir(),
  model: selectedModel,
  ...(process.env.STEP_ASR_SPEAKERS === 'on'
    ? {
        speakers: async (wav: string, signal: AbortSignal) => {
          const { stdout } = await promisify(execFile)(
            process.env.STEP_ASR_PYTHON || '/opt/visai-venv/bin/python',
            [fileURLToPath(new URL('./speakers.py', import.meta.url)), wav, join(root, 'speakers')],
            { signal, timeout: 600000, maxBuffer: 1024 * 1024 },
          );
          return JSON.parse(stdout);
        },
      }
    : {}),
});
server.listen(socket, async () => {
  // The Gateway runs as another user in the same group (compose `user`); nobody else reaches the folder.
  await chmod(socket, 0o660);
  console.log('ตัวถอดเสียงพร้อม');
});
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => server.close(() => process.exit(0)));
