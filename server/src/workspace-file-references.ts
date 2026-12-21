import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { extname, resolve } from 'node:path';

type Privacy = (text: string) => { action: string; redactedText?: string };
const REFERENCE = /^workspace-file-(?:h[a-f0-9]{8}-){3}h[a-f0-9]{8}(?:\.[a-z0-9]{1,10})?$/;

/** A locator, not an access grant. A letter in every group prevents numeric personal-identifier matches. */
export function workspaceFileReference(path: string): string {
  const digest = createHash('sha256').update(path.replace(/\\/g, '/')).digest('hex').slice(0, 32);
  const extension = extname(path).toLowerCase();
  return `workspace-file-${digest
    .match(/.{8}/g)!
    .map((part) => 'h' + part)
    .join('-')}${/^\.[a-z][a-z0-9]{0,9}$/.test(extension) ? extension : ''}`;
}

/** Match the existing instruction inventory: regular, non-hidden files, at most one folder below this Workspace. */
export function workspaceFilePaths(root: string, limit = Infinity): string[] {
  const paths: string[] = [];
  const visit = (dir: string, prefix: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (paths.length >= limit || entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const path = prefix + entry.name;
      if (entry.isFile()) paths.push(path);
      else if (entry.isDirectory() && depth < 1) visit(resolve(dir, entry.name), path + '/', depth + 1);
    }
  };
  visit(root, '', 0);
  return paths;
}

export function shownWorkspaceFile(path: string, privacy: Privacy): string {
  const normalized = path.replace(/\\/g, '/');
  const review = privacy(normalized);
  return review.action === 'pass' && review.redactedText === normalized
    ? normalized
    : workspaceFileReference(normalized);
}

/** Resolve opaque or legacy redacted names within this Workspace only; ambiguous redactions never pick a file. */
export function resolveWorkspaceFile(root: string, target: string, privacy: Privacy): string {
  if (!REFERENCE.test(target) && !target.includes('ถูกปิดบัง]')) return target;
  const matches = workspaceFilePaths(root).filter((path) =>
    REFERENCE.test(target)
      ? path === target || workspaceFileReference(path) === target
      : privacy(path).redactedText === target,
  );
  if (matches.length !== 1) throw new Error(matches.length ? 'FILE_REFERENCE_AMBIGUOUS' : 'FILE_NOT_FOUND');
  return matches[0];
}
