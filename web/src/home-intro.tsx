import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LiveMascotStage, type MascotActivity } from './pure-mascot.tsx';
import { BrandSymbol } from './components.tsx';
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

export function HomeIntro({
  compact,
  children,
  assistant,
  guide,
}: {
  compact?: boolean;
  children: ReactNode;
  assistant?: HomeAssistant;
  guide: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  const [key, select] = useState('');
  const [greet, greeting] = useState(false);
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
      {(!compact || next) && (
        <div className="staff-invite">
          {next && (
            <button
              type="button"
              className="staff-meeting-label"
              aria-label={compact ? 'เตรียมประชุม' : undefined}
              aria-description={compact ? timing(next, now) : undefined}
              onClick={() => select(next.meetingKey!)}
            >
              {timing(next, now)}
            </button>
          )}
          {!compact && (
            <>
              {' '}
              <button
                type="button"
                className="staff-companion"
                onPointerEnter={() => greeting(true)}
                onPointerLeave={() => greeting(false)}
                onClick={() => (next ? select(next.meetingKey!) : guide())}
                aria-label={next ? 'เตรียมประชุม' : 'ถามวิธีใช้'}
              >
                <LiveMascotStage
                  width={100}
                  height={73}
                  activity={greet ? 'greeting' : next ? 'alert' : assistant?.activity}
                />
                {!next && <span>{'ถามวิธีใช้'}</span>}
              </button>
              {next && (
                <button type="button" className="quiet staff-how" onClick={guide}>
                  {'ถามวิธีใช้'}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {meeting && assistant && (
        <StaffDialog title={'นัดวันนี้ · เวลาไทย'} close={() => select('')}>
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

function Meeting({
  slot,
  slots,
  read,
  now,
}: {
  slot: Slot;
  slots: Slot[];
  read: HomeAssistant['read'];
  now: number;
}) {
  const [info, setInfo] = useState<Invitation | null>();
  const [questions, show] = useState(false);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    let live = true;
    void reader.current(slot.meetingKey!).then(
      (result) => {
        if (live) setInfo(result || null);
      },
      () => {
        if (live) setInfo(null);
      },
    );
    return () => {
      live = false;
    };
  }, [slot.meetingKey]);
  const start = Date.parse(slot.start),
    end = Date.parse(slot.end);
  const overlaps = slots.filter(
    (other) => other !== slot && Date.parse(other.start) < end && Date.parse(other.end) > start,
  );
  const hasAgenda = info?.topic || info?.decision || info?.preparation;
  return (
    <article className="staff-meeting">
      <div className="staff-lead">
        <LiveMascotStage
          width={100}
          height={73}
          activity={overlaps.length ? 'alert' : !hasAgenda ? 'thinking' : 'greeting'}
        />
        <div>
          <small>{timing(slot, now)}</small>
          <h2>{slot.title || 'นัดไม่มีชื่อ'}</h2>
          {clock(start)}–{clock(end)}
          {info?.location && ' · ' + info.location}
          {slot.waiting && <p>{'ยังไม่ได้ตอบรับ'}</p>}
        </div>
      </div>
      {overlaps.map((other) => (
        <p className="staff-conflict" key={other.meetingKey}>
          {'เวลาซ้อนกัน'} {clock(Math.max(start, Date.parse(other.start)))}–
          {clock(Math.min(end, Date.parse(other.end)))} · {other.title}
        </p>
      ))}
      {info === undefined ? (
        <p role="status">{'กำลังอ่านคำเชิญนี้…'}</p>
      ) : info === null ? (
        <p role="alert">{'อ่านคำเชิญไม่ได้ ลองตรวจสิทธิ์แล้วกดตรวจตอนนี้เลยในผู้ช่วยของฉัน'}</p>
      ) : (
        <>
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
          {info.original && (
            <details>
              <summary>{'ดูข้อความต้นฉบับ'}</summary>
              <p>
                {info.original}
                {info.truncated && '… ดูส่วนที่เหลือใน Calendar'}
              </p>
            </details>
          )}
          <div className="staff-tip">
            <strong>{'ข้อเสนอจากผู้ช่วย'}</strong>
            <p>
              {overlaps.length
                ? 'ถามผู้จัดว่าช่วงใดต้องเข้าร่วม เพื่อหลีกเลี่ยงเวลาที่ซ้อนกัน'
                : !hasAgenda
                  ? 'ขอวาระและผลที่คาดหวังจากผู้จัดก่อนเตรียมเอกสาร'
                  : info.decision
                    ? 'เตรียมทางเลือกพร้อมข้อดีและข้อจำกัด เพื่อช่วยทีมตัดสินใจ'
                    : info.preparation
                      ? 'ตรวจว่าของที่ต้องเตรียมครบและเป็นฉบับล่าสุด'
                      : 'จดประเด็นที่จะถามและผลลัพธ์ที่อยากได้จากการประชุม'}
            </p>
          </div>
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
      )}
    </article>
  );
}

export function WaitingTasks<S extends { id: string; title: string; status?: string }>({
  tasks,
  open,
}: {
  tasks: S[];
  open: (item: S) => void;
}) {
  const pending = tasks.filter((task) => task.status === 'review' || task.status === 'waiting');
  if (!pending.length) return null;
  return (
    <section className="staff-pending">
      <h2>
        {'รอคุณดำเนินการ'} <small>{pending.length}</small>
      </h2>
      {pending.slice(0, 3).map((item) => (
        <button key={item.id} type="button" onClick={() => open(item)}>
          <strong>{item.title}</strong>
          <span>{item.status === 'review' ? 'ตรวจร่าง' : 'เติมข้อมูล'} →</span>
        </button>
      ))}
    </section>
  );
}
