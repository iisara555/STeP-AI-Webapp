import type { DocumentRecord, Visibility } from '../../packages/harness-core/src/contracts.ts';
import type { Host } from './host.ts';
import { extractText } from './extract.ts';
import { cloudMode } from './gateway.ts';
import type { UploadOptions } from './upload-request.ts';
const mimeTypes: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export const uploadAccept = Object.keys(mimeTypes)
  .map((ext) => '.' + ext)
  .join(',');

export function transferredFiles(transfer: DataTransfer): File[] {
  const files = Array.from(transfer.files);
  if (files.length) return files;
  // Some browsers expose pasted images through items only.
  return Array.from(transfer.items).flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}

export function normalizeFile(file: File) {
  const dot = file.name.lastIndexOf('.');
  if (dot >= 0) {
    const ext = file.name.slice(dot + 1).toLowerCase();
    if (!Object.hasOwn(mimeTypes, ext)) throw new Error('FILE_UNSUPPORTED');
    return new File([file], file.name, { type: mimeTypes[ext], lastModified: file.lastModified });
  }
  // A screenshot pasted from the clipboard may only have a MIME type and a generic name.
  const inferred = Object.keys(mimeTypes).find((ext) => mimeTypes[ext] === file.type);
  if (!inferred) throw new Error('FILE_UNSUPPORTED');
  const name = (file.name || 'ไฟล์แนบ') + '.' + inferred;
  return new File([file], name, { type: file.type, lastModified: file.lastModified });
}
export async function uploadFile(
  host: Host,
  tenant: string,
  workspace: string | null,
  visibility: Visibility,
  file: File,
  parent?: string,
  options?: UploadOptions,
) {
  const normalized = normalizeFile(file);
  // Cloud Workspace reads the stored file itself; the browser extracts text only for the Supabase index.
  const text = cloudMode() ? '' : await extractText(normalized);
  const doc = await host.call<DocumentRecord>('document.create', {
    tenant,
    workspace,
    visibility,
    name: normalized.name,
    mime: normalized.type,
    bytes: normalized.size,
    parent,
  });
  if (!doc.object_path) throw new Error('UPLOAD_FAILED');
  try {
    await host.upload(doc.object_path, normalized, options);
    return await host.call<DocumentRecord>('document.commit', { tenant, id: doc.id, text });
  } catch (error) {
    await host.call('document.delete', { tenant, id: doc.id }).catch(() => {});
    throw error;
  }
}
export async function prepareReceipt(file: File, rotation = 0): Promise<{ file: File; warnings: string[] }> {
  if (!file.type.startsWith('image/')) return { file, warnings: [] };
  const worker = new Worker(new URL('./image-worker.ts', import.meta.url), { type: 'module' });
  const bytes = await file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error('IMAGE_PROCESSING_TIMEOUT'));
    }, 20000);
    worker.onmessage = (event: MessageEvent<{ blob: Blob; warnings: string[]; error?: string }>) => {
      clearTimeout(timer);
      worker.terminate();
      if (event.data.error) reject(new Error(event.data.error));
      else
        resolve({
          file: new File([event.data.blob], file.name.replace(/\.[^.]+$/, '') + '-prepared.jpg', {
            type: 'image/jpeg',
          }),
          warnings: event.data.warnings,
        });
    };
    worker.onerror = () => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error('IMAGE_PROCESSING_FAILED'));
    };
    worker.postMessage({ bytes, mime: file.type, rotation }, [bytes]);
  });
}
