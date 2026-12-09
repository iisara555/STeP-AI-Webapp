// Desktop's own answer renderer (harness/desktop/src/chat-markdown.tsx) with its styles. Loaded on demand by
// ChatAnswer.tsx, so Markdown, KaTeX, Mermaid and the chart code stay out of the bundle the app starts with.
// Fenced HTML/SVG blocks are intercepted and rendered exclusively through the hardened HtmlPreviewFrame (SEC-006).
import 'katex/dist/katex.min.css';
import './chat-rich.css';
import { ChatMarkdown as DesktopChatMarkdown } from '../../harness/desktop/src/chat-markdown.tsx';
import { HtmlPreviewFrame } from './HtmlPreviewFrame.tsx';
import { splitMarkdownHtmlBlocks } from './html-sandbox.ts';

type Props = {
  text: string;
  className?: string;
  onLink?: (url: string) => void;
  /** True for untrusted uploaded files (e.g. .md in FilePreviewPane): disables Mermaid DOM SVG & interactive HTML. */
  untrusted?: boolean;
};

export function ChatMarkdown({ text, className, onLink, untrusted = false }: Props) {
  const segments = splitMarkdownHtmlBlocks(text, { untrusted });
  if (segments.length === 1 && segments[0].kind === 'markdown') {
    return <DesktopChatMarkdown text={segments[0].text} className={className} onLink={onLink} />;
  }
  return (
    <div className={className}>
      {segments.map((seg, idx) =>
        seg.kind === 'preview' ? (
          <HtmlPreviewFrame key={idx} language={seg.language} code={seg.code} untrusted={untrusted} />
        ) : (
          <DesktopChatMarkdown key={idx} text={seg.text} onLink={onLink} />
        ),
      )}
    </div>
  );
}
