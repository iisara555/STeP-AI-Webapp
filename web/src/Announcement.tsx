import { useEffect, useState } from 'react';
import type { Host } from './host.ts';

/** What every employee sees: the organization's announcement while it runs. */
export type ActiveAnnouncement = { id: string; title: string; message: string; endsOn: string };
type StoredAnnouncement = ActiveAnnouncement & { startsOn: string; updatedAt: string; updatedBy: string };

const DISMISSED_KEY = 'step.announcement.dismissed';

/** A Thai calendar day, YYYY-MM-DD, `offset` days from today. */
export const thaiDay = (offset = 0, now = Date.now()) =>
  new Date(now + 7 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

/** "31 ธ.ค." for the bar; the year only when it is not this year. */
export function shortThaiDate(day: string, now = Date.now()) {
  const [y, m, d] = day.split('-').map(Number);
  const months = [
    'ม.ค.',
    'ก.พ.',
    'มี.ค.',
    'เม.ย.',
    'พ.ค.',
    'มิ.ย.',
    'ก.ค.',
    'ส.ค.',
    'ก.ย.',
    'ต.ค.',
    'พ.ย.',
    'ธ.ค.',
  ];
  const sameYear = String(y) === thaiDay(0, now).slice(0, 4);
  return `${d} ${months[m - 1]}${sameYear ? '' : ` ${y + 543}`}`;
}

function readDismissed() {
  try {
    return localStorage.getItem(DISMISSED_KEY) ?? '';
  } catch {
    return '';
  }
}

/** The bar under the title bar. Closing it hides this announcement on this browser; a new one shows again. */
export function AnnouncementBar({ host }: { host: Host }) {
  const [announcement, setAnnouncement] = useState<ActiveAnnouncement | null>(null);
  const [dismissed, setDismissed] = useState(readDismissed);
  useEffect(() => {
    let active = true;
    host
      .call<{ announcement: ActiveAnnouncement | null }>('cloud.announcement')
      .then((r) => active && setAnnouncement(r.announcement ?? null))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [host]);
  if (!announcement || announcement.id === dismissed) return null;
  return (
    <section className="announcement-bar" role="region" aria-label="ประกาศจาก STeP">
      <span className="announcement-mark" aria-hidden="true">
        ประกาศ
      </span>
      <p>
        <strong>{announcement.title}</strong>
        {announcement.message && <span> {announcement.message}</span>}
        <span className="announcement-until"> · ถึง {shortThaiDate(announcement.endsOn)}</span>
      </p>
      <button
        type="button"
        className="quiet announcement-close"
        aria-label="ปิดประกาศนี้"
        onClick={() => {
          try {
            localStorage.setItem(DISMISSED_KEY, announcement.id);
          } catch {
            /* Private mode: it closes for this visit only. */
          }
          setDismissed(announcement.id);
        }}
      >
        ×
      </button>
    </section>
  );
}

/** The admin page: write, replace or take down the announcement. */
export function AnnouncementEditor({ host }: { host: Host }) {
  const [loaded, setLoaded] = useState(false);
  const [current, setCurrent] = useState<StoredAnnouncement | null>(null);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [startsOn, setStartsOn] = useState(() => thaiDay(0));
  const [endsOn, setEndsOn] = useState(() => thaiDay(6));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const fill = (a: StoredAnnouncement | null) => {
    setCurrent(a);
    if (a) {
      setTitle(a.title);
      setMessage(a.message);
      setStartsOn(a.startsOn);
      setEndsOn(a.endsOn);
    }
  };
  useEffect(() => {
    host
      .call<{ announcement: StoredAnnouncement | null }>('cloud.adminAnnouncement')
      .then((r) => {
        fill(r.announcement ?? null);
        setLoaded(true);
      })
      .catch(() => setLoaded(false));
  }, [host]);
  if (!loaded) return null;
  const today = thaiDay(0);
  const running = current && current.startsOn <= today && today <= current.endsOn;
  const invalid = !title.trim() || !startsOn || !endsOn || endsOn < startsOn;
  const save = async () => {
    setBusy(true);
    setStatus('');
    try {
      const r = await host.call<{ announcement: StoredAnnouncement }>('cloud.adminAnnouncement.save', {
        title: title.trim(),
        message: message.trim(),
        startsOn,
        endsOn,
      });
      fill(r.announcement);
      setStatus(
        r.announcement.startsOn <= today
          ? 'ประกาศแล้ว พนักงานเห็นตอนเปิดหน้าเว็บครั้งถัดไป'
          : `บันทึกแล้ว จะเริ่มแสดง ${shortThaiDate(r.announcement.startsOn)}`,
      );
    } catch {
      setStatus('บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };
  const takeDown = async () => {
    setBusy(true);
    setStatus('');
    try {
      await host.call('cloud.adminAnnouncement.clear');
      setCurrent(null);
      setTitle('');
      setMessage('');
      setStartsOn(thaiDay(0));
      setEndsOn(thaiDay(6));
      setStatus('เอาประกาศลงแล้ว');
    } catch {
      setStatus('เอาประกาศลงไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="announcement-editor">
      <h3>ประกาศถึงพนักงาน</h3>
      <p className="muted small">
        แสดงเป็นแถบบนสุดของเว็บให้ทุกคนตั้งแต่วันเริ่มถึงวันสิ้นสุด แต่ละคนกดปิดได้
        ประกาศใหม่จะแสดงอีกครั้งแม้เคยปิดอันเก่า
        {current &&
          (running
            ? ` · ตอนนี้กำลังแสดงถึง ${shortThaiDate(current.endsOn)}`
            : current.endsOn < today
              ? ' · ประกาศล่าสุดหมดเวลาแล้ว'
              : ` · จะเริ่มแสดง ${shortThaiDate(current.startsOn)}`)}
      </p>
      <label>
        หัวข้อ
        <input
          value={title}
          maxLength={80}
          placeholder="เช่น สัปดาห์นี้ลองโมเดลใหม่ได้เต็มที่"
          onChange={(e) => {
            setTitle(e.target.value);
            setStatus('');
          }}
        />
      </label>
      <label>
        รายละเอียด (ไม่บังคับ)
        <textarea
          rows={2}
          value={message}
          maxLength={400}
          placeholder="เช่น ใช้ได้ทุกคนถึงวันศุกร์ ลองถามงานยาว ๆ หรือให้ช่วยร่างเอกสารดู"
          onChange={(e) => {
            setMessage(e.target.value);
            setStatus('');
          }}
        />
      </label>
      <div className="row announcement-dates">
        <label>
          เริ่ม
          <input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
        </label>
        <label>
          ถึง
          <input type="date" value={endsOn} min={startsOn} onChange={(e) => setEndsOn(e.target.value)} />
        </label>
      </div>
      {endsOn && startsOn && endsOn < startsOn && <p className="small">วันสิ้นสุดต้องไม่ก่อนวันเริ่ม</p>}
      <div className="row">
        <button type="button" className="small" disabled={busy || invalid} onClick={() => void save()}>
          {current ? 'บันทึกประกาศ' : 'ประกาศ'}
        </button>
        {current && (
          <button type="button" className="small quiet" disabled={busy} onClick={() => void takeDown()}>
            เอาประกาศลง
          </button>
        )}
        {status && (
          <span className="muted small" role="status">
            {status}
          </span>
        )}
      </div>
    </div>
  );
}
