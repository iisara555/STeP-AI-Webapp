// The reply on an email card, answered from the card itself: the AI's draft is text the person edits, a tone button
// rewrites it, and Gmail gets it as a draft or a sent reply. Every step can be taken back while it still matters: a
// draft is deleted again, and a send waits MAIL_SEND_HOLD_MS in the browser with "เลิกส่ง" because Gmail has no unsend.
// Pressing a button here, with the recipient and the whole text in view, is the one confirmation for that write.
import { useEffect, useState, type ReactNode } from 'react';
import type {
  ActiveAssistantMailTone,
  ActiveAssistantState,
  ActiveAssistantSuggestion,
} from '@step/harness-core/contracts';
import { Check, ExternalLink } from './icons.tsx';

type Item = ActiveAssistantSuggestion;

export type MailHandlers = {
  can: NonNullable<ActiveAssistantState['can']>;
  /** The card whose send is waiting out its hold, and when the hold ends. */
  sending?: { id: string; until: number };
  draft: (item: Item, text: string) => Promise<boolean>;
  send: (item: Item, text: string) => void;
  cancel: () => void;
  undo: (item: Item) => void;
  retone: (item: Item, tone: ActiveAssistantMailTone, text: string) => Promise<string | undefined>;
};

const TONES: { id: ActiveAssistantMailTone; label: string }[] = [
  { id: 'formal', label: 'สุภาพ' },
  { id: 'brief', label: 'กระชับ' },
  { id: 'friendly', label: 'เป็นกันเอง' },
];

const time = new Intl.DateTimeFormat('th-TH', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Bangkok',
});

/** The email thread in Gmail when the card knows it; otherwise the folder the reply went to. */
export function gmailLink(item: Item, state: 'drafted' | 'sent') {
  const thread = item.meta?.threadId;
  return (
    'https://mail.google.com/mail/u/0/#' +
    (thread && /^[A-Za-z0-9_-]{1,64}$/.test(thread) ? 'all/' + thread : state === 'sent' ? 'sent' : 'drafts')
  );
}

/** An email card this can answer: an AI draft, an address to reply to, and a Gmail write the person allowed. */
export function canReplyFromCard(item: Item, mail: MailHandlers | undefined): mail is MailHandlers {
  return Boolean(
    mail &&
    item.kind === 'email-reply' &&
    !item.preparedPack &&
    item.aiPrepared &&
    item.preparedDraft &&
    item.meta?.replyTo &&
    (mail.can.draft || mail.can.send),
  );
}

/** What is left of a card already answered: one line saying so, a way to Gmail, and undo for a draft. */
export function MailDone({ item, busy, mail }: { item: Item; busy: boolean; mail?: MailHandlers }) {
  const done = item.mail!;
  return (
    <div className="mail-done" role="status">
      <Check size={15} aria-hidden="true" />
      <span>{done.state === 'sent' ? 'ส่งแล้ว ' + time.format(new Date(done.at)) : 'สร้างร่างแล้ว'}</span>
      <a className="quiet small" href={gmailLink(item, done.state)} target="_blank" rel="noreferrer">
        เปิดใน Gmail <ExternalLink size={13} aria-hidden="true" />
      </a>
      {done.state === 'drafted' && mail && (
        <button type="button" className="quiet small" disabled={busy} onClick={() => mail.undo(item)}>
          เลิกทำ
        </button>
      )}
    </div>
  );
}

export function MailReply({
  item,
  lead,
  busy,
  mail,
  menu,
}: {
  item: Item;
  /** The first card: its first button is the view's one yellow button. */
  lead: boolean;
  busy: boolean;
  mail: MailHandlers;
  /** The card's ⋯ menu, kept at the end of the buttons. */
  menu: ReactNode;
}) {
  const [text, setText] = useState(item.preparedDraft ?? '');
  const [tone, setTone] = useState<ActiveAssistantMailTone>();
  const [toning, setToning] = useState(false);
  const holding = mail.sending?.id === item.id ? mail.sending : undefined;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!holding) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(tick);
  }, [holding]);

  const to = item.meta!.replyTo!;
  const ready = text.trim().length > 0 && text.length <= 4000;
  const stopped = busy || toning || Boolean(mail.sending);

  if (holding) {
    const left = Math.max(0, holding.until - now);
    return (
      <div className="mail-hold" role="status">
        <span>
          ส่งถึง {to} ใน <b>{Math.ceil(left / 1000)} วิ</b>
        </span>
        <button type="button" className="small" onClick={mail.cancel}>
          เลิกส่ง
        </button>
        <i
          className="mail-hold-bar"
          style={{ ['--left' as string]: String(left / 10_000) }}
          aria-hidden="true"
        />
      </div>
    );
  }

  const pickTone = async (next: ActiveAssistantMailTone) => {
    if (next === tone || stopped) return;
    setToning(true);
    const rewritten = await mail.retone(item, next, text);
    setToning(false);
    if (rewritten) {
      setText(rewritten);
      setTone(next);
    }
  };

  return (
    <>
      <div className="mail-draft" aria-busy={toning || undefined}>
        <div className="mail-draft-head">
          <span className="mail-draft-label">ร่างจาก AI ตรวจก่อนส่ง</span>
          {mail.can.tone && (
            <div className="mail-tone" role="radiogroup" aria-label="น้ำเสียง">
              {TONES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={t.id === tone}
                  disabled={stopped}
                  onClick={() => void pickTone(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="mail-draft-box">
          <p className="mail-draft-to">
            <span>ถึง</span>
            {to}
          </p>
          <textarea
            aria-label="ร่างอีเมล แก้ได้"
            value={text}
            maxLength={4000}
            readOnly={toning}
            rows={Math.min(12, Math.max(3, text.split('\n').length))}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
      </div>
      <div className="assistant-card-actions">
        {mail.can.draft && (
          <button
            type="button"
            className={lead ? 'primary small' : 'small'}
            disabled={stopped || !ready}
            onClick={() => void mail.draft(item, text)}
          >
            สร้างร่างใน Gmail
          </button>
        )}
        {mail.can.send && (
          <button
            type="button"
            className={lead && !mail.can.draft ? 'primary small' : 'small'}
            disabled={stopped || !ready}
            onClick={() => mail.send(item, text)}
          >
            ส่ง
          </button>
        )}
        {menu}
      </div>
    </>
  );
}
