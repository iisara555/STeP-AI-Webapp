import { useEffect, useRef, useState } from 'react';
import { History, Pencil, Plus, RotateCcw, Search, Sparkles } from './icons.tsx';
import type { ViewProps } from './App.tsx';
import { ErrorNotice, Modal, Segmented, Meta, Swap, Skeleton } from './components.tsx';
import { ChatAnswer } from './ChatAnswer.tsx';
import { extractText } from './extract.ts';
import { SkillReviewNotes, type SkillReview } from './StaffSkills.tsx';

type AdminSkillSummary = {
  id: string;
  skill_key: string;
  title: string;
  description: string;
  metadata: Record<string, unknown>;
  source_version: string;
  managedOnWeb: boolean;
  withdrawn: boolean;
  updatedBy?: string;
  updatedAt?: string;
};

type AdminSkillSource = {
  key: string;
  title: string;
  description: string;
  instructions: string;
  owner: string;
  teams: string[];
  triggers: string[];
  managedOnWeb: boolean;
  withdrawn: boolean;
};

/** A Skill an employee offers to the organization, as they saw it when they sent it. */
type SkillProposal = {
  id: string;
  key: string;
  title: string;
  description: string;
  instructions: string;
  name: string;
  team: string;
  email: string;
  createdAt: string;
  review: SkillReview;
};

type SkillPublishVersion = {
  version: number;
  publishedAt: string;
  by: string;
  note: string;
  skillCount: number;
};

type SaveResult = { saved: true; version: number } | { saved: false; privacy: string[] };

const PRIVACY_LABEL: Record<string, string> = {
  'thai-phone': 'เบอร์โทร',
  email: 'อีเมล',
  'thai-titled-name': 'ชื่อบุคคล',
  'person-name': 'ชื่อบุคคล',
  'id-13-digit': 'เลข 13 หลัก',
  'bank-account': 'เลขบัญชี',
  'address-line': 'ที่อยู่',
  'date-of-birth': 'วันเกิด',
  'line-id': 'LINE ID',
  passport: 'เลขหนังสือเดินทาง',
  'driving-license': 'เลขใบขับขี่',
  'credit-card': 'เลขบัตร',
  credential: 'รหัสผ่านหรือคีย์',
};

const thaiDate = (iso: string) =>
  new Date(iso).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });

const splitList = (raw: string) =>
  raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * Administrator publishing UI for organization Skills: create new Skills, update existing Harness Skills
 * as versioned web overlays, withdraw Skills from staff, and roll back instantaneously without redeploying.
 */
export function AdminSkillsSection({
  host,
  fail,
  onPendingCountChange,
}: {
  host: ViewProps['host'];
  fail: ViewProps['fail'];
  onPendingCountChange?: (count: number) => void;
}) {
  const [skills, setSkills] = useState<AdminSkillSummary[]>([]);
  const [currentVersion, setCurrentVersion] = useState<number | undefined>();
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [note, setNote] = useState('');
  const [opening, setOpening] = useState(false);
  const [editing, setEditing] = useState<AdminSkillSource | 'new' | null>(null);
  const [proposals, setProposals] = useState<SkillProposal[]>([]);
  const [reviewing, setReviewing] = useState<SkillProposal | null>(null);
  const [history, setHistory] = useState<{ current?: number; versions: SkillPublishVersion[] } | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void host
      .call<{ currentVersion?: number; skills: AdminSkillSummary[]; canManage: boolean }>('adminSkills.list')
      .then((res) => {
        if (!active) return;
        setSkills(res.skills ?? []);
        setCurrentVersion(res.currentVersion);
        setCanManage(Boolean(res.canManage));
        if (res.canManage)
          return host.call<{ items: SkillProposal[] }>('adminSkills.proposals').then(({ items }) => {
            if (active) {
              setProposals(items);
              onPendingCountChange?.(items.length);
            }
          });
      })
      .catch((err) => {
        if (active) fail(err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [host, fail, reload]);

  const openEditor = async (key: string) => {
    setOpening(true);
    try {
      setEditing(await host.call<AdminSkillSource>('adminSkills.source', { key }));
    } catch (err) {
      fail(err);
    } finally {
      setOpening(false);
    }
  };

  const openHistory = async () => {
    try {
      setHistory(await host.call('adminSkills.history'));
    } catch (err) {
      fail(err);
    }
  };

  const published = (message: string) => {
    setEditing(null);
    setReviewing(null);
    setHistory(null);
    setNote(message);
    setReload((n) => n + 1);
  };

  const term = query.trim().toLowerCase();
  const visible = skills.filter(
    (s) =>
      !term ||
      s.title.toLowerCase().includes(term) ||
      s.skill_key.toLowerCase().includes(term) ||
      s.description.toLowerCase().includes(term),
  );

  return (
    <>
      <div className="settings-card">
        <h3>Skill องค์กร (เผยแพร่จากเว็บ)</h3>
        <p className="muted">
          ออก Skill ใหม่หรืออัปเดต Skill ที่มีอยู่ให้พนักงานใช้งานได้ทันทีโดยไม่ต้อง deploy
          หรือรีสตาร์ตเซิร์ฟเวอร์ ทุกรุ่นถูกเก็บเป็นประวัติและย้อนกลับได้
        </p>
        {loading ? (
          <Skeleton label="กำลังโหลดรายการ Skill" />
        ) : (
          <>
            <p className="small muted">
              {currentVersion
                ? `รุ่นเผยแพร่จากเว็บ v${currentVersion} เปิดใช้งาน ${skills.filter((s) => !s.withdrawn).length} Skill`
                : `ยังไม่มีการแก้ไขจากเว็บ แสดง ${skills.length} Skill จากชุดระบบ`}
            </p>
            {canManage && (
              <div className="inline-actions">
                <button disabled={opening} onClick={() => setEditing('new')}>
                  <Plus size={15} />
                  ออก Skill ใหม่
                </button>
                {currentVersion && (
                  <button className="quiet" disabled={opening} onClick={() => void openHistory()}>
                    <History size={15} />
                    ประวัติรุ่น
                  </button>
                )}
              </div>
            )}
            {note && (
              <p className="small" role="status">
                {note}
              </p>
            )}
          </>
        )}
      </div>

      {proposals.length > 0 && (
        <section className="settings-card" aria-label="Skill ที่พนักงานเสนอ">
          <h3>Skill ที่พนักงานเสนอ ({proposals.length})</h3>
          {proposals.map((proposal) => (
            <div key={proposal.id} className="knowledge-history-row">
              <div>
                <strong>{proposal.title}</strong>
                <p className="small muted">
                  <Meta
                    items={[proposal.name || proposal.email, proposal.team, thaiDate(proposal.createdAt)]}
                  />
                </p>
              </div>
              <button aria-label={`ตรวจ ${proposal.title}`} onClick={() => setReviewing(proposal)}>
                ตรวจ
              </button>
            </div>
          ))}
        </section>
      )}

      {!loading && (
        <div className="settings-card">
          <h3>Skill ทั้งหมด ({visible.length})</h3>
          <label className="search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              aria-label="ค้นหา Skill หรือรหัส"
              placeholder="ค้นหา Skill หรือรหัส…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="document-list">
            {visible.map((skill) => (
              <article key={skill.skill_key} className="document-row">
                <div className="document-icon">
                  <Sparkles size={20} aria-hidden="true" />
                </div>
                <div className="document-info">
                  <h2>{skill.title}</h2>
                  {skill.description && <p className="small muted">{skill.description}</p>}
                  <p>
                    <span>
                      <code>/{skill.skill_key}</code>
                    </span>
                    <span>
                      {skill.withdrawn
                        ? 'เลิกใช้แล้ว'
                        : skill.managedOnWeb
                          ? skill.source_version
                          : 'ชุดระบบ'}
                    </span>
                  </p>
                </div>
                {canManage && (
                  <div className="inline-actions">
                    <button
                      className="quiet"
                      disabled={opening}
                      aria-label={`แก้ไข ${skill.title}`}
                      onClick={() => void openEditor(skill.skill_key)}
                    >
                      <Pencil size={15} />
                      {skill.withdrawn ? 'เปิดใช้ใหม่' : 'แก้ไข'}
                    </button>
                  </div>
                )}
              </article>
            ))}
            {!visible.length && <p className="muted">ไม่พบ Skill ที่ตรงกับคำค้น</p>}
          </div>
        </div>
      )}

      {editing && (
        <SkillEditorModal
          host={host}
          fail={fail}
          source={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onPublished={published}
        />
      )}

      {reviewing && (
        <SkillEditorModal
          host={host}
          fail={fail}
          source={null}
          proposal={reviewing}
          onClose={() => setReviewing(null)}
          onPublished={published}
        />
      )}

      {history && (
        <Modal title="ประวัติรุ่น Skill องค์กร" onClose={() => setHistory(null)}>
          <div className="knowledge-history">
            {history.versions.map((v) => (
              <div key={v.version} className="knowledge-history-row">
                <div>
                  <strong>
                    รุ่น {v.version} {history.current === v.version ? '(ใช้งานอยู่)' : ''}
                  </strong>
                  <p className="small muted">
                    <Meta
                      items={[
                        thaiDate(v.publishedAt),
                        v.by,
                        `${v.note || 'เผยแพร่'} (${v.skillCount} Skill ที่แก้จากเว็บ)`,
                      ]}
                    />
                  </p>
                </div>
                {history.current !== v.version && (
                  <button
                    className="quiet"
                    onClick={() => {
                      void host
                        .call<{ version: number }>('adminSkills.restore', { version: v.version })
                        .then((res) =>
                          published(`ย้อนกลับไปใช้รุ่น ${v.version} แล้ว (เผยแพร่เป็นรุ่น ${res.version})`),
                        )
                        .catch(fail);
                    }}
                  >
                    <RotateCcw size={14} />
                    ย้อนใช้รุ่นนี้
                  </button>
                )}
              </div>
            ))}
            {!history.versions.length && <p className="muted">ยังไม่มีประวัติรุ่น</p>}
          </div>
          <footer>
            <button onClick={() => setHistory(null)}>ปิด</button>
          </footer>
        </Modal>
      )}
    </>
  );
}

function SkillEditorModal({
  host,
  fail,
  source,
  proposal,
  onClose,
  onPublished,
}: {
  host: ViewProps['host'];
  fail: ViewProps['fail'];
  source: AdminSkillSource | null;
  /** The employee's proposal a new Skill starts from; publishing or declining it answers them. */
  proposal?: SkillProposal;
  onClose: () => void;
  onPublished: (note: string) => void;
}) {
  const start = source ?? proposal;
  const [key, setKey] = useState(start?.key ?? '');
  const [title, setTitle] = useState(start?.title ?? '');
  const [description, setDescription] = useState(start?.description ?? '');
  const [owner, setOwner] = useState(source?.owner ?? 'common');
  const [teams, setTeams] = useState((source?.teams ?? []).join(', '));
  const [triggers, setTriggers] = useState((source?.triggers ?? []).join(', '));
  const [instructions, setInstructions] = useState(start?.instructions ?? '');
  const [publishNote, setPublishNote] = useState('');
  const [view, setView] = useState<'write' | 'preview'>('write');
  const [busy, setBusy] = useState<'' | 'save' | 'withdraw' | 'import' | 'decline'>('');
  const [privacy, setPrivacy] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  /** Why a proposal is declined, once "ไม่รับ" is pressed. */
  const [reason, setReason] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const picker = useRef<HTMLInputElement>(null);

  const importFile = async (file?: File) => {
    if (!file) return;
    setBusy('import');
    try {
      const text = await extractText(file);
      if (text) {
        setInstructions(text.slice(0, 18_000));
        setPrivacy([]);
        setConfirmed(false);
      }
    } catch (err) {
      fail(err);
    } finally {
      setBusy('');
    }
  };

  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      const res = await host.call<SaveResult>('adminSkills.save', {
        isEdit: Boolean(source),
        key: key.trim().toLowerCase(),
        title: title.trim(),
        description: description.trim(),
        instructions,
        owner: owner.trim().toLowerCase() || 'common',
        teams: splitList(teams),
        triggers: splitList(triggers),
        ...(publishNote.trim() ? { note: publishNote.trim() } : {}),
        ...(confirmed ? { privacyConfirmed: true } : {}),
        ...(proposal ? { proposalId: proposal.id } : {}),
      });
      if (!res.saved) {
        setPrivacy(res.privacy);
        return;
      }
      onPublished(`เผยแพร่ Skill "${title.trim()}" แล้ว (รุ่น v${res.version})`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy('');
    }
  };

  const decline = async () => {
    setBusy('decline');
    setError(null);
    try {
      await host.call('adminSkills.decline', { id: proposal!.id, note: (reason ?? '').trim() });
      onPublished(`ไม่รับ Skill "${proposal!.title}" แล้ว`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy('');
    }
  };

  const withdraw = async () => {
    if (!source) return;
    setBusy('withdraw');
    try {
      const res = await host.call<{ version: number }>('adminSkills.withdraw', { key: source.key });
      onPublished(`เลิกใช้ Skill "${source.title}" แล้ว (รุ่น v${res.version})`);
    } catch (err) {
      fail(err);
    } finally {
      setBusy('');
    }
  };

  const canSave =
    Boolean(key.trim()) &&
    Boolean(title.trim()) &&
    Boolean(instructions.trim()) &&
    (!privacy.length || confirmed);

  return (
    <Modal
      title={
        proposal
          ? `Skill ที่เสนอ: ${proposal.title}`
          : source
            ? `แก้ไข Skill: ${source.title}`
            : 'ออก Skill องค์กรใหม่'
      }
      onClose={onClose}
      className="wide knowledge-editor"
    >
      {proposal && (
        <>
          <p className="small muted">
            <Meta
              items={[
                'เสนอโดย ' + (proposal.name || proposal.email),
                proposal.team,
                proposal.name && proposal.email,
              ]}
            />
          </p>
          <SkillReviewNotes review={proposal.review} />
        </>
      )}
      <div className="knowledge-editor-row">
        <label>
          ชื่อ Skill
          <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          รหัสคำสั่ง (slash key)
          <input
            value={key}
            maxLength={80}
            disabled={Boolean(source)}
            placeholder="เช่น event-checklist"
            onChange={(e) => setKey(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
          />
        </label>
      </div>
      <label>
        คำอธิบายสั้น
        <input
          value={description}
          maxLength={600}
          placeholder="อธิบายว่า Skill นี้ช่วยทำอะไรให้พนักงาน"
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <div className="knowledge-editor-row">
        <label>
          คำกระตุ้น (คั่นด้วย ,)
          <input
            value={triggers}
            placeholder="เช่น เช็กลิสต์จัดงาน, event"
            onChange={(e) => setTriggers(e.target.value)}
          />
        </label>
        <label>
          ทีมเจ้าของ
          <input
            value={owner}
            maxLength={30}
            placeholder="common"
            onChange={(e) => setOwner(e.target.value)}
          />
        </label>
      </div>
      <div className="knowledge-editor-row">
        <label>
          ทีมที่แนะนำ (คั่นด้วย ,)
          <input value={teams} placeholder="เช่น CC, PM" onChange={(e) => setTeams(e.target.value)} />
        </label>
        <label>
          หมายเหตุรุ่นนี้ (ไม่บังคับ)
          <input
            value={publishNote}
            maxLength={200}
            placeholder="เช่น อัปเดตเกณฑ์ปี 2569"
            onChange={(e) => setPublishNote(e.target.value)}
          />
        </label>
      </div>
      <div className="knowledge-editor-head">
        <Segmented
          label="มุมมองคำสั่ง Skill"
          value={view}
          onChange={setView}
          options={[
            { value: 'write', label: 'เขียน' },
            { value: 'preview', label: 'ตัวอย่าง', disabled: !instructions.trim() },
          ]}
        />
        <button className="quiet" disabled={Boolean(busy)} onClick={() => picker.current?.click()}>
          <Swap busy={busy === 'import'} label="นำเข้าจากไฟล์" busyLabel="กำลังอ่านไฟล์…" />
        </button>
        <input
          ref={picker}
          className="visually-hidden"
          type="file"
          accept=".md,.txt,text/markdown,text/plain"
          aria-label="นำเข้าคำสั่ง Skill จากไฟล์"
          onChange={(e) => {
            void importFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      {view === 'write' ? (
        <textarea
          className="knowledge-editor-text"
          aria-label="คำสั่ง Skill (Markdown)"
          maxLength={18_000}
          value={instructions}
          placeholder="เขียนขั้นตอน กติกา และรูปแบบผลลัพธ์ที่ต้องการให้ AI ทำตาม (สูงสุด 18,000 ตัวอักษร)"
          onChange={(e) => {
            setInstructions(e.target.value);
            if (privacy.length) {
              setPrivacy([]);
              setConfirmed(false);
            }
          }}
        />
      ) : (
        <div className="knowledge-editor-preview">
          <ChatAnswer text={instructions} />
        </div>
      )}
      {privacy.length > 0 && (
        <div className="knowledge-privacy" role="alert">
          <p>
            พบข้อมูลที่อาจระบุตัวบุคคลหรือความลับ:{' '}
            {[...new Set(privacy.map((t) => PRIVACY_LABEL[t] ?? t))].join(', ')}
          </p>
          <label className="checkbox-row">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            ตรวจแล้ว เผยแพร่ได้
          </label>
        </div>
      )}
      {reason !== null && (
        <label className="skill-decline">
          เหตุผลถึงผู้เสนอ (ไม่บังคับ)
          <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
      {error != null && <ErrorNotice error={error} onDismiss={() => setError(null)} />}
      <footer>
        {proposal &&
          (reason === null ? (
            <button className="quiet" disabled={Boolean(busy)} onClick={() => setReason('')}>
              ไม่รับ
            </button>
          ) : (
            <button className="danger" disabled={Boolean(busy)} onClick={() => void decline()}>
              <Swap busy={busy === 'decline'} label="ยืนยันไม่รับ" busyLabel="กำลังบันทึก…" />
            </button>
          ))}
        {source &&
          !source.withdrawn &&
          (withdrawing ? (
            <button className="danger" disabled={Boolean(busy)} onClick={() => void withdraw()}>
              <Swap busy={busy === 'withdraw'} label="ยืนยันเลิกใช้" busyLabel="กำลังเลิกใช้…" />
            </button>
          ) : (
            <button className="quiet" disabled={Boolean(busy)} onClick={() => setWithdrawing(true)}>
              เลิกใช้ Skill นี้
            </button>
          ))}
        <button onClick={onClose} disabled={Boolean(busy)}>
          ยกเลิก
        </button>
        <button className="primary" disabled={!canSave || Boolean(busy)} onClick={() => void save()}>
          <Swap busy={busy === 'save'} label="เผยแพร่ทันที" busyLabel="กำลังเผยแพร่…" />
        </button>
      </footer>
    </Modal>
  );
}
