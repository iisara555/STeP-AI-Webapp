import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { QuestionCard } from '../../harness/desktop/src/tool-question.tsx';
import { errorView } from '../../packages/harness-core/src/index.ts';
import { ApiError, type HostQuestion } from './host.ts';
import { isApprovalQuestion, isCancelOption, parseApprovalPrompt } from './tool-approval.ts';

function formatError(error: unknown): string {
  if (error instanceof ApiError) return errorView(error.code).title;
  if (error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message))
    return errorView(error.message).title;
  return 'ส่งคำยืนยันไม่สำเร็จ กรุณาลองอีกครั้ง';
}

/**
 * Renders `ask_user` prompts using Desktop's QuestionCard, while elevating external-write and host-action
 * confirmations into a dedicated Approval Card without autoFocus or number-key shortcuts so an employee typing
 * in chat cannot accidentally press Enter or `1` to send an email, delete an event, or submit a form.
 */
export function ToolQuestionCard({
  question,
  onAnswer,
}: {
  question: HostQuestion;
  onAnswer: (answer: string | null) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!isApprovalQuestion(question)) {
    return <QuestionCard question={question} onAnswer={onAnswer} />;
  }

  const parsed = parseApprovalPrompt(question.question);
  const hasCancelChoice = question.options.some((opt) => isCancelOption(opt));

  const decide = async (value: string | null) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onAnswer(value);
    } catch (e) {
      setError(formatError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="tool-question tool-approval" aria-label="ยืนยันการดำเนินการภายนอก">
      <header className="tool-approval-header">
        <ShieldAlert size={16} aria-hidden="true" />
        <span>ยืนยันก่อนดำเนินการจริง</span>
      </header>
      {parsed.warning && (
        <p className="tool-approval-warning" role="status">
          {parsed.warning}
        </p>
      )}
      <p className="tool-question-text tool-approval-headline">{parsed.headline}</p>
      {parsed.facts.length > 0 && (
        <dl className="tool-approval-facts">
          {parsed.facts.map((fact, index) => (
            <div key={index} className={fact.label ? 'tool-approval-row' : 'tool-approval-row plain'}>
              {fact.label && <dt>{fact.label}</dt>}
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {error && (
        <p role="alert" className="danger-text">
          {error}
        </p>
      )}
      <div className="tool-approval-actions">
        {question.options.map((label, index) => {
          const cancel = isCancelOption(label);
          return (
            <button
              key={index}
              type="button"
              className={cancel ? 'quiet tool-approval-cancel' : 'primary tool-approval-confirm'}
              disabled={busy}
              onClick={() => void decide(label)}
            >
              {label}
            </button>
          );
        })}
        {!hasCancelChoice && (
          <button
            type="button"
            className="quiet tool-approval-cancel"
            disabled={busy}
            onClick={() => void decide(null)}
          >
            ยกเลิกงานนี้
          </button>
        )}
      </div>
    </section>
  );
}
