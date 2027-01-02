import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeAnswers, readAnswers, suggestRows, type FormAnswers } from '../web/src/form-answers.ts';
import { blankInvitationRecipient, type InvitationRecipient } from '../harness/desktop/src/invitation.ts';

const QUESTIONS = [
  { id: 'n', title: 'ชื่อ' },
  { id: 'o', title: 'หน่วยงาน' },
  { id: 'a', title: 'จะมาร่วมไหม', options: ['มาร่วม', 'ส่งผู้แทน', 'ไม่แน่ใจ', 'ไม่สะดวก'] },
  { id: 'f', title: 'แพ้อาหารไหม', options: ['แพ้', 'ไม่แพ้'] },
  { id: 'c', title: 'จำนวนผู้เข้าร่วม' },
];
const form = (...rows: [string, string, string, string?][]): FormAnswers => ({
  questions: QUESTIONS,
  answers: rows.map(([n, o, a, c], i) => ({
    at: `2027-01-0${i + 1}T00:00:00Z`,
    values: { n, o, a, f: 'ไม่แพ้', ...(c ? { c } : {}) },
  })),
  more: false,
});
const row = (recipient: string, position = '', more: Partial<InvitationRecipient> = {}) => ({
  ...blankInvitationRecipient(),
  recipient,
  position,
  ...more,
});
const fill = (rows: InvitationRecipient[], data: FormAnswers) => {
  const answers = readAnswers(data);
  const { picks } = suggestRows(rows, answers);
  return mergeAnswers(rows, answers, picks);
};

test('an answer is filled into the row of the same person or organization', () => {
  const rows = [
    row('คุณหนึ่ง สังเคราะห์'),
    row('ผู้อำนวยการ', 'บริษัท สอง จำกัด', { seats: 3 }),
    row('นายสาม ตัวอย่าง', 'สมาคมสาม'),
  ];
  const next = fill(
    rows,
    form(
      ['นาย หนึ่ง  สังเคราะห์', '', 'มาร่วม'],
      ['คุณผู้แทน', 'บริษัทสอง จำกัด', 'ส่งผู้แทน', '๒ คน'],
      ['สาม ตัวอย่าง', 'สมาคมสาม', 'ไม่สะดวก', '1'],
    ),
  );
  assert.deepEqual(
    next.map(({ status, confirmedSeats, attendees }) => [status, confirmedSeats, attendees]),
    [
      ['confirmed', 1, 'นาย หนึ่ง สังเคราะห์'],
      ['delegate', 2, 'คุณผู้แทน'],
      ['declined', 0, 'สาม ตัวอย่าง'],
    ],
  );
  assert.equal(rows[0].status, 'pending', 'the register given is not changed');
});

test('an answer that fits no row, or fits two, is left for the person to place', () => {
  const rows = [row('คุณหนึ่ง', 'หน่วยงานร่วม'), row('คุณสอง', 'หน่วยงานร่วม')];
  const answers = readAnswers(form(['คนนอก', 'ที่อื่น', 'มาร่วม'], ['คนที่สาม', 'หน่วยงานร่วม', 'มาร่วม']));
  assert.deepEqual(suggestRows(rows, answers).picks, [-1, -1]);
  // Placed by hand once, it is recognized the next time.
  const placed = mergeAnswers(rows, answers, [1, -1]);
  assert.equal(placed[1].attendees, 'คนนอก');
  assert.deepEqual(suggestRows(placed, answers), { picks: [1, -1], done: [true, false] });
});

test('people of one organization add up, and a second answer by the same person replaces the first', () => {
  const rows = [row('', 'บริษัท หนึ่ง จำกัด', { seats: 2 })];
  const org = 'บริษัท หนึ่ง จำกัด';
  const first = fill(rows, form(['คุณเอ', org, 'มาร่วม'], ['คุณบี', org, 'มาร่วม']));
  assert.deepEqual([first[0].confirmedSeats, first[0].attendees], [2, 'คุณเอ, คุณบี']);
  const later = form(['คุณเอ', org, 'มาร่วม'], ['คุณบี', org, 'มาร่วม'], ['คุณเอ', org, 'ไม่สะดวก']);
  const second = fill(first, later);
  assert.deepEqual(
    [second[0].status, second[0].confirmedSeats, second[0].attendees],
    ['confirmed', 1, 'คุณบี'],
  );
  assert.deepEqual(suggestRows(second, readAnswers(later)).done, [true, true]);
});

test('what staff recorded by hand is not replaced unless they choose it', () => {
  const rows = [row('คุณหนึ่ง', '', { status: 'confirmed', confirmedSeats: 1, attendees: 'โทรยืนยันแล้ว' })];
  const answers = readAnswers(form(['คุณหนึ่ง', '', 'ไม่สะดวก']));
  assert.deepEqual(suggestRows(rows, answers), { picks: [-1], done: [false] });
  assert.equal(mergeAnswers(rows, answers, [0])[0].status, 'declined');
});

test('an unsure answer is not counted either way; a form that only registers people counts as coming', () => {
  const rows = [row('คุณหนึ่ง')];
  const unsure = readAnswers(form(['คุณหนึ่ง', '', 'ไม่แน่ใจ']));
  assert.equal(unsure[0].status, null);
  assert.deepEqual(suggestRows(rows, unsure).picks, [-1]);
  const registration: FormAnswers = {
    questions: [
      { id: 'n', title: 'ชื่อ-สกุล' },
      { id: 'g', title: 'จำนวนผู้ติดตาม' },
    ],
    answers: [{ at: '2027-01-01T00:00:00Z', values: { n: 'หนึ่ง', g: '2' } }],
    more: false,
  };
  assert.deepEqual(readAnswers(registration), [
    { person: 'หนึ่ง', organization: '', status: 'confirmed', count: 3 },
  ]);
  const notBusy = {
    ...form(),
    questions: [{ id: 'a', title: 'เข้าร่วมงาน', options: ['ไม่ขัดข้อง', 'ขัดข้อง'] }],
  };
  notBusy.answers = ['ไม่ขัดข้อง', 'ขัดข้อง'].map((a) => ({ at: '', values: { a } as any }));
  assert.deepEqual(
    readAnswers(notBusy).map((x) => x.status),
    ['confirmed', 'declined'],
  );
});
