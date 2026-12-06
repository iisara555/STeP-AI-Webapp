import { useState } from 'react';
import {
  DOCUMENT_TOOLS,
  fieldExample,
  prepareDocument,
  type PreparedWork,
} from '../../packages/harness-core/src/desktop-workflows.ts';
import { Busy } from './components.tsx';
import { skillTitle } from '../../packages/harness-core/src/skill-labels.ts';
import type { ViewProps } from './App.tsx';

export function DocumentTools({
  data,
  tenant,
  fail,
  onPrepare,
}: ViewProps & { onPrepare: (work: PreparedWork) => Promise<void> }) {
  // The owning unit is the employee's own organization unless they name a department or another unit.
  const organization = data.tenants.find((t) => t.id === tenant)?.name.trim() || '';
  const defaults = (toolId: string): Record<string, string> =>
    organization && DOCUMENT_TOOLS.find((t) => t.id === toolId)?.fields.some((f) => f.key === 'unit')
      ? { unit: organization }
      : {};
  const [id, setId] = useState('tor');
  const [values, setValues] = useState<Record<string, string>>(() => defaults('tor'));
  const [variant, setVariant] = useState('service');
  const [busy, setBusy] = useState(false);
  const tool = DOCUMENT_TOOLS.find((t) => t.id === id)!;
  // UI-only example placeholder matching Desktop (document-tool-app.tsx); never sent as form values.
  const placeholder = (key: string) => {
    const example = fieldExample(tool.id, key, variant);
    return example ? `เช่น ${example} (เว้นไว้ได้)` : 'เว้นได้หากยังไม่มีข้อมูล';
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>เครื่องมือร่างเอกสาร</h1>
          <p>กรอกข้อมูลต้นเรื่อง เตรียมร่าง แล้วเลือกเอกสารประกอบก่อนให้ AI ช่วย</p>
        </div>
      </div>
      <div className="workflow-layout">
        <nav className="workflow-menu" aria-label="ประเภทเอกสาร">
          {DOCUMENT_TOOLS.map((t) => (
            <button
              key={t.id}
              className={id === t.id ? 'nav-active' : ''}
              aria-current={id === t.id ? 'true' : undefined}
              onClick={() => {
                setId(t.id);
                setVariant(t.variants[0].id);
                setValues(defaults(t.id));
              }}
            >
              {t.title}
            </button>
          ))}
        </nav>
        <form
          className="workflow-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await onPrepare(prepareDocument(id, values, variant));
            } catch (error) {
              fail(error);
            } finally {
              setBusy(false);
            }
          }}
        >
          <h2>{tool.title}</h2>
          <p className="muted">{tool.description}</p>
          {/* As on Desktop: which Skills and working template this draft follows. */}
          <details className="document-skill-info">
            <summary>ขั้นตอนที่ใช้ร่างและตรวจข้อมูล</summary>
            <p>
              Skill หลัก: <strong title={tool.skill}>{skillTitle(tool.skill)}</strong>
              {tool.supportSkills.length > 0 && (
                <> · ร่วมกับ {tool.supportSkills.map((k) => skillTitle(k)).join(', ')}</>
              )}
            </p>
            <p className="small muted">
              ใช้โครงสร้าง กติกา และการตรวจแหล่งข้อมูลของ Skill พร้อมแม่แบบ {tool.template.split('/').pop()}{' '}
              เพื่อร่าง หากยังไม่มีแบบหน่วยงานที่ยืนยันแล้ว ระบบจะระบุไว้ในผลตรวจ
            </p>
          </details>
          <label>
            รูปแบบ
            <select value={variant} onChange={(e) => setVariant(e.target.value)}>
              {tool.variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          <div className="form-grid">
            {tool.fields.map((f) => (
              <label key={f.key} className={f.multiline ? 'full-width' : ''}>
                {f.label}
                {f.multiline ? (
                  <textarea
                    rows={3}
                    maxLength={1800}
                    value={values[f.key] || ''}
                    placeholder={placeholder(f.key)}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  />
                ) : (
                  <input
                    maxLength={500}
                    value={values[f.key] || ''}
                    placeholder={placeholder(f.key)}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  />
                )}
                {f.missingAction === 'draft-proposal' && (
                  <small className="muted">AI ช่วยเสนอร่างให้พิจารณา</small>
                )}
                {f.key === 'unit' && organization && values.unit === organization ? (
                  <small className="muted">
                    ค่าเริ่มต้นจากองค์กรของคุณ เติมฝ่ายหรือแก้เป็นหน่วยงานอื่นได้
                  </small>
                ) : (
                  f.hint && <small className="muted">{f.hint}</small>
                )}
              </label>
            ))}
          </div>
          <p className="small muted">
            ช่องที่ยังไม่มีหลักฐานจะคง “รอยืนยัน” ร่างนี้ยังไม่ใช่การอนุมัติ การออกเลขหนังสือ หรือการลงนาม
            ฟอร์มจะถูกบันทึกในบทสนทนาส่วนตัวเมื่อกดเตรียมงาน
          </p>
          <button
            className="primary"
            disabled={
              busy ||
              !Object.entries(values).some(([key, v]) => v.trim() && !(key === 'unit' && v === organization))
            }
          >
            {busy ? <Busy label="กำลังเตรียมร่าง" /> : 'เตรียมร่างในบทสนทนา'}
          </button>
        </form>
      </div>
    </>
  );
}
