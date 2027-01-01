import { useEffect, useState } from 'react';
import { Edit3, Plus, Trash2 } from './icons.tsx';
import type { Memory } from '../../packages/harness-core/src/contracts.ts';
import type { ViewProps } from './App.tsx';
import { cloudMode } from './gateway.ts';
const cloud = cloudMode();
import { Empty, MEMORY_KINDS, Modal, Segmented, Visibility } from './components.tsx';
import { LearningPanel } from './LearningPanel.tsx';
const kindLabel = (kind: Memory['kind']) => MEMORY_KINDS.find(([k]) => k === kind)?.[1] || kind;
/** Where a note came from, when the person did not type it. */
const ORIGINS: Record<string, string> = { ai: 'AI จดให้', chat: 'จากแชต', import: 'ย้ายมา' };
const daysLeft = (iso: string | null) =>
  iso ? Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000)) : 0;
const lifetime = (m: Memory) =>
  !m.expires_at
    ? 'ไม่หมดอายุ'
    : Date.parse(m.expires_at) <= Date.now()
      ? 'หมดอายุแล้ว ไม่ถูกใช้'
      : 'ใช้ได้อีก ' + daysLeft(m.expires_at) + ' วัน';
export function Memories({ host, data, tenant, workspace, refresh, fail }: ViewProps) {
  const [editing, setEditing] = useState<Memory | 'new' | null>(null),
    [deleting, setDeleting] = useState<Memory | null>(null),
    [section, setSection] = useState<'memories' | 'learning'>('memories'),
    [pendingLessons, setPendingLessons] = useState(0),
    [filter, setFilter] = useState<'private' | 'workspace'>('private'),
    [changeLifetime, setChangeLifetime] = useState(false);
  useEffect(() => {
    if (!cloud || host.demo) return;
    void host
      .call<{ pendingCount?: number }>('learning.list', {})
      .then((res) => setPendingLessons(res?.pendingCount ?? 0))
      .catch(() => {});
  }, [host]);
  const rows = data.memories.filter(
    (m) =>
      m.tenant_id === tenant &&
      m.visibility === filter &&
      (filter === 'private' ? m.owner_id === data.user.id : m.workspace_id === workspace?.id),
  );
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>ความจำ</h1>
          <p>
            {cloud
              ? 'แก้ไข อนุมัติ หรือย้อนกลับได้เสมอ ใช้กับงานของคุณที่เกี่ยวข้อง'
              : 'แก้ไขหรือลบได้เสมอ ความจำส่วนตัวจะไม่ติดไปกับบทสนทนาที่แชร์'}
          </p>
        </div>
        {section === 'memories' && (
          <button
            className="primary"
            onClick={() => {
              setChangeLifetime(false);
              setEditing('new');
            }}
          >
            <Plus size={17} />
            เพิ่มความจำ
          </button>
        )}
      </div>
      {cloud && (
        <Segmented
          className="page-tabs"
          label="หมวดความจำและการเรียนรู้"
          value={section}
          onChange={setSection}
          options={[
            { value: 'memories', label: 'ความจำ' },
            {
              value: 'learning',
              label:
                pendingLessons > 0 ? `การเรียนรู้ของผู้ช่วย (${pendingLessons})` : 'การเรียนรู้ของผู้ช่วย',
            },
          ]}
        />
      )}
      {cloud && section === 'learning' ? (
        <LearningPanel host={host} fail={fail} onCountChange={setPendingLessons} />
      ) : (
        <>
          {/* Cloud Workspace keeps each person's memories to themselves; nothing is shared in a Workspace. */}
          {!cloud && (
            <Segmented
              label="ความจำที่แสดง"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'private', label: 'ส่วนตัว' },
                { value: 'workspace', label: 'แชร์ใน workspace', disabled: !workspace },
              ]}
            />
          )}
          <div className="card-grid">
            {rows.map((m) => (
              <article
                className={m.owner_id === data.user.id ? 'memory-card row-hit-host' : 'memory-card'}
                key={m.id}
              >
                <h2>{m.title}</h2>
                <p>{m.body}</p>
                <footer>
                  <span className="meta">
                    <span>{kindLabel(m.kind)}</span>
                    <span>{ORIGINS[m.origin ?? ''] ?? 'พิมพ์เอง'}</span>
                    <span>{lifetime(m)}</span>
                    <Visibility shared={m.visibility === 'workspace'} />
                  </span>
                  {m.owner_id === data.user.id && (
                    <div className="inline-actions">
                      <button
                        className="row-hit"
                        aria-label={'แก้ไข ' + m.title}
                        onClick={() => {
                          setChangeLifetime(false);
                          setEditing(m);
                        }}
                      >
                        <Edit3 size={16} />
                      </button>
                      <button aria-label={'ลบ ' + m.title} onClick={() => setDeleting(m)}>
                        <Trash2 size={16} />
                      </button>
                    </div>
                  )}
                </footer>
              </article>
            ))}
          </div>
          {!rows.length && (
            <Empty
              art="idea"
              title={filter === 'private' ? 'ยังไม่มีความจำส่วนตัว' : 'ยังไม่มีความจำที่แชร์'}
              detail="เริ่มจากความชอบที่ใช้ต่อได้ เช่น รูปแบบคำตอบหรือโครงสร้างเอกสารที่ต้องการ"
            />
          )}
        </>
      )}
      {editing && (
        <Modal title={editing === 'new' ? 'เพิ่มความจำ' : 'แก้ไขความจำ'} onClose={() => setEditing(null)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              try {
                await host.call('memory.save', {
                  tenant,
                  id: editing === 'new' ? undefined : editing.id,
                  workspace: filter === 'workspace' ? workspace?.id : null,
                  visibility: filter,
                  title: f.get('title'),
                  body: f.get('body'),
                  kind: f.get('kind'),
                  ...(editing === 'new' || changeLifetime ? { ttlDays: Number(f.get('ttlDays') || 0) } : {}),
                });
                await refresh();
                setEditing(null);
              } catch (err) {
                fail(err);
              }
            }}
          >
            <p className="muted">
              ไม่เก็บรหัสผ่าน API key หรือสถานะงานชั่วคราว การกดบันทึกคือการยืนยันให้ใช้ความจำนี้ในงานถัดไป
            </p>
            <p className="muted">
              ควรบันทึกข้อเท็จจริงที่ไม่ค่อยเปลี่ยน เช่น รูปแบบคำตอบที่ชอบ ข้อตกลงของงาน หรือสิ่งที่เคยแก้ให้
              ไม่ต้องบันทึกความคืบหน้างานหรือเลขงาน ขั้นตอนการทำงานควรเป็น Skill
            </p>
            <label>
              ชื่อความจำ
              <input
                name="title"
                defaultValue={editing === 'new' ? '' : editing.title}
                placeholder="เช่น รูปแบบคำตอบที่ชอบ หรือชื่อฝ่ายของฉัน"
                required
                maxLength={120}
                autoFocus
              />
            </label>
            <label>
              สิ่งที่ต้องการจำ
              <textarea
                name="body"
                defaultValue={editing === 'new' ? '' : editing.body}
                placeholder="เช่น ตอบเป็นข้อ ๆ ขึ้นต้นด้วยข้อสรุป และแยกข้อเท็จจริงกับข้อเสนอแนะ"
                required
                maxLength={4000}
                rows={6}
              />
            </label>
            {editing !== 'new' && (
              <>
                <p className="small muted">{lifetime(editing)} แก้ข้อความแล้ววันหมดอายุยังเท่าเดิม</p>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={changeLifetime}
                    onChange={(e) => setChangeLifetime(e.target.checked)}
                  />
                  เปลี่ยนอายุความจำ
                </label>
              </>
            )}
            <div className="form-grid">
              <label>
                ประเภท
                <select name="kind" defaultValue={editing === 'new' ? 'preference' : editing.kind}>
                  {MEMORY_KINDS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {(editing === 'new' || changeLifetime) && (
                <label>
                  อายุความจำ (วัน; 0 = ไม่หมดอายุ)
                  <input
                    name="ttlDays"
                    type="number"
                    min={0}
                    max={3650}
                    defaultValue={editing === 'new' ? 0 : daysLeft(editing.expires_at)}
                  />
                  <small className="muted">เริ่มนับอายุใหม่จากวันที่บันทึก</small>
                </label>
              )}
            </div>
            <Visibility shared={filter === 'workspace'} />
            <footer>
              <button type="button" onClick={() => setEditing(null)}>
                ยกเลิก
              </button>
              <button className="primary">ยืนยันและบันทึก</button>
            </footer>
          </form>
        </Modal>
      )}
      {deleting && (
        <Modal title="ลบความจำ" onClose={() => setDeleting(null)}>
          <p>หยุดใช้ “{deleting.title}” ในงานถัดไป ข้อความในบทสนทนาเดิมจะยังอยู่</p>
          <footer>
            <button onClick={() => setDeleting(null)}>ยกเลิก</button>
            <button
              className="danger"
              onClick={() =>
                void host
                  .call('memory.delete', { tenant, id: deleting.id })
                  .then(refresh)
                  .then(() => setDeleting(null))
                  .catch(fail)
              }
            >
              ลบความจำ
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
