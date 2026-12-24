// Desktop's own answer renderer (harness/desktop/src/chat-markdown.tsx) with its styles. Loaded on demand by
// ChatAnswer.tsx, so Markdown, KaTeX, Mermaid and the chart code stay out of the bundle the app starts with.
// Fenced HTML/SVG blocks are intercepted through HtmlPreviewFrame (SEC-006), and workspace images via step-file://.
import 'katex/dist/katex.min.css';
import './chat-rich.css';
import { Fragment } from 'react';
import type { DocumentRecord } from '../../packages/harness-core/src/contracts.ts';
import { ChatMarkdown as DesktopChatMarkdown } from '../../harness/desktop/src/chat-markdown.tsx';
import { HtmlPreviewFrame } from './HtmlPreviewFrame.tsx';
import { splitMarkdownHtmlBlocks } from './html-sandbox.ts';
import { extractStepFileImageMatches, extractStepFileMediaMatches } from './chat-images.ts';
import { WorkspaceImageCard } from './WorkspaceImageCard.tsx';
import { extractStepFileLinks } from './chat-file-links.ts';
import { WorkspaceFileCard } from './WorkspaceFileCard.tsx';
import { WorkspaceMediaCard } from './WorkspaceMediaCard.tsx';
import type { Host } from './host.ts';

type Props = {
  text: string;
  className?: string;
  onLink?: (url: string) => void;
  /** True for untrusted uploaded files (e.g. .md in FilePreviewPane): disables Mermaid DOM SVG & interactive HTML. */
  untrusted?: boolean;
  host?: Host;
  workspaceId?: string;
  documents?: readonly DocumentRecord[];
  onPreviewFile?: (fileName: string) => void;
};

type TextPart =
  | { kind: 'md'; text: string }
  | { kind: 'image'; alt: string; fileName: string }
  | { kind: 'file'; fileName: string }
  | { kind: 'audio' | 'video'; alt: string; fileName: string };

function splitWorkspaceImages(markdown: string, enabled: boolean): TextPart[] {
  if (!enabled || !markdown.includes('step-file://')) return [{ kind: 'md', text: markdown }];
  // Pictures show as pictures; Word, PDF, PowerPoint and Excel files the AI made show as a card; speech and video as players.
  const matches = [
    ...extractStepFileImageMatches(markdown).map((m) => ({
      ...m,
      part: { kind: 'image', alt: m.alt, fileName: m.fileName } as TextPart,
    })),
    ...extractStepFileLinks(markdown).map((m) => ({
      ...m,
      part: { kind: 'file', fileName: m.fileName } as TextPart,
    })),
    ...extractStepFileMediaMatches(markdown).map((m) => ({
      ...m,
      part: { kind: m.kind, alt: m.alt, fileName: m.fileName } as TextPart,
    })),
  ].sort((a, b) => a.index - b.index);
  if (!matches.length) return [{ kind: 'md', text: markdown }];
  const parts: TextPart[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.index < cursor) continue;
    if (match.index > cursor) parts.push({ kind: 'md', text: markdown.slice(cursor, match.index) });
    parts.push(match.part);
    cursor = match.index + match.length;
  }
  if (cursor < markdown.length) parts.push({ kind: 'md', text: markdown.slice(cursor) });
  return parts.length ? parts : [{ kind: 'md', text: markdown }];
}

export function ChatMarkdown({
  text,
  className,
  onLink,
  untrusted = false,
  host,
  workspaceId,
  documents,
  onPreviewFile,
}: Props) {
  const allowWorkspaceImages = Boolean(!untrusted && host && (workspaceId || documents?.length));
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
              part.kind === 'file' && host ? (
                <WorkspaceFileCard
                  key={pIdx}
                  host={host}
                  workspaceId={workspaceId}
                  documents={documents}
                  fileName={part.fileName}
                  onPreviewFile={onPreviewFile}
                />
              ) : (part.kind === 'audio' || part.kind === 'video') && host ? (
                <WorkspaceMediaCard
                  key={pIdx}
                  host={host}
                  kind={part.kind}
                  workspaceId={workspaceId}
                  documents={documents}
                  fileName={part.fileName}
                  label={part.alt}
                  onPreviewFile={onPreviewFile}
                />
              ) : part.kind === 'image' && host ? (
                <WorkspaceImageCard
                  key={pIdx}
                  host={host}
                  workspaceId={workspaceId}
                  documents={documents}
                  fileName={part.fileName}
                  alt={part.alt}
                  onPreviewFile={onPreviewFile}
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
