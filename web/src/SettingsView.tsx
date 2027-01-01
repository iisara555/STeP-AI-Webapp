import { useEffect, useState } from 'react';
import {
  Blocks,
  BookOpen,
  Brain,
  ChevronRight,
  Search,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Info,
  Link2,
  LogOut,
  Pause,
  Play,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Unlink,
  Users,
} from './icons.tsx';
import type { AiService, Membership } from '../../packages/harness-core/src/contracts.ts';
import type { ViewProps } from './App.tsx';
import { Busy, FreeTierNote, Modal, bytes, number } from './components.tsx';
import { FontStyleChoice, ThemeChoice, useFontStyle, type Theme } from './ThemeSelect.tsx';
import { useSeasonEffect } from './Snowfall.tsx';
import { SEASON_LABELS } from './snow-season.ts';
import { OpenRouterTrial } from './OpenRouterTrial.tsx';
import { ProfileSettings } from './ProfileSettings.tsx';
import { PushSettings } from './PushSettings.tsx';
import { cloudMode } from './gateway.ts';
import { MorningBriefSettings } from './MorningBrief.tsx';
import { StartHeadlineSwitch } from './start-headline.tsx';
import { MemoryAutoSwitch } from './MemoryNotices.tsx';
import { CloudAdmin, CloudUsage, type AdminSection } from './CloudUsage.tsx';
import { DesktopMove } from './DesktopMove.tsx';
import { KnowledgeSection } from './KnowledgeSection.tsx';
import { VaultSettings } from './VaultSettings.tsx';
import { ConnectorsSettings, type ConnectorsState } from './ConnectorsSettings.tsx';

/** Cloud Workspace has the person's own settings; AI, Google, usage and members are managed for the organization. */
const cloud = cloudMode();
const CLOUD_TABS = new Set(['profile', 'knowledge', 'account', 'google', 'apps', 'privacy', 'usage', 'team']);
type GoogleState = { status: string; services: string[]; configured?: boolean };
/** Google Workspace permissions a Cloud Workspace person can grant (writes always ask per-action confirmation). */
const CLOUD_GOOGLE: [string, string][] = [
  ['calendar-read', 'อ่านนัดหมายใน Google Calendar'],
  ['calendar', 'สร้างและแก้ไขนัดหมายใน Google Calendar'],
  ['tasks-read', 'อ่านงานใน Google Tasks'],
  ['tasks', 'สร้างและแก้ไขงานใน Google Tasks'],
  ['gmail-read', 'อ่านอีเมลใน Gmail'],
  ['gmail-draft', 'สร้างและแก้ไขฉบับร่างอีเมลใน Gmail'],
  ['gmail-send', 'ส่งอีเมลผ่าน Gmail'],
  ['drive-read', 'อ่านไฟล์ใน Google Drive'],
  ['drive', 'สร้างและแก้ไขเอกสาร Docs, Sheets, Slides, Forms และ Drive'],
  ['apps-script', 'เขียนและติดตั้ง Google Apps Script'],
];
/** The choices differ from what Google granted: connecting again asks Google for the new set. */
const sameServices = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
type Usage = {
  runs: { input_tokens: number; output_tokens: number; reserved_cents: number; status: string }[];
  visibleBytes: number;
  aiConfigured: boolean;
  model: string;
  ai?: AiService;
};
export function SettingsView({
  host,
  data,
  tenant,
  refresh,
  fail,
  onLogout,
  onTour,
  onSetupWizard,
  onBack,
  onTenantChange,
  initialTab,
  theme,
  onTheme,
  pendingSkillProposals = 0,
  onPendingSkillProposals,
}: ViewProps & {
  onLogout: () => void;
  /** Replays the first-time tour; absent where the app keeps none. */
  onTour?: () => void;
  /** Replays the first-time setup wizard; absent where the app keeps none. */
  onSetupWizard?: () => void;
  onBack: () => void;
  onTenantChange: (id: string) => void;
  initialTab?: string;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  pendingSkillProposals?: number;
  onPendingSkillProposals?: (count: number) => void;
}) {
  const [tab, setTab] = useState(
      initialTab && (!cloud || CLOUD_TABS.has(initialTab)) ? initialTab : 'profile',
    ),
    [query, setQuery] = useState(''),
    [google, setGoogle] = useState<GoogleState | null>(null),
    /** Apps outside Google (ConnectorsSettings.tsx): the tab shows only where the administrator set some up. */
    [apps, setApps] = useState<ConnectorsState | null>(null),
    [usage, setUsage] = useState<Usage | null>(null),
    [members, setMembers] = useState<Membership[]>([]),
    [invites, setInvites] = useState<{ email: string; accepted_at: string | null }[]>([]),
    [busy, setBusy] = useState(false),
    [inviting, setInviting] = useState(false),
    [disconnect, setDisconnect] = useState(false),
    /** Cloud Workspace: the Google services to ask for on the next connect. */
    [chosen, setChosen] = useState<string[]>(['calendar-read', 'tasks-read']),
    [notice, setNotice] = useState('');
  const [fontStyle, setFontStyle] = useFontStyle();
  const seasonFx = useSeasonEffect();
  const [adminSection, setAdminSection] = useState<AdminSection>('overview');
  const own = data.memberships.find((m) => m.tenant_id === tenant),
    org = data.tenants.find((t) => t.id === tenant)!,
    admin = own?.role === 'owner' || own?.role === 'admin';
  useEffect(() => {
    if (!initialTab || (cloud && !CLOUD_TABS.has(initialTab))) return;
    setTab(initialTab === 'team' && !admin ? 'account' : initialTab);
  }, [initialTab, admin]);
  const load = async () => {
    if (cloud) {
      const next = await host.call<GoogleState>('google.state');
      setGoogle(next);
      if (!host.demo)
        void host
          .call<ConnectorsState>('connectors.state')
          .then(setApps)
          .catch(() => setApps(null));
      // Connecting again asks for what was allowed before.
      if (next.services?.length) setChosen(next.services);
      return;
    }
    const [g, u] = await Promise.all([
      host.call<GoogleState>('google.state', { tenant }),
      host.call<Usage>('usage', { tenant }),
    ]);
    setGoogle(g);
    setUsage(u);
    if (admin) {
      const result = await host.call<{
        members: Membership[];
        invites: { email: string; accepted_at: string | null }[];
      }>('admin.members', { tenant });
      setMembers(result.members);
      setInvites(result.invites);
    }
  };
  useEffect(() => {
    void load().catch(fail);
  }, [tenant, host]);
  const connect = async () => {
    setBusy(true);
    try {
      const result = await host.call<{ url: string }>('google.connect', {
        tenant,
        services: cloud ? chosen : ['calendar-read', 'drive-selected'],
      });
      if (host.demo) {
        await load();
        setNotice('เชื่อมต่อแล้วในโหมดตัวอย่าง');
      } else location.assign(result.url);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const control = async (state: string) => {
    setBusy(true);
    try {
      await host.call('google.control', { tenant, state });
      await load();
      setDisconnect(false);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const aiReady = Boolean(
    usage?.aiConfigured &&
    (usage.ai?.textOnly ? admin && org.free_ai_trial_enabled : org.monthly_ai_budget_cents > 0),
  );
  const totalTokens = usage?.runs.reduce((n, r) => n + r.input_tokens + r.output_tokens, 0) || 0;
  const cost = usage?.runs.reduce((n, r) => n + r.reserved_cents, 0) || 0;
  const tabs = [
    {
      key: 'profile',
      title: 'ทั่วไป',
      icon: SlidersHorizontal,
      terms: 'ชื่อ ทีม รูป โปรไฟล์ ผู้ช่วย ภาษา สไตล์ profile language',
    },
    {
      key: 'knowledge',
      title: 'คลังความรู้ STeP',
      icon: BookOpen,
      terms: 'คลังความรู้ ระเบียบ คู่มือ เอกสารองค์กร ประกาศ อัปเดต SHA-256 knowledge pack',
    },
    { key: 'ai', title: 'เชื่อมต่อ AI', icon: Sparkles, terms: 'โมเดล model Gemini OpenRouter ทดลอง วงเงิน' },
    {
      key: 'account',
      title: 'บัญชีและองค์กร',
      icon: Users,
      terms:
        'ธีม สี สว่าง มืด ฟอนต์ แบบอักษร มีหัว ไม่มีหัว ออกจากระบบ ทัวร์แนะนำ คู่มือ แจ้งเตือน มือถือ push theme font account tour ย้าย นำเข้า Desktop import หิมะ snow สงกรานต์ น้ำ songkran',
    },
    {
      key: 'google',
      title: 'Google Workspace',
      icon: Link2,
      terms: 'ปฏิทิน อีเมล ไฟล์ เชื่อมต่อ พัก Calendar Tasks Gmail Drive Apps Script สคริปต์ clasp',
    },
    {
      key: 'apps',
      title: 'แอปอื่น',
      icon: Blocks,
      terms: 'แอป เชื่อมต่อ Notion Slack MCP connector',
    },
    {
      key: 'privacy',
      title: 'ความเป็นส่วนตัว',
      icon: ShieldCheck,
      terms: 'ข้อมูล privacy vault รหัสผ่าน บัญชีเว็บ เข้าสู่ระบบ password',
    },
    {
      key: 'usage',
      title: 'ปริมาณการใช้',
      icon: FolderOpen,
      terms: 'พื้นที่ จำนวนครั้ง โควตา usage quota storage',
    },
    ...(admin
      ? [
          {
            key: 'team',
            title: cloud ? 'ผู้ดูแลระบบ' : 'จัดการสมาชิก',
            icon: Users,
            terms:
              'สมาชิก เชิญ admin ' +
              (cloud
                ? 'OpenRouter โมเดล model routing policy นโยบาย browser web search chromium knowledge คลังความรู้ audit log csv โควตา quota แผนก การใช้จ่าย เครดิต credit วงเงิน ยอดคงเหลือ ความเห็น ข้อเสนอแนะ แจ้งปัญหา คะแนนคำตอบ feedback สมาชิก token ค่าใช้จ่าย'
                : ''),
          },
        ]
      : []),
  ].filter(
    (item) =>
      (item.key !== 'apps' || Boolean(apps?.configured && apps.apps.length)) &&
      (!cloud || (CLOUD_TABS.has(item.key) && (item.key !== 'google' || google?.configured))),
  );
  const term = query.trim().toLowerCase();
  const matches = tabs.filter((item) => (item.title + ' ' + item.terms).toLowerCase().includes(term));
  const selectTab = (key: string) => {
    if (key === 'team' && term) {
      if (/feedback|ความเห็น|ข้อเสนอแนะ|แจ้งปัญหา|คะแนน/.test(term)) setAdminSection('feedback');
      else if (/audit|csv|ประวัติคำสั่ง/.test(term)) setAdminSection('audit');
      else if (/โควตา|quota|แผนก|การใช้จ่าย/.test(term)) setAdminSection('usage');
      else if (/openrouter|model|โมเดล|routing|policy|นโยบาย|เครดิต|credit|วงเงิน|ยอดคงเหลือ/.test(term))
        setAdminSection('ai');
      else if (/สมาชิก|token|ค่าใช้จ่าย/.test(term)) setAdminSection('members');
    }
    setTab(key);
    setQuery('');
    const button = document.getElementById('settings-tab-' + key);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>การตั้งค่า</h1>
          <p>จัดการบัญชี บริการที่เชื่อมต่อ และผู้ช่วยของคุณ</p>
        </div>
        <button type="button" onClick={onBack}>
          กลับไปทำงาน
        </button>
      </div>
      {/* As on Desktop: one row of icon tabs, the open one underlined in yellow. */}
      <div className="settings-layout">
        <div className="settings-tabs" role="tablist" aria-label="หมวดการตั้งค่า">
          {tabs.map((item) => (
            <button
              key={item.key}
              role="tab"
              id={'settings-tab-' + item.key}
              aria-controls="settings-panel"
              aria-selected={tab === item.key}
              className={tab === item.key ? 'active' : ''}
              onClick={() => selectTab(item.key)}
            >
              <item.icon size={15} />
              {item.title}
              {item.key === 'knowledge' && admin && pendingSkillProposals > 0 && (
                <span className="pending-count-badge" aria-label={`รอตรวจ ${pendingSkillProposals} รายการ`}>
                  {pendingSkillProposals > 99 ? '99+' : pendingSkillProposals}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="settings-finder">
          <label className="search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              aria-label="ค้นหาการตั้งค่า"
              placeholder="ค้นหาการตั้งค่า เช่น ภาษา บัญชี Google"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setQuery('');
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length === 1) {
                  selectTab(matches[0].key);
                }
              }}
            />
          </label>
          {term && (
            <div role="region" aria-label="ผลค้นหาการตั้งค่า">
              {matches.length ? (
                matches.map((item) => (
                  <button key={item.key} onClick={() => selectTab(item.key)}>
                    {item.title}
                    <ChevronRight size={15} />
                  </button>
                ))
              ) : (
                <p className="muted small" role="status">
                  ไม่พบหมวดที่ตรงกับคำค้น
                </p>
              )}
            </div>
          )}
        </div>
        <section
          className="settings-content"
          id="settings-panel"
          role="tabpanel"
          aria-labelledby={'settings-tab-' + tab}
        >
          {notice && (
            <p className="success-notice" role="status">
              {notice}
            </p>
          )}
          {tab === 'profile' && (
            <ProfileSettings
              key={tenant}
              host={host}
              data={data}
              tenant={tenant}
              workspace={null}
              refresh={refresh}
              fail={fail}
              onSaved={() => setNotice('บันทึกโปรไฟล์และผู้ช่วยแล้ว')}
            />
          )}
          {tab === 'account' && (
            <>
              <h2 className="sr-only">บัญชีและองค์กร</h2>
              <div className="settings-card">
                <div className="account-details">
                  <span className="avatar-badge large" aria-hidden="true">
                    {(data.user.name || data.user.email || 'S').slice(0, 1).toUpperCase()}
                  </span>
                  <div>
                    <h3>{data.user.name || 'บัญชีของคุณ'}</h3>
                    <p>{data.user.email}</p>
                    <span className="badge">ลงชื่อเข้าใช้ด้วย Google</span>
                  </div>
                </div>
                <label>
                  องค์กร
                  <select value={tenant} onChange={(e) => onTenantChange(e.target.value)}>
                    {data.tenants.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="muted">
                  สิทธิ์ของคุณ:{' '}
                  {own?.role === 'owner'
                    ? 'เจ้าขององค์กร'
                    : own?.role === 'admin'
                      ? 'ผู้ดูแลองค์กร'
                      : 'พนักงาน'}
                </p>
                <div className="theme-field">
                  <span aria-hidden="true">ธีมหน้าจอ</span>
                  <ThemeChoice theme={theme} onChange={onTheme} />
                </div>
                <div className="theme-field">
                  <span aria-hidden="true">แบบอักษรภาษาไทย</span>
                  <FontStyleChoice fontStyle={fontStyle} onChange={setFontStyle} />
                </div>
                {seasonFx.season && (
                  <label className="theme-field snow-field">
                    <span>{SEASON_LABELS[seasonFx.season]}</span>
                    <input
                      type="checkbox"
                      role="switch"
                      checked={seasonFx.on}
                      onChange={(e) => seasonFx.setOn(e.target.checked)}
                    />
                  </label>
                )}
                <div className="account-actions">
                  {onSetupWizard && (
                    <button onClick={onSetupWizard}>
                      <SlidersHorizontal size={16} />
                      เปิดตัวช่วยตั้งค่าเริ่มต้น
                    </button>
                  )}
                  {onTour && (
                    <button onClick={onTour}>
                      <Info size={16} />
                      ดูทัวร์แนะนำอีกครั้ง
                    </button>
                  )}
                  <button onClick={onLogout}>
                    <LogOut size={16} />
                    ออกจากระบบในเครื่องนี้
                  </button>
                </div>
              </div>
              {cloud && <PushSettings host={host} fail={fail} />}
              {cloud && !host.demo && <DesktopMove host={host} onMoved={refresh} fail={fail} />}
            </>
          )}
          {tab === 'knowledge' && cloud && (
            <KnowledgeSection
              host={host}
              fail={fail}
              pendingSkillProposals={pendingSkillProposals}
              onPendingSkillProposals={onPendingSkillProposals}
            />
          )}
          {tab === 'ai' && (
            <>
              <h2 className="sr-only">เชื่อมต่อ AI</h2>
              <p className="muted">STeP จัดการบริการและวงเงินให้ คุณไม่ต้องตั้งค่า API key เอง</p>
              <FreeTierNote ai={usage?.ai} />
              <div className="settings-card">
                <div className="service-status">
                  <span className="service-icon">
                    <Brain size={27} />
                  </span>
                  <div>
                    <h3>AI ขององค์กร</h3>
                    <p>{usage?.ai?.displayName || usage?.model || 'Google Gemini API'}</p>
                  </div>
                  <span className={'badge ' + (aiReady ? 'ready' : '')}>
                    {aiReady ? 'พร้อมใช้' : 'ยังไม่พร้อมใช้'}
                  </span>
                </div>
                {!aiReady && (
                  <p className="warning-note">
                    {usage?.ai?.textOnly
                      ? admin
                        ? 'เซิร์ฟเวอร์เลือก OpenRouter รุ่นฟรีสำหรับผู้ดูแล แชตองค์กรยังต้องเปิดทดลองแยกต่างหาก คุณใช้ช่องทดลองข้อความด้านล่างได้เมื่อผู้ดูแลระบบตั้งค่าแล้ว'
                        : 'รุ่นฟรีเปิดให้ผู้ดูแลทดลองเท่านั้น'
                      : admin
                        ? 'ตั้งค่าคีย์ที่ฝั่งเซิร์ฟเวอร์ แล้วกำหนดวงเงินและอัตราค่าบริการก่อนเปิดใช้งาน'
                        : 'ผู้ดูแลกำลังเตรียมบริการ AI และวงเงินขององค์กร'}
                  </p>
                )}
                <p className="small muted">
                  แชต อ่านเอกสาร และตรวจใบเสร็จใช้วงเงินร่วมกัน ไม่มีการเปลี่ยนผู้ให้บริการอัตโนมัติ
                </p>
              </div>
              {admin && <OpenRouterTrial key={tenant} host={host} tenant={tenant} />}
              {admin && !usage?.ai?.textOnly && (
                <form
                  className="settings-card"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const form = new FormData(e.currentTarget);
                    setBusy(true);
                    try {
                      await host.call('admin.ai', {
                        tenant,
                        budgetCents: Math.round(Number(form.get('budget')) * 100),
                        inputRate: Number(form.get('inputRate')),
                        outputRate: Number(form.get('outputRate')),
                      });
                      await refresh();
                      await load();
                      setNotice('บันทึกวงเงินแล้ว');
                    } catch (err) {
                      fail(err);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <h3>วงเงินสำหรับช่วงทดลอง</h3>
                  <p className="muted small">
                    วงเงินในแอปช่วยจำกัดการเริ่มงาน ควรตรวจยอดจริงกับ Google
                    และตั้งอัตราให้ครอบคลุมโมเดลแชตกับ embedding ก่อนเปิดใช้
                  </p>
                  <label>
                    วงเงินต่อเดือน (USD)
                    <input
                      name="budget"
                      type="number"
                      min="0"
                      max="1000"
                      step="0.01"
                      defaultValue={org.monthly_ai_budget_cents / 100}
                      required
                    />
                  </label>
                  <label>
                    ราคา input ต่อ 1 ล้าน tokens (US cents)
                    <input
                      name="inputRate"
                      type="number"
                      min="0.01"
                      step="0.01"
                      defaultValue={org.input_cents_per_million || ''}
                      required
                    />
                  </label>
                  <label>
                    ราคา output ต่อ 1 ล้าน tokens (US cents)
                    <input
                      name="outputRate"
                      type="number"
                      min="0.01"
                      step="0.01"
                      defaultValue={org.output_cents_per_million || ''}
                      required
                    />
                  </label>
                  <button className="primary" disabled={busy}>
                    บันทึกวงเงิน
                  </button>
                </form>
              )}
            </>
          )}
          {tab === 'google' && (
            <>
              <h2 className="sr-only">Google Workspace</h2>
              <p className="muted">
                {cloud
                  ? 'เลือกบริการที่ต้องการให้ AI อ่านเมื่อถามในแชต คุณพักหรือยกเลิกการเชื่อมต่อได้ที่นี่'
                  : 'แยกจากการล็อกอินเข้า STeP คุณหยุดหรือยกเลิกสิทธิ์ได้'}
              </p>
              <div className="settings-card">
                <div className="service-status">
                  <span className="google-letter">G</span>
                  <div>
                    <h3>บัญชี Google ของคุณ</h3>
                    <p>{data.user.email}</p>
                  </div>
                  <span className={'badge ' + (google?.status === 'ready' ? 'ready' : '')}>
                    {google?.status === 'ready'
                      ? 'พร้อมใช้'
                      : google?.status === 'paused'
                        ? 'หยุดการใช้งานไว้'
                        : google?.status === 'reauth_required'
                          ? 'ต้องเชื่อมต่ออีกครั้ง'
                          : 'ยังไม่ได้เชื่อมต่อ'}
                  </span>
                </div>
                <ul className="plain-list">
                  {cloud ? (
                    CLOUD_GOOGLE.map(([id, label]) => (
                      <li key={id}>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={chosen.includes(id)}
                            disabled={chosen.length === 1 && chosen.includes(id)}
                            onChange={(e) =>
                              setChosen((old) =>
                                e.target.checked ? [...old, id] : old.filter((value) => value !== id),
                              )
                            }
                          />
                          <span>{label}</span>
                          {google?.status === 'ready' && google.services?.includes(id) && (
                            <CheckCircle2 size={15} aria-label="อนุญาตแล้ว" />
                          )}
                        </label>
                        {id === 'apps-script' && chosen.includes(id) && (
                          <a
                            className="small"
                            href="https://script.google.com/home/usersettings"
                            target="_blank"
                            rel="noreferrer"
                          >
                            เปิด Google Apps Script API ในบัญชีก่อน (ครั้งเดียว)
                          </a>
                        )}
                      </li>
                    ))
                  ) : (
                    <>
                      <li>
                        <CheckCircle2 size={17} />
                        อ่านนัดหมายใน Google Calendar
                      </li>
                      <li>
                        <CheckCircle2 size={17} />
                        อ่านไฟล์ Drive ที่คุณเลือกให้แอปเข้าถึง
                      </li>
                    </>
                  )}
                </ul>
                <p className="small muted">
                  การอ่านไม่อนุญาตให้ส่งอีเมล แก้ปฏิทิน หรือแชร์ไฟล์ สิทธิ์ยังขึ้นกับนโยบายบัญชี Google
                  Workspace ของ STeP
                </p>
                <div className="inline-actions">
                  {google?.status === 'ready' ? (
                    <>
                      {cloud && !sameServices(chosen, google.services ?? []) && (
                        <button className="primary" disabled={busy} onClick={() => void connect()}>
                          <Link2 size={16} />
                          อนุญาตตามที่เลือก
                        </button>
                      )}
                      <button disabled={busy} onClick={() => void control('paused')}>
                        <Pause size={16} />
                        หยุดการใช้ข้อมูลบัญชี
                      </button>
                      <button onClick={() => setDisconnect(true)}>
                        <Unlink size={16} />
                        ยกเลิกการเชื่อมต่อ
                      </button>
                    </>
                  ) : google?.status === 'paused' ? (
                    <button className="primary" disabled={busy} onClick={() => void control('ready')}>
                      <Play size={16} />
                      กลับมาใช้ข้อมูลบัญชี
                    </button>
                  ) : (
                    <button className="primary" disabled={busy} onClick={() => void connect()}>
                      <Link2 size={16} />
                      {google?.status === 'reauth_required'
                        ? 'เชื่อมต่อ Google อีกครั้ง'
                        : 'เชื่อมต่อ Google'}
                    </button>
                  )}
                </div>
                {busy && <Busy label="กำลังตรวจการเชื่อมต่อ" />}
              </div>
              {cloud && google?.status === 'ready' && <MorningBriefSettings host={host} onError={fail} />}
            </>
          )}
          {tab === 'apps' && apps && (
            <>
              <h2 className="sr-only">แอปอื่น</h2>
              <ConnectorsSettings host={host} state={apps} onChange={setApps} onError={fail} />
            </>
          )}
          {tab === 'privacy' && (
            <>
              <h2 className="sr-only">ข้อมูลและความเป็นส่วนตัว</h2>
              <div className="settings-card">
                <h3>คุณเลือกสิ่งที่แชร์ได้</h3>
                <ul className="privacy-list">
                  <li>
                    <strong>ความจำส่วนตัว</strong>
                    <p>
                      {cloud
                        ? 'เจ้าของเท่านั้นที่เปิดอ่านผ่านแอปได้ ใช้กับงานของเจ้าของที่เกี่ยวข้อง'
                        : 'เจ้าของเท่านั้นที่เปิดอ่านผ่านแอปได้ ไม่ใช้ในบทสนทนาที่แชร์โดยอัตโนมัติ'}
                    </p>
                    {cloud && !host.demo && <MemoryAutoSwitch host={host} onError={fail} />}
                    {cloud && !host.demo && <StartHeadlineSwitch host={host} onError={fail} />}
                  </li>
                  <li>
                    <strong>เอกสารและบทสนทนา</strong>
                    <p>
                      {cloud
                        ? 'อยู่ใน Workspace ของคุณคนเดียว คนอื่นในองค์กรเปิดไม่ได้'
                        : 'เริ่มเป็นส่วนตัว เลือกแชร์ใน workspace ก่อนเพิ่มข้อมูลให้ทีม'}
                    </p>
                  </li>
                  <li>
                    <strong>การใช้ AI</strong>
                    <p>
                      {cloud
                        ? 'เมื่อคำถามต้องใช้ข้อมูลจาก Google เช่น “วันนี้มีประชุมไหม” AI จะอ่านจากบริการที่คุณเชื่อมไว้'
                        : 'แอปแสดงข้อมูลและบริการ AI ที่จะรับข้อมูลก่อนเริ่มงาน เอกสารที่อัปโหลดยังไม่ถูกส่งไป AI ทันที'}
                    </p>
                  </li>
                  <li>
                    <strong>เมื่อออกจากระบบ</strong>
                    <p>
                      ล้างข้อมูลหน้าจอและการเข้าใช้ในเครื่องนี้ ไม่เก็บบทสนทนาหรือเอกสารไว้ในแคชออฟไลน์ของ PWA
                    </p>
                  </li>
                  <li>
                    <strong>การดูแลระบบ</strong>
                    <p>
                      ผู้ดูแลสมาชิกไม่มีสิทธิ์เปิดเนื้อหาส่วนตัวผ่านแอปโดยอัตโนมัติ
                      {cloud ? 'ผู้ดูแลเครื่องเซิร์ฟเวอร์' : 'ผู้ถือสิทธิ์ดูแลฐานข้อมูล'}ยังมีอำนาจทางเทคนิค
                    </p>
                  </li>
                  {cloud && !host.demo && <VaultSettings host={host} />}
                </ul>
              </div>
            </>
          )}
          {cloud && tab === 'usage' && (
            <>
              <h2 className="sr-only">ปริมาณการใช้</h2>
              <CloudUsage host={host} onError={fail} />
            </>
          )}
          {cloud && tab === 'team' && admin && (
            <>
              <h2 className="sr-only">ผู้ดูแลระบบ</h2>
              <CloudAdmin host={host} onError={fail} section={adminSection} onSection={setAdminSection} />
            </>
          )}
          {!cloud && tab === 'usage' && (
            <>
              <h2 className="sr-only">ปริมาณการใช้</h2>
              <div className="usage-grid">
                <div className="metric">
                  <span>token เดือนนี้</span>
                  <strong>{number(totalTokens)}</strong>
                  <small>{admin ? 'ยอดรวมขององค์กร' : 'เฉพาะงานของคุณ'}</small>
                </div>
                <div className="metric">
                  <span>วงเงินที่ใช้และสำรองไว้</span>
                  <strong>${(cost / 100).toFixed(2)}</strong>
                  <small>เทียบยอดเรียกเก็บจริงกับผู้ให้บริการ</small>
                </div>
                <div className="metric">
                  <span>{admin ? 'พื้นที่ที่ใช้ในองค์กร' : 'พื้นที่ที่คุณใช้'}</span>
                  <strong>{bytes(usage?.visibleBytes || 0)}</strong>
                  <small>พื้นที่ส่วนตัวเริ่มต้น {bytes(org.member_storage_limit)}</small>
                </div>
              </div>
              <div className="settings-card">
                <h3>พื้นที่เริ่มต้นขององค์กร</h3>
                <p>
                  {bytes(org.storage_limit)} สำหรับไฟล์ที่อัปโหลดและภาพที่เตรียมอ่าน เอกสารบน Drive
                  เก็บเป็นรายการอ้างอิง
                </p>
                <p className="muted">
                  งานที่ยังไม่เสร็จหรือเชื่อมต่อขาดช่วงอาจยังสำรองวงเงินไว้
                  เพื่อป้องกันการใช้เกินโดยไม่ทราบยอดจากผู้ให้บริการ
                </p>
              </div>
            </>
          )}
          {!cloud && tab === 'team' && admin && (
            <>
              <div className="section-heading">
                <h2>จัดการสมาชิก</h2>
                <button className="primary" onClick={() => setInviting(true)}>
                  เชิญพนักงาน
                </button>
              </div>
              <p className="muted">เพิ่มรายชื่อก่อนให้พนักงานล็อกอินด้วย Google ไม่ส่งอีเมลอัตโนมัติ</p>
              <div className="settings-card member-list">
                {members.map((m) => (
                  <div key={m.user_id}>
                    <div>
                      <strong>{m.display_name || m.email || 'สมาชิก'}</strong>
                      <p>{m.email}</p>
                    </div>
                    <span className="badge">
                      {m.role === 'owner'
                        ? 'เจ้าของ'
                        : m.role === 'admin'
                          ? 'ผู้ดูแล'
                          : m.active
                            ? 'พร้อมใช้'
                            : 'ถูกระงับ'}
                    </span>
                    {m.role === 'member' && (
                      <button
                        onClick={() =>
                          void host
                            .call('admin.member-state', { tenant, userId: m.user_id, active: !m.active })
                            .then(load)
                            .catch(fail)
                        }
                      >
                        {m.active ? 'ระงับการเข้าใช้' : 'กลับมาใช้ได้'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {invites.filter((i) => !i.accepted_at).length > 0 && (
                <div className="settings-card">
                  <h3>รอพนักงานเข้าร่วม</h3>
                  {invites
                    .filter((i) => !i.accepted_at)
                    .map((i) => (
                      <p key={i.email}>{i.email}</p>
                    ))}
                </div>
              )}
            </>
          )}
        </section>
      </div>
      {inviting && (
        <Modal title="เชิญพนักงานเข้า STeP" onClose={() => setInviting(false)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              try {
                await host.call('admin.invite', { tenant, email: form.get('email'), role: form.get('role') });
                await load();
                setInviting(false);
                setNotice('เพิ่มรายชื่อแล้ว ส่งลิงก์แอปให้พนักงานล็อกอินด้วยบัญชีนี้ได้');
              } catch (err) {
                fail(err);
              }
            }}
          >
            <label>
              อีเมลบัญชี Google
              <input type="email" name="email" placeholder="ชื่อ@step.cmu.ac.th" autoFocus required />
            </label>
            <label>
              สิทธิ์
              <select name="role">
                <option value="member">พนักงาน</option>
                {own?.role === 'owner' && <option value="admin">ผู้ดูแลองค์กร</option>}
              </select>
            </label>
            <footer>
              <button type="button" onClick={() => setInviting(false)}>
                ยกเลิก
              </button>
              <button className="primary">เพิ่มรายชื่อพนักงาน</button>
            </footer>
          </form>
        </Modal>
      )}
      {disconnect && (
        <Modal title="ยกเลิกการเชื่อมต่อ Google" onClose={() => setDisconnect(false)}>
          <p>
            ลบสิทธิ์ที่ STeP เก็บไว้ แอปจะอ่านข้อมูล Google ของบัญชีนี้ไม่ได้จนกว่าคุณจะเชื่อมต่อใหม่
            ข้อมูลที่บันทึกใน STeP แล้วยังอยู่
          </p>
          <footer>
            <button onClick={() => setDisconnect(false)}>ยกเลิก</button>
            <button className="danger" onClick={() => void control('disconnect')}>
              ยกเลิกการเชื่อมต่อ
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
