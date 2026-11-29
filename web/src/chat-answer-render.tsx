// Desktop's own answer renderer (harness/desktop/src/chat-markdown.tsx) with its styles. Loaded on demand by
// ChatAnswer.tsx, so Markdown, KaTeX, Mermaid and the chart code stay out of the bundle the app starts with.
import 'katex/dist/katex.min.css';
import './chat-rich.css';
export { ChatMarkdown } from '../../harness/desktop/src/chat-markdown.tsx';
