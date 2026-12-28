// The administrator's window for the monthly AI budget: the whole organization's and each person's, each a slider with
// the exact figure beside it, and what the choice means this month. The range follows the credit on OpenRouter. The AI
// gateway keeps the figures.
import { useEffect, useId, useState, type CSSProperties, type FormEvent } from 'react';
import type { Host } from './host.ts';
import { Modal, number, Skeleton, Swap } from './components.tsx';
import { orgReach, personReach, sliderScale } from './budget-scale.ts';

const money = new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'USD' });
const MIN_USD = 1;
const MOST_USD = 100_000;

type RouterMoney = {
  key: { limit: number | null; remaining: number | null } | null;
  account: { remaining: number } | null;
};

/** What the box holds as a budget, or undefined while it is not one. */
function amount(text: string, most: number) {
  const usd = Math.round(Number(text) * 100) / 100;
  return text.trim() && usd >= MIN_USD && usd <= most ? usd : undefined;
}

function BudgetRow({
  label,
  text,
  usd,
  reach,
  most,
  thbPerUsd,
  disabled,
  onChange,
}: {
  label: string;
  text: string;
  usd: number | undefined;
  reach: number;
  most: number;
  thbPerUsd?: number;
  disabled: boolean;
  onChange: (text: string) => void;
}) {
  const id = useId();
  const { min, max, step } = sliderScale(reach);
  const at = Math.min(max, Math.max(min, usd ?? min));
  return (
    <div className="budget-row">
      <div className="budget-head">
        <label htmlFor={id}>{label}</label>
        <span className="budget-amount">
          <span aria-hidden="true">US$</span>
          <input
            id={id}
            type="number"
            inputMode="decimal"
            min={MIN_USD}
            max={most}
            step="any"
            required
            value={text}
            disabled={disabled}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        </span>
      </div>
      <input
        type="range"
        className="budget-range"
        aria-label={`เลื่อนปรับ${label}`}
        aria-valuetext={usd === undefined ? undefined : money.format(usd)}
        min={min}
        max={max}
        step={step}
        value={at}
        disabled={disabled}
        style={{ '--played': `${((at - min) / (max - min)) * 100}%` } as CSSProperties}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      <div className="budget-ends muted small">
        <span>{thbPerUsd && usd !== undefined ? `≈ ${number(Math.round(usd * thbPerUsd))} บาท` : ''}</span>
        <span>ถึง {money.format(max)}</span>
      </div>
    </div>
  );
}

export function AiBudgetModal({
  host,
  capUsd,
  userCapUsd,
  spentUsd,
  ceilingUsd,
  thbPerUsd,
  onClose,
  onSaved,
}: {
  host: Host;
  capUsd: number;
  userCapUsd: number;
  spentUsd: number;
  /** The most the operator allows, when the server's settings say so. */
  ceilingUsd?: number;
  thbPerUsd?: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [orgText, setOrgText] = useState(String(capUsd));
  const [personText, setPersonText] = useState(String(userCapUsd));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Undefined until OpenRouter answered, so the range never moves under a finger; null when it cannot be read.
  const [router, setRouter] = useState<RouterMoney | null>();
  useEffect(() => {
    let active = true;
    void host.call<{ configured: false } | ({ configured: true } & RouterMoney)>('cloud.openrouter').then(
      (answer) => active && setRouter(answer.configured ? answer : null),
      () => active && setRouter(null),
    );
    return () => {
      active = false;
    };
  }, [host]);

  const most = Math.min(ceilingUsd ?? MOST_USD, MOST_USD);
  const org = amount(orgText, most);
  const person = amount(personText, MOST_USD);
  const changed = org !== capUsd || person !== userCapUsd;
  const left = org === undefined ? undefined : org - spentUsd;
  const keyLeft = router?.key?.remaining ?? Infinity;
  const creditLeft = router?.account?.remaining ?? Infinity;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (org === undefined || person === undefined) return;
    setBusy(true);
    setFailed(false);
    try {
      await host.call('cloud.adminBudget.save', { orgMonthlyUsd: org, userMonthlyUsd: person });
      onSaved();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <Modal title="ปรับงบ AI ต่อเดือน" onClose={onClose}>
      {router === undefined ? (
        <Skeleton />
      ) : (
        <form className="budget-form" onSubmit={save}>
          <BudgetRow
            label="งบทั้งองค์กร"
            text={orgText}
            usd={org}
            reach={orgReach({
              capUsd,
              spentUsd,
              creditLeft: router?.account?.remaining,
              keyLimit: router?.key?.limit,
              ceilingUsd,
            })}
            most={most}
            thbPerUsd={thbPerUsd}
            disabled={busy}
            onChange={setOrgText}
          />
          <BudgetRow
            label="โควตาต่อคน"
            text={personText}
            usd={person}
            reach={personReach(org ?? capUsd, userCapUsd)}
            most={MOST_USD}
            thbPerUsd={thbPerUsd}
            disabled={busy}
            onChange={setPersonText}
          />
          {left !== undefined &&
            (left > 0 ? (
              <p>
                เดือนนี้ใช้ไป {money.format(spentUsd)} เหลือให้ใช้อีก {money.format(left)}
              </p>
            ) : (
              <p className="warning-note">
                เดือนนี้ใช้ไปแล้ว {money.format(spentUsd)} ถ้าตั้งงบเท่านี้ พนักงานจะใช้ AI
                ไม่ได้จนถึงเดือนหน้า
              </p>
            ))}
          {/* Only the one that runs out first: raising the other would not help yet. */}
          {left !== undefined && left > Math.min(keyLeft, creditLeft) && (
            <p className="warning-note">
              {keyLeft <= creditLeft ? (
                <>
                  วงเงินของ API key เหลือ {money.format(keyLeft)} จะหมดก่อนงบนี้{' '}
                  <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer">
                    เพิ่มวงเงินที่ OpenRouter
                  </a>
                </>
              ) : (
                <>
                  เครดิต OpenRouter เหลือ {money.format(creditLeft)} จะหมดก่อนงบนี้{' '}
                  <a href="https://openrouter.ai/settings/credits" target="_blank" rel="noreferrer">
                    เติมเครดิต
                  </a>
                </>
              )}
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
            <button
              className="primary"
              disabled={busy || !changed || org === undefined || person === undefined}
            >
              <Swap busy={busy} label="บันทึกงบ" busyLabel="กำลังบันทึก…" />
            </button>
          </footer>
        </form>
      )}
    </Modal>
  );
}
