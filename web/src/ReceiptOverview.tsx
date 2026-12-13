import { useState } from 'react';
import type { ReceiptResult } from '../../packages/harness-core/src/contracts.ts';
import { ChevronRight, FileText, ScanText } from './icons.tsx';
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
  onEdit: (index: number, value: string) => void;
};

// Labels are only used for display. Never infer a verdict or substitute the buyer for the merchant.
export function ReceiptOverview({ name, preview, rotation, result, onEdit }: Props) {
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
        {total && <strong aria-label={'ยอดรวม ' + total}>{total}</strong>}
      </header>
      <details className="receipt-review-status">
        <summary>
          <b>REVIEW</b>ต้องให้เจ้าหน้าที่การเงินตรวจสอบ
          <ChevronRight size={15} />
        </summary>
        <p>ยังไม่มีผลตรวจจากชุดกฎที่ฝ่ายการเงินรับรอง คุณตรวจข้อมูลเทียบกับต้นฉบับและบันทึกไว้ก่อนได้</p>
      </details>
      {questions.length === 0 && (result.complete !== 'complete' || result.signature === 'uncertain') && (
        <p className="muted small">ข้อมูลบางจุดยังยืนยันไม่ได้ โปรดเปิดดูข้อมูลทั้งหมดและเทียบต้นฉบับ</p>
      )}
      {questions.length > 0 && (
        <section className="receipt-questions">
          <h3>ตรวจเพิ่ม {questions.length} จุด</h3>
          {questions.map(({ check, index }) => (
            <button type="button" key={index} className="receipt-question" onClick={() => setEditing(index)}>
              <FileText size={19} />
              <span>
                <strong>{check.field}</strong>
                <span>
                  {check.status === 'found' ? 'ยังไม่มีข้อมูล' : receiptStatuses[check.status]}
                  {check.value?.trim() && ' · ' + check.value.trim()}
                </span>
              </span>
              <ChevronRight size={16} />
            </button>
          ))}
        </section>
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
              <details className="receipt-edit-source">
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
