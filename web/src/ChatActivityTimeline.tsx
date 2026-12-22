import { useEffect, useState } from 'react';
import { ThinkingScribble, waitingKind } from '../../harness/desktop/src/thinking-scribble.tsx';
import { formatStepDuration, stepDurations, type ActivityStep } from './chat-activity.ts';
import { ChevronRight } from './icons.tsx';
import { useElapsed } from './run-clock.ts';

function Timer({ since }: { since: number }) {
  const elapsed = useElapsed(since);
  return elapsed ? <span className="activity-detail">{elapsed}</span> : null;
}

/**
 * Collapsible activity timeline for an active or just-finished run.
 * Keeps a calm single status line for simple 1-step runs and lets users expand
 * chronological steps with elapsed time when the AI works across multiple stages.
 */
export function ChatActivityTimeline({
  steps,
  working,
  startedAt = 0,
  active,
  endedAt = 0,
}: {
  steps: readonly ActivityStep[];
  working?: string;
  startedAt?: number;
  active: boolean;
  endedAt?: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!active || !open) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, open]);

  if (active) {
    // Prefer the newest live SSE/polled step label so the header always matches the active step in the list.
    const label = steps.at(-1)?.label || working || 'กำลังเตรียมคำตอบ';
    if (steps.length <= 1) {
      return (
        <div className="activity" role="status" aria-live="polite">
          <ThinkingScribble kind={waitingKind(label)} />
          <span>{label}</span>
          <Timer since={startedAt} />
        </div>
      );
    }
    const durations = stepDurations(steps, now);
    return (
      <details
        className="activity-timeline"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary role="status" aria-live="polite">
          <ThinkingScribble kind={waitingKind(label)} />
          <span className="activity-current">{label}</span>
          <span className="activity-meta">· {steps.length} ขั้น</span>
          <Timer since={startedAt} />
          <ChevronRight size={14} className="activity-chevron" aria-hidden="true" />
        </summary>
        <ol className="activity-steps" aria-label="ขั้นตอนการทำงานของ AI">
          {steps.map((step, index) => {
            const isCurrent = index === steps.length - 1;
            return (
              <li
                key={`${step.at}-${index}`}
                className={isCurrent ? 'activity-step current' : 'activity-step'}
              >
                <span className="activity-step-label">{step.label}</span>
                <span className="activity-step-time">{formatStepDuration(durations[index])}</span>
              </li>
            );
          })}
        </ol>
      </details>
    );
  }

  if (steps.length <= 1 || !endedAt) return null;
  const totalMs = Math.max(0, endedAt - steps[0].at);
  const durations = stepDurations(steps, endedAt);
  return (
    <details
      className="activity-timeline saved"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <ChevronRight size={14} className="activity-chevron" aria-hidden="true" />
        <span>ขั้นตอนการทำงาน ({steps.length} ขั้น</span>
        <span className="activity-detail">· {formatStepDuration(totalMs)})</span>
      </summary>
      <ol className="activity-steps" aria-label="ขั้นตอนการทำงานของ AI">
        {steps.map((step, index) => (
          <li key={`${step.at}-${index}`} className="activity-step">
            <span className="activity-step-label">{step.label}</span>
            <span className="activity-step-time">{formatStepDuration(durations[index])}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
