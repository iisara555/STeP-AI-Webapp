import { useMemo, useState } from 'react';
import type { ActiveAssistantBrief } from '@step/harness-core/contracts';
import { detectDraftHint } from './draft-hints.ts';

/**
 * Quiet, 1-line contextual draft companion bar rendered beside an active document draft.
 * Zero automatic model calls; clicking the action only pre-fills the composer for human review.
 */
export function DraftHintBar({
  sessionId,
  title,
  draft,
  documentTool,
  brief,
  quietHours,
  onUsePrompt,
}: {
  sessionId: string;
  title: string;
  draft: string;
  documentTool?: string;
  brief?: ActiveAssistantBrief | null;
  quietHours?: boolean;
  onUsePrompt: (prompt: string) => void;
}) {
  const [dismissed, setDismissed] = useState<Record<string, true>>({});
  const hint = useMemo(
    () => (quietHours ? null : detectDraftHint({ title, draft, documentTool, brief })),
    [quietHours, title, draft, documentTool, brief],
  );
  if (!hint) return null;
  const key = `${sessionId}:${hint.id}`;
  if (dismissed[key]) return null;

  return (
    <aside className="draft-hint-bar" role="status" aria-label="คำแนะนำระหว่างร่างเอกสาร">
      <span className="draft-hint-indicator" aria-hidden="true" />
      <div className="draft-hint-copy">
        <span className="draft-hint-badge">{hint.badge}</span>
        <span>{hint.text}</span>
      </div>
      <div className="draft-hint-actions">
        <button type="button" className="quiet small draft-hint-cta" onClick={() => onUsePrompt(hint.prompt)}>
          {hint.actionLabel}
        </button>
        <button
          type="button"
          className="quiet small"
          aria-label="ซ่อนคำแนะนำนี้"
          onClick={() => setDismissed((prev) => ({ ...prev, [key]: true }))}
        >
          ซ่อน
        </button>
      </div>
    </aside>
  );
}
