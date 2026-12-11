// The invite list: one email per line in STEP_INVITES_FILE, read on every request (auth.ts) and shared with the
// organization AI gateway. The administrator's member page adds and removes lines here; every other line, its order
// and the file's private mode are kept, and a removal takes effect on that person's next request.
// A removed address is also written to invites-removed.txt beside it, so joining by domain (domain-join.ts) cannot let
// that person straight back in; an administrator's invite takes it off that list.
import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { GatewayError } from './runs.ts';

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

export type InviteList = {
  list(): Promise<Set<string>>;
  /** `auto` = joined by domain: added, but an administrator's removal still stands. */
  add(email: string, options?: { auto?: boolean }): Promise<void>;
  remove(email: string): Promise<void>;
  /** Whether an administrator removed this person and has not invited them again. */
  blocked(email: string): Promise<boolean>;
};

const tokens = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

export function fileInvites(path: string, domains: Set<string>): InviteList {
  const removedPath = join(dirname(path), 'invites-removed.txt');
  // One change at a time, so two quick clicks cannot write over each other.
  let writing: Promise<unknown> = Promise.resolve();
  const read = (file: string) => readFile(file, 'utf8').catch(() => '');
  const write = async (file: string, text: string) => {
    // Written beside the file and renamed over it, so the AI gateway never reads half a list.
    const temp = join(dirname(file), `.invites-${randomUUID()}`);
    await writeFile(temp, text, { mode: 0o600 });
    await chmod(temp, 0o600);
    await rename(temp, file);
  };
  const change = (file: string, edit: (text: string) => string | null) => {
    const next = writing.then(async () => {
      const text = await read(file);
      const result = edit(text);
      if (result !== null) await write(file, result);
    });
    writing = next.catch(() => {});
    return next;
  };
  const valid = (raw: string) => {
    const email = raw.trim().toLowerCase();
    if (!EMAIL.test(email) || !domains.has(email.split('@')[1])) throw new GatewayError('INVITE_INVALID');
    return email;
  };
  const append = (email: string) => (text: string) => {
    if (tokens(text).includes(email)) return null;
    return `${text}${text && !text.endsWith('\n') ? '\n' : ''}${email}\n`;
  };
  const without = (email: string) => (text: string) => {
    if (!tokens(text).includes(email)) return null;
    // Only lines that are this one address go; a line holding several is split so the others stay.
    const kept = text
      .split('\n')
      .flatMap((line) => {
        const parts = tokens(line);
        if (!parts.includes(email)) return [line];
        return parts.filter((part) => part !== email);
      })
      .join('\n');
    return kept.endsWith('\n') || !kept ? kept : `${kept}\n`;
  };
  return {
    list: async () => new Set(tokens(await read(path))),
    add: async (raw, options) => {
      const email = valid(raw);
      if (!options?.auto) await change(removedPath, without(email));
      await change(path, append(email));
    },
    remove: async (raw) => {
      const email = valid(raw);
      await change(path, without(email));
      await change(removedPath, append(email));
    },
    blocked: async (raw) => tokens(await read(removedPath)).includes(raw.trim().toLowerCase()),
  };
}
