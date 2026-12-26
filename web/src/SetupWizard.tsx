import { useEffect, useId, useState } from 'react';
import type { MemberProfile } from '../../packages/harness-core/src/contracts.ts';
import {
  AVATAR_IDS,
  DEFAULT_ASSISTANT,
  DEFAULT_PROFILE,
  INTERACTION_STYLES,
  LANGUAGE_STYLES,
  PERSONALITIES,
  RETIRED_AVATAR_IDS,
  normalizeProfile,
  type InteractionStyleId,
  type Personality,
} from '../../packages/harness-core/src/assistant-profile.ts';
import { TEAMS } from '../../packages/harness-core/vendor/desktop/teams.ts';
import { Bell, Lock } from 'lucide-react';
import { Avatar, BrandSymbol, Busy } from './components.tsx';
import { Check, ChevronLeft, ChevronRight, ShieldCheck, Sparkles, X } from './icons.tsx';
import { ThemeChoice, type Theme } from './ThemeSelect.tsx';
import { cloudMode } from './gateway.ts';
import type { Host } from './host.ts';
import type { Snapshot } from '../../packages/harness-core/src/contracts.ts';

/** Raise when setup steps change enough that staff should be offered the wizard again. */
export const SETUP_VERSION = 1;
const TOTAL_STEPS = 4;
const cloud = cloudMode();

type Props = {
  host: Host;
  data: Snapshot;
  tenant: string;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  refresh: () => Promise<void>;
  fail: (error: unknown) => void;
  onComplete: (action: 'done' | 'tour' | 'skip') => void;
};

type PushInfo = {
  enabled: boolean;
  publicKey: string | null;
  deviceCount: number;
};

function isAppleTouchNonStandalone(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const apple =
    /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!apple) return false;
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean((navigator as { standalone?: boolean }).standalone);
  return !standalone;
}

export function SetupWizard({ host, data, tenant, theme, onTheme, refresh, fail, onComplete }: Props) {
  const stored = data.profiles?.find((p) => p.tenant_id === tenant);
  const initialProfile = normalizeProfile(stored || DEFAULT_PROFILE);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState(() => ({
    ...initialProfile,
    display_name: initialProfile.display_name || data.user.name || '',
  }));
  const [busy, setBusy] = useState(false);
  const [pushInfo, setPushInfo] = useState<PushInfo | null>(null);
  const headingId = useId();

  useEffect(() => {
    let live = true;
    host
      .call<PushInfo>('push.config')
      .then((info) => live && setPushInfo(info))
      .catch(() => live && setPushInfo(null));
    return () => {
      live = false;
    };
  }, [host]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onComplete('skip');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onComplete]);

  const set = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const styleCards: [string, string, string][] = [
    ...(['coworker', 'professional', 'concise'] as Personality[]).map((id): [string, string, string] => [
      id,
      PERSONALITIES[id].label,
      PERSONALITIES[id].summary,
    ]),
    ...Object.values(INTERACTION_STYLES).map((s): [string, string, string] => [
      s.id,
      s.thaiName || s.displayName,
      s.summary,
    ]),
  ];

  const fallback = (draft.display_name || data.user.name || data.user.email || 'S')
    .trim()
    .slice(0, 1)
    .toUpperCase();

  const submit = async (nextAction: 'done' | 'tour') => {
    setBusy(true);
    try {
      await host.call<MemberProfile>('profile.save', {
        tenant,
        ...draft,
        ...(cloud && stored?.avatar_image && !draft.avatar ? { avatar_image: stored.avatar_image } : {}),
      });
      await refresh();
      onComplete(nextAction);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const pushSupported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;
  const iosGuide = isAppleTouchNonStandalone();

  return (
    <div className="setup-wizard-backdrop">
      <div
        className="setup-wizard"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        data-step={step + 1}
      >
        <div className="setup-wizard-head">
          <div className="setup-wizard-brand">
            <BrandSymbol />
            <div>
              <h2 id={headingId}>
                {step === 0 && 'ยินดีต้อนรับสู่ STeP AI'}
                {step === 1 && 'ข้อมูลของคุณและทีม'}
                {step === 2 && 'ตั้งค่าผู้ช่วยส่วนตัว'}
                {step === 3 && 'หน้าจอและการแจ้งเตือน'}
              </h2>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            disabled={busy}
            aria-label="ปิดตัวช่วยตั้งค่า"
            onClick={() => onComplete('skip')}
          >
            <X size={18} />
          </button>
        </div>

        {/* The step count lives with the progress bar, not as a label above the heading. */}
        <div className="setup-wizard-progress">
          {Array.from({ length: TOTAL_STEPS }, (_, idx) => (
            <span key={idx} className={idx <= step ? 'active' : ''} aria-hidden="true" />
          ))}
          <span className="sr-only">
            ขั้นตอน {step + 1} / {TOTAL_STEPS}
          </span>
        </div>

        <div className="setup-wizard-body">
          {step === 0 && (
            <div className="setup-wizard-section">
              <p className="setup-wizard-lead">
                ตั้งค่าสั้น ๆ ไม่เกิน 1 นาที เพื่อให้ผู้ช่วยเรียกชื่อคุณ คุ้นเคยกับบริบททีม
                และพูดในสไตล์ที่คุณถนัดตั้งแต่ข้อความแรก
              </p>
              <div className="setup-wizard-pillars">
                <div className="setup-pillar">
                  <Lock size={18} />
                  <div>
                    <strong>พื้นที่ทำงานและความจำส่วนตัว</strong>
                    <p>ประวัติสนทนา ไฟล์แนบ และความจำของคุณแยกเฉพาะบัญชี แก้ไขหรือลบได้ทุกเมื่อ</p>
                  </div>
                </div>
                <div className="setup-pillar">
                  <ShieldCheck size={18} />
                  <div>
                    <strong>คัดกรองข้อมูลส่วนบุคคลอัตโนมัติ</strong>
                    <p>ตรวจจับและปิดบังเลขบัตร ข้อมูลลับ และข้อมูลส่วนบุคคลก่อนส่งออกไปประมวลผล</p>
                  </div>
                </div>
                <div className="setup-pillar">
                  <Sparkles size={18} />
                  <div>
                    <strong>คุณเป็นผู้ตรวจและอนุมัติเสมอ</strong>
                    <p>รองรับโหมดวางแผน งานเอกสาร STeP และการสร้างสื่อ โดยขออนุมัติก่อนส่งออกหรือลงมือจริง</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="setup-wizard-section">
              <div className="setup-wizard-avatar-row">
                <Avatar
                  id={draft.avatar}
                  picture={draft.avatar ? '' : stored?.avatar_image}
                  fallback={fallback}
                  className="large"
                />
                <div className="setup-wizard-avatar-list" role="radiogroup" aria-label="เลือกรูปแทนตัว">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!draft.avatar}
                    aria-label="ใช้อักษรย่อ"
                    className="avatar-option"
                    onClick={() => set('avatar', '')}
                  >
                    <Avatar fallback={fallback} />
                  </button>
                  {AVATAR_IDS.filter((id) => !RETIRED_AVATAR_IDS.includes(id) || id === draft.avatar)
                    .slice(0, 11)
                    .map((id, idx) => (
                      <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={draft.avatar === id}
                        aria-label={`ภาพแทนตัวที่ ${idx + 1}`}
                        className="avatar-option"
                        onClick={() => set('avatar', id)}
                      >
                        <Avatar id={id} fallback="" />
                      </button>
                    ))}
                </div>
              </div>

              <div className="form-grid">
                <label>
                  ชื่อเรียกของคุณ
                  <input
                    value={draft.display_name}
                    maxLength={60}
                    placeholder={data.user.name || 'เช่น ต้น'}
                    onChange={(e) => set('display_name', e.target.value)}
                  />
                </label>
                <label>
                  ทีมหลักของคุณ
                  <select value={draft.team} onChange={(e) => set('team', e.target.value)}>
                    <option value="">ยังไม่แน่ใจ เลือกภายหลัง</option>
                    {TEAMS.map((team) => (
                      <option key={team.id} value={team.id}>
                        {team.id.toUpperCase()} {team.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="small muted">
                ทีมช่วยให้ผู้ช่วยเลือกเทมเพลตและบริบทงานได้ตรงขึ้น
                โดยไม่เปลี่ยนแปลงสิทธิ์การเข้าถึงเอกสารของคุณ
                {cloud && ' ผู้ดูแลเห็นทีมนี้ในหน้าการใช้จ่าย'}
              </p>
            </div>
          )}

          {step === 2 && (
            <div className="setup-wizard-section">
              <div className="form-grid">
                <label>
                  ชื่อผู้ช่วยของคุณ
                  <input
                    value={draft.assistant_name}
                    maxLength={60}
                    placeholder={DEFAULT_ASSISTANT}
                    onChange={(e) => set('assistant_name', e.target.value)}
                  />
                </label>
                <label>
                  ภาษาในแชต
                  <select
                    value={draft.chat_language}
                    onChange={(e) => set('chat_language', e.target.value as typeof draft.chat_language)}
                  >
                    <option value="auto">ตามภาษาที่พิมพ์</option>
                    <option value="th">ไทย</option>
                    <option value="en">English</option>
                  </select>
                </label>
              </div>

              <div className="setup-wizard-field-group">
                <span className="setup-wizard-label">สไตล์การพูดของผู้ช่วย</span>
                <div
                  className="style-grid"
                  role="radiogroup"
                  aria-label="สไตล์การพูดของผู้ช่วยในตัวช่วยตั้งค่า"
                >
                  {styleCards.map(([id, label, summary]) => {
                    const documented = id in INTERACTION_STYLES;
                    const active = documented
                      ? draft.interaction_style === id
                      : draft.interaction_style === 'standard' && draft.personality === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className="style-card"
                        onClick={() =>
                          documented
                            ? set('interaction_style', id as InteractionStyleId)
                            : setDraft((prev) => ({
                                ...prev,
                                personality: id as Personality,
                                interaction_style: 'standard',
                              }))
                        }
                      >
                        <strong>{label}</strong>
                        <small>{summary}</small>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="setup-wizard-field-group">
                <span className="setup-wizard-label">สำเนียงภาษา</span>
                <div className="style-grid" role="radiogroup" aria-label="สำเนียงภาษาในตัวช่วยตั้งค่า">
                  {(
                    [
                      ['standard', 'ภาษาไทยมาตรฐาน', 'ชัดเจน เหมาะกับงานทั่วไปและเอกสาร'],
                      ...Object.values(LANGUAGE_STYLES).map((s) => [s.id, s.displayName, s.summary]),
                      ['custom', 'กำหนดเอง', 'ระบุภาษาพูดหรือสำเนียง เช่น ภาษาใต้ อีสาน'],
                    ] as [(typeof draft)['language_style'], string, string][]
                  ).map(([id, label, summary]) => (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={draft.language_style === id}
                      className="style-card"
                      onClick={() => set('language_style', id)}
                    >
                      <strong>{label}</strong>
                      <small>{summary}</small>
                    </button>
                  ))}
                </div>
                {draft.language_style === 'custom' && (
                  <label className="setup-wizard-field-group">
                    <span className="setup-wizard-label">ภาษาพูดหรือสำเนียงที่ต้องการ</span>
                    <input
                      value={draft.custom_language_style}
                      maxLength={200}
                      placeholder="เช่น ภาษาใต้ เป็นกันเอง แทรกคำเช่น หรอย, หลาด, นิ"
                      onChange={(e) => set('custom_language_style', e.target.value)}
                    />
                  </label>
                )}
              </div>

              <div className="persona-summary" aria-live="polite">
                <strong>ตัวอย่างการเรียกและสไตล์:</strong> ผู้ช่วย{' '}
                <b>{draft.assistant_name || DEFAULT_ASSISTANT}</b> จะเรียกคุณว่า{' '}
                <b>{draft.display_name || data.user.name || 'คุณ'}</b> สำเนียง{' '}
                <b>
                  {draft.language_style === 'northern-thai'
                    ? LANGUAGE_STYLES['northern-thai'].displayName
                    : draft.language_style === 'custom' && draft.custom_language_style
                      ? draft.custom_language_style
                      : draft.language_style === 'custom'
                        ? 'กำหนดเอง'
                        : 'ภาษาไทยมาตรฐาน'}
                </b>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="setup-wizard-section">
              <div className="setup-wizard-panel">
                <div>
                  <strong>ธีมหน้าจอ</strong>
                  <p className="small muted">เปลี่ยนได้ทันทีและจำไว้ในเครื่องนี้</p>
                </div>
                <ThemeChoice theme={theme} onChange={onTheme} />
              </div>

              <div className="setup-wizard-panel vertical">
                <div className="setup-wizard-panel-head">
                  <Bell size={18} />
                  <div>
                    <strong>การแจ้งเตือนงานเสร็จบนมือถือและเบราว์เซอร์</strong>
                    <p className="small muted">
                      ส่งเฉพาะสถานะว่างานเสร็จหรือรอตรวจ ไม่ส่งข้อความหรือข้อมูลเอกสารผ่านระบบแจ้งเตือน
                    </p>
                  </div>
                </div>
                {iosGuide ? (
                  <p className="small">
                    บน iPhone / iPad แนะนำกดปุ่ม <strong>แชร์</strong> แล้วเลือก{' '}
                    <strong>เพิ่มไปยังหน้าจอโฮม</strong> ก่อน แล้วค่อยเปิดรับการแจ้งเตือนในหน้า ตั้งค่า
                  </p>
                ) : pushInfo?.enabled && pushSupported ? (
                  <p className="small">
                    {pushInfo.deviceCount > 0
                      ? `เปิดใช้งานแล้ว (${pushInfo.deviceCount} อุปกรณ์) ปรับรายละเอียดได้ที่หน้าตั้งค่า หัวข้อบัญชีและองค์กร`
                      : 'เปิดใช้งานได้ภายหลังที่หน้าตั้งค่า หัวข้อการแจ้งเตือน'}
                  </p>
                ) : (
                  <p className="small muted">
                    เปิดหรือปรับการแจ้งเตือนภายหลังได้ที่หน้าตั้งค่า หัวข้อบัญชีและองค์กร
                  </p>
                )}
              </div>

              <div className="persona-summary">
                <strong>พร้อมเริ่มต้นแล้ว!</strong>{' '}
                คุณสามารถกลับมาเปิดตัวช่วยตั้งค่านี้หรือแก้ไขทุกหัวข้อได้ตลอดเวลาในเมนู <b>ตั้งค่า</b>
              </div>
            </div>
          )}
        </div>

        <div className="setup-wizard-foot">
          <button type="button" className="quiet" disabled={busy} onClick={() => onComplete('skip')}>
            ข้ามตอนนี้
          </button>
          <div className="setup-wizard-nav">
            {step > 0 && (
              <button type="button" disabled={busy} onClick={() => setStep((s) => Math.max(0, s - 1))}>
                <ChevronLeft size={16} />
                ย้อนกลับ
              </button>
            )}
            {step < TOTAL_STEPS - 1 ? (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => setStep((s) => Math.min(TOTAL_STEPS - 1, s + 1))}
              >
                ถัดไป
                <ChevronRight size={16} />
              </button>
            ) : (
              <>
                <button type="button" disabled={busy} onClick={() => void submit('tour')}>
                  บันทึกและดูทัวร์แนะนำ
                </button>
                <button type="button" className="primary" disabled={busy} onClick={() => void submit('done')}>
                  {busy ? <Busy label="" /> : <Check size={16} />}
                  บันทึกและเริ่มใช้งาน
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
