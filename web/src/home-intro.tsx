import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ActiveAssistantBrief, ActiveAssistantSuggestion } from '@step/harness-core/contracts';
import { LiveMascotStage, type MascotActivity } from './pure-mascot.tsx';
import { BrandSymbol } from './components.tsx';
import { CalendarClock, Check } from './icons.tsx';
import type { HostQuestion } from './host.ts';
import { quickAnswers } from './assistant-feed.ts';
import { StaffDialog } from './staff-guide.tsx';

type Slot = {
  meetingKey?: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  waiting?: boolean;
};
export type Invitation = {
  topic?: string;
  decision?: string;
  preparation?: string;
  location: string;
  original: string;
  truncated: boolean;
};
export type HomeAssistant = {
  activity: MascotActivity;
  brief?: { generatedAt: string; meetingsToday: Slot[] } | null;
  fullBrief?: ActiveAssistantBrief | null;
  inQuietHours?: boolean;
  /** The assistant's cards, for STeP's own dates in the start headline. */
  cards?: ActiveAssistantSuggestion[];
  read: (id: string) => Promise<Invitation>;
};

const zone = 'Asia/Bangkok';
const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
function clock(ms: number) {
  return time.format(ms);
}
function upcoming(brief: HomeAssistant['brief'], now: number) {
  if (
    !brief ||
    !Number.isFinite(Date.parse(brief.generatedAt)) ||
    day.format(Date.parse(brief.generatedAt)) !== day.format(now)
  )
    return [];
  return brief.meetingsToday
    .filter(
      (m) => m.meetingKey && !m.allDay && Date.parse(m.end) > now && Number.isFinite(Date.parse(m.start)),
    )
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}
function timing(meeting: Slot, now: number) {
  const minutes = Math.ceil((Date.parse(meeting.start) - now) / 60000);
  return minutes <= 0
    ? 'กำลังประชุม'
    : minutes < 60
      ? 'อีก' + ' ' + minutes + ' ' + 'นาทีจะเริ่มประชุม'
      : 'นัดถัดไป' + ' ' + clock(Date.parse(meeting.start));
}

/** Google Maps places arrive as "name, address" and the address often repeats the name: show the name once. */
export function place(location: string) {
  const comma = location.indexOf(',');
  const name = location.slice(0, comma).trim();
  return comma > 3 && location.slice(comma + 1).includes(name) ? name : location;
}

/** Short form for the start-page line, where the meeting title already says what it is. */
function soon(meeting: Slot, now: number) {
  const minutes = Math.ceil((Date.parse(meeting.start) - now) / 60000);
  return minutes <= 0
    ? 'กำลังประชุม'
    : minutes < 60
      ? `อีก ${minutes} นาที`
      : clock(Date.parse(meeting.start)) + ' น.';
}

/** Greeting plus, when the assistant's brief has one, today's next meeting as one quiet line. No mascot here: the
 * sidebar (or the phone's help button) keeps the one assistant figure, so the start page shows it once. */
export function HomeIntro({
  compact,
  children,
  assistant,
}: {
  compact?: boolean;
  children: ReactNode;
  assistant?: HomeAssistant;
}) {
  const [now, setNow] = useState(Date.now);
  const [key, select] = useState('');
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) setNow(Date.now());
    };
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const slots = upcoming(assistant?.brief, now);
  const next = slots[0];
  const meeting = slots.find((m) => m.meetingKey === key);
  useEffect(() => {
    if (!meeting) select('');
  }, [meeting]);
  return (
    <div className={compact ? 'staff-welcome mobile-welcome' : 'staff-welcome'}>
      {compact && <BrandSymbol />}
      {children}
      {next && (
        <button type="button" className="staff-next" onClick={() => select(next.meetingKey!)}>
          <CalendarClock size={15} aria-hidden="true" />
          <span>{next.title || 'นัดไม่มีชื่อ'}</span>
          <small>{soon(next, now)}</small>
        </button>
      )}
      {meeting && assistant && (
        <StaffDialog title={'นัดวันนี้ (เวลาไทย)'} close={() => select('')}>
          <div className="staff-guide-body">
            <nav className="staff-slots" aria-label={'เลือกนัด'}>
              {slots.map((s) => (
                <button
                  type="button"
                  key={s.meetingKey}
                  aria-pressed={s === meeting}
                  onClick={() => select(s.meetingKey!)}
                >
                  {clock(Date.parse(s.start))} {s.title || 'นัดไม่มีชื่อ'}
                </button>
              ))}
            </nav>
            <Meeting key={key} slot={meeting} slots={slots} read={assistant.read} now={now} />
          </div>
        </StaffDialog>
      )}
    </div>
  );
}

type MeetingState =
  { status: 'loading' } | { status: 'ready'; info: Invitation } | { status: 'error'; code: string };

const PERMISSION_CODES = new Set([
  'GOOGLE_NOT_CONNECTED',
  'GOOGLE_PAUSED',
  'GOOGLE_REAUTH_REQUIRED',
  'GOOGLE_SCOPE_MISSING',
  'GOOGLE_POLICY_BLOCKED',
]);

function meetingErrorMessage(code: string) {
  if (PERMISSION_CODES.has(code)) return 'อ่านคำเชิญไม่ได้ โปรดตรวจสิทธิ์ปฏิทินในตั้งค่า Google';
  if (code === 'INVALID_INPUT' || code === 'NOT_FOUND') {
    return 'ข้อมูลนัดนี้อาจเปลี่ยนหรือจบลงแล้ว ลองกดรีเฟรชผู้ช่วยแล้วเปิดอีกครั้ง';
  }
  return 'เชื่อมต่อปฏิทินไม่สำเร็จชั่วคราว ลองอ่านคำเชิญอีกครั้ง';
}

export function Meeting({
  inline = false,
  slot,
  slots,
  read,
  now,
}: {
  inline?: boolean;
  slot: Slot;
  slots: Slot[];
  read: HomeAssistant['read'];
  now: number;
}) {
  const [state, setState] = useState<MeetingState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [questions, show] = useState(false);
  const request = useRef<{ id: string; promise: Promise<Invitation> } | null>(null);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    let live = true;
    const key = slot.meetingKey!;
    const requestId = `${key}:${attempt}`;
    setState({ status: 'loading' });
    if (request.current?.id !== requestId) {
      request.current = { id: requestId, promise: reader.current(key) };
    }
    void request.current.promise.then(
      (result) => {
        if (live) setState({ status: 'ready', info: result });
      },
      (err) => {
        if (request.current?.id === requestId) request.current = null;
        if (!live) return;
        const code =
          typeof (err as { code?: unknown } | null)?.code === 'string' ? (err as { code: string }).code : '';
        setState({ status: 'error', code });
      },
    );
    return () => {
      live = false;
    };
  }, [slot.meetingKey, attempt]);
  const info = state.status === 'ready' ? state.info : undefined;
  const start = Date.parse(slot.start),
    end = Date.parse(slot.end);
  const overlaps = slot.allDay
    ? []
    : slots.filter(
        (other) =>
          other !== slot && !other.allDay && Date.parse(other.start) < end && Date.parse(other.end) > start,
      );
  const hasAgenda = info?.topic || info?.decision || info?.preparation;
  // Under way: replying to the invite or asking for an agenda first no longer helps.
  const live = !slot.allDay && start <= now;
  const where = info?.location ? place(info.location) : '';
  return (
    <article className="staff-meeting">
      {inline ? (
        where && <p>{where}</p>
      ) : (
        <div className="staff-lead">
          <LiveMascotStage
            width={100}
            height={73}
            activity={
              overlaps.length || state.status === 'error' ? 'alert' : !hasAgenda ? 'thinking' : 'greeting'
            }
          />
          <div>
            <small>{timing(slot, now)}</small>
            <h2>{slot.title || 'นัดไม่มีชื่อ'}</h2>
            {clock(start)}–{clock(end)}
            {where && ' ' + where}
            {slot.waiting && !live && <p>{'ยังไม่ได้ตอบรับ'}</p>}
          </div>
        </div>
      )}
      {overlaps.map((other) => (
        <p className="staff-conflict" key={other.meetingKey}>
          {'เวลาซ้อนกัน'} {clock(Math.max(start, Date.parse(other.start)))}–
          {clock(Math.min(end, Date.parse(other.end)))} {other.title}
        </p>
      ))}
      {state.status === 'loading' ? (
        <p role="status">{'กำลังอ่านคำเชิญนี้…'}</p>
      ) : state.status === 'error' ? (
        <div className="staff-meeting-error" role="alert">
          <p>{meetingErrorMessage(state.code)}</p>
          <button
            type="button"
            className="quiet small"
            onClick={() => {
              request.current = null;
              setAttempt((n) => n + 1);
            }}
          >
            {'ลองอ่านอีกครั้ง'}
          </button>
        </div>
      ) : (
        info && (
          <>
            {inline ? (
              <Preparation info={info} conflict={overlaps.length > 0} waiting={slot.waiting} live={live} />
            ) : (
              <>
                {' '}
                <h3>{'จากคำเชิญ'}</h3>
                {hasAgenda ? (
                  <dl>
                    {[
                      ['คุยเรื่องอะไร', info.topic],
                      ['ต้องตัดสินใจ', info.decision],
                      ['เตรียมไปด้วย', info.preparation],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{value || 'ไม่ได้ระบุ'}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p>{'ยังไม่พบวาระที่ชัดเจนในคำเชิญ'}</p>
                )}
              </>
            )}{' '}
            {info.original && (
              <details>
                <summary>{'ดูข้อความต้นฉบับ'}</summary>
                <p>
                  {info.original}
                  {info.truncated && '… ดูส่วนที่เหลือใน Calendar'}
                </p>
              </details>
            )}
            {!inline && (
              <div className="staff-tip">
                <strong>{'ข้อเสนอจากผู้ช่วย'}</strong>
                <p>
                  {overlaps.length
                    ? 'ถามผู้จัดว่าช่วงใดต้องเข้าร่วม เพื่อหลีกเลี่ยงเวลาที่ซ้อนกัน'
                    : live
                      ? NOTE_STEP
                      : !hasAgenda
                        ? 'ขอวาระและผลที่คาดหวังจากผู้จัดก่อนเตรียมเอกสาร'
                        : info.decision
                          ? 'เตรียมทางเลือกพร้อมข้อดีและข้อจำกัด เพื่อช่วยทีมตัดสินใจ'
                          : info.preparation
                            ? 'ตรวจว่าของที่ต้องเตรียมครบและเป็นฉบับล่าสุด'
                            : 'จดประเด็นที่จะถามและผลลัพธ์ที่อยากได้จากการประชุม'}
                </p>
              </div>
            )}{' '}
            <button
              type="button"
              className="primary"
              aria-expanded={questions}
              onClick={() => show(!questions)}
            >
              {'เตรียมคำถาม'}
            </button>
            {questions && (
              <ul>
                <li>{info.topic ? 'เมื่อจบนัดนี้ ทีมควรได้ข้อสรุปเรื่องใด' : 'วาระหลักของนัดนี้คืออะไร'}</li>
                <li>
                  {info.decision
                    ? 'จะใช้เกณฑ์ใดตัดสินใจ และใครเป็นผู้ยืนยัน'
                    : 'มีข้อมูลอะไรที่ต้องอ่านล่วงหน้าบ้าง'}
                </li>
                <li>
                  {overlaps.length
                    ? 'ช่วงที่นัดซ้อนกันให้ใครร่วมแทนได้บ้าง'
                    : 'ใครรับผิดชอบงานถัดไปและต้องส่งเมื่อไร'}
                </li>
              </ul>
            )}
          </>
        )
      )}
    </article>
  );
}

/** Tasks that cannot go on without the employee (details to fill in). Finished drafts are not listed: the task list
 * beside it already marks them, and listing them twice was noise. */
/** How long an answer picked here waits, with "เลิกทำ", before it reaches the AI. */
export const QUESTION_HOLD_MS = 6_000;

export function WaitingTasks<S extends { id: string; title: string; status?: string }>({
  tasks,
  open,
  questions = [],
  answer,
}: {
  tasks: S[];
  open: (item: S) => void;
  /** The AI's open questions; a task whose question has short choices is answered right here. */
  questions?: HostQuestion[];
  answer?: (question: HostQuestion, choice: string) => Promise<unknown>;
}) {
  const [held, setHeld] = useState<{ question: HostQuestion; choice: string }>();
  const timer = useRef<number>(undefined);
  const heldRef = useRef(held);
  heldRef.current = held;
  const answerRef = useRef(answer);
  answerRef.current = answer;
  const send = (pick: { question: HostQuestion; choice: string }) => {
    window.clearTimeout(timer.current);
    setHeld(undefined);
    void answerRef.current?.(pick.question, pick.choice).catch(() => undefined);
  };
  // Leaving the start page (opening a task, say) sends the answer already picked rather than dropping it.
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      const pick = heldRef.current;
      if (pick) void answerRef.current?.(pick.question, pick.choice).catch(() => undefined);
    },
    [],
  );
  const choose = (question: HostQuestion, choice: string) => {
    if (heldRef.current) send(heldRef.current);
    setHeld({ question, choice });
    timer.current = window.setTimeout(() => send({ question, choice }), QUESTION_HOLD_MS);
  };

  const pending = tasks.filter((task) => task.status === 'waiting');
  if (!pending.length) return null;
  return (
    <section className="staff-pending" aria-label="รอคุณดำเนินการ">
      <h2>รอคุณดำเนินการ</h2>
      {pending.slice(0, 3).map((item) => {
        const question = questions.find((q) => q.sessionId === item.id);
        const choices = answer ? quickAnswers(question) : [];
        if (!question || !choices.length)
          return (
            <button key={item.id} type="button" onClick={() => open(item)}>
              <strong>{item.title}</strong>
              <span>เติมข้อมูล</span>
            </button>
          );
        const picked = held?.question.id === question.id ? held.choice : undefined;
        return (
          <div key={item.id} className="staff-pending-ask">
            <button type="button" className="staff-pending-title" onClick={() => open(item)}>
              <strong>{item.title}</strong>
            </button>
            {picked ? (
              <p className="staff-pending-done" role="status">
                <Check size={15} aria-hidden="true" />
                <span>{picked}</span>
                <button
                  type="button"
                  className="quiet small"
                  onClick={() => {
                    window.clearTimeout(timer.current);
                    setHeld(undefined);
                  }}
                >
                  เลิกทำ
                </button>
              </p>
            ) : (
              <>
                <p className="staff-pending-question">{question.question}</p>
                <div className="staff-pending-choices">
                  {choices.map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      className="small"
                      onClick={() => choose(question, choice)}
                    >
                      {choice}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}

const NOTE_STEP = 'จดข้อสรุป ผู้รับผิดชอบ และกำหนดส่ง';

function Preparation({
  info,
  conflict,
  waiting,
  live,
}: {
  info: Invitation;
  conflict: boolean;
  waiting?: boolean;
  live: boolean;
}) {
  const agenda = info.topic || info.decision || info.preparation;
  const steps = live
    ? [conflict && 'ตกลงกับผู้จัดว่าจะอยู่ช่วงไหน', NOTE_STEP]
    : [
        conflict && 'ตกลงกับผู้จัดว่าจะเข้าประชุมช่วงไหน',
        waiting && 'ตรวจเวลาว่างแล้วตอบคำเชิญ',
        info.decision && 'เตรียมทางเลือกพร้อมข้อดีและข้อจำกัด เพื่อช่วยทีมตัดสินใจ',
        !agenda && 'ขอวาระและผลที่คาดหวังจากผู้จัดก่อนเตรียมเอกสาร',
        info.topic && !info.decision && 'จดคำถามที่ต้องการข้อสรุปจากการประชุม',
      ];
  const todo = steps.filter((step): step is string => Boolean(step));
  return (
    <div className="plan-checks">
      {agenda && <h3>{'จากคำเชิญ'}</h3>}
      {info.topic && (
        <p>
          <b>{'คุยเรื่องอะไร'}</b> {info.topic}
        </p>
      )}
      {info.decision && (
        <p>
          <b>{'ต้องตัดสินใจ'}</b> {info.decision}
        </p>
      )}
      {info.preparation && (
        <label>
          <input type="checkbox" />
          <span>{info.preparation}</span>
        </label>
      )}
      {todo.length > 0 && (
        <>
          <h3>{'ข้อเสนอจากผู้ช่วย'}</h3>
          {todo.map((text, i) => (
            <label key={i}>
              <input type="checkbox" />
              <span>{text}</span>
            </label>
          ))}
        </>
      )}
    </div>
  );
}
