import { useState } from 'react';
import { PaymentVoucherForm } from '../../harness/desktop/src/afp-payment-voucher-form.tsx';
import '../../harness/desktop/src/receipt-packet.css';
import {
  formatSatang,
  thaiBahtWords,
  voucherTotal,
  type ReceiptPacket,
  type ReceiptVoucher,
} from '../../harness/desktop/src/receipt-packet.ts';
import type { ClaimPacket } from '../../packages/harness-core/src/claim-rules.ts';
import { FileText, Plus, Trash2 } from './icons.tsx';
import { Modal, Segmented } from './components.tsx';

export type DraftFields = Pick<
  ReceiptPacket,
  'voucher' | 'includeVoucher' | 'disbursement' | 'includeDisbursement'
>;
const fieldsOf = ({
  voucher,
  includeVoucher,
  disbursement,
  includeDisbursement,
}: ReceiptPacket): DraftFields => ({
  voucher,
  includeVoucher,
  disbursement,
  includeDisbursement,
});
const FIELDS: [Exclude<keyof ReceiptVoucher, 'items' | 'checked'>, string, number][] = [
  ['date', 'วันที่รับเงิน', 80],
  ['recipient', 'ชื่อผู้รับเงิน', 200],
  ['address', 'ที่อยู่ผู้รับเงิน', 600],
  ['payer', 'ได้รับเงินจาก', 300],
  ['payerSignatory', 'ชื่อผู้จ่ายเงิน', 200],
];

/** The two forms the app can draft: FM-AF-014 when there is no receipt, and AFP's payment voucher. */
export function ClaimDrafts({
  packet,
  onClose,
  onStore,
}: {
  packet: ClaimPacket;
  /** With the draft when it changed and still has to be stored. */
  onClose: (draft?: DraftFields) => void;
  /** Stores the draft, then exports a format or starts the payment voucher from FM-AF-014. */
  onStore: (draft: DraftFields, then?: string) => Promise<ClaimPacket | null>;
}) {
  const [form, setForm] = useState<'receipt' | 'payment'>('receipt'),
    [draft, setDraft] = useState(() => fieldsOf(packet)),
    [stored, setStored] = useState(draft),
    [busy, setBusy] = useState(false);
  const { voucher } = draft;
  const edit = (part: Partial<ReceiptVoucher>) =>
    setDraft({ ...draft, voucher: { ...voucher, ...part, checked: false } });
  const item = (index: number, part: Partial<ReceiptVoucher['items'][number]>) =>
    edit({ items: voucher.items.map((row, i) => (i === index ? { ...row, ...part } : row)) });
  const total = voucherTotal(voucher);
  const store = async (then?: string) => {
    if (busy) return;
    setBusy(true);
    const next = await onStore(draft, then);
    if (next) {
      setDraft(fieldsOf(next));
      setStored(fieldsOf(next));
    }
    setBusy(false);
  };
  return (
    <Modal
      title="ร่างใบสำคัญ"
      className="wide claim-drafts"
      onClose={() => onClose(JSON.stringify(draft) === JSON.stringify(stored) ? undefined : draft)}
    >
      <Segmented
        label="แบบร่าง"
        value={form}
        onChange={setForm}
        options={[
          { value: 'receipt', label: 'ใบสำคัญรับเงิน' },
          { value: 'payment', label: 'ใบสำคัญจ่าย' },
        ]}
      />
      {form === 'receipt' ? (
        <>
          <p className="muted">
            ใช้แทนใบเสร็จเมื่อผู้รับเงินออกใบเสร็จไม่ได้ พิมพ์ ให้ผู้รับเงินลงนาม แล้วแนบกลับพร้อมสำเนาบัตร
          </p>
          <div className="claim-fields">
            {FIELDS.map(([key, label, limit]) => (
              <label key={key}>
                {label}
                <input
                  value={voucher[key]}
                  maxLength={limit}
                  onChange={(event) => edit({ [key]: event.target.value })}
                />
              </label>
            ))}
            {voucher.items.map((row, index) => (
              <div className="claim-item" key={index}>
                <label>
                  รายการ {index + 1}
                  <input
                    value={row.description}
                    maxLength={1200}
                    onChange={(event) => item(index, { description: event.target.value })}
                  />
                </label>
                <label>
                  บาท
                  <input
                    inputMode="decimal"
                    aria-label={`จำนวนเงินรายการ ${index + 1}`}
                    value={row.amount}
                    maxLength={40}
                    onChange={(event) => item(index, { amount: event.target.value })}
                  />
                </label>
                {voucher.items.length > 1 && (
                  <button
                    className="icon-button"
                    aria-label={`ลบรายการ ${index + 1}`}
                    onClick={() => edit({ items: voucher.items.filter((_, i) => i !== index) })}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <button
            className="text-button"
            disabled={voucher.items.length >= 30}
            onClick={() => edit({ items: [...voucher.items, { description: '', amount: '' }] })}
          >
            <Plus size={16} />
            เพิ่มรายการ
          </button>
          <p className="claim-draft-total">
            รวม <strong>{total === null ? 'รอใส่ยอดให้ครบ' : `${formatSatang(total)} บาท`}</strong>
            {total !== null && <span className="muted">{thaiBahtWords(total)}</span>}
          </p>
          <label className="claim-check">
            <input
              type="checkbox"
              checked={voucher.checked}
              onChange={(event) =>
                setDraft({ ...draft, voucher: { ...voucher, checked: event.target.checked } })
              }
            />
            ตรวจร่างเทียบกับหลักฐานแล้ว
          </label>
          <label className="claim-check">
            <input
              type="checkbox"
              checked={draft.includeVoucher}
              onChange={(event) => setDraft({ ...draft, includeVoucher: event.target.checked })}
            />
            ใส่ร่างนี้ใน PDF รวม
          </label>
          <footer>
            <button className="text-button" disabled={busy} onClick={() => void store('blank-docx')}>
              แบบฟอร์มเปล่า
            </button>
            <button className="primary" disabled={busy} onClick={() => void store('voucher-docx')}>
              <FileText size={16} />
              ดาวน์โหลด Word
            </button>
          </footer>
        </>
      ) : (
        <fieldset className="claim-payment" disabled={busy}>
          <PaymentVoucherForm
            packet={{ ...packet, ...draft }}
            active
            onChange={(disbursement) => setDraft({ ...draft, disbursement })}
            onConfirm={(checked) => setDraft({ ...draft, disbursement: { ...draft.disbursement, checked } })}
            onInclude={(includeDisbursement) => setDraft({ ...draft, includeDisbursement })}
            onImport={() => void store('import')}
            onExport={(format) => void store(format)}
          />
        </fieldset>
      )}
    </Modal>
  );
}
