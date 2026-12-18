import { RefreshCw, SlidersHorizontal, ChevronLeft, CircleHelp } from './icons.tsx';
import { localTime } from './assistant-priorities.ts';
import { WorkAdvice, type WorkContext } from './assistant-work-view.tsx';
import { AssistantPlan, useBriefClock } from './assistant-plan.tsx';
import type { HomeAssistant } from './home-intro.tsx';
import { priorities } from './assistant-priorities.ts';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  ActiveAssistantAutomationId,
  ActiveAssistantSnoozePreset,
  ActiveAssistantSource,
  ActiveAssistantState,
  ActiveAssistantSuggestion,
} from '@step/harness-core/contracts';
import { onForeground } from './foreground.ts';
import type { Host } from './host.ts';
import './assistant-mascot.css';
import { LiveMascotStage, type MascotActivity } from './pure-mascot';
export type { MascotActivity } from './pure-mascot';
import './morning-brief.css';

const day = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium' });
const moment = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const SOURCE_LABELS: Record<ActiveAssistantSource, string> = {
  calendar: 'ปฏิทิน',
  gmail: 'Gmail',
  tasks: 'Tasks',
  workspace: 'Workspace',
};
const KIND_LABELS: Record<ActiveAssistantState['suggestions'][number]['kind'], string> = {
  overlap: 'นัดซ้อนกัน',
  invitation: 'คำเชิญที่ยังไม่ได้ตอบ',
  'meeting-prep': 'เตรียมประชุม',
  'email-reply': 'อีเมลรอตอบ',
  'task-due': 'งานใกล้กำหนด',
  'meeting-transcript': 'ถอดเสียงประชุมเสร็จ',
  'receipt-review': 'ใบเสร็จมีจุดต้องตรวจ',
  'followup-due': 'ครบกำหนดติดตาม',
};
const AUTOMATION_COPY: Record<
  ActiveAssistantAutomationId,
  { title: string; detail: string; serviceLabel: string }
> = {
  'morning-brief': {
    title: 'สรุปเช้านี้ทุกวัน',
    detail: 'รวมนัดหมาย อีเมลสำคัญ และงานที่ครบกำหนดให้ในที่เดียว พร้อมอัปเดตระหว่างวัน',
    serviceLabel: 'Calendar',
  },
  'calendar-conflicts': {
    title: 'เตือนนัดซ้อนและเตรียมเข้าประชุม',
    detail: 'ตรวจเวลานัดชนกันและคำเชิญที่ยังไม่ตอบระหว่างวัน',
    serviceLabel: 'Calendar',
  },
  'meeting-auto-prep': {
    title: 'เตรียมบรีฟก่อนประชุมอัตโนมัติ',
    detail:
      'อ่านคำเชิญล่วงหน้า 30–60 นาทีแบบอ่านอย่างเดียว พร้อมเชื่อมโยงอีเมล งาน และชื่อไฟล์ใน Workspace รอให้ตรวจ',
    serviceLabel: 'Calendar',
  },
  'gmail-triage': {
    title: 'คัดกรองอีเมลที่ควรตอบกลับ',
    detail: 'สรุปอีเมลยังไม่อ่านจากคนจริง พร้อมเตรียมโครงร่างคำตอบรอให้ตรวจ',
    serviceLabel: 'Gmail',
  },
  'tasks-due': {
    title: 'ติดตามงานค้างใกล้ครบกำหนด',
    detail: 'ดึงงานที่ใกล้ถึงกำหนดหรือเลยกำหนดจาก Google Tasks มาวางแผนต่อ',
    serviceLabel: 'Tasks',
  },
  'workspace-events': {
    title: 'แจ้งเตือนงานใน STeP Workspace',
    detail: 'เตรียมรายการรอตรวจทันทีเมื่อถอดเสียงประชุมเสร็จ หรือเมื่อใบเสร็จมีจุดที่ควรตรวจซ้ำ',
    serviceLabel: 'Workspace',
  },
};

const label = (item: ActiveAssistantState['suggestions'][number]) => KIND_LABELS[item.kind];

function eventText(event: ActiveAssistantState['suggestions'][number]['events'][number]) {
  const when = event.allDay
    ? `${day.format(new Date(event.start))} · ${'ทั้งวัน'}`
    : moment.formatRange(new Date(event.start), new Date(event.end));
  return `${event.title || 'นัดไม่มีชื่อ'} · ${when}`;
}

function fallbackDraftText(item: ActiveAssistantState['suggestions'][number]) {
  const editAction = item.actions?.find((a) => !a.autoSubmit);
  if (editAction) return editAction.prompt;
  if (item.events.length) {
    return [
      `ช่วยเสนอทางเลือกสำหรับรายการปฏิทินนี้ (${label(item)})`,
      ...item.events.map((event) => `- ${eventText(event)}`),
    ].join('\n');
  }
  return [
    `ช่วยจัดการรายการนี้จากผู้ช่วย (${label(item)}: ${item.title || 'รายการ'})`,
    ...(item.summary ? [item.summary] : []),
    ...(item.preparedDraft ? ['', item.preparedDraft] : []),
  ].join('\n');
}

export function useActiveAssistant(
  host: Host,
  account: string | undefined,
  onError: (error: unknown) => void,
) {
  const [state, setState] = useState<ActiveAssistantState>();
  const [busy, setBusy] = useState(false);
  const [owner, setOwner] = useState<string>();
  const version = useRef(0);
  const updating = useRef(false);
  useEffect(() => {
    if (!account) return;
    let mounted = true;
    const refresh = async () => {
      if (updating.current) return;
      const request = ++version.current;
      const next = await host.call<ActiveAssistantState>('assistant.state').catch(() => undefined);
      if (mounted && request === version.current) {
        setState(next);
        setOwner(account);
      }
    };
    void refresh();
    const unsubscribe = onForeground(refresh);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 60_000);
    return () => {
      mounted = false;
      unsubscribe();
      clearInterval(interval);
      version.current++;
    };
  }, [host, account]);
  async function update(action: string, input: Record<string, unknown> = {}) {
    if (updating.current) return;
    updating.current = true;
    const request = ++version.current;
    setBusy(true);
    try {
      const next = await host.call<ActiveAssistantState>(action, input);
      if (request === version.current) setState(next);
    } catch (error) {
      if (request === version.current) onError(error);
    } finally {
      updating.current = false;
      if (request === version.current) setBusy(false);
    }
  }

  return { state: account && owner === account ? state : undefined, busy, update };
}

function readableBrief(state: ActiveAssistantState) {
  // The gateway can build a brief from Tasks or Gmail alone, even when Calendar is disconnected.
  return state.available &&
    state.lastCheck?.outcome !== 'failed' &&
    state.automations?.find((a) => a.id === 'morning-brief')?.enabled !== false &&
    state.brief?.sourcesUsed.every((src) => !state.connectedSources || state.connectedSources.includes(src))
    ? state.brief
    : null;
}

export function useMascotActivityMood({
  assistantState,
  assistantBusy,
  sessions,
}: {
  assistantState?: ActiveAssistantState | null;
  assistantBusy: boolean;
  sessions?: { status?: string }[];
}): MascotActivity {
  const [bootGreeting, setBootGreeting] = useState(true);
  const [justFinished, setJustFinished] = useState(false);
  const [sleepyIdle, setSleepyIdle] = useState(false);
  const wasBusyRef = useRef(false);

  const hasRunning = Boolean(sessions?.some((s) => s.status === 'running'));
  const hasWaiting = Boolean(sessions?.some((s) => s.status === 'waiting'));
  const hasError = Boolean(sessions?.some((s) => s.status === 'error'));
  const isWorking = hasRunning || assistantBusy;
  // Reuse the authorized brief refreshed by the app. No extra calendar request or polling.
  const meetingSoon = useMemo(() => {
    const brief = assistantState?.enabled && readableBrief(assistantState);
    return (
      brief &&
      priorities(brief, Date.now()).some(
        (row) => row.source === 'calendar' && row.rank === 0 && row.minutes > 0,
      )
    );
  }, [assistantState]);

  useEffect(() => {
    const timer = window.setTimeout(() => setBootGreeting(false), 3800);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let finishTimer = 0;
    if (wasBusyRef.current && !isWorking && !hasError) {
      setJustFinished(true);
      finishTimer = window.setTimeout(() => setJustFinished(false), 4500);
    }
    if (isWorking || hasError) setJustFinished(false);
    wasBusyRef.current = isWorking;
    return () => window.clearTimeout(finishTimer);
  }, [isWorking, hasError]);

  useEffect(() => {
    if (isWorking || hasWaiting || bootGreeting) {
      setSleepyIdle(false);
      return;
    }
    let sleepTimer = 0;
    const arm = () => {
      window.clearTimeout(sleepTimer);
      setSleepyIdle(false);
      sleepTimer = window.setTimeout(() => setSleepyIdle(true), 45_000);
    };
    arm();
    const events: (keyof WindowEventMap)[] = ['pointermove', 'keydown', 'touchstart', 'focus'];
    events.forEach((ev) => window.addEventListener(ev, arm, { passive: true }));
    return () => {
      window.clearTimeout(sleepTimer);
      events.forEach((ev) => window.removeEventListener(ev, arm));
    };
  }, [isWorking, hasWaiting, bootGreeting]);

  const quietHoursActive = Boolean(assistantState?.inQuietHours);
  const hasWorkspaceProactive = Boolean(
    assistantState?.suggestions.some((item) => item.source === 'workspace'),
  );

  if (assistantBusy) return 'thinking';
  if (hasRunning) return 'working';
  if (hasWaiting) return 'thinking';
  if (justFinished) return 'success';
  if (
    hasError ||
    (!quietHoursActive &&
      (meetingSoon ||
        hasWorkspaceProactive ||
        (assistantState?.enabled && assistantState.suggestions.length > 0) ||
        assistantState?.lastCheck?.outcome === 'failed'))
  ) {
    return 'alert';
  }
  if (bootGreeting) return 'greeting';
  if (sleepyIdle || quietHoursActive || (assistantState && !assistantState.enabled && !hasWorkspaceProactive))
    return 'sleep';
  return 'idle';
}

function AssistantMascot({
  active,
  busy,
  activity = 'idle',
}: {
  active: boolean;
  busy: boolean;
  activity?: MascotActivity;
}) {
  // Greet on opening a quiet inbox. A tap can replay the wave even while checks are paused.
  const quiet = activity === 'idle' || activity === 'sleep' || activity === 'greeting';
  const [greeting, setGreeting] = useState(quiet);
  const [replay, setReplay] = useState(0);
  useEffect(() => {
    if (!greeting) return;
    const timer = window.setTimeout(() => setGreeting(false), 2450);
    return () => window.clearTimeout(timer);
  }, [greeting, replay]);
  const resting = !active && activity === 'idle' ? 'sleep' : activity;
  const mood = busy ? 'thinking' : greeting && (quiet || replay > 0) ? 'greeting' : resting;
  return (
    <button
      type="button"
      className="assistant-mascot assistant-mascot-hit"
      aria-label="ทักทายผู้ช่วย"
      onClick={() => {
        setGreeting(true);
        setReplay((n) => n + 1);
      }}
    >
      <LiveMascotStage key={replay} width={80} height={58} activity={mood} />
    </button>
  );
}

export function AssistantShortcut({
  count = 0,
  activity = 'idle',
  onOpen,
}: {
  count?: number;
  activity?: MascotActivity;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="assistant-shortcut"
      aria-haspopup="dialog"
      title={count > 0 ? `ผู้ช่วยของฉัน (${count})` : 'ผู้ช่วยของฉัน'}
      onClick={onOpen}
    >
      <LiveMascotStage width={32} height={23} activity={activity} />
      <span>ผู้ช่วยของฉัน</span>
      {count > 0 && <small className="assistant-count-pill">{count > 99 ? '99+' : count}</small>}
    </button>
  );
}

/** One mobile entry for the inbox, controls and usage help. Keep the guide reachable even without Google. */
export function AssistantHomeStrip({
  state,
  count,
  onOpen,
  activity,
}: {
  count: number;
  state?: ActiveAssistantState;
  onOpen: () => void;
  activity: MascotActivity;
}) {
  return (
    <section aria-label="สรุปจากผู้ช่วยของฉัน">
      <button
        type="button"
        className="quiet mobile-inbox"
        onClick={onOpen}
        aria-haspopup="dialog"
        aria-label={
          state ? 'เปิดกล่องผู้ช่วย' + (count ? ' ' + count + ' รายการ' : '') : 'ผู้ช่วย ถามวิธีใช้'
        }
      >
        <span className="mobile-tab-symbol">
          <LiveMascotStage width={32} height={25} activity={activity} />
          {count > 0 && <small>{count > 99 ? '99+' : count}</small>}
        </span>
        <span>ผู้ช่วย</span>
      </button>
    </section>
  );
}

export function ActiveAssistantCard({
  work,
  readMeeting,
  state,
  busy,
  activity = 'idle',
  update,
  onDraft,
  onRun,
  onHelp,
}: {
  work: WorkContext;
  readMeeting: HomeAssistant['read'];
  state: ActiveAssistantState;
  busy: boolean;
  activity?: MascotActivity;
  update: ReturnType<typeof useActiveAssistant>['update'];
  onDraft: (text: string) => void;
  onRun?: (prompt: string, title?: string) => void;
  /** Phones: the how-to guide sits with the other header icons instead of floating over the inbox. */
  onHelp?: () => void;
}) {
  const [tab, setTab] = useState<'inbox' | 'automations'>('inbox');
  const [followTitle, setFollowTitle] = useState('');
  const [followWaitingOn, setFollowWaitingOn] = useState('');
  const [followHours, setFollowHours] = useState(24);
  const headingId = useId();
  const now = useBriefClock(state.brief?.generatedAt);
  const brief = readableBrief(state);
  const runOrDraft = (prompt: string, title?: string) => {
    if (onRun) onRun(prompt, title);
    else onDraft(prompt);
  };

  const checked = state.lastCheck && new Date(state.lastCheck.at);
  const checkedAt =
    checked && day.format(checked) === day.format(now)
      ? localTime(+checked)
      : checked
        ? moment.format(checked)
        : '';
  const hasSettings =
    state.enabled || Boolean(state.automations?.length) || Boolean(state.mutedRules?.length);
  const settings = hasSettings && tab === 'automations';
  const switchLabel = settings ? 'กล่องงาน' : 'งานอัตโนมัติ';
  const preparedItems = state.suggestions.filter(
    (item) => Boolean(item.preparedPack) || item.source === 'workspace',
  );
  const followItems = state.suggestions.filter((item) => !item.preparedPack && item.source !== 'workspace');
  const trackedFollowUps = state.followUps ?? [];
  const mutedRules = state.mutedRules ?? [];
  const snoozeItem = (id: string, preset: ActiveAssistantSnoozePreset) =>
    void update('assistant.snooze', { id, preset });
  const submitFollowUp = () => {
    const trimmed = followTitle.trim();
    if (!trimmed) return;
    void update('assistant.addFollowUp', {
      title: trimmed,
      waitingOn: followWaitingOn.trim() || undefined,
      afterHours: followHours,
    });
    setFollowTitle('');
    setFollowWaitingOn('');
  };
  const quietHours = state.quietHours ?? { enabled: true, start: '18:00', end: '08:00' };
  const saveQuietHours = (patch: Partial<typeof quietHours>) =>
    void update('assistant.setEnabled', {
      enabled: state.enabled,
      quietHours: { ...quietHours, ...patch },
    });

  const renderSuggestionCard = (item: ActiveAssistantSuggestion) => {
    const primary = item.actions?.find((a) => a.autoSubmit);
    const primaryDraftAction = item.actions?.[0];
    const draftText = fallbackDraftText(item);
    const pack = item.preparedPack;
    return (
      <li key={item.id} className={`assistant-suggestion-card${pack ? ' has-pack' : ''}`}>
        <div className="assistant-suggestion-head">
          <div className="assistant-suggestion-tags">
            {item.source && <span className="badge muted-chip">{SOURCE_LABELS[item.source]}</span>}
            <span className="badge">{label(item)}</span>
            {item.status === 'needs_review' && <span className="badge ready">พร้อมตรวจ</span>}
            {item.priority === 'high' && <span className="badge warn">ด่วน</span>}
          </div>
        </div>
        <div className="morning-brief-what">
          <strong>{item.title || label(item)}</strong>
          {item.summary && <small>{item.summary}</small>}
          {!item.summary && item.events.map((event, index) => <small key={index}>{eventText(event)}</small>)}
        </div>
        {pack && (
          <div className="assistant-prepared-pack" role="region" aria-label="บรีฟที่เตรียมไว้ล่วงหน้า">
            <dl className="assistant-pack-dl">
              {pack.topic && (
                <div>
                  <dt>วาระ</dt>
                  <dd>{pack.topic}</dd>
                </div>
              )}
              {pack.decision && (
                <div>
                  <dt>ต้องตัดสินใจ</dt>
                  <dd>{pack.decision}</dd>
                </div>
              )}
              {pack.preparation && (
                <div>
                  <dt>สิ่งที่ต้องเตรียม</dt>
                  <dd>{pack.preparation}</dd>
                </div>
              )}
              {pack.location && (
                <div>
                  <dt>สถานที่</dt>
                  <dd>{pack.location}</dd>
                </div>
              )}
            </dl>
            {pack.relatedEmails?.length || pack.relatedTasks?.length || pack.relatedFiles?.length ? (
              <div className="assistant-pack-links">
                <small>ข้อมูลที่เชื่อมโยงกัน</small>
                <ul>
                  {pack.relatedEmails?.map((m, idx) => (
                    <li key={`m-${idx}`}>
                      อีเมล: {m.subject} ({m.from})
                    </li>
                  ))}
                  {pack.relatedTasks?.map((t, idx) => (
                    <li key={`t-${idx}`}>
                      งาน: {t.title}
                      {t.overdue ? ' (เลยกำหนด)' : ''}
                    </li>
                  ))}
                  {pack.relatedFiles?.map((f, idx) => (
                    <li key={`f-${idx}`}>เอกสาร Workspace: {f.name}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {pack.checklist.length > 0 && (
              <ul className="assistant-pack-checklist">
                {pack.checklist.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {!pack && item.preparedDraft && (
          <details className="assistant-prepared-draft">
            <summary>ดูร่างที่เตรียมไว้</summary>
            <pre>{item.preparedDraft}</pre>
          </details>
        )}
        <div className="assistant-suggestion-actions">
          {primary && (
            <button
              type="button"
              className="primary small"
              onClick={() => runOrDraft(primary.prompt, item.title || label(item))}
            >
              {primary.label}
            </button>
          )}
          {!primary && (pack || item.source === 'workspace') ? (
            <button
              type="button"
              className="primary small"
              onClick={() => onDraft(primaryDraftAction?.prompt ?? draftText)}
            >
              {primaryDraftAction?.label ?? 'ร่างคำขอให้ช่วยต่อ'}
            </button>
          ) : (
            <button type="button" className="quiet small" onClick={() => onDraft(draftText)}>
              ร่างคำขอให้ช่วยต่อ
            </button>
          )}
          <button
            type="button"
            className="quiet small"
            disabled={busy}
            title="เลื่อนเตือน 15 นาที"
            onClick={() => snoozeItem(item.id, '15m')}
          >
            เลื่อน 15 นาที
          </button>
          <button
            type="button"
            className="quiet small"
            disabled={busy}
            title="เลื่อนเตือน 1 ชั่วโมง"
            onClick={() => snoozeItem(item.id, '1h')}
          >
            1 ชม.
          </button>
          {item.kind === 'followup-due' ? (
            <button
              type="button"
              className="quiet small"
              disabled={busy}
              onClick={() =>
                void update('assistant.resolveFollowUp', { id: item.meta?.followUpId ?? item.id })
              }
            >
              ปิดงานติดตามแล้ว
            </button>
          ) : (
            <button
              type="button"
              className="quiet small"
              disabled={busy}
              title="บันทึกไว้ติดตามผลอีกครั้งใน 24 ชั่วโมง"
              onClick={() =>
                void update('assistant.addFollowUp', {
                  title: item.title || label(item),
                  waitingOn: item.meta?.from,
                  afterHours: 24,
                  sourceKind: item.kind,
                  workspaceId: item.meta?.workspaceId,
                })
              }
            >
              ติดตามต่อ 24 ชม.
            </button>
          )}
          {item.kind === 'email-reply' && item.meta?.from && (
            <button
              type="button"
              className="quiet small"
              disabled={busy}
              title={`งดเตือนอีเมลจาก ${item.meta.from}`}
              onClick={() =>
                void update('assistant.mute', {
                  type: 'sender',
                  value: item.meta!.from,
                  label: item.meta!.from,
                })
              }
            >
              งดเตือนผู้ส่งนี้
            </button>
          )}
          <button
            type="button"
            className="quiet small"
            disabled={busy}
            onClick={() => void update('assistant.dismiss', { id: item.id })}
          >
            ซ่อน
          </button>
        </div>
      </li>
    );
  };

  return (
    <section className="active-assistant" aria-labelledby={headingId}>
      <header className="assistant-inbox-header">
        <div className="assistant-inbox-identity">
          <AssistantMascot active={state.enabled} busy={busy} activity={activity} />
          <div className="assistant-inbox-meta">
            <strong id={headingId} className="sr-only">
              {'สถานะผู้ช่วย'}
            </strong>
            <div className="assistant-inbox-status-row" role="status">
              <strong className={state.enabled ? 'assistant-on' : ''}>
                {settings
                  ? 'งานอัตโนมัติ'
                  : !state.enabled
                    ? 'พักอยู่'
                    : checkedAt
                      ? 'ตรวจล่าสุด ' + checkedAt
                      : 'เปิดแล้ว'}
              </strong>
              {state.inQuietHours && <b>{'ช่วงงดรบกวน'}</b>}
              {state.enabled && state.lastCheck?.outcome === 'partial' && <b>{'อ่านได้บางส่วน'}</b>}
              {state.enabled && state.lastCheck?.outcome === 'failed' && <b>{'อ่านข้อมูลไม่สำเร็จ'}</b>}
              {(state.snoozedCount ?? 0) > 0 && !settings && (
                <small className="muted">{'เลื่อนไว้ ' + state.snoozedCount + ' รายการ'}</small>
              )}
            </div>
            {!state.enabled && (
              <p className="muted small">{'อ่านเฉพาะข้อมูลที่อนุญาตเพื่อช่วยเตรียมนัด อีเมล และงานค้าง'}</p>
            )}
          </div>
        </div>
        <div className="assistant-inbox-controls">
          {state.enabled && !settings && state.available && (
            <button
              type="button"
              className="quiet inbox-icon"
              disabled={busy}
              title={'ตรวจตอนนี้เลย'}
              aria-label={busy ? 'กำลังตรวจ…' : 'ตรวจตอนนี้เลย'}
              onClick={() => void update('assistant.run')}
            >
              <RefreshCw size={18} aria-hidden="true" />
            </button>
          )}
          {hasSettings && (
            <button
              type="button"
              className="quiet inbox-icon"
              title={switchLabel}
              aria-label={switchLabel}
              onClick={() => setTab(settings ? 'inbox' : 'automations')}
            >
              {settings ? (
                <ChevronLeft size={20} aria-hidden="true" />
              ) : (
                <SlidersHorizontal size={18} aria-hidden="true" />
              )}
            </button>
          )}
          {onHelp && (
            <button
              type="button"
              className="quiet inbox-icon"
              title={'ถามวิธีใช้'}
              aria-label={'ถามวิธีใช้'}
              onClick={onHelp}
            >
              <CircleHelp size={18} aria-hidden="true" />
            </button>
          )}
          {!state.enabled && state.available && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => {
                setTab('inbox');
                void update('assistant.setEnabled', { enabled: true });
              }}
            >
              {'อนุญาตให้ตรวจทุกวัน'}
            </button>
          )}
        </div>
      </header>

      {!state.available && (
        <p className="assistant-connect-hint">
          เปิดสิทธิ์อ่าน Calendar / Gmail / Tasks ใน <a href="/settings?tab=google">ตั้งค่า Google</a>{' '}
          เพื่อให้ผู้ช่วยเตรียมบรีฟและร่างงานรอไว้ให้คุณ
        </p>
      )}

      {!state.enabled && preparedItems.length > 0 && !settings && (
        <section className="assistant-prepared-inbox" aria-label="เตรียมไว้พร้อมตรวจ">
          <h3 className="assistant-section-title">เตรียมไว้พร้อมตรวจ ({preparedItems.length})</h3>
          <ul className="assistant-suggestion-list">{preparedItems.map(renderSuggestionCard)}</ul>
        </section>
      )}

      {!state.enabled && !settings && <LocalWork key={work.scope} work={work} now={now} />}
      {(state.enabled || settings) && (
        <>
          {tab === 'inbox' ? (
            <div className="assistant-tab-body">
              {preparedItems.length > 0 && (
                <section className="assistant-prepared-inbox" aria-label="เตรียมไว้พร้อมตรวจ">
                  <h3 className="assistant-section-title">เตรียมไว้พร้อมตรวจ ({preparedItems.length})</h3>
                  <ul className="assistant-suggestion-list">{preparedItems.map(renderSuggestionCard)}</ul>
                </section>
              )}
              {brief && (
                <AssistantPlan
                  now={now}
                  brief={brief}
                  key={brief.generatedAt}
                  read={readMeeting}
                  onDraft={onDraft}
                />
              )}
              <WorkAdvice key={work.scope} work={work} brief={brief} now={now} />
              {followItems.length > 0 ? (
                <details className="inbox-group assistant-follow">
                  <summary>
                    {followItems.length === 1
                      ? label(followItems[0])
                      : 'ข้อเสนอให้ทำต่อ (' + followItems.length + ')'}
                    {followItems.some((item) => item.priority === 'high') && (
                      <small className="badge warn">{'ด่วน'}</small>
                    )}
                  </summary>
                  <ul className="assistant-suggestion-list">{followItems.map(renderSuggestionCard)}</ul>
                </details>
              ) : (
                !brief &&
                !preparedItems.length && <p className="muted assistant-empty-note">ไม่มีข้อเสนอที่รอติดตาม</p>
              )}
              <details className="inbox-group assistant-followup-box">
                <summary>
                  {trackedFollowUps.length > 0
                    ? `เรื่องที่รอติดตาม (${trackedFollowUps.length})`
                    : 'ติดตามเรื่องรอคำตอบ'}
                </summary>
                <div className="assistant-followup-panel">
                  {trackedFollowUps.length > 0 && (
                    <ul className="assistant-followup-list">
                      {trackedFollowUps.map((fu) => (
                        <li key={fu.id} className="assistant-followup-row">
                          <div className="assistant-followup-copy">
                            <strong>{fu.title}</strong>
                            <small className="muted">
                              {fu.waitingOn ? `รอจาก ${fu.waitingOn} · ` : ''}
                              เตือน {moment.format(new Date(fu.dueAt))}
                            </small>
                          </div>
                          <button
                            type="button"
                            className="quiet small"
                            disabled={busy}
                            onClick={() => void update('assistant.resolveFollowUp', { id: fu.id })}
                          >
                            ปิดงานแล้ว
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="assistant-followup-form">
                    <input
                      type="text"
                      aria-label="เรื่องที่ต้องการติดตาม"
                      placeholder="เพิ่มเรื่องที่รอคำตอบ เช่น รอผลอนุมัติ TOR"
                      value={followTitle}
                      maxLength={140}
                      onChange={(e) => setFollowTitle(e.target.value)}
                    />
                    <div className="assistant-followup-form-row">
                      <input
                        type="text"
                        aria-label="ผู้ที่รอคำตอบ"
                        placeholder="รอจากใคร (ไม่บังคับ)"
                        value={followWaitingOn}
                        maxLength={100}
                        onChange={(e) => setFollowWaitingOn(e.target.value)}
                      />
                      <select
                        aria-label="เตือนอีกครั้งใน"
                        value={followHours}
                        onChange={(e) => setFollowHours(Number(e.target.value))}
                      >
                        <option value={24}>24 ชม.</option>
                        <option value={48}>2 วัน</option>
                        <option value={72}>3 วัน</option>
                      </select>
                      <button
                        type="button"
                        className="primary small"
                        disabled={busy || !followTitle.trim()}
                        onClick={submitFollowUp}
                      >
                        บันทึกติดตาม
                      </button>
                    </div>
                  </div>
                </div>
              </details>
            </div>
          ) : (
            <div className="assistant-tab-body">
              <p className="muted small">
                ตรวจอัตโนมัติตั้งแต่ 08:30 น. และอัปเดตระหว่างวันทุก 30 นาทีนอกช่วงเวลางดรบกวน
              </p>
              <div className="inbox-sources">
                <span>{state.connectedSources?.map((src) => SOURCE_LABELS[src]).join(' · ')}</span>
                {state.enabled && state.available && (
                  <button
                    type="button"
                    className="quiet small"
                    disabled={busy}
                    onClick={() => {
                      setTab('inbox');
                      void update('assistant.setEnabled', { enabled: false });
                    }}
                  >
                    {'พักการตรวจ'}
                  </button>
                )}
              </div>
              {brief && (
                <p className="muted small">
                  {brief.dateLabel} · {brief.headline}
                </p>
              )}
              <div className="assistant-quiet-hours" role="group" aria-label="ช่วงเวลางดรบกวน">
                <div className="assistant-automation-row">
                  <div className="assistant-automation-copy">
                    <strong>ช่วงเวลางดรบกวน (Quiet Hours)</strong>
                    <small className="muted">
                      งดตรวจอัตโนมัติและงดกระตุ้นเตือนนอกเวลางาน (เวลาประเทศไทย)
                    </small>
                  </div>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="เปิดช่วงเวลางดรบกวน"
                    checked={quietHours.enabled}
                    disabled={busy}
                    onChange={(e) => saveQuietHours({ enabled: e.target.checked })}
                  />
                </div>
                {quietHours.enabled && (
                  <div className="assistant-quiet-times">
                    <label>
                      <span>ตั้งแต่</span>
                      <input
                        type="time"
                        aria-label="เวลาเริ่มงดรบกวน"
                        value={quietHours.start}
                        disabled={busy}
                        onChange={(e) => {
                          if (/^([01]\d|2[0-3]):[0-5]\d$/.test(e.target.value))
                            saveQuietHours({ start: e.target.value });
                        }}
                      />
                    </label>
                    <label>
                      <span>ถึง</span>
                      <input
                        type="time"
                        aria-label="เวลาสิ้นสุดงดรบกวน"
                        value={quietHours.end}
                        disabled={busy}
                        onChange={(e) => {
                          if (/^([01]\d|2[0-3]):[0-5]\d$/.test(e.target.value))
                            saveQuietHours({ end: e.target.value });
                        }}
                      />
                    </label>
                  </div>
                )}
              </div>
              <div className="assistant-mute-rules" role="region" aria-label="กฎการงดเตือน">
                <div className="assistant-automation-copy">
                  <strong>กฎการงดเตือน ({mutedRules.length})</strong>
                  <small className="muted">
                    ผู้ช่วยจำผู้ส่งหรือหัวข้อที่คุณเลือกงดเตือน และสามารถยกเลิกได้ทุกเมื่อ
                  </small>
                </div>
                {mutedRules.length > 0 ? (
                  <ul className="assistant-mute-list">
                    {mutedRules.map((rule) => (
                      <li key={rule.id} className="assistant-mute-row">
                        <div className="assistant-followup-copy">
                          <strong>{rule.label}</strong>
                          <small className="muted">{rule.type === 'sender' ? 'ผู้ส่งอีเมล' : 'หัวข้อ'}</small>
                        </div>
                        <button
                          type="button"
                          className="quiet small"
                          disabled={busy}
                          onClick={() => void update('assistant.unmute', { id: rule.id })}
                        >
                          เลิกซ่อน
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <small className="muted">ยังไม่มีรายการที่งดเตือน</small>
                )}
              </div>
              <ul className="assistant-automation-list">
                {(state.automations ?? []).map((auto) => {
                  const copy = AUTOMATION_COPY[auto.id];
                  const daily =
                    auto.id === 'morning-brief' && state.connectedSources?.length
                      ? state.connectedSources.map((src) => SOURCE_LABELS[src]).join(' · ')
                      : '';
                  const available = auto.available || Boolean(daily);
                  return (
                    <li key={auto.id} className="assistant-automation-row">
                      <div className="assistant-automation-copy">
                        <strong>{copy.title}</strong>
                        <small className="muted">{copy.detail}</small>
                        <small className="muted">
                          กำหนดการ: {auto.scheduleLabel} · แหล่งข้อมูล: {daily || copy.serviceLabel}
                          {!available ? ' (ยังไม่เชื่อมต่อสิทธิ์นี้)' : ''}
                        </small>
                      </div>
                      {available ? (
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={copy.title}
                          checked={auto.enabled}
                          disabled={busy}
                          onChange={(e) =>
                            void update('assistant.setEnabled', {
                              enabled: state.enabled,
                              automations: { [auto.id]: e.target.checked },
                            })
                          }
                        />
                      ) : (
                        <a className="button small" href="/settings?tab=google">
                          เชื่อมต่อ
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function LocalWork({ work, now }: { work: WorkContext; now: number }) {
  const [shown, setShown] = useState(false);
  return shown ? (
    <WorkAdvice key={work.scope} work={work} now={now} brief={null} manual />
  ) : (
    <button type="button" className="quiet small" onClick={() => setShown(true)}>
      {'ดูคำแนะนำจากงานและความจำในแอป'}
    </button>
  );
}
