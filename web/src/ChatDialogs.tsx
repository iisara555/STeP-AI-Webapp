import type { Dispatch, SetStateAction } from 'react';
import type { ViewProps } from './App.tsx';
import type { Plan } from './chat-shared.ts';
import { FreeTierNote, MEMORY_KINDS, Modal, Swap, Visibility } from './components.tsx';

/** The chat view's dialogs (Chat.tsx): what they show and ask is unchanged, only kept in their own file. */

export function DraftReplacementDialog({
  onCancel,
  onReplace,
}: {
  onCancel: () => void;
  onReplace: () => void;
}) {
  return (
    <Modal title="แทนที่ร่างที่ยังไม่บันทึก" onClose={onCancel}>
      <p>การแก้ไขที่ยังไม่ได้บันทึกจะถูกแทนที่ด้วยร่างที่เลือก</p>
      <footer>
        <button className="quiet" onClick={onCancel}>
          กลับไปแก้ร่าง
        </button>
        <button className="primary" onClick={onReplace}>
          แทนที่ร่าง
        </button>
      </footer>
    </Modal>
  );
}

/** Picks the documents the AI reads in this task, at most 8. */
export function ChatFilesDialog({
  visibleDocs,
  documents,
  setDocuments,
  onClose,
}: {
  visibleDocs: ViewProps['data']['documents'];
  documents: string[];
  setDocuments: Dispatch<SetStateAction<string[]>>;
  onClose: () => void;
}) {
  return (
    <Modal title="เอกสารที่ให้ AI อ่านในงานนี้" onClose={onClose}>
      <p className="muted">เลือกเฉพาะเอกสารที่เกี่ยวข้องกับคำถาม บทสนทนาที่แชร์จะใช้เอกสารส่วนตัวไม่ได้</p>
      <div className="file-options">
        {visibleDocs.map((d) => (
          <label key={d.id} className="checkbox-row">
            <input
              type="checkbox"
              checked={documents.includes(d.id)}
              disabled={!documents.includes(d.id) && documents.length >= 8}
              onChange={(e) =>
                setDocuments((old) => (e.target.checked ? [...old, d.id] : old.filter((id) => id !== d.id)))
              }
            />
            <span>
              {d.name}
              <Visibility shared={d.visibility === 'workspace'} />
            </span>
          </label>
        ))}
        {!visibleDocs.length && <p className="muted">ยังไม่มีเอกสารที่พร้อมใช้ เพิ่มได้จากเมนู “เอกสาร”</p>}
      </div>
      <footer>
        <button className="primary" onClick={onClose}>
          ใช้เอกสารที่เลือก
        </button>
      </footer>
    </Modal>
  );
}

/** What goes to the AI provider for this request, shown before the run starts. */
export function ConsentDialog({
  plan,
  ai,
  googleConsent,
  setGoogleConsent,
  busy,
  onBack,
  onStart,
}: {
  plan: Plan;
  ai: ViewProps['data']['ai'];
  googleConsent: boolean;
  setGoogleConsent: (value: boolean) => void;
  busy: boolean;
  onBack: () => void;
  onStart: () => void;
}) {
  return (
    <Modal title="ข้อมูลที่จะให้ AI อ่าน" onClose={onBack}>
      <p className="muted">ส่งให้ {plan.provider} เพื่อทำงานตามคำขอนี้</p>
      <ul className="consent-list">
        <li>ข้อความที่พิมพ์และบทสนทนาที่เกี่ยวข้อง</li>
        {plan.profile && <li>ชื่อเรียก ทีม และสไตล์การตอบที่คุณตั้งไว้</li>}
        {plan.documents.map((d) => (
          <li key={d.id}>เอกสาร: {d.name}</li>
        ))}
        {plan.memories.map((m) => (
          <li key={m.id}>ความจำ: {m.title}</li>
        ))}
      </ul>
      {plan.google && (
        <label className="checkbox-row consent-check">
          <input
            type="checkbox"
            checked={googleConsent}
            onChange={(e) => setGoogleConsent(e.target.checked)}
          />
          {plan.googleOptional
            ? `ให้ AI อ่าน Google ของฉันสำหรับคำขอนี้ (${plan.googleLabel})`
            : 'อ่าน Google Calendar ของฉันตามช่วงเวลาที่ถาม'}
        </label>
      )}
      <FreeTierNote ai={ai} />
      <p className="small muted">การอ่านครั้งนี้ไม่อนุญาตให้ส่งอีเมล เปลี่ยนปฏิทิน หรือแชร์ไฟล์</p>
      <footer>
        <button onClick={onBack}>กลับไปแก้ข้อความ</button>
        <button
          className="primary"
          disabled={busy || (plan.google && !plan.googleOptional && !googleConsent)}
          onClick={onStart}
        >
          <Swap busy={busy} label="เริ่มงาน" busyLabel="กำลังเริ่มงาน" />
        </button>
      </footer>
    </Modal>
  );
}

/** A cited source's text, or the confirmation before deleting the task (body `delete-confirm`). */
export function SourceDialog({
  source,
  onClose,
  onDelete,
}: {
  source: { title: string; body: string };
  onClose: () => void;
  onDelete: () => void;
}) {
  return (
    <Modal title={source.title} onClose={onClose}>
      {source.body === 'delete-confirm' ? (
        <>
          <p>ลบบทสนทนาและร่างนี้ออกจากระบบ ข้อมูลสำรองอาจยังอยู่ตามระยะเวลาที่องค์กรกำหนด</p>
          <footer>
            <button onClick={onClose}>ยกเลิก</button>
            <button className="danger" onClick={onDelete}>
              ลบบทสนทนา
            </button>
          </footer>
        </>
      ) : (
        <pre className="source-text">{source.body}</pre>
      )}
    </Modal>
  );
}

/** Saves part of an answer as the employee's private memory, after they check the words. */
export function RememberDialog({
  host,
  tenant,
  body,
  onClose,
  refresh,
  fail,
}: Pick<ViewProps, 'host' | 'tenant' | 'refresh' | 'fail'> & { body: string; onClose: () => void }) {
  return (
    <Modal title="บันทึกความจำส่วนตัว" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          try {
            await host.call('memory.save', {
              tenant,
              workspace: null,
              visibility: 'private',
              title: form.get('title'),
              body: form.get('body'),
              kind: form.get('kind'),
              origin: 'chat',
            });
            onClose();
            await refresh();
          } catch (error) {
            fail(error);
          }
        }}
      >
        <p className="muted">
          เก็บเฉพาะสิ่งที่ต้องการให้ใช้ในงานถัดไป ตรวจข้อความก่อนบันทึก ความจำไม่ใช่การยืนยันว่าคำตอบ AI
          ถูกต้อง
        </p>
        <label>
          ชื่อความจำ
          <input name="title" maxLength={120} placeholder="เช่น รูปแบบการสรุปบันทึกประชุม" required />
        </label>
        <label>
          ประเภท
          <select name="kind" defaultValue="preference">
            {MEMORY_KINDS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          สิ่งที่ต้องการจำ
          <textarea
            name="body"
            rows={7}
            maxLength={4000}
            placeholder="เช่น สรุปเป็นตาราง แยกผู้รับผิดชอบและกำหนดส่ง"
            defaultValue={body.slice(0, 4000)}
            required
          />
        </label>
        <footer>
          <button type="button" onClick={onClose}>
            ยกเลิก
          </button>
          <button className="primary">ยืนยันและบันทึก</button>
        </footer>
      </form>
    </Modal>
  );
}
