// The invite list: one email per line in STEP_INVITES_FILE, read on every request (auth.ts) and shared with the
// organization AI gateway. The administrator's member page adds and removes lines here; every other line, its order
// and the file's private mode are kept, and a removal takes effect on that person's next request.
import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { GatewayError } from './runs.ts';

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

export type InviteList = {
  list(): Promise<Set<string>>;
  add(email: string): Promise<void>;
  remove(email: string): Promise<void>;
};

const tokens = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

export function fileInvites(path: string, domains: Set<string>): InviteList {
  // One change at a time, so two quick clicks cannot write over each other.
  let writing: Promise<unknown> = Promise.resolve();
  const read = () => readFile(path, 'utf8').catch(() => '');
  const write = async (text: string) => {
    // Written beside the file and renamed over it, so the AI gateway never reads half a list.
    const temp = join(dirname(path), `.invites-${randomUUID()}`);
    await writeFile(temp, text, { mode: 0o600 });
    await chmod(temp, 0o600);
    await rename(temp, path);
  };
  const change = (edit: (text: string) => string | null) => {
    const next = writing.then(async () => {
      const text = await read();
      const result = edit(text);
      if (result !== null) await write(result);
    });
    writing = next.catch(() => {});
    return next;
  };
  const valid = (raw: string) => {
    const email = raw.trim().toLowerCase();
    if (!EMAIL.test(email) || !domains.has(email.split('@')[1])) throw new GatewayError('INVITE_INVALID');
    return email;
  };
  return {
    list: async () => new Set(tokens(await read())),
    add: (raw) => {
      const email = valid(raw);
      return change((text) => {
        if (tokens(text).includes(email)) return null;
        return `${text}${text && !text.endsWith('\n') ? '\n' : ''}${email}\n`;
      });
    },
    remove: (raw) => {
      const email = valid(raw);
      return change((text) => {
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
      });
    },
  };
}
