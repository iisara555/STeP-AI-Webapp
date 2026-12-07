import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  downloadSha256Verified,
  normalizeThaiAsrText,
} from '../../../harness/desktop/electron/local-whisper.ts';
import { resultsOf, type Reader } from './service.ts';

export const OPENTHAI_MODEL = 'openthai-2.1-asr-edge';
// Official iApp TDT export. Both ONNX graphs and the executable reference runner are pinned.
const BASE =
  'https://huggingface.co/iapp/OpenThai2.1-ASR-Edge-20261205/resolve/2fd39c2f1e6fc91251b769367c529edb165db154/onnx';
const FILES = [
  ['encoder.onnx', '8a0ea0e3d1b840b69cbc2feeabbf00e11a7c15ca9acc5928b88788cdaa7917e1', 120_000_000],
  ['decoder_joint.onnx', 'e6639872668e2707c9af28f59abca759940e5b5d308972df3fa077d25456c9e2', 30_000_000],
  ['frontend.npz', '905b756e42cb3209653588a3f2a35e0f54e7382dfc37c81154526c905742020a', 100_000],
  ['tokenizer.model', 'c822212df292d1f21ed12733a45e5c6dc646e9cb566026f88f47ec7827b6f3a6', 100_000],
  ['meta.json', '22a041ce7206149c640053c78f77f450bf4eea01fe0b26c244e3e8d884fa143c', 10_000],
  ['edge_onnx.py', 'f14f74e03e9c8646b0ec6a75eadae9dd119a0129421f17e7a53b7658f9c28ba5', 30_000],
] as const;

const RUNNER = `
import json, pathlib, runpy, sys, wave
import numpy as np
folder = pathlib.Path(sys.argv[1])
edge = runpy.run_path(str(folder / "edge_onnx.py"))["EdgeASR"]
model = edge(str(folder), head="tdt", threads=int(sys.argv[2]))
for path in sys.argv[3:]:
    with wave.open(path, "rb") as audio:
        samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2").astype(np.float32) / 32768
    print(json.dumps({"text": model.transcribe(samples)}, ensure_ascii=False))
`;

export async function verifyOpenThai(folder: string) {
  for (const [name, expected, limit] of FILES) {
    const path = join(folder, name);
    const info = await lstat(path);
    if (!info.isFile() || !info.size || info.size > limit) throw new Error('WHISPER_CHECKSUM_FAILED');
    const hash = createHash('sha256');
    for await (const part of createReadStream(path)) hash.update(part);
    if (hash.digest('hex') !== expected) throw new Error('WHISPER_CHECKSUM_FAILED');
  }
}

export async function installOpenThai(root: string) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const folder = join(root, OPENTHAI_MODEL);
  if (
    await verifyOpenThai(folder).then(
      () => true,
      () => false,
    )
  )
    return;
  const stage = await mkdtemp(join(root, '.openthai-'));
  try {
    for (const [name, sha256, maxBytes] of FILES) {
      await downloadSha256Verified({ url: `${BASE}/${name}`, sha256, maxBytes, destPath: join(stage, name) });
    }
    await rm(folder, { recursive: true, force: true });
    await rename(stage, folder);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function openThaiReader(root: string, python: string, threads: number): Promise<Reader> {
  const folder = join(root, OPENTHAI_MODEL);
  await verifyOpenThai(folder);
  return async (pieces, signal) => {
    const work = await mkdtemp(join(tmpdir(), 'openthai-'));
    try {
      const paths = pieces.map((_, i) => join(work, `${i}.wav`));
      await Promise.all(pieces.map((wav, i) => writeFile(paths[i], wav, { mode: 0o600 })));
      const stdout = await new Promise<string>((resolve, reject) => {
        const child = spawn(
          python,
          ['-I', '-X', 'utf8', '-B', '-c', RUNNER, folder, String(threads), ...paths],
          {
            cwd: work,
            env: { PATH: '/usr/bin:/bin', OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' },
            stdio: ['ignore', 'pipe', 'ignore'],
            signal,
            timeout: 120_000,
          },
        );
        const decoder = new StringDecoder('utf8');
        let output = '';
        child.stdout.on('data', (chunk: Buffer) => {
          if (output.length > 2_000_000) return;
          output += decoder.write(chunk);
          if (output.length > 2_000_000) child.kill();
        });
        child.on('error', () => {});
        child.on('close', (code) => {
          if (code === 0 && output.length <= 2_000_000) resolve(output + decoder.end());
          else reject(new Error('AUDIO_TRANSCRIPTION_FAILED'));
        });
      });
      const texts = resultsOf(stdout, paths.length, normalizeThaiAsrText);
      if (!texts) throw new Error('AUDIO_TRANSCRIPTION_FAILED');
      return texts;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  };
}
