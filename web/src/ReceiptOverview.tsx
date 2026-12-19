import { useState, useRef } from 'react';
import type { ReceiptResult } from '../../packages/harness-core/src/contracts.ts';
import {
  CalendarClock,
  ChevronRight,
  Copy,
  Download,
  FileText,
  ListChecks,
  MessageSquare,
  ScanText,
} from './icons.tsx';
import { Modal } from './components.tsx';

export const receiptStatuses = {
  found: 'พบข้อมูล',
  missing: 'ไม่พบ',
  uncertain: 'อ่านไม่ชัด',
  mismatch: 'ข้อมูลไม่ตรง',
};
type Props = {
  name: string;
  preview: string;
  rotation: number;
  result: ReceiptResult;
  original?: ReceiptResult;
  onDownload?: () => void;
  onShowFields: () => void;
  onEdit: (index: number, value: string) => void;
};

// Labels are only used for display. Never infer a verdict or substitute the buyer for the merchant.
export function ReceiptOverview({
  name,
  preview,
  rotation,
  result,
  original,
  onDownload,
  onShowFields,
  onEdit,
}: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState('');
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [showImage, setShowImage] = useState(false);
  const [zoom, setZoom] = useState(false);
  const find = (label: RegExp) =>
    result.checks.find((c) => label.test(c.field.trim()) && c.value?.trim())?.value?.trim();
  const merchant = find(
    /^(ชื่อ(ร้านค้า|ร้าน|ผู้ขาย|ผู้รับเงิน|ผู้ออกใบเสร็จ)|ผู้ขาย|ร้านค้า|ผู้ออกใบเสร็จ \/ ร้านค้า|seller name|merchant)$/i,
  );
  const date = find(/^วันที่|^date$/i);
  const number = find(/^(เลขที่(ใบเสร็จ|เอกสาร)|receipt number)$/i);
  const total = find(/^(ยอดรวม(ที่ชำระ|สุทธิ)?|จำนวนเงินรวม|ยอดสุทธิ|total|grand total)(\s*\(บาท\))?$/i);
  const questions = result.checks
    .map((check, index) => ({ check, index }))
    .filter(({ check }) => check.status !== 'found' || !check.value?.trim());
  const edited = (index: number) => {
    const before = original?.checks[index];
    return (
      before &&
      before.field === result.checks[index].field &&
      (before.value || '') !== (result.checks[index].value || '')
    );
  };
  // Keep the reader's flags for audit, even when a user replaces a value.
  const priority = ({ check, index }: (typeof questions)[number]) =>
    edited(index) && check.value?.trim() ? 2 : check.status === 'mismatch' ? 0 : 1;
  const [first, ...others] = questions.sort((a, b) => priority(a) - priority(b));
  const changed = result.checks.some((_, i) => edited(i));
  const uncertain =
    result.complete !== 'complete' ||
    result.signature !== 'present' ||
    !result.checks.length ||
    result.warnings.length > 0;
  const label = (index: number) => {
    const c = result.checks[index];
    if (edited(index)) return c.value?.trim() ? 'แก้ไขแล้ว' : 'ยังไม่มีข้อมูล';
    return c.status === 'found' ? 'ยังไม่มีข้อมูล' : receiptStatuses[c.status];
  };
  const focus = first?.check;
  const updated = focus && edited(first.index) && focus.value?.trim();
  const title = focus
    ? updated
      ? 'แก้ข้อมูลแล้ว'
      : focus.status === 'mismatch'
        ? 'ข้อมูลไม่ตรงกัน'
        : focus.status === 'uncertain'
          ? /^วันที่|^date$/i.test(focus.field.trim())
            ? 'วันที่อ่านไม่ชัด'
            : 'อ่านข้อมูลไม่ชัด'
          : 'ยังขาดข้อมูล'
    : uncertain
      ? 'ยังต้องตรวจต้นฉบับ'
      : 'ยังยืนยันสิทธิ์เบิกไม่ได้';
  const reason = focus
    ? updated
      ? 'ตรวจข้อมูลที่แก้ไขกับต้นฉบับอีกครั้ง'
      : 'เทียบ' + focus.field + 'กับต้นฉบับก่อนบันทึก'
    : !result.checks.length
      ? 'ยังอ่านข้อมูลจากเอกสารไม่ได้ ลองตรวจจากภาพอีกครั้ง'
      : uncertain
        ? 'เปิดดูข้อมูลทั้งหมดและเทียบกับต้นฉบับก่อนบันทึก'
        : 'อ่านข้อมูลครบแล้ว แต่ยังไม่มีผลตรวจตามเกณฑ์ที่ฝ่ายการเงินรับรอง';
  const draftText = [
    'เรียนฝ่ายการเงิน',
    [merchant, number && 'เลขที่ ' + number, date, total && 'ยอด ' + total].filter(Boolean).join(' · '),
    'ขอสอบถามว่าใบเสร็จนี้ใช้ประกอบการเบิกได้หรือไม่ และต้องแนบเอกสารอะไรเพิ่มเติม',
    focus && 'รบกวนช่วยตรวจเรื่อง' + focus.field + ' ด้วย',
  ]
    .filter(Boolean)
    .join('\n');
  const ask = () => {
    setCopyNote('');
    setDraft(draftText);
  };
  const draftButton = (
    <button
      type="button"
      className={first || uncertain ? 'receipt-ask' : 'primary receipt-next'}
      onClick={ask}
    >
      <MessageSquare size={18} />
      ร่างคำถามถึงการเงิน
    </button>
  );
  const selected = editing === null ? undefined : result.checks[editing];
  const image = (
    <img src={preview} alt="ใบเสร็จต้นฉบับ" style={{ transform: 'rotate(' + rotation + 'deg)' }} />
  );
  return (
    <div className="receipt-overview">
      <header>
        {preview && (
          <button
            type="button"
            className="receipt-mini"
            aria-label="ขยายใบเสร็จต้นฉบับ"
            onClick={() => {
              setZoom(false);
              setShowImage(true);
            }}
          >
            {image}
            <ScanText size={14} />
          </button>
        )}
        <div>
          <h2>{merchant || name}</h2>
          <span>{[date, number].filter(Boolean).join(' · ')}</span>
        </div>
      </header>
      <section className="receipt-review-status">
        <div className="receipt-verdict" role="status">
          <CalendarClock size={16} />
          REVIEW · ให้การเงินตรวจสอบ
        </div>
        <h3 className="receipt-outcome">{title}</h3>
        <div className="receipt-reason">{reason}</div>
        <div className="receipt-total">
          <div>
            <small>{changed ? 'ยอดในร่าง' : 'ยอดที่อ่านได้'}</small>
            <strong>{total || 'ยังไม่พบยอด'}</strong>
          </div>
          {preview && (
            <button
              type="button"
              onClick={() => {
                setZoom(false);
                setShowImage(true);
              }}
            >
              <ScanText size={16} />
              ดูต้นฉบับ
            </button>
          )}
          {!preview && onDownload && (
            <button type="button" onClick={onDownload}>
              <Download size={16} />
              โหลดต้นฉบับ
            </button>
          )}
        </div>
        {first ? (
          <button
            type="button"
            className="primary receipt-next receipt-question"
            onClick={() => setEditing(first.index)}
          >
            <ScanText size={19} />
            <span>
              ตรวจ{first.check.field}
              {first.check.value?.trim() && <small>{first.check.value.trim()}</small>}
            </span>
          </button>
        ) : uncertain ? (
          <button type="button" className="primary receipt-next" onClick={onShowFields}>
            <FileText size={18} />
            ตรวจข้อมูลกับต้นฉบับ
          </button>
        ) : (
          draftButton
        )}
        {others.length > 0 && (
          <details className="receipt-fold receipt-questions">
            <summary>
              <ListChecks size={18} />
              จุดอื่นที่ต้องตรวจ<small>{others.length} รายการ</small>
            </summary>
            {others.map(({ check, index }) => (
              <button
                type="button"
                key={index}
                className="receipt-question"
                onClick={() => setEditing(index)}
              >
                <FileText size={19} />
                <span>
                  <strong>{check.field}</strong>
                  <span>
                    {label(index)}
                    {check.value?.trim() && ' · ' + check.value.trim()}
                  </span>
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
          </details>
        )}
        <details className="receipt-fold receipt-evidence">
          <summary>
            <FileText size={18} />
            เหตุผลและข้ออ้างอิง
          </summary>
          <p>
            ยังไม่มีผลตรวจจากเกณฑ์ที่ฝ่ายการเงินรับรอง การแก้ไขหรือบันทึกข้อมูลยังไม่ใช่การอนุมัติเบิกจ่าย
          </p>
          {first?.check.evidence && (
            <blockquote>
              {first.check.field} · {first.check.evidence}
            </blockquote>
          )}
          {(first || uncertain) && draftButton}
        </details>
      </section>
      {draft !== null && (
        <Modal title="ร่างคำถามถึงการเงิน" onClose={() => setDraft(null)} className="receipt-edit-dialog">
          <p className="muted">ตรวจข้อความก่อนคัดลอก ระบบจะไม่ส่งให้อัตโนมัติ</p>
          <textarea
            aria-label="ข้อความถึงการเงิน"
            rows={7}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setCopyNote('');
            }}
            ref={draftRef}
          />
          <div role="status">{copyNote}</div>
          <footer>
            <button
              className="primary"
              disabled={!draft.trim()}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(draft);
                  setCopyNote('คัดลอกแล้ว ยังไม่ได้ส่งข้อความ');
                } catch {
                  draftRef.current?.select();
                  setCopyNote('เลือกข้อความแล้ว ใช้เมนูคัดลอกของอุปกรณ์ได้เลย');
                }
              }}
            >
              <Copy size={16} />
              คัดลอกข้อความ
            </button>
          </footer>
        </Modal>
      )}
      {selected && editing !== null && (
        <Modal title={selected.field} onClose={() => setEditing(null)} className="receipt-edit-dialog">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const value = String(new FormData(e.currentTarget).get('value') || '').trim();
              if (value !== (selected.value || '')) onEdit(editing, value);
              setEditing(null);
            }}
          >
            {preview && (
              <details className="receipt-edit-source" open>
                <summary>ดูต้นฉบับ</summary>
                {image}
              </details>
            )}
            <p className="muted">ผลการอ่านจากภาพ · {receiptStatuses[selected.status]}</p>
            {selected.evidence && <p>อ่านได้ว่า {selected.evidence}</p>}
            <label>
              ข้อมูลตามต้นฉบับ
              <input name="value" defaultValue={selected.value || ''} maxLength={2000} />
            </label>
            <footer>
              <button type="button" onClick={() => setEditing(null)}>
                ยกเลิก
              </button>
              <button className="primary" type="submit">
                ยืนยันข้อมูล
              </button>
            </footer>
          </form>
        </Modal>
      )}
      {showImage && preview && (
        <Modal title="ใบเสร็จต้นฉบับ" onClose={() => setShowImage(false)} className="receipt-image-dialog">
          <div>
            <button
              type="button"
              className={zoom ? 'enlarged' : ''}
              aria-label={zoom ? 'ย่อภาพ' : 'ขยายภาพ'}
              onClick={() => setZoom(!zoom)}
            >
              {image}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
