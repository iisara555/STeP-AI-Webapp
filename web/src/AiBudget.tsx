// The administrator's window for the organization's monthly AI budget: one slider, what the choice means this month,
// and a save button. The AI gateway keeps the figure and refuses one above its own ceiling.
import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import type { Host } from './host.ts';
import { Modal, number, Swap } from './components.tsx';

const money = new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'USD' });
const MIN_USD = 1;

type Router = { configured: false } | { configured: true; key: { remaining: number | null } | null };

export function AiBudgetModal({
  host,
  capUsd,
  spentUsd,
  maxUsd,
  thbPerUsd,
  onClose,
  onSaved,
}: {
  host: Host;
  capUsd: number;
  spentUsd: number;
  maxUsd: number;
  thbPerUsd?: number;
  onClose: () => void;
  onSaved: (usd: number) => void;
}) {
  const [value, setValue] = useState(capUsd);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [keyLeft, setKeyLeft] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    // Only for the note about the key's own limit; the budget can be set without it.
    void host.call<Router>('cloud.openrouter').then(
      (router) => active && setKeyLeft(router.configured ? (router.key?.remaining ?? null) : null),
      () => {},
    );
    return () => {
      active = false;
    };
  }, [host]);

  const left = value - spentUsd;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFailed(false);
    try {
      await host.call('cloud.adminBudget.save', { orgMonthlyUsd: value });
      onSaved(value);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  const played = ((Math.min(value, maxUsd) - MIN_USD) / (maxUsd - MIN_USD)) * 100;
  return (
    <Modal title="ปรับงบ AI" onClose={onClose}>
      <form className="budget-form" onSubmit={save}>
        <p className="budget-value">
          <strong>{money.format(value)}</strong> ต่อเดือน
          {thbPerUsd !== undefined && (
            <span className="muted"> (≈ {number(Math.round(value * thbPerUsd))} บาท)</span>
          )}
        </p>
        <input
          type="range"
          className="budget-range"
          aria-label="งบ AI ของพนักงานต่อเดือน"
          aria-valuetext={`${money.format(value)} ต่อเดือน`}
          min={MIN_USD}
          max={maxUsd}
          step={1}
          value={value}
          disabled={busy}
          style={{ '--played': `${Math.max(0, played)}%` } as CSSProperties}
          onChange={(event) => setValue(Number(event.currentTarget.value))}
        />
        <div className="budget-ends muted small" aria-hidden="true">
          <span>{money.format(MIN_USD)}</span>
          <span>{money.format(maxUsd)}</span>
        </div>
        {left > 0 ? (
          <p>
            เดือนนี้ใช้ไป {money.format(spentUsd)} เหลือให้ใช้อีก {money.format(left)}
          </p>
        ) : (
          <p className="warning-note">
            เดือนนี้ใช้ไปแล้ว {money.format(spentUsd)} ถ้าตั้งงบเท่านี้ พนักงานจะใช้ AI ไม่ได้จนถึงเดือนหน้า
          </p>
        )}
        {keyLeft !== null && left > keyLeft && (
          <p className="warning-note">
            วงเงินของ API key เหลือ {money.format(keyLeft)} จะหมดก่อนงบนี้{' '}
            <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer">
              เพิ่มวงเงินที่ OpenRouter
            </a>
          </p>
        )}
        {failed && (
          <p className="warning-note" role="alert">
            บันทึกงบไม่ได้ งบเดิมยังใช้อยู่ ลองอีกครั้ง
          </p>
        )}
        <footer>
          <button type="button" className="quiet" disabled={busy} onClick={onClose}>
            ยกเลิก
          </button>
          <button className="primary" disabled={busy || value === capUsd}>
            <Swap busy={busy} label="บันทึกงบ" busyLabel="กำลังบันทึก…" />
          </button>
        </footer>
      </form>
    </Modal>
  );
}
