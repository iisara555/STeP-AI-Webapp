// A person's own documents in Cloud Workspace: files kept in their Workspace's files folder, which the runtime's
// tools read (server/src/workspace-tools.ts). The Gateway writes uploads; the runtime's artifact_save adds new files only. Names are made safe
// on upload, never trusted on read; links, folders and hidden files are never served; sizes are capped per file and
// per person across all of their Workspaces.
import { randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { link, lstat, mkdir, open, readdir, rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import type { RuntimeManager } from '../workspace/manager.ts';
import { isolatedFilePreview, type SafeFilePreview } from './office-preview-safe.ts';
import { GatewayError } from './runs.ts';
import { safeFileName } from '../file-names.ts';
import { workspaceFileReference } from '../workspace-file-references.ts';

export { safeFileName };

export type StoredFile = { name: string; bytes: number; modifiedAt: string; mime: string; reference: string };

export type WorkspaceFilePreview =
  | SafeFilePreview
  | { kind: 'text'; text: string; markdown: boolean; truncated: boolean }
  /** A web page the AI made (artifact_save): its code; `app` when the chat may open it (web-apps.ts). */
  | { kind: 'html'; text: string; truncated: boolean; app?: boolean }
  | { kind: 'pdf'; bytes: number };

export type FileLimits = {
  /** Largest single file. */
  fileBytes: number;
  /** All files of one person, across their Workspaces. */
  userBytes: number;
};

export const DEFAULT_FILE_LIMITS: FileLimits = { fileBytes: 25 * 1024 * 1024, userBytes: 1024 * 1024 * 1024 };

export const MIME_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const UPLOAD_PREFIX = '.upload-';

/** Kinds only the AI makes in a Workspace (media_create); they cannot be uploaded. */
const MADE_TYPES: Record<string, string> = { '.mp3': 'audio/mpeg', '.mp4': 'video/mp4' };

export function mimeOf(name: string) {
  const ext = extname(name).toLowerCase();
  return MIME_TYPES[ext] ?? MADE_TYPES[ext] ?? 'application/octet-stream';
}

const asciiSlice = (b: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...b.subarray(from, Math.min(to, b.length)));

/**
 * Validates actual file content against the claimed extension (SEC-010): prevents MIME/extension spoofing,
 * polyglot PHP/HTML/SVG disguised as images/PDFs/Office docs, and binary executables disguised as text.
 */
export function validateUploadBytes(ext: string, bytes: Uint8Array): void {
  const lower = ext.toLowerCase();
  if (!bytes.length) throw new GatewayError('FILE_EMPTY');
  if (lower === '.pdf') {
    if (bytes.length < 5 || asciiSlice(bytes, 0, 5) !== '%PDF-') throw new GatewayError('FILE_UNSUPPORTED');
    return;
  }
  if (lower === '.png') {
    if (
      bytes.length < 8 ||
      bytes[0] !== 0x89 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x4e ||
      bytes[3] !== 0x47 ||
      bytes[4] !== 0x0d ||
      bytes[5] !== 0x0a ||
      bytes[6] !== 0x1a ||
      bytes[7] !== 0x0a
    )
      throw new GatewayError('FILE_UNSUPPORTED');
    return;
  }
  if (lower === '.jpg' || lower === '.jpeg') {
    if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff)
      throw new GatewayError('FILE_UNSUPPORTED');
    return;
  }
  if (lower === '.webp') {
    if (bytes.length < 12 || asciiSlice(bytes, 0, 4) !== 'RIFF' || asciiSlice(bytes, 8, 12) !== 'WEBP')
      throw new GatewayError('FILE_UNSUPPORTED');
    return;
  }
  if (lower === '.docx' || lower === '.xlsx' || lower === '.pptx') {
    // OOXML documents are ZIP archives starting with PK\x03\x04 (local file header).
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04)
      throw new GatewayError('FILE_UNSUPPORTED');
    return;
  }
  if (lower === '.txt' || lower === '.md' || lower === '.csv') {
    if (bytes.includes(0)) throw new GatewayError('FILE_UNSUPPORTED');
    // Reject PE/ELF binaries, shebang scripts, and server-side PHP tags at file start.
    if (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a)
      throw new GatewayError('FILE_UNSUPPORTED');
    if (bytes.length >= 4 && bytes[0] === 0x7f && asciiSlice(bytes, 1, 4) === 'ELF')
      throw new GatewayError('FILE_UNSUPPORTED');
    const head = new TextDecoder('utf-8', { fatal: false })
      .decode(bytes.subarray(0, 64))
      .replace(/^\uFEFF/, '')
      .trimStart();
    if (/^<\?(?:php|=)/i.test(head) || /^#!/.test(head)) throw new GatewayError('FILE_UNSUPPORTED');
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new GatewayError('FILE_UNSUPPORTED');
    }
    return;
  }
  throw new GatewayError('FILE_UNSUPPORTED');
}

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(UPLOAD_PREFIX)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += await folderBytes(path);
    else if (entry.isFile()) total += (await lstat(path)).size;
  }
  return total;
}

export class FileStore {
  /** Bytes currently streaming to disk per user, preventing concurrent-upload quota TOCTOU races (SEC-010). */
  private readonly inFlightBytes = new Map<string, number>();
  private readonly userLocks = new Map<string, Promise<void>>();

  constructor(
    private readonly manager: RuntimeManager,
    private readonly limits: FileLimits = DEFAULT_FILE_LIMITS,
  ) {}

  private async withUserLock<T>(actor: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.userLocks.get(actor) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const next = prev.then(() => gate);
    this.userLocks.set(actor, next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.userLocks.get(actor) === next) this.userLocks.delete(actor);
    }
  }

  /** Bytes this person's uploads take across all of their Workspaces, and the limits they count against. */
  async usage(actor: string) {
    const used = (await Promise.all((await this.manager.allFilesDirs(actor)).map(folderBytes))).reduce(
      (sum, bytes) => sum + bytes,
      0,
    );
    return { usedBytes: used, limitBytes: this.limits.userBytes, fileLimitBytes: this.limits.fileBytes };
  }

  async list(actor: string, workspaceId: string): Promise<StoredFile[]> {
    const dir = await this.manager.filesDir(actor, workspaceId);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const files: StoredFile[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.') || safeFileName(entry.name) !== entry.name) continue;
      const info = await lstat(join(dir, entry.name));
      files.push({
        name: entry.name,
        reference: workspaceFileReference(entry.name),
        bytes: info.size,
        modifiedAt: info.mtime.toISOString(),
        mime: mimeOf(entry.name),
      });
    }
    return files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }

  /** Saves the request body as a file; a name already in use gets " (2)", " (3)"… instead of replacing it. */
  async save(
    actor: string,
    workspaceId: string,
    rawName: string,
    body: IncomingMessage,
  ): Promise<StoredFile> {
    const dir = await this.manager.filesDir(actor, workspaceId);
    const name = safeFileName(rawName);
    const ext = extname(name).toLowerCase();
    if (!(ext in MIME_TYPES)) throw new GatewayError('FILE_UNSUPPORTED');
    const declared = Number(body.headers['content-length'] ?? NaN);
    if (Number.isFinite(declared) && declared > this.limits.fileBytes)
      throw new GatewayError('FILE_TOO_LARGE');
    const { usedBytes: used } = await this.usage(actor);
    const inFlightStart = this.inFlightBytes.get(actor) ?? 0;
    const room = Math.min(this.limits.fileBytes, this.limits.userBytes - used - inFlightStart);
    if (room <= 0) throw new GatewayError('STORAGE_FULL');

    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, UPLOAD_PREFIX + randomUUID());
    const { fileBytes, userBytes } = this.limits;
    let size = 0;
    let reserved = 0;
    const inFlight = this.inFlightBytes;
    const cap = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        const currentInFlight = (inFlight.get(actor) ?? 0) + chunk.length;
        if (size > fileBytes) return done(new GatewayError('FILE_TOO_LARGE'));
        if (used + currentInFlight > userBytes) return done(new GatewayError('STORAGE_FULL'));
        inFlight.set(actor, currentInFlight);
        reserved += chunk.length;
        done(null, chunk);
      },
    });
    try {
      await pipeline(body, cap, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
      if (size === 0) throw new GatewayError('FILE_EMPTY');
      // Validate actual content magic bytes / UTF-8 structure before placing in Workspace.
      const handle = await open(temp, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      try {
        const sampleBytes =
          ext === '.txt' || ext === '.md' || ext === '.csv'
            ? await handle.readFile()
            : await (async () => {
                const buf = Buffer.alloc(Math.min(size, 64));
                const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
                return buf.subarray(0, bytesRead);
              })();
        validateUploadBytes(ext, sampleBytes);
      } finally {
        await handle.close();
      }
      // Atomic per-user quota check + link placement closes any concurrent-upload TOCTOU race.
      return await this.withUserLock(actor, async () => {
        const latest = await this.usage(actor);
        if (latest.usedBytes + size > this.limits.userBytes) throw new GatewayError('STORAGE_FULL');
        const final = await this.place(dir, temp, name);
        const info = await lstat(join(dir, final));
        return {
          name: final,
          reference: workspaceFileReference(final),
          bytes: info.size,
          modifiedAt: info.mtime.toISOString(),
          mime: mimeOf(final),
        };
      });
    } finally {
      if (reserved > 0) {
        const remaining = (this.inFlightBytes.get(actor) ?? 0) - reserved;
        if (remaining > 0) this.inFlightBytes.set(actor, remaining);
        else this.inFlightBytes.delete(actor);
      }
      await rm(temp, { force: true });
    }
  }

  /** As save, for bytes the Gateway already holds (a file the task browser downloaded): same checks and limits. */
  async saveBytes(actor: string, workspaceId: string, rawName: string, bytes: Buffer): Promise<StoredFile> {
    const body = Object.assign(Readable.from([bytes]), {
      headers: { 'content-length': String(bytes.length) },
    }) as unknown as IncomingMessage;
    return this.save(actor, workspaceId, rawName, body);
  }

  /** The file to send, or FILE_NOT_FOUND for anything that is not a plain file of this Workspace. */
  async preview(actor: string, workspaceId: string, name: string): Promise<WorkspaceFilePreview> {
    const ext = extname(name).toLowerCase();
    const { handle, size } = await this.openPlain(actor, workspaceId, name);
    try {
      if (ext === '.pdf') {
        if (size > this.limits.fileBytes) throw new GatewayError('FILE_TOO_LARGE');
        return { kind: 'pdf', bytes: size };
      }
      if (ext === '.txt' || ext === '.md' || ext === '.csv') {
        const limit = Math.min(this.limits.fileBytes, 2 * 1024 * 1024);
        if (size > limit) throw new GatewayError('FILE_LIMIT');
        const raw = (await handle.readFile()).toString('utf8');
        const MAX_CHARS = 400_000;
        const truncated = raw.length > MAX_CHARS;
        return {
          kind: 'text',
          text: truncated ? raw.slice(0, MAX_CHARS) : raw,
          markdown: ext === '.md',
          truncated,
        };
      }
      if (ext === '.html') {
        if (size > Math.min(this.limits.fileBytes, 2 * 1024 * 1024)) throw new GatewayError('FILE_LIMIT');
        const raw = (await handle.readFile()).toString('utf8');
        const MAX_CHARS = 400_000;
        return { kind: 'html', text: raw.slice(0, MAX_CHARS), truncated: raw.length > MAX_CHARS };
      }
      if (['.png', '.jpg', '.jpeg', '.webp', '.docx', '.xlsx', '.pptx'].includes(ext)) {
        if (size > this.limits.fileBytes) throw new GatewayError('FILE_TOO_LARGE');
        const bytes = await handle.readFile();
        return await isolatedFilePreview(bytes, ext);
      }
      throw new GatewayError('PREVIEW_UNSUPPORTED');
    } finally {
      await handle.close();
    }
  }

  async open(actor: string, workspaceId: string, name: string) {
    const { handle, size } = await this.openPlain(actor, workspaceId, name);
    try {
      return { stream: handle.createReadStream({ autoClose: true }), bytes: size, mime: mimeOf(name) };
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }
  }

  /** The whole file, for a check that reads it (a receipt); FILE_TOO_LARGE above `limit`. */
  async read(actor: string, workspaceId: string, name: string, limit: number): Promise<Buffer> {
    const { handle, size } = await this.openPlain(actor, workspaceId, name);
    try {
      if (size > limit) throw new GatewayError('FILE_TOO_LARGE');
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  async remove(actor: string, workspaceId: string, name: string) {
    await rm(await this.plainFile(actor, workspaceId, name));
  }

  /** Opens a verified plain file with O_NOFOLLOW + fstat() to prevent symlink swap TOCTOU (SEC-010). */
  private async openPlain(actor: string, workspaceId: string, name: string) {
    const path = await this.plainFile(actor, workspaceId, name);
    let handle;
    try {
      handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    } catch {
      throw new GatewayError('FILE_NOT_FOUND');
    }
    try {
      const info = await handle.stat();
      if (!info.isFile()) {
        await handle.close();
        throw new GatewayError('FILE_NOT_FOUND');
      }
      return { handle, size: info.size };
    } catch (error) {
      await handle.close().catch(() => {});
      throw error instanceof GatewayError ? error : new GatewayError('FILE_NOT_FOUND');
    }
  }

  private async plainFile(actor: string, workspaceId: string, name: string) {
    if (!name || name.startsWith('.') || safeFileName(name) !== name)
      throw new GatewayError('FILE_NOT_FOUND');
    const path = join(await this.manager.filesDir(actor, workspaceId), name);
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isFile()) throw new GatewayError('FILE_NOT_FOUND');
    return path;
  }

  /** Links the upload under the first free name; a hard link never replaces a file, even in a race. */
  private async place(dir: string, temp: string, name: string) {
    const ext = extname(name);
    const stem = name.slice(0, name.length - ext.length);
    for (let n = 1; n < 1000; n++) {
      const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
      try {
        await link(temp, join(dir, candidate));
        return candidate;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    throw new GatewayError('FILE_NAME_TAKEN');
  }
}
