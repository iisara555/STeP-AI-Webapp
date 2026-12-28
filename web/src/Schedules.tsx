import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CalendarClock,
  Edit3,
  LoaderCircle,
  Pause,
  Play,
  Plus,
  Power,
  Trash2,
} from './icons.tsx';
import type { Conversation } from '../../packages/harness-core/src/contracts.ts';
import { errorView } from '../../packages/harness-core/src/index.ts';
import {
  DAY_LABELS,
  REPEAT_LABELS,
  SCHEDULE_TEMPLATES,
  describeSchedule,
  fromCron,
  previewSchedule,
  toCron,
  type Repeat,
  type ScheduleChoice,
  type ScheduleTemplate,
} from '../../packages/harness-core/src/schedules.ts';
import type { ViewProps } from './App.tsx';
import type { ScheduledRun, ScheduledTask } from './gateway.ts';
import { Modal } from './components.tsx';
import './schedules.css';

type Draft = {
  id: string;
  name: string;
  query: string;
  choice: ScheduleChoice;
  enabled: boolean;
  /** The Workspace an edited task keeps; a new one goes to the Workspace open now. */
  workspace?: string;
};
const blank = (): Draft => ({
  id: '',
  name: '',
  query: '',
  choice: { repeat: 'weekdays', time: '08:30', days: [1] },
  enabled: true,
});
const STATUS: Record<ScheduledRun['status'], string> = {
  running: 'กำลังทำ',
  review: 'ร่างรอตรวจ',
  error: 'ไม่สำเร็จ',
  cancelled: 'ยกเลิกแล้ว',
  interrupted: 'หยุดระหว่างทำ',
};
const format = (text: string, args: string[]) => text.replace(/\{(\d)\}/g, (_, n) => args[Number(n)] ?? '');
const scheduleText = (cron: string) => {
  const { text, args } = describeSchedule(cron);
  return format(text, args);
};
const when = (at: number | string) =>
  new Date(at).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
const runSummary = (run: ScheduledRun) =>
  `${when(run.at)} ${STATUS[run.status]}` +
  (run.status === 'error' && run.code ? ` (${errorView(run.code).title})` : '');

/**
 * "งานตั้งเวลา" (Desktop's schedules-app.tsx): tasks the assistant does on a schedule. On Cloud Workspace the Gateway
 * keeps the times, so a task runs with the browser closed; each run is a draft in a conversation of its own.
 */
export function Schedules({
  host,
  data,
  workspace,
  refresh,
  fail,
  onOpen,
}: ViewProps & { onOpen: (session: Conversation) => void }) {
  const [list, setList] = useState<{ tasks: ScheduledTask[]; runs: ScheduledRun[] }>(),
    [draft, setDraft] = useState<Draft | null>(null),
    [remove, setRemove] = useState<ScheduledTask | null>(null),
    [busy, setBusy] = useState('');
  const running = useRef(false);
  const load = async () => {
    const next = await host.call<{ tasks: ScheduledTask[]; runs: ScheduledRun[] }>('schedule.list');
    const now = next.tasks.some((t) => t.running);
    // A run that just finished made a conversation; bring it into the task list so "เปิดผล" can open it.
    if (running.current && !now) void refresh().catch(() => {});
    running.current = now;
    setList(next);
  };
  useEffect(() => {
    void load().catch(fail);
  }, []);
  // Times are kept on the server; the page only checks back, more often while a run is going.
  useEffect(() => {
    const timer = setInterval(
      () => void load().catch(() => {}),
      list?.tasks.some((t) => t.running) ? 5_000 : 30_000,
    );
    return () => clearInterval(timer);
  }, [list]);
  const act = async (key: string, run: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(key);
    try {
      await run();
      await load();
      return true;
    } catch (error) {
      fail(error);
      return false;
    } finally {
      setBusy('');
    }
  };
  const save = (job: Draft) =>
    act('save', () =>
      host.call('schedule.save', {
        id: job.id || undefined,
        name: job.name.trim(),
        query: job.query.trim(),
        schedule: toCron(job.choice),
        enabled: job.enabled,
        workspace: job.workspace ?? workspace?.id,
      }),
    );
  const toggle = (job: ScheduledTask) =>
    act(job.id, () =>
      host.call('schedule.save', {
        id: job.id,
        name: job.name,
        query: job.query,
        schedule: job.schedule,
        enabled: !job.enabled,
        workspace: job.workspaceId,
      }),
    );
  const top = () => document.querySelector('.main-pane .page')?.scrollTo({ top: 0 });
  const fromTemplate = (template: ScheduleTemplate) => {
    top();
    setDraft({ ...blank(), name: template.name, query: template.query, choice: { ...template.choice } });
  };
  const edit = (job: ScheduledTask) => {
    top();
    setDraft({
      id: job.id,
      name: job.name,
      query: job.query,
      choice: fromCron(job.schedule) || blank().choice,
      enabled: job.enabled,
      workspace: job.workspaceId,
    });
  };
  const sessions = new Map(data.sessions.map((s) => [s.id, s]));
  const runLink = (conversation?: string) => {
    const session = conversation && sessions.get(conversation);
    return (
      session && (
        <button type="button" className="link-button" onClick={() => onOpen(session)}>
          เปิดผล
        </button>
      )
    );
  };

  return (
    <div className="schedules page-frame">
      <div className="page-heading">
        <div>
          <h1>งานตั้งเวลา</h1>
          <p>ให้ผู้ช่วยทำงานซ้ำตามเวลา ผลเป็นร่างให้คุณตรวจ</p>
        </div>
      </div>
      {/* As on Desktop: the main action opens the page, with one line on when the work runs. */}
      <section className="schedules-intro">
        <button className="primary" disabled={!!busy} onClick={() => setDraft(blank())}>
          <Plus size={17} />
          ตั้งเวลางานใหม่
        </button>
        <p className="small muted">ทำบนเซิร์ฟเวอร์ แม้ปิดเบราว์เซอร์</p>
      </section>
      {draft && (
        <ScheduleEditor
          key={draft.id + draft.name + draft.choice.time}
          draft={draft}
          workspaceName={
            (draft.workspace
              ? data.workspaces.find((w) => w.id === draft.workspace)?.name
              : workspace?.name) || 'งานของฉัน'
          }
          busy={busy === 'save'}
          onCancel={() => setDraft(null)}
          onSave={async (job) => {
            if (await save(job)) setDraft(null);
          }}
        />
      )}
      {list && (
        <>
          <h2>งานของฉัน</h2>
          {!list.tasks.length && <p className="schedules-empty">งานที่ตั้งเวลาและผลแต่ละรอบจะแสดงที่นี่</p>}
          <ul className="schedule-list" aria-label="งานของฉัน">
            {list.tasks.map((job) => {
              const [run, ...earlier] = list.runs.filter((r) => r.taskId === job.id);
              return (
                <li key={job.id} className={'schedule-card' + (job.enabled ? '' : ' paused')}>
                  <CalendarClock size={20} className="schedule-icon" aria-hidden="true" />
                  <div className="schedule-main">
                    <strong>{job.name}</strong>
                    <span className="small">{scheduleText(job.schedule)}</span>
                    <span className="small muted">
                      {job.enabled ? `รอบถัดไป ${when(job.nextAt)}` : 'พักไว้'}
                    </span>
                    {run && (
                      <span className={'small schedule-run-status ' + run.status}>
                        รอบล่าสุด {runSummary(run)}
                        {runLink(run.conversation)}
                      </span>
                    )}
                    {earlier.length > 0 && (
                      <details className="schedule-run-history">
                        <summary>รอบก่อนหน้า {earlier.length} รายการ</summary>
                        <ul>
                          {earlier.map((previous) => (
                            <li className={'schedule-run-status ' + previous.status} key={previous.id}>
                              {runSummary(previous)}
                              {runLink(previous.conversation)}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                  <div className="schedule-actions">
                    {job.running ? (
                      <button
                        disabled={!!busy}
                        onClick={() => void act(job.id, () => host.call('schedule.cancel', { id: job.id }))}
                      >
                        <LoaderCircle size={15} className="spin" />
                        หยุดรอบนี้
                      </button>
                    ) : (
                      <button
                        disabled={!!busy}
                        title="ทำรอบนี้ทันที"
                        onClick={() => void act(job.id, () => host.call('schedule.run', { id: job.id }))}
                      >
                        <Play size={15} />
                        ทำตอนนี้
                      </button>
                    )}
                    <button
                      aria-label={(job.enabled ? 'พักงาน ' : 'เปิดงาน ') + job.name}
                      disabled={!!busy || job.running}
                      onClick={() => void toggle(job)}
                    >
                      {job.enabled ? <Pause size={15} /> : <Power size={15} />}
                      {job.enabled ? 'พักงาน' : 'เปิดงาน'}
                    </button>
                    <button
                      className="icon-button"
                      aria-label={'แก้ไขงาน ' + job.name}
                      title="แก้ไขงาน"
                      disabled={!!busy || job.running}
                      onClick={() => edit(job)}
                    >
                      <Edit3 size={16} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label={'ลบงาน ' + job.name}
                      title="ลบงาน"
                      disabled={!!busy}
                      onClick={() => setRemove(job)}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          <h2 className={list.tasks.length ? 'schedules-secondary' : undefined}>
            {list.tasks.length ? 'แม่แบบ' : 'เริ่มจากแม่แบบ'}
          </h2>
          <ul className={'schedule-templates' + (list.tasks.length ? ' secondary' : '')}>
            {SCHEDULE_TEMPLATES.map((template) => (
              <li key={template.id}>
                <button
                  className="schedule-template"
                  disabled={!!busy}
                  onClick={() => fromTemplate(template)}
                >
                  <strong>{template.name}</strong>
                  <span className="small muted">{template.note}</span>
                  <span className="schedule-template-use" aria-hidden="true">
                    ใช้แม่แบบนี้
                    <ArrowRight size={13} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {remove && (
        <Modal title={`ลบงาน "${remove.name}"?`} onClose={() => setRemove(null)}>
          <p>งานนี้จะไม่ทำอีก รอบที่กำลังทำจะหยุด ส่วนร่างที่ทำไปแล้วยังอยู่ในรายการงาน</p>
          <footer>
            <button onClick={() => setRemove(null)}>ยกเลิก</button>
            <button
              className="danger"
              onClick={async () => {
                const job = remove;
                setRemove(null);
                await act(job.id, () => host.call('schedule.delete', { id: job.id }));
              }}
            >
              ลบงาน
            </button>
          </footer>
        </Modal>
      )}
    </div>
  );
}

function ScheduleEditor({
  draft,
  workspaceName,
  busy,
  onCancel,
  onSave,
}: {
  draft: Draft;
  workspaceName: string;
  busy: boolean;
  onCancel: () => void;
  onSave: (job: Draft) => Promise<void>;
}) {
  const [job, setJob] = useState(draft);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const choice = job.choice;
  const setChoice = (next: Partial<ScheduleChoice>) => setJob({ ...job, choice: { ...choice, ...next } });
  const preview = useMemo(() => {
    try {
      return previewSchedule(choice, now);
    } catch {
      return null;
    }
  }, [choice, now]);
  const valid = job.name.trim() && job.query.trim() && preview;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offset = -new Date(now).getTimezoneOffset();
  const zoneOffset = `UTC${offset < 0 ? '-' : '+'}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')}:${String(Math.abs(offset) % 60).padStart(2, '0')}`;
  return (
    <form
      className="schedule-editor"
      aria-label={job.id ? 'แก้ไขงานตั้งเวลา' : 'งานตั้งเวลาใหม่'}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !busy) void onSave(job);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <h2>{job.id ? 'แก้ไขงานตั้งเวลา' : 'งานตั้งเวลาใหม่'}</h2>
      <label>
        ชื่องาน
        <input
          aria-label="ชื่องานตั้งเวลา"
          maxLength={120}
          value={job.name}
          placeholder="เช่น สรุปงานประจำสัปดาห์"
          autoFocus
          onChange={(e) => setJob({ ...job, name: e.target.value })}
        />
      </label>
      <label>
        ให้ผู้ช่วยทำอะไร
        <textarea
          aria-label="สิ่งที่ให้ผู้ช่วยทำ"
          rows={4}
          maxLength={4000}
          value={job.query}
          placeholder="เช่น สรุปงานค้างและเตรียมหัวข้อประชุมประจำสัปดาห์ (พิมพ์เหมือนสั่งงานในแชต ห้ามใส่ข้อมูลส่วนบุคคล)"
          onChange={(e) => setJob({ ...job, query: e.target.value })}
        />
      </label>
      <div className="schedule-when">
        <label>
          ทำซ้ำ
          <select
            aria-label="ทำซ้ำ"
            value={choice.repeat}
            onChange={(e) => setChoice({ repeat: e.target.value as Repeat })}
          >
            {(Object.keys(REPEAT_LABELS) as Repeat[]).map((id) => (
              <option key={id} value={id}>
                {REPEAT_LABELS[id]}
              </option>
            ))}
          </select>
        </label>
        {choice.repeat === 'hourly' ? (
          <label>
            นาทีที่
            <input
              aria-label="นาทีที่"
              type="number"
              min="0"
              max="59"
              value={Number(choice.time.slice(3))}
              onChange={(e) =>
                setChoice({
                  time: `00:${String(Math.min(59, Math.max(0, Number(e.target.value) || 0))).padStart(2, '0')}`,
                })
              }
            />
          </label>
        ) : (
          <label>
            เวลา
            <input
              aria-label="เวลา"
              type="time"
              value={choice.time}
              onChange={(e) => e.target.value && setChoice({ time: e.target.value })}
            />
          </label>
        )}
      </div>
      {choice.repeat === 'days' && (
        <div className="schedule-days" role="group" aria-label="วันที่ทำ">
          {DAY_LABELS.map((label, day) => (
            <label key={day} className={'day-chip' + (choice.days.includes(day) ? ' on' : '')}>
              <input
                type="checkbox"
                checked={choice.days.includes(day)}
                onChange={(e) =>
                  setChoice({
                    days: e.target.checked ? [...choice.days, day] : choice.days.filter((d) => d !== day),
                  })
                }
              />
              {label}
            </label>
          ))}
        </div>
      )}
      <section className="schedule-preview" aria-label="สรุปก่อนบันทึก">
        <h3>สรุปก่อนบันทึก</h3>
        <dl aria-live="polite">
          <div>
            <dt>กำหนดเวลา</dt>
            <dd>{preview ? scheduleText(preview.schedule) : 'เลือกวันและเวลาที่ต้องการให้ครบ'}</dd>
          </div>
          <div>
            <dt>เขตเวลา</dt>
            <dd>
              {zone === 'Asia/Bangkok' ? 'เวลาไทย' : zone} ({zoneOffset})
            </dd>
          </div>
          <div>
            <dt>{job.enabled ? 'รอบถัดไป' : 'รอบถัดไปหากเปิดใช้'}</dt>
            <dd>{preview ? when(preview.nextAt) : '—'}</dd>
          </div>
          <div>
            <dt>พื้นที่งาน</dt>
            <dd>{workspaceName}</dd>
          </div>
        </dl>
      </section>
      <label className="checkbox-row">
        <input
          type="checkbox"
          role="switch"
          checked={job.enabled}
          onChange={(e) => setJob({ ...job, enabled: e.target.checked })}
        />
        เปิดใช้งานตามเวลาที่ตั้ง
      </label>
      <p className="small muted">
        {job.enabled
          ? 'การกดบันทึกคือการยืนยันให้ทำตามเวลานี้ ผลแต่ละรอบเป็นร่างรอตรวจ ไม่ส่งหรือเผยแพร่เอง'
          : 'บันทึกโดยพักงานไว้ งานจะไม่ทำตามเวลาจนกว่าคุณจะเปิดใช้'}
      </p>
      <div className="schedule-editor-actions">
        <button type="button" onClick={onCancel}>
          ยกเลิก
        </button>
        <button type="submit" className="primary" disabled={!valid || busy}>
          {busy && <LoaderCircle size={15} className="spin" />}
          {job.id ? 'บันทึกการแก้ไข' : job.enabled ? 'บันทึกและเปิดใช้' : 'บันทึกและพักไว้'}
        </button>
      </div>
    </form>
  );
}
