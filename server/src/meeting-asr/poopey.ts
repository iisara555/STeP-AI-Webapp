// Paxa PoopeyASR 50M ONNX INT8 (Paxa Labs / PyThaiNLP,
// https://huggingface.co/pythainlp/pythaiasr-paxa-poopeyasr-50m-onnx, CC BY-SA 4.0) via pure NumPy + ONNX Runtime
// (`poopey_runner.py`). All model weights and config are pinned by exact byte size and SHA-256.
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadSha256Verified } from '../../../harness/desktop/electron/local-whisper.ts';
import type { Reader } from './service.ts';
import { readWithWorker, sameFile, VisaiWorker } from './visai.ts';

export const POOPEY_MODEL = 'paxa-poopeyasr-50m-int8';
export const POOPEY_MODEL_REVISION = '59dc57be3c56be657fcafa72cbf0951a9038e3cb';

type Pinned = readonly [path: string, sha256: string, bytes: number];

const MODEL_BASE = `https://huggingface.co/pythainlp/pythaiasr-paxa-poopeyasr-50m-onnx/resolve/${POOPEY_MODEL_REVISION}`;
export const POOPEY_MODEL_FILES: readonly Pinned[] = [
  ['config.json', '78358f5c3641330c906baa889367943c5d7d145d3c88a234f4112a7b24c4ca4b', 1_109],
  ['front.fp32.onnx', '555d29d5c69e048fbc3c33ed23375638d245dfec1493da6d5c0edb9926233b28', 1_615_657],
  ['pos.fp32.onnx', '94ae5f8ba1491bf4c3bea9b5229bf993636f1ed3484e5998e4cdebb6677c1367', 1_146_067],
  ['cut.fp32.onnx', '5de13f6d64a6483872cb107cba45ba9d15ef95c1852b2797618cc69d587b3552', 5_254_751],
  ['frame_encoder.int8.onnx', '1bf00da2300473c3f8091a259a18afd3a764c59003057a7be7c2371fb0983192', 14_459_287],
  [
    'syllable_reader.int8.onnx',
    '56414283640ddf05bcf035c879ee6d9b4537d8dce3c0e244784dcadc86a37ad7',
    34_775_520,
  ],
];

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), 'poopey_runner.py');
const folderOf = (root: string) => join(root, POOPEY_MODEL);
const modelDir = (root: string) => join(folderOf(root), 'model');

/** Every pinned INT8 ONNX model graph and config is present with its exact size and SHA-256; throws otherwise. */
export async function verifyPoopey(root: string) {
  const dir = modelDir(root);
  for (const [path, sha256, bytes] of POOPEY_MODEL_FILES)
    if (!(await sameFile(join(dir, path), sha256, bytes))) throw new Error('WHISPER_CHECKSUM_FAILED');
}

/** Downloads the pinned Paxa PoopeyASR 50M INT8 model into a staging folder, then swaps it in whole. */
export async function installPoopey(root: string, log: (line: string) => void = () => {}) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (
    await verifyPoopey(root).then(
      () => true,
      () => false,
    )
  )
    return;
  const stage = await mkdtemp(join(root, '.poopey-'));
  try {
    for (const [path, sha256, bytes] of POOPEY_MODEL_FILES) {
      const destPath = join(stage, 'model', path);
      await mkdir(dirname(destPath), { recursive: true, mode: 0o700 });
      log(`model ${path}`);
      await downloadSha256Verified({ url: `${MODEL_BASE}/${path}`, sha256, maxBytes: bytes, destPath });
    }
    await rm(folderOf(root), { recursive: true, force: true });
    await rename(stage, folderOf(root));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export function poopeyWorker(root: string, python: string, threads: number, idleMs?: number) {
  return new VisaiWorker(
    { python, args: ['-I', '-B', '-X', 'utf8', RUNNER, modelDir(root), String(threads)] },
    idleMs,
  );
}

export async function poopeyReader(root: string, python: string, threads: number): Promise<Reader> {
  await verifyPoopey(root);
  return readWithWorker(poopeyWorker(root, python, threads), 'poopey-');
}
