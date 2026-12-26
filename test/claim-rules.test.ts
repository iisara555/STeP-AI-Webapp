import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLAIM_CODES,
  CLAIM_TOPICS,
  blankClaim,
  claimCode,
  claimContext,
  claimDate,
  claimDeadline,
  claimFacts,
  claimListItem,
  claimLoose,
  claimPaid,
  claimProgress,
  claimRows,
  claimStep,
  claimTitle,
  claimWarnings,
  finishClaim,
  parseClaim,
  placeSource,
  startClaim,
  suggestClaimCode,
  withClaim,
  type ClaimInfo,
  type ClaimPacket,
} from '../packages/harness-core/src/claim-rules.ts';
import {
  createReceiptPacket,
  parseExpenseCode,
  type PacketDocumentKind,
  type PacketSource,
} from '../harness/desktop/src/receipt-packet.ts';

const day = (iso: string) => new Date(iso + 'T00:00:00Z');
const file = (
  id: string,
  kind: PacketDocumentKind,
  review?: { date: string; total: string },
): PacketSource => ({
  id,
  name: id + '.pdf',
  extension: 'pdf',
  sha256: id,
  bytes: 1,
  pages: [{ number: 1, kind, included: true, checked: false }],
  ...(review
    ? {
        reviewedReceipt: {
          comparedAt: '',
          values: { recipient: 'ร้านตัวอย่าง', description: 'ป้ายไวนิล', ...review },
        },
      }
    : {}),
});
const packet = (
  claim: Partial<ClaimInfo>,
  documents: PacketSource[] = [],
  mode: 'paid' | 'awaiting-payment' = 'paid',
) => withClaim({ ...createReceiptPacket('p', ''), mode, documents }, { ...blankClaim(), ...claim });
const ids = (value: ClaimPacket) => claimRows(value).map((row) => row.id);

test('every AFP code in force is offered once, and each has a place in the picker', () => {
  const codes = CLAIM_CODES.map((item) => item.code);
  assert.equal(new Set(codes).size, codes.length);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19])
    assert.ok(claimCode('A' + n), 'A' + n);
  for (let n = 1; n <= 12; n++) assert.ok(claimCode('B' + n), 'B' + n);
  for (const code of ['BV', 'BV1', 'BV2', 'emergency', 'C']) assert.ok(claimCode(code), code);
  // A10 is retired; AFP moved it to B9.2. Sub-codes that are not listed on their own fall back to their code.
  assert.equal(claimCode('A10')?.code, 'B9.2');
  assert.equal(claimCode('B1.5')?.code, 'B1');
  assert.equal(claimCode('nonsense'), undefined);
  for (const item of CLAIM_CODES) {
    assert.ok(CLAIM_TOPICS[item.topic]);
    if (item.group !== 'C' && item.group !== 'emergency')
      assert.equal(parseExpenseCode(item.code), item.code);
  }
});

test('a sign for a training paid from a loan needs the papers of B1', () => {
  const value = packet({ code: 'B1', use: 'training', money: 'loan' });
  assert.deepEqual(ids(value), ['receipt', 'request', 'report', 'attendance', 'original']);
  assert.equal(value.title, 'ค่าจัดงานอบรม');
  assert.equal(value.guidance.category, 'B');
  assert.equal(value.guidance.finance, 'b_clearance');
  assert.ok(!ids(packet({ code: 'B1', use: 'none', money: 'loan' })).includes('attendance'));
});

test('category A has no approval report; B, BV and emergency do', () => {
  for (const item of CLAIM_CODES) {
    const has = ids(packet({ code: item.code, use: 'none', money: 'reserve' })).includes('report');
    assert.equal(has, ['B', 'BV', 'emergency'].includes(item.group), item.code);
  }
});

test('each code asks for its own papers', () => {
  const rows = (code: string) => ids(packet({ code, use: 'meeting', money: 'reserve' }));
  assert.ok(rows('A1').includes('attendance'));
  assert.deepEqual(rows('A2').slice(2, 4), ['hospitality', 'hospitality_memo']);
  assert.ok(['cv', 'schedule', 'invite', 'acceptance'].every((id) => rows('A7').includes(id)));
  assert.ok(rows('A9.1').includes('folio'));
  assert.ok(rows('A9.2').includes('ticket'));
  assert.ok(rows('B9.2').includes('photo'));
  assert.ok(rows('BV1').includes('bv_reason'));
  assert.ok(rows('emergency').includes('head_approval'));
  assert.deepEqual(rows('C'), []);
});

test('before paying: a loan needs three forms, paying first needs two', () => {
  const rows = (money: ClaimInfo['money']) => ids(packet({ code: 'A7', money }, [], 'awaiting-payment'));
  assert.deepEqual(rows('loan').slice(0, 3), ['loan', 'request', 'proposal']);
  assert.deepEqual(rows('reserve').slice(0, 2), ['request', 'proposal']);
  assert.ok(!rows('reserve').includes('loan'));
  assert.equal(claimDeadline(packet({ code: 'B1' }, [], 'awaiting-payment')), null);
});

test('a cash bill, a certificate or FM-AF-014 is one row; FM-AF-014 also needs the ID copy', () => {
  for (const kind of ['cash_bill', 'abbreviated_tax_invoice', 'employee_certificate'] as const) {
    const value = packet({ code: 'A1', use: 'meeting', money: 'loan' }, [file('a', kind)]);
    assert.equal(claimRows(value)[0].done, true, kind);
    assert.ok(!ids(value).includes('id_copy'));
  }
  assert.ok(ids(packet({ code: 'A1', money: 'loan' }, [file('a', 'receipt_voucher')])).includes('id_copy'));
  // A quotation or a transfer slip proves no payment.
  assert.equal(claimRows(packet({ code: 'A1' }, [file('a', 'transfer_slip')]))[0].done, false);
});

test('the report is due three working days after the receipt, and says when it is late', () => {
  const value = packet({ code: 'B1' }, [file('a', 'receipt', { date: '24/12/2569', total: '1,970.00' })]);
  // Thu 24 Dec 2026 + 3 working days = Tue 29 Dec.
  const open = claimDeadline(value, day('2026-12-25'))!;
  assert.deepEqual([open.state, open.due?.toISOString().slice(0, 10), open.left], ['open', '2026-12-29', 2]);
  assert.equal(claimDeadline(value, day('2026-12-29'))!.state, 'today');
  const late = claimDeadline(value, day('2026-12-31'))!;
  assert.deepEqual([late.state, late.left], ['late', -2]);
  assert.equal(claimDeadline(packet({ code: 'BV1' }, value.documents), day('2026-12-25'))!.days, 3);
  assert.equal(claimDeadline(packet({ code: 'emergency' }, value.documents), day('2026-12-25'))!.days, 5);
  assert.equal(claimDeadline(packet({ code: 'A1' }, value.documents)), null);
  assert.equal(claimDeadline(packet({ code: 'B1' }))!.state, 'ask-date');
  assert.equal(claimListItem(value, day('2026-12-31')).late, true);
});

test('dates as staff type them', () => {
  const today = day('2026-12-25');
  for (const text of [
    '21 ธค 2569',
    '21 ธ.ค. 2569',
    '21/12/2569',
    '21/12/69',
    '21-12-26',
    '๒๑/๑๒/๒๕๖๙',
    '21 ธันวาคม 2569',
  ])
    assert.equal(claimDate(text, today)?.toISOString().slice(0, 10), '2026-12-21', text);
  for (const text of ['', 'เมื่อวาน', '31/2/2569', '21/12/40'])
    assert.equal(claimDate(text, today), null, text);
});

test('several receipts: the first date sets the deadline and the totals add up', () => {
  const value = packet({ code: 'B1' }, [
    file('a', 'receipt', { date: '24/12/2569', total: '6,000' }),
    file('b', 'cash_bill', { date: '22/12/2569', total: '5,000.50' }),
  ]);
  const facts = claimFacts(value);
  assert.equal(facts.date?.toISOString().slice(0, 10), '2026-12-22');
  assert.equal(facts.total, 1_100_050);
  assert.match(claimWarnings(value)[0], /เกินเพดาน 10,000 บาทของหมวด B1/);
});

test('caps: A has none except A19 at 50,000', () => {
  const total = (code: string, amount: string) =>
    claimWarnings(packet({ code, receipt: { seller: '', date: '', total: amount } })).length;
  assert.equal(total('A1', '80000'), 0);
  assert.equal(total('A19', '50000'), 0);
  assert.equal(total('A19', '50000.01'), 1);
  assert.equal(total('BV1', '10000.01'), 1);
  assert.equal(total('emergency', '10001'), 1);
  assert.equal(total('B3', '10000'), 0);
});

test('the receipt suggests a code; an unknown item suggests none', () => {
  assert.equal(suggestClaimCode('ป้ายไวนิล 1x3 เมตร'), 'B1');
  assert.equal(suggestClaimCode('กระดาษ A4 2 รีม, ปากกา 1 กล่อง'), 'B9.1');
  assert.equal(suggestClaimCode('ข้าวกล่อง 20 กล่อง'), 'A1');
  assert.equal(suggestClaimCode('ค่าห้องพัก 1 คืน โรงแรมตัวอย่าง'), 'A9.1');
  assert.equal(suggestClaimCode('จ้างเหมารถตู้พร้อมคนขับ'), 'BV1');
  assert.equal(suggestClaimCode('zzz'), '');
  assert.equal(startClaim(packet({}, [file('a', 'receipt', { date: '', total: '' })])).code, 'B1');
});

test('a file goes to the row it is put in, and only to that row', () => {
  let value = packet({ code: 'A7', money: 'reserve' }, [file('a', 'other'), file('b', 'other')]);
  assert.equal(claimLoose(value).length, 2);
  value = placeSource(value, 'a', 'schedule');
  assert.equal(claimLoose(value).length, 1);
  assert.equal(value.documents[0].pages[0].kind, 'supporting');
  assert.deepEqual(
    claimRows(value)
      .filter((row) => row.done)
      .map((row) => row.id),
    ['schedule'],
  );
  value = placeSource(value, 'b', 'cv');
  assert.equal(value.documents[1].pages[0].kind, 'cv');
});

test('the steps: confirm, papers, done; a removed paper takes "done" back', () => {
  let value = packet({ code: 'A11', money: 'unsure' }, [file('a', 'receipt'), file('b', 'expense_request')]);
  assert.equal(claimStep(value), 'confirm');
  value = withClaim(value, { confirmed: true });
  assert.equal(claimStep(value), 'papers');
  assert.equal(claimProgress(value).missing.length, 0);
  value = finishClaim(value, true);
  assert.equal(claimStep(value), 'done');
  assert.ok(value.documents.every((doc) => doc.pages.every((page) => page.checked)));
  assert.equal(claimStep({ ...value, documents: value.documents.slice(1) }), 'papers');
});

test('after paying, the approved forms become the original set and a new FM-AF-002 is asked for', () => {
  const before = packet(
    { code: 'A7', money: 'loan', confirmed: true },
    [file('l', 'loan_agreement'), file('r', 'expense_request'), file('p', 'project_proposal')],
    'awaiting-payment',
  );
  const paid = claimPaid(before);
  const row = (id: string) => claimRows(paid).find((item) => item.id === id)!;
  assert.equal(paid.mode, 'paid');
  assert.equal(row('original').sources.length, 3);
  assert.equal(row('request').done, false);
  assert.equal(paid.guidance.finance, 'b_clearance');
});

test('skipping approval does not skip the reimbursement form when a claim is paid', () => {
  const before = packet(
    { code: 'A7', money: 'loan', confirmed: true, skipped: ['request', 'schedule'] },
    [],
    'awaiting-payment',
  );
  const paid = claimPaid(before);
  assert.ok(claimProgress(paid).missing.some((row) => row.id === 'request'));
  assert.ok(claimRows(paid).find((row) => row.id === 'schedule')?.skipped);
});

test('a title the person wrote stays; an automatic one follows the answers', () => {
  const first = packet({ code: 'B1', use: 'training' });
  assert.equal(withClaim(first, { use: 'meeting' }).title, 'ค่าจัดงานประชุม');
  assert.equal(withClaim({ ...first, title: 'งานของฉัน' }, { use: 'meeting' }).title, 'งานของฉัน');
  assert.equal(claimTitle(blankClaim()), 'ชุดเอกสารใหม่');
});

test('stored answers keep known values and real files only', () => {
  const good = { ...blankClaim(), code: 'B1', files: { report: ['a', 'gone', 'a'] }, skipped: ['cv', 'cv'] };
  const read = parseClaim(JSON.parse(JSON.stringify(good)), [{ id: 'a' }]);
  assert.deepEqual(read.files, { report: ['a'] });
  assert.deepEqual(read.skipped, ['cv']);
  for (const bad of [
    null,
    [],
    { ...good, code: 'Z9' },
    { ...good, use: 'party' },
    { ...good, money: 'toString' },
    { ...good, skipped: 'cv' },
    { ...good, files: { 'Bad Row': ['a'] } },
    { ...good, receipt: { seller: 'x'.repeat(201) } },
  ])
    assert.throws(() => parseClaim(bad, [{ id: 'a' }]), /INVALID_INPUT/);
});

test('the AI is told every answer, and never that the claim is approved', () => {
  const context = claimContext(
    packet({ code: 'B1', use: 'training', money: 'loan' }, [
      file('a', 'receipt', { date: '24/12/2569', total: '1970' }),
    ]),
    day('2026-12-25'),
  );
  for (const part of [
    'ไม่ต้องถามซ้ำ',
    'หมวด B1',
    'อบรม',
    'ยืมเงินมา',
    '29 ธ.ค. 2569',
    '1,970.00',
    'ห้ามสรุปว่าเบิกได้',
  ])
    assert.ok(context.includes(part), part);
  assert.ok(!context.includes('ร้านตัวอย่าง'));
});
