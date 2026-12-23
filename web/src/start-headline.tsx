import { useEffect, useRef, useState } from 'react';
import type { Host } from './host.ts';

/** Desktop's fixed headline, shown whenever there is no personal one. */
export const START_HEADLINE = 'เริ่มจากเรื่องไหนดี';

type GreetingState = { headline: string | null; ask: boolean; on: boolean | null };

/**
 * The start page headline that changes with use, as Desktop's (desktop/src/welcome-greeting.tsx). The Gateway writes
 * it from the person's own memories once a day, only after they say yes to the one-line question below it. A headline
 * on screen never changes: one that arrives after the person started typing is left for the next visit.
 */
export function StartHeadline({ host, enabled, typing }: { host: Host; enabled: boolean; typing: boolean }) {
  const [headline, setHeadline] = useState(START_HEADLINE);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const typed = useRef(typing);
  typed.current = typing;
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    host
      .call<GreetingState>('greeting.state', {})
      .then((state) => {
        if (!alive) return;
        if (typeof state?.headline === 'string' && state.headline && !typed.current)
          setHeadline(state.headline);
        setAsk(state?.ask === true);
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
      setAsk(false);
    } catch {
      // The question stays; nothing was sent.
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h1>{headline}</h1>
      {ask && (
        <p className="start-headline-ask">
          <span>ให้ AI อ่านความจำของคุณเพื่อเปลี่ยนหัวข้อนี้ทุกวันไหม</span>
          <span className="start-headline-actions">
            <button disabled={busy} onClick={() => void answer(true)}>
              ตกลง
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
