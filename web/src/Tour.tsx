import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

// The first-time tour, Desktop's spotlight tour (harness desktop/src/tour.tsx) cut to what a new staff member needs on
// the web. Same look (its rules come from Desktop's onboarding.css through scripts/sync-chat-styles.mjs) and the same
// wording where the feature is the same. Targets are marked with data-tour; a step lists them in order of preference,
// so on a phone, where the sidebar is folded away, it points at the menu button instead. An optional step whose
// targets are all hidden (a tool this person cannot use) is left out; any other step shows its card in the middle.

/** Raise when the steps change enough that everyone should see the tour again. */
export const TOUR_VERSION = 1;

export type TourContext = {
  /** The receipt helper is open to this person. */
  receipt: boolean;
  /** "แจ้งปัญหา / เสนอแนะ" is in the STeP menu. */
  feedback: boolean;
  /** No keyboard to speak of: keyboard hints are left out. */
  touch: boolean;
};

type TourStep = {
  id: string;
  targets?: string[];
  optional?: boolean;
  show?: (c: TourContext) => boolean;
  title: string;
  /** `at` is the target the card points at ('menu' on a phone, where the sidebar is folded away). */
  body: (c: TourContext, at?: string) => string;
  /** One short line under the text, for the privacy note or a keyboard hint. */
  tip?: (c: TourContext) => string | undefined;
};

export const tourSteps: TourStep[] = [
  {
    id: 'welcome',
    title: 'ยินดีต้อนรับสู่ STeP AI',
    body: () => 'บอกงานเป็นภาษาไทยธรรมดา AI ช่วยร่าง สรุป และตรวจให้ คุณตรวจก่อนใช้จริงเสมอ',
    tip: () => 'งานและความจำเป็นของคุณคนเดียว แก้หรือลบได้เสมอ',
  },
  {
    id: 'composer',
    targets: ['composer'],
    title: 'สั่งงานเป็นภาษาไทยธรรมดา',
    body: () => 'บอกเหมือนฝากงานเพื่อนร่วมงาน: อยากได้อะไร ใช้กับใคร ยาวแค่ไหน',
    tip: (c) => (c.touch ? undefined : 'Enter ส่ง · Shift+Enter ขึ้นบรรทัดใหม่'),
  },
  {
    id: 'attach',
    targets: ['attach'],
    optional: true,
    title: 'แนบไฟล์ให้ AI อ่าน',
    body: () =>
      'Word, PDF, Excel หรือรูป ข้อมูลส่วนบุคคลในข้อความของไฟล์ เช่น เลขบัตรประชาชน ถูกปิดบังก่อนถึง AI',
  },
  {
    id: 'skills',
    targets: ['skills', 'menu'],
    optional: true,
    title: 'Skill คือสูตรงานสำเร็จรูป',
    body: (_, at) =>
      `รวมขั้นตอนและแบบฟอร์มของงานที่ทำบ่อย ดูทั้งหมด${at === 'menu' ? 'ในเมนูนี้' : 'ที่นี่'} หรือพิมพ์ / ในกล่องพิมพ์`,
  },
  {
    id: 'receipt',
    targets: ['receipt', 'menu'],
    optional: true,
    show: (c) => c.receipt,
    title: 'ผู้ช่วยเบิกจ่าย',
    body: (c, at) =>
      (at === 'menu' ? 'อยู่ในเมนูนี้ ' : '') +
      (c.touch ? 'ถ่ายรูปใบเสร็จ' : 'แนบรูปใบเสร็จ') +
      ' ระบบบอกว่าข้อมูลครบไหมและควรเบิกหมวดใด ตรวจกับใบจริงก่อนส่งทุกครั้ง',
  },
  {
    id: 'help',
    targets: ['help'],
    title: 'ติดขัดตรงไหน ดูที่เมนู STeP',
    body: (c) => 'มีคู่มือ ความจำ และการตั้งค่า' + (c.feedback ? ' แจ้งปัญหาได้จากเมนูนี้' : ''),
    tip: (c) =>
      c.touch
        ? 'เปิดทัวร์นี้อีกครั้งได้ที่ การตั้งค่า'
        : 'Ctrl+K ค้นหางานและทุกคำสั่ง รวมถึงเปิดทัวร์นี้อีกครั้ง',
  },
];

const PAD = 6,
  GAP = 14,
  EDGE = 12,
  WIDE = 360;

/** The first target of the list that is on screen now. */
function visibleTarget(targets?: string[]) {
  for (const name of targets ?? []) {
    for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)) {
      const box = el.getBoundingClientRect();
      if (
        box.width > 0 &&
        box.height > 0 &&
        box.right > 0 &&
        box.bottom > 0 &&
        box.left < window.innerWidth &&
        box.top < window.innerHeight &&
        getComputedStyle(el).visibility !== 'hidden'
      )
        return { el, name };
    }
  }
  return null;
}

/** The steps for this person and screen, decided once when the tour opens so the count does not jump. */
export function tourPlan(context: TourContext) {
  return tourSteps.filter(
    (s) => (!s.show || s.show(context)) && (!s.optional || !s.targets || Boolean(visibleTarget(s.targets))),
  );
}

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };

/** Where the card goes: beside a small target, under or over a wide one, as a full-width sheet on a phone. */
export function placeCard(target: Box | null, card: { width: number; height: number }, view: Box) {
  const narrow = view.width < 640;
  const width = narrow ? view.width - 2 * EDGE : Math.min(WIDE, view.width - 2 * EDGE);
  const clampTop = (top: number) => Math.min(Math.max(EDGE, top), view.height - card.height - EDGE);
  const clampLeft = (left: number) => Math.min(Math.max(EDGE, left), view.width - width - EDGE);
  if (!target)
    return {
      width,
      left: clampLeft((view.width - width) / 2),
      top: clampTop((view.height - card.height) / 2),
    };
  const below = target.bottom + GAP,
    above = target.top - GAP - card.height;
  const vertical = () => {
    const top =
      below + card.height <= view.height - EDGE
        ? below
        : above >= EDGE
          ? above
          : view.height - card.height - EDGE;
    return { width, left: clampLeft(narrow ? EDGE : target.left), top: clampTop(top) };
  };
  // Wide targets and ones in the title bar take the card under (or over) them; others have it beside.
  if (narrow || target.width > view.width / 3 || target.bottom < view.height / 6) return vertical();
  if (target.right + GAP + width <= view.width - EDGE)
    return { width, left: target.right + GAP, top: clampTop(target.top) };
  if (target.left - GAP - width >= EDGE)
    return { width, left: target.left - GAP - width, top: clampTop(target.top) };
  return vertical();
}

export function Tour({ context, onClose }: { context: TourContext; onClose: () => void }) {
  const [steps, setSteps] = useState<TourStep[] | null>(null);
  const [index, setIndex] = useState(0),
    [rect, setRect] = useState<DOMRect | null>(null),
    [size, setSize] = useState({ width: WIDE, height: 220 }),
    [at, setAt] = useState<string>();
  const card = useRef<HTMLElement>(null),
    primary = useRef<HTMLButtonElement>(null);
  const titleId = useId(),
    bodyId = useId();
  // Decided after the page under the tour has drawn (opening from Settings switches to the chat first).
  useEffect(() => {
    const frame = requestAnimationFrame(() => setSteps(tourPlan(context)));
    return () => cancelAnimationFrame(frame);
  }, []);
  // Focus goes back where it was when the tour closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => before?.focus?.();
  }, []);
  const step = steps?.[index];
  const last = steps ? index === steps.length - 1 : false;
  useLayoutEffect(() => {
    if (!step) return;
    const measure = () => {
      const found = visibleTarget(step.targets);
      found?.el.scrollIntoView({ block: 'nearest' });
      const box = found?.el.getBoundingClientRect();
      setRect(box && box.width && box.height ? box : null);
      setAt(found?.name);
      if (card.current) setSize({ width: card.current.offsetWidth, height: card.current.offsetHeight });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [step]);
  useEffect(() => {
    primary.current?.focus();
  }, [step]);
  useEffect(() => {
    if (!steps) return;
    const keys = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        last ? onClose() : setIndex((i) => i + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'Tab' && card.current) {
        // Keyboard focus stays on the card while the tour is open.
        const controls = [...card.current.querySelectorAll<HTMLElement>('button')];
        const at = controls.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        controls[(at + (e.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
      }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [steps, last, onClose]);
  if (!steps || !step) return null;
  const view = {
    left: 0,
    top: 0,
    right: window.innerWidth,
    bottom: window.innerHeight,
    width: window.innerWidth,
    height: window.innerHeight,
  };
  const place = placeCard(rect, size, view);
  // The ring stays inside the window, so a target at the very edge is not cut off.
  const spot = rect && {
    left: Math.max(2, rect.left - PAD),
    top: Math.max(2, rect.top - PAD),
    right: Math.min(window.innerWidth - 2, rect.right + PAD),
    bottom: Math.min(window.innerHeight - 2, rect.bottom + PAD),
  };
  const tip = step.tip?.(context);
  return (
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}>
      {spot ? (
        <div
          className="tour-spot"
          style={{
            left: spot.left,
            top: spot.top,
            width: spot.right - spot.left,
            height: spot.bottom - spot.top,
          }}
        />
      ) : (
        <div className="tour-dim" />
      )}
      <section
        ref={card}
        className="tour-card"
        data-step={step.id}
        style={{ left: place.left, top: place.top, width: place.width }}
      >
        {/* Read again on every step, so a screen reader hears where the tour moved. */}
        <div aria-live="polite" aria-atomic="true">
          <span className="sr-only">
            ขั้นที่ {index + 1} จาก {steps.length}
          </span>
          <h2 id={titleId}>{step.title}</h2>
          <p id={bodyId}>{step.body(context, at)}</p>
          {tip && <p className="tour-tip">{tip}</p>}
        </div>
        <div className="tour-progress" aria-hidden="true">
          <span className="tour-dots">
            {steps.map((s, i) => (
              <i key={s.id} className={i === index ? 'active' : i < index ? 'done' : ''} />
            ))}
          </span>
          <small className="muted">
            {index + 1} / {steps.length}
          </small>
        </div>
        <div className="tour-actions">
          {!last && (
            <button type="button" className="text-button" onClick={onClose}>
              ข้าม
            </button>
          )}
          <span className="spacer" />
          {index > 0 && (
            <button type="button" onClick={() => setIndex(index - 1)}>
              ย้อนกลับ
            </button>
          )}
          <button
            ref={primary}
            type="button"
            className="primary"
            onClick={() => (last ? onClose() : setIndex(index + 1))}
          >
            {last ? 'เริ่มใช้งาน' : index === 0 ? 'เริ่มทัวร์' : 'ถัดไป'}
          </button>
        </div>
      </section>
    </div>
  );
}
