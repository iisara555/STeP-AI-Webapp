import { useState } from 'react';
import { INVITATION_RSVP_LABELS, type InvitationPresentation } from '../../harness/desktop/src/invitation.ts';
import { errorView } from '../../packages/harness-core/src/index.ts';
import {
  answerName,
  mergeAnswers,
  NO_ROW,
  readAnswers as readPeople,
  suggestRows,
  type FormAnswer,
  type FormAnswers,
} from './form-answers.ts';

const GOOGLE_FORM = /^https:\/\/(?:docs\.google\.com\/forms\/|forms\.gle\/)/;
const PERMISSION = 'เปิด "สร้างและแก้ไขเอกสาร Docs, Sheets, Slides, Forms และ Drive" ที่การตั้งค่า Google';
type Rows = NonNullable<InvitationPresentation['recipients']>;
/** `rows` is the register the picks count in: once it is edited below, they may point at the wrong letter. */
type Loaded = { rows: Rows; answers: FormAnswer[]; picks: number[]; done: boolean[]; more: boolean };

const said = ({ status, count }: FormAnswer) =>
  status
    ? INVITATION_RSVP_LABELS[status] + (status === 'declined' ? '' : ` ${count} คน`)
    : 'ตอบไม่ชัดว่าจะมาหรือไม่';

/** Answers from the letter's Google Form, each with the row it goes to, put in the register only when confirmed. */
export function FormAnswerPicker({
  invitation: { rsvpUrl, recipients = [] },
  disabled,
  readAnswers,
  onChange,
}: {
  invitation: InvitationPresentation;
  disabled: boolean;
  readAnswers: (link: string) => Promise<FormAnswers>;
  onChange: (recipients: Rows) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [read, setLoaded] = useState<Loaded>();
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState('');
  const loaded = read?.rows === recipients ? read : undefined;
  if (!recipients.length || !GOOGLE_FORM.test(rsvpUrl)) return null;

  const load = async () => {
    setLoading(true);
    setNote('');
    setFailure('');
    setLoaded(undefined);
    try {
      const form = await readAnswers(rsvpUrl);
      const answers = readPeople(form);
      const { picks, done } = suggestRows(recipients, answers);
      if (!answers.length) setNote('ยังไม่มีคำตอบในฟอร์มนี้');
      else if (done.every(Boolean)) setNote(`คำตอบทั้ง ${answers.length} รายการอยู่ในทะเบียนแล้ว`);
      else setLoaded({ rows: recipients, answers, picks, done, more: form.more });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      const view = errorView(code);
      setFailure(`${view.title} ${code === 'GOOGLE_SCOPE_MISSING' ? PERMISSION : view.detail}`);
    } finally {
      setLoading(false);
    }
  };
  const chosen = loaded?.picks.filter((row, i) => row !== NO_ROW && !loaded.done[i]).length ?? 0;
  const apply = () => {
    onChange(mergeAnswers(recipients, loaded!.answers, loaded!.picks));
    setNote(`ใส่คำตอบ ${chosen} รายการแล้ว กด "บันทึก" เพื่อเก็บไว้`);
    setLoaded(undefined);
  };
  return (
    <div className="form-answers">
      <button type="button" disabled={disabled || loading} onClick={() => void load()}>
        {loading ? 'กำลังดึงคำตอบ…' : 'ดึงคำตอบจาก Google Forms'}
      </button>
      {note && (
        <p className="small muted" role="status">
          {note}
        </p>
      )}
      {failure && (
        <p className="small error" role="alert">
          {failure}
        </p>
      )}
      {loaded && (
        <>
          {loaded.more && <p className="small muted">ฟอร์มนี้มีคำตอบเกิน 1,000 รายการ แสดงเฉพาะส่วนแรก</p>}
          <ul>
            {loaded.answers.map((answer, index) =>
              loaded.done[index] ? null : (
                <li key={index}>
                  <span>
                    <strong>{answerName(answer)}</strong>
                    {answer.person && answer.organization && <small>{answer.organization}</small>}
                    <small>{said(answer)}</small>
                  </span>
                  <select
                    aria-label={`ใส่คำตอบของ ${answerName(answer)} ในหนังสือฉบับที่`}
                    value={loaded.picks[index]}
                    disabled={disabled || !answer.status}
                    onChange={(e) =>
                      setLoaded({
                        ...loaded,
                        picks: loaded.picks.map((row, i) => (i === index ? Number(e.target.value) : row)),
                      })
                    }
                  >
                    <option value={NO_ROW}>ไม่ใส่ในทะเบียน</option>
                    {recipients.map((row, i) => (
                      <option key={i} value={i}>
                        {`${i + 1}. ${row.recipient || row.position || 'ยังไม่ระบุผู้รับ'}`}
                        {row.status === 'pending' ? '' : ` (${INVITATION_RSVP_LABELS[row.status]})`}
                      </option>
                    ))}
                  </select>
                </li>
              ),
            )}
          </ul>
          <button type="button" className="primary" disabled={disabled || !chosen} onClick={apply}>
            ใส่ในทะเบียน {chosen} รายการ
          </button>
        </>
      )}
    </div>
  );
}
