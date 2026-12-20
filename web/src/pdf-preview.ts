// A picture of a PDF's first page, drawn in the browser, so a receipt PDF can be compared with what OCR read
// on the same screen as a photo is. Nothing leaves the device; the caller revokes the URL.
const LONGEST_SIDE = 1600;

export type PdfPreview = { url: string; pages: number };

export async function pdfPreview(blob: Blob): Promise<PdfPreview> {
  const pdf = await import('pdfjs-dist');
  pdf.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
  const task = pdf.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
  try {
    const document = await task.promise;
    const page = await document.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(3, LONGEST_SIDE / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    page.cleanup();
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PDF_PREVIEW_FAILED'))), 'image/png'),
    );
    return { url: URL.createObjectURL(png), pages: document.numPages };
  } finally {
    await task.destroy();
  }
}
