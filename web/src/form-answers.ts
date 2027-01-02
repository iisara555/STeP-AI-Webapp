// Answers from a Google Form, matched to the register of an invitation letter (InvitationSet.tsx). Fixed rules, no AI:
// the guests' names stay between Google and this page, and the employee sees every match before it is saved.
import type { InvitationRecipient, InvitationRsvpStatus } from '../../harness/desktop/src/invitation.ts';

/** What the Gateway reads from Google (server/src/google-forms.ts), oldest answer first. */
export type FormAnswers = {
  questions: { id: string; title: string; options?: string[] }[];
  answers: { at: string; email?: string; values: Record<string, string> }[];
  /** The form has more answers than were read. */
  more: boolean;
};
/** One person's latest answer. `status` is null when they did not say clearly whether they come. */
export type FormAnswer = {
  person: string;
  organization: string;
  status: Exclude<InvitationRsvpStatus, 'pending'> | null;
  count: number;
};
/** The row each answer goes to, or NO_ROW. */
export const NO_ROW = -1;

const ORGANIZATION = /หน่วยงาน|องค์กร|บริษัท|สังกัด|สถาบัน|organi[sz]ation|company/i;
const NAME = /ชื่อ|name/i;
const COUNT = /จำนวน|กี่คน|กี่ท่าน|how many|number of/i;
const COMPANIONS = /ติดตาม|guest/i;
const ATTEND = /เข้าร่วม|มาร่วม|ร่วมงาน|ตอบรับ|มาไหม|มาได้|attend|join|rsvp/i;
const DECLINED = /ไม่|ขัดข้อง|ปฏิเสธ|\bno\b|\bnot\b|declin/i;

function statusOf(answer: string): FormAnswer['status'] {
  const text = answer.replace(/ไม่ขัดข้อง/g, 'เข้าร่วม');
  if (!text || /แน่ใจ|อาจ|รอยืนยัน|maybe|not sure|tentative/i.test(text)) return null;
  if (/ผู้แทน|ตัวแทน|delegate|representative/i.test(text) && !/ไม่(?:ส่ง|มอบ|มี)/.test(text))
    return 'delegate';
  return DECLINED.test(text) ? 'declined' : 'confirmed';
}

/** The first whole number in an answer such as "๒ คน". */
function numberIn(text: string) {
  const digits = /\d+/.exec(text.replace(/[๐-๙]/g, (d) => String(d.charCodeAt(0) - 0x0e50)));
  return digits ? Math.min(Number(digits[0]), 500) : undefined;
}
// A comma separates the names in the register, so a name cannot hold one.
const oneLine = (text: string) =>
  text
    .replace(/[\s,\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, 200);

/** The latest answer of each person, in the words of the register. */
export function readAnswers({ questions, answers }: FormAnswers): FormAnswer[] {
  const organization = questions.filter((q) => !q.options && ORGANIZATION.test(q.title));
  const name = questions.find((q) => !q.options && NAME.test(q.title) && !organization.includes(q));
  const attend = questions.find(
    (q) => q.options?.some((o) => DECLINED.test(o)) && ATTEND.test([q.title, ...q.options].join(' ')),
  );
  const count = questions.find((q) => COUNT.test(q.title));
  const people = new Map<string, FormAnswer>();
  answers.forEach(({ values, email }, index) => {
    const person = oneLine((name && values[name.id]) || email || '');
    const from = oneLine(organization.map((q) => values[q.id] ?? '').join(' '));
    const number = count && numberIn(values[count.id] ?? '');
    const key = plain(person) + '|' + plain(from);
    people.set(key === '|' ? String(index) : key, {
      person,
      organization: from,
      // A form that never asks whether they come is a registration: answering it is coming.
      status: attend ? statusOf(values[attend.id] ?? '') : 'confirmed',
      count: count && COMPANIONS.test(count.title) ? Math.min((number ?? 0) + 1, 500) : number || 1,
    });
  });
  return [...people.values()];
}

export const answerName = (answer: FormAnswer) => answer.person || answer.organization || 'ไม่ระบุชื่อ';

/** A name without its title, spaces and punctuation, as people write the same name differently. */
const plain = (text: string) =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replace(/(^|\s)(?:เรียน\s+)?(?:คุณ|นางสาว|นาง|นาย|น\.ส\.|(?:ผศ|รศ|ศ|ดร)\.)+\s*/g, '$1')
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const same = (a: string, b: string) => {
  const [x, y] = [plain(a), plain(b)];
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x)));
};
const attendeesOf = (row: InvitationRecipient) => row.attendees.split(',').map((name) => name.trim());

/** The one row that fits an answer best; none when nothing fits or two fit equally. */
function rowOf(rows: InvitationRecipient[], answer: FormAnswer) {
  const { person, organization } = answer;
  const scores = rows.map((row): number => {
    if (attendeesOf(row).includes(answerName(answer))) return 3;
    if (same(person, row.recipient)) return 2;
    return same(organization, row.position) || same(organization, row.recipient) ? 1 : 0;
  });
  const best = Math.max(0, ...scores);
  return best && scores.filter((s) => s === best).length === 1 ? scores.indexOf(best) : NO_ROW;
}

/** The register with each chosen row's answers added up. Rows that no answer was put in stay as they are. */
export function mergeAnswers(
  rows: InvitationRecipient[],
  answers: FormAnswer[],
  picks: number[],
): InvitationRecipient[] {
  return rows.map((row, index) => {
    const given = answers.filter((a, i) => picks[i] === index && a.status);
    if (!given.length) return row;
    const coming = given.filter((a) => a.status !== 'declined');
    let attendees = '';
    for (const name of new Set((coming.length ? coming : given).map(answerName))) {
      const next = attendees ? attendees + ', ' + name : name;
      if (next.length > 500) break;
      attendees = next;
    }
    return {
      ...row,
      status: !coming.length
        ? 'declined'
        : coming.some((a) => a.status === 'confirmed')
          ? 'confirmed'
          : 'delegate',
      // More people than seats is kept: the register marks it for the employee to settle.
      confirmedSeats: Math.min(
        coming.reduce((sum, a) => sum + a.count, 0),
        500,
      ),
      attendees,
    };
  });
}

/**
 * Where each answer probably belongs, and which ones the register already holds. A row that someone filled in by hand
 * is never offered for replacement by itself.
 */
export function suggestRows(rows: InvitationRecipient[], answers: FormAnswer[]) {
  const fits = answers.map((answer) => (answer.status ? rowOf(rows, answer) : NO_ROW));
  const merged = mergeAnswers(rows, answers, fits);
  const held = rows.map(
    (row, i) =>
      row.status === merged[i].status &&
      row.confirmedSeats === merged[i].confirmedSeats &&
      row.attendees === merged[i].attendees,
  );
  const open = rows.map((row, i) => {
    const names = answers.flatMap((a, n) => (fits[n] === i ? [answerName(a)] : []));
    return row.status === 'pending' || held[i] || attendeesOf(row).every((name) => names.includes(name));
  });
  return {
    picks: fits.map((row) => (row !== NO_ROW && open[row] ? row : NO_ROW)),
    done: fits.map((row) => row !== NO_ROW && held[row]),
  };
}
