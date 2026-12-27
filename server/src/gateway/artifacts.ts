// ผลงาน (the web's Artifacts page): what the AI made for one person, across all of their Workspaces. Nothing new is
// stored. A file counts as made when an answer links it (`step-file://`, as doc_create, artifact_save, image_generate,
// media_create and sandbox return it) and it was written after the request that answer replied to, so a file the
// person uploaded and the AI only mentioned stays out; pictures from สื่อภายใน (generated-image-*) and speech or video
// (only media_create makes them) count without a link. A task's document draft counts too. Only the owner's own
// Workspaces are read, and only files that still exist are listed.
import { extname } from 'node:path';
import type { ConversationMessage, ConversationSummary } from '../workspace/contract.ts';
import type { StoredFile } from './files.ts';

export type ArtifactItem =
  | {
      kind: 'file';
      workspaceId: string;
      name: string;
      bytes: number;
      mime: string;
      madeAt: string;
      /** The task whose answer gave the file, when it is one the task list shows. */
      sessionId?: string;
      title?: string;
    }
  | {
      kind: 'draft';
      workspaceId: string;
      sessionId: string;
      title: string;
      madeAt: string;
      documentTool?: string;
    };

export type ArtifactSources = {
  workspaces(actor: string): Promise<{ id: string }[]>;
  conversations(actor: string, workspaceId: string): Promise<ConversationSummary[]>;
  /** The conversation as the runtime last saved it; null when there is no copy to read. */
  history(
    actor: string,
    workspaceId: string,
    sessionId: string,
  ): Promise<{ messages?: ConversationMessage[]; draft?: { documentTool?: string } } | null>;
  files(actor: string, workspaceId: string): Promise<StoredFile[]>;
};

/** Most recent conversations read per request, so a person with years of tasks still gets an answer quickly. */
export const MAX_ARTIFACT_CONVERSATIONS = 300;
export const MAX_ARTIFACTS = 500;
/** Clock and file-system slack between the request's time and the file's write time. */
const SLACK_MS = 5_000;
const LINK = /step-file:\/\/([^)\s"'<>]+)/g;
/** Kinds only the AI makes, and the pictures สื่อภายใน saves, count without a link. */
const MADE_WITHOUT_LINK = (name: string) =>
  name.startsWith('generated-image-') || ['.mp3', '.mp4'].includes(extname(name).toLowerCase());

function linkedNames(text: string) {
  const names: string[] = [];
  if (!text.includes('step-file://')) return names;
  for (const match of text.matchAll(LINK)) {
    try {
      names.push(decodeURIComponent(match[1]));
    } catch {
      /* A broken link names no file. */
    }
  }
  return names;
}

export async function listArtifacts(sources: ArtifactSources, actor: string): Promise<ArtifactItem[]> {
  const workspaces = await sources.workspaces(actor);
  const perWorkspace = await Promise.all(
    workspaces.map(async (ws) => {
      const [files, conversations] = await Promise.all([
        sources.files(actor, ws.id),
        sources.conversations(actor, ws.id).catch(() => [] as ConversationSummary[]),
      ]);
      return { id: ws.id, files, conversations };
    }),
  );
  const recent = perWorkspace
    .flatMap((ws) => ws.conversations.map((c) => ({ ws, c })))
    .sort((a, b) => String(b.c.updatedAt ?? '').localeCompare(String(a.c.updatedAt ?? '')))
    .slice(0, MAX_ARTIFACT_CONVERSATIONS);
  const items: ArtifactItem[] = [];
  const claimed = new Set<string>();
  const histories = await Promise.all(
    recent.map(({ ws, c }) => sources.history(actor, ws.id, c.id).catch(() => null)),
  );
  recent.forEach(({ ws, c }, i) => {
    const history = histories[i];
    const listed = !c.claimPacketId;
    if (listed && c.hasDraft)
      items.push({
        kind: 'draft',
        workspaceId: ws.id,
        sessionId: c.id,
        title: c.title || 'เริ่มงานใหม่',
        madeAt: c.updatedAt ?? '',
        ...(history?.draft?.documentTool ? { documentTool: history.draft.documentTool } : {}),
      });
    const byName = new Map(ws.files.map((f) => [f.name, f]));
    let askedAt = NaN;
    for (const message of history?.messages ?? []) {
      if (message.role === 'user') {
        askedAt = Date.parse(message.at ?? '');
        continue;
      }
      for (const name of linkedNames(message.text)) {
        const file = byName.get(name);
        const key = ws.id + '/' + name;
        if (!file || claimed.has(key)) continue;
        // Written before the request: a file the person had (uploaded, or made earlier) that the answer only names.
        if (Number.isFinite(askedAt) && Date.parse(file.modifiedAt) < askedAt - SLACK_MS) continue;
        claimed.add(key);
        items.push({
          kind: 'file',
          workspaceId: ws.id,
          name: file.name,
          bytes: file.bytes,
          mime: file.mime,
          madeAt: file.modifiedAt,
          ...(listed ? { sessionId: c.id, title: c.title || 'เริ่มงานใหม่' } : {}),
        });
      }
    }
  });
  for (const ws of perWorkspace)
    for (const file of ws.files) {
      const key = ws.id + '/' + file.name;
      if (claimed.has(key) || !MADE_WITHOUT_LINK(file.name)) continue;
      claimed.add(key);
      items.push({
        kind: 'file',
        workspaceId: ws.id,
        name: file.name,
        bytes: file.bytes,
        mime: file.mime,
        madeAt: file.modifiedAt,
      });
    }
  return items.sort((a, b) => b.madeAt.localeCompare(a.madeAt)).slice(0, MAX_ARTIFACTS);
}
