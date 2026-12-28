// Cloud Workspace: each person's own usage against their limits, and the administrator's page (who is online now,
// today's overview, the machine's checks, the member list with invites). Counts and sizes only; the Gateway never sends file, Workspace
// or conversation names here.
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { AnnouncementCardView, toAnnouncementPicture, useAnnouncementPicture } from './announcement-card.tsx';
import type { Host } from './host.ts';
import { Avatar, Segmented, number, Swap, Skeleton } from './components.tsx';
import { errorView } from '../../packages/harness-core/src/index.ts';
import { TEAMS } from '../../packages/harness-core/vendor/desktop/teams.ts';
import { InviteEmail, isInviteEmail } from './InviteEmail.tsx';
import { ORG_KIND_WORDS, parseOrgDates, type OrgDateRow } from './org-calendar-lines.ts';

/** Sizes the way the Gateway counts its limits (1 GB = 1024 MB), so a limit reads as a round number. */
const bytes = (n: number) => {
  const mb = n / 1048576;
  return mb >= 1024
    ? `${new Intl.NumberFormat('th-TH', { maximumFractionDigits: 1 }).format(mb / 1024)} GB`
    : `${new Intl.NumberFormat('th-TH', { maximumFractionDigits: 1 }).format(mb)} MB`;
};

type Usage = {
  files: { usedBytes: number; limitBytes: number; fileLimitBytes: number } | null;
  runs: { today: number; perDay: number; active: number; activeLimit: number };
  workspaces: { count: number; limit: number };
};
/** How a person appears: Google name and photo (fetched by id), else the name and drawing from their profile. */
type Person = { id?: string; email: string; name?: string; photo?: boolean; avatar?: string };
type Member = Partial<Usage> &
  Person & {
    admin: boolean;
    you: boolean;
    lastSeen?: string;
    runsRecent?: number;
    tokens?: number;
    cachedTokens?: number;
    spentUsd?: number;
  };
type Members = { recentDays: number; editable: boolean; members: Member[]; billingMonth?: string | null };
const memberSorts = [
  { value: 'name', label: 'ชื่อ' },
  { value: 'lastSeen', label: 'ใช้งานล่าสุด' },
  { value: 'storage', label: 'พื้นที่ที่ใช้' },
  { value: 'tokens', label: 'Token ที่ใช้' },
  { value: 'spentUsd', label: 'ค่าใช้จ่าย (USD)' },
] as const;
type MemberSort = (typeof memberSorts)[number]['value'];
const memberName = (member: Member) => member.name ?? member.email;
const memberMetric = {
  lastSeen: (member: Member) => (member.lastSeen ? Date.parse(member.lastSeen) : undefined),
  storage: (member: Member) => member.files?.usedBytes,
  tokens: (member: Member) => member.tokens,
  spentUsd: (member: Member) => member.spentUsd,
};
const usd = new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
export const adminSections = [
  { value: 'overview', label: 'ภาพรวม' },
  { value: 'usage', label: 'การใช้จ่ายและโควตา' },
  { value: 'ai', label: 'AI และเครดิต' },
  { value: 'members', label: 'สมาชิก' },
  { value: 'audit', label: 'Audit Log' },
  { value: 'feedback', label: 'ข้อเสนอแนะ' },
] as const;
export type AdminSection = (typeof adminSections)[number]['value'];

type Online = { people: (Person & { you: boolean })[] };

/** Each photo is asked for once per page load; a person without one keeps their drawing or initial. */
const photos = new Map<string, Promise<string | null>>();
function usePhoto(host: Host, person: Person) {
  const [src, setSrc] = useState<string | null>(null);
  const id = person.photo ? person.id : undefined;
  useEffect(() => {
    if (!id) return setSrc(null);
    let photo = photos.get(id);
    if (!photo) {
      photo = host.call<{ src: string }>('cloud.photo', { id }).then(
        (r) => (typeof r?.src === 'string' && r.src.startsWith('data:image/') ? r.src : null),
        () => null,
      );
      photos.set(id, photo);
    }
    let live = true;
    void photo.then((value) => live && setSrc(value));
    return () => {
      live = false;
    };
  }, [host, id]);
  return src;
}

/** First letter of the name, skipping a leading Thai vowel (เ แ โ ใ ไ) so "เอกชัย" reads อ. */
const initialOf = (label: string) =>
  label
    .replace(/^[เแโใไ]/, '')
    .slice(0, 1)
    .toUpperCase() || '?';

function Face({ host, person, online = false }: { host: Host; person: Person; online?: boolean }) {
  const src = usePhoto(host, person);
  return (
    <span className="face" title={person.name ?? person.email} aria-hidden="true">
      {src ? (
        <span className="avatar-badge has-picture">
          <img src={src} alt="" draggable={false} referrerPolicy="no-referrer" />
        </span>
      ) : (
        <Avatar id={person.avatar} fallback={initialOf(person.name ?? person.email)} />
      )}
      {online && <span className="presence-dot" />}
    </span>
  );
}

const when = (iso: string) =>
  new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

function Bar({ used, limit }: { used: number; limit: number }) {
  const share = limit > 0 ? Math.min(1, used / limit) : 0;
  return (
    <span className={'usage-bar' + (share >= 0.9 ? ' full' : '')} aria-hidden="true">
      <span style={{ width: `${Math.max(share * 100, used > 0 ? 2 : 0)}%` }} />
    </span>
  );
}

export function CloudUsage({ host, onError }: { host: Host; onError: (error: unknown) => void }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    void host.call<Usage>('cloud.usage').then(setUsage, onError);
  }, [host]);
  if (!usage) return <Skeleton />;
  return (
    <div className="usage-grid">
      {usage.files && (
        <div className="metric">
          <span>พื้นที่ไฟล์</span>
          <strong>
            {bytes(usage.files.usedBytes)} / {bytes(usage.files.limitBytes)}
          </strong>
          <Bar used={usage.files.usedBytes} limit={usage.files.limitBytes} />
          <small>ไฟล์ละไม่เกิน {bytes(usage.files.fileLimitBytes)}</small>
        </div>
      )}
      <div className="metric">
        <span>ใช้ AI วันนี้</span>
        <strong>
          {number(usage.runs.today)} / {number(usage.runs.perDay)} ครั้ง
        </strong>
        <Bar used={usage.runs.today} limit={usage.runs.perDay} />
        <small>ทำพร้อมกันได้ {number(usage.runs.activeLimit)} งาน, เริ่มนับใหม่ 00:00 น.</small>
      </div>
      <div className="metric">
        <span>พื้นที่ทำงาน</span>
        <strong>
          {number(usage.workspaces.count)} / {number(usage.workspaces.limit)}
        </strong>
        <Bar used={usage.workspaces.count} limit={usage.workspaces.limit} />
        <small>รวมพื้นที่ส่วนตัว</small>
      </div>
    </div>
  );
}

export function CloudMembers({
  host,
  onError,
  online = new Set<string>(),
}: {
  host: Host;
  onError: (error: unknown) => void;
  /** Ids of the people online now, from the administrator page's own check. */
  online?: Set<string>;
}) {
  const [data, setData] = useState<Members | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState('');
  const [invitation, setInvitation] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<MemberSort>('name');
  const [direction, setDirection] = useState<'asc' | 'desc'>('asc');
  const load = () => host.call<Members>('cloud.members').then(setData, onError);
  useEffect(() => {
    void load();
  }, [host]);
  const change = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      await load();
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
      setRemoving('');
    }
  };
  const invite = (event: FormEvent) => {
    event.preventDefault();
    const next = email.trim().toLowerCase();
    if (!next) return;
    void change(async () => {
      await host.call('cloud.invite', { email: next });
      setEmail('');
      setInvitation(next);
    });
  };
  if (!data) return <Skeleton />;
  const term = query.trim().toLocaleLowerCase('th');
  const shown = data.members
    .filter((member) => `${member.name ?? ''} ${member.email}`.toLocaleLowerCase('th').includes(term))
    .sort((a, b) => {
      const byName = memberName(a).localeCompare(memberName(b), 'th') || a.email.localeCompare(b.email);
      const sign = direction === 'asc' ? 1 : -1;
      if (sort === 'name') return sign * byName;
      const left = memberMetric[sort](a);
      const right = memberMetric[sort](b);
      if (left === undefined || right === undefined)
        return Number(left === undefined) - Number(right === undefined) || byName;
      return sign * (left - right) || byName;
    });
  return (
    <>
      {data.editable && (
        <form className="invite-form" onSubmit={invite}>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="ชื่อ@step.cmu.ac.th"
            aria-label="อีเมลพนักงานที่จะเชิญ"
            autoComplete="off"
            maxLength={254}
            required
          />
          <button className="primary" disabled={busy || !email.trim()}>
            เชิญ
          </button>
        </form>
      )}
      <p className="muted">
        ผู้ที่ได้รับเชิญเข้าใช้ได้ทันทีด้วยบัญชี Google ที่ระบุ เมื่อเอาชื่อออก
        สิทธิ์จะสิ้นสุดตั้งแต่คำขอถัดไป
      </p>
      <div className="member-filters">
        <label>
          ค้นหาสมาชิก
          <input
            type="search"
            placeholder="ชื่อหรืออีเมล"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label>
          เรียงตาม
          <select
            value={sort}
            onChange={(e) => {
              const key = e.target.value as MemberSort;
              setSort(key);
              setDirection(key === 'name' ? 'asc' : 'desc');
            }}
          >
            {memberSorts.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          ลำดับ
          <select value={direction} onChange={(e) => setDirection(e.target.value === 'asc' ? 'asc' : 'desc')}>
            <option value="asc">น้อยไปมาก / ก–ฮ</option>
            <option value="desc">มากไปน้อย / ฮ–ก</option>
          </select>
        </label>
      </div>
      <p className="small muted">
        {data.billingMonth
          ? `Token และค่าใช้จ่ายของ AI องค์กร เดือน ${data.billingMonth} (USD)`
          : 'ยังไม่มียอด Token และค่าใช้จ่ายจาก AI องค์กร'}
      </p>
      {!shown.length && <p role="status">ไม่พบสมาชิก</p>}
      <div className="settings-card member-list cloud-members">
        {shown.map((m) => (
          <div key={m.email}>
            <Face host={host} person={m} online={Boolean(m.id && online.has(m.id))} />
            <div>
              <strong>{m.name ?? m.email}</strong>
              {m.id && online.has(m.id) && <span className="sr-only"> ออนไลน์</span>}
              {m.runs ? (
                <p>
                  {m.name && <>{m.email}, </>}
                  {m.files && (
                    <>
                      ไฟล์ {bytes(m.files.usedBytes)} / {bytes(m.files.limitBytes)},{' '}
                    </>
                  )}
                  วันนี้ {number(m.runs.today)}/{number(m.runs.perDay)} ครั้ง, {data.recentDays} วัน{' '}
                  {number(m.runsRecent ?? 0)} ครั้ง
                  {m.lastSeen && !(m.id && online.has(m.id)) && <>, ล่าสุด {when(m.lastSeen)}</>}
                </p>
              ) : (
                <p>{m.name && <>{m.email}, </>}ยังไม่เคยเข้าใช้</p>
              )}
              {m.tokens !== undefined && m.spentUsd !== undefined && (
                <p>
                  Token {number(m.tokens)}
                  {m.cachedTokens !== undefined && m.cachedTokens > 0 && m.tokens > 0 && (
                    <> (cache {number(Math.round((m.cachedTokens / m.tokens) * 100))}%)</>
                  )}
                  , {usd.format(m.spentUsd)}
                </p>
              )}
            </div>
            {removing === m.email ? (
              <span className="member-confirm">
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() => void change(() => host.call('cloud.uninvite', { email: m.email }))}
                >
                  ยืนยันเอาออก
                </button>
                <button className="quiet" disabled={busy} onClick={() => setRemoving('')}>
                  ยกเลิก
                </button>
              </span>
            ) : (
              <span className="member-confirm">
                {!m.you && isInviteEmail(m.email) && (
                  <button
                    type="button"
                    className="quiet"
                    disabled={busy}
                    onClick={() => setInvitation(m.email)}
                  >
                    อีเมลเชิญ
                  </button>
                )}
                {m.admin ? (
                  <span className="badge">ผู้ดูแล</span>
                ) : (
                  data.editable && (
                    <button
                      type="button"
                      className="quiet"
                      disabled={busy}
                      onClick={() => setRemoving(m.email)}
                    >
                      เอาออก
                    </button>
                  )
                )}
              </span>
            )}
          </div>
        ))}
      </div>
      {isInviteEmail(invitation) && <InviteEmail email={invitation} onClose={() => setInvitation('')} />}
    </>
  );
}

type Check = { reachable: boolean; ms?: number };
type Health = {
  uptimeSeconds: number;
  runtimes: { running: number; starting: number; failed: number; max: number; busy: number };
  runs: {
    active: number;
    today: { started: number; done: number; failed: number; cancelled: number };
    failuresByCode: Record<string, number>;
    featuresToday?: { receipt: number; image: number; note: number; meeting: number };
  };
  people?: { invited: number | null; signedIn: number; activeToday: number; aiActiveToday?: number };
  system?: {
    disk: { freeBytes: number; totalBytes: number } | null;
    ai: Check & { model: string };
    ocr: Check | null;
    webSearch?: Check | null;
    browser?: (Check & { engine?: string; active?: number }) | null;
    knowledge?: { source: string; version: string; documentCount: number } | null;
  } | null;
};

const since = (seconds: number) => {
  const hours = Math.floor(seconds / 3600);
  if (hours >= 48) return `${number(Math.floor(hours / 24))} วัน`;
  if (hours >= 1) return `${number(hours)} ชม.`;
  return `${number(Math.max(1, Math.floor(seconds / 60)))} นาที`;
};

function Status({ label, check, detail }: { label: string; check: Check; detail?: string }) {
  return (
    <div>
      <span className={'status-dot ' + (check.reachable ? 'ok' : 'off')} aria-hidden="true" />
      <div>
        <strong>{label}</strong>
        {detail && <p>{detail}</p>}
      </div>
      <span className="muted">{check.reachable ? `ตอบใน ${number(check.ms ?? 0)} ms` : 'ติดต่อไม่ได้'}</span>
    </div>
  );
}

type RouterModel = { id: string; label: string; upstream: string; price?: { input: number; output: number } };

type RouterSettings =
  | { configured: false }
  | {
      configured: true;
      model: string | null;
      defaultModel: string;
      models: RouterModel[];
      catalog?: RouterModel[] | null;
      key: { used: number; limit: number | null; remaining: number | null } | null;
      account: { used: number; remaining: number } | null;
      managementConfigured: boolean;
    };
const dollars = new Intl.NumberFormat('th-TH', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6,
});
function OpenRouterSettings({ host }: { host: Host }) {
  const [settings, setSettings] = useState<RouterSettings | null>(null);
  const [choice, setChoice] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setStatus('');
    void host
      .call<RouterSettings>('cloud.openrouter')
      .then(
        (data) => {
          if (!active) return;
          setSettings(data);
          setChoice(data.configured ? (data.model ?? '') : '');
        },
        () => {
          if (active) {
            setSettings(null);
            setStatus('ติดต่อ AI Gateway ไม่ได้ หรือบัญชีนี้ไม่มีสิทธิ์');
          }
        },
      )
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [host, reload]);
  async function save() {
    setBusy(true);
    setStatus('');
    try {
      const result = await host.call<{ model: string | null }>('cloud.openrouter.model', {
        model: choice || null,
      });
      setSettings((s) => (s?.configured ? { ...s, model: result.model } : s));
      setChoice(result.model ?? '');
      setStatus('บันทึกโมเดลแล้ว');
    } catch {
      setStatus('บันทึกโมเดลไม่ได้ กรุณาโหลดข้อมูลอีกครั้ง');
    } finally {
      setBusy(false);
    }
  }
  const configuredModels = settings?.configured ? settings.models : [];
  const configuredIds = new Set(configuredModels.map((m) => m.upstream));
  const catalog = (settings?.configured ? (settings.catalog ?? []) : [])
    .filter((m) => !configuredIds.has(m.upstream))
    .sort((a, b) => a.label.localeCompare(b.label));
  const query = modelQuery.trim().toLowerCase();
  const matches = (model: RouterModel) =>
    [model.label, model.upstream, model.id].some((text) => text.toLowerCase().includes(query));
  const visible = (model: RouterModel) => model.id === choice || matches(model);
  const models = [...configuredModels, ...catalog];
  const selected = models.find((m) => m.id === choice);
  return (
    <section className="settings-card">
      <div className="section-heading">
        <h3>OpenRouter</h3>
        <button className="quiet" disabled={busy} onClick={() => setReload((n) => n + 1)}>
          โหลดข้อมูลอีกครั้ง
        </button>
      </div>
      {busy && !settings && <Skeleton />}
      {settings?.configured === false && <p>Cloud Workspace ยังไม่ได้เชื่อมกับ AI Gateway ขององค์กร</p>}
      {settings?.configured && (
        <>
          <div className="usage-grid">
            <div className="metric">
              <span>เครดิตบัญชีคงเหลือ</span>
              <strong>{settings.account ? dollars.format(settings.account.remaining) : 'ไม่มีข้อมูล'}</strong>
              <small>
                {settings.account
                  ? `ใช้ไปทั้งบัญชี ${dollars.format(settings.account.used)}`
                  : settings.managementConfigured
                    ? 'อ่านยอดจาก OpenRouter ไม่สำเร็จ'
                    : 'ต้องตั้ง Management Key บน AI Gateway'}
              </small>
            </div>
            <div className="metric">
              <span>ยอดใช้ของ API key</span>
              <strong>{settings.key ? dollars.format(settings.key.used) : 'ไม่มีข้อมูล'}</strong>
              {settings.key ? (
                <small>
                  วงเงิน {settings.key.limit === null ? 'ไม่จำกัด' : dollars.format(settings.key.limit)},
                  เหลือ{' '}
                  {settings.key.remaining !== null
                    ? dollars.format(settings.key.remaining)
                    : settings.key.limit === null
                      ? 'ไม่จำกัด'
                      : 'ไม่มีข้อมูล'}
                </small>
              ) : (
                <small>อ่านข้อมูล API key จาก OpenRouter ไม่สำเร็จ</small>
              )}
            </div>
          </div>
          <label>
            ค้นหาโมเดล OpenRouter
            <input
              type="search"
              placeholder="ชื่อโมเดลหรือผู้ให้บริการ"
              value={modelQuery}
              onChange={(event) => setModelQuery(event.currentTarget.value)}
            />
          </label>
          {settings.catalog == null && (
            <p className="muted small">
              โหลดแคตตาล็อกจาก OpenRouter ไม่สำเร็จ ยังเลือกโมเดลจากไฟล์ตั้งค่าได้
            </p>
          )}
          <label>
            โมเดลสำหรับ Cloud Workspace ของทุกคน
            <select
              disabled={busy}
              value={choice}
              onChange={(e) => {
                setChoice(e.target.value);
                setStatus('');
              }}
            >
              <option value="">ตามการตั้งค่าเซิร์ฟเวอร์ ({settings.defaultModel})</option>
              {choice && !selected && <option value={choice}>{choice} (ไม่พบในรายการ)</option>}
              <optgroup label="โมเดลจากไฟล์ตั้งค่า">
                {configuredModels.filter(visible).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.upstream})
                  </option>
                ))}
              </optgroup>
              {catalog.some(visible) && (
                <optgroup label="แคตตาล็อก OpenRouter">
                  {catalog.filter(visible).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} ({m.upstream})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          {selected?.price && (
            <p className="muted small">
              ต่อ 1 ล้าน token, เข้า {dollars.format(selected.price.input)}, ออก{' '}
              {dollars.format(selected.price.output)}
            </p>
          )}
          {query && !models.some(matches) && <p className="muted small">ไม่พบโมเดลที่ตรงกับคำค้น</p>}
          <button
            disabled={busy || choice === (settings.model ?? '') || Boolean(choice && !selected)}
            onClick={() => void save()}
          >
            บันทึกโมเดล
          </button>
        </>
      )}
      <p role="status">{status}</p>
    </section>
  );
}

type AsrModel = {
  id: string;
  label: string;
  size: string;
  memory: string;
  note: string;
  installed: boolean;
};
type AsrSettings =
  | { available: false }
  | {
      available: true;
      reachable: boolean;
      editable: boolean;
      busy: boolean;
      defaultModel: string | null;
      selected: string | null;
      models: AsrModel[];
    };

/** The meeting transcription model for everyone (admin choice; the transcriber says which are installed). */
function AsrModelSettings({ host }: { host: Host }) {
  const [settings, setSettings] = useState<AsrSettings | null>(null);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const apply = (data: AsrSettings) => {
    setSettings(data);
    setChoice(data.available ? (data.selected ?? data.defaultModel ?? '') : '');
  };
  const load = () => {
    setBusy(true);
    setStatus('');
    return host
      .call<AsrSettings>('cloud.adminAsr')
      .then(apply, () => setStatus('อ่านสถานะตัวถอดเสียงไม่ได้'))
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    void load();
  }, [host]);
  async function save() {
    if (!settings?.available) return;
    setBusy(true);
    setStatus('');
    try {
      // The server's own default is stored as "follow the server", so a later default change still applies.
      const model = choice === settings.defaultModel ? null : choice;
      apply(await host.call<AsrSettings>('cloud.adminAsr.save', { model }));
      setStatus('บันทึกแล้ว ใช้กับไฟล์เสียงถัดไป');
    } catch {
      setStatus('บันทึกไม่ได้ โมเดลนี้อาจยังไม่ได้ติดตั้งบนเครื่อง');
    } finally {
      setBusy(false);
    }
  }
  if (settings?.available === false) return null;
  const current = settings?.available ? (settings.selected ?? settings.defaultModel ?? '') : '';
  return (
    <section className="settings-card">
      <div className="section-heading">
        <h3>ถอดเสียงประชุม</h3>
        <button type="button" className="quiet" disabled={busy} onClick={() => void load()}>
          โหลดอีกครั้ง
        </button>
      </div>
      {!settings && <Skeleton />}
      {settings?.available && !settings.reachable && <p className="muted small">ติดต่อตัวถอดเสียงไม่ได้</p>}
      {settings?.available && (
        <>
          <div className="admin-policy-grid" role="radiogroup" aria-label="โมเดลถอดเสียง">
            {settings.models.map((m) => (
              <label key={m.id} className={'admin-toggle-row' + (m.installed ? '' : ' is-disabled')}>
                <input
                  type="radio"
                  name="asr-model"
                  value={m.id}
                  checked={choice === m.id}
                  disabled={busy || !m.installed || !settings.editable}
                  onChange={() => {
                    setChoice(m.id);
                    setStatus('');
                  }}
                />
                <span>
                  <strong>
                    {m.label}
                    {m.id === settings.defaultModel && <small className="muted">, ค่าเริ่มต้น</small>}
                  </strong>
                  <small>
                    {m.installed ? `${m.note}, ${m.size}, RAM ${m.memory}` : 'ยังไม่ได้ติดตั้งบนเครื่อง'}
                  </small>
                </span>
              </label>
            ))}
          </div>
          {settings.busy && <p className="muted small">งานที่กำลังถอดอยู่ใช้โมเดลเดิมจนเสร็จ</p>}
          <button
            type="button"
            disabled={busy || !settings.editable || !choice || choice === current}
            onClick={() => void save()}
          >
            บันทึก
          </button>
        </>
      )}
      <p role="status">{status}</p>
    </section>
  );
}

type AnnouncementAdmin = {
  editable: boolean;
  today: string;
  announcement: {
    id: string;
    headline: string;
    text: string;
    image: string | null;
    from: string;
    until: string;
  } | null;
};
const thaiDay = (day: string) =>
  new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );
const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A card every staff member sees on the start page between two days (Bangkok time), until they close it. */
function AnnouncementEditor({ host }: { host: Host }) {
  const [state, setState] = useState<AnnouncementAdmin | null>(null);
  const [headline, setHeadline] = useState('');
  const [text, setText] = useState('');
  const [image, setImage] = useState<string | null>(null);
  /** A picture picked here and already uploaded, shown from the local copy. */
  const [picked, setPicked] = useState<string | null>(null);
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const saved = state?.announcement ?? null;
  const savedPicture = useAnnouncementPicture(host, saved?.image);
  const apply = (next: AnnouncementAdmin) => {
    setState(next);
    setHeadline(next.announcement?.headline ?? '');
    setText(next.announcement?.text ?? '');
    setImage(next.announcement?.image ?? null);
    setPicked(null);
    setFrom(next.announcement?.from ?? next.today);
    setUntil(next.announcement?.until ?? addDays(next.today, 6));
  };
  useEffect(() => {
    host
      .call<AnnouncementAdmin>('cloud.adminAnnouncement')
      .then(apply)
      .catch(() => setState(null));
  }, [host]);
  useEffect(() => () => void (picked && URL.revokeObjectURL(picked)), [picked]);
  if (!state) return null;
  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setStatus('');
    };
  const changed =
    !saved ||
    saved.headline !== tidy(headline) ||
    saved.text !== tidy(text) ||
    saved.image !== image ||
    saved.from !== from ||
    saved.until !== until;
  const valid = Boolean(tidy(headline)) && Boolean(from) && Boolean(until) && from <= until;
  const showing = saved && saved.from <= state.today && state.today <= saved.until;
  const picture = picked ?? (image && image === saved?.image ? (savedPicture ?? null) : null);
  const run = async (work: () => Promise<AnnouncementAdmin>, done: string) => {
    setBusy(true);
    setStatus('');
    try {
      apply(await work());
      setStatus(done);
    } catch {
      setStatus('บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };
  const pick = async (chosen: File | undefined) => {
    if (!chosen) return;
    setBusy(true);
    setStatus('');
    try {
      const jpeg = await toAnnouncementPicture(chosen);
      const { image: id } = await host.call<{ image: string }>('cloud.adminAnnouncement.image', {
        file: jpeg,
      });
      setImage(id);
      setPicked(URL.createObjectURL(jpeg));
    } catch {
      setStatus('ใช้รูปนี้ไม่ได้ ลองไฟล์ JPG หรือ PNG อื่น');
    } finally {
      setBusy(false);
      if (file.current) file.current.value = '';
    }
  };
  return (
    <section className="settings-card announcement-editor">
      <div className="section-heading">
        <h3>ประกาศถึงพนักงาน</h3>
        {saved && (
          <span className={'announcement-state' + (showing ? ' is-live' : '')}>
            {showing
              ? `แสดงอยู่ ถึง ${thaiDay(saved.until)}`
              : saved.from > state.today
                ? `เริ่มแสดง ${thaiDay(saved.from)}`
                : 'หมดเวลาแล้ว'}
          </span>
        )}
      </div>
      <div className="announcement-editor-grid">
        <div className="announcement-fields">
          <input
            aria-label="หัวข้อประกาศ"
            maxLength={80}
            value={headline}
            placeholder="หัวข้อ เช่น สัปดาห์นี้ลองโมเดลใหม่ได้เต็มที่"
            disabled={!state.editable}
            onChange={(e) => edit(setHeadline)(e.target.value)}
          />
          <textarea
            aria-label="ข้อความสั้น"
            rows={2}
            maxLength={160}
            value={text}
            placeholder="ข้อความสั้น ๆ ใต้หัวข้อ (เว้นไว้ได้)"
            disabled={!state.editable}
            onChange={(e) => edit(setText)(e.target.value)}
          />
          <div className="announcement-dates">
            <label>
              <span>ตั้งแต่</span>
              <input
                type="date"
                value={from}
                disabled={!state.editable}
                onChange={(e) => edit(setFrom)(e.target.value)}
              />
            </label>
            <label>
              <span>ถึง</span>
              <input
                type="date"
                value={until}
                min={from || undefined}
                disabled={!state.editable}
                onChange={(e) => edit(setUntil)(e.target.value)}
              />
            </label>
          </div>
          <div className="announcement-actions">
            <input
              ref={file}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              hidden
              onChange={(e) => void pick(e.target.files?.[0])}
            />
            <button
              type="button"
              className="quiet"
              disabled={busy || !state.editable}
              onClick={() => file.current?.click()}
            >
              {image ? 'เปลี่ยนรูป' : 'ใส่รูป 16:9'}
            </button>
            {image && (
              <button
                type="button"
                className="quiet"
                disabled={busy || !state.editable}
                onClick={() => {
                  setImage(null);
                  setPicked(null);
                  setStatus('');
                }}
              >
                เอารูปออก
              </button>
            )}
          </div>
          <div className="announcement-actions">
            <button
              type="button"
              disabled={busy || !state.editable || !valid || !changed}
              onClick={() =>
                void run(
                  () =>
                    host.call<AnnouncementAdmin>('cloud.adminAnnouncement.save', {
                      headline,
                      text,
                      image,
                      from,
                      until,
                    }),
                  'บันทึกแล้ว',
                )
              }
            >
              บันทึก
            </button>
            {saved && (
              <button
                type="button"
                className="quiet"
                disabled={busy || !state.editable}
                onClick={() =>
                  void run(() => host.call<AnnouncementAdmin>('cloud.adminAnnouncement.remove'), 'เอาออกแล้ว')
                }
              >
                เอาประกาศออก
              </button>
            )}
            {status && (
              <span className="muted small" role="status">
                {status}
              </span>
            )}
          </div>
        </div>
        {tidy(headline) && (
          <AnnouncementCardView headline={tidy(headline)} text={tidy(text)} picture={picture} />
        )}
      </div>
    </section>
  );
}

type FeedbackStatus = 'new' | 'reviewing' | 'resolved' | 'dismissed';
type FeedbackCategory = 'problem' | 'idea' | 'answer';
type AdminFeedbackItem = {
  id: string;
  reference: string;
  category: FeedbackCategory;
  text: string;
  answer: string;
  senderName: string;
  senderTeam: string;
  senderEmail: string;
  errorCode: string;
  status: FeedbackStatus;
  adminNote: string;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
};
type AdminFeedbackResponse = {
  enabled: boolean;
  counts: Record<FeedbackStatus, number> & { total: number };
  ratings: {
    recentDays: number;
    today: { good: number; fix: number };
    recent: { good: number; fix: number };
    total: { good: number; fix: number };
  };
  items: AdminFeedbackItem[];
};
const FEEDBACK_STATUSES: FeedbackStatus[] = ['new', 'reviewing', 'resolved', 'dismissed'];
const FEEDBACK_CATEGORY_LABEL: Record<FeedbackCategory, string> = {
  problem: 'ปัญหาการใช้งาน',
  idea: 'ข้อเสนอแนะ',
  answer: 'คำตอบไม่ถูกต้อง',
};
const FEEDBACK_STATUS_LABEL: Record<FeedbackStatus, string> = {
  new: 'ใหม่',
  reviewing: 'กำลังดู',
  resolved: 'แก้แล้ว',
  dismissed: 'ปิดเรื่อง',
};

function CloudFeedback({ host }: { host: Host }) {
  const [data, setData] = useState<AdminFeedbackResponse | null>(null);
  const [statusFilter, setStatusFilter] = useState<FeedbackStatus | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<FeedbackCategory | 'all'>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, { status: FeedbackStatus; adminNote: string }>>({});
  const [savingId, setSavingId] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void host
      .call<AdminFeedbackResponse>('cloud.feedback', { status: statusFilter, category: categoryFilter })
      .then(
        (res) => {
          if (!active) return;
          setData(res);
          const nextDrafts: Record<string, { status: FeedbackStatus; adminNote: string }> = {};
          for (const item of res.items)
            nextDrafts[item.id] = { status: item.status, adminNote: item.adminNote };
          setDrafts(nextDrafts);
        },
        () => {
          if (active) setError('โหลดความเห็นและข้อเสนอแนะไม่สำเร็จ');
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [host, statusFilter, categoryFilter, reload]);

  async function saveItem(item: AdminFeedbackItem) {
    const draft = drafts[item.id];
    if (!draft) return;
    setSavingId(item.id);
    setError('');
    setNotice('');
    try {
      const updated = await host.call<AdminFeedbackItem>('cloud.feedback.update', {
        id: item.id,
        status: draft.status,
        adminNote: draft.adminNote.trim(),
      });
      setNotice('บันทึกสถานะแล้ว');
      setData((current) => {
        if (!current) return current;
        const counts = { ...current.counts };
        if (updated.status !== item.status) {
          counts[item.status] = Math.max(0, counts[item.status] - 1);
          counts[updated.status] = counts[updated.status] + 1;
        }
        const items =
          statusFilter !== 'all' && updated.status !== statusFilter
            ? current.items.filter((entry) => entry.id !== item.id)
            : current.items.map((entry) => (entry.id === item.id ? updated : entry));
        return { ...current, counts, items };
      });
      setDrafts((current) => ({
        ...current,
        [item.id]: { status: updated.status, adminNote: updated.adminNote },
      }));
    } catch {
      setError('บันทึกสถานะความเห็นไม่สำเร็จ');
    } finally {
      setSavingId('');
    }
  }

  return (
    <section className="cloud-feedback">
      <div className="section-heading">
        <h3>ความเห็นและข้อเสนอแนะ</h3>
        <button
          className="quiet"
          disabled={loading}
          onClick={() => {
            setNotice('');
            setReload((n) => n + 1);
          }}
        >
          <Swap busy={loading} label="โหลดข้อมูลอีกครั้ง" busyLabel="กำลังโหลด…" />
        </button>
      </div>
      <p className="muted small">
        เรื่องที่ส่งจากหน้าเว็บนี้ (ส่งสำเนาไป Google Sheet กลางควบคู่กัน) และสรุปคะแนนคำตอบแบบไม่ระบุตัวตน
      </p>
      {error && (
        <p className="report-error" role="alert">
          {error}
        </p>
      )}
      {!data && loading && <Skeleton />}
      {data && (
        <>
          <div className="usage-grid">
            <div className="metric">
              <span>เรื่องที่รอดูแล</span>
              <strong>{number(data.counts.new + data.counts.reviewing)} เรื่อง</strong>
              <small>
                ใหม่ {number(data.counts.new)}, กำลังดู {number(data.counts.reviewing)}, ทั้งหมด{' '}
                {number(data.counts.total)}
              </small>
            </div>
            <div className="metric">
              <span>คะแนนคำตอบ ({number(data.ratings.recentDays)} วัน)</span>
              <strong>
                ดี {number(data.ratings.recent.good)}, ต้องแก้ {number(data.ratings.recent.fix)}
              </strong>
              <small>
                วันนี้ ดี {number(data.ratings.today.good)}, ต้องแก้ {number(data.ratings.today.fix)}
              </small>
            </div>
            <div className="metric">
              <span>จัดการแล้ว</span>
              <strong>{number(data.counts.resolved)} เรื่อง</strong>
              <small>
                ปิดเรื่อง {number(data.counts.dismissed)}, สะสม ดี {number(data.ratings.total.good)} / ต้องแก้{' '}
                {number(data.ratings.total.fix)}
              </small>
            </div>
          </div>
          {!data.enabled ? (
            <div className="settings-card">
              <p className="muted">ระบบจัดเก็บความเห็นบนเครื่องยังไม่ได้เปิดใช้งาน</p>
            </div>
          ) : (
            <>
              <div className="feedback-admin-filters">
                <select
                  aria-label="กรองตามสถานะความเห็น"
                  value={statusFilter}
                  onChange={(e) => {
                    setNotice('');
                    setStatusFilter(e.target.value as FeedbackStatus | 'all');
                  }}
                >
                  <option value="all">ทุกสถานะ ({number(data.counts.total)})</option>
                  {FEEDBACK_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {FEEDBACK_STATUS_LABEL[s]} ({number(data.counts[s])})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="กรองตามประเภทความเห็น"
                  value={categoryFilter}
                  onChange={(e) => {
                    setNotice('');
                    setCategoryFilter(e.target.value as FeedbackCategory | 'all');
                  }}
                >
                  <option value="all">ทุกประเภท</option>
                  <option value="problem">{FEEDBACK_CATEGORY_LABEL.problem}</option>
                  <option value="idea">{FEEDBACK_CATEGORY_LABEL.idea}</option>
                  <option value="answer">{FEEDBACK_CATEGORY_LABEL.answer}</option>
                </select>
              </div>
              {notice && (
                <p className="muted small" role="status">
                  {notice}
                </p>
              )}
              <div className="settings-card feedback-admin-list">
                {data.items.length === 0 ? (
                  <p className="muted">
                    {data.counts.total === 0
                      ? 'ยังไม่มีเรื่องแจ้งปัญหาหรือข้อเสนอแนะจากเว็บนี้'
                      : 'ไม่มีความเห็นที่ตรงกับตัวกรองนี้'}
                  </p>
                ) : (
                  data.items.map((item) => {
                    const draft = drafts[item.id] ?? { status: item.status, adminNote: item.adminNote };
                    const dirty = draft.status !== item.status || draft.adminNote.trim() !== item.adminNote;
                    const sender = item.senderName
                      ? `${item.senderName}${item.senderTeam ? ', ' + item.senderTeam : ''}${
                          item.senderEmail ? ` (${item.senderEmail})` : ''
                        }`
                      : 'ไม่ระบุชื่อ';
                    return (
                      <article className="feedback-admin-item" key={item.id}>
                        <div className="feedback-admin-head">
                          <span className="badge">{FEEDBACK_CATEGORY_LABEL[item.category]}</span>
                          <span className={`badge feedback-status-${item.status}`}>
                            {FEEDBACK_STATUS_LABEL[item.status]}
                          </span>
                          <span className="muted small">
                            #{item.reference}, {when(item.createdAt)}
                          </span>
                        </div>
                        <p className="feedback-admin-text">{item.text}</p>
                        {item.answer && (
                          <details className="feedback-admin-answer">
                            <summary>คำตอบของ AI ที่แนบ</summary>
                            <pre>{item.answer}</pre>
                          </details>
                        )}
                        <p className="muted small">
                          ผู้ส่ง: {sender}
                          {item.errorCode && <>, รหัส {item.errorCode}</>}
                          {item.updatedBy && (
                            <>
                              , อัปเดตโดย {item.updatedBy} ({when(item.updatedAt)})
                            </>
                          )}
                        </p>
                        <div className="feedback-admin-controls">
                          <select
                            aria-label={`สถานะของ ${item.reference}`}
                            disabled={savingId === item.id}
                            value={draft.status}
                            onChange={(e) => {
                              const status = e.target.value as FeedbackStatus;
                              setNotice('');
                              setDrafts((current) => ({
                                ...current,
                                [item.id]: { ...draft, status },
                              }));
                            }}
                          >
                            {FEEDBACK_STATUSES.map((s) => (
                              <option key={s} value={s}>
                                {FEEDBACK_STATUS_LABEL[s]}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            maxLength={1000}
                            disabled={savingId === item.id}
                            placeholder="หมายเหตุผู้ดูแล เช่น แก้ไขแล้วในรุ่นถัดไป"
                            aria-label={`หมายเหตุผู้ดูแลของ ${item.reference}`}
                            value={draft.adminNote}
                            onChange={(e) => {
                              const adminNote = e.target.value;
                              setNotice('');
                              setDrafts((current) => ({
                                ...current,
                                [item.id]: { ...draft, adminNote },
                              }));
                            }}
                          />
                          <button
                            type="button"
                            className="quiet"
                            disabled={savingId === item.id || !dirty}
                            onClick={() => void saveItem(item)}
                          >
                            <Swap busy={savingId === item.id} label="บันทึก" busyLabel="กำลังบันทึก…" />
                          </button>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

type AdminUsageReport = {
  configured: boolean;
  month: string;
  org: {
    spentUsd: number;
    capUsd: number;
    spentThb?: number;
    requests: number;
    /** Prompt cache this month (AI gateways from before it was counted send none). */
    cache?: {
      inputTokens: number;
      cachedTokens: number;
      cacheWriteTokens: number;
      savedUsd: number;
      savedThb?: number;
    };
  } | null;
  eval?: { requests: number; spentUsd: number; spentThb?: number } | null;
  /** The test accounts' own budget, left out of `org` (only when the AI gateway has one). */
  testing?: { spentUsd: number; capUsd: number; spentThb?: number } | null;
  departments: {
    id: string;
    name: string;
    spentUsd: number;
    spentThb?: number;
    capUsd?: number;
    requests: number;
    people?: number;
    features?: UsageFeature[];
  }[];
  features?: UsageFeature[];
  tools?: { name: string; calls: number }[];
  sources?: Record<
    'desktop' | 'web' | 'unknown',
    { requests: number; spentUsd: number; spentThb?: number }
  > | null;
  users: {
    email: string;
    department: string;
    spentUsd: number;
    spentThb?: number;
    capUsd: number;
    requests: number;
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
    images?: number;
    topFeature?: string;
  }[];
  teams?: { editable: boolean; updatedAt?: string; list: Team[] };
  baseQuotas: { workspacesPerUser: number; activeRunsPerUser: number; runsPerUserPerDay: number };
  userOverrides: Record<string, { runsPerDay?: number; maxWorkspaces?: number }>;
  accounts: { email: string; lastSeen: string; runsToday: number; runsRecent: number }[];
  /** By email: the team each person picked for themselves; it counts until an administrator sets another. */
  chosenTeams?: Record<string, { id: string; name: string }>;
};

type UsageFeature = {
  id: string;
  name: string;
  requests: number;
  spentUsd: number;
  spentThb?: number;
  toolSteps: number;
};
type Team = { id: string; name: string; members: string[] };

/** What the AI was used for this month, most requests first, with the host tools its answers asked for. */
function UsageByFeature({
  features,
  tools,
}: {
  features: UsageFeature[];
  tools: { name: string; calls: number }[];
}) {
  const total = features.reduce((sum, f) => sum + f.requests, 0);
  const toolSteps = features.reduce((sum, f) => sum + f.toolSteps, 0);
  if (!total) return null;
  return (
    <>
      <h4>ใช้ทำอะไรบ่อยสุด</h4>
      <ul className="usage-feature-list">
        {features.map((f) => (
          <li key={f.id}>
            <span className="usage-feature-name">{f.name}</span>
            <Bar used={f.requests} limit={total} />
            <span className="usage-feature-figures">
              {number(Math.round((f.requests / total) * 100))}%, {number(f.requests)} คำขอ,{' '}
              {dollars.format(f.spentUsd)}
            </span>
          </li>
        ))}
      </ul>
      {(toolSteps > 0 || tools.length > 0) && (
        <p className="muted small">
          {toolSteps > 0 && <>ขั้นที่ AI ใช้เครื่องมือ {number(toolSteps)} คำขอ</>}
          {toolSteps > 0 && tools.length > 0 && ', '}
          {tools.length > 0 && <>เรียกบ่อย: {tools.map((t) => `${t.name} ${number(t.calls)}`).join(', ')}</>}
        </p>
      )}
    </>
  );
}

type AssistantUsage = {
  days: number;
  people: number;
  kinds: { kind: string; shown: number; acted: number; dismissed: number; snoozed: number; muted: number }[];
};
const ASSISTANT_KIND_NAMES: Record<string, string> = {
  overlap: 'นัดซ้อนกัน',
  invitation: 'คำเชิญรอตอบ',
  'meeting-prep': 'เตรียมประชุม',
  'email-reply': 'อีเมลรอตอบ',
  'task-due': 'งานใกล้กำหนด',
  'meeting-transcript': 'ถอดเสียงเสร็จ',
  'receipt-review': 'ใบเสร็จต้องตรวจ',
  'followup-due': 'ครบกำหนดติดตาม',
  'org-date': 'ปฏิทิน STeP',
};

/** Which "ผู้ช่วยของฉัน" cards people use and which they hide: counts per kind, no one's cards. */
function AssistantUsageStats({ host }: { host: Host }) {
  const [usage, setUsage] = useState<AssistantUsage | null>();
  useEffect(() => {
    host
      .call<AssistantUsage>('cloud.adminAssistantStats')
      .then(setUsage)
      .catch(() => setUsage(null));
  }, [host]);
  if (!usage || !usage.kinds.some((k) => k.shown > 0)) return null;
  const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
  return (
    <>
      <h3>ผู้ช่วย: การ์ดที่ถูกใช้</h3>
      <p className="muted small">
        {usage.days} วันล่าสุด, {number(usage.people)} คน, นับเป็นจำนวนเท่านั้น ไม่เห็นเนื้อหาการ์ดของใคร
      </p>
      <ul className="usage-feature-list">
        {usage.kinds
          .filter((k) => k.shown > 0)
          .map((k) => (
            <li key={k.kind}>
              <span className="usage-feature-name">{ASSISTANT_KIND_NAMES[k.kind] ?? k.kind}</span>
              <Bar used={k.acted} limit={k.shown} />
              <span className="usage-feature-figures">
                เห็น {number(k.shown)}, กดใช้ {pct(k.acted, k.shown)}%, ซ่อน {pct(k.dismissed, k.shown)}%,
                เลื่อน {number(k.snoozed)}
                {k.muted ? `, งดเตือน ${number(k.muted)}` : ''}
              </span>
            </li>
          ))}
      </ul>
    </>
  );
}

/** STeP's own dates (holidays, MIS closing days, claim deadlines) that the assistant shows from 3 days before. */
function OrgCalendarEditor({ host }: { host: Host }) {
  const [text, setText] = useState<string>();
  const [status, setStatus] = useState('');
  useEffect(() => {
    host
      .call<{ dates: OrgDateRow[] }>('cloud.adminOrgCalendar')
      .then((r) =>
        setText(
          r.dates
            .map((d) =>
              [d.date, ORG_KIND_WORDS[d.kind], d.title, d.note ?? ''].join(' | ').replace(/ \| $/, ''),
            )
            .join('\n'),
        ),
      )
      .catch(() => setText(undefined));
  }, [host]);
  if (text === undefined) return null;
  const { dates, bad } = parseOrgDates(text);
  return (
    <>
      <h3>ปฏิทิน STeP สำหรับผู้ช่วย</h3>
      <p className="muted small">
        วันหยุด วันปิดระบบ MIS กำหนดส่งเบิก ฯลฯ ผู้ช่วยขึ้นการ์ดให้ทุกคนล่วงหน้า 3 วัน, บรรทัดละวัน: วันที่ |
        หยุด/กำหนดส่ง/กิจกรรม | ชื่อ | หมายเหตุ
      </p>
      <textarea
        aria-label="วันสำคัญของ STeP"
        rows={6}
        value={text}
        placeholder="2026-12-31 | หยุด | วันสิ้นปี"
        onChange={(e) => {
          setText(e.target.value);
          setStatus('');
        }}
      />
      {bad.length > 0 && <p className="small">{'บรรทัดที่อ่านไม่ได้: ' + bad.join(', ')}</p>}
      <div className="row">
        <button
          type="button"
          className="small"
          disabled={bad.length > 0}
          onClick={() =>
            void host
              .call('cloud.adminSaveOrgCalendar', { dates })
              .then(() => setStatus(`บันทึก ${dates.length} วันแล้ว`))
              .catch(() => setStatus('บันทึกไม่สำเร็จ'))
          }
        >
          บันทึกปฏิทิน
        </button>
        {status && (
          <span className="muted small" role="status">
            {status}
          </span>
        )}
      </div>
    </>
  );
}

type AdminPolicyState = {
  editable: boolean;
  tools: { webBrowser: boolean; googleWrite: boolean; receiptVision: boolean; python?: boolean };
  /** Tools this server has set up; the switch of one that is not is hidden. */
  available?: { python?: boolean };
  updatedAt?: string;
  updatedBy?: string;
};

type RoutingState =
  | { configured: false }
  | {
      configured: true;
      chatModel: string | null;
      documentModel: string | null;
      visionModel: string | null;
      defaults: { chatModel: string; documentModel: string; visionModel: string | null };
      models: { id: string; label: string; upstream: string; vision?: boolean }[];
      catalog?:
        { id: string; label: string; upstream: string; price?: { input: number; output: number } }[] | null;
      updatedAt?: string | null;
    };

type AuditRecord = {
  at: string;
  actor: string;
  action: string;
  outcome: string;
  code?: string;
  workspaceId?: string;
  runId?: string;
};

const thbFormat = (n?: number) =>
  typeof n === 'number' ? ` (≈ ${new Intl.NumberFormat('th-TH').format(n)} บาท)` : '';

const bangkokMonthNow = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7);

type BudgetState =
  | { configured: false }
  | { configured: true; editable: false; orgMonthlyUsd?: undefined }
  | {
      configured: true;
      editable: boolean;
      orgMonthlyUsd: number;
      userMonthlyUsd: number;
      thbPerUsd?: number;
      spentUsd: number;
      fromFile: { orgMonthlyUsd: number; userMonthlyUsd: number } | null;
      saved: { updatedAt: string | null; updatedBy: string | null } | null;
      testingUsd?: number;
      departmentCaps: number;
      key: { limit: number | null; remaining: number | null; reset: string | null } | null;
      limits: Record<'orgMonthlyUsd' | 'userMonthlyUsd', { min: number; max: number }>;
    };

const money = new Intl.NumberFormat('th-TH', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const KEY_RESET: Record<string, string> = { daily: 'ต่อวัน', weekly: 'ต่อสัปดาห์', monthly: 'ต่อเดือน' };

/** The organization's monthly AI budget and each person's cap, set with sliders; saved on the AI gateway. */
function AdminBudgetSliders({
  host,
  onError,
  onSaved,
}: {
  host: Host;
  onError: (e: unknown) => void;
  onSaved: () => void;
}) {
  const [state, setState] = useState<BudgetState | null>(null);
  const [org, setOrg] = useState(0);
  const [user, setUser] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  const apply = (next: BudgetState) => {
    setState(next);
    if (next.configured && next.orgMonthlyUsd !== undefined) {
      setOrg(next.orgMonthlyUsd);
      setUser(next.userMonthlyUsd);
    }
  };
  useEffect(() => {
    host.call<BudgetState>('cloud.adminBudget').then(apply, () => apply({ configured: false }));
  }, [host]);

  const save = async (budget: { orgMonthlyUsd: number; userMonthlyUsd: number } | { reset: true }) => {
    setBusy(true);
    setStatus('');
    try {
      apply(await host.call<BudgetState>('cloud.adminBudget.save', { budget }));
      setConfirming(false);
      setStatus('reset' in budget ? 'กลับไปใช้งบจากไฟล์ตั้งค่าแล้ว (มีผลทันที)' : 'บันทึกงบแล้ว (มีผลทันที)');
      onSaved();
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };

  if (!state) return null;
  if (!state.configured || state.orgMonthlyUsd === undefined) {
    if (!state.configured) return null;
    return (
      <section className="settings-card">
        <h3>งบ AI รายเดือน</h3>
        <p className="muted small">
          AI Gateway รุ่นที่ทำงานอยู่ยังตั้งงบจากหน้านี้ไม่ได้ งบยังตั้งในไฟล์ ai-gateway.json บนเครื่อง
        </p>
      </section>
    );
  }

  const { limits, key, thbPerUsd } = state;
  // A fixed range keeps the slider's feel the same after saving; a budget set above it widens to the full limit.
  const orgMax = Math.max(org, state.orgMonthlyUsd) > 100 ? limits.orgMonthlyUsd.max : 100;
  const userMax = Math.min(org, Math.max(user, state.userMonthlyUsd) > 20 ? limits.userMonthlyUsd.max : 20);
  const baht = (usd: number) =>
    thbPerUsd ? ` ≈ ${new Intl.NumberFormat('th-TH').format(Math.round(usd * thbPerUsd))} บาท` : '';
  const dirty = org !== state.orgMonthlyUsd || user !== state.userMonthlyUsd;
  const share = org > 0 ? Math.min(100, Math.round((state.spentUsd / org) * 100)) : 0;
  const keyNeeds = org + (state.testingUsd ?? 0);
  const keyShort = key?.limit != null && keyNeeds > key.limit;
  const people = user > 0 ? Math.floor(org / user) : 0;
  const pct = (value: number, min: number, max: number) =>
    `${max > min ? ((Math.min(value, max) - min) / (max - min)) * 100 : 0}%`;
  const setOrgClamped = (value: number) => {
    setOrg(value);
    if (user > value) setUser(value);
    setStatus('');
  };

  return (
    <section className="settings-card budget-card">
      <div className="section-heading">
        <h3>งบ AI รายเดือน</h3>
        <span className="small muted">
          {state.saved
            ? `ตั้งจากหน้านี้${state.saved.updatedBy ? ` โดย ${state.saved.updatedBy}` : ''}${
                state.saved.updatedAt
                  ? ` · ${new Date(state.saved.updatedAt).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })}`
                  : ''
              }`
            : 'ตามไฟล์ตั้งค่า ai-gateway.json'}
        </span>
      </div>

      <div className="budget-slider">
        <div className="budget-slider-head">
          <label htmlFor="budget-org">งบทั้งองค์กรต่อเดือน</label>
          <output htmlFor="budget-org" aria-live="polite">
            <strong>{money.format(org)}</strong>
            <span className="muted">{baht(org)}</span>
          </output>
        </div>
        <input
          id="budget-org"
          type="range"
          min={limits.orgMonthlyUsd.min}
          max={orgMax}
          step={1}
          value={org}
          disabled={!state.editable || busy}
          style={{ '--fill': pct(org, limits.orgMonthlyUsd.min, orgMax) } as CSSProperties}
          aria-valuetext={`${money.format(org)} ต่อเดือน`}
          onChange={(e) => setOrgClamped(Number(e.currentTarget.value))}
        />
        <div className="budget-scale small muted" aria-hidden="true">
          <span>{money.format(limits.orgMonthlyUsd.min)}</span>
          <span>{money.format(orgMax)}</span>
        </div>
        <p className="small muted">
          เดือนนี้พนักงานใช้ไป {money.format(state.spentUsd)}
          {baht(state.spentUsd)} ({share}% ของงบที่เลือก)
          {state.testingUsd !== undefined && <>, บัญชีทดสอบมีงบแยก {money.format(state.testingUsd)}</>}
        </p>
        {org < state.spentUsd && (
          <p className="budget-warning small" role="note">
            งบนี้ต่ำกว่าที่ใช้ไปแล้ว พนักงานจะใช้ AI ไม่ได้จนถึงเดือนหน้า
          </p>
        )}
      </div>

      <div className="budget-slider">
        <div className="budget-slider-head">
          <label htmlFor="budget-user">งบต่อคนต่อเดือน</label>
          <output htmlFor="budget-user" aria-live="polite">
            <strong>{money.format(user)}</strong>
            <span className="muted">{baht(user)}</span>
          </output>
        </div>
        <input
          id="budget-user"
          type="range"
          min={limits.userMonthlyUsd.min}
          max={userMax}
          step={0.5}
          value={user}
          disabled={!state.editable || busy}
          style={{ '--fill': pct(user, limits.userMonthlyUsd.min, userMax) } as CSSProperties}
          aria-valuetext={`${money.format(user)} ต่อคนต่อเดือน`}
          onChange={(e) => {
            setUser(Number(e.currentTarget.value));
            setStatus('');
          }}
        />
        <div className="budget-scale small muted" aria-hidden="true">
          <span>{money.format(limits.userMonthlyUsd.min)}</span>
          <span>{money.format(userMax)}</span>
        </div>
        <p className="small muted">
          ใช้เต็มงบต่อคนได้พร้อมกันราว {number(people)} คน ก่อนชนงบทั้งองค์กร
          {state.departmentCaps > 0 && (
            <>; ทีมที่มีงบต่อคนของตัวเอง {number(state.departmentCaps)} ทีมไม่เปลี่ยนตามแถบนี้</>
          )}
        </p>
      </div>

      {key?.limit != null && (
        <p className={keyShort ? 'budget-warning small' : 'small muted'} role={keyShort ? 'note' : undefined}>
          วงเงิน key ใน OpenRouter {money.format(key.limit)}
          {key.reset && KEY_RESET[key.reset] ? ` ${KEY_RESET[key.reset]}` : ''}
          {key.remaining != null && <> (เหลือ {money.format(key.remaining)})</>}
          {keyShort && (
            <>
              {' '}
              น้อยกว่างบที่เลือก{state.testingUsd ? 'รวมงบทดสอบ' : ''} ({money.format(keyNeeds)}) AI
              จะหยุดเมื่อ key หมด ให้เพิ่มวงเงิน key ที่ openrouter.ai ด้วย
            </>
          )}
        </p>
      )}

      {!state.editable ? (
        <p className="muted small">AI Gateway ยังไม่เปิดการตั้งงบจากหน้าเว็บ</p>
      ) : confirming ? (
        <div className="admin-confirm" role="alertdialog" aria-label="ยืนยันการเปลี่ยนงบ AI">
          <strong>
            ตั้งงบเป็น {money.format(org)} ต่อเดือน คนละ {money.format(user)}?
          </strong>
          <p className="small muted">มีผลกับคำขอ AI ถัดไปของทุกคนทันที</p>
          <div className="admin-filter-row">
            <button
              type="button"
              disabled={busy}
              onClick={() => void save({ orgMonthlyUsd: org, userMonthlyUsd: user })}
            >
              ยืนยันบันทึกงบ
            </button>
            <button type="button" className="quiet" onClick={() => setConfirming(false)}>
              ยกเลิก
            </button>
          </div>
        </div>
      ) : (
        <div className="admin-filter-row">
          <button type="button" disabled={busy || !dirty} onClick={() => setConfirming(true)}>
            บันทึกงบ
          </button>
          {dirty && (
            <button
              type="button"
              className="quiet"
              onClick={() => {
                setOrg(state.orgMonthlyUsd);
                setUser(state.userMonthlyUsd);
              }}
            >
              คืนค่าเดิม
            </button>
          )}
          {state.saved && state.fromFile && (
            <button
              type="button"
              className="quiet"
              disabled={busy}
              onClick={() => void save({ reset: true })}
            >
              ใช้ค่าจากไฟล์ตั้งค่า ({money.format(state.fromFile.orgMonthlyUsd)} /{' '}
              {money.format(state.fromFile.userMonthlyUsd)})
            </button>
          )}
        </div>
      )}
      {status && (
        <p className="success-notice" role="status">
          {status}
        </p>
      )}
    </section>
  );
}

function AdminUsageAndQuotas({ host, onError }: { host: Host; onError: (e: unknown) => void }) {
  const [month, setMonth] = useState(bangkokMonthNow);
  const [data, setData] = useState<AdminUsageReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [editEmail, setEditEmail] = useState('');
  const [runsInput, setRunsInput] = useState('');
  const [wsInput, setWsInput] = useState('');
  const [notice, setNotice] = useState('');
  const [newTeam, setNewTeam] = useState('');

  const load = (targetMonth = month) => {
    setBusy(true);
    return host
      .call<AdminUsageReport>('cloud.adminUsage', { month: targetMonth })
      .then(setData, onError)
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    void load(month);
  }, [host, month]);

  const startEdit = (email: string) => {
    const existing = data?.userOverrides[email];
    setEditEmail(email);
    setRunsInput(existing?.runsPerDay !== undefined ? String(existing.runsPerDay) : '');
    setWsInput(existing?.maxWorkspaces !== undefined ? String(existing.maxWorkspaces) : '');
    setNotice('');
  };

  const saveQuota = async (e: FormEvent) => {
    e.preventDefault();
    if (!editEmail) return;
    setBusy(true);
    setNotice('');
    try {
      const payload: { email: string; runsPerDay?: number; maxWorkspaces?: number } = { email: editEmail };
      if (runsInput.trim()) payload.runsPerDay = Number(runsInput.trim());
      if (wsInput.trim()) payload.maxWorkspaces = Number(wsInput.trim());
      await host.call('cloud.adminQuota.set', payload);
      setEditEmail('');
      setNotice('บันทึกโควตาพิเศษแล้ว');
      await load(month);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };

  const clearQuota = async (email: string) => {
    setBusy(true);
    setNotice('');
    try {
      await host.call('cloud.adminQuota.clear', { email });
      setEditEmail('');
      setNotice('คืนค่าโควตาเริ่มต้นแล้ว');
      await load(month);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };

  const teams = data?.teams?.editable ? data.teams.list : null;
  // The organization's teams people pick from, so an administrator chooses from the same list plus their own teams.
  const standardTeams = TEAMS.filter((team) => !teams?.some((t) => t.id === team.id || t.name === team.name));
  const teamOfEmail = new Map(
    (data?.teams?.list ?? []).flatMap((t) => t.members.map((m) => [m, t.id] as const)),
  );
  const saveTeams = async (next: Team[], done: string) => {
    setBusy(true);
    setNotice('');
    try {
      await host.call('cloud.adminTeams.save', {
        teams: next.map(({ id, name, members }) => ({ ...(id ? { id } : {}), name, members })),
      });
      setNotice(done);
      await load(month);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };
  const moveToTeam = (email: string, teamId: string) => {
    if (!teams) return;
    const standard = standardTeams.find((t) => t.id === teamId);
    const list = standard ? [...teams, { id: standard.id, name: standard.name, members: [] }] : teams;
    return saveTeams(
      list.map((t) => ({
        ...t,
        members:
          t.id === teamId
            ? [...t.members.filter((m) => m !== email), email]
            : t.members.filter((m) => m !== email),
      })),
      'ย้ายทีมแล้ว',
    );
  };
  const addTeam = async (e: FormEvent) => {
    e.preventDefault();
    const name = newTeam.trim();
    if (!teams || !name) return;
    const id = standardTeams.find((t) => t.name === name)?.id ?? '';
    await saveTeams([...teams, { id, name, members: [] }], `เพิ่มทีม${name}แล้ว`);
    setNewTeam('');
  };
  const removeTeam = (id: string) =>
    teams &&
    saveTeams(
      teams.filter((t) => t.id !== id),
      'ลบทีมแล้ว คนในทีมกลับไปใช้ทีมที่เลือกเอง ถ้าไม่ได้เลือกไว้จะเป็นไม่ระบุทีม',
    );

  const accountMap = new Map((data?.accounts ?? []).map((a) => [a.email.toLowerCase(), a]));
  const aiUserMap = new Map<string, AdminUsageReport['users'][number]>();
  for (const u of data?.users ?? []) {
    const key = u.email.toLowerCase();
    const prev = aiUserMap.get(key);
    if (!prev) {
      aiUserMap.set(key, { ...u, email: key });
    } else {
      aiUserMap.set(key, {
        ...prev,
        requests: prev.requests + u.requests,
        spentUsd: prev.spentUsd + u.spentUsd,
        spentThb:
          prev.spentThb !== undefined || u.spentThb !== undefined
            ? (prev.spentThb ?? 0) + (u.spentThb ?? 0)
            : undefined,
        images: (prev.images ?? 0) + (u.images ?? 0),
        inputTokens: (prev.inputTokens ?? 0) + (u.inputTokens ?? 0),
        outputTokens: (prev.outputTokens ?? 0) + (u.outputTokens ?? 0),
        cachedTokens: (prev.cachedTokens ?? 0) + (u.cachedTokens ?? 0),
        capUsd: Math.max(prev.capUsd, u.capUsd),
        topFeature: prev.requests >= u.requests ? prev.topFeature : u.topFeature,
      });
    }
  }
  const sourceTotal = data?.sources
    ? data.sources.desktop.requests + data.sources.web.requests + (data.sources.unknown?.requests ?? 0)
    : 0;
  const allEmails = [
    ...new Set([...accountMap.keys(), ...aiUserMap.keys(), ...Object.keys(data?.userOverrides ?? {})]),
  ].sort();

  return (
    <div className="admin-subpanel">
      <AdminBudgetSliders host={host} onError={onError} onSaved={() => void load(month)} />
      <section className="settings-card">
        <div className="section-heading">
          <h3>การใช้จ่ายและปริมาณ AI รายเดือน</h3>
          <div className="admin-filter-row">
            <label className="small">
              เดือน
              <input
                type="month"
                aria-label="เลือกเดือนรายงาน"
                value={month}
                onChange={(e) => setMonth(e.currentTarget.value)}
              />
            </label>
            <button type="button" className="quiet" disabled={busy} onClick={() => void load(month)}>
              โหลดใหม่
            </button>
          </div>
        </div>
        {notice && (
          <p className="success-notice" role="status">
            {notice}
          </p>
        )}
        {!data ? (
          <Skeleton />
        ) : (
          <>
            {data.org ? (
              <div className="usage-grid">
                <div className="metric">
                  <span>ยอดใช้องค์กร ({data.month})</span>
                  <strong>
                    {dollars.format(data.org.spentUsd)}
                    {thbFormat(data.org.spentThb)}
                  </strong>
                  <small>
                    จากงบ {dollars.format(data.org.capUsd)}, {number(data.org.requests)} คำขอ AI
                    {data.testing && (
                      <>
                        , งบทดสอบแยก {dollars.format(data.testing.spentUsd)} จาก{' '}
                        {dollars.format(data.testing.capUsd)}
                      </>
                    )}
                    {data.eval && data.eval.requests > 0 && (
                      <>
                        , ใช้งานจริง {number(Math.max(0, data.org.requests - data.eval.requests))} / ทดสอบ{' '}
                        {number(data.eval.requests)} ({dollars.format(data.eval.spentUsd)})
                      </>
                    )}
                  </small>
                </div>
                {data.org.cache && data.org.cache.inputTokens > 0 && (
                  <div className="metric">
                    <span>Cache</span>
                    <strong>
                      ใช้ซ้ำ{' '}
                      {number(Math.round((data.org.cache.cachedTokens / data.org.cache.inputTokens) * 100))}%
                    </strong>
                    <small>
                      {data.org.cache.savedUsd >= 0 ? 'ประหยัดราว ' : 'จ่ายเพิ่มราว '}
                      {dollars.format(Math.abs(data.org.cache.savedUsd))}
                      {data.org.cache.savedThb !== undefined && thbFormat(Math.abs(data.org.cache.savedThb))}
                      {data.org.cache.cacheWriteTokens > 0 && (
                        <>, เขียนลง cache {number(data.org.cache.cacheWriteTokens)} token</>
                      )}
                    </small>
                  </div>
                )}
                {data.sources && sourceTotal > 0 && (
                  <div className="metric">
                    <span>ใช้จากที่ไหน</span>
                    <strong>
                      Desktop {number(data.sources.desktop.requests)}, เว็บ{' '}
                      {number(data.sources.web.requests)}
                    </strong>
                    <small>
                      {dollars.format(data.sources.desktop.spentUsd)},{' '}
                      {dollars.format(data.sources.web.spentUsd)}
                      {data.sources.unknown && data.sources.unknown.requests > 0 && (
                        <>
                          , ก่อนแยกประเภท {number(data.sources.unknown.requests)} (
                          {dollars.format(data.sources.unknown.spentUsd)})
                        </>
                      )}
                    </small>
                  </div>
                )}
                <div className="metric">
                  <span>โควตาเริ่มต้นองค์กร</span>
                  <strong>{number(data.baseQuotas.runsPerUserPerDay)} ครั้ง/วัน</strong>
                  <small>Workspace สูงสุด {number(data.baseQuotas.workspacesPerUser)} ต่อคน</small>
                </div>
              </div>
            ) : (
              <p className="muted small">
                ยังไม่ได้เชื่อมต่อ AI Gateway เพื่อนับค่าใช้จ่ายรายเดือน (แสดงจำนวนรันจาก Gateway ด้านล่าง)
              </p>
            )}
            <UsageByFeature features={data.features ?? []} tools={data.tools ?? []} />
            {(data.departments.length > 0 || teams) && (
              <>
                <h4>แยกตามทีม</h4>
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>ทีม</th>
                        <th>คน</th>
                        <th>คำขอ</th>
                        <th>ค่าใช้จ่าย (USD / บาท)</th>
                        <th>ใช้มากสุด</th>
                        <th>งบประมาณ</th>
                        {teams && <th aria-label="จัดการทีม" />}
                      </tr>
                    </thead>
                    <tbody>
                      {data.departments.map((d) => (
                        <tr key={d.id}>
                          <td>{d.name}</td>
                          <td>{d.people !== undefined ? number(d.people) : '-'}</td>
                          <td>{number(d.requests)}</td>
                          <td>
                            {dollars.format(d.spentUsd)}
                            {thbFormat(d.spentThb)}
                          </td>
                          <td>{d.features?.[0]?.name ?? '-'}</td>
                          <td>{d.capUsd !== undefined ? dollars.format(d.capUsd) : 'ไม่จำกัด'}</td>
                          {teams && (
                            <td>
                              {teams.some((t) => t.id === d.id) && (
                                <button
                                  type="button"
                                  className="quiet"
                                  disabled={busy}
                                  onClick={() => void removeTeam(d.id)}
                                >
                                  ลบทีม
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {teams && (
                  <form className="admin-filter-row" onSubmit={addTeam}>
                    <label className="small">
                      ทีมใหม่
                      <input
                        value={newTeam}
                        maxLength={120}
                        placeholder="เช่น งานการเงิน"
                        onChange={(e) => setNewTeam(e.currentTarget.value)}
                      />
                    </label>
                    <button type="submit" className="quiet" disabled={busy || !newTeam.trim()}>
                      เพิ่มทีม
                    </button>
                  </form>
                )}
              </>
            )}
            <h4>รายบุคคลและโควตา</h4>
            {teams && (
              <p className="muted small">
                ทีมมาจากที่แต่ละคนเลือกไว้ในโปรไฟล์ ถ้าเลือกทีมให้ที่นี่ จะใช้ทีมนี้แทน
              </p>
            )}
            {month !== bangkokMonthNow() && (
              <p className="muted small">
                คอลัมน์ “คำขอ AI ย่อย/เดือน” และ “ค่าใช้จ่าย” แสดงของเดือน {month}, ส่วน “วันนี้ / โควตา” และ
                “30 วัน (งาน)” เป็นยอด ณ ปัจจุบัน
              </p>
            )}
            {editEmail && (
              <form className="admin-confirm" onSubmit={saveQuota}>
                <strong>ตั้งโควตาพิเศษ: {editEmail}</strong>
                <div className="admin-filter-row">
                  <label>
                    จำนวนรันต่อวัน
                    <input
                      type="number"
                      min={1}
                      max={2000}
                      placeholder={String(data.baseQuotas.runsPerUserPerDay)}
                      value={runsInput}
                      onChange={(e) => setRunsInput(e.currentTarget.value)}
                    />
                  </label>
                  <label>
                    จำนวน Workspace
                    <input
                      type="number"
                      min={1}
                      max={50}
                      placeholder={String(data.baseQuotas.workspacesPerUser)}
                      value={wsInput}
                      onChange={(e) => setWsInput(e.currentTarget.value)}
                    />
                  </label>
                </div>
                <div className="admin-filter-row">
                  <button type="submit" disabled={busy || (!runsInput.trim() && !wsInput.trim())}>
                    บันทึกโควตา
                  </button>
                  {data.userOverrides[editEmail] && (
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() => void clearQuota(editEmail)}
                    >
                      คืนค่าเริ่มต้น
                    </button>
                  )}
                  <button type="button" className="quiet" onClick={() => setEditEmail('')}>
                    ยกเลิก
                  </button>
                </div>
              </form>
            )}
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>อีเมล</th>
                    <th>ทีม</th>
                    <th>วันนี้ / โควตา</th>
                    <th>30 วัน (งาน)</th>
                    <th>คำขอ AI ย่อย/เดือน</th>
                    <th>ค่าใช้จ่าย</th>
                    <th>จัดการ</th>
                  </tr>
                </thead>
                <tbody>
                  {allEmails.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="muted">
                        ยังไม่มีข้อมูลการใช้งานในเดือนนี้
                      </td>
                    </tr>
                  ) : (
                    allEmails.map((email) => {
                      const acct = accountMap.get(email);
                      const ai = aiUserMap.get(email);
                      const ov = data.userOverrides[email];
                      const dailyLimit = ov?.runsPerDay ?? data.baseQuotas.runsPerUserPerDay;
                      return (
                        <tr key={email}>
                          <td>
                            {email}
                            {ov && <span className="badge quota-pill">พิเศษ</span>}
                          </td>
                          <td>
                            {teams ? (
                              <select
                                aria-label={`ทีมของ ${email}`}
                                value={teamOfEmail.get(email) ?? ''}
                                disabled={busy}
                                onChange={(e) => void moveToTeam(email, e.currentTarget.value)}
                              >
                                <option value="">
                                  {data.chosenTeams?.[email]
                                    ? `${data.chosenTeams[email].name} (เลือกเอง)`
                                    : 'ไม่ระบุทีม'}
                                </option>
                                {teams.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.name}
                                  </option>
                                ))}
                                {standardTeams.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              (ai?.department ?? data.chosenTeams?.[email]?.name ?? '-')
                            )}
                            {ai?.topFeature && <small className="muted">, {ai.topFeature}</small>}
                          </td>
                          <td>
                            {number(acct?.runsToday ?? 0)} / {number(dailyLimit)}
                          </td>
                          <td>{number(acct?.runsRecent ?? 0)}</td>
                          <td>{ai ? number(ai.requests) : '-'}</td>
                          <td>
                            {ai ? (
                              <>
                                {dollars.format(ai.spentUsd)}
                                {thbFormat(ai.spentThb)}
                              </>
                            ) : (
                              '-'
                            )}
                          </td>
                          <td>
                            <button type="button" className="quiet" onClick={() => startEdit(email)}>
                              ปรับโควตา
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function AdminRoutingAndPolicy({ host, onError }: { host: Host; onError: (e: unknown) => void }) {
  const [policy, setPolicy] = useState<AdminPolicyState | null>(null);
  const [draftTools, setDraftTools] = useState({
    webBrowser: true,
    googleWrite: true,
    receiptVision: true,
    python: true,
  });
  const [routing, setRouting] = useState<RoutingState | null>(null);
  const [chatModel, setChatModel] = useState('');
  const [docModel, setDocModel] = useState('');
  const [visionModel, setVisionModel] = useState('');
  const [confirmKind, setConfirmKind] = useState<'policy' | 'routing' | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  const loadAll = async () => {
    setBusy(true);
    try {
      const [p, r] = await Promise.all([
        host.call<AdminPolicyState>('cloud.adminPolicy'),
        host.call<RoutingState>('cloud.adminRouting').catch(() => ({ configured: false }) as const),
      ]);
      setPolicy(p);
      setDraftTools({ ...p.tools, python: p.tools.python ?? true });
      setRouting(r);
      if (r.configured) {
        setChatModel(r.chatModel ?? '');
        setDocModel(r.documentModel ?? '');
        setVisionModel(r.visionModel ?? '');
      }
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void loadAll();
  }, [host]);

  const confirmAndSave = async () => {
    setBusy(true);
    setStatus('');
    try {
      if (confirmKind === 'policy') {
        const saved = await host.call<AdminPolicyState>('cloud.adminPolicy.save', { tools: draftTools });
        setPolicy(saved);
        setDraftTools({ ...saved.tools, python: saved.tools.python ?? true });
        setStatus('บันทึกนโยบายเครื่องมือแล้ว (มีผลทันทีไม่ต้อง restart)');
      } else if (confirmKind === 'routing') {
        await host.call('cloud.adminRouting.save', {
          routing: {
            chatModel: chatModel || null,
            documentModel: docModel || null,
            visionModel: visionModel || null,
          },
        });
        setStatus('บันทึก Model Routing แล้ว (มีผลทันที)');
        await loadAll();
      }
      setConfirmKind(null);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };

  const models = routing?.configured ? routing.models : [];
  const configuredIds = new Set(models.map((m) => m.upstream));
  const catalog = (routing?.configured ? (routing.catalog ?? []) : [])
    .filter((m) => !configuredIds.has(m.upstream))
    .sort((a, b) => a.label.localeCompare(b.label));

  const policyDirty =
    policy !== null &&
    (draftTools.webBrowser !== policy.tools.webBrowser ||
      draftTools.googleWrite !== policy.tools.googleWrite ||
      draftTools.receiptVision !== policy.tools.receiptVision ||
      (policy.available?.python === true && draftTools.python !== (policy.tools.python ?? true)));
  const routingDirty = Boolean(
    routing &&
    routing.configured &&
    (chatModel !== (routing.chatModel ?? '') ||
      docModel !== (routing.documentModel ?? '') ||
      visionModel !== (routing.visionModel ?? '')),
  );

  return (
    <div className="admin-subpanel">
      <section className="settings-card">
        <div className="section-heading">
          <h3>นโยบายเครื่องมือ AI (Tool Policy)</h3>
          <button type="button" className="quiet" disabled={busy} onClick={() => void loadAll()}>
            โหลดอีกครั้ง
          </button>
        </div>
        <p className="muted small">
          เปิดหรือปิดความสามารถของ AI ทั้งองค์กรได้ทันทีโดยไม่ต้อง restart เซิร์ฟเวอร์
        </p>
        <div className="admin-policy-grid">
          <label className="admin-toggle-row">
            <input
              type="checkbox"
              role="switch"
              checked={draftTools.webBrowser}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                setDraftTools((t) => ({ ...t, webBrowser: on }));
              }}
            />
            <span>
              <strong>เปิดใช้ Web Browser และค้นเว็บ</strong>
              <small>ให้ AI เปิดหน้าเว็บสาธารณะและค้นหาผ่าน SearXNG / Chromium</small>
            </span>
          </label>
          <label className="admin-toggle-row">
            <input
              type="checkbox"
              role="switch"
              checked={draftTools.googleWrite}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                setDraftTools((t) => ({ ...t, googleWrite: on }));
              }}
            />
            <span>
              <strong>อนุญาต Google Workspace เขียน/แก้ไข</strong>
              <small>สร้างนัด Calendar, งาน Tasks หรือร่างอีเมล Gmail (ยังยืนยันก่อนทำทุกครั้ง)</small>
            </span>
          </label>
          <label className="admin-toggle-row">
            <input
              type="checkbox"
              role="switch"
              checked={draftTools.receiptVision}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                setDraftTools((t) => ({ ...t, receiptVision: on }));
              }}
            />
            <span>
              <strong>ใช้ AI Vision อ่านภาพใบเสร็จ</strong>
              <small>ถ้าปิดจะสลับไปใช้ Typhoon OCR อ่านข้อความจากภาพแทน</small>
            </span>
          </label>
          {policy?.available?.python ? (
            <label className="admin-toggle-row">
              <input
                type="checkbox"
                role="switch"
                checked={draftTools.python}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setDraftTools((t) => ({ ...t, python: on }));
                }}
              />
              <span>
                <strong>ให้ AI รัน Python</strong>
                <small>คำนวณ วิเคราะห์ Excel และทำกราฟในกล่องปิดบนเซิร์ฟเวอร์ ไม่มีอินเทอร์เน็ต</small>
              </span>
            </label>
          ) : null}
        </div>
        {confirmKind === 'policy' ? (
          <div className="admin-confirm" role="alertdialog" aria-label="ยืนยันการเปลี่ยนนโยบาย">
            <strong>ยืนยันเปลี่ยน Tool Policy สำหรับทุกคนในองค์กร?</strong>
            <p className="small muted">จะมีผลทันทีตั้งแต่คำขอถัดไปและบันทึกไว้ใน Audit Log</p>
            <div className="admin-filter-row">
              <button type="button" disabled={busy} onClick={() => void confirmAndSave()}>
                ยืนยันบันทึกนโยบาย
              </button>
              <button type="button" className="quiet" onClick={() => setConfirmKind(null)}>
                ยกเลิก
              </button>
            </div>
          </div>
        ) : (
          <button type="button" disabled={busy || !policyDirty} onClick={() => setConfirmKind('policy')}>
            บันทึก Tool Policy
          </button>
        )}
      </section>

      <section className="settings-card">
        <h3>Model Routing (แยกตามประเภทงาน)</h3>
        {!routing?.configured ? (
          <p className="muted small">AI Gateway ยังไม่พร้อมตั้งค่า Routing</p>
        ) : (
          <>
            <label>
              โมเดลแชทหลัก (step-chat)
              <select value={chatModel} onChange={(e) => setChatModel(e.currentTarget.value)}>
                <option value="">ค่าเริ่มต้น ({routing.defaults.chatModel})</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.upstream})
                  </option>
                ))}
                {catalog.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.upstream})
                  </option>
                ))}
              </select>
            </label>
            <label>
              โมเดลร่างเอกสารยาว (step-long)
              <select value={docModel} onChange={(e) => setDocModel(e.currentTarget.value)}>
                <option value="">ค่าเริ่มต้น ({routing.defaults.documentModel})</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.upstream})
                  </option>
                ))}
                {catalog.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.upstream})
                  </option>
                ))}
              </select>
            </label>
            <label>
              โมเดลอ่านภาพและใบเสร็จ (routes.images)
              <select value={visionModel} onChange={(e) => setVisionModel(e.currentTarget.value)}>
                <option value="">ค่าเริ่มต้น ({routing.defaults.visionModel ?? 'ตามไฟล์ตั้งค่า'})</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.upstream})
                  </option>
                ))}
                {catalog.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.upstream})
                  </option>
                ))}
              </select>
            </label>
            {confirmKind === 'routing' ? (
              <div className="admin-confirm" role="alertdialog" aria-label="ยืนยันการเปลี่ยน Model Routing">
                <strong>ยืนยันเปลี่ยน Model Routing ขององค์กร?</strong>
                <p className="small muted">คำขอแชท ร่างเอกสาร และตรวจใบเสร็จจะเปลี่ยนไปใช้โมเดลใหม่ทันที</p>
                <div className="admin-filter-row">
                  <button type="button" disabled={busy} onClick={() => void confirmAndSave()}>
                    ยืนยันบันทึก Routing
                  </button>
                  <button type="button" className="quiet" onClick={() => setConfirmKind(null)}>
                    ยกเลิก
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy || !routingDirty}
                onClick={() => setConfirmKind('routing')}
              >
                บันทึก Model Routing
              </button>
            )}
          </>
        )}
        {status && (
          <p className="success-notice" role="status">
            {status}
          </p>
        )}
      </section>
    </div>
  );
}

function AdminAuditLog({ host, onError }: { host: Host; onError: (e: unknown) => void }) {
  const [day, setDay] = useState('');
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [onlyFailures, setOnlyFailures] = useState(false);
  const [entries, setEntries] = useState<AuditRecord[]>([]);
  const [daysAvailable, setDaysAvailable] = useState<string[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = () => {
    setBusy(true);
    return host
      .call<{ entries: AuditRecord[]; daysAvailable: string[]; truncated: boolean }>('cloud.adminAudit', {
        day,
        days: 7,
        actor,
        action,
        onlyFailures,
      })
      .then((res) => {
        setEntries(res.entries);
        setDaysAvailable(res.daysAvailable);
        setTruncated(res.truncated);
      }, onError)
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    void load();
  }, [host]);

  const exportCsv = async () => {
    setBusy(true);
    try {
      const { csv } = await host.call<{ csv: string }>('cloud.adminAudit.csv', {
        day,
        days: 7,
        actor,
        action,
        onlyFailures,
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `step-audit-${day || new Date().toISOString().slice(0, 10)}.csv`;
      document.body.append(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-subpanel">
      <section className="settings-card">
        <div className="section-heading">
          <h3>Audit Log (เมตาดาตาเท่านั้น ไม่มีเนื้อหาแชท)</h3>
          <button type="button" className="quiet" disabled={busy} onClick={() => void exportCsv()}>
            ส่งออก CSV
          </button>
        </div>
        <form
          className="admin-filter-row"
          onSubmit={(e) => {
            e.preventDefault();
            void load();
          }}
        >
          <select aria-label="เลือกวัน Audit" value={day} onChange={(e) => setDay(e.currentTarget.value)}>
            <option value="">7 วันล่าสุด</option>
            {daysAvailable.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <input
            type="search"
            placeholder="กรองรหัสผู้ใช้ / actor"
            aria-label="กรองรหัสผู้ใช้"
            value={actor}
            onChange={(e) => setActor(e.currentTarget.value)}
          />
          <input
            type="search"
            placeholder="กรองการกระทำ เช่น admin.policy"
            aria-label="กรองการกระทำ"
            value={action}
            onChange={(e) => setAction(e.currentTarget.value)}
          />
          <label className="small">
            <input
              type="checkbox"
              checked={onlyFailures}
              onChange={(e) => setOnlyFailures(e.currentTarget.checked)}
            />{' '}
            เฉพาะรายการที่ล้มเหลว
          </label>
          <button type="submit" disabled={busy}>
            ค้นหา
          </button>
        </form>
        {truncated && (
          <p className="muted small">แสดงสูงสุด 200 รายการล่าสุด — ระบุวันหรือตัวกรองเพื่อดูเจาะจงขึ้น</p>
        )}
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>เวลา</th>
                <th>ผู้ใช้</th>
                <th>การกระทำ</th>
                <th>ผลลัพธ์</th>
                <th>รหัส</th>
              </tr>
            </thead>
            <tbody>
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted">
                    ไม่พบรายการตามเงื่อนไข
                  </td>
                </tr>
              ) : (
                entries.map((entry, idx) => (
                  <tr key={`${entry.at}-${idx}`}>
                    <td>{when(entry.at)}</td>
                    <td className="mono">{entry.actor.slice(0, 20)}</td>
                    <td className="mono">{entry.action}</td>
                    <td>{entry.outcome}</td>
                    <td className="mono">{entry.code ?? '-'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/** Faces shown in the "online now" tile before the rest fold into +N. */
const ONLINE_FACES = 6;

/** The administrator's page: today at a glance, whether the machine's parts answer, then the members. */
export function CloudAdmin({
  host,
  onError,
  section,
  onSection,
}: {
  host: Host;
  onError: (error: unknown) => void;
  section: AdminSection;
  onSection: (section: AdminSection) => void;
}) {
  const [health, setHealth] = useState<Health | null>(null);
  const [checking, setChecking] = useState(false);
  const [online, setOnline] = useState<Online | null>(null);
  const loadOnline = () => host.call<Online>('cloud.online').then(setOnline, () => undefined);
  const load = () => {
    setChecking(true);
    void loadOnline();
    return host
      .call<Health>('cloud.health')
      .then(setHealth, onError)
      .finally(() => setChecking(false));
  };
  useEffect(() => {
    if (section !== 'overview' && section !== 'members') return;
    if (section === 'overview') void load();
    else void loadOnline();
    // Who is online moves on its own; the machine checks wait for the button.
    const timer = setInterval(() => document.visibilityState === 'visible' && void loadOnline(), 30_000);
    return () => clearInterval(timer);
  }, [host, section]);
  const people = online?.people ?? [];
  const onlineIds = new Set(people.flatMap((p) => (p.id ? [p.id] : [])));
  const shown = people.slice(0, ONLINE_FACES);
  const today = health?.runs.today;
  const failures = Object.entries(health?.runs.failuresByCode ?? {}).sort((a, b) => b[1] - a[1]);
  const disk = health?.system?.disk;
  const diskShare = disk && disk.totalBytes > 0 ? disk.freeBytes / disk.totalBytes : 1;
  return (
    <div className="cloud-admin">
      <Segmented
        label="เมนูผู้ดูแลระบบ"
        className="segmented cloud-admin-tabs"
        value={section}
        options={[...adminSections]}
        onChange={onSection}
      />
      {section === 'overview' && (
        <>
          <div className="section-heading">
            <h3>วันนี้</h3>
            <button className="quiet" disabled={checking} onClick={() => void load()}>
              <Swap busy={checking} label="ตรวจอีกครั้ง" busyLabel="กำลังตรวจ…" />
            </button>
          </div>
          {!health ? (
            <Skeleton />
          ) : (
            <>
              <div className="usage-grid">
                <div className="metric online-now">
                  <span>ออนไลน์ตอนนี้</span>
                  <div className="online-faces">
                    {shown.length > 0 && (
                      <ul aria-label="คนที่ออนไลน์">
                        {shown.map((p) => (
                          <li key={p.id ?? p.email}>
                            <Face host={host} person={p} />
                            <span className="sr-only">{p.name ?? p.email}</span>
                          </li>
                        ))}
                        {people.length > shown.length && (
                          <li className="face-more">+{number(people.length - shown.length)}</li>
                        )}
                      </ul>
                    )}
                    <strong>{number(people.length)} คน</strong>
                  </div>
                  <small>
                    เข้าเปิดระบบวันนี้ {number(health.people?.activeToday ?? 0)}
                    {health.people?.invited != null && <> / {number(health.people.invited)}</>} คน
                    {health.people?.aiActiveToday !== undefined && (
                      <>, สั่งงาน AI จริง {number(health.people.aiActiveToday)} คน</>
                    )}
                  </small>
                </div>
                <div className="metric">
                  <span>ใช้ AI วันนี้</span>
                  <strong>{number(today?.started ?? 0)} ครั้ง</strong>
                  <small>
                    สำเร็จ {number(today?.done ?? 0)}, ไม่สำเร็จ {number(today?.failed ?? 0)}
                    {health.runs.active > 0 && <>, กำลังทำ {number(health.runs.active)}</>}
                    {health.runs.featuresToday &&
                      (() => {
                        const f = health.runs.featuresToday;
                        const parts = [
                          f.receipt > 0 ? `ใบเสร็จ ${number(f.receipt)}` : '',
                          f.image > 0 ? `สร้างรูป ${number(f.image)}` : '',
                          f.note > 0 ? `โน้ต ${number(f.note)}` : '',
                          f.meeting > 0 ? `ถอดเสียง ${number(f.meeting)}` : '',
                        ].filter(Boolean);
                        return parts.length > 0 ? <>, {parts.join(', ')}</> : null;
                      })()}
                  </small>
                </div>
                <div className="metric">
                  <span>พื้นที่ทำงานที่เปิดอยู่</span>
                  <strong>
                    {number(health.runtimes.running)} / {number(health.runtimes.max)}
                  </strong>
                  <Bar used={health.runtimes.running} limit={health.runtimes.max} />
                  <small>ปิดเองเมื่อไม่มีคนใช้</small>
                </div>
              </div>
              <h3>สถานะเครื่อง</h3>
              <div className="settings-card member-list system-status">
                {health.system && (
                  <>
                    <Status label="AI" check={health.system.ai} detail={health.system.ai.model} />
                    {health.system.ocr && <Status label="อ่านใบเสร็จ (OCR)" check={health.system.ocr} />}
                    {health.system.webSearch && (
                      <Status label="ค้นเว็บ (SearXNG)" check={health.system.webSearch} />
                    )}
                    {health.system.browser && (
                      <Status
                        label="Web Browser (Chromium)"
                        check={health.system.browser}
                        detail={
                          health.system.browser.engine
                            ? `${health.system.browser.engine}, เปิดอยู่ ${number(health.system.browser.active ?? 0)} หน้า`
                            : undefined
                        }
                      />
                    )}
                    {health.system.knowledge && (
                      <div>
                        <span className="status-dot ok" aria-hidden="true" />
                        <div>
                          <strong>คลังความรู้องค์กร</strong>
                          <p>
                            {health.system.knowledge.source === 'web-managed'
                              ? 'แก้ไขจากเว็บ'
                              : health.system.knowledge.source}
                            , รุ่น {health.system.knowledge.version}
                          </p>
                        </div>
                        <span className="muted">{number(health.system.knowledge.documentCount)} ฉบับ</span>
                      </div>
                    )}
                  </>
                )}
                {disk && (
                  <div>
                    <span className={'status-dot ' + (diskShare >= 0.1 ? 'ok' : 'off')} aria-hidden="true" />
                    <div>
                      <strong>พื้นที่ดิสก์ว่าง</strong>
                      <p>ที่เก็บไฟล์ของทุกคน</p>
                    </div>
                    <span className="muted">
                      {bytes(disk.freeBytes)} จาก {bytes(disk.totalBytes)}
                    </span>
                  </div>
                )}
                <div>
                  <span className="status-dot ok" aria-hidden="true" />
                  <div>
                    <strong>ระบบทำงานต่อเนื่อง</strong>
                  </div>
                  <span className="muted">{since(health.uptimeSeconds)}</span>
                </div>
              </div>
              {failures.length > 0 && (
                <>
                  <h3>ปัญหาวันนี้</h3>
                  <div className="settings-card member-list">
                    {failures.map(([code, count]) => (
                      <div key={code}>
                        <div>
                          <strong>{errorView(code).title}</strong>
                          <p>{code}</p>
                        </div>
                        <span className="muted">{number(count)} ครั้ง</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
      {section === 'usage' && (
        <>
          <AdminUsageAndQuotas host={host} onError={onError} />
          <AssistantUsageStats host={host} />
          <OrgCalendarEditor host={host} />
        </>
      )}
      {section === 'ai' && (
        <>
          <OpenRouterSettings host={host} />
          <AdminRoutingAndPolicy host={host} onError={onError} />
          <AsrModelSettings host={host} />
        </>
      )}
      {section === 'audit' && <AdminAuditLog host={host} onError={onError} />}
      {section === 'feedback' && <CloudFeedback host={host} />}
      {section === 'members' && (
        <>
          <AnnouncementEditor host={host} />
          <h3>สมาชิก</h3>
          <CloudMembers host={host} onError={onError} online={onlineIds} />
        </>
      )}
    </div>
  );
}
