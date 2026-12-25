import type { ReceiptResult } from '../../packages/harness-core/src/contracts.ts';
import { RECEIPT_BUYER } from '../../packages/harness-core/src/index.ts';

// The receipt page always shows the same six rows, before and after the check. The reader answers with a dozen or
// more free-form fields; this sorts them into the rows. Nothing here decides whether a receipt can be claimed.

export type ReceiptRowId = 'type' | 'buyer' | 'seller' | 'date' | 'items' | 'signature';
/** `none`: this kind of receipt does not carry it, so its absence is neither a pass nor something to fix. */
export type ReceiptRowState = 'ok' | 'look' | 'wrong' | 'none';
export type ReceiptRow = {
  id: ReceiptRowId;
  state: ReceiptRowState;
  text: string;
  /** Positions in `result.checks` that this row covers. */
  checks: number[];
};
type Check = ReceiptResult['checks'][number];

export const RECEIPT_ROWS: { id: ReceiptRowId; label: string; hint: string }[] = [
  { id: 'type', label: 'ประเภทเอกสาร', hint: 'ใบกำกับภาษี ใบเสร็จ หรือบิลเงินสด' },
  { id: 'buyer', label: 'ผู้ซื้อ', hint: 'ชื่อ ที่อยู่ และเลขภาษีของอุทยานฯ' },
  { id: 'seller', label: 'ผู้ขาย', hint: 'ชื่อร้าน ที่อยู่ และเลขภาษี' },
  { id: 'date', label: 'วันที่', hint: 'วันที่ในใบเสร็จ' },
  { id: 'items', label: 'รายการและยอดเงิน', hint: 'ซื้ออะไร รวมเท่าไร' },
  { id: 'signature', label: 'ลายเซ็นผู้รับเงิน', hint: 'มีคนเซ็นรับเงิน' },
];

export const RECEIPT_TYPES: Record<ReceiptResult['document_type'], string> = {
  full_tax_invoice: 'ใบเสร็จรับเงิน/ใบกำกับภาษีแบบเต็มรูป',
  abbreviated_tax_invoice: 'ใบเสร็จรับเงิน/ใบกำกับภาษีอย่างย่อ',
  cash_bill: 'บิลเงินสด',
  general_receipt: 'ใบเสร็จรับเงินทั่วไป',
  unknown: 'ยังระบุประเภทไม่ได้',
};
export const RECEIPT_SIGNATURES: Record<ReceiptResult['signature'], string> = {
  present: 'พบรอยลายเซ็น',
  absent: 'ไม่พบลายเซ็น',
  uncertain: 'ยังดูไม่ออก',
};

/** The row a field belongs to. A field that fits none goes with the document itself, so no flag is ever hidden. */
export function receiptRowOf(field: string): ReceiptRowId {
  if (/ลายเซ็น|ลายมือชื่อ|signature/i.test(field)) return 'signature';
  if (/ผู้ซื้อ|ผู้รับบริการ|ลูกค้า|STeP|buyer|customer/i.test(field)) return 'buyer';
  if (/ผู้ขาย|ร้าน|ผู้ออก|ผู้ให้บริการ|ผู้รับเงิน|ผู้เสียภาษี|seller|merchant|vendor|tax id/i.test(field))
    return 'seller';
  if (/วันที่|date/i.test(field)) return 'date';
  if (/รายการ|สินค้า|บริการ|ยอด|จำนวนเงิน|ราคา|ภาษีมูลค่าเพิ่ม|vat|total|amount|item/i.test(field))
    return 'items';
  return 'type';
}

const filled = (check?: Check) => check?.value?.trim() || '';

function buyerMatches(field: string, value: string) {
  if (/เลข.*ภาษี|tax/i.test(field)) return value.replace(/\D/g, '') === RECEIPT_BUYER.taxId;
  if (/ที่อยู่|address/i.test(field)) return true;
  return value.includes('อุทยานวิทยาศาสตร์') && /เชียงใหม่|มช/.test(value);
}

/**
 * Fields this kind of receipt may leave out. A till slip (abbreviated tax invoice) names no buyer, and a cash bill
 * often has no tax number or running number; AFP takes both as proof of payment for food
 * (harness/docs/knowledge/afp-category-a.md, A1). A receipt must carry the seller's tax number and its own number
 * whether or not the shop is in VAT (Revenue Code section 105 bis). Something printed but wrong is still flagged.
 */
function mayBeLeftOut(type: ReceiptResult['document_type'], field: string) {
  if (type === 'full_tax_invoice' || type === 'unknown') return false;
  const row = receiptRowOf(field);
  if (/ภาษีมูลค่าเพิ่ม|vat/i.test(field)) return true;
  if (row === 'buyer') return type === 'abbreviated_tax_invoice' || !/ชื่อ|name/i.test(field);
  return type === 'cash_bill' && /เลข.*ภาษี|tax id|เลขที่(?:เอกสาร|ใบ)/i.test(field);
}

function checkState(
  type: ReceiptResult['document_type'],
  check: Check,
  before: Check | undefined,
  compared: boolean,
): ReceiptRowState {
  const value = filled(check);
  if (!value && check.status !== 'mismatch' && mayBeLeftOut(type, check.field)) return 'ok';
  // A person's correction settles a flag, except a buyer that still is not STeP.
  if (value && before && before.field === check.field && filled(before) !== value)
    return receiptRowOf(check.field) === 'buyer' && !buyerMatches(check.field, value) ? 'wrong' : 'ok';
  if (check.status === 'mismatch' || check.status === 'missing') return 'wrong';
  if (!value) return 'look';
  return check.status === 'uncertain' && !compared ? 'look' : 'ok';
}

const problem = (check: Check) =>
  check.status === 'mismatch'
    ? `${check.field}ไม่ตรง`
    : check.status === 'uncertain' && filled(check)
      ? `${check.field}อ่านไม่ชัด`
      : `ไม่พบ${check.field}`;

const checkIsBlank = (check: Check) => !filled(check) && check.status !== 'mismatch';
const isName = (check: Check) => /ชื่อ|name|^(ผู้ซื้อ|ผู้ขาย|ร้านค้า)$/i.test(check.field);

/**
 * The six rows for one reading. `original` is what the reader said, so a corrected field can be told apart;
 * `compared` is true once the person has compared the receipt with its original and saved.
 */
export function receiptRows(result: ReceiptResult, original?: ReceiptResult, compared = false): ReceiptRow[] {
  const slip = result.document_type === 'abbreviated_tax_invoice';
  return RECEIPT_ROWS.map(({ id }) => {
    const checks = result.checks.flatMap((check, i) => (receiptRowOf(check.field) === id ? [i] : []));
    if (slip && id === 'signature' && result.signature !== 'present')
      return { id, checks, state: 'none', text: 'ใบอย่างย่อไม่มีช่องลายเซ็น' };
    if (slip && id === 'buyer' && checks.every((i) => checkIsBlank(result.checks[i])))
      return { id, checks, state: 'none', text: 'ใบอย่างย่อไม่มีชื่อผู้ซื้อ' };
    if (id === 'signature')
      return {
        id,
        checks,
        state: result.signature === 'present' ? 'ok' : result.signature === 'absent' ? 'wrong' : 'look',
        text: RECEIPT_SIGNATURES[result.signature],
      };

    const states = checks.map((i) =>
      checkState(result.document_type, result.checks[i], original?.checks[i], compared),
    );
    const flagged = checks.filter((_, n) => states[n] !== 'ok').map((i) => result.checks[i]);
    const known = checks.map((i) => result.checks[i]).filter(filled);
    const main =
      id === 'type'
        ? RECEIPT_TYPES[result.document_type]
        : filled(known.find(isName) || known.find((c) => /รายการ|item/i.test(c.field)) || known[0]);
    const unknownType = id === 'type' && result.document_type === 'unknown';
    const state: ReceiptRowState = states.includes('wrong')
      ? 'wrong'
      : states.includes('look') || unknownType || (id !== 'type' && !checks.length)
        ? 'look'
        : 'ok';
    const wrongBuyer = id === 'buyer' && flagged.find((c) => isName(c) && filled(c));
    const text = wrongBuyer
      ? `ในใบเป็น “${filled(wrongBuyer)}” ต้องเป็น ${RECEIPT_BUYER.name}`
      : [main, ...flagged.slice(0, 2).map(problem), flagged.length > 2 ? `อีก ${flagged.length - 2} จุด` : '']
          .filter(Boolean)
          .join(' · ');
    return { id, state, text: text || 'ยังไม่มีข้อมูล', checks };
  });
}

/** A cash bill that does not say who was paid by number: Finance may want more proof of the payee. */
export const billNeedsPayeeProof = (result: ReceiptResult) =>
  result.document_type === 'cash_bill' &&
  !result.checks.some(
    (c) => receiptRowOf(c.field) === 'seller' && /เลข.*ภาษี|tax id/i.test(c.field) && filled(c),
  );

/** What the heading, the Finance question and the claim packet need, by meaning rather than by exact field name. */
export function receiptFacts(result: ReceiptResult) {
  const find = (row: ReceiptRowId, field: RegExp) =>
    filled(result.checks.find((c) => receiptRowOf(c.field) === row && field.test(c.field) && filled(c)));
  return {
    merchant: find('seller', /ชื่อ|name|merchant|^(ผู้ขาย|ร้านค้า|ผู้รับเงิน)$|ผู้ออก/i),
    number: find('type', /เลขที่|number|no\b/i),
    date: find('date', /./),
    items: find('items', /รายการ|สินค้า|บริการ|item/i),
    total:
      find('items', /^(?!.*ก่อน).*(?:ยอดรวม|ยอดสุทธิ|รวมทั้งสิ้น|จำนวนเงินรวม|total)/i) ||
      find('items', /ยอด|จำนวนเงิน|amount/i),
  };
}
