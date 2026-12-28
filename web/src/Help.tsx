import { useState } from 'react';
import { ExternalLink, Search, Download } from './icons.tsx';
import {
  DESKTOP_BASELINE,
  DESKTOP_FEATURES,
  FEATURE_STATUS,
  desktopSourceUrl,
  type FeatureStatus,
} from '../../packages/harness-core/src/desktop-reference.ts';
import { useStaffGuide } from './staff-guide.tsx';
import { cloudMode } from './gateway.ts';
import { saveBlob } from './host.ts';
export function Help({ onOpen }: { onOpen: (page: string) => void }) {
  const [query, setQuery] = useState(''),
    [status, setStatus] = useState('');
  const guide = useStaffGuide('help');
  // The Desktop comparison list describes the older Supabase web; on the organization's web (:10000) staff get the
  // start steps, the guide and the problem report only, so the page never tells them about things this web lacks.
  const cloud = cloudMode();
  const shown = DESKTOP_FEATURES.filter(
    (f) =>
      (!status || f.status === status) &&
      `${f.title} ${f.category} ${f.desktop} ${f.web}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>รู้จัก STeP AI</h1>
          <p>
            {cloud
              ? 'วิธีเริ่มงาน คีย์ลัด และการแจ้งปัญหา'
              : `เทียบกับ Desktop ${DESKTOP_BASELINE.version} ว่าเว็บรองรับส่วนใดแล้ว`}
          </p>
        </div>
      </div>
      <section className="guide-start">
        {guide.panel}
        <h2>เริ่มทำงาน</h2>
        <button type="button" className="primary" onClick={() => guide.open()}>
          ถามวิธีใช้
        </button>
        <ol>
          <li>
            {cloud
              ? 'กดเริ่มงานใหม่ หรือพิมพ์งานที่อยากให้ช่วยในช่องแชตได้เลย'
              : 'เริ่มงานส่วนตัว หรือเลือก workspace ที่ต้องการแชร์'}
          </li>
          <li>เลือก Skill / แบบฟอร์ม และแนบเฉพาะเอกสารที่เกี่ยวข้อง</li>
          <li>
            {cloud
              ? 'เชื่อม Google Workspace ในการตั้งค่า แล้วถามในแชตได้เลย เช่น “วันนี้มีประชุมไหม”'
              : 'ตรวจรายการข้อมูลและบริการ AI ก่อนกดยืนยันแต่ละคำขอ'}
          </li>
          <li>ตรวจคำตอบกับแหล่งอ้างอิง แก้ร่างและส่งออก ไม่มีการอนุมัติหรือส่งเอกสารแทนคุณ</li>
        </ol>
        <p className="small muted">
          ปุ่มลัด: Ctrl+K เปิดคำสั่ง, Ctrl+Alt+N เริ่มงาน, Ctrl+Shift+M ความจำ, Ctrl+, ตั้งค่า (Mac ใช้ Cmd
          แทน Ctrl)
        </p>
      </section>
      {!cloud && (
        <>
          <div className="catalog-controls">
            <label className="search">
              <Search size={16} />
              <input
                aria-label="ค้นความสามารถ"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="ค้นความสามารถหรือข้อจำกัด"
              />
            </label>
            <label>
              สถานะบนเว็บ
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">ทุกสถานะ</option>
                {Object.entries(FEATURE_STATUS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <span>
              {shown.length} / {DESKTOP_FEATURES.length} หมวด
            </span>
          </div>
          <div className="feature-list">
            {shown.map((f) => (
              <article key={f.id}>
                <header>
                  <div>
                    <h2>{f.title}</h2>
                    <small>{f.category}</small>
                  </div>
                  {f.status !== 'web' && (
                    <span className="badge">{FEATURE_STATUS[f.status as FeatureStatus]}</span>
                  )}
                </header>
                <p>
                  <strong>Desktop:</strong> {f.desktop}
                </p>
                <p>
                  <strong>ในเว็บนี้:</strong> {f.web}
                </p>
                <footer>
                  {f.target && f.target !== 'help' && (
                    <button onClick={() => onOpen(f.target!)}>เปิดหน้าที่เกี่ยวข้อง</button>
                  )}
                  <details>
                    <summary>แหล่งอ้างอิงต้นทาง</summary>
                    {f.sources.map((s) => (
                      <a key={s} href={desktopSourceUrl(s)} target="_blank" rel="noreferrer">
                        {s}
                        <ExternalLink size={12} />
                      </a>
                    ))}
                  </details>
                </footer>
              </article>
            ))}
          </div>
        </>
      )}
      <section className="guide-start">
        <h2>แจ้งปัญหา / เสนอแนะ</h2>
        <p>
          บันทึกแบบรายงานแล้วตรวจข้อความก่อนส่งให้ผู้ดูแลด้วยช่องทางขององค์กร ไม่แนบรหัสผ่าน คีย์
          หรือเอกสารพนักงาน
        </p>
        <button
          onClick={() =>
            saveBlob(
              new Blob(
                [
                  'STeP AI Webapp — รายงานปัญหา\n\nหน้าที่พบปัญหา:\nขั้นตอนที่ทำ:\nสิ่งที่คาดหวัง:\nสิ่งที่เกิดขึ้น / รหัสปัญหา:\nวันเวลา:\n\nตรวจและลบข้อมูลส่วนบุคคล/ความลับก่อนส่ง\n',
                ],
                { type: 'text/plain;charset=utf-8' },
              ),
              'แบบรายงานปัญหา.txt',
            )
          }
        >
          <Download size={16} />
          ดาวน์โหลดแบบรายงาน
        </button>
        {!cloud && (
          <p className="small muted">
            การทดสอบด้วยข้อมูลตัวอย่างไม่ยืนยันว่า Google, AI หรือ homelab พร้อมใช้จริง
          </p>
        )}
      </section>
    </>
  );
}
