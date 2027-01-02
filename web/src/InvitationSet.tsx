import { useState } from 'react';
import {
  blankInvitationRecipient,
  invitationSummary,
  type InvitationPresentation,
  type InvitationRecipient,
} from '../../harness/desktop/src/invitation.ts';
import {
  InvitationLinks,
  InvitationRegister,
  invalidInvitationLinks,
} from '../../harness/desktop/src/invitation-links.tsx';
import { registerRows } from './invitation-export.ts';
import { FormAnswerPicker } from './FormAnswerPicker.tsx';
import type { FormAnswers } from './form-answers.ts';
import { Modal } from './components.tsx';
import './invitation.css';

type Values = Record<string, string>;
/** The letter's own fields that a row of the register fills instead, by the row's name for them. */
const PER_LETTER = { number: 'number', recipient: 'recipient', position: 'recipientPosition' } as const;
export const PER_LETTER_FIELDS: ReadonlySet<string> = new Set(Object.values(PER_LETTER));

/** One addressee in the letter's own fields, or one letter per row (Desktop's document-tool-app.tsx). */
export function InvitationRecipients({
  recipients,
  values,
  disabled,
  onChange,
}: {
  recipients: InvitationRecipient[] | undefined;
  values: Values;
  disabled: boolean;
  onChange: (patch: { recipients: InvitationRecipient[] | undefined; values?: Values }) => void;
}) {
  // Moving between modes carries the addressee across instead of leaving a hidden value behind.
  const toMany = () =>
    onChange({
      recipients: [
        {
          ...blankInvitationRecipient(),
          number: (values.number ?? '').slice(0, 160),
          recipient: values.recipient ?? '',
          position: values.recipientPosition ?? '',
        },
      ],
      values: { ...values, number: '', recipient: '', recipientPosition: '' },
    });
  const toOne = () => {
    const row = recipients?.[0];
    onChange({
      recipients: undefined,
      ...(row
        ? {
            values: {
              ...values,
              number: row.number,
              recipient: row.recipient,
              recipientPosition: row.position,
            },
          }
        : {}),
    });
  };
  const many = recipients !== undefined;
  const locked = many && recipients.length > 1;
  return (
    <>
      <fieldset className="invitation-mode" disabled={disabled}>
        <legend>ส่งหนังสือถึง</legend>
        <label>
          <input type="radio" name="invitation-mode" checked={!many} disabled={locked} onChange={toOne} />
          ผู้รับคนเดียว
        </label>
        <label>
          <input type="radio" name="invitation-mode" checked={many} onChange={toMany} />
          หลายหน่วยงาน
        </label>
        {locked && <small className="muted">ลบให้เหลือ 1 ฉบับก่อน จึงกลับไปแบบผู้รับคนเดียวได้</small>}
      </fieldset>
      {many && (
        <InvitationRegister
          recipients={recipients}
          disabled={disabled}
          tracking={false}
          onChange={(next) => onChange({ recipients: next })}
        />
      )}
    </>
  );
}

const summaryText = (invitation: InvitationPresentation) => {
  if (!invitation.recipients?.length) return 'หนังสือ 1 ฉบับ';
  const { letters, respondedLetters, declinedLetters, confirmedSeats } = invitationSummary(
    registerRows(invitation).recipients,
  );
  const answered = respondedLetters + declinedLetters;
  return (
    `หนังสือ ${letters} ฉบับ` + (answered ? ` ตอบแล้ว ${answered} ฉบับ เข้าร่วม ${confirmedSeats} คน` : '')
  );
};

/** The draft's invitation set: how many letters, and its recipients, answers and QR links behind one button. */
export function InvitationSet({
  invitation,
  disabled,
  onSave,
  readAnswers,
  onError,
}: {
  invitation: InvitationPresentation;
  disabled: boolean;
  readAnswers: (link: string) => Promise<FormAnswers>;
  onSave: (value: InvitationPresentation) => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const [editing, setEditing] = useState<InvitationPresentation>();
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await onSave(editing!);
      setEditing(undefined);
    } catch (error) {
      onError(error);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="invitation-set">
      <span className="small muted">{summaryText(invitation)}</span>
      <button type="button" className="quiet" disabled={disabled} onClick={() => setEditing(invitation)}>
        ผู้รับและ QR
      </button>
      {editing && (
        <Modal className="wide" title="ผู้รับและ QR ของหนังสือเชิญ" onClose={() => setEditing(undefined)}>
          <FormAnswerPicker
            invitation={editing}
            disabled={saving}
            readAnswers={readAnswers}
            onChange={(recipients) => setEditing({ ...editing, recipients })}
          />
          <InvitationLinks value={editing} disabled={saving} onChange={setEditing} />
          <footer>
            <button type="button" disabled={saving} onClick={() => setEditing(undefined)}>
              ยกเลิก
            </button>
            <button
              type="button"
              className="primary"
              disabled={saving || invalidInvitationLinks(editing).length > 0}
              onClick={() => void save()}
            >
              บันทึก
            </button>
          </footer>
        </Modal>
      )}
    </div>
  );
}
