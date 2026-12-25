// Desktop's answer check under an answer about STeP (harness/desktop/src/conversation-view.tsx): what the documents did
// not support, or that nothing contradicted them. The styles are Desktop's (desktop-ui.css).
import type { ChatMessage } from '../../packages/harness-core/src/contracts.ts';
import { AlertCircle, LoaderCircle, ShieldCheck } from './icons.tsx';

/** A check that never reported back (the runtime was stopped) is not shown as running for ever. */
const CHECK_LIMIT_MS = 10 * 60_000;
export const checkRunning = (
  message: Pick<ChatMessage, 'check' | 'checkPending'> | undefined,
  now = Date.now(),
) =>
  Boolean(message?.checkPending) &&
  !message?.check &&
  now - Date.parse(message!.checkPending!) < CHECK_LIMIT_MS;

export function AnswerCheck({ message }: { message: ChatMessage }) {
  if (checkRunning(message))
    return (
      <p className="answer-check pending small muted" role="status">
        <LoaderCircle size={13} className="spin" aria-hidden="true" />
        กำลังตรวจคำตอบกับเอกสาร STeP
      </p>
    );
  if (!message.check) return null;
  if (!message.check.unsupported.length)
    return (
      <p className="answer-check ok small muted">
        <ShieldCheck size={13} aria-hidden="true" />
        ตรวจกับเอกสาร STeP แล้ว ไม่พบข้อความที่ขัดกับเอกสาร
      </p>
    );
  return (
    <div className="answer-check warn" role="note">
      <p>
        <AlertCircle size={14} aria-hidden="true" />
        ข้อความเหล่านี้ไม่พบในเอกสาร STeP โปรดตรวจก่อนใช้
      </p>
      <ul>
        {message.check.unsupported.map((item, i) => (
          <li key={i}>
            “{item.claim}”{item.reason && <span className="muted"> · {item.reason}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
