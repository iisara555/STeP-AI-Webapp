// The organization's web-edited knowledge (server/src/gateway/knowledge-editor.ts) as a Knowledge Pack feed for STeP
// Desktop, behind the same Google sign-in and invite list as "AI ขององค์กร". Desktop fetches
//   <gateway>/v1/knowledge/manifest.json            the active version's SHA-256 manifest
//   <gateway>/v1/knowledge/manifest/documents.yaml  and every file it lists, relative to it
// and verifies each file against the manifest before using it. Only files the active manifest lists are served, so a
// withdrawn document stays on the server but is never handed out. Nothing here is public.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const FILE = /^(manifest\/documents\.yaml|docs\/knowledge\/[a-zA-Z0-9._/-]+\.md)$/;

export type KnowledgeFeedFile = { type: string; body: Buffer };

/**
 * `dataRoot` is the Cloud Workspace Gateway's data folder (its knowledge-pack/current and knowledge-org/versions).
 * Returns undefined when knowledge is not managed on this server, so Desktop keeps its usual source.
 */
export function knowledgeFeed(dataRoot: string) {
  const root = resolve(dataRoot);
  async function activeVersion(): Promise<string | undefined> {
    try {
      const meta = JSON.parse(
        await readFile(join(root, 'knowledge-pack', 'current', 'pack-meta.json'), 'utf8'),
      );
      const match = /^org-(\d{1,7})$/.exec(String(meta?.packVersion ?? ''));
      return match ? join(root, 'knowledge-org', 'versions', match[1].padStart(4, '0')) : undefined;
    } catch {
      return undefined;
    }
  }
  return async (path: string): Promise<KnowledgeFeedFile | undefined> => {
    const dir = await activeVersion();
    if (!dir) return undefined;
    const manifestText = await readFile(join(dir, 'knowledge-pack-manifest.json')).catch(() => undefined);
    if (!manifestText) return undefined;
    if (path === 'manifest.json') return { type: 'application/json; charset=utf-8', body: manifestText };
    if (!FILE.test(path) || path.split('/').includes('..')) return undefined;
    const manifest = JSON.parse(manifestText.toString('utf8')) as {
      documentsYaml: { path: string };
      files: { path: string }[];
    };
    const listed = [manifest.documentsYaml, ...manifest.files].some((f) => f.path === path);
    if (!listed) return undefined;
    const body = await readFile(join(dir, path)).catch(() => undefined);
    return body ? { type: 'text/plain; charset=utf-8', body } : undefined;
  };
}
