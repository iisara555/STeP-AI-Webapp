/** ผลงาน (Artifacts): what the AI made for this person, as the Gateway lists it (server/src/gateway/artifacts.ts). */
export type ArtifactKind = 'document' | 'picture' | 'media' | 'draft';

export type Artifact = {
  /** Unique in the list: the file's `<workspace>/<encoded name>`, or `draft:<conversation id>`. */
  id: string;
  kind: ArtifactKind;
  /** File name, or the task title for a draft. */
  name: string;
  madeAt: string;
  /** The task it came from, as the web names conversations (`<workspace>.<session>`). */
  conversationId?: string;
  /** The task's title, when the item is a file. */
  taskTitle?: string;
  /** A file's path for host.download and document.preview. */
  path?: string;
  workspaceId: string;
  mime?: string;
  bytes?: number;
  documentTool?: string;
};

/** The Gateway's answer, as it arrives. */
export type GatewayArtifact =
  | {
      kind: 'file';
      workspaceId: string;
      name: string;
      bytes: number;
      mime: string;
      madeAt: string;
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

const EXT = (name: string) => /\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toLowerCase() ?? '';

export function artifactKind(name: string): Exclude<ArtifactKind, 'draft'> {
  const ext = EXT(name);
  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) return 'picture';
  if (['mp3', 'mp4', 'm4a', 'wav'].includes(ext)) return 'media';
  return 'document';
}

export function toArtifact(item: GatewayArtifact): Artifact {
  const conversationId = item.sessionId ? `${item.workspaceId}.${item.sessionId}` : undefined;
  if (item.kind === 'draft')
    return {
      id: `draft:${conversationId}`,
      kind: 'draft',
      name: item.title,
      madeAt: item.madeAt,
      conversationId,
      workspaceId: item.workspaceId,
      ...(item.documentTool ? { documentTool: item.documentTool } : {}),
    };
  const path = `${item.workspaceId}/${encodeURIComponent(item.name)}`;
  return {
    id: path,
    kind: artifactKind(item.name),
    name: item.name,
    madeAt: item.madeAt,
    path,
    workspaceId: item.workspaceId,
    mime: item.mime.split(';')[0],
    bytes: item.bytes,
    ...(conversationId ? { conversationId, taskTitle: item.title } : {}),
  };
}

/** A short type word for a file, as the chat's file card names it. */
export function artifactType(name: string) {
  const ext = EXT(name);
  return (
    (
      {
        docx: 'Word',
        pdf: 'PDF',
        pptx: 'PowerPoint',
        xlsx: 'Excel',
        csv: 'CSV',
        md: 'ข้อความ',
        txt: 'ข้อความ',
        html: 'หน้าเว็บ',
        json: 'JSON',
        mp3: 'เสียง',
        mp4: 'วิดีโอ',
        png: 'รูปภาพ',
        jpg: 'รูปภาพ',
        jpeg: 'รูปภาพ',
        webp: 'รูปภาพ',
      } as Record<string, string>
    )[ext] ?? ext.toUpperCase()
  );
}

export const ARTIFACT_FILTERS: { value: 'all' | ArtifactKind; label: string }[] = [
  { value: 'all', label: 'ทั้งหมด' },
  { value: 'document', label: 'ไฟล์' },
  { value: 'draft', label: 'ร่าง' },
  { value: 'picture', label: 'รูปภาพ' },
  { value: 'media', label: 'เสียงและวิดีโอ' },
];

/** The filters that have something to show (an empty tab is left out); `all` only when there are two kinds or more. */
export function artifactFilters(items: readonly Artifact[]) {
  const kinds = new Set(items.map((i) => i.kind));
  return ARTIFACT_FILTERS.filter((f) => (f.value === 'all' ? kinds.size > 1 : kinds.has(f.value)));
}

export function matchesArtifact(item: Artifact, query: string) {
  const q = query.trim().toLowerCase();
  return !q || item.name.toLowerCase().includes(q) || (item.taskTitle ?? '').toLowerCase().includes(q);
}

const DAY = 86_400_000;
/** Recency groups as the task list uses them, newest first. Items without a date stay in the most recent group. */
export function groupArtifacts(items: readonly Artifact[], now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const buckets: [string, (t: number) => boolean][] = [
    ['วันนี้', (t) => t >= today],
    ['เมื่อวาน', (t) => t >= today - DAY],
    ['7 วันที่ผ่านมา', (t) => t >= today - 7 * DAY],
    ['30 วันที่ผ่านมา', (t) => t >= today - 30 * DAY],
    ['เก่ากว่านั้น', () => true],
  ];
  const groups = buckets.map(([label]) => ({ label, items: [] as Artifact[] }));
  for (const item of [...items].sort((a, b) => b.madeAt.localeCompare(a.madeAt))) {
    const t = Date.parse(item.madeAt);
    const at = Number.isFinite(t) ? buckets.findIndex(([, fits]) => fits(t)) : 0;
    groups[at].items.push(item);
  }
  return groups.filter((g) => g.items.length);
}
