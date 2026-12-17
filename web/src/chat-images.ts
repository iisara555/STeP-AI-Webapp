/**
 * Pure helpers for safe workspace image filename validation, resolving storage paths, and extracting
 * workspace image references from user and assistant chat messages.
 */

const SAFE_IMAGE_NAME = /^[\p{L}\p{M}\p{N}._() -]{1,200}\.(?:png|jpe?g|webp)$/iu;
const IMAGE_FILE_EXT = /\.(?:png|jpe?g|webp)$/i;
const STEP_FILE_LINK_RE = /!?\[([^\]]*)\]\(step-file:\/\/([^)\r\n]+)\)/g;
const USER_STEP_FILE_IMAGE_RE = /!\[([^\]]*)\]\(step-file:\/\/([^)\r\n]+)\)/g;
const TRAILING_ATTACHMENTS_RE = /(?:^|\n\n)ไฟล์แนบ:\s*([^\n]+)$/;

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
  return SAFE_IMAGE_NAME.test(decoded) ? decoded : null;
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
  }[],
  activeWorkspaceScope?: string | null,
): string | null {
  if (documents?.length) {
    if (activeWorkspaceScope !== undefined) {
      const scoped = documents.find(
        (d) => d.name === fileName && d.workspace_id === activeWorkspaceScope && Boolean(d.object_path),
      );
      if (scoped?.object_path) return scoped.object_path;
    }
    const anyMatch = documents.find((d) => d.name === fileName && Boolean(d.object_path));
    if (anyMatch?.object_path) return anyMatch.object_path;
  }
  return workspaceId ? `${workspaceId}/${encodeURIComponent(fileName)}` : null;
}
