import { useCallback, useEffect, useRef, useState } from 'react';
import { claimContext, type ClaimPacket } from '../../packages/harness-core/src/claim-rules.ts';
import { splitClaimReply } from '../../harness/desktop/src/claim-case.ts';
import { appendStream, discardStream, turnBreak } from '../../harness/desktop/src/run-flow.ts';
import { explainError } from '../../harness/desktop/src/messages.ts';
import type { Session } from '../../harness/desktop/src/types.ts';
import { ArrowUp, Square } from './icons.tsx';
import { Busy, Modal, Skeleton } from './components.tsx';
import { ChatMarkdown } from './chat-answer-render.tsx';
import type { Host } from './host.ts';

const STREAM_LIMIT = 60_000;
type CaseEvent = { type: string; text?: string; sessionId?: string; count?: number };

/**
 * One claim's own chat. The question goes with every answer already given on the page, so the AI does not ask for
 * them again; what it says never changes the claim.
 */
export function ClaimAsk({
  host,
  packet,
  aiName,
  onClose,
}: {
  host: Host;
  packet: ClaimPacket;
  aiName: string;
  onClose: () => void;
}) {
  const [session, setSession] = useState<Session | null>(null),
    [loaded, setLoaded] = useState(false),
    [text, setText] = useState(''),
    [asked, setAsked] = useState(''),
    [stream, setStream] = useState(''),
    [error, setError] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const id = session?.id;

  const refresh = useCallback(async () => {
    const all = await host.call<Session[]>('claimChat.list');
    setSession(all.find((item) => item.claimPacketId === packet.id) ?? null);
    setLoaded(true);
  }, [host, packet.id]);
  useEffect(() => {
    void refresh().catch((failure) => {
      setLoaded(true);
      setError(explainError(failure));
    });
  }, [refresh]);
  useEffect(() => {
    const off = host.watchEvents?.((event: CaseEvent) => {
      if (event.type === 'run')
        void refresh().then(
          () => setAsked(''),
          () => {},
        );
      if (!id || event.sessionId !== id) return;
      if (event.type === 'delta') setStream((value) => appendStream(value, event.text || '', STREAM_LIMIT));
      if (event.type === 'discard' && event.count) setStream((value) => discardStream(value, event.count!));
      if (event.type === 'status') setStream(turnBreak);
      if (event.type === 'changed') setStream('');
    });
    return () => off?.();
  }, [host, id, refresh]);

  const running = session?.status === 'running' || Boolean(asked);
  const messages = (session?.messages ?? []).filter(
    (item) => item.role === 'user' || item.role === 'assistant',
  );
  const failed = session?.status === 'error' && !asked ? session.messages.at(-1)?.text : '';
  // The question just sent is shown until the stored chat has it.
  const pending = asked && messages.at(-1)?.text !== asked ? asked : '';
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, pending, stream]);

  const send = async () => {
    const question = text.trim();
    if (!question || running) return;
    setError('');
    setStream('');
    setAsked(question);
    setText('');
    try {
      const target =
        id || (await host.call<string>('claimChat.open', { packetId: packet.id, title: packet.title }));
      await host.call('claimChat.send', {
        id: target,
        text: question,
        sourceText: claimContext(packet),
        packetId: packet.id,
      });
      await refresh();
    } catch (failure) {
      setText(question);
      setAsked('');
      setError(explainError(failure));
    }
  };
  const answer = splitClaimReply(stream, true).text;

  return (
    <Modal title="ถามเรื่องนี้กับ AI" onClose={onClose} className="claim-chat">
      <div className="claim-chat-list" aria-live="polite">
        {!loaded ? (
          <Skeleton label="กำลังเปิดแชต" />
        ) : (
          !messages.length &&
          !pending && (
            <p className="muted">
              {aiName} เห็นหมวด ยอด วันที่ และรายการเอกสารของเรื่องนี้แล้ว ถามต่อได้เลย
              คำตอบไม่แก้ข้อมูลในเรื่อง
            </p>
          )
        )}
        {messages.map((item, index) =>
          item.role === 'user' ? (
            <p className="claim-said" key={index}>
              {item.text}
            </p>
          ) : (
            <ChatMarkdown key={index} text={splitClaimReply(item.text).text} />
          ),
        )}
        {pending && <p className="claim-said">{pending}</p>}
        {running && (answer ? <ChatMarkdown text={answer} /> : <Busy label="AI กำลังตอบ" />)}
        {(error || failed) && (
          <p className="claim-hint warn" role="alert">
            {error || explainError(new Error(failed))}
          </p>
        )}
        <div ref={end} />
      </div>
      <form
        className="claim-chat-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          rows={2}
          aria-label="คำถามถึง AI"
          placeholder="เช่น ไม่มีใบเสร็จต้องทำอย่างไร"
          value={text}
          maxLength={4000}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
        />
        {running && id ? (
          <button
            type="button"
            className="icon-button"
            aria-label="หยุดตอบ"
            onClick={() => void host.call('claimChat.cancel', { id }).then(refresh, () => {})}
          >
            <Square size={16} />
          </button>
        ) : (
          <button className="primary" aria-label="ส่งคำถาม" disabled={!text.trim() || running}>
            <ArrowUp size={18} />
          </button>
        )}
      </form>
    </Modal>
  );
}
