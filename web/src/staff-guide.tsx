import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { findGuide, guideIntent } from './employee-guide.ts';
import { LiveMascotStage } from './pure-mascot.tsx';
import { ChevronLeft, ChevronRight } from './icons.tsx';

import './staff-assistant.css';

export function StaffDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="staff-dialog"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <strong>{title}</strong>
        <button type="button" className="quiet" onClick={close} aria-label={'ปิด'}>
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}

function Guide({ initial, close, point }: { initial: string; close: () => void; point: () => void }) {
  const [query, setQuery] = useState(initial);
  const [selected, setSelected] = useState('');
  const { matches, note } = findGuide(query);
  const topic = matches.find((row) => row.id === selected) ?? (matches.length === 1 ? matches[0] : null);
  return (
    <StaffDialog title={'ถามวิธีใช้'} close={close}>
      <div className="staff-guide-body">
        <div className="staff-lead">
          <LiveMascotStage width={66} height={48} activity={topic ? 'success' : 'greeting'} />
          <div>
            <strong>{'ผมช่วยบอกทีละขั้นได้ครับ'}</strong>
          </div>
        </div>
        <input
          type="search"
          autoFocus
          value={query}
          maxLength={200}
          aria-label={'ค้นหาวิธีใช้'}
          placeholder={'เช่น ส่งออก Word ยังไง'}
          onChange={(e) => {
            setSelected('');
            setQuery(e.target.value);
          }}
        />
        <small>{'ค้นในคู่มือบนเครื่องเท่านั้น ไม่ต้องใส่ข้อมูลส่วนตัว'}</small>
        {(query || selected) && (
          <button
            className="quiet"
            type="button"
            onClick={() => {
              setQuery('');
              setSelected('');
            }}
          >
            <ChevronLeft size={16} aria-hidden="true" />
            {'ทุกหัวข้อ'}
          </button>
        )}
        {note && <p role="status">{note}</p>}
        {topic ? (
          <article aria-live="polite">
            <h3>{topic.title}</h3>
            <ol>
              {topic.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            {topic.id === 'word' && (
              <button type="button" className="primary" onClick={point}>
                {'ชี้ปุ่มให้ดู'}
              </button>
            )}
            <p className="staff-tip">
              {'หากไม่เห็นเมนู ให้ตรวจบัญชีและหน้าที่เปิดอยู่ บางเครื่องมือเปิดให้ใช้ตามสิทธิ์ขององค์กร'}
            </p>
          </article>
        ) : (
          <div className="staff-topic-list">
            {matches.map((row) => (
              <button key={row.id} type="button" className="quiet" onClick={() => setSelected(row.id)}>
                {row.title}
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
      </div>
    </StaffDialog>
  );
}

// Highlight only controls that actually exist. All clicks, selection and export remain with the employee.
function WordWalkthrough({ close }: { close: () => void }) {
  const [step, setStep] = useState(0);
  const [missing, setMissing] = useState(false);
  const [revision, refresh] = useState(0);
  const steps = ['เปิดร่างของงานนี้', 'เลือกรูปแบบ Word (.docx)', 'ตรวจร่างแล้วกดส่งออกเมื่อพร้อม'];
  useEffect(() => {
    const visible = (id: string) =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-word-step="' + id + '"]')).find(
        (el) => el.getClientRects().length && !el.closest('[inert],[hidden],[aria-hidden="true"]'),
      );
    const format = visible('format') as HTMLSelectElement | undefined;
    if (!step && format) {
      setStep(1);
      return;
    }
    const target = visible(['open', 'format', 'export'][step]);
    if (!target || target.matches(':disabled')) {
      // The draft panel renders independently and may still be loading after Open draft.
      const observer = new MutationObserver(() => {
        const control = visible(['open', 'format', 'export'][step]);
        if (control && !control.matches(':disabled')) refresh((value) => value + 1);
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['hidden', 'disabled', 'inert', 'aria-hidden'],
      });
      const timer = window.setTimeout(() => setMissing(true), 600);
      return () => {
        observer.disconnect();
        window.clearTimeout(timer);
      };
    }
    if (step === 2 && format?.value !== 'docx') {
      setStep(1);
      return;
    }
    setMissing(false);
    target.classList.add('staff-point');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
    const advance = () => {
      if (step === 2) close();
      else if (!step || format?.value === 'docx') setStep(step + 1);
    };
    const event = step === 1 ? 'change' : 'click';
    target.addEventListener(event, advance);
    return () => {
      target.classList.remove('staff-point');
      target.removeEventListener(event, advance);
    };
  }, [step, close, revision]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [close]);
  return (
    <aside className="staff-instruction" aria-label={'วิธีส่งออก Word'}>
      <span role="status">
        {missing
          ? 'ยังไม่พบปุ่มที่ใช้ได้ เปิดงานที่มีฉบับร่างและตรวจว่ามีข้อความในร่างก่อน'
          : `ขั้นที่ ${step + 1}/3 ${steps[step]}`}
      </span>
      {step === 1 && !missing && (
        <button type="button" className="quiet" onClick={() => setStep(2)}>
          {'เลือก Word แล้ว'}
        </button>
      )}
      <button type="button" className="quiet" onClick={close}>
        {'ปิด'}
      </button>
    </aside>
  );
}

export function useStaffGuide(scope: string) {
  const [request, setRequest] = useState<{ scope: string; query: string; walk?: boolean } | null>(null);
  const close = useCallback(() => setRequest(null), []);
  const open = useCallback((query = '') => setRequest({ scope, query }), [scope]);
  useEffect(() => {
    if (request && request.scope !== scope) close();
  }, [request, scope, close]);
  const ask = (message: string) => {
    const query = guideIntent(message);
    if (query === null) return false;
    open(query);
    return true;
  };
  const panel =
    request?.scope !== scope ? null : request.walk ? (
      <WordWalkthrough close={close} />
    ) : (
      <Guide initial={request.query} close={close} point={() => setRequest({ ...request, walk: true })} />
    );
  return { open, ask, panel };
}
