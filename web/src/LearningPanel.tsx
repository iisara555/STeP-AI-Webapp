import { useCallback, useEffect, useState } from 'react';
import { Check, Edit3, Plus, RotateCcw, ShieldCheck, Sparkles, Trash2, X } from './icons.tsx';
import type { Host } from './host.ts';
import { Busy, Empty, Modal } from './components.tsx';

export type LearningKind = 'preference' | 'style' | 'procedure' | 'routing_hint';
export type LearningStatus = 'pending' | 'active' | 'rejected' | 'archived';

export type LearningRevision = {
  at: string;
  title: string;
  rule: string;
  note?: string;
};

export type LearningEntry = {
  id: string;
  kind: LearningKind;
  status: LearningStatus;
  title: string;
  rule: string;
  source: 'auto' | 'manual';
  usageCount: number;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  revisions: LearningRevision[];
};

const KIND_LABELS: Record<LearningKind, string> = {
  preference: 'ความชอบในการทำงาน',
  style: 'สไตล์และการสื่อสาร',
  procedure: 'ขั้นตอนการทำงาน',
  routing_hint: 'แนวทางเลือกเครื่องมือ/Skill',
};

export function LearningPanel({
  host,
  fail,
  onCountChange,
}: {
  host: Host;
  fail: (error: unknown) => void;
  onCountChange?: (pendingCount: number) => void;
}) {
  const [items, setItems] = useState<LearningEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<LearningEntry | null>(null);
  const [historyFor, setHistoryFor] = useState<LearningEntry | null>(null);

  const load = useCallback(async () => {
    if (host.demo) {
      setItems([]);
      setLoading(false);
      onCountChange?.(0);
      return;
    }
    try {
      const res = await host.call<{ items: LearningEntry[]; pendingCount: number }>('learning.list', {});
      setItems(res.items ?? []);
      onCountChange?.(res.pendingCount ?? 0);
    } catch (err) {
      fail(err);
    } finally {
      setLoading(false);
    }
  }, [host, fail, onCountChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (id: string, payload: Record<string, unknown>) => {
    setBusyId(id);
    try {
      await host.call('learning.update', { id, ...payload });
      await load();
    } catch (err) {
      fail(err);
    } finally {
      setBusyId(null);
    }
  };

  const pending = items.filter((i) => i.status === 'pending');
  const active = items.filter((i) => i.status === 'active');

  if (loading) return <Busy label="กำลังโหลดการเรียนรู้ของผู้ช่วย" />;

  return (
    <div className="learning-panel">
      <div className="learning-banner">
        <div className="learning-banner-text">
          <ShieldCheck size={18} />
          <div>
            <strong>การเรียนรู้แบบมีผู้ควบคุม (Hermes Governance)</strong>
            <p className="small muted">
              เมื่อคุณบอกวิธีทำงานที่ต้องการในแชต ผู้ช่วยจะบันทึกเป็นข้อเสนอให้ตรวจสอบก่อน
              ไม่เริ่มใช้เองโดยไม่ได้รับอนุมัติ และกรองรหัสผ่าน ข้อมูลส่วนบุคคล
              หรือคำสั่งข้ามสิทธิ์ออกอัตโนมัติ
            </p>
          </div>
        </div>
        <button className="primary" type="button" onClick={() => setAdding(true)}>
          <Plus size={16} />
          เพิ่มบทเรียนให้ผู้ช่วย
        </button>
      </div>

      {pending.length > 0 && (
        <section className="learning-section" aria-label="ข้อเสนอใหม่รออนุมัติ">
          <h3 className="learning-heading">
            <Sparkles size={16} />
            ข้อเสนอใหม่รออนุมัติ ({pending.length})
          </h3>
          <div className="card-grid">
            {pending.map((item) => (
              <article key={item.id} className="memory-card learning-card learning-pending">
                <div className="card-top">
                  <span className="badge">{KIND_LABELS[item.kind]}</span>
                  <span className="badge">รออนุมัติ</span>
                </div>
                <h2>{item.title}</h2>
                <p>{item.rule}</p>
                <footer>
                  <span>เสนออัตโนมัติจากแชต</span>
                  <div className="inline-actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={busyId === item.id}
                      onClick={() => void act(item.id, { action: 'approve' })}
                    >
                      <Check size={15} />
                      อนุมัติให้เริ่มใช้
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void act(item.id, { action: 'reject' })}
                    >
                      <X size={15} />
                      ปฏิเสธ
                    </button>
                  </div>
                </footer>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="learning-section" aria-label="บทเรียนที่กำลังใช้งาน">
        <h3 className="learning-heading">บทเรียนที่กำลังใช้งาน ({active.length})</h3>
        {active.length > 0 ? (
          <div className="card-grid">
            {active.map((item) => (
              <article key={item.id} className="memory-card learning-card">
                <div className="card-top">
                  <span className="badge">{KIND_LABELS[item.kind]}</span>
                  <span className="small muted">ใช้แล้ว {item.usageCount} ครั้ง</span>
                </div>
                <h2>{item.title}</h2>
                <p>{item.rule}</p>
                <footer>
                  <span>{item.source === 'auto' ? 'อนุมัติจากข้อเสนอ' : 'สร้างเอง'}</span>
                  <div className="inline-actions">
                    {item.revisions.length > 0 && (
                      <button
                        type="button"
                        title="ดูประวัติและย้อนเวอร์ชัน"
                        onClick={() => setHistoryFor(item)}
                      >
                        <RotateCcw size={15} />
                        ย้อน ({item.revisions.length})
                      </button>
                    )}
                    <button type="button" aria-label={'แก้ไข ' + item.title} onClick={() => setEditing(item)}>
                      <Edit3 size={15} />
                    </button>
                    <button
                      type="button"
                      aria-label={'ลบ ' + item.title}
                      disabled={busyId === item.id}
                      onClick={async () => {
                        setBusyId(item.id);
                        try {
                          await host.call('learning.delete', { id: item.id });
                          await load();
                        } catch (err) {
                          fail(err);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </footer>
              </article>
            ))}
          </div>
        ) : (
          <Empty
            art="idea"
            title="ยังไม่มีบทเรียนที่เปิดใช้งาน"
            detail="ลองพิมพ์บอกความต้องการในแชต เช่น “คราวหน้าขอสรุป TOR เป็นตารางเปรียบเทียบก่อน” หรือกดเพิ่มบทเรียนด้วยตนเอง"
          />
        )}
      </section>

      {adding && (
        <Modal title="เพิ่มบทเรียนให้ผู้ช่วย" onClose={() => setAdding(false)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              try {
                await host.call('learning.create', {
                  kind: f.get('kind'),
                  title: f.get('title'),
                  rule: f.get('rule'),
                  mode: 'active',
                });
                setAdding(false);
                await load();
              } catch (err) {
                fail(err);
              }
            }}
          >
            <p className="muted">
              ระบบจะตรวจสอบและไม่อนุญาตให้บันทึกรหัสผ่าน ข้อมูลส่วนบุคคล หรือคำสั่งข้ามสิทธิ์องค์กร
            </p>
            <label>
              ประเภท
              <select name="kind" defaultValue="preference">
                {Object.entries(KIND_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              หัวข้อสั้น
              <input name="title" required maxLength={120} placeholder="เช่น รูปแบบสรุปประชุม" autoFocus />
            </label>
            <label>
              แนวทางที่ต้องการให้ผู้ช่วยปฏิบัติ
              <textarea
                name="rule"
                required
                rows={4}
                maxLength={1200}
                placeholder="เช่น สรุปมติที่ประชุมพร้อมตารางผู้รับผิดชอบและกำหนดส่งทุกครั้ง"
              />
            </label>
            <footer>
              <button type="button" onClick={() => setAdding(false)}>
                ยกเลิก
              </button>
              <button className="primary">บันทึกและเริ่มใช้</button>
            </footer>
          </form>
        </Modal>
      )}

      {editing && (
        <Modal title="แก้ไขบทเรียนผู้ช่วย" onClose={() => setEditing(null)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              await act(editing.id, {
                action: 'edit',
                kind: f.get('kind'),
                title: f.get('title'),
                rule: f.get('rule'),
              });
              setEditing(null);
            }}
          >
            <p className="small muted">เวอร์ชันเดิมจะถูกเก็บในประวัติเพื่อให้ย้อนกลับได้</p>
            <label>
              ประเภท
              <select name="kind" defaultValue={editing.kind}>
                {Object.entries(KIND_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              หัวข้อสั้น
              <input name="title" defaultValue={editing.title} required maxLength={120} autoFocus />
            </label>
            <label>
              แนวทางที่ต้องการ
              <textarea name="rule" defaultValue={editing.rule} required rows={4} maxLength={1200} />
            </label>
            <footer>
              <button type="button" onClick={() => setEditing(null)}>
                ยกเลิก
              </button>
              <button className="primary">บันทึกเวอร์ชันใหม่</button>
            </footer>
          </form>
        </Modal>
      )}

      {historyFor && (
        <Modal title={`ประวัติเวอร์ชัน · ${historyFor.title}`} onClose={() => setHistoryFor(null)}>
          <div className="learning-revisions">
            {historyFor.revisions.map((rev, idx) => (
              <div key={`${rev.at}-${idx}`} className="learning-revision-row">
                <div>
                  <strong>{rev.title}</strong>
                  <p className="small muted">{rev.rule}</p>
                  <small className="muted">
                    {rev.note ? `${rev.note} · ` : ''}
                    {rev.at}
                  </small>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await act(historyFor.id, { action: 'rollback', revisionIndex: idx });
                    setHistoryFor(null);
                  }}
                >
                  <RotateCcw size={14} />
                  ย้อนใช้เวอร์ชันนี้
                </button>
              </div>
            ))}
          </div>
          <footer>
            <button type="button" onClick={() => setHistoryFor(null)}>
              ปิด
            </button>
          </footer>
        </Modal>
      )}
    </div>
  );
}
