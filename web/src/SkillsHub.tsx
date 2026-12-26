import { useRef, useState } from 'react';
import { ArrowRight, Blocks, Info, Search } from './icons.tsx';
import type { Skill } from '../../packages/harness-core/src/contracts.ts';
import { Empty, ErrorNotice, Modal, Swap, Skeleton } from './components.tsx';
import type { ViewProps } from './App.tsx';
import { cloudMode } from './gateway.ts';
const cloud = cloudMode();
// The import limit enforced by the Gateway's Workspace contract.
const PERSONAL_SKILL_CHARS = 18_000;
const scopeText = (value: unknown) => {
  const scope = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const lines: string[] = [];
  if (Array.isArray(scope.allow))
    lines.push(...scope.allow.filter((v): v is string => typeof v === 'string').map((v) => '• ' + v));
  for (const [key, label] of [
    ['human_only', 'ให้ผู้มีอำนาจตัดสินใจ'],
    ['escalate', 'ส่งให้ทีมที่รับผิดชอบ'],
  ] as const) {
    const section = scope[key];
    if (section && typeof section === 'object')
      for (const item of Object.values(section)) {
        if (item && typeof item === 'object' && 'description' in item && typeof item.description === 'string')
          lines.push(label + ': ' + item.description);
      }
  }
  return lines.join('\n') || 'ใช้ตามขอบเขตคำแนะนำ Skill และให้คนตรวจผลก่อนนำไปใช้';
};
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
export function SkillsHub({
  data,
  tenant,
  host,
  fail,
  refresh,
  onUse,
}: ViewProps & { onUse: (skill: Skill) => void }) {
  const [query, setQuery] = useState(''),
    [owner, setOwner] = useState('');
  const [selected, setSelected] = useState<Skill | null>(null),
    [detail, setDetail] = useState<Skill | null>(null),
    [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importError, setImportError] = useState<unknown>(null);
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [fileError, setFileError] = useState('');
  const [saved, setSaved] = useState('');
  const pickFile = async (file: File) => {
    setFileError('');
    try {
      if (!/\.(?:md|markdown|txt)$/i.test(file.name) || file.size > PERSONAL_SKILL_CHARS * 4)
        throw new Error('invalid');
      const markdown = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (!markdown.trim() || markdown.length > PERSONAL_SKILL_CHARS) throw new Error('invalid');
      setText(markdown);
      setFileName(file.name.slice(0, 120));
    } catch {
      setFileError('เลือกไฟล์ Markdown หรือ TXT แบบ UTF-8 ที่มีข้อความไม่เกิน 18,000 ตัวอักษร');
    }
  };
  const importSkill = async () => {
    setSaving(true);
    setImportError(null);
    try {
      const skill = await host.call<Skill>('skill.import', { text, fileName });
      setSaved(skill.skill_key);
      setImporting(false);
      setText('');
      setFileName('');
      await refresh().catch(fail);
    } catch (error) {
      setImportError(error);
    } finally {
      setSaving(false);
    }
  };
  const request = useRef(0);
  const skills = data.skills.filter(
    (s) => (!s.tenant_id || s.tenant_id === tenant) && !s.metadata.developerOnly,
  );
  const owners = [...new Set(skills.map((s) => String(s.metadata.owner || 'common')))].sort();
  const shown = skills.filter(
    (s) =>
      (!owner || String(s.metadata.owner || 'common') === owner) &&
      [s.title, s.skill_key, s.description, ...strings(s.metadata.triggers)]
        .join(' ')
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  async function inspect(s: Skill) {
    const current = ++request.current;
    setSelected(s);
    setDetail(null);
    setLoading(true);
    try {
      const result = await host.call<Skill>('skill.read', { tenant, key: s.skill_key });
      if (current === request.current) setDetail(result);
    } catch (error) {
      if (current === request.current) fail(error);
    } finally {
      if (current === request.current) setLoading(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>ศูนย์รวม Skill</h1>
          <p>ค้นหาตามงาน ทีม หรือคำที่ใช้เรียก แล้วตรวจขอบเขตก่อนเริ่ม</p>
        </div>
        {cloud && (
          <button
            className="primary"
            type="button"
            onClick={() => {
              setImportError(null);
              setImporting(true);
            }}
          >
            เพิ่ม Skill ของฉัน
          </button>
        )}
      </div>
      {saved && (
        <p className="success-notice" role="status">
          เพิ่มแล้ว พิมพ์ /{saved} ในแชตเพื่อเลือกใช้
        </p>
      )}
      <div className="catalog-controls">
        <label className="search">
          <Search size={16} />
          <input
            aria-label="ค้นหา Skill"
            placeholder="ค้นหา Skill หรือคำที่ใช้เรียก"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label>
          ทีมเจ้าของ
          <select value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">ทุกทีม</option>
            {owners.map((o) => (
              <option key={o} value={o}>
                {o === 'personal' ? 'Skill ส่วนตัว' : o === 'common' ? 'ใช้ได้ทุกทีม' : o.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
        <span className="muted">
          {shown.length} / {skills.length} Skill
        </span>
      </div>
      <div className="skill-grid">
        {shown.map((s) => (
          // As on Desktop: the command, owner and stage stay in the tooltip, not on the card; the arrow covers the card.
          <article
            className="skill-card"
            key={s.id}
            title={[
              '/' + s.skill_key,
              s.metadata.personal === true
                ? 'Skill ส่วนตัว'
                : s.metadata.owner && s.metadata.owner !== 'common'
                  ? 'ทีม ' + String(s.metadata.owner).toUpperCase()
                  : 'ใช้ได้ทุกทีม',
              typeof s.metadata.stage === 'string' &&
                (({ pilot: 'ทดลอง', draft: 'ฉบับร่าง' } as Record<string, string>)[s.metadata.stage] ??
                  s.metadata.stage),
            ]
              .filter(Boolean)
              .join('\n')}
          >
            <header>
              <Blocks size={16} aria-hidden="true" />
              <h2>{s.title}</h2>
              <button
                className="skill-info"
                onClick={() => void inspect(s)}
                aria-label={'รายละเอียด ' + s.title}
                title="รายละเอียด"
              >
                <Info size={15} />
              </button>
              {!s.metadata.webUnsupported && s.metadata.personal !== true && (
                <button className="skill-go" aria-label={'ใช้ Skill ' + s.title} onClick={() => onUse(s)}>
                  <ArrowRight size={15} />
                </button>
              )}
            </header>
            <p>{s.description}</p>
            {s.metadata.personal === true && <small className="muted">เรียกด้วย /{s.skill_key}</small>}
            {Boolean(s.metadata.webUnsupported) && <small className="muted">ใช้ได้ใน STeP Desktop</small>}
          </article>
        ))}
      </div>
      {!shown.length && (
        <Empty
          art="skills"
          title={skills.length ? 'ไม่พบ Skill ที่ตรงกับคำค้น' : 'กำลังเตรียม Skill ขององค์กร'}
          detail={
            skills.length
              ? 'ลองเปลี่ยนคำค้นหรือทีมเจ้าของ'
              : 'ผู้ดูแลต้องนำเข้า Skill และเอกสาร STeP ก่อนเปิดใช้งานจริง'
          }
        />
      )}
      {selected && (
        <Modal
          title={selected.title}
          onClose={() => {
            setSelected(null);
            setDetail(null);
          }}
        >
          <p>{selected.description}</p>
          {Boolean(selected.metadata.webUnsupported) && (
            <p>
              Skill นี้ต้องใช้เบราว์เซอร์และสิทธิ์บนเครื่อง Desktop
              เว็บยังไม่เปิดการกรอกหรือส่งแบบฟอร์มแทนผู้ใช้
            </p>
          )}
          <p className="small muted">
            {selected.metadata.personal === true
              ? `เรียกในแชตด้วย /${selected.skill_key}`
              : `ต้นทาง: ${selected.source_version}`}
          </p>
          {loading ? (
            <Skeleton label="กำลังอ่านรายละเอียด Skill" lines={4} />
          ) : (
            detail &&
            (selected.metadata.personal === true ? (
              <pre className="source-text">{detail.instructions}</pre>
            ) : (
              <>
                <h3>คำที่ใช้เรียก</h3>
                <p>{strings(detail.metadata.triggers).join(', ') || detail.skill_key}</p>
                <h3>ขอบเขตและเรื่องที่ต้องให้คนตัดสินใจ</h3>
                <pre className="source-text">{scopeText(detail.metadata.scope)}</pre>
                <h3>แหล่งข้อมูลบังคับ</h3>
                <p>{strings(detail.metadata.required_source_keys).join(', ') || 'ไม่มีรายการเพิ่มเติม'}</p>
                {strings(detail.metadata.missing_required_source_keys).length > 0 && (
                  <p className="warning-text">
                    ยังไม่มีต้นฉบับพร้อมใช้:{' '}
                    {strings(detail.metadata.missing_required_source_keys).join(', ')}{' '}
                    ให้ยืนยันกับเจ้าของเอกสารก่อนอ้างเป็นข้อกำหนด
                  </p>
                )}
                <p className="small muted">
                  ไฟล์ประกอบที่นำเข้า: {strings(detail.metadata.support_source_keys).length} ไฟล์ Skill
                  ไม่ให้สิทธิ์อนุมัติหรือส่งข้อมูลแทนคุณ
                </p>
                <details>
                  <summary>อ่านคำแนะนำ Skill</summary>
                  <pre className="source-text">{detail.instructions}</pre>
                </details>
              </>
            ))
          )}
          <footer>
            <button onClick={() => setSelected(null)}>ปิด</button>
            {!selected.metadata.webUnsupported && selected.metadata.personal !== true && (
              <button
                className="primary"
                onClick={() => {
                  onUse(selected);
                  setSelected(null);
                }}
              >
                เริ่มใช้ Skill
              </button>
            )}
          </footer>
        </Modal>
      )}
      {importing && (
        <Modal
          title="เพิ่ม Skill ของฉัน"
          onClose={() => {
            if (!saving) setImporting(false);
          }}
        >
          <p>เลือกไฟล์ SKILL.md หรือวางคำแนะนำ แล้วเรียกด้วย / ในแชตเมื่อจะใช้</p>
          <label>
            เลือกไฟล์ Skill
            <input
              type="file"
              accept=".md,.markdown,.txt"
              disabled={saving}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void pickFile(file);
              }}
            />
          </label>
          {fileError && <p role="alert">{fileError}</p>}
          {importError != null && <ErrorNotice error={importError} onDismiss={() => setImportError(null)} />}
          <label>
            คำแนะนำ Skill
            <textarea
              rows={10}
              value={text}
              maxLength={PERSONAL_SKILL_CHARS}
              disabled={saving}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <footer>
            <button type="button" disabled={saving} onClick={() => setImporting(false)}>
              ยกเลิก
            </button>
            <button
              type="button"
              className="primary"
              disabled={saving || !text.trim()}
              onClick={() => void importSkill()}
            >
              <Swap busy={saving} label="บันทึก Skill" busyLabel="กำลังบันทึก" />
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
