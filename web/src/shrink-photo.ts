// A phone photo is 3-5 MB, far more than the AI (1600 px) or a printed page needs. The chat sends a smaller copy so it
// arrives several times sooner. Receipts and the Documents page keep sending the original file.
const LARGE_BYTES = 1_000_000;
const LONGEST_SIDE = 2048;
const QUALITY = 0.85;

/** Only a JPEG is redrawn: a PNG is usually a screenshot, whose text would blur. */
export const mayShrink = (file: { name: string; size: number }) =>
  file.size > LARGE_BYTES && /\.jpe?g$/i.test(file.name);

/** The photo at a size that is quick to send; the file as it was when a copy cannot be made or is not much smaller. */
export async function shrinkPhoto(file: File): Promise<File> {
  if (!mayShrink(file)) return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const canvas = document.createElement('canvas');
    try {
      const scale = Math.min(1, LONGEST_SIDE / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', QUALITY));
      if (!blob || blob.type !== 'image/jpeg' || blob.size > file.size * 0.8) return file;
      return new File([blob], file.name, { type: 'image/jpeg', lastModified: file.lastModified });
    } finally {
      bitmap.close();
      canvas.width = canvas.height = 0;
    }
  } catch {
    return file;
  }
}
