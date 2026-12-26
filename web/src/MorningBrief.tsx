import { useEffect, useRef, useState } from 'react';
import {
  CalendarDays,
  ExternalLink,
  Lightbulb,
  ListChecks,
  MessageSquare,
  ShieldCheck,
  Sun,
  Video,
  X,
} from './icons.tsx';
import type { Host } from './host.ts';
import './morning-brief.css';
import { Swap } from './components.tsx';

// "สรุปเช้านี้", ported from Desktop v0.6.47 (desktop/src/morning-brief.tsx). The Gateway reads today's Calendar and
// Google Tasks after the person's OK and works the summary out without an AI; "ถาม AI ต่อ" only fills the composer.
type BriefTip = { text: string; args: string[] };
type MorningBrief = {
  date: string;
  events: {
    title: string;
    start: string;
    end: string;
    allDay: boolean;
    location?: string;
    meet?: string;
    tentative?: boolean;
    conflict?: boolean;
  }[];
  dueToday: { title: string; due: string; list: string }[];
  overdue: { title: string; due: string; list: string }[];
  tips: BriefTip[];
  gaps: BriefTip[];
};
export type BriefState = {
  available: boolean;
  enabled: boolean;
  time: string;
  account?: string;
  tasks: boolean;
  rememberAllowed: boolean;
  remembered: boolean;
  due: boolean;
  brief?: MorningBrief;
};
const clock = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms + 7 * 3600_000).toISOString().slice(11, 16) : '';
};
const tip = ({ text, args }: BriefTip) => text.replace(/\{(\d)\}/g, (_, n) => args[Number(n)] ?? '');
const MEET = /^https:\/\/meet\.google\.com\/[a-z0-9-]+(?:\/[a-z0-9-]+)?(?:\?[a-z0-9_=&%-]*)?$/i;

/** The day's summary as a question the person can edit before sending it to the AI. */
export function briefQuestion(brief: MorningBrief) {
  const lines = ['ช่วยวางแผนวันนี้ให้หน่อย จากนัดและงานด้านล่าง'];
  for (const e of brief.events)
    lines.push(`- ${e.allDay ? 'ทั้งวัน' : `${clock(e.start)}–${clock(e.end)}`} ${e.title}`);
  for (const task of [...brief.dueToday, ...brief.overdue])
    lines.push(`- งาน: ${task.title}${task.due < brief.date ? ' (เลยกำหนด)' : ''}`);
  return lines.join('\n');
}

export function MorningBriefCard({
  host,
  onError,
  onAsk,
}: {
  host: Host;
  onError: (error: unknown) => void;
  onAsk: (text: string) => void;
}) {
  const [state, setState] = useState<BriefState>();
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(false);
  const autoRunDay = useRef('');
  const run = async (action: string, input?: Record<string, unknown>) => {
    setBusy(true);
    try {
      setState(await host.call<BriefState>(action, input));
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    let alive = true;
    const load = () =>
      host
        .call<BriefState>('brief.state')
        .then((next) => alive && setState(next))
        .catch(() => undefined);
    void load();
    // The card appears at the chosen time while the page stays open.
    const timer = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [host]);
  // With the every-day OK already given, the brief is read without a button press once per Thai calendar day.
  useEffect(() => {
    const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    if (state?.due && state.remembered && !state.brief && autoRunDay.current !== today && !busy) {
      autoRunDay.current = today;
      void run('brief.run');
    }
  }, [state?.due, state?.remembered, state?.brief, busy]);
  if (!state?.available || !state.due) return null;
  const brief = state.brief;
  return (
    <section className="morning-brief" aria-labelledby="morning-brief-title">
      <header>
        <h2 id="morning-brief-title">
          <Sun size={17} aria-hidden="true" />
          สรุปเช้านี้
        </h2>
        <button
          className="icon-button"
          aria-label="ไม่ต้องแสดงวันนี้"
          title="ไม่ต้องแสดงวันนี้"
          onClick={() => void run('brief.dismiss')}
        >
          <X size={15} />
        </button>
      </header>
      {!brief ? (
        <>
          <p>
            ดูนัดวันนี้จาก Calendar{state.tasks ? ' และงานจาก Google Tasks' : ''} ของบัญชี {state.account}
          </p>
          <p className="muted small">
            <ShieldCheck size={13} aria-hidden="true" /> อ่านอย่างเดียว สรุปบนเซิร์ฟเวอร์ ไม่ส่งให้ AI
          </p>
          {state.rememberAllowed && !state.remembered && (
            <label className="morning-brief-remember">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              อนุญาตทุกวัน ไม่ต้องถามอีก
            </label>
          )}
          <div className="morning-brief-actions">
            <button className="primary" disabled={busy} onClick={() => void run('brief.run', { remember })}>
              <Swap busy={busy} label="ดูสรุปวันนี้" busyLabel="กำลังอ่าน…" />
            </button>
            <button disabled={busy} onClick={() => void run('brief.dismiss')}>
              ไม่ต้องแสดงวันนี้
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="morning-brief-part">
            <h3>
              <CalendarDays size={15} aria-hidden="true" />
              นัดวันนี้
            </h3>
            {!brief.events.length && <p className="muted">วันนี้ไม่มีนัดในปฏิทิน</p>}
            <ul>
              {brief.events.map((e, i) => (
                <li key={i} className={e.conflict ? 'conflict' : undefined}>
                  <span className="morning-brief-time">
                    {e.allDay ? 'ทั้งวัน' : `${clock(e.start)}–${clock(e.end)}`}
                  </span>
                  <span className="morning-brief-what">
                    <strong>{e.title}</strong>
                    {e.location && <small>{e.location}</small>}
                  </span>
                  {e.tentative && <span className="badge">ยังไม่ตอบรับ</span>}
                  {e.conflict && <span className="badge warn">ชนกัน</span>}
                  {e.meet && MEET.test(e.meet) && (
                    <a className="button small" href={e.meet} target="_blank" rel="noopener noreferrer">
                      <Video size={13} />
                      Meet
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>
          {state.tasks && (
            <div className="morning-brief-part">
              <h3>
                <ListChecks size={15} aria-hidden="true" />
                งานวันนี้
              </h3>
              {!brief.dueToday.length && !brief.overdue.length && (
                <p className="muted">ไม่มีงานที่ครบกำหนดวันนี้หรือเลยกำหนด</p>
              )}
              <ul>
                {brief.dueToday.map((task, i) => (
                  <li key={'d' + i}>
                    <span className="morning-brief-what">
                      <strong>{task.title}</strong>
                      {task.list && <small>{task.list}</small>}
                    </span>
                  </li>
                ))}
                {brief.overdue.map((task, i) => (
                  <li key={'o' + i}>
                    <span className="morning-brief-what">
                      <strong>{task.title}</strong>
                      {task.list && <small>{task.list}</small>}
                    </span>
                    <span className="badge warn">
                      เลยกำหนด {task.due.split('-').reverse().slice(0, 2).join('/')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {Boolean(brief.tips.length) && (
            <div className="morning-brief-part">
              <h3>
                <Lightbulb size={15} aria-hidden="true" />
                คำแนะนำ
              </h3>
              <ul>
                {brief.tips.map((value, i) => (
                  <li key={i}>{tip(value)}</li>
                ))}
              </ul>
            </div>
          )}
          {brief.gaps.map((value, i) => (
            <p key={i} className="muted small">
              {tip(value)}
            </p>
          ))}
          <div className="morning-brief-actions">
            <button className="primary" onClick={() => onAsk(briefQuestion(brief))}>
              <MessageSquare size={14} />
              ถาม AI ต่อ
            </button>
            <a
              className="button"
              href="https://calendar.google.com/"
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink size={14} />
              เปิด Calendar
            </a>
            <button onClick={() => void run('brief.dismiss')}>ไม่ต้องแสดงวันนี้</button>
          </div>
        </>
      )}
    </section>
  );
}

/** Under Google in Settings: the switch, the time and the every-day OK with its revoke. */
export function MorningBriefSettings({ host, onError }: { host: Host; onError: (error: unknown) => void }) {
  const [state, setState] = useState<BriefState>();
  const [time, setTime] = useState('');
  useEffect(() => {
    let alive = true;
    void host
      .call<BriefState>('brief.state')
      .then((next) => {
        if (!alive) return;
        setState(next);
        setTime(next.time);
      })
      .catch(onError);
    return () => {
      alive = false;
    };
  }, [host]);
  const save = (input: Record<string, unknown>) =>
    void host
      .call<BriefState>('brief.settings', input)
      .then((next) => {
        setState(next);
        setTime(next.time);
      })
      .catch(onError);
  if (!state) return null;
  return (
    <div className="morning-brief-settings">
      <h3 className="google-subhead">
        <Sun size={15} aria-hidden="true" />
        สรุปเช้านี้
      </h3>
      <p className="muted small">การ์ดบนหน้าแชตที่สรุปนัดและงานของวันนี้ ไม่ส่งให้ AI</p>
      {!state.available && (
        <p className="muted small">เชื่อม Google พร้อม Calendar ก่อน จึงจะใช้สรุปเช้านี้ได้</p>
      )}
      <div className="morning-brief-controls">
        <label className="morning-brief-toggle">
          <input
            type="checkbox"
            role="switch"
            checked={state.enabled}
            onChange={(e) => save({ enabled: e.target.checked })}
          />
          <span>แสดงสรุปเช้านี้</span>
        </label>
        <label className="morning-brief-time-setting">
          <span>แสดงตั้งแต่เวลา</span>
          <input
            type="time"
            value={time}
            disabled={!state.enabled}
            onChange={(e) => setTime(e.target.value)}
            onBlur={() => time && time !== state.time && save({ time })}
          />
        </label>
      </div>
      {state.remembered ? (
        <p className="morning-brief-row">
          <ShieldCheck size={14} aria-hidden="true" />
          อนุญาตให้อ่านนัดและงานวันนี้ทุกวันแล้ว ({state.account})
          <button className="small" onClick={() => save({ remembered: false })}>
            ยกเลิกการอนุญาตทุกวัน
          </button>
        </p>
      ) : (
        <p className="muted small">อนุญาตทุกวันได้จากการ์ดสรุปเช้านี้ ไม่อย่างนั้นจะถามทุกครั้ง</p>
      )}
    </div>
  );
}
