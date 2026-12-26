import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ReceiptResult } from '../../packages/harness-core/src/contracts.ts';
import { RECEIPT_BUYER } from '../../packages/harness-core/src/index.ts';
import { Check, ChevronRight, Copy, X } from './icons.tsx';
import { Modal, Meta } from './components.tsx';
import {
  RECEIPT_ROWS,
  RECEIPT_SIGNATURES,
  RECEIPT_TYPES,
  billNeedsPayeeProof,
  receiptFacts,
  receiptRows,
  type ReceiptRowId,
} from './receipt-checks.ts';

type Props = {
  name: string;
  /** Rows pulse while the receipt is being read. */
  reading: boolean;
  /** Why the last reading failed, in words. */
  error?: string;
  result: ReceiptResult | null;
  original?: ReceiptResult;
  saved: boolean;
  onEdit: (next: ReceiptResult) => void;
  onShowImage: () => void;
  /** Who read the receipt, and the way to read it again. */
  footer?: ReactNode;
};

/** One card for the whole page: the same six rows say what will be checked, then what was found. */
export function ReceiptCard({
  name,
  reading,
  error,
  result,
  original,
  saved,
  onEdit,
  onShowImage,
  footer,
}: Props) {
  const [open, setOpen] = useState<ReceiptRowId | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState('');
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const rows = result ? receiptRows(result, original, saved) : null;
  const facts = result ? receiptFacts(result) : null;
  const flagged = rows?.filter((row) => row.state === 'look' || row.state === 'wrong') || [];
  const labelOf = (id: ReceiptRowId) => RECEIPT_ROWS.find((row) => row.id === id)!.label;

  const ask = () => {
    setCopyNote('');
    setDraft(
      [
        'เรียนฝ่ายการเงิน',
        [
          facts?.merchant,
          facts?.number && 'เลขที่ ' + facts.number,
          facts?.date,
          facts?.total && 'ยอด ' + facts.total,
        ]
          .filter(Boolean)
          .join(', '),
        'ขอสอบถามว่าใบเสร็จนี้ใช้ประกอบการเบิกได้หรือไม่ และต้องแนบเอกสารอะไรเพิ่มเติม',
        flagged.length ? 'รบกวนช่วยดูเรื่อง ' + flagged.map((row) => labelOf(row.id)).join(', ') : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  };

  const buyer = (
    <p className="receipt-buyer">
      {RECEIPT_BUYER.name}
      <br />
      {RECEIPT_BUYER.address}
      <br />
      เลขประจำตัวผู้เสียภาษี 0-9940-00423-17-9
    </p>
  );

  const editor = (id: ReceiptRowId, checks: number[]) =>
    result && (
      <>
        {id === 'type' && (
          <select
            aria-label="ประเภทใบเสร็จ"
            value={result.document_type}
            onChange={(e) =>
              onEdit({ ...result, document_type: e.target.value as ReceiptResult['document_type'] })
            }
          >
            {Object.entries(RECEIPT_TYPES).map(([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
          </select>
        )}
        {id === 'signature' && (
          <select
            aria-label="ลายเซ็นผู้รับเงิน"
            value={result.signature}
            onChange={(e) => onEdit({ ...result, signature: e.target.value as ReceiptResult['signature'] })}
          >
            {Object.entries(RECEIPT_SIGNATURES).map(([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
          </select>
        )}
        {id !== 'signature' &&
          checks.map((i) => {
            const check = result.checks[i];
            return (
              <label key={i}>
                {check.field}
                <input
                  aria-label={'แก้ไข ' + check.field}
                  value={check.value || ''}
                  maxLength={2000}
                  enterKeyHint="done"
                  placeholder="กรอกตามต้นฉบับ"
                  onChange={(e) =>
                    onEdit({
                      ...result,
                      checks: result.checks.map((c, n) => (n === i ? { ...c, value: e.target.value } : c)),
                    })
                  }
                />
                {check.status !== 'found' && check.evidence && check.evidence !== check.value && (
                  <small>อ่านได้ว่า {check.evidence}</small>
                )}
              </label>
            );
          })}
        {id !== 'type' && id !== 'signature' && !checks.length && (
          <p className="muted">ยังไม่มีข้อมูล ดูจากต้นฉบับ</p>
        )}
        {id === 'buyer' && (
          <>
            <span className="receipt-row-note">ต้องเป็น</span>
            {buyer}
          </>
        )}
        <button type="button" className="text-button receipt-show-image" onClick={onShowImage}>
          ดูต้นฉบับ
        </button>
      </>
    );

  return (
    <section className={'receipt-card' + (reading ? ' reading' : '')} aria-label="ผลตรวจใบเสร็จ">
      <header>
        {result && facts ? (
          <>
            <div>
              <h2>{facts.merchant || name}</h2>
              <Meta items={[facts.date, facts.number]} />
            </div>
            <div className="receipt-card-total">
              <strong>
                {facts.total || 'ยังไม่พบยอด'}
                {facts.total && !/บาท|฿|THB/i.test(facts.total) && <small> บาท</small>}
              </strong>
              <span role="status" className={'receipt-chip ' + (flagged.length ? 'look' : 'ok')}>
                {[
                  saved && 'บันทึกแล้ว',
                  flagged.length
                    ? (saved ? 'เหลือ ' : 'ต้องดู ') + flagged.length + ' เรื่อง'
                    : !saved && 'ข้อมูลครบ',
                ]
                  .filter(Boolean)
                  .join(' ')}
              </span>
            </div>
          </>
        ) : (
          <div>
            <h2>
              {error ? 'อ่านใบนี้ไม่สำเร็จ' : reading ? 'กำลังตรวจ 6 เรื่องนี้' : 'ระบบจะตรวจ 6 เรื่องนี้'}
            </h2>
            {error && <span>{error}</span>}
          </div>
        )}
      </header>
      <ul className="receipt-rows">
        {RECEIPT_ROWS.map(({ id, label, hint }, n) => {
          const row = rows?.[n];
          const state = row?.state || 'todo';
          // Before the check only the buyer opens: staff read these details out to the shop.
          const opens = Boolean(row) || id === 'buyer';
          const shown = opens && open === id;
          const content = (
            <>
              <span className="receipt-mark" aria-hidden="true">
                {state === 'ok' ? (
                  <Check size={14} />
                ) : state === 'wrong' ? (
                  <X size={14} />
                ) : state === 'look' ? (
                  '!'
                ) : (
                  state === 'none' && '–'
                )}
              </span>
              <span className="receipt-row-text">
                <strong>{label}</strong>
                <span>{row?.text || hint}</span>
              </span>
              {opens && <ChevronRight size={16} />}
            </>
          );
          return (
            <li key={id} className={state + (shown ? ' open' : '')} data-row={id}>
              {opens ? (
                <button
                  type="button"
                  className="receipt-row"
                  aria-expanded={shown}
                  onClick={() => setOpen(shown ? null : id)}
                >
                  {content}
                </button>
              ) : (
                <div className="receipt-row">{content}</div>
              )}
              {shown && <div className="receipt-row-edit">{row ? editor(id, row.checks) : buyer}</div>}
            </li>
          );
        })}
      </ul>
      {result && (
        <div className="receipt-next">
          <h3>ทำต่อ</h3>
          {result.next_steps.length > 0 && (
            <ol>
              {result.next_steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          )}
          {result.document_type === 'abbreviated_tax_invoice' && (
            <p>กระดาษความร้อนจางได้ ถ่ายสำเนาแนบทุกครั้ง</p>
          )}
          {billNeedsPayeeProof(result) && (
            <p>บิลไม่มีเลขภาษีร้าน ถามการเงินว่าต้องแนบใบสำคัญรับเงิน (FM-AF-014) เพิ่มไหม</p>
          )}
          {result.warnings.map((warning, i) => (
            <p key={i}>{warning}</p>
          ))}
          <button type="button" className="text-button" onClick={ask}>
            ร่างคำถามถึงการเงิน
          </button>
        </div>
      )}
      {footer}
      {draft !== null && (
        <Modal title="ร่างคำถามถึงการเงิน" onClose={() => setDraft(null)} className="receipt-ask-dialog">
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
    </section>
  );
}
