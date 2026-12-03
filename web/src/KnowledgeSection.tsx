import { useEffect, useState } from 'react';
import { BookOpen, RefreshCw, RotateCcw, Search } from './icons.tsx';
import type { ViewProps } from './App.tsx';
import { Busy, Modal } from './components.tsx';
import { ChatAnswer } from './ChatAnswer.tsx';

type KnowledgeStatus = {
  enabled: boolean;
  source: 'bundled' | 'pack';
  packVersion?: string;
  publishedAt?: string;
  lastCheckedAt?: string;
  documentCount: number;
  updated?: boolean;
};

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

export function KnowledgeSection({ host, fail }: { host: ViewProps['host']; fail: ViewProps['fail'] }) {
  const [overview, setOverview] = useState<KnowledgeOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'' | 'refresh' | 'reset'>('');
  const [note, setNote] = useState('');
  const [query, setQuery] = useState('');
  const [opening, setOpening] = useState(false);
  const [selected, setSelected] = useState<KnowledgeDocDetail | null>(null);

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
  }, [host, fail]);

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
      <div className="settings-card">
        <h3>คลังความรู้องค์กร STeP</h3>
        <p className="muted">
          อัปเดตเอกสารระเบียบและคู่มือ STeP ล่าสุดได้ทันทีโดยไม่ต้องรออัปเดตแอปทั้งชุด ทุกไฟล์ตรวจรหัส SHA-256
          ก่อนใช้งาน
        </p>
        {loading ? (
          <Busy label="กำลังโหลดคลังความรู้องค์กร" />
        ) : status ? (
          <>
            <p className="small muted">
              {status.source === 'pack'
                ? `ชุดอัปเดตล่าสุดรุ่น ${status.packVersion || ''} (${status.documentCount} ฉบับ · เผยแพร่ ${status.publishedAt || ''})`
                : `ชุดติดมากับแอป (${status.documentCount} ฉบับ)`}
              {status.lastCheckedAt
                ? ` · ตรวจล่าสุด ${new Date(status.lastCheckedAt).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })}`
                : ''}
            </p>
            {overview?.canManage && (
              <div className="inline-actions">
                <button disabled={Boolean(busy)} onClick={() => void refreshPack()}>
                  <RefreshCw size={15} className={busy === 'refresh' ? 'spin' : ''} />
                  {busy === 'refresh' ? 'กำลังอัปเดตคลังความรู้…' : 'ตรวจอัปเดตคลังความรู้'}
                </button>
                {status.source === 'pack' && (
                  <button className="quiet" disabled={Boolean(busy)} onClick={() => void resetPack()}>
                    <RotateCcw size={15} />
                    {busy === 'reset' ? 'กำลังย้อนกลับ…' : 'กลับไปใช้ชุดติดมากับแอป'}
                  </button>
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
              <article key={doc.id} className="document-row">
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
                  <button disabled={opening} onClick={() => void openDocument(doc.id)}>
                    เปิดอ่าน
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
                รหัสเอกสาร: {selected.id} · เจ้าของเรื่อง: {selected.owner.toUpperCase()}
              </p>
            )}
            <ChatAnswer text={selected.content} />
          </div>
          <footer>
            <button onClick={() => setSelected(null)}>ปิด</button>
          </footer>
        </Modal>
      )}
    </>
  );
}
