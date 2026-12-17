export type GeneratedImageFormat = {
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  ext: '.png' | '.jpg' | '.webp';
};

export const MAX_GENERATED_IMAGE_BYTES = 20 * 1024 * 1024;

const ascii = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.subarray(start, Math.min(end, bytes.length)));

export function detectGeneratedImage(bytes: Uint8Array): GeneratedImageFormat {
  if (!bytes.length || bytes.length > MAX_GENERATED_IMAGE_BYTES) {
    throw new Error('IMAGE_GENERATION_FAILED');
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  throw new Error('IMAGE_GENERATION_FAILED');
}

export function decodeBase64Image(raw: string): {
  bytes: Buffer;
  b64: string;
  mime: GeneratedImageFormat['mime'];
  ext: GeneratedImageFormat['ext'];
} {
  const b64 = String(raw || '').trim();
  if (!b64) throw new Error('IMAGE_GENERATION_FAILED');
  const bytes = Buffer.from(b64, 'base64');
  const { mime, ext } = detectGeneratedImage(bytes);
  return { bytes, b64: bytes.toString('base64'), mime, ext };
}
