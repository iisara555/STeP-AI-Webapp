import { useEffect, useState, type ComponentType } from 'react';
import {
  AppWindow,
  BookOpen,
  Bookmark,
  Calculator,
  CalendarClock,
  FileSearch,
  FileText,
  Globe,
  History,
  Image,
  KeyRound,
  ListChecks,
  LoaderCircle,
  MessageCircleQuestion,
  OctagonAlert,
  Presentation,
  Puzzle,
  Search,
  Sheet,
  Table,
  AudioLines,
} from 'lucide-react';
import { ThinkingScribble, waitingKind } from '../../harness/desktop/src/thinking-scribble.tsx';
import {
  doneLabel,
  formatStepDuration,
  stepDurations,
  toolFailed,
  toolFailure,
  type ActivityStep,
  type ToolCall,
} from './chat-activity.ts';
import { ChevronRight } from './icons.tsx';
import { useElapsed } from './run-clock.ts';

function Timer({ since }: { since: number }) {
  const elapsed = useElapsed(since);
  return elapsed ? <span className="activity-detail">{elapsed}</span> : null;
}

type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean | 'true' }>;
const TOOL_ICONS: Record<string, Icon> = {
  skill: Puzzle,
  tool_describe: Puzzle,
  reference: BookOpen,
  web_search: Search,
  web_fetch: Globe,
  web_extract: Globe,
  browser: Globe,
  browser_control: Globe,
  browser_vault: KeyRound,
  search_files: FileSearch,
  session_search: History,
  sheet_read: Table,
  sheet_create: Sheet,
  sheet_edit: Sheet,
  slides_create: Presentation,
  doc_create: FileText,
  artifact_save: FileText,
  plan: ListChecks,
  plan_update: ListChecks,
  sandbox: Calculator,
  image_generate: Image,
  vision_analyze: Image,
  media_create: AudioLines,
  memory: Bookmark,
  schedule: CalendarClock,
  mcp_search: AppWindow,
  mcp_call: AppWindow,
  google_workspace: AppWindow,
  ask_user: MessageCircleQuestion,
};
const toolIcon = (tool: string): Icon => TOOL_ICONS[tool] ?? FileSearch;

/** The last few tools used, as small overlapping icons; a failed one is red. */
function ToolStrip({ tools }: { tools: readonly ToolCall[] }) {
  return (
    <span className="tool-strip" aria-hidden="true">
      {tools.slice(-4).map((call) => {
        const ToolIcon = toolIcon(call.tool);
        return (
          <span key={call.id} className={toolFailed(call) ? 'tool-strip-icon failed' : 'tool-strip-icon'}>
            <ToolIcon size={12} />
          </span>
        );
      })}
    </span>
  );
}

/** One row per tool call: its icon, what it did, what it worked on, how long it took, and why it failed. */
function ToolRows({ tools, now }: { tools: readonly ToolCall[]; now: number }) {
  return (
    <ol className="tool-steps" aria-label="เครื่องมือที่ AI ใช้">
      {tools.map((call) => {
        const running = call.endAt === undefined;
        const failed = toolFailed(call);
        const ToolIcon = toolIcon(call.tool);
        return (
          <li key={call.id} className={'tool-step' + (running ? ' current' : '') + (failed ? ' failed' : '')}>
            <span className="tool-step-icon">
              {running ? (
                <LoaderCircle size={14} className="spin" aria-label="กำลังทำ" />
              ) : failed ? (
                <OctagonAlert size={14} aria-label="ไม่สำเร็จ" />
              ) : (
                <ToolIcon size={14} aria-hidden="true" />
              )}
            </span>
            <span className="tool-step-text">
              <span className="tool-step-label">{running ? call.label : doneLabel(call.label)}</span>
              {call.target && (
                <span className="tool-step-target" title={call.target}>
                  {call.target}
                </span>
              )}
              {failed && <span className="tool-step-error">{toolFailure(call.code)}</span>}
            </span>
            <span className="tool-step-time">
              {running ? '' : formatStepDuration((call.endAt ?? now) - call.at)}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Collapsible activity timeline for an active or just-finished run.
 * Keeps a calm single status line for simple 1-step runs and lets users expand
 * chronological steps with elapsed time when the AI works across multiple stages.
 * When the Gateway tells each tool call (`tools`), the open list is the tool card instead (the idea of affectUI's Tool
 * Call Card): one row per call with what it worked on and how it ended, folded into one line once the answer is done.
 */
export function ChatActivityTimeline({
  steps,
  tools = [],
  working,
  startedAt = 0,
  active,
  endedAt = 0,
}: {
  steps: readonly ActivityStep[];
  tools?: readonly ToolCall[];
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
    // The running call this line is about, to name what it works on beside it.
    const current = [...tools].reverse().find((call) => call.endAt === undefined && call.label === label);
    if (steps.length <= 1 && tools.length === 0) {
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
        className={'activity-timeline' + (tools.length ? ' has-tools' : '')}
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary role="status" aria-live="polite">
          <ThinkingScribble kind={waitingKind(label)} />
          <span className="activity-current">{label}</span>
          {current?.target ? (
            <span className="activity-target">{current.target}</span>
          ) : (
            !tools.length && <span className="activity-meta">{steps.length} ขั้น</span>
          )}
          <Timer since={startedAt} />
          <ChevronRight size={14} className="activity-chevron" aria-hidden="true" />
        </summary>
        {tools.length ? (
          <ToolRows tools={tools} now={now} />
        ) : (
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
        )}
      </details>
    );
  }

  if (!endedAt) return null;
  if (tools.length) {
    const startAt = Math.min(tools[0].at, steps[0]?.at ?? tools[0].at);
    return (
      <details
        className="activity-timeline saved has-tools"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>
          <ToolStrip tools={tools} />
          <span>ใช้เครื่องมือ {tools.length} ครั้ง</span>
          <span className="activity-detail">{formatStepDuration(Math.max(0, endedAt - startAt))}</span>
          <ChevronRight size={14} className="activity-chevron" aria-hidden="true" />
        </summary>
        <ToolRows tools={tools} now={endedAt} />
      </details>
    );
  }
  if (steps.length <= 1) return null;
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
        <span>ขั้นตอนการทำงาน · {steps.length} ขั้น</span>
        <span className="activity-detail">{formatStepDuration(totalMs)}</span>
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
