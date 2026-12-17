// Desktop's own answer renderer (harness/desktop/src/chat-markdown.tsx) with its styles. Loaded on demand by
// ChatAnswer.tsx, so Markdown, KaTeX, Mermaid and the chart code stay out of the bundle the app starts with.
// Fenced HTML/SVG blocks are intercepted through HtmlPreviewFrame (SEC-006), and workspace images via step-file://.
import 'katex/dist/katex.min.css';
import './chat-rich.css';
import { Fragment } from 'react';
import { ChatMarkdown as DesktopChatMarkdown } from '../../harness/desktop/src/chat-markdown.tsx';
import { HtmlPreviewFrame } from './HtmlPreviewFrame.tsx';
import { splitMarkdownHtmlBlocks } from './html-sandbox.ts';
import { safeStepImageName, WorkspaceImageCard } from './WorkspaceImageCard.tsx';
import type { Host } from './host.ts';

type Props = {
  text: string;
  className?: string;
  onLink?: (url: string) => void;
  /** True for untrusted uploaded files (e.g. .md in FilePreviewPane): disables Mermaid DOM SVG & interactive HTML. */
  untrusted?: boolean;
  host?: Host;
  workspaceId?: string;
};

type TextPart = { kind: 'md'; text: string } | { kind: 'image'; alt: string; fileName: string };

const STEP_FILE_IMAGE_RE = /!\[([^\]]*)\]\(step-file:\/\/([^)\s]+)\)/g;

function splitWorkspaceImages(markdown: string, enabled: boolean): TextPart[] {
  if (!enabled || !markdown.includes('step-file://')) return [{ kind: 'md', text: markdown }];
  const parts: TextPart[] = [];
  let cursor = 0;
  for (const match of markdown.matchAll(STEP_FILE_IMAGE_RE)) {
    const idx = match.index ?? 0;
    const safeName = safeStepImageName(match[2] ?? '');
    if (!safeName) continue;
    if (idx > cursor) parts.push({ kind: 'md', text: markdown.slice(cursor, idx) });
    parts.push({ kind: 'image', alt: match[1] || safeName, fileName: safeName });
    cursor = idx + match[0].length;
  }
  if (cursor < markdown.length) parts.push({ kind: 'md', text: markdown.slice(cursor) });
  return parts.length ? parts : [{ kind: 'md', text: markdown }];
}

export function ChatMarkdown({ text, className, onLink, untrusted = false, host, workspaceId }: Props) {
  const allowWorkspaceImages = Boolean(!untrusted && host && workspaceId);
  const segments = splitMarkdownHtmlBlocks(text, { untrusted });
  if (segments.length === 1 && segments[0].kind === 'markdown' && !text.includes('step-file://')) {
    return <DesktopChatMarkdown text={segments[0].text} className={className} onLink={onLink} />;
  }
  return (
    <div className={className}>
      {segments.map((seg, idx) =>
        seg.kind === 'preview' ? (
          <HtmlPreviewFrame key={idx} language={seg.language} code={seg.code} untrusted={untrusted} />
        ) : (
          <Fragment key={idx}>
            {splitWorkspaceImages(seg.text, allowWorkspaceImages).map((part, pIdx) =>
              part.kind === 'image' && host && workspaceId ? (
                <WorkspaceImageCard
                  key={pIdx}
                  host={host}
                  workspaceId={workspaceId}
                  fileName={part.fileName}
                  alt={part.alt}
                />
              ) : (
                <DesktopChatMarkdown key={pIdx} text={part.kind === 'md' ? part.text : ''} onLink={onLink} />
              ),
            )}
          </Fragment>
        ),
      )}
    </div>
  );
}
