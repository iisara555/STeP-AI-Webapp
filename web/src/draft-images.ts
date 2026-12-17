import { documentImageIds, type DraftNode } from '../../harness/desktop/src/draft.ts';
import type { DocumentImage } from '../../packages/harness-core/vendor/desktop/document-export.ts';

export type DraftImage = { data: string; width: number; height: number };
export type DraftImageLoader = (assetId: string) => Promise<DraftImage>;

export async function draftImages(document?: DraftNode, load?: DraftImageLoader) {
  const images = new Map<string, DocumentImage>();
  if (!document || !load) return images;
  for (const id of documentImageIds(document)) {
    const { data, width, height } = await load(id);
    images.set(id, { bytes: Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0)), width, height });
  }
  return images;
}

export async function prepareDraftImage(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw new Error('DOCUMENT_IMAGE_INVALID');
  if (file.size > 8_000_000) throw new Error('DOCUMENT_IMAGE_LIMIT');
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('DOCUMENT_IMAGE_INVALID');
  });
  try {
    const scale = Math.min(1, 1440 / Math.max(image.width, image.height));
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('DOCUMENT_IMAGE_INVALID');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png || png.size > 2_000_000) throw new Error('DOCUMENT_IMAGE_LIMIT');
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(new Error('DOCUMENT_IMAGE_INVALID'));
      reader.readAsDataURL(png);
    });
    return {
      data,
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    image.close();
  }
}
