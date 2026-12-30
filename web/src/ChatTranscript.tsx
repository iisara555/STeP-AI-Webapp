import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatMessage, DocumentRecord, SourceRef } from '../../packages/harness-core/src/contracts.ts';
import { parseDocumentOutput } from '../../packages/harness-core/vendor/desktop/document-output.ts';
import type { DocumentToolId } from '../../packages/harness-core/vendor/desktop/document-tools.ts';
import { AnswerCheck } from './AnswerCheck.tsx';
import { ChatAnswer } from './ChatAnswer.tsx';
import { withoutToolEcho } from './visible-stream.ts';
import { ChatActivityTimeline } from './ChatActivityTimeline.tsx';
import { userMessageCopyText, type ActivityStep, type ToolCall } from './chat-activity.ts';
import { officialDraft } from './official-draft.ts';
import { isDocumentTool } from '../../packages/harness-core/src/document-context.ts';
import { extractUserMessageImages } from './chat-images.ts';
import { WorkspaceImageCard } from './WorkspaceImageCard.tsx';
import type { Host } from './host.ts';
import {
  BookOpen,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  Pencil,
  RotateCcw,
  ThumbsDown,
  ThumbsUp,
} from './icons.tsx';
import { answerVersions } from './answer-versions.ts';
import { formatElapsed } from './run-clock.ts';

// Desktop's folded "แสดงความคิด" above an answer; loaded with the first answer that kept any.
const SavedThinking = lazy(() =>
  import('../../harness/desktop/src/thinking-panel.tsx').then((m) => ({ default: m.SavedThinking })),
);
/** A document answer's two blocks, as Desktop separates them; null when the answer is ordinary chat. */
export const documentParts = (body: string, tool?: DocumentToolId) => {
  if (!body.includes('<document_draft>')) return null;
  try {
    // Some saved proposals wrap the whole draft in a Markdown fence. Unwrap it before parsing
    // headings and review notes so the preview, copy and editor all receive the same source.
    const unwrapped = body.replace(
      /(<document_draft>)\s*(```|~~~)(?:markdown|md|text|plaintext)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\2\s*(<\/document_draft>)/i,
      '$1\n$3\n$4',
    );
    const parts = parseDocumentOutput(unwrapped, tool || 'tor');
    return { ...parts, draft: officialDraft(parts.draft, tool) };
  } catch {
    return null;
  }
};

type Props = {
  messages: ChatMessage[];
  assistant: string;
  latest: number;
  documentTool?: DocumentToolId;
  host?: Host;
  workspaceId?: string;
  documents?: readonly DocumentRecord[];
  onPreviewFile?: (fileName: string) => void;
  onError: (error: unknown) => void;
  onSource: (source: SourceRef) => Promise<void>;
  onOpenDraft: (draft: { text: string; sourceIndex?: number }) => void;
  onRate: (message: ChatMessage, rating: 'good' | 'fix' | null) => Promise<boolean>;
  onFix: (message: ChatMessage) => void;
  /** The answer whose 👎 row is open, and the row itself (drawn under that answer's buttons). */
  fixing?: { id: string; row: ReactNode };
  /** Ask the newest answer again (↻). Absent while a run is going. */
  onRedo?: (message: ChatMessage) => void;
  onRemember: (message: ChatMessage) => void;
  onReuse?: (text: string) => void;
  latestActivity?: { steps: readonly ActivityStep[]; tools?: readonly ToolCall[]; endedAt: number };
};

/** Turns drawn when a conversation opens; older ones follow in batches while the browser is idle. */
const FIRST_TURNS = 40;
const MORE_TURNS = 60;

/**
 * Composer and editor changes leave the saved transcript out of their render path. A long conversation opens with
 * its newest turns and draws the older ones just after, keeping the reader's place, so opening a 300-message chat
 * does not block the page (docs/performance/FRONTEND_AUDIT.md). Chat.tsx keys it by conversation.
 */
export const ChatTranscript = memo(function ChatTranscript({
  messages,
  assistant,
  latest,
  documentTool,
  host,
  workspaceId,
  documents,
  onPreviewFile,
  onError,
  onSource,
  onOpenDraft,
  onRate,
  onFix,
  fixing,
  onRedo,
  onRemember,
  onReuse,
  latestActivity,
}: Props) {
  /** Which version an answer with earlier versions shows, by the newest answer's id (default: the newest). */
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [copied, setCopied] = useState('');
  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      setTimeout(() => setCopied((current) => (current === id ? '' : current)), 1500);
    } catch (error) {
      onError(error);
    }
  };
  const [shown, setShown] = useState(FIRST_TURNS);
  const start = Math.max(0, messages.length - shown);
  const marker = useRef<HTMLSpanElement>(null);
  /** Distance from the bottom of the conversation before older turns were added above. */
  const fromBottom = useRef<number | null>(null);
  useEffect(() => {
    if (start === 0) return;
    const more = () => {
      const scroller = marker.current?.closest('.conversation');
      fromBottom.current = scroller ? scroller.scrollHeight - scroller.scrollTop : null;
      setShown((n) => n + MORE_TURNS);
    };
    // The first batch waits for the opening scroll to the newest turn to finish.
    const idle = (window as { requestIdleCallback?: (fn: () => void, o?: { timeout: number }) => number })
      .requestIdleCallback;
    let handle = 0;
    const timer = setTimeout(
      () => (handle = idle ? idle(more, { timeout: 500 }) : window.setTimeout(more, 0)),
      shown === FIRST_TURNS ? 700 : 30,
    );
    return () => {
      clearTimeout(timer);
      (window as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback?.(handle);
      clearTimeout(handle);
    };
  }, [start, shown]);
  useLayoutEffect(() => {
    const scroller = marker.current?.closest('.conversation');
    if (scroller && fromBottom.current !== null)
      scroller.scrollTop = scroller.scrollHeight - fromBottom.current;
    fromBottom.current = null;
  }, [shown]);
  const versions = answerVersions(messages);
  const askedAt: number[] = [];
  let lastAsked = NaN;
  for (const [i, msg] of messages.entries()) {
    if (msg.role === 'user') lastAsked = Date.parse(msg.created_at);
    askedAt[i] = lastAsked;
  }
  const turns = messages.map((slot, index) => {
    if (index < start || versions.hidden.has(index)) return null;
    const group = versions.groups.get(index);
    const version = group ? Math.min(picked[slot.id] ?? group.length - 1, group.length - 1) : 0;
    const shownAt = group ? group[version]! : index;
    const m = messages[shownAt]!;
    const answerText = m.role === 'assistant' ? withoutToolEcho(m.body) : m.body;
    const asked = askedAt[shownAt]!;
    const redoNote = group ? versions.notes.get(shownAt) : undefined;
    const turnTo = (next: number) => setPicked((all) => ({ ...all, [slot.id]: next }));
    const document =
      m.role === 'assistant'
        ? documentParts(m.body, isDocumentTool(m.documentTool) ? m.documentTool : documentTool)
        : null;
    const duration = m.ms ?? Date.parse(m.created_at) - asked;
    const elapsed = typeof m.ms === 'number' || duration > 0 ? formatElapsed(duration) : '';
    // Live steps belong to the newest version; saved privacy-checked tool traces remain available across turns and reloads.
    const liveActivity = index === latest && shownAt === index && !m.thinking ? latestActivity : undefined;
    const savedActivity =
      !liveActivity && m.role === 'assistant' && m.tools?.length
        ? {
            steps: [] as const,
            tools: m.tools,
            endedAt: Math.max(...m.tools.map((t) => t.endAt ?? t.at)),
          }
        : undefined;
    const showActivity = liveActivity ?? savedActivity;
    return (
      <article
        key={slot.id}
        className={
          'message ' + (m.role === 'user' ? 'user' : 'assistant') + (index === latest ? ' latest' : '')
        }
        aria-label={m.role === 'user' ? 'คุณ' : assistant}
      >
        {document ? (
          <>
            {showActivity && <ChatActivityTimeline {...showActivity} active={false} />}
            <section className="chat-draft" aria-label="ร่างเอกสาร">
              <header className="chat-draft-header">
                <strong>
                  <FileText size={16} aria-hidden="true" />
                  ร่างเอกสาร
                </strong>
                <div className="chat-draft-actions">
                  <button type="button" className="quiet" onClick={() => void copy(m.id, document.draft)}>
                    {copied === m.id ? <Check size={15} /> : <Copy size={15} />}
                    {copied === m.id ? 'คัดลอกแล้ว' : 'คัดลอกร่าง'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onOpenDraft({ text: document.draft, sourceIndex: m.draftSummary ? m.index : undefined })
                    }
                  >
                    เปิดในผลงาน
                  </button>
                </div>
              </header>
              <div className="chat-draft-content">
                <ChatAnswer
                  text={document.draft}
                  host={host}
                  workspaceId={workspaceId}
                  documents={documents}
                  onPreviewFile={onPreviewFile}
                />
              </div>
            </section>
            {document.review && (
              <section className="chat-draft-review" aria-label="ผลตรวจร่าง">
                <strong>ผลตรวจร่าง</strong>
                <ChatAnswer
                  text={document.review}
                  fromAI
                  host={host}
                  workspaceId={workspaceId}
                  documents={documents}
                  onPreviewFile={onPreviewFile}
                />
              </section>
            )}
          </>
        ) : m.role === 'assistant' ? (
          <>
            {redoNote && <p className="answer-redo-note">{'ตอบใหม่: ' + redoNote}</p>}
            {showActivity && <ChatActivityTimeline {...showActivity} active={false} />}
            {Boolean(m.thinking) && (
              <Suspense fallback={null}>
                <SavedThinking value={m.thinking} />
              </Suspense>
            )}
            <ChatAnswer
              text={answerText}
              fromAI
              host={host}
              workspaceId={workspaceId}
              documents={documents}
              onPreviewFile={onPreviewFile}
            />
            <AnswerCheck message={m} />
          </>
        ) : (
          (() => {
            const canRenderImages = Boolean(host && (workspaceId || documents?.length));
            const parsed = canRenderImages ? extractUserMessageImages(m.body) : null;
            if (!parsed || !parsed.images.length) return <div className="message-body">{m.body}</div>;
            return (
              <>
                {parsed.text && <div className="message-body">{parsed.text}</div>}
                <div className="user-message-images" aria-label="รูปภาพที่แนบ">
                  {parsed.images.map((img) => (
                    <WorkspaceImageCard
                      key={img.fileName}
                      host={host!}
                      workspaceId={workspaceId}
                      documents={documents}
                      fileName={img.fileName}
                      alt={img.alt}
                      compact
                      onPreviewFile={onPreviewFile}
                    />
                  ))}
                </div>
              </>
            );
          })()
        )}
        {m.sources?.length > 0 && (
          <div className="sources">
            {m.sources.map((s) => (
              <button key={s.id} onClick={() => void onSource(s)}>
                <BookOpen size={13} />
                {s.title}
              </button>
            ))}
          </div>
        )}
        {m.role === 'user' &&
          (() => {
            const promptText = userMessageCopyText(m.body);
            if (!promptText.trim()) return null;
            return (
              <div className="message-actions user-actions">
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => void copy(m.id, promptText)}
                  aria-label={copied === m.id ? 'คัดลอกแล้ว' : 'คัดลอกคำสั่ง'}
                  title="คัดลอกคำสั่ง"
                >
                  {copied === m.id ? <Check size={14} /> : <Copy size={14} />}
                </button>
                {onReuse && (
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => onReuse(promptText)}
                    aria-label="นำคำสั่งกลับมาแก้ไข"
                    title="นำคำสั่งกลับมาแก้ไขหรือส่งใหม่"
                  >
                    <Pencil size={14} />
                  </button>
                )}
              </div>
            );
          })()}
        {m.role === 'assistant' && (
          // As on Desktop: copy and feedback are icons; the one action that moves the answer on has a name.
          <div className="message-actions">
            {group && (
              <span className="answer-pager" role="group" aria-label="คำตอบแต่ละครั้ง">
                <button
                  type="button"
                  className="icon-button"
                  aria-label="คำตอบก่อนหน้า"
                  disabled={version === 0}
                  onClick={() => turnTo(version - 1)}
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="answer-pager-count" aria-live="polite">
                  {version + 1}/{group.length}
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="คำตอบถัดไป"
                  disabled={version === group.length - 1}
                  onClick={() => turnTo(version + 1)}
                >
                  <ChevronRight size={15} />
                </button>
              </span>
            )}
            {!document && (
              <>
                <button
                  className="icon-button"
                  onClick={() => void copy(m.id, answerText)}
                  aria-label={copied === m.id ? 'คัดลอกแล้ว' : 'คัดลอก'}
                  title="คัดลอก"
                >
                  {copied === m.id ? <Check size={15} /> : <Copy size={15} />}
                </button>
                {!m.draftSummary && (
                  <button
                    className="message-open"
                    title="เปิดในผลงาน"
                    onClick={() => onOpenDraft({ text: answerText })}
                  >
                    <FileText size={15} />
                    เปิดในผลงาน
                  </button>
                )}
              </>
            )}
            <span className="feedback-actions" role="group" aria-label="ให้ความเห็นต่อคำตอบนี้">
              {!m.draftSummary && typeof m.index === 'number' && (
                <>
                  <button
                    className={'icon-button' + (m.feedback === 'good' ? ' active' : '')}
                    aria-label="ดี"
                    aria-pressed={m.feedback === 'good'}
                    title="คำตอบนี้ดี"
                    onClick={() => void onRate(m, m.feedback === 'good' ? null : 'good')}
                  >
                    <ThumbsUp size={15} />
                  </button>
                  <button
                    className={'icon-button' + (m.feedback === 'fix' || fixing?.id === m.id ? ' active' : '')}
                    aria-label="ต้องแก้"
                    aria-pressed={m.feedback === 'fix'}
                    aria-expanded={fixing?.id === m.id}
                    title="คำตอบนี้ต้องแก้"
                    onClick={() => {
                      if (m.feedback === 'fix' && fixing?.id !== m.id) return void onRate(m, null);
                      onFix(m);
                    }}
                  >
                    <ThumbsDown size={15} />
                  </button>
                </>
              )}
              {onRedo && index === latest && !m.draftSummary && (
                <button
                  className="icon-button"
                  aria-label="ตอบใหม่"
                  title="ตอบใหม่"
                  onClick={() => onRedo(m)}
                >
                  <RotateCcw size={15} />
                </button>
              )}
              <button
                className="icon-button"
                onClick={() => onRemember(m)}
                aria-label="จำสิ่งนี้"
                title="จำสิ่งนี้ไว้ใช้กับงานถัดไป"
              >
                <Bookmark size={15} />
              </button>
            </span>
            {elapsed && (
              <span className="answer-time" title="เวลาตั้งแต่ส่งคำถามจนได้คำตอบ">
                ใช้เวลา {elapsed}
              </span>
            )}
          </div>
        )}
        {m.role === 'assistant' && fixing?.id === m.id && fixing.row}
      </article>
    );
  });
  return (
    <>
      <span ref={marker} hidden />
      {turns}
    </>
  );
});
