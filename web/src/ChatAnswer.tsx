// AI answers in chat look as they do on STeP Desktop: Markdown, tables, code, callouts, maths, Mermaid diagrams and
// charts from numbers, all offline. Until the renderer has loaded, the answer shows as plain text.
import { lazy, memo, Suspense, type ReactNode } from 'react';

type Props = { text: string; className?: string; onLink?: (url: string) => void; untrusted?: boolean };
const PlainAnswer = ({ text }: Props) => <div className="message-body">{text}</div>;
// Offline, the renderer (left out of the offline shell) cannot load, so answers stay plain text instead of failing.
const ChatMarkdown = lazy(() =>
  import('./chat-answer-render.tsx').then(
    (m) => ({ default: m.ChatMarkdown as (props: Props) => ReactNode }),
    () => ({ default: PlainAnswer }),
  ),
);

/** Links open in a new tab; the page itself never navigates away from a chat. */
const openLink = (url: string) => {
  if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
};

export const ChatAnswer = memo(function ChatAnswer({
  text,
  untrusted = false,
}: {
  text: string;
  untrusted?: boolean;
}) {
  return (
    <Suspense fallback={<PlainAnswer text={text} />}>
      <ChatMarkdown text={text} className="message-body" onLink={openLink} untrusted={untrusted} />
    </Suspense>
  );
});
