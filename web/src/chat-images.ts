/**
 * Pure helpers for safe workspace image filename validation, resolving storage paths, and extracting
 * workspace image references from user and assistant chat messages.
 */

const SAFE_IMAGE_NAME = /^[\p{L}\p{M}\p{N}._() -]{1,200}\.(?:png|jpe?g|webp)$/iu;
const IMAGE_FILE_EXT = /\.(?:png|jpe?g|webp)$/i;
/** Speech and videos the AI made in the Workspace (media_create). */
const SAFE_MEDIA_NAME = /^[\p{L}\p{M}\p{N}._() -]{1,200}\.(?:mp3|mp4)$/iu;
const STEP_FILE_LINK_RE = /!?\[([^\]]*)\]\(step-file:\/\/((?:[^()\r\n]|\([^()\r\n]*\))+)\)/g;
const USER_STEP_FILE_IMAGE_RE = /!\[([^\]]*)\]\(step-file:\/\/((?:[^()\r\n]|\([^()\r\n]*\))+)\)/g;
const TRAILING_ATTACHMENTS_RE = /(?:^|\n\n)ไฟล์แนบ:\s*([^\n]+)$/;
const REDACTED_ID = '[หมายเลขบัตรถูกปิดบัง]';
export const isWorkspaceImageReference = (name: string) =>
  /^workspace-file-(?:h[a-f0-9]{8}-){3}h[a-f0-9]{8}\.(?:png|jpe?g|webp)$/i.test(name);

export type ChatImageRef = { fileName: string; alt: string };

export type StepFileImageMatch = {
  fullMatch: string;
  index: number;
  length: number;
  alt: string;
  fileName: string;
};

export function isImageFileName(name: string): boolean {
  return IMAGE_FILE_EXT.test(name.trim());
}

/** Validates a plain workspace image filename referenced via `step-file://...` or attachment lists. */
export function safeStepImageName(rawTarget: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawTarget.trim());
  } catch {
    return null;
  }
  if (
    !decoded ||
    decoded.startsWith('.') ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    decoded.includes('..') ||
    decoded.includes('\0')
  ) {
    return null;
  }
  return SAFE_IMAGE_NAME.test(decoded.replaceAll(REDACTED_ID, 'redacted')) ? decoded : null;
}

/** A plain Workspace .mp3/.mp4 name referenced via `step-file://...`, or null. */
export function safeStepMediaName(rawTarget: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawTarget.trim());
  } catch {
    return null;
  }
  if (!decoded || decoded.startsWith('.') || /[\\/\0]|\.\./.test(decoded)) return null;
  return SAFE_MEDIA_NAME.test(decoded) ? decoded : null;
}

export type StepFileMediaMatch = StepFileImageMatch & { kind: 'audio' | 'video' };

/** Finds safe `[label](step-file://name.mp3|.mp4)` links inside Markdown, to show a player in their place. */
export function extractStepFileMediaMatches(markdown: string): StepFileMediaMatch[] {
  if (!markdown.includes('step-file://')) return [];
  const matches: StepFileMediaMatch[] = [];
  for (const match of markdown.matchAll(STEP_FILE_LINK_RE)) {
    const fileName = safeStepMediaName(match[2] ?? '');
    if (!fileName || match.index === undefined) continue;
    matches.push({
      fullMatch: match[0],
      index: match.index,
      length: match[0].length,
      alt: (match[1] ?? '').trim() || fileName,
      fileName,
      kind: /\.mp3$/i.test(fileName) ? 'audio' : 'video',
    });
  }
  return matches;
}

/** Finds safe `![alt](step-file://...)` or `[label](step-file://...)` image references inside Markdown. */
export function extractStepFileImageMatches(markdown: string): StepFileImageMatch[] {
  if (!markdown.includes('step-file://')) return [];
  const matches: StepFileImageMatch[] = [];
  for (const match of markdown.matchAll(STEP_FILE_LINK_RE)) {
    const fileName = safeStepImageName(match[2] ?? '');
    if (!fileName || match.index === undefined) continue;
    matches.push({
      fullMatch: match[0],
      index: match.index,
      length: match[0].length,
      alt: (match[1] ?? '').trim() || fileName,
      fileName,
    });
  }
  return matches;
}

/**
 * Splits a user's plain-text message into visible text (never parsed as HTML/Markdown) and any
 * workspace images attached on that turn (`ไฟล์แนบ: ...` or `![alt](step-file://...)`).
 */
export function extractUserMessageImages(body: string): {
  text: string;
  images: ChatImageRef[];
} {
  let text = body;
  const images: ChatImageRef[] = [];
  const seen = new Set<string>();
  const add = (fileName: string, alt?: string) => {
    if (seen.has(fileName)) return;
    seen.add(fileName);
    images.push({ fileName, alt: (alt ?? '').trim() || fileName });
  };

  text = text.replace(USER_STEP_FILE_IMAGE_RE, (full, alt: string, target: string) => {
    const safeName = safeStepImageName(target);
    if (!safeName) return full;
    add(safeName, alt);
    return '';
  });

  const trailing = TRAILING_ATTACHMENTS_RE.exec(text);
  if (trailing) {
    const rawItems = trailing[1]
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const otherFiles: string[] = [];
    for (const item of rawItems) {
      const safeName = safeStepImageName(item);
      if (safeName) add(safeName);
      else otherFiles.push(item);
    }
    if (images.length > 0) {
      const before = text.slice(0, trailing.index).trimEnd();
      const suffix = otherFiles.length ? `ไฟล์แนบ: ${otherFiles.join(', ')}` : '';
      text = [before, suffix].filter(Boolean).join('\n\n');
    }
  }

  return { text: text.trim(), images };
}

/** Resolves the download `object_path` for a workspace image by filename, preferring synced document records. */
export function resolveWorkspaceImagePath(
  fileName: string,
  workspaceId?: string,
  documents?: readonly {
    name: string;
    workspace_id: string | null;
    object_path?: string | null;
    file_reference?: string;
  }[],
  activeWorkspaceScope?: string | null,
): string | null {
  if (!safeStepImageName(fileName)) return null;
  return resolveWorkspacePath(fileName, workspaceId, documents, activeWorkspaceScope);
}

/** The download `object_path` of a Workspace .mp3/.mp4 the AI made, as for pictures. */
export function resolveWorkspaceMediaPath(
  fileName: string,
  workspaceId?: string,
  documents?: Parameters<typeof resolveWorkspaceImagePath>[2],
): string | null {
  if (!safeStepMediaName(fileName)) return null;
  return resolveWorkspacePath(fileName, workspaceId, documents);
}

function resolveWorkspacePath(
  fileName: string,
  workspaceId?: string,
  documents?: Parameters<typeof resolveWorkspaceImagePath>[2],
  activeWorkspaceScope?: string | null,
): string | null {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const legacy = fileName.includes(REDACTED_ID)
    ? new RegExp('^' + fileName.split(REDACTED_ID).map(escape).join('[0-9]{13}') + '$', 'u')
    : null;
  const candidates = (documents ?? []).filter(
    (d) =>
      d.object_path &&
      (/^ws_[0-9a-f]{32}$/.test(workspaceId || '')
        ? d.object_path.startsWith(workspaceId + '/')
        : activeWorkspaceScope !== undefined
          ? d.workspace_id === activeWorkspaceScope
          : !workspaceId || d.workspace_id === null || d.workspace_id === workspaceId),
  );
  const paths = new Set(
    candidates
      .filter((d) => d.name === fileName || d.file_reference === fileName || legacy?.test(d.name))
      .map((d) => d.object_path!),
  );
  if (paths.size === 1) return [...paths][0];
  if (paths.size > 1 || legacy || isWorkspaceImageReference(fileName)) return null;
  return workspaceId ? `${workspaceId}/${encodeURIComponent(fileName)}` : null;
}
