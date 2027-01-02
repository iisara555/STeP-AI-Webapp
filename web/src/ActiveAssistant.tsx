import { RefreshCw, SlidersHorizontal, ChevronLeft, CircleHelp } from './icons.tsx';
import { localTime } from './assistant-priorities.ts';
import { WorkAdvice, type WorkContext } from './assistant-work-view.tsx';
import { AssistantPlan, useBriefClock } from './assistant-plan.tsx';
import type { HomeAssistant } from './home-intro.tsx';
import { priorities } from './assistant-priorities.ts';
import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AssistantFeedCard, type FeedCardHandlers } from './AssistantFeedCard.tsx';
import type { MailHandlers } from './AssistantMailReply.tsx';
import type { AnswerHandlers } from './AssistantFeedCard.tsx';
import { FEED_VISIBLE, KIND_LABELS, feedOrder, headline, urgentCount } from './assistant-feed.ts';
import { parseAssistantCommand } from './assistant-command.ts';
import type {
  ActiveAssistantAutomationId,
  ActiveAssistantSource,
  ActiveAssistantState,
} from '@step/harness-core/contracts';
import { onForeground } from './foreground.ts';
import type { Host } from './host.ts';
import './assistant-mascot.css';
import { LiveMascotStage, type MascotActivity } from './pure-mascot';
import { GREETINGS, MascotTeam } from './team-mascot.ts';
export type { MascotActivity } from './pure-mascot';
import './morning-brief.css';
import { Meta, splitDots } from './components.tsx';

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
  'ai-prep': {
    title: 'ให้ AI ร่างไว้ก่อน',
    detail:
      'ส่งอีเมลที่ควรตอบและข้อมูลประชุมให้ AI ขององค์กรร่างคำตอบและประเด็นเตรียมประชุมไว้ให้ตรวจ ผ่านตัวกรองข้อมูลส่วนบุคคลก่อนส่ง ไม่ส่งอีเมลหรือสร้างงานเอง ปิดแล้วลบร่างทั้งหมด',
    serviceLabel: 'Gmail',
  },
};

const label = (item: ActiveAssistantState['suggestions'][number]) => KIND_LABELS[item.kind];

function eventText(event: ActiveAssistantState['suggestions'][number]['events'][number]) {
  const when = event.allDay
    ? `${day.format(new Date(event.start))} ${'ทั้งวัน'}`
    : moment.formatRange(new Date(event.start), new Date(event.end));
  return `${event.title || 'นัดไม่มีชื่อ'} (${when})`;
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

/** How long a send from an email card waits in the browser, with "เลิกส่ง", before it goes to Gmail. */
export const MAIL_SEND_HOLD_MS = 10_000;
/** How long a yes-or-no answered on a card waits, folded with "เลิกทำ", before it is carried out. */
export const ANSWER_HOLD_MS = 6_000;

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
  /** True when the change went through (the new state is shown); false when it failed or another one was running. */
  async function update(action: string, input: Record<string, unknown> = {}) {
    if (updating.current) return false;
    updating.current = true;
    const request = ++version.current;
    setBusy(true);
    try {
      const next = await host.call<ActiveAssistantState>(action, input);
      if (request === version.current) setState(next);
      return true;
    } catch (error) {
      if (request === version.current) onError(error);
      return false;
    } finally {
      updating.current = false;
      if (request === version.current) setBusy(false);
    }
  }
  /** An email card's tone: the rewritten text only, the cards stay as they are. Undefined after an error. */
  const retone = async (id: string, tone: string, text: string) => {
    try {
      return (await host.call<{ text: string }>('assistant.mail', { id, action: 'tone', tone, text })).text;
    } catch (error) {
      onError(error);
      return undefined;
    }
  };

  // Gmail has no unsend, so a send from a card waits here first: "เลิกส่ง" in that time means nothing left the
  // browser. It lives with the app, not the card, so closing the assistant panel does not drop it.
  const [sending, setSending] = useState<{ id: string; until: number }>();
  const sendTimer = useRef<number>(undefined);
  const sendLater = (id: string, text: string) => {
    window.clearTimeout(sendTimer.current);
    setSending({ id, until: Date.now() + MAIL_SEND_HOLD_MS });
    sendTimer.current = window.setTimeout(async () => {
      // Another change still running would make update() skip this one; wait for it rather than lose the send.
      for (let wait = 0; updating.current && wait < 40; wait++) await new Promise((r) => setTimeout(r, 250));
      await update('assistant.mail', { id, action: 'send', text });
      setSending(undefined);
    }, MAIL_SEND_HOLD_MS);
  };
  const cancelSend = () => {
    window.clearTimeout(sendTimer.current);
    setSending(undefined);
  };
  useEffect(() => () => window.clearTimeout(sendTimer.current), []);

  // A yes-or-no answered on a card (a follow-up done, an invitation accepted) folds at once and goes through after
  // ANSWER_HOLD_MS, so "เลิกทำ" in that time means nothing happened. A second answer sends the first one now.
  const [answering, setAnswering] = useState<{ id: string; label: string }>();
  const answerTimer = useRef<number>(undefined);
  const pendingAnswer = useRef<() => Promise<unknown>>(undefined);
  const flushAnswer = async () => {
    window.clearTimeout(answerTimer.current);
    const run = pendingAnswer.current;
    pendingAnswer.current = undefined;
    if (!run) return;
    for (let wait = 0; updating.current && wait < 40; wait++) await new Promise((r) => setTimeout(r, 250));
    await run();
    setAnswering((current) => (pendingAnswer.current ? current : undefined));
  };
  const answerLater = (id: string, label: string, action: string, input: Record<string, unknown>) => {
    void flushAnswer();
    pendingAnswer.current = () => update(action, input);
    setAnswering({ id, label });
    answerTimer.current = window.setTimeout(() => void flushAnswer(), ANSWER_HOLD_MS);
  };
  const cancelAnswer = () => {
    window.clearTimeout(answerTimer.current);
    pendingAnswer.current = undefined;
    setAnswering(undefined);
  };
  useEffect(() => () => window.clearTimeout(answerTimer.current), []);

  /** Counts a press of a card's main button. Best effort: the work itself never waits for it. */
  const act = (id: string) => void host.call('assistant.act', { id }).catch(() => undefined);
  return {
    state: account && owner === account ? state : undefined,
    busy,
    update,
    act,
    mail: { retone, sending, sendLater, cancelSend },
    answer: { answering, answerLater, cancelAnswer },
  };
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
  const team = useContext(MascotTeam);
  const blocked = !!team && (busy || !quiet);
  const [greeting, setGreeting] = useState(quiet);
  const [replay, setReplay] = useState(0);
  const [reaction, frames] = GREETINGS[Math.max(0, replay - 1) % GREETINGS.length];
  const duration = team ? (frames / 24) * 1000 + 100 : 2450;
  useEffect(() => {
    if (blocked) {
      setGreeting(false);
      setReplay(0);
      return;
    }
    if (!greeting) return;
    const timer = window.setTimeout(() => setGreeting(false), duration);
    return () => window.clearTimeout(timer);
  }, [blocked, duration, greeting, replay]);
  const resting = !active && activity === 'idle' ? 'sleep' : activity;
  const mood = busy ? 'thinking' : !blocked && greeting && (quiet || replay > 0) ? 'greeting' : resting;
  return (
    <button
      type="button"
      className="assistant-mascot assistant-mascot-hit"
      aria-label="ทักทายผู้ช่วย"
      disabled={blocked}
      onClick={() => {
        setGreeting(true);
        setReplay((n) => n + 1);
      }}
    >
      <LiveMascotStage
        key={replay}
        width={80}
        height={58}
        activity={mood}
        reaction={greeting ? reaction : undefined}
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
      <LiveMascotStage width={28} height={28} activity={activity} />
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
          <LiveMascotStage width={28} height={28} activity={activity} />
          {count > 0 && <small>{count > 99 ? '99+' : count}</small>}
        </span>
        <span className="mobile-tab-label">ผู้ช่วย</span>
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
  act,
  mail,
  answer,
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
  act?: (id: string) => void;
  /** Reply from an email card itself (draft, send after a hold, tone). Without it the cards work as before. */
  mail?: ReturnType<typeof useActiveAssistant>['mail'];
  /** Two answers on a card (a follow-up, an invitation). Without it those cards keep their one button. */
  answer?: ReturnType<typeof useActiveAssistant>['answer'];
  onDraft: (text: string) => void;
  onRun?: (prompt: string, title?: string) => void;
  /** Phones: the how-to guide sits with the other header icons instead of floating over the inbox. */
  onHelp?: () => void;
}) {
  const [tab, setTab] = useState<'inbox' | 'automations'>('inbox');
  const [showAll, setShowAll] = useState(false);
  const [command, setCommand] = useState('');
  const [commandNote, setCommandNote] = useState('');
  const [undo, setUndo] = useState<{ id: string; text: string }>();
  const undoTimer = useRef<number>(undefined);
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
  const trackedFollowUps = state.followUps ?? [];
  const mutedRules = state.mutedRules ?? [];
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

  // A card answered a moment ago counts as answered (folded, last, out of the counts) while its undo is open.
  const answeredId = answer?.answering?.id;
  const ordered = feedOrder(
    state.enabled ? state.suggestions : state.suggestions.filter((item) => item.source === 'workspace'),
    now,
    answeredId,
  );
  const urgent = urgentCount(ordered, answeredId);
  const shown = showAll ? ordered : ordered.slice(0, FEED_VISIBLE);
  const later = ordered.length - shown.length;
  const remember = (id: string, text: string) => {
    window.clearTimeout(undoTimer.current);
    setUndo({ id, text });
    undoTimer.current = window.setTimeout(() => setUndo(undefined), 6000);
  };
  useEffect(() => () => window.clearTimeout(undoTimer.current), []);
  const on: FeedCardHandlers = {
    primary: (item, action) => {
      act?.(item.id);
      if (action.run) runOrDraft(action.prompt, item.title || KIND_LABELS[item.kind]);
      else onDraft(action.prompt);
    },
    snooze: (item, preset) => {
      void update('assistant.snooze', { id: item.id, preset });
      remember(
        item.id,
        preset === '15m' ? 'เลื่อนไป 15 นาที' : preset === '1h' ? 'เลื่อนไป 1 ชม.' : 'เลื่อนไปพรุ่งนี้',
      );
    },
    dismiss: (item) => {
      void update('assistant.dismiss', { id: item.id });
      remember(item.id, 'ซ่อนแล้ว');
    },
    follow: (item) =>
      void update('assistant.addFollowUp', {
        title: item.title || KIND_LABELS[item.kind],
        waitingOn: item.meta?.from,
        afterHours: 24,
        sourceKind: item.kind,
        workspaceId: item.meta?.workspaceId,
      }),
    resolve: (item) => void update('assistant.resolveFollowUp', { id: item.meta?.followUpId ?? item.id }),
    mute: (item) =>
      void update('assistant.mute', {
        type: 'sender',
        value: item.meta!.from,
        label: item.meta!.from,
        kind: item.kind,
      }),
  };
  const mailOn: MailHandlers | undefined =
    mail && state.can && (state.can.draft || state.can.send)
      ? {
          can: state.can,
          sending: mail.sending,
          draft: (item, text) => update('assistant.mail', { id: item.id, action: 'draft', text }),
          send: (item, text) => mail.sendLater(item.id, text),
          cancel: mail.cancelSend,
          undo: (item) => void update('assistant.mail', { id: item.id, action: 'undo' }),
          retone: (item, tone, text) => mail.retone(item.id, tone, text),
        }
      : undefined;
  const answerOn: AnswerHandlers | undefined = answer && {
    answering: answer.answering,
    rsvp: Boolean(state.can?.rsvp),
    pick: (item, choice) => {
      if (item.kind === 'followup-due') {
        if (choice === 'yes')
          answer.answerLater(item.id, 'ได้แล้ว', 'assistant.resolveFollowUp', {
            id: item.meta?.followUpId ?? item.id,
          });
        else
          answer.answerLater(item.id, 'ติดตามพรุ่งนี้', 'assistant.snooze', {
            id: item.id,
            preset: 'tomorrow',
          });
      } else if (item.kind === 'invitation')
        answer.answerLater(item.id, choice === 'yes' ? 'ตอบรับแล้ว' : 'แจ้งไม่สะดวกแล้ว', 'assistant.rsvp', {
          id: item.id,
          response: choice === 'yes' ? 'accepted' : 'declined',
        });
    },
    undo: answer.cancelAnswer,
  };
  const runCommand = async () => {
    const parsed = parseAssistantCommand(command);
    if (!parsed) return;
    setCommandNote('');
    if (parsed.type === 'chat') {
      setCommand('');
      onDraft(parsed.text);
      return;
    }
    if (parsed.type === 'snooze-all') {
      const ids = ordered.map((item) => item.id);
      for (const id of ids) await update('assistant.snooze', { id, preset: parsed.preset });
      setCommandNote(
        `เลื่อน ${ids.length} เรื่อง${parsed.preset === 'tomorrow' ? 'ไปพรุ่งนี้' : 'ไป 1 ชม.'}แล้ว`,
      );
    } else if (parsed.type === 'mute') {
      await update('assistant.mute', { type: 'sender', value: parsed.value, label: parsed.value });
      setCommandNote(`งดเตือน ${parsed.value} แล้ว ยกเลิกได้ในงานอัตโนมัติ`);
    } else {
      await update('assistant.addFollowUp', {
        title: parsed.title,
        afterHours: parsed.afterHours,
        ...(parsed.waitingOn ? { waitingOn: parsed.waitingOn } : {}),
      });
      const after =
        parsed.afterHours % 24 === 0 ? `${parsed.afterHours / 24} วัน` : `${parsed.afterHours} ชม.`;
      setCommandNote(`จะเตือนเรื่อง “${parsed.title}” อีก ${after}`);
    }
    setCommand('');
  };
  const commandBox = (
    <form
      className="assistant-command"
      onSubmit={(e) => {
        e.preventDefault();
        void runCommand();
      }}
    >
      <input
        type="text"
        aria-label="บอกผู้ช่วย"
        placeholder="บอกผู้ช่วย เช่น เลื่อนทั้งหมดไปพรุ่งนี้"
        title="เช่น เลื่อนทั้งหมดไปพรุ่งนี้, งดเตือน news@…, ติดตาม ร่าง TOR จาก ผอ. 2 วัน"
        value={command}
        maxLength={300}
        disabled={busy}
        onChange={(e) => setCommand(e.target.value)}
      />
      {commandNote && (
        <small className="muted" role="status">
          {commandNote}
        </small>
      )}
    </form>
  );
  const offer = state.muteOffer;
  const feed = (ordered.length > 0 || offer) && (
    <section className="assistant-feed" aria-label="เรื่องที่ต้องทำ">
      {offer && (
        <div className="assistant-mute-offer" role="group" aria-label="ข้อเสนองดเตือน">
          <span>{`ซ่อนอีเมลจาก ${offer.from} มา ${offer.hides} ครั้งแล้ว งดเตือนผู้ส่งนี้ไหม`}</span>
          <span className="assistant-mute-offer-actions">
            <button
              type="button"
              className="small"
              disabled={busy}
              onClick={() =>
                void update('assistant.mute', { type: 'sender', value: offer.from, label: offer.from })
              }
            >
              งดเตือน
            </button>
            <button
              type="button"
              className="quiet small"
              disabled={busy}
              onClick={() => void update('assistant.declineMuteOffer', { from: offer.from })}
            >
              ไม่ต้อง
            </button>
          </span>
        </div>
      )}
      {shown.length > 0 && (
        <ul className="assistant-card-list">
          {shown.map((item, index) => (
            <AssistantFeedCard
              key={item.id}
              item={item}
              now={now}
              busy={busy}
              open={index === 0}
              fallback={fallbackDraftText(item)}
              on={on}
              mail={mailOn}
              answer={answerOn}
            />
          ))}
        </ul>
      )}
      {later > 0 && (
        <button type="button" className="quiet small assistant-feed-more" onClick={() => setShowAll(true)}>
          {'อีก ' + later + ' เรื่อง'}
        </button>
      )}
    </section>
  );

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
              <strong className={'assistant-headline' + (state.enabled ? ' assistant-on' : '')}>
                {settings
                  ? 'งานอัตโนมัติ'
                  : !state.enabled && !ordered.length
                    ? 'พักอยู่'
                    : headline(ordered, answeredId)}
              </strong>
              {!settings && urgent > 0 && <b className="assistant-urgent-count">{'ด่วน ' + urgent}</b>}
              {state.inQuietHours && <b>{'ช่วงงดรบกวน'}</b>}
              {state.enabled && state.lastCheck?.outcome === 'partial' && <b>{'อ่านได้บางส่วน'}</b>}
              {state.enabled && state.lastCheck?.outcome === 'failed' && <b>{'อ่านข้อมูลไม่สำเร็จ'}</b>}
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
              title={checkedAt ? 'ตรวจล่าสุด ' + checkedAt + ' กดเพื่อตรวจตอนนี้' : 'ตรวจตอนนี้เลย'}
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

      {!state.enabled && !settings && feed}

      {!state.enabled && !settings && <LocalWork key={work.scope} work={work} now={now} />}
      {(state.enabled || settings) && (
        <>
          {tab === 'inbox' ? (
            <div className="assistant-tab-body">
              {feed}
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
              <details className="inbox-group assistant-followup-box">
                <summary>
                  {trackedFollowUps.length > 0
                    ? `เรื่องที่รอคนอื่นตอบ (${trackedFollowUps.length})`
                    : 'เรื่องที่รอคนอื่นตอบ'}
                </summary>
                <div className="assistant-followup-panel">
                  {trackedFollowUps.length > 0 && (
                    <ul className="assistant-followup-list">
                      {trackedFollowUps.map((fu) => (
                        <li key={fu.id} className="assistant-followup-row">
                          <div className="assistant-followup-copy">
                            <strong>{fu.title}</strong>
                            <Meta
                              className="muted small"
                              items={[
                                fu.waitingOn && `รอจาก ${fu.waitingOn}`,
                                `เตือน ${moment.format(new Date(fu.dueAt))}`,
                              ]}
                            />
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
              {commandBox}
            </div>
          ) : (
            <div className="assistant-tab-body">
              <div className="inbox-sources">
                <span>{readsFrom(state.connectedSources?.map((src) => SOURCE_LABELS[src]) ?? [])}</span>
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
                  <Meta items={[brief.dateLabel, ...splitDots(brief.headline)]} />
                </p>
              )}
              <div className="assistant-quiet-hours" role="group" aria-label="ช่วงเวลางดรบกวน">
                <div className="assistant-automation-row">
                  <div className="assistant-automation-copy">
                    <strong>ช่วงเวลางดรบกวน</strong>
                    <small className="muted">ไม่ตรวจและไม่เตือนนอกเวลางาน</small>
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
                  <strong>งดเตือน ({mutedRules.length})</strong>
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
                      ? state.connectedSources.map((src) => SOURCE_LABELS[src]).join(', ')
                      : '';
                  const available = auto.available || Boolean(daily);
                  return (
                    <li key={auto.id} className="assistant-automation-row">
                      <div className="assistant-automation-copy">
                        <strong title={copy.detail}>{copy.title}</strong>
                        <small className="muted">
                          {available ? auto.scheduleLabel : 'ต้องเชื่อมต่อ ' + copy.serviceLabel}
                        </small>
                        {/* This one sends mail text to the AI: say so where the switch is, not only on hover. */}
                        {auto.id === 'ai-prep' && <small className="muted">{copy.detail}</small>}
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
              <section className="assistant-permissions" aria-label="ผู้ช่วยทำอะไรได้บ้าง">
                <strong>ผู้ช่วยทำอะไรได้บ้าง</strong>
                <dl>
                  <div>
                    <dt>อ่านอย่างเดียว</dt>
                    <dd>ปฏิทิน อีเมล และงานที่คุณเชื่อมไว้ ไฟล์ใน Workspace ของคุณ</dd>
                  </div>
                  <div>
                    <dt>เตรียมให้ตรวจ</dt>
                    <dd>
                      บรีฟประชุม ร่างคำตอบ และประเด็นเตรียมประชุม (ใช้ AI เมื่อเปิด “ให้ AI ร่างไว้ก่อน”)
                    </dd>
                  </div>
                  <div>
                    <dt>ไม่ทำเอง</dt>
                    <dd>
                      ส่งอีเมล สร้างร่างใน Gmail สร้างหรือแก้นัด สร้างงาน ทำในแชตหลังคุณกดยืนยันเท่านั้น
                    </dd>
                  </div>
                </dl>
              </section>
              {(state.activity?.length ?? 0) > 0 && (
                <details className="inbox-group assistant-activity">
                  <summary>{`สิ่งที่ผู้ช่วยทำล่าสุด (${state.activity!.length})`}</summary>
                  <ul>
                    {state.activity!.map((entry, index) => (
                      <li key={entry.at + index}>
                        <time className="muted small">
                          {new Date(entry.at).toLocaleString('th-TH', {
                            timeZone: 'Asia/Bangkok',
                            day: 'numeric',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </time>{' '}
                        {entry.text}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </>
      )}
      {!settings && (state.snoozedCount ?? 0) > 0 && (
        <p className="muted small assistant-snoozed-note">{'เลื่อนไว้ ' + state.snoozedCount + ' รายการ'}</p>
      )}
      {undo && (
        <div className="assistant-undo" role="status">
          <span>{undo.text}</span>
          <button
            type="button"
            className="quiet small"
            onClick={() => {
              window.clearTimeout(undoTimer.current);
              setUndo(undefined);
              void update('assistant.restore', { id: undo.id });
            }}
          >
            ย้อนกลับ
          </button>
        </div>
      )}
    </section>
  );
}

/** "อ่านจาก ปฏิทิน, Gmail และ Tasks" — a plain Thai list, not names joined by dots. */
function readsFrom(names: string[]) {
  if (!names.length) return '';
  const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' และ ' + names.at(-1) : names[0];
  return 'อ่านจาก ' + list;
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
