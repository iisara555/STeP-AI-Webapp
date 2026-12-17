import { useCallback, useEffect, useState } from 'react';
import { Copy, Download, Sparkles } from './icons.tsx';
import { Art, Busy } from './components.tsx';
import {
  MEDIA_TYPES,
  MEDIA_STYLE_LABELS,
  MEDIA_RATIOS,
  MEDIA_FONTS,
  MEDIA_SPACE_LABELS,
  compileMedia,
  mediaAiRequest,
  normalizeMedia,
  type MediaState,
} from '../../packages/harness-core/vendor/desktop/internal-media.ts';
import type { PreparedWork } from '../../packages/harness-core/src/desktop-workflows.ts';
import type { ViewProps } from './App.tsx';
import { ApiError, saveBlob } from './host.ts';
import { errorView } from '../../packages/harness-core/src/index.ts';

type ImageModelItem = { id: string; name: string };
type ImageCatalog = {
  enabled: boolean;
  models: ImageModelItem[];
  quota: { used: number; limit: number } | null;
};
type GeneratedImage = {
  model: string;
  mime: string;
  bytes: number;
  dataUrl: string;
  fileName?: string;
};

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const response = await fetch(dataUrl);
  return response.blob();
}

export function MediaStudio({
  host,
  fail,
  workspaceId,
  onPrepare,
}: ViewProps & { workspaceId?: string; onPrepare: (work: PreparedWork) => Promise<void> }) {
  const [state, setState] = useState(normalizeMedia());
  const [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(false);
  const [customPrompt, setCustomPrompt] = useState('');
  const [catalog, setCatalog] = useState<ImageCatalog | null>(null);
  const [selectedModel, setSelectedModel] = useState('');
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState<GeneratedImage | null>(null);
  const [genError, setGenError] = useState('');

  const result = compileMedia(state);
  const update = (key: keyof MediaState, value: string) => {
    setState((s) => normalizeMedia({ ...s, [key]: value }));
    setCopied(false);
  };

  const loadModels = useCallback(async () => {
    try {
      const info = await host.call<ImageCatalog>('images.models');
      setCatalog(info);
      if (info.models.length && !info.models.some((m) => m.id === selectedModel)) {
        setSelectedModel(info.models[0].id);
      }
    } catch {
      setCatalog({ enabled: false, models: [], quota: null });
    }
  }, [host, selectedModel]);

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  const effectivePrompt = customPrompt.trim() || result.prompt;
  const canGenerate = Boolean(catalog?.enabled && (customPrompt.trim() || result.ready) && !generating);

  const generateImage = async () => {
    if (!effectivePrompt.trim()) return;
    setGenerating(true);
    setGenError('');
    try {
      const image = await host.call<GeneratedImage>('images.generate', {
        prompt: effectivePrompt,
        ...(selectedModel ? { model: selectedModel } : {}),
        aspectRatio: state.ratio,
        ...(workspaceId ? { workspaceId } : {}),
      });
      setGenerated(image);
      void loadModels();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'IMAGE_GENERATION_FAILED';
      const view = errorView(code);
      setGenError(`${view.title} — ${view.detail}`);
    } finally {
      setGenerating(false);
    }
  };

  const extFromMime = (mime: string) =>
    mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>สื่อภายใน</h1>
          <p>เตรียมเนื้อหาและสร้างภาพจริงผ่าน STeP AI Gateway (OpenRouter ZDR)</p>
        </div>
        <Art scene="media" />
      </div>
      <div className="studio-layout">
        <section className="workflow-form" aria-label="ข้อมูลสื่อภายใน">
          <div className="form-grid">
            <label>
              ชนิดงาน
              <select value={state.type} onChange={(e) => update('type', e.target.value)}>
                {Object.entries(MEDIA_TYPES).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              สัดส่วน
              <select value={state.ratio} onChange={(e) => update('ratio', e.target.value)}>
                {MEDIA_RATIOS.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="full-width">
              หัวข้อ
              <input
                value={state.topic}
                maxLength={200}
                placeholder="เช่น วิธีใช้ตู้ประชุม หรือประกาศเปลี่ยนพื้นที่ทำงาน"
                onChange={(e) => update('topic', e.target.value)}
              />
            </label>
            {(
              [
                ['brief', 'ข้อมูลต้นเรื่อง', 'บอกสารสำคัญ ขั้นตอน หรือรายละเอียดที่ต้องมี'],
                [
                  'content',
                  'ข้อความบนสื่อ / ขั้นตอนที่ยืนยันแล้ว',
                  'แก้ร่างที่นี่ หรือวางเนื้อหาที่ AI ช่วยร่างมา',
                ],
                ['visual', 'แนวคิดภาพ', 'ระบุสิ่งที่อยากให้เห็นในภาพ (ไม่บังคับ)'],
                ['source', 'แหล่งข้อมูล', 'คู่มือ ผู้รับผิดชอบ หรือข้อมูลอ้างอิง'],
              ] as const
            ).map(([key, label, placeholder]) => (
              <label key={key} className="full-width">
                {label}
                <textarea
                  rows={key === 'content' ? 5 : 2}
                  value={state[key]}
                  maxLength={3000}
                  placeholder={placeholder}
                  onChange={(e) => update(key, e.target.value)}
                />
              </label>
            ))}
            <label>
              สไตล์
              <select value={state.style} onChange={(e) => update('style', e.target.value)}>
                {Object.entries(MEDIA_STYLE_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              ฟอนต์สำหรับจัดข้อความ
              <select value={state.font} onChange={(e) => update('font', e.target.value)}>
                {MEDIA_FONTS.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </label>
            <label>
              การวางข้อความ
              <select value={state.textMode} onChange={(e) => update('textMode', e.target.value)}>
                <option value="SPACE">เว้นพื้นที่เติมข้อความภายหลัง</option>
                <option value="GENERATE">ให้เครื่องมือภาพลองจัดข้อความ</option>
              </select>
            </label>
            <label>
              พื้นที่ว่าง
              <select value={state.position} onChange={(e) => update('position', e.target.value)}>
                {Object.entries(MEDIA_SPACE_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="full-width">
              คำอธิบายภาพโดยตรง (ตัวเลือกเสริม · ถ้ากรอกจะใช้สร้างภาพทันที)
              <textarea
                rows={2}
                value={customPrompt}
                maxLength={8000}
                placeholder="เช่น ภาพประกอบสไตล์มินิมอลโทนเหลือง-เทาเข้ม แสดงทีมงานประชุมในห้องกระจกทันสมัย"
                onChange={(e) => setCustomPrompt(e.target.value)}
              />
            </label>
          </div>
          <button
            disabled={!state.topic.trim() || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onPrepare({
                  title: 'ร่างสื่อภายใน',
                  draft: state.content,
                  message: mediaAiRequest(state),
                  skillKey: 'step-image-prompt',
                });
              } catch (error) {
                fail(error);
              } finally {
                setBusy(false);
              }
            }}
          >
            เตรียมให้ AI ช่วยร่างเนื้อหา
          </button>
        </section>
        <section className="studio-result">
          <div className="studio-ai-bar">
            <h2>สร้างภาพด้วย AI</h2>
            {catalog?.quota && catalog.quota.limit > 0 && (
              <span className="badge">
                โควตาเดือนนี้ {catalog.quota.used} / {catalog.quota.limit} ภาพ
              </span>
            )}
          </div>

          {catalog?.enabled ? (
            <div className="studio-gen-controls">
              <label>
                โมเดลสร้างภาพ
                <select
                  aria-label="โมเดลสร้างภาพ"
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                >
                  {catalog.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="primary"
                disabled={!canGenerate}
                onClick={() => void generateImage()}
              >
                {generating ? <Busy label="กำลังสร้างภาพ…" /> : <Sparkles size={16} />}
                {generating ? '' : 'สร้างภาพด้วย AI'}
              </button>
            </div>
          ) : (
            <p className="small muted">
              {catalog === null
                ? 'กำลังตรวจสอบโมเดลสร้างภาพ…'
                : 'องค์กรยังไม่ได้เปิดโมเดลสร้างภาพใน AI Gateway (ยังสร้าง Prompt ด้านล่างได้ตามปกติ)'}
            </p>
          )}

          {genError && (
            <p className="warning-text" role="alert">
              {genError}
            </p>
          )}

          {generated ? (
            <div className="media-preview generated">
              <img src={generated.dataUrl} alt={customPrompt.trim() || state.topic || 'ภาพที่สร้างจาก AI'} />
              <div className="inline-actions">
                <button
                  type="button"
                  onClick={() =>
                    void dataUrlToBlob(generated.dataUrl)
                      .then((blob) =>
                        saveBlob(blob, generated.fileName || `step-image.${extFromMime(generated.mime)}`),
                      )
                      .catch(fail)
                  }
                >
                  <Download size={16} />
                  ดาวน์โหลดภาพ
                </button>
                <button type="button" onClick={() => setGenerated(null)}>
                  ดูโครงวางตัวอย่าง
                </button>
              </div>
              <small>
                สร้างด้วย {generated.model}
                {generated.fileName ? ` · บันทึกเป็น ${generated.fileName} ใน Workspace แล้ว` : ''}
              </small>
            </div>
          ) : (
            <div className="media-preview" style={{ aspectRatio: state.ratio.replace(':', ' / ') }}>
              <span>{MEDIA_TYPES[state.type]}</span>
              <h3>{state.topic || 'หัวข้อสื่อ'}</h3>
              <p>{state.content || 'ข้อความที่จะให้ผู้อ่านเห็น'}</p>
              <small>
                {catalog?.enabled
                  ? 'ภาพตัวอย่างโครงวาง · ยังไม่ได้สร้างภาพ (กด "สร้างภาพด้วย AI" เพื่อสร้างภาพจริง)'
                  : 'ภาพตัวอย่างโครงวาง · ยังไม่ได้สร้างภาพ'}
              </small>
            </div>
          )}

          <p className="small muted">
            ใช้สี STeP #FFC709 / #231F20 ห้ามวาดโลโก้ใหม่ ตรวจภาษา ฟอนต์ และข้อมูลก่อนเผยแพร่
          </p>
          {result.missing.length > 0 && !customPrompt.trim() && (
            <p role="status">ยังขาด: {result.missing.join(' · ')}</p>
          )}
          {result.warnings.map((w) => (
            <p key={w} className="warning-text">
              {w}
            </p>
          ))}
          <div className="inline-actions">
            <button
              disabled={!result.ready}
              onClick={() =>
                void navigator.clipboard
                  .writeText(result.prompt)
                  .then(() => setCopied(true))
                  .catch(fail)
              }
            >
              <Copy size={16} />
              {copied ? 'คัดลอกแล้ว' : 'คัดลอก Prompt'}
            </button>
            <button
              disabled={!result.ready}
              onClick={() =>
                saveBlob(
                  new Blob([result.prompt], { type: 'text/plain;charset=utf-8' }),
                  'สื่อภายใน-prompt.txt',
                )
              }
            >
              <Download size={16} />
              บันทึก Prompt
            </button>
          </div>
          <p className="small muted">
            ข้อความคำอธิบายภาพถูกตรวจสอบข้อมูลส่วนบุคคล (Privacy Gate) ก่อนส่งไปยัง OpenRouter Zero Data
            Retention
          </p>
          <details>
            <summary>ดู Prompt</summary>
            <pre className="source-text">{result.prompt}</pre>
          </details>
        </section>
      </div>
    </>
  );
}
