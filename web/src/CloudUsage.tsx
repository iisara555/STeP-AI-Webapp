// Cloud Workspace: each person's own usage against their limits, and the administrator's page (today's overview,
// the machine's checks, the member list with invites). Counts and sizes only; the Gateway never sends file, Workspace
// or conversation names here.
import { useEffect, useState, type FormEvent } from 'react';
import type { Host } from './host.ts';
import { number } from './components.tsx';
import { errorView } from '../../packages/harness-core/src/index.ts';
import { InviteEmail, isInviteEmail } from './InviteEmail.tsx';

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
type Member = Partial<Usage> & {
  email: string;
  admin: boolean;
  you: boolean;
  lastSeen?: string;
  runsRecent?: number;
};
type Members = { recentDays: number; editable: boolean; members: Member[] };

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
  if (!usage) return <p className="muted">กำลังโหลด…</p>;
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
        <small>ทำพร้อมกันได้ {number(usage.runs.activeLimit)} งาน · เริ่มนับใหม่ 07:00 น.</small>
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

export function CloudMembers({ host, onError }: { host: Host; onError: (error: unknown) => void }) {
  const [data, setData] = useState<Members | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState('');
  const [invitation, setInvitation] = useState('');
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
  if (!data) return <p className="muted">กำลังโหลด…</p>;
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
      <div className="settings-card member-list cloud-members">
        {data.members.map((m) => (
          <div key={m.email}>
            <div>
              <strong>{m.email}</strong>
              {m.runs ? (
                <p>
                  {m.files && (
                    <>
                      ไฟล์ {bytes(m.files.usedBytes)} / {bytes(m.files.limitBytes)} ·{' '}
                    </>
                  )}
                  วันนี้ {number(m.runs.today)}/{number(m.runs.perDay)} ครั้ง · {data.recentDays} วัน{' '}
                  {number(m.runsRecent ?? 0)} ครั้ง
                  {m.lastSeen && <> · ล่าสุด {when(m.lastSeen)}</>}
                </p>
              ) : (
                <p>ยังไม่เคยเข้าใช้</p>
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
  };
  people?: { invited: number | null; signedIn: number; activeToday: number };
  system?: {
    disk: { freeBytes: number; totalBytes: number } | null;
    ai: Check & { model: string };
    ocr: Check | null;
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
      {busy && !settings && <p>กำลังโหลด…</p>}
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
                  วงเงิน {settings.key.limit === null ? 'ไม่จำกัด' : dollars.format(settings.key.limit)} ·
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
                    {m.label} · {m.upstream}
                  </option>
                ))}
              </optgroup>
              {catalog.some(visible) && (
                <optgroup label="แคตตาล็อก OpenRouter">
                  {catalog.filter(visible).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} · {m.upstream}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          {selected?.price && (
            <p className="muted small">
              ต่อ 1 ล้าน token · เข้า {dollars.format(selected.price.input)} · ออก{' '}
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

/** The administrator's page: today at a glance, whether the machine's parts answer, then the members. */
export function CloudAdmin({ host, onError }: { host: Host; onError: (error: unknown) => void }) {
  const [health, setHealth] = useState<Health | null>(null);
  const [checking, setChecking] = useState(false);
  const load = () => {
    setChecking(true);
    return host
      .call<Health>('cloud.health')
      .then(setHealth, onError)
      .finally(() => setChecking(false));
  };
  useEffect(() => {
    void load();
  }, [host]);
  const today = health?.runs.today;
  const failures = Object.entries(health?.runs.failuresByCode ?? {}).sort((a, b) => b[1] - a[1]);
  const disk = health?.system?.disk;
  const diskShare = disk && disk.totalBytes > 0 ? disk.freeBytes / disk.totalBytes : 1;
  return (
    <div className="cloud-admin">
      <div className="section-heading">
        <h3>วันนี้</h3>
        <button className="quiet" disabled={checking} onClick={() => void load()}>
          {checking ? 'กำลังตรวจ…' : 'ตรวจอีกครั้ง'}
        </button>
      </div>
      {!health ? (
        <p className="muted">กำลังโหลด…</p>
      ) : (
        <>
          <div className="usage-grid">
            <div className="metric">
              <span>คนที่เข้าใช้วันนี้</span>
              <strong>
                {number(health.people?.activeToday ?? 0)}
                {health.people?.invited != null && <> / {number(health.people.invited)} คน</>}
              </strong>
              <small>เคยเข้าใช้แล้ว {number(health.people?.signedIn ?? 0)} คน</small>
            </div>
            <div className="metric">
              <span>ใช้ AI วันนี้</span>
              <strong>{number(today?.started ?? 0)} ครั้ง</strong>
              <small>
                สำเร็จ {number(today?.done ?? 0)} · ไม่สำเร็จ {number(today?.failed ?? 0)}
                {health.runs.active > 0 && <> · กำลังทำ {number(health.runs.active)}</>}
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
      <OpenRouterSettings host={host} />
      <h3>สมาชิก</h3>
      <CloudMembers host={host} onError={onError} />
    </div>
  );
}
