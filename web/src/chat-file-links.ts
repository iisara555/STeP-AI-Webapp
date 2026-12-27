/**
 * Files the AI made in the Workspace (Word, PDF, PowerPoint, Excel, a web page) that an answer links as
 * `[name](step-file://name)`.
 * Pictures stay with chat-images.ts; this only finds the office files a chat shows as a card to open or download.
 */
const SAFE_FILE_NAME = /^[\p{L}\p{M}\p{N}._() -]{1,200}\.(?:docx|pdf|pptx|xlsx|html)$/iu;
const STEP_FILE_LINK_RE = /(?<!!)\[([^\]]*)\]\(step-file:\/\/((?:[^()\r\n]|\([^()\r\n]*\))+)\)/g;

export type StepFileLinkMatch = { index: number; length: number; fileName: string };
export type OfficeFileKind = 'word' | 'pdf' | 'slides' | 'sheet' | 'web';

/** A plain Workspace file name from a link target, or null for anything else (folders, `..`, other kinds). */
export function safeStepFileName(rawTarget: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawTarget.trim());
  } catch {
    return null;
  }
  if (!decoded || decoded.startsWith('.') || /[/\\\0]|\.\./.test(decoded)) return null;
  return SAFE_FILE_NAME.test(decoded) ? decoded : null;
}

export function officeFileKind(fileName: string): OfficeFileKind {
  const ext = fileName.toLowerCase().split('.').pop();
  return ext === 'pdf'
    ? 'pdf'
    : ext === 'pptx'
      ? 'slides'
      : ext === 'xlsx'
        ? 'sheet'
        : ext === 'html'
          ? 'web'
          : 'word';
}

/** Office-file links in an answer, in order; a picture link (`![..]`) or an unsafe name is left as text. */
export function extractStepFileLinks(markdown: string): StepFileLinkMatch[] {
  if (!markdown.includes('step-file://')) return [];
  const matches: StepFileLinkMatch[] = [];
  for (const match of markdown.matchAll(STEP_FILE_LINK_RE)) {
    const fileName = safeStepFileName(match[2] ?? '');
    if (fileName && match.index !== undefined)
      matches.push({ index: match.index, length: match[0].length, fileName });
  }
  return matches;
}
