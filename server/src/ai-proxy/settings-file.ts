// A small JSON file an administrator's page writes in <dataRoot> (0600): read again whenever it changes, replaced
// atomically, so the gateway never needs a restart and never reads half a file.
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import type { z } from 'zod';

export type SettingsFile<T> = { read(): Promise<T | undefined>; path: string };

/** No file = undefined (nothing set on the web). An invalid file throws. */
export function readSettingsFile<T>(path: string, schema: z.ZodType<T>): SettingsFile<T> {
  let cached: { mtimeMs: number; size: number; value: T } | undefined;
  return {
    path,
    async read() {
      let info;
      try {
        info = await stat(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.value;
      const value = schema.parse(JSON.parse(await readFile(path, 'utf8')));
      cached = { mtimeMs: info.mtimeMs, size: info.size, value };
      return value;
    },
  };
}

export async function writeSettingsFile(path: string, value: unknown) {
  const temp = path + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
