// AI answers in chat look as they do on STeP Desktop: Markdown, tables, code, callouts, maths, Mermaid diagrams and
// charts from numbers, all offline. Until the renderer has loaded, the answer shows as plain text.
import { lazy, memo, Suspense, type ReactNode } from 'react';
import type { DocumentRecord } from '../../packages/harness-core/src/contracts.ts';
import type { Host } from './host.ts';
import { plainCodes } from './plain-codes.ts';

type Props = {
  text: string;
  className?: string;
  onLink?: (url: string) => void;
  untrusted?: boolean;
  host?: Host;
  workspaceId?: string;
  documents?: readonly DocumentRecord[];
  onPreviewFile?: (fileName: string) => void;
};
const PlainAnswer = ({ text }: Props) => <div className="message-body">{text}</div>;
// Offline, the renderer (left out of the offline shell) cannot load, so answers stay plain text instead of failing.
const loadRenderer = () => import('./chat-answer-render.tsx');
const ChatMarkdown = lazy(() =>
  loadRenderer().then(
    (m) => ({ default: m.ChatMarkdown as (props: Props) => ReactNode }),
    () => ({ default: PlainAnswer }),
  ),
);

/**
 * Fetches the renderer while the page is idle, so a saved conversation opened later draws formatted at once rather
 * than as plain text that then changes height (a layout shift on phones).
 */
export function preloadChatAnswer() {
  const idle = (window as { requestIdleCallback?: (fn: () => void, o?: { timeout: number }) => number })
    .requestIdleCallback;
  const load = () => void loadRenderer().catch(() => undefined);
  if (idle) idle(load, { timeout: 3000 });
  else setTimeout(load, 1500);
}

/** Links open in a new tab; the page itself never navigates away from a chat. */
const openLink = (url: string) => {
  if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
};

export const ChatAnswer = memo(function ChatAnswer({
  text,
  fromAI = false,
  untrusted = false,
  host,
  workspaceId,
  documents,
  onPreviewFile,
}: {
  text: string;
  /** An AI answer: internal codes it repeated (CONTEXT_LIMIT…) show as plain Thai (plain-codes.ts). */
  fromAI?: boolean;
  untrusted?: boolean;
  host?: Host;
  workspaceId?: string;
  documents?: readonly DocumentRecord[];
  onPreviewFile?: (fileName: string) => void;
}) {
  const shown = fromAI && !untrusted ? plainCodes(text) : text;
  return (
    <Suspense fallback={<PlainAnswer text={shown} />}>
      <ChatMarkdown
        text={shown}
        className="message-body"
        onLink={openLink}
        untrusted={untrusted}
        host={host}
        workspaceId={workspaceId}
        documents={documents}
        onPreviewFile={onPreviewFile}
      />
    </Suspense>
  );
});
