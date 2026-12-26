import { Fragment, useEffect, useRef, useState } from 'react';
import type { Host } from './host.ts';
import {
  headlinePeriod,
  markSeen,
  pickHeadline,
  START_HEADLINE,
  type HeadlineContext,
  type HeadlineSeen,
} from './headline-rules.ts';

type GreetingState = { headline: string | null; ask: boolean; on: boolean | null };

const SEEN_KEY = 'step.start-headline';
const ASK_KEY = 'step.start-headline.ask';
/** The start page settles within this time: a slower brief or AI line waits for the next visit. */
const SETTLE_MS = 3000;

function readSeen(): HeadlineSeen {
  try {
    const value = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '') as Partial<HeadlineSeen>;
    if (typeof value.period === 'string' && Array.isArray(value.ids) && Number.isInteger(value.turn))
      return value as HeadlineSeen;
  } catch {
    // Nothing remembered on this device yet, or storage is off.
  }
  return { period: '', ids: [], turn: 0 };
}
const newVisit = () => ({ now: Date.now(), seen: readSeen() });

/**
 * The start page headline. It follows the person's waiting work, the day and the hour (headline-rules.ts), and for
 * people who said yes to the one-line question below it, a line AI wrote from their own memories takes the general
 * lines' place, as Desktop's (desktop/src/welcome-greeting.tsx). What the page still loads may change the line in the
 * first moments; after that, or once the person types, it stays. Coming back to an open page in another part of the
 * day counts as a new visit, so a page left open does not say "this morning" in the evening.
 */
export function StartHeadline({
  host,
  enabled,
  typing,
  context,
}: {
  host: Host;
  enabled: boolean;
  typing: boolean;
  context: Omit<HeadlineContext, 'now' | 'personal'>;
}) {
  const [visit, setVisit] = useState(newVisit);
  const [personal, setPersonal] = useState<string | null>(null);
  // The question stays until answered, so the last visit's answer predicts it and its row is there from the start.
  const [ask, setAsk] = useState(() => {
    try {
      return localStorage.getItem(ASK_KEY) === '1';
    } catch {
      return false;
    }
  });
  const keepAsk = (value: boolean) => {
    setAsk(value);
    try {
      localStorage.setItem(ASK_KEY, value ? '1' : '0');
    } catch {
      // Private mode: the row may appear a moment late, nothing else changes.
    }
  };
  const [busy, setBusy] = useState(false);
  const next = pickHeadline({ ...context, personal, now: visit.now }, visit.seen);
  const [line, setLine] = useState(next);
  const settled = useRef(false);
  const typed = useRef(typing);
  typed.current = typing;
  if (typing) settled.current = true;
  useEffect(() => {
    if (!settled.current) setLine({ id: next.id, text: next.text });
  }, [visit, next.id, next.text]);
  useEffect(() => {
    if (!enabled) return;
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify(markSeen(visit.seen, line, visit.now)));
    } catch {
      // Without storage the lines still follow the day; they only repeat sooner.
    }
  }, [enabled, visit, line]);
  useEffect(() => {
    const timer = window.setTimeout(() => (settled.current = true), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [visit]);
  useEffect(() => {
    const back = () => {
      if (document.hidden || typed.current || headlinePeriod(Date.now()) === headlinePeriod(visit.now))
        return;
      settled.current = false;
      setVisit(newVisit());
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [visit]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    host
      .call<GreetingState>('greeting.state', {})
      .then((state) => {
        if (!alive) return;
        if (typeof state?.headline === 'string' && state.headline) setPersonal(state.headline);
        keepAsk(state?.ask === true);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [host, enabled]);
  const answer = async (on: boolean) => {
    setBusy(true);
    try {
      await host.call('greeting.answer', { on });
      keepAsk(false);
    } catch {
      // The question stays; nothing was sent.
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h1>
        {/* Thai has no spaces between words, so a space here ends a phrase: a narrow screen breaks there first. */}
        {(enabled ? line.text : START_HEADLINE).split(' ').map((phrase, i) => (
          <Fragment key={i}>
            {i > 0 && ' '}
            <span>{phrase}</span>
          </Fragment>
        ))}
      </h1>
      {enabled && ask && (
        <p className="start-headline-ask">
          <span>ให้ AI อ่านความจำของคุณเพื่อเปลี่ยนหัวข้อนี้ทุกวันไหม</span>
          <span className="start-headline-actions">
            <button disabled={busy} onClick={() => void answer(true)}>
              ให้อ่านได้
            </button>
            <button disabled={busy} onClick={() => void answer(false)}>
              ไม่ต้อง
            </button>
          </span>
        </p>
      )}
    </>
  );
}

/** Settings › ข้อมูลและความเป็นส่วนตัว: the same answer as the start page question, changeable at any time. */
export function StartHeadlineSwitch({ host, onError }: { host: Host; onError: (error: unknown) => void }) {
  const [state, setState] = useState<{ available: boolean; on: boolean | null }>();
  useEffect(() => {
    let alive = true;
    host
      .call<{ available: boolean; on: boolean | null }>('greeting.consent', {})
      .then((next) => alive && setState(next))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [host]);
  if (!state?.available) return null;
  return (
    <label className="checkbox-row">
      <input
        type="checkbox"
        role="switch"
        checked={state.on === true}
        onChange={async (e) => {
          const on = e.target.checked,
            before = state.on;
          setState({ available: true, on });
          try {
            await host.call('greeting.answer', { on });
          } catch (error) {
            setState({ available: true, on: before });
            onError(error);
          }
        }}
      />
      <span>ใช้เปลี่ยนหัวข้อหน้าเริ่มงานทุกวัน</span>
    </label>
  );
}
