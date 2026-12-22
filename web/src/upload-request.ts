// Sends one file and reports how much has left this device. fetch cannot report that, so this uses XMLHttpRequest
// and answers with a plain Response.

/** Gives up only when nothing moves for this long, so a big PDF on a slow phone network still arrives. */
const STALL_MS = 60_000;

export type UploadOptions = { onProgress?: (fraction: number) => void; signal?: AbortSignal };

export function sendFile(
  url: string,
  headers: Record<string, string>,
  file: Blob,
  { onProgress, signal }: UploadOptions = {},
): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    let timer: ReturnType<typeof setTimeout>;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(abort, STALL_MS);
    };
    const stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    const failed = () => {
      stop();
      reject(new DOMException('Upload failed', signal?.aborted ? 'AbortError' : 'NetworkError'));
    };
    xhr.open('POST', url);
    xhr.withCredentials = true;
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      alive();
      if (event.lengthComputable && event.total) onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => {
      stop();
      resolve(
        new Response(xhr.status === 204 ? null : xhr.responseText, {
          status: xhr.status,
          headers: { 'Content-Type': xhr.getResponseHeader('Content-Type') ?? 'application/json' },
        }),
      );
    };
    xhr.onerror = failed;
    xhr.onabort = failed;
    signal?.addEventListener('abort', abort);
    alive();
    xhr.send(file);
  });
}
