// Pictures for the AI from what the person attached, as Desktop sends them (electron/main.ts, pdf-pages.ts): a photo
// as itself, and a scanned PDF (pages without a text layer) as one picture per page. Each is drawn here in the
// browser, no larger than the AI needs, so the request stays small and the original file never changes.
import { ApiError } from './host.ts';

export type VisionImage = { mime: 'image/jpeg'; data: string };

/** As in server/src/workspace/contract.ts (VISION_IMAGES_MAX, VISION_BYTES_MAX) and Desktop's pdf-pages.ts. */
export const VISION_IMAGES_MAX = 30;
const VISION_BYTES_MAX = 15_000_000;
const LONGEST_SIDE = 1600;
const LONGEST_SIDE_MANY = 1280;
/** A page with fewer characters than this in its text layer is read as a picture. */
const TEXT_PAGE_MIN = 20;
const QUALITY = 0.85;

const PICTURE = /\.(png|jpe?g|webp)$/i;
const PDF = /\.pdf$/i;

/** Whether this attachment may become pictures for the AI (a photo or a PDF). */
export const mayCarryPictures = (name: string) => PICTURE.test(name) || PDF.test(name);

type Drawable = {
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, scale: number) => Promise<void>;
};

async function encode(source: Drawable, longest: number): Promise<VisionImage> {
  const scale = Math.min(1, longest / Math.max(source.width, source.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new ApiError('FILE_INVALID');
  // JPEG has no transparency; a white page reads like paper.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await source.draw(ctx, scale);
  const url = canvas.toDataURL('image/jpeg', QUALITY);
  canvas.width = canvas.height = 0;
  return { mime: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) };
}

async function photo(file: File, longest: number): Promise<VisionImage> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
    throw new ApiError('FILE_INVALID');
  });
  try {
    return await encode(
      {
        width: bitmap.width,
        height: bitmap.height,
        draw: async (ctx, scale) => ctx.drawImage(bitmap, 0, 0, bitmap.width * scale, bitmap.height * scale),
      },
      longest,
    );
  } finally {
    bitmap.close();
  }
}

/** The pages of a PDF that have no text layer, drawn as pictures; none for a PDF made from text. */
async function scannedPages(file: File): Promise<VisionImage[]> {
  const pdf = await import('pdfjs-dist');
  pdf.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
  const task = pdf.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const document = await task.promise;
  try {
    if (document.numPages > VISION_IMAGES_MAX) throw new ApiError('DOCUMENT_PAGE_LIMIT');
    const blank: number[] = [];
    for (let n = 1; n <= document.numPages; n++) {
      const content = await (await document.getPage(n)).getTextContent();
      const chars = content.items.reduce(
        (sum, item) => sum + ('str' in item ? item.str.trim().length : 0),
        0,
      );
      if (chars < TEXT_PAGE_MIN) blank.push(n);
    }
    const longest = blank.length > 20 ? LONGEST_SIDE_MANY : LONGEST_SIDE;
    const pages: VisionImage[] = [];
    for (const n of blank) {
      const page = await document.getPage(n);
      const size = page.getViewport({ scale: 1 });
      pages.push(
        await encode(
          {
            width: size.width * 2,
            height: size.height * 2,
            draw: async (ctx, scale) => {
              await page.render({ canvas: ctx.canvas, viewport: page.getViewport({ scale: 2 * scale }) })
                .promise;
            },
          },
          longest,
        ),
      );
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

const prepared = new WeakMap<File, Promise<VisionImage[]>>();

/**
 * One attachment's pictures, made once. The chat calls this while the file uploads, so sending does not wait for the
 * PDF reader to load and draw; a failure is forgotten, and sending tries again and reports it.
 */
export function picturesOf(file: File): Promise<VisionImage[]> {
  let pictures = prepared.get(file);
  if (!pictures) {
    pictures = PICTURE.test(file.name)
      ? photo(file, LONGEST_SIDE).then((image) => [image])
      : PDF.test(file.name)
        ? scannedPages(file)
        : Promise.resolve([]);
    prepared.set(file, pictures);
    pictures.catch(() => prepared.delete(file));
  }
  return pictures;
}

/** Every picture the AI should see for these attachments, in order; throws when they do not fit in one request. */
export async function visionImages(files: File[]): Promise<VisionImage[]> {
  const images: VisionImage[] = [];
  for (const file of files) {
    images.push(...(await picturesOf(file)));
    if (images.length > VISION_IMAGES_MAX) throw new ApiError('ATTACH_IMAGES_LIMIT');
  }
  const bytes = images.reduce((n, i) => n + Math.floor((i.data.length * 3) / 4), 0);
  if (bytes > VISION_BYTES_MAX) throw new ApiError('ATTACH_IMAGES_LIMIT');
  return images;
}
