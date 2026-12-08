import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  ActiveAssistantAutomationId,
  ActiveAssistantSource,
  ActiveAssistantState,
} from '@step/harness-core/contracts';
import { onForeground } from './foreground.ts';
import type { Host } from './host.ts';
import mascot from './assets/step-assistant-mascot.webp';
import headSprite from './assets/step-assistant-head.webp';
import earLeftSprite from './assets/step-assistant-ear-left.webp';
import earRightSprite from './assets/step-assistant-ear-right.webp';
import greetingSprite from './assets/step-assistant-greeting.webp';
import thinkingSprite from './assets/step-assistant-thinking.webp';
import workingSprite from './assets/step-assistant-working.webp';
import successSprite from './assets/step-assistant-success.webp';
import sleepSprite from './assets/step-assistant-sleep.webp';
import alertSprite from './assets/step-assistant-alert.webp';
import earWiggle from './assets/step-assistant-ear-wiggle.webp';
import './assistant-mascot.css';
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
};
const KIND_LABELS: Record<ActiveAssistantState['suggestions'][number]['kind'], string> = {
  overlap: 'นัดซ้อนกัน',
  invitation: 'คำเชิญที่ยังไม่ได้ตอบ',
  'meeting-prep': 'เตรียมประชุม',
  'email-reply': 'อีเมลรอตอบ',
  'task-due': 'งานใกล้กำหนด',
};
const AUTOMATION_COPY: Record<
  ActiveAssistantAutomationId,
  { title: string; detail: string; serviceLabel: string }
> = {
  'morning-brief': {
    title: 'สรุปเช้านี้ทุกวัน',
    detail: 'รวมนัดหมาย อีเมลสำคัญ และงานที่ครบกำหนดให้ในที่เดียว',
    serviceLabel: 'Calendar',
  },
  'calendar-conflicts': {
    title: 'เตือนนัดซ้อนและเตรียมเข้าประชุม',
    detail: 'ตรวจเวลานัดชนกัน คำเชิญที่ยังไม่ตอบ และร่างบรีฟก่อนประชุม',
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

export type MascotActivity = 'idle' | 'greeting' | 'thinking' | 'working' | 'success' | 'sleep' | 'alert';

const MOOD_SPRITES: Record<Exclude<MascotActivity, 'idle'>, string> = {
  greeting: greetingSprite,
  thinking: thinkingSprite,
  working: workingSprite,
  success: successSprite,
  sleep: sleepSprite,
  alert: alertSprite,
};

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

  if (assistantBusy) return 'thinking';
  if (hasRunning) return 'working';
  if (hasWaiting) return 'thinking';
  if (justFinished) return 'success';
  if (
    hasError ||
    (assistantState?.enabled && assistantState.suggestions.length > 0) ||
    assistantState?.lastCheck?.outcome === 'failed'
  ) {
    return 'alert';
  }
  if (assistantState && !assistantState.enabled) return 'sleep';
  if (bootGreeting) return 'greeting';
  if (sleepyIdle) return 'sleep';
  return 'idle';
}

type MascotPose = 'idle' | 'tilt-left' | 'tilt-right' | 'perk-left' | 'perk-right' | 'ear-bounce';
const MASCOT_POSES: MascotPose[] = ['tilt-left', 'tilt-right', 'perk-left', 'perk-right', 'ear-bounce'];

function reducedMotionEnabled() {
  return (
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );
}

function useMascotLife({
  active = true,
  busy = false,
  allowWebpWiggle = false,
  pulseKey = '',
}: {
  active?: boolean;
  busy?: boolean;
  allowWebpWiggle?: boolean;
  pulseKey?: string;
}) {
  const stageRef = useRef<HTMLSpanElement>(null);
  const [wiggling, setWiggling] = useState(allowWebpWiggle);
  const [tick, setTick] = useState(0);
  const [pose, setPose] = useState<MascotPose>('idle');
  const [blinking, setBlinking] = useState(false);
  const [happy, setHappy] = useState(false);
  const lastPointerAt = useRef(0);

  const playWiggle = (ms = 2800) => {
    if (!allowWebpWiggle || reducedMotionEnabled()) return;
    setWiggling(true);
    setTick((n) => n + 1);
    window.setTimeout(() => setWiggling(false), ms);
  };

  useEffect(() => {
    if (!allowWebpWiggle) return;
    setWiggling(true);
    setTick((n) => n + 1);
    const timer = window.setTimeout(() => setWiggling(false), 2800);
    return () => window.clearTimeout(timer);
  }, [allowWebpWiggle, pulseKey]);

  // Follow user pointer smoothly with eyes via CSS vars (no React state churn) + ambient glances when pointer is still.
  useEffect(() => {
    if (reducedMotionEnabled()) return;
    let frame = 0;
    let nextX = 0;
    let nextY = 0;
    const applyGaze = (gx: number, gy: number) => {
      const el = stageRef.current;
      if (!el) return;
      el.style.setProperty('--gaze-x', gx.toFixed(3));
      el.style.setProperty('--gaze-y', gy.toFixed(3));
    };
    const onPointerMove = (event: PointerEvent) => {
      const el = stageRef.current;
      if (!el || document.visibilityState !== 'visible') return;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      nextX = Math.tanh((event.clientX - cx) / 260);
      nextY = Math.tanh((event.clientY - cy) / 220);
      lastPointerAt.current = Date.now();
      if (!frame) {
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          applyGaze(nextX, nextY);
        });
      }
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    const glanceTimer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || reducedMotionEnabled()) return;
      if (Date.now() - lastPointerAt.current < 3400) return;
      const gx = (Math.random() - 0.5) * 1.1;
      const gy = (Math.random() - 0.55) * 0.7;
      applyGaze(gx, gy);
    }, 2400);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      if (frame) window.cancelAnimationFrame(frame);
      window.clearInterval(glanceTimer);
    };
  }, []);

  // Natural blinking with occasional double-blink.
  useEffect(() => {
    if (reducedMotionEnabled()) return;
    let cancelled = false;
    let outer = 0;
    const timers: number[] = [];
    const schedule = () => {
      outer = window.setTimeout(
        () => {
          if (cancelled) return;
          if (document.visibilityState === 'visible') {
            setBlinking(true);
            timers.push(window.setTimeout(() => !cancelled && setBlinking(false), 135));
            if (Math.random() < 0.25) {
              timers.push(window.setTimeout(() => !cancelled && setBlinking(true), 245));
              timers.push(window.setTimeout(() => !cancelled && setBlinking(false), 375));
            }
          }
          schedule();
        },
        2100 + Math.random() * 2900,
      );
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(outer);
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  // Organic autonomous head tilts, single-ear perks, ear bounces, and occasional WebP wiggle.
  useEffect(() => {
    if (reducedMotionEnabled()) return;
    let cancelled = false;
    let prevPose: MascotPose = 'idle';
    let outer = 0;
    const timers: number[] = [];
    const schedule = () => {
      const wait = (busy ? 1700 : 2500) + Math.random() * (busy ? 1400 : 2600);
      outer = window.setTimeout(() => {
        if (cancelled) return;
        if (document.visibilityState === 'visible') {
          if (allowWebpWiggle && active && Math.random() < (busy ? 0.34 : 0.2)) {
            playWiggle(2800);
          } else {
            const choices = MASCOT_POSES.filter((candidate) => candidate !== prevPose);
            const next = choices[Math.floor(Math.random() * choices.length)] ?? 'perk-left';
            prevPose = next;
            setPose(next);
            const hold = next === 'ear-bounce' ? 1600 : 1200 + Math.random() * 1100;
            timers.push(window.setTimeout(() => !cancelled && setPose('idle'), hold));
          }
        }
        schedule();
      }, wait);
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(outer);
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [active, busy, allowWebpWiggle]);

  const triggerReaction = () => {
    setHappy(true);
    window.setTimeout(() => setHappy(false), 750);
    if (allowWebpWiggle) {
      playWiggle(2800);
    } else {
      setPose('ear-bounce');
      window.setTimeout(() => setPose('idle'), 1550);
    }
  };

  return { stageRef, wiggling, tick, pose, blinking, happy, triggerReaction };
}

function LiveMascotStage({
  width,
  height,
  active = true,
  busy = false,
  activity = 'idle',
  allowWebpWiggle = false,
  pulseKey = '',
  life: externalLife,
}: {
  width: number;
  height: number;
  active?: boolean;
  busy?: boolean;
  activity?: MascotActivity;
  allowWebpWiggle?: boolean;
  pulseKey?: string;
  life?: ReturnType<typeof useMascotLife>;
}) {
  const internalLife = useMascotLife({ active, busy, allowWebpWiggle, pulseKey });
  const { stageRef, wiggling, tick, pose, blinking, happy } = externalLife ?? internalLife;
  const effectiveMood: MascotActivity =
    activity !== 'idle' ? activity : busy ? 'working' : !active ? 'sleep' : happy ? 'success' : 'idle';
  const showMood = effectiveMood !== 'idle' && !(allowWebpWiggle && wiggling);
  const rigClass = `assistant-mascot-rig pose-${pose}${blinking ? ' is-blinking' : ''}${happy ? ' is-happy' : ''}${
    showMood ? ` is-mood mood-${effectiveMood}` : ''
  }`;

  return (
    <span
      ref={stageRef}
      className="assistant-mascot-stage"
      data-mood={effectiveMood}
      style={{ width, height }}
      aria-hidden="true"
    >
      <span className={rigClass} hidden={allowWebpWiggle && wiggling}>
        <img className="assistant-mascot-ear-left" src={earLeftSprite} alt="" width={width} height={height} />
        <img
          className="assistant-mascot-ear-right"
          src={earRightSprite}
          alt=""
          width={width}
          height={height}
        />
        <img className="assistant-mascot-head" src={headSprite} alt="" width={width} height={height} />
        <img
          className="assistant-mascot-still"
          src={mascot}
          alt=""
          width={width}
          height={height}
          hidden={allowWebpWiggle && wiggling}
        />
        <svg className="assistant-mascot-eyes" viewBox="0 0 320 226" preserveAspectRatio="none">
          <g className="assistant-mascot-eye-iris">
            <g className="assistant-mascot-eye-lids">
              <ellipse cx="126.5" cy="117.5" rx="14.2" ry="24.5" fill="#08090c" />
              <ellipse cx="121.7" cy="107.7" rx="4.0" ry="6.0" fill="#fdf6f8" opacity="0.93" />
              <circle cx="130.9" cy="126" r="2.0" fill="#fdf6f8" opacity="0.45" />
              <ellipse cx="192.5" cy="117.5" rx="14.2" ry="24.5" fill="#08090c" />
              <ellipse cx="187.7" cy="107.7" rx="4.0" ry="6.0" fill="#fdf6f8" opacity="0.93" />
              <circle cx="196.9" cy="126" r="2.0" fill="#fdf6f8" opacity="0.45" />
            </g>
          </g>
        </svg>
        {showMood && (
          <img
            className="assistant-mascot-mood"
            src={MOOD_SPRITES[effectiveMood]}
            alt=""
            width={width}
            height={height}
          />
        )}
      </span>
      {allowWebpWiggle && wiggling && (
        <img
          key={tick}
          className="assistant-mascot-motion"
          src={earWiggle}
          alt=""
          width={width}
          height={height}
        />
      )}
    </span>
  );
}

function AssistantMascot({
  active,
  busy,
  activity = 'idle',
  pulseKey,
}: {
  active: boolean;
  busy: boolean;
  activity?: MascotActivity;
  pulseKey: string;
}) {
  const life = useMascotLife({ active, busy, allowWebpWiggle: true, pulseKey });

  return (
    <button
      type="button"
      className="assistant-mascot assistant-mascot-hit"
      aria-label="ทักทายผู้ช่วย"
      onClick={life.triggerReaction}
    >
      <LiveMascotStage
        width={80}
        height={58}
        active={active}
        busy={busy}
        activity={activity}
        allowWebpWiggle
        pulseKey={pulseKey}
        life={life}
      />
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

export function AssistantHomeStrip({
  state,
  activity = 'idle',
  onOpen,
  onRun,
}: {
  state?: ActiveAssistantState;
  activity?: MascotActivity;
  onOpen: () => void;
  onRun: (prompt: string, title?: string) => void;
}) {
  if (!state?.enabled) return null;
  if (!state.suggestions.length && !state.brief) return null;
  const top = state.suggestions[0];
  const primaryAction = top?.actions?.find((a) => a.autoSubmit);
  return (
    <section className="assistant-home-strip" aria-label="สรุปจากผู้ช่วยของฉัน">
      <div className="assistant-home-lead">
        <LiveMascotStage width={36} height={26} activity={activity} />
        <div className="assistant-home-text">
          <strong>{state.brief?.headline || `ผู้ช่วยเตรียมไว้ ${state.suggestions.length} รายการ`}</strong>
          <small>
            {top ? `เรื่องเร่งด่วน: ${top.title || label(top)}` : 'พร้อมเปิดดูสรุปประจำวันและงานอัตโนมัติ'}
          </small>
        </div>
      </div>
      <div className="assistant-home-actions">
        {primaryAction && (
          <button
            type="button"
            className="primary small"
            onClick={() => onRun(primaryAction.prompt, top?.title || label(top))}
          >
            {primaryAction.label}
          </button>
        )}
        <button type="button" className="quiet small" onClick={onOpen}>
          เปิดกล่องผู้ช่วย
          {state.suggestions.length > 0 ? ` (${state.suggestions.length})` : ''}
        </button>
      </div>
    </section>
  );
}

export function ActiveAssistantCard({
  state,
  busy,
  activity = 'idle',
  update,
  onDraft,
  onRun,
}: {
  state: ActiveAssistantState;
  busy: boolean;
  activity?: MascotActivity;
  update: ReturnType<typeof useActiveAssistant>['update'];
  onDraft: (text: string) => void;
  onRun?: (prompt: string, title?: string) => void;
}) {
  const [tab, setTab] = useState<'inbox' | 'automations'>('inbox');
  const headingId = useId();
  const pulseKey = useMemo(
    () => `${state.enabled}-${state.lastCheck?.at ?? 'none'}-${state.suggestions.length}`,
    [state.enabled, state.lastCheck?.at, state.suggestions.length],
  );
  const runOrDraft = (prompt: string, title?: string) => {
    if (onRun) onRun(prompt, title);
    else onDraft(prompt);
  };

  return (
    <section className="morning-brief active-assistant" aria-labelledby={headingId}>
      <header className="assistant-inbox-header">
        <div className="assistant-inbox-identity">
          <AssistantMascot active={state.enabled} busy={busy} activity={activity} pulseKey={pulseKey} />
          <div className="assistant-inbox-meta">
            <div className="assistant-inbox-status-row">
              <strong id={headingId} className="sr-only">
                สถานะผู้ช่วย
              </strong>
              <span className={'badge' + (state.enabled ? ' ok' : '')}>
                {state.enabled ? 'Active' : 'พักอยู่'}
              </span>
              {state.connectedSources?.map((src) => (
                <span key={src} className="badge muted-chip">
                  {SOURCE_LABELS[src]}
                </span>
              ))}
            </div>
            <p className="muted small">
              ตรวจปฏิทิน อีเมลสำคัญ และงานค้างทุกวัน 08:30 น. หรือกดตรวจได้ทันที (อ่านอย่างเดียว)
            </p>
          </div>
        </div>
        <div className="assistant-inbox-controls">
          {state.available && state.enabled && (
            <button
              type="button"
              className="primary small"
              disabled={busy}
              onClick={() => void update('assistant.run')}
            >
              {busy ? 'กำลังตรวจ…' : 'ตรวจตอนนี้เลย'}
            </button>
          )}
          {state.available && (
            <button
              type="button"
              className={state.enabled ? 'quiet small' : 'primary'}
              disabled={busy}
              onClick={() => void update('assistant.setEnabled', { enabled: !state.enabled })}
            >
              {state.enabled ? 'พักการตรวจ' : 'อนุญาตให้อ่านปฏิทินทุกวัน'}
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

      {state.enabled && (
        <>
          <div className="assistant-tabs" role="tablist" aria-label="มุมมองผู้ช่วย">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'inbox'}
              className={tab === 'inbox' ? 'is-selected' : ''}
              onClick={() => setTab('inbox')}
            >
              กล่องงาน ({state.suggestions.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'automations'}
              className={tab === 'automations' ? 'is-selected' : ''}
              onClick={() => setTab('automations')}
            >
              งานอัตโนมัติ
            </button>
          </div>

          {tab === 'inbox' ? (
            <div className="assistant-tab-body" role="tabpanel">
              <p className="muted small" role="status">
                {state.lastCheck
                  ? `ตรวจล่าสุด ${moment.format(new Date(state.lastCheck.at))}`
                  : 'ยังไม่ได้ตรวจรอบแรก — กด "ตรวจตอนนี้เลย" ได้ทันที'}
                {state.lastCheck?.outcome === 'partial' && ' · อ่านได้บางส่วน'}
                {state.lastCheck?.outcome === 'failed' && ' · อ่านข้อมูลไม่สำเร็จ'}
              </p>

              {state.brief && (
                <div className="assistant-brief-panel">
                  <div className="assistant-brief-top">
                    <div>
                      <span className="muted small">{state.brief.dateLabel}</span>
                      <h3>{state.brief.headline}</h3>
                    </div>
                    <button
                      type="button"
                      className="quiet small"
                      onClick={() => {
                        const prompt = [
                          `ช่วยสรุปแผนงานวันนี้ (${state.brief!.dateLabel}) และเรียงลำดับความสำคัญจากข้อมูลนี้:`,
                          `- ${state.brief!.headline}`,
                          ...state.brief!.meetingsToday.map((m) => `- ประชุม: ${m.title || 'นัดไม่มีชื่อ'}`),
                          ...state.brief!.unreadImportantEmails.map(
                            (e) => `- อีเมล: ${e.subject} (${e.from})`,
                          ),
                          ...state.brief!.dueTasks.map((t) => `- งาน: ${t.title}`),
                        ].join('\n');
                        runOrDraft(prompt, 'แผนงานวันนี้จากผู้ช่วย');
                      }}
                    >
                      สรุปและวางแผนวันนี้ในแชท
                    </button>
                  </div>
                  {(state.brief.meetingsToday.length > 0 ||
                    state.brief.unreadImportantEmails.length > 0 ||
                    state.brief.dueTasks.length > 0) && (
                    <details className="assistant-brief-details">
                      <summary>ดูรายละเอียดทั้งหมดของวันนี้</summary>
                      <div className="assistant-brief-lists">
                        {state.brief.meetingsToday.length > 0 && (
                          <div>
                            <strong>ประชุมวันนี้</strong>
                            <ul>
                              {state.brief.meetingsToday.map((m, i) => (
                                <li key={i}>{eventText(m)}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {state.brief.unreadImportantEmails.length > 0 && (
                          <div>
                            <strong>อีเมลที่ยังไม่อ่าน</strong>
                            <ul>
                              {state.brief.unreadImportantEmails.map((e) => (
                                <li key={e.id}>
                                  {e.subject} <small className="muted">· {e.from}</small>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {state.brief.dueTasks.length > 0 && (
                          <div>
                            <strong>งานใกล้ครบกำหนด</strong>
                            <ul>
                              {state.brief.dueTasks.map((t) => (
                                <li key={t.id}>
                                  {t.title}
                                  {t.overdue ? ' (เลยกำหนด)' : ''}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    </details>
                  )}
                </div>
              )}

              {state.suggestions.length > 0 ? (
                <ul className="assistant-suggestion-list">
                  {state.suggestions.map((item) => {
                    const primary = item.actions?.find((a) => a.autoSubmit);
                    const draftText = fallbackDraftText(item);
                    return (
                      <li key={item.id} className="assistant-suggestion-card">
                        <div className="assistant-suggestion-head">
                          <div className="assistant-suggestion-tags">
                            {item.source && (
                              <span className="badge muted-chip">{SOURCE_LABELS[item.source]}</span>
                            )}
                            <span className="badge">{label(item)}</span>
                            {item.priority === 'high' && <span className="badge warn">ด่วน</span>}
                          </div>
                        </div>
                        <div className="morning-brief-what">
                          <strong>{item.title || label(item)}</strong>
                          {item.summary && <small>{item.summary}</small>}
                          {!item.summary &&
                            item.events.map((event, index) => <small key={index}>{eventText(event)}</small>)}
                        </div>
                        {item.preparedDraft && (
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
                          <button type="button" className="quiet small" onClick={() => onDraft(draftText)}>
                            ร่างคำขอให้ช่วยต่อ
                          </button>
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
                  })}
                </ul>
              ) : (
                <p className="muted assistant-empty-note">
                  ไม่มีข้อเสนอที่รอติดตาม กด &ldquo;ตรวจตอนนี้เลย&rdquo; เพื่อดึงข้อมูลล่าสุดจาก Google
                </p>
              )}
            </div>
          ) : (
            <div className="assistant-tab-body" role="tabpanel">
              <ul className="assistant-automation-list">
                {(state.automations ?? []).map((auto) => {
                  const copy = AUTOMATION_COPY[auto.id];
                  return (
                    <li key={auto.id} className="assistant-automation-row">
                      <div className="assistant-automation-copy">
                        <strong>{copy.title}</strong>
                        <small className="muted">{copy.detail}</small>
                        <small className="muted">
                          กำหนดการ: {auto.scheduleLabel} · แหล่งข้อมูล: {copy.serviceLabel}
                          {!auto.available ? ' (ยังไม่เชื่อมต่อสิทธิ์นี้)' : ''}
                        </small>
                      </div>
                      {auto.available ? (
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={copy.title}
                          checked={auto.enabled}
                          disabled={busy}
                          onChange={(e) =>
                            void update('assistant.setEnabled', {
                              enabled: true,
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
