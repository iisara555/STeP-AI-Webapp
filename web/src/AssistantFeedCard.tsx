// One row in "ผู้ช่วยของฉัน", like a note left on the desk: the time on the left, then the title, one quiet line, the
// brief when there is one, one button and a ⋯ menu for the rest. Only the first row's button is yellow, so a view has
// one main action. On touch screens a swipe left hides a row and a swipe right snoozes it for an hour.
import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ActiveAssistantSuggestion } from '@step/harness-core/contracts';
import { Check, Ellipsis } from './icons.tsx';
import {
  KIND_LABELS,
  cardAnswers,
  briefChecklist,
  cardActions,
  cardWhy,
  whenParts,
  type CardAction,
} from './assistant-feed.ts';
import { Meta } from './components.tsx';
import { MailDone, MailReply, canReplyFromCard, type MailHandlers } from './AssistantMailReply.tsx';

const SOURCE_LABELS = { calendar: 'ปฏิทิน', gmail: 'Gmail', tasks: 'Tasks', workspace: 'Workspace' } as const;
/** Past this many pixels a swipe counts; shorter drags spring back. */
const SWIPE = 96;

export type FeedCardHandlers = {
  primary: (item: ActiveAssistantSuggestion, action: CardAction) => void;
  snooze: (item: ActiveAssistantSuggestion, preset: '15m' | '1h' | 'tomorrow') => void;
  dismiss: (item: ActiveAssistantSuggestion) => void;
  follow: (item: ActiveAssistantSuggestion) => void;
  resolve: (item: ActiveAssistantSuggestion) => void;
  mute: (item: ActiveAssistantSuggestion) => void;
};

/** Two answers on a card that only needs a yes or a no. The answer waits a few seconds folded, with "เลิกทำ". */
export type AnswerHandlers = {
  /** The card answered a moment ago, and what it said. */
  answering?: { id: string; label: string };
  /** The person can answer invitations in their calendar from here (Calendar write grant, admin switch on). */
  rsvp: boolean;
  pick: (item: ActiveAssistantSuggestion, choice: 'yes' | 'no') => void;
  undo: () => void;
};

export function AssistantFeedCard({
  item,
  now,
  busy,
  open,
  fallback,
  on,
  mail,
  answer,
}: {
  item: ActiveAssistantSuggestion;
  now: number;
  busy: boolean;
  /** The first row: its brief is open and its button is the view's one yellow button. */
  open: boolean;
  fallback: string;
  on: FeedCardHandlers;
  /** Lets an email card with an AI draft go to Gmail from the card. */
  mail?: MailHandlers;
  answer?: AnswerHandlers;
}) {
  const [menu, setMenu] = useState(false);
  const [dx, setDx] = useState(0);
  const drag = useRef<{ x: number; y: number; id: number; moving: boolean } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const { primary, edit } = cardActions(item, fallback);
  const pack = item.preparedPack;
  const followUp = item.kind === 'followup-due';
  const when = whenParts(item, now);
  const why = cardWhy(item);
  const checklist = pack ? briefChecklist(pack) : [];
  const from = item.source && item.kind !== 'org-date' ? SOURCE_LABELS[item.source] : '';
  const answered = answer?.answering?.id === item.id ? answer.answering : undefined;
  const done = (item.kind === 'email-reply' && item.mail) || Boolean(answered);
  const reply = !done && canReplyFromCard(item, mail);
  const answers = !done && !reply ? (answer ? cardAnswers(item, answer.rsvp) : undefined) : undefined;

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !menuRef.current?.contains(event.target as Node)
      )
        setMenu(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menu]);

  const pick = (fn: () => void) => () => {
    setMenu(false);
    fn();
  };

  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.pointerType === 'mouse' || busy) return;
    if ((event.target as HTMLElement).closest('button, a, input, summary, select')) return;
    drag.current = { x: event.clientX, y: event.clientY, id: event.pointerId, moving: false };
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const x = event.clientX - start.x;
    const y = event.clientY - start.y;
    if (!start.moving) {
      if (Math.abs(y) > 12 && Math.abs(y) > Math.abs(x)) {
        drag.current = null; // a scroll, not a swipe
        return;
      }
      if (Math.abs(x) < 12) return;
      start.moving = true;
      (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    }
    // A follow-up is finished from its menu, never by a stray swipe.
    setDx(followUp ? Math.max(0, x) : x);
  };
  const onPointerEnd = () => {
    const moved = dx;
    drag.current = null;
    setDx(0);
    if (moved <= -SWIPE) on.dismiss(item);
    else if (moved >= SWIPE) on.snooze(item, '1h');
  };

  const menuNode = (
    <div className="assistant-card-menu" ref={menuRef}>
      <button
        type="button"
        className="quiet inbox-icon"
        aria-label="ตัวเลือกเพิ่มเติม"
        title="ตัวเลือกเพิ่มเติม"
        aria-haspopup="menu"
        aria-expanded={menu}
        aria-controls={menu ? menuId : undefined}
        disabled={busy}
        onClick={() => setMenu((value) => !value)}
      >
        <Ellipsis size={18} aria-hidden="true" />
      </button>
      {menu && (
        <div className="assistant-card-menu-list" role="menu" id={menuId} aria-label="ตัวเลือกเพิ่มเติม">
          {(reply || answers) && (
            <button type="button" role="menuitem" onClick={pick(() => on.primary(item, primary))}>
              {primary.label}
            </button>
          )}
          {edit && (
            <button type="button" role="menuitem" onClick={pick(() => on.primary(item, edit))}>
              {edit.label}
            </button>
          )}
          <button type="button" role="menuitem" onClick={pick(() => on.snooze(item, '15m'))}>
            เลื่อน 15 นาที
          </button>
          <button type="button" role="menuitem" onClick={pick(() => on.snooze(item, '1h'))}>
            เลื่อน 1 ชม.
          </button>
          <button type="button" role="menuitem" onClick={pick(() => on.snooze(item, 'tomorrow'))}>
            เลื่อนไปพรุ่งนี้
          </button>
          {followUp ? (
            // With "ได้แล้ว" on the card, the same thing in the menu would only repeat it.
            !answers && (
              <button type="button" role="menuitem" onClick={pick(() => on.resolve(item))}>
                ปิดงานติดตามแล้ว
              </button>
            )
          ) : (
            <button type="button" role="menuitem" onClick={pick(() => on.follow(item))}>
              ติดตามต่อ 24 ชม.
            </button>
          )}
          {item.kind === 'email-reply' && item.meta?.from && (
            <button type="button" role="menuitem" onClick={pick(() => on.mute(item))}>
              งดเตือนผู้ส่งนี้
            </button>
          )}
          {!followUp && (
            <button type="button" role="menuitem" onClick={pick(() => on.dismiss(item))}>
              ซ่อน
            </button>
          )}
        </div>
      )}
    </div>
  );

  const swipeHint = dx <= -SWIPE / 2 ? 'ซ่อน' : dx >= SWIPE / 2 ? 'เลื่อน 1 ชม.' : '';

  return (
    <li
      className={
        'assistant-card' +
        (done ? ' is-folded' : open ? ' is-lead' : '') +
        (item.priority === 'high' && !done ? ' is-urgent' : '') +
        (dx ? ' is-swiping' : '') +
        (dx < 0 ? ' swipe-hide' : dx > 0 ? ' swipe-later' : '')
      }
      data-swipe={swipeHint || undefined}
      style={dx ? { ['--swipe-x' as string]: `${dx}px` } : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={() => {
        drag.current = null;
        setDx(0);
      }}
    >
      <p className="assistant-card-when">
        {item.priority === 'high' && <span className="sr-only">ด่วน </span>}
        {when.main ? (
          <time>{when.main}</time>
        ) : (
          // No time to show: the gutter says where it came from instead of standing empty.
          from && <span aria-hidden="true">{from}</span>
        )}
        {when.sub && <small>{when.sub}</small>}
      </p>
      <div className="assistant-card-body">
        <strong className="assistant-card-title">
          {from && <span className="sr-only">{from}: </span>}
          {item.title || KIND_LABELS[item.kind]}
        </strong>
        {answered ? (
          <div className="mail-done" role="status">
            <Check size={15} aria-hidden="true" />
            <span>{answered.label}</span>
            <button type="button" className="quiet small" onClick={answer!.undo}>
              เลิกทำ
            </button>
          </div>
        ) : done ? (
          <MailDone item={item} busy={busy} mail={mail} />
        ) : null}
        {!done && why.length > 0 && <Meta className="assistant-card-why" items={why} />}
        {!done && pack && (
          <details className="assistant-card-more" open={open || undefined}>
            <summary>บรีฟประชุม</summary>
            <div className="assistant-prepared-pack" role="region" aria-label="บรีฟที่เตรียมไว้ล่วงหน้า">
              <dl className="assistant-pack-dl">
                {pack.topic && (
                  <div>
                    <dt>วาระ</dt>
                    <dd>{pack.topic}</dd>
                  </div>
                )}
                {pack.decision && (
                  <div>
                    <dt>ต้องตัดสินใจ</dt>
                    <dd>{pack.decision}</dd>
                  </div>
                )}
                {pack.preparation && (
                  <div>
                    <dt>สิ่งที่ต้องเตรียม</dt>
                    <dd>{pack.preparation}</dd>
                  </div>
                )}
              </dl>
              {pack.relatedEmails?.length || pack.relatedTasks?.length || pack.relatedFiles?.length ? (
                <ul className="assistant-pack-links">
                  {pack.relatedEmails?.map((m, idx) => (
                    <li key={`m-${idx}`}>
                      อีเมล: {m.subject} ({m.from})
                    </li>
                  ))}
                  {pack.relatedTasks?.map((t, idx) => (
                    <li key={`t-${idx}`}>
                      งาน: {t.title}
                      {t.overdue ? ' (เลยกำหนด)' : ''}
                    </li>
                  ))}
                  {pack.relatedFiles?.map((f, idx) => (
                    <li key={`f-${idx}`}>เอกสาร Workspace: {f.name}</li>
                  ))}
                </ul>
              ) : null}
              {pack.aiPoints?.length ? (
                <div className="assistant-pack-ai">
                  <small className="muted">ประเด็นที่ AI แนะนำให้เตรียม</small>
                  <ul>
                    {pack.aiPoints.map((point, idx) => (
                      <li key={idx}>{point}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {checklist.length > 0 && (
                <ul className="assistant-pack-checklist">
                  {checklist.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        )}
        {reply && <MailReply item={item} lead={open} busy={busy} mail={mail} menu={menuNode} />}
        {!done && !reply && !pack && item.preparedDraft && (
          <details
            className="assistant-card-more assistant-prepared-draft"
            open={(open && item.aiPrepared) || undefined}
          >
            <summary>{item.aiPrepared ? 'ร่างจาก AI ตรวจก่อนใช้' : 'ดูร่างที่เตรียมไว้'}</summary>
            <pre>{item.preparedDraft}</pre>
          </details>
        )}
        {answers && (
          <>
            {answers.ask && <p className="decision-ask">{answers.ask}</p>}
            <div className="assistant-card-actions decision-answers">
              <button
                type="button"
                className={open ? 'primary small' : 'small'}
                disabled={busy}
                onClick={() => answer!.pick(item, 'yes')}
              >
                {answers.yes}
              </button>
              <button
                type="button"
                className="small"
                disabled={busy}
                onClick={() => answer!.pick(item, 'no')}
              >
                {answers.no}
              </button>
              {menuNode}
            </div>
          </>
        )}
        {!done && !reply && !answers && (
          <div className="assistant-card-actions">
            <button
              type="button"
              className={open ? 'primary small' : 'small'}
              disabled={busy}
              onClick={() => on.primary(item, primary)}
            >
              {primary.label}
            </button>
            {menuNode}
          </div>
        )}
      </div>
    </li>
  );
}
