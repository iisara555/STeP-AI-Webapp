import { useState } from 'react';
import type { NoteTaskPreview, TaskExportState } from '../../packages/harness-core/src/ai-note.ts';
import { ApiError, type Host } from './host.ts';

export default function NoteTaskPicker({
  data,
  host,
  back,
  refresh,
  perform,
  messages,
}: {
  data: NoteTaskPreview;
  host: Host;
  back: () => void;
  refresh: () => void;
  perform: (description: string, action: () => Promise<void>) => Promise<void>;
  messages: Record<string, string>;
}) {
  const [preview, setPreview] = useState(data);
  const [chosen, choose] = useState<string[]>([]);
  const [destination, dest] = useState(data.lists[0]?.id ?? '');
  const [notice, announce] = useState('');
  function createTasks() {
    if (!preview.token || !destination || !chosen.length) return;
    void perform('กำลังสร้างใน Google Tasks', async () => {
      try {
        const results = await host.call<Record<string, TaskExportState>>('aiNote.confirm', {
          token: preview.token,
          listId: destination,
          keys: chosen,
          confirmed: true,
        });
        const count = Object.values(results).filter((s) => s === 'confirmed').length;
        setPreview({
          ...preview,
          token: '',
          items: preview.items.map((t) => ({ ...t, state: results[t.key] ?? t.state })),
        });
        announce(
          'สร้างแล้ว ' +
            count +
            ' จาก ' +
            chosen.length +
            ' งาน' +
            (count < chosen.length ? ' · ตรวจสถานะด้านล่างก่อนลองอีกครั้ง' : ''),
        );
        choose([]);
      } catch (e) {
        setPreview({ ...preview, token: '' });
        announce(
          e instanceof ApiError && e.code === 'NOTE_CONFLICT'
            ? 'รายการอาจเปลี่ยนหรือหมดเวลาแล้ว เปิดโน้ตล่าสุดแล้วลองอีกครั้ง'
            : e instanceof ApiError && e.code === 'PRIVACY_REVIEW_REQUIRED'
              ? 'พบข้อมูลอ่อนไหว แก้ไขข้อความก่อนสร้างงาน'
              : (e instanceof ApiError && messages[e.code]) ||
                'ยังยืนยันผลไม่ได้ เปิดดูสถานะอีกครั้งก่อนสร้างซ้ำ',
        );
      }
    });
  }

  return (
    <section className="note-export">
      <p>{preview.email}</p>
      <label>
        รายการปลายทาง
        <select disabled={!preview.token} value={destination} onChange={(e) => dest(e.target.value)}>
          {preview.lists.map((l) => (
            <option value={l.id} key={l.id}>
              {l.title}
            </option>
          ))}
        </select>
      </label>
      {!preview.lists.length && <p>ไม่พบรายการใน Google Tasks</p>}
      <p>เลือกได้ครั้งละ 5 งาน ชื่อผู้รับผิดชอบและวันส่งจะอยู่ในรายละเอียด ไม่มีการมอบหมายหรือตั้งเตือน</p>
      {notice && <p role="status">{notice}</p>}
      {preview.items.map((t) => (
        <label key={t.key} className="note-choice">
          <input
            type="checkbox"
            disabled={
              !preview.token ||
              !!t.state ||
              t.title.length > 200 ||
              (!chosen.includes(t.key) && chosen.length >= 5)
            }
            checked={chosen.includes(t.key)}
            onChange={(e) =>
              choose(e.target.checked ? [...chosen, t.key] : chosen.filter((k) => k !== t.key))
            }
          />
          <span>
            <strong>{t.title}</strong>
            <small>{t.text}</small>
            {t.state && (
              <small>
                {
                  {
                    confirmed: 'สร้างแล้ว',
                    failed: 'ยังไม่ได้สร้าง',
                    pending: 'กำลังตรวจสอบผล',
                    uncertain: 'ยังยืนยันผลไม่ได้ ตรวจใน Google Tasks ก่อน',
                  }[t.state]
                }
              </small>
            )}
            {t.title.length > 200 && <small>ย่อชื่องานให้ไม่เกิน 200 ตัวอักษร</small>}
          </span>
        </label>
      ))}
      {preview.token ? (
        <button disabled={!chosen.length || !destination} className="note-primary" onClick={createTasks}>
          ยืนยันสร้าง {chosen.length} งาน
        </button>
      ) : (
        <>
          <button className="note-primary" onClick={back}>
            กลับไปที่โน้ต
          </button>
          <button onClick={refresh}>ตรวจสถานะอีกครั้ง</button>
        </>
      )}
      <p>สร้างเป็นสำเนาเฉพาะข้อที่เลือก การแก้โน้ตภายหลังจะไม่เปลี่ยนงานใน Google Tasks</p>
    </section>
  );
}
