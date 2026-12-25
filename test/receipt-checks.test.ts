import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ReceiptResult } from '../packages/harness-core/src/contracts.ts';
import { RECEIPT_BUYER } from '../packages/harness-core/src/index.ts';
import {
  billNeedsPayeeProof,
  RECEIPT_ROWS,
  receiptFacts,
  receiptRowOf,
  receiptRows,
} from '../web/src/receipt-checks.ts';

type Checks = ReceiptResult['checks'];
const reading = (checks: Checks, more: Partial<ReceiptResult> = {}): ReceiptResult => ({
  document_type: 'general_receipt',
  complete: 'uncertain',
  signature: 'present',
  checks,
  next_steps: [],
  warnings: [],
  ...more,
});
const found = (field: string, value: string): Checks[number] => ({
  field,
  value,
  status: 'found',
  evidence: null,
});
const rowOf = (result: ReceiptResult, id: string, original?: ReceiptResult, compared?: boolean) =>
  receiptRows(result, original, compared).find((row) => row.id === id)!;

test('every field the reader is asked for lands in its own row', () => {
  const expected: Record<string, string> = {
    เลขที่เอกสาร: 'type',
    ชื่อผู้ซื้อ: 'buyer',
    ที่อยู่ผู้ซื้อ: 'buyer',
    เลขภาษีผู้ซื้อ: 'buyer',
    ชื่อผู้ขาย: 'seller',
    ที่อยู่ผู้ขาย: 'seller',
    เลขภาษีผู้ขาย: 'seller',
    เลขประจำตัวผู้เสียภาษี: 'seller',
    วันที่: 'date',
    'รายการสินค้า/บริการ': 'items',
    ยอดรวม: 'items',
    ภาษีมูลค่าเพิ่ม: 'items',
    ลายเซ็นผู้รับเงิน: 'signature',
  };
  for (const [field, row] of Object.entries(expected)) assert.equal(receiptRowOf(field), row, field);
});

test('no field is ever dropped, and an unknown flagged field still raises a row', () => {
  const result = reading([
    found('ชื่อผู้ขาย', 'ร้านตัวอย่าง'),
    { field: 'ตราประทับ', value: null, status: 'missing', evidence: null },
  ]);
  const rows = receiptRows(result);
  assert.deepEqual(
    rows.map((row) => row.id),
    RECEIPT_ROWS.map((row) => row.id),
  );
  assert.deepEqual(rows.flatMap((row) => row.checks).sort(), [0, 1]);
  assert.equal(rows[0].state, 'wrong');
  assert.match(rows[0].text, /ไม่พบตราประทับ/);
});

test('a row nobody read asks for a look instead of passing', () => {
  const rows = receiptRows(reading([], { signature: 'uncertain' }));
  assert.deepEqual(
    rows.map((row) => row.state),
    ['ok', 'look', 'look', 'look', 'look', 'look'],
  );
});

test('a wrong buyer names the buyer it must be, and only that name clears it', () => {
  const original = reading([
    { field: 'ชื่อผู้ซื้อ', value: 'สำนักงานตัวอย่าง', status: 'mismatch', evidence: null },
  ]);
  const row = rowOf(original, 'buyer');
  assert.equal(row.state, 'wrong');
  assert.ok(row.text.includes('สำนักงานตัวอย่าง') && row.text.includes(RECEIPT_BUYER.name));
  const edit = (value: string) => reading([{ ...original.checks[0], value }]);
  assert.equal(rowOf(edit('บริษัทอื่น'), 'buyer', original).state, 'wrong');
  assert.equal(rowOf(edit(RECEIPT_BUYER.name), 'buyer', original).state, 'ok');
  // Comparing with the original does not make a wrong buyer right.
  assert.equal(rowOf(original, 'buyer', original, true).state, 'wrong');
});

test('an unclear value is settled by comparing it with the original; an empty one is not', () => {
  const unclear = reading([{ field: 'วันที่', value: '12/12/2569', status: 'uncertain', evidence: null }]);
  assert.equal(rowOf(unclear, 'date', unclear).state, 'look');
  assert.equal(rowOf(unclear, 'date', unclear, true).state, 'ok');
  const empty = reading([{ field: 'วันที่', value: null, status: 'uncertain', evidence: null }]);
  assert.equal(rowOf(empty, 'date', empty, true).state, 'look');
});

test('facts come from the right side of the receipt', () => {
  const facts = receiptFacts(
    reading([
      found('ชื่อผู้ซื้อ', RECEIPT_BUYER.name),
      found('ชื่อผู้ขาย', 'ร้านตัวอย่าง'),
      found('เลขที่เอกสาร', 'INV-1'),
      found('วันที่', '1/1/2569'),
      found('รายการสินค้า/บริการ', 'กระดาษ'),
      found('ยอดรวมก่อนภาษี', '100.00'),
      found('ยอดรวม', '107.00'),
    ]),
  );
  assert.deepEqual(facts, {
    merchant: 'ร้านตัวอย่าง',
    number: 'INV-1',
    date: '1/1/2569',
    items: 'กระดาษ',
    total: '107.00',
  });
});

const absent = (field: string): Checks[number] => ({ field, value: null, status: 'missing', evidence: null });
const stateOf = (result: ReceiptResult) =>
  Object.fromEntries(receiptRows(result).map((row) => [row.id, row.state]));
const shop = (sellerTaxId: Checks[number]) => [
  found('ชื่อผู้ขาย', 'ร้านตัวอย่าง'),
  found('ที่อยู่ผู้ขาย', 'เชียงใหม่'),
  sellerTaxId,
  found('วันที่', '1/12/2569'),
  found('รายการสินค้า/บริการ', 'น้ำดื่ม'),
  found('ยอดรวม', '70.00'),
  absent('ภาษีมูลค่าเพิ่ม'),
  absent('ที่อยู่ผู้ซื้อ'),
  absent('เลขภาษีผู้ซื้อ'),
];

test('a convenience-store slip is not marked wrong for the buyer and signature it never carries', () => {
  const slip = (buyer: Checks[number], more: Partial<ReceiptResult> = {}) =>
    reading([...shop(found('เลขภาษีผู้ขาย', '0000000000000')), buyer], {
      document_type: 'abbreviated_tax_invoice',
      signature: 'absent',
      ...more,
    });
  const plain = slip(absent('ชื่อผู้ซื้อ'));
  assert.deepEqual(stateOf(plain), {
    type: 'ok',
    buyer: 'none',
    seller: 'ok',
    date: 'ok',
    items: 'ok',
    signature: 'none',
  });
  // Its seller tax number is still needed, and a buyer that is printed must be the right one.
  const noTaxId = reading(shop(absent('เลขภาษีผู้ขาย')), { document_type: 'abbreviated_tax_invoice' });
  assert.equal(stateOf(noTaxId).seller, 'wrong');
  const other = slip({ field: 'ชื่อผู้ซื้อ', value: 'คนอื่น', status: 'mismatch', evidence: null });
  assert.equal(stateOf(other).buyer, 'wrong');
  // Saying it is a full tax invoice brings every requirement back.
  const full = stateOf({ ...plain, document_type: 'full_tax_invoice' });
  assert.deepEqual([full.buyer, full.items, full.signature], ['wrong', 'wrong', 'wrong']);
});

test('a cash bill needs no tax numbers but still needs the buyer name and the signature', () => {
  const bill = (buyer: Checks[number], signature: ReceiptResult['signature']) =>
    stateOf(
      reading([...shop(absent('เลขภาษีผู้ขาย')), absent('เลขที่เอกสาร'), buyer], {
        document_type: 'cash_bill',
        signature,
      }),
    );
  assert.deepEqual(
    new Set(Object.values(bill(found('ชื่อผู้ซื้อ', RECEIPT_BUYER.name), 'present'))),
    new Set(['ok']),
  );
  const incomplete = bill(absent('ชื่อผู้ซื้อ'), 'absent');
  assert.deepEqual([incomplete.buyer, incomplete.signature], ['wrong', 'wrong']);
});

test('a plain receipt must carry the seller tax number and its own number, in VAT or not', () => {
  const buyer = found('ชื่อผู้ซื้อ', RECEIPT_BUYER.name);
  const good = [...shop(found('เลขภาษีผู้ขาย', '0000000000000')), found('เลขที่เอกสาร', 'R-1'), buyer];
  assert.deepEqual(new Set(Object.values(stateOf(reading(good)))), new Set(['ok']));
  const bare = stateOf(reading([...shop(absent('เลขภาษีผู้ขาย')), absent('เลขที่เอกสาร'), buyer]));
  assert.deepEqual([bare.type, bare.seller], ['wrong', 'wrong']);
});

test('only a cash bill without the seller tax number suggests more proof of the payee', () => {
  const missing = shop(absent('เลขภาษีผู้ขาย'));
  assert.equal(billNeedsPayeeProof(reading(missing, { document_type: 'cash_bill' })), true);
  assert.equal(billNeedsPayeeProof(reading(missing)), false);
  const numbered = shop(found('เลขภาษีผู้ขาย', '0000000000000'));
  assert.equal(billNeedsPayeeProof(reading(numbered, { document_type: 'cash_bill' })), false);
});
