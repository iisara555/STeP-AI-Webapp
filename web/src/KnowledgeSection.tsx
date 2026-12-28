import { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronRight, History, Pencil, Plus, RefreshCw, RotateCcw, Search } from './icons.tsx';
import type { ViewProps } from './App.tsx';
import { Modal, Segmented, Meta, Swap, Skeleton } from './components.tsx';
import { ChatAnswer } from './ChatAnswer.tsx';
import { AdminSkillsSection } from './AdminSkillsSection.tsx';
import { extractText } from './extract.ts';

type KnowledgeStatus = {
  enabled: boolean;
  source: 'bundled' | 'pack';
  packVersion?: string;
  publishedAt?: string;
  lastCheckedAt?: string;
  documentCount: number;
  updated?: boolean;
  /** Knowledge is edited from this page and kept as versions on the server. */
  managedHere?: boolean;
};

type KnowledgeVersion = {
  version: number;
  publishedAt: string;
  by: string;
  note: string;
  documentCount: number;
};
type KnowledgeSource = { id: string; title: string; keywords: string[]; owner: string; content: string };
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

type KnowledgeDocSummary = {
  id: string;
  title: string;
  path: string;
  owner?: string;
  authority?: string;
  summary: string;
  sections: string[];
};

type KnowledgeDocDetail = KnowledgeDocSummary & { content: string };

type KnowledgeOverview = {
  status: KnowledgeStatus;
  documents: KnowledgeDocSummary[];
  canManage: boolean;
};

export function KnowledgeSection({
  host,
  fail,
  pendingSkillProposals = 0,
  onPendingSkillProposals,
}: {
  host: ViewProps['host'];
  fail: ViewProps['fail'];
  pendingSkillProposals?: number;
  onPendingSkillProposals?: (count: number) => void;
}) {
  const [overview, setOverview] = useState<KnowledgeOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'' | 'refresh' | 'reset'>('');
  const [note, setNote] = useState('');
  const [query, setQuery] = useState('');
  const [opening, setOpening] = useState(false);
  const [selected, setSelected] = useState<KnowledgeDocDetail | null>(null);
  const [editing, setEditing] = useState<KnowledgeSource | 'new' | null>(null);
  const [history, setHistory] = useState<{ current?: number; versions: KnowledgeVersion[] } | null>(null);
  const [section, setSection] = useState<'docs' | 'skills'>('docs');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void host
      .call<KnowledgeOverview>('knowledge.list')
      .then((res) => {
        if (active) setOverview(res);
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

  const openEditor = async (id: string) => {
    setOpening(true);
    try {
      setEditing(await host.call<KnowledgeSource>('knowledge.source', { id }));
    } catch (err) {
      fail(err);
    } finally {
      setOpening(false);
    }
  };

  const openHistory = async () => {
    try {
      setHistory(await host.call('knowledge.history'));
    } catch (err) {
      fail(err);
    }
  };

  const published = (text: string) => {
    setEditing(null);
    setHistory(null);
    setNote(text);
    setReload((n) => n + 1);
  };

  const refreshPack = async () => {
    setBusy('refresh');
    setNote('');
    try {
      const next = await host.call<{ status: KnowledgeStatus; documents: KnowledgeDocSummary[] }>(
        'knowledge.refresh',
      );
      setOverview((prev) => ({
        status: next.status,
        documents: next.documents,
        canManage: prev?.canManage ?? true,
      }));
      setNote(
        next.status.updated ? 'อัปเดตคลังความรู้เป็นรุ่นล่าสุดแล้ว' : 'คลังความรู้เป็นรุ่นล่าสุดอยู่แล้ว',
      );
    } catch (err) {
      fail(err);
    } finally {
      setBusy('');
    }
  };

  const resetPack = async () => {
    setBusy('reset');
    setNote('');
    try {
      const next = await host.call<{ status: KnowledgeStatus; documents: KnowledgeDocSummary[] }>(
        'knowledge.reset',
      );
      setOverview((prev) => ({
        status: next.status,
        documents: next.documents,
        canManage: prev?.canManage ?? true,
      }));
      setNote('กลับไปใช้คลังความรู้ชุดติดมากับแอปแล้ว');
    } catch (err) {
      fail(err);
    } finally {
      setBusy('');
    }
  };

  const openDocument = async (id: string) => {
    setOpening(true);
    try {
      const res = await host.call<{ document: KnowledgeDocDetail }>('knowledge.read', { id });
      setSelected(res.document);
    } catch (err) {
      fail(err);
    } finally {
      setOpening(false);
    }
  };

  const status = overview?.status;
  const term = query.trim().toLowerCase();
  const docs = (overview?.documents ?? []).filter(
    (d) =>
      !term ||
      d.title.toLowerCase().includes(term) ||
      d.summary.toLowerCase().includes(term) ||
      (d.owner ?? '').toLowerCase().includes(term) ||
      d.id.toLowerCase().includes(term),
  );

  return (
    <>
      <h2 className="sr-only">คลังความรู้องค์กร STeP</h2>
      {overview?.canManage && (
        <div style={{ marginBottom: 'var(--space-3)' }}>
          <Segmented
            label="หมวดการจัดการองค์กร"
            value={section}
            onChange={setSection}
            options={[
              { value: 'docs', label: 'เอกสารความรู้องค์กร' },
              {
                value: 'skills',
                label: (
                  <>
                    Skill องค์กร
                    {pendingSkillProposals > 0 && (
                      <span
                        className="pending-count-badge"
                        aria-label={`รอตรวจ ${pendingSkillProposals} รายการ`}
                      >
                        {pendingSkillProposals > 99 ? '99+' : pendingSkillProposals}
                      </span>
                    )}
                  </>
                ),
              },
            ]}
          />
        </div>
      )}
      {overview?.canManage && section === 'skills' ? (
        <AdminSkillsSection host={host} fail={fail} onPendingCountChange={onPendingSkillProposals} />
      ) : (
        <>
          <div className="settings-card">
            <h3>คลังความรู้องค์กร STeP</h3>
            {!status?.managedHere && (
              <p className="muted">
                อัปเดตเอกสารระเบียบและคู่มือ STeP ล่าสุดได้ทันทีโดยไม่ต้องรออัปเดตแอปทั้งชุด ทุกไฟล์ตรวจรหัส
                SHA-256 ก่อนใช้งาน
              </p>
            )}
            {loading ? (
              <Skeleton label="กำลังโหลดคลังความรู้องค์กร" lines={4} />
            ) : status ? (
              <>
                <p className="small muted">
                  {status.managedHere
                    ? `แก้จากเว็บ รุ่น ${(status.packVersion || '').replace(/^org-/, '')} มี ${status.documentCount} ฉบับ${status.publishedAt ? ' เผยแพร่ ' + thaiDate(status.publishedAt) : ''}`
                    : status.source === 'pack'
                      ? `ชุดอัปเดตล่าสุดรุ่น ${status.packVersion || ''} (${status.documentCount} ฉบับ เผยแพร่ ${status.publishedAt || ''})`
                      : `ชุดติดมากับแอป (${status.documentCount} ฉบับ)`}
                  {!status.managedHere && status.lastCheckedAt
                    ? ` ตรวจล่าสุด ${new Date(status.lastCheckedAt).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })}`
                    : ''}
                </p>
                {overview?.canManage && (
                  <div className="inline-actions">
                    <button disabled={Boolean(busy)} onClick={() => setEditing('new')}>
                      <Plus size={15} />
                      เพิ่มเอกสาร
                    </button>
                    {status.managedHere ? (
                      <button className="quiet" disabled={Boolean(busy)} onClick={() => void openHistory()}>
                        <History size={15} />
                        ประวัติรุ่น
                      </button>
                    ) : (
                      <>
                        <button className="quiet" disabled={Boolean(busy)} onClick={() => void refreshPack()}>
                          <Swap
                            busy={busy === 'refresh'}
                            label={
                              <>
                                <RefreshCw size={15} />
                                ตรวจอัปเดตคลังความรู้
                              </>
                            }
                            busyLabel="กำลังอัปเดตคลังความรู้…"
                          />
                        </button>
                        {status.source === 'pack' && (
                          <button className="quiet" disabled={Boolean(busy)} onClick={() => void resetPack()}>
                            <Swap
                              busy={busy === 'reset'}
                              label={
                                <>
                                  <RotateCcw size={15} />
                                  กลับไปใช้ชุดติดมากับแอป
                                </>
                              }
                              busyLabel="กำลังย้อนกลับ…"
                            />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
                {note && (
                  <p className="small muted" role="status">
                    {note}
                  </p>
                )}
              </>
            ) : null}
          </div>

          {overview && (
            <div className="settings-card">
              <h3>เอกสารองค์กรที่ลงทะเบียน ({docs.length})</h3>
              <label className="search">
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="ค้นหาเอกสารในคลังความรู้"
                  placeholder="ค้นหาชื่อเอกสาร ทีม หรือเรื่อง เช่น วันลา เบิกจ่าย สวัสดิการ"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <div className="document-list">
                {docs.map((doc) => (
                  <article key={doc.id} className="document-row row-hit-host">
                    <div className="document-icon">
                      <BookOpen size={22} />
                    </div>
                    <div className="document-info">
                      <h2>{doc.title}</h2>
                      {doc.summary && <p className="small muted">{doc.summary}</p>}
                      <p>
                        {doc.owner && <span>ทีม {doc.owner.toUpperCase()}</span>}
                        {doc.sections.length > 0 && <span>{doc.sections.length} หัวข้อ</span>}
                      </p>
                    </div>
                    <div className="inline-actions">
                      {overview.canManage && doc.path.startsWith('docs/knowledge/') && (
                        <button
                          className="quiet"
                          disabled={opening}
                          aria-label={`แก้ไข ${doc.title}`}
                          onClick={() => void openEditor(doc.id)}
                        >
                          <Pencil size={15} />
                          แก้ไข
                        </button>
                      )}
                      <button
                        className="icon-button row-hit"
                        disabled={opening}
                        aria-label={'เปิดอ่าน ' + doc.title}
                        title="เปิดอ่าน"
                        onClick={() => void openDocument(doc.id)}
                      >
                        <ChevronRight size={17} />
                      </button>
                    </div>
                  </article>
                ))}
                {!docs.length && <p className="muted">ไม่พบเอกสารที่ตรงกับคำค้น</p>}
              </div>
            </div>
          )}

          {selected && (
            <Modal title={selected.title} onClose={() => setSelected(null)}>
              <div className="knowledge-doc-body">
                {selected.owner && (
                  <p className="small muted">
                    <Meta
                      items={[`รหัสเอกสาร: ${selected.id}`, `เจ้าของเรื่อง: ${selected.owner.toUpperCase()}`]}
                    />
                  </p>
                )}
                <ChatAnswer text={selected.content} />
              </div>
              <footer>
                <button onClick={() => setSelected(null)}>ปิด</button>
              </footer>
            </Modal>
          )}

          {editing && (
            <KnowledgeEditor
              host={host}
              fail={fail}
              source={editing === 'new' ? null : editing}
              owners={[
                ...new Set((overview?.documents ?? []).map((d) => d.owner).filter((o): o is string => !!o)),
              ].sort()}
              onClose={() => setEditing(null)}
              onPublished={published}
            />
          )}

          {history && (
            <KnowledgeHistory
              host={host}
              fail={fail}
              history={history}
              onClose={() => setHistory(null)}
              onRestored={published}
            />
          )}
        </>
      )}
    </>
  );
}

function KnowledgeEditor({
  host,
  fail,
  source,
  owners,
  onClose,
  onPublished,
}: {
  host: ViewProps['host'];
  fail: ViewProps['fail'];
  source: KnowledgeSource | null;
  owners: string[];
  onClose: () => void;
  onPublished: (note: string) => void;
}) {
  const [title, setTitle] = useState(source?.title ?? '');
  const [keywords, setKeywords] = useState((source?.keywords ?? []).join(', '));
  const [owner, setOwner] = useState(source?.owner ?? '');
  const [content, setContent] = useState(source?.content ?? '');
  const [view, setView] = useState<'write' | 'preview'>('write');
  const [privacy, setPrivacy] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<'' | 'save' | 'withdraw' | 'import'>('');
  const [withdrawing, setWithdrawing] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const ready = title.trim() && content.trim() && (!privacy.length || confirmed);

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy('import');
    try {
      const text = await extractText(file);
      if (!text.trim()) throw new Error('DOCUMENT_EMPTY');
      setContent(text.trim());
      if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, ''));
      setPrivacy([]);
      setConfirmed(false);
    } catch (err) {
      fail(err);
    } finally {
      setBusy('');
    }
  };

  const save = async () => {
    setBusy('save');
    try {
      const result = await host.call<SaveResult>('knowledge.save', {
        id: source?.id,
        title,
        keywords: keywords
          .split(/[,\n]/)
          .map((k) => k.trim())
          .filter(Boolean),
        owner,
        content,
        privacyConfirmed: confirmed,
      });
      if (!result.saved) {
        setPrivacy(result.privacy);
        setConfirmed(false);
        return;
      }
      onPublished(`เผยแพร่รุ่น ${result.version} แล้ว ใช้ได้ทันที`);
    } catch (err) {
      fail(err);
    } finally {
      setBusy('');
    }
  };

  const withdraw = async () => {
    if (!source) return;
    setBusy('withdraw');
    try {
      const result = await host.call<{ version: number }>('knowledge.withdraw', { id: source.id });
      onPublished(`เลิกใช้เอกสารแล้ว (รุ่น ${result.version})`);
    } catch (err) {
      fail(err);
    } finally {
      setBusy('');
    }
  };

  return (
    <Modal title={source ? 'แก้ไขเอกสาร' : 'เพิ่มเอกสาร'} onClose={onClose} className="wide knowledge-editor">
      <label>
        ชื่อเอกสาร
        <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="knowledge-editor-row">
        <label>
          คำค้น
          <input
            value={keywords}
            placeholder="คั่นด้วย , เช่น วันลา, ลาป่วย"
            onChange={(e) => setKeywords(e.target.value)}
          />
        </label>
        <label>
          ทีม
          <select value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">ไม่ระบุ</option>
            {[...new Set([...owners, ...(owner ? [owner] : [])])].map((o) => (
              <option key={o} value={o}>
                {o.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="knowledge-editor-head">
        <Segmented
          label="มุมมองเนื้อหา"
          value={view}
          onChange={setView}
          options={[
            { value: 'write', label: 'เขียน' },
            { value: 'preview', label: 'ตัวอย่าง', disabled: !content.trim() },
          ]}
        />
        <button className="quiet" disabled={Boolean(busy)} onClick={() => picker.current?.click()}>
          <Swap busy={busy === 'import'} label="นำเข้าจากไฟล์" busyLabel="กำลังอ่านไฟล์…" />
        </button>
        <input
          ref={picker}
          className="visually-hidden"
          type="file"
          accept=".md,.txt,.pdf,.docx,text/markdown,text/plain,application/pdf"
          aria-label="นำเข้าเนื้อหาจากไฟล์"
          onChange={(e) => {
            void importFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      {view === 'write' ? (
        <textarea
          className="knowledge-editor-text"
          aria-label="เนื้อหาเอกสาร (Markdown)"
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            if (privacy.length) {
              setPrivacy([]);
              setConfirmed(false);
            }
          }}
        />
      ) : (
        <div className="knowledge-editor-preview">
          <ChatAnswer text={content} />
        </div>
      )}
      {privacy.length > 0 && (
        <div className="knowledge-privacy" role="alert">
          <p>
            พบข้อมูลที่อาจระบุตัวบุคคล: {[...new Set(privacy.map((t) => PRIVACY_LABEL[t] ?? t))].join(', ')}
          </p>
          <label className="checkbox-row">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            ตรวจแล้ว เผยแพร่ได้
          </label>
        </div>
      )}
      <footer>
        {source &&
          (withdrawing ? (
            <button className="danger" disabled={Boolean(busy)} onClick={() => void withdraw()}>
              <Swap busy={busy === 'withdraw'} label="ยืนยันเลิกใช้" busyLabel="กำลังเลิกใช้…" />
            </button>
          ) : (
            <button className="quiet" disabled={Boolean(busy)} onClick={() => setWithdrawing(true)}>
              เลิกใช้เอกสารนี้
            </button>
          ))}
        <span className="spacer" />
        <button className="quiet" onClick={onClose}>
          ยกเลิก
        </button>
        <button disabled={!ready || Boolean(busy)} onClick={() => void save()}>
          <Swap busy={busy === 'save'} label="เผยแพร่" busyLabel="กำลังเผยแพร่…" />
        </button>
      </footer>
    </Modal>
  );
}

function KnowledgeHistory({
  host,
  fail,
  history,
  onClose,
  onRestored,
}: {
  host: ViewProps['host'];
  fail: ViewProps['fail'];
  history: { current?: number; versions: KnowledgeVersion[] };
  onClose: () => void;
  onRestored: (note: string) => void;
}) {
  const [busy, setBusy] = useState(0);
  const restore = async (version: number) => {
    setBusy(version);
    try {
      const result = await host.call<{ version: number }>('knowledge.restore', { version });
      onRestored(`ใช้เนื้อหารุ่น ${version} แล้ว (บันทึกเป็นรุ่น ${result.version})`);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(0);
    }
  };
  return (
    <Modal title="ประวัติรุ่น" onClose={onClose}>
      <div className="knowledge-history">
        {history.versions.map((v) => (
          <div key={v.version} className="knowledge-history-row">
            <div>
              <strong>
                รุ่น {v.version}
                {v.version === history.current && <span className="badge ready">ใช้อยู่</span>}
              </strong>
              <p className="small muted">
                <Meta items={[v.note, thaiDate(v.publishedAt), v.by === 'system' ? 'ระบบ' : v.by]} />
              </p>
            </div>
            {v.version !== history.current && (
              <button className="quiet" disabled={Boolean(busy)} onClick={() => void restore(v.version)}>
                <Swap busy={busy === v.version} label="ใช้รุ่นนี้" busyLabel="กำลังย้อน…" />
              </button>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}
