// Settings → แอปอื่น: apps outside Google the administrator set up for the AI (docs/mcp-connectors.md). Each person
// connects their own account; an organization app needs nothing. Names and status only: no token reaches the page.
import { useEffect, useState } from 'react';
import { AppLogo, type AppBrand } from './AppLogos.tsx';
import { Busy, Modal } from './components.tsx';
import type { Host } from './host.ts';
import { Blocks, CheckCircle2, Link2, Unlink } from './icons.tsx';

export type ConnectorApp = {
  id: string;
  label: string;
  description?: string;
  shared: boolean;
  status: 'org' | 'none' | 'ready' | 'reauth_required';
  /** A known app (by its server address): its logo replaces the plain icon. */
  brand?: AppBrand;
};
export type ConnectorsState = { configured: boolean; apps: ConnectorApp[] };

const STATUS: Record<ConnectorApp['status'], string> = {
  org: 'ใช้ได้ทุกคน',
  ready: 'เชื่อมแล้ว',
  none: 'ยังไม่ได้เชื่อม',
  reauth_required: 'ต้องเชื่อมอีกครั้ง',
};

/** What came back from an app's sign-in page (?connector=… on the way back to Settings). */
export function connectorResult(code: string) {
  if (!code) return '';
  if (code === 'connected') return 'เชื่อมต่อแล้ว ถาม AI เรื่องในแอปนี้ได้เลย';
  if (code === 'MCP_CLIENT_REQUIRED') return 'แอปนี้ยังต้องให้ผู้ดูแลระบบลงทะเบียนก่อน แจ้งผู้ดูแลระบบ';
  if (code === 'MCP_AUTH_DISCOVERY_FAILED' || code === 'MCP_URL_INVALID')
    return 'ติดต่อหน้าเข้าสู่ระบบของแอปนี้ไม่ได้ แจ้งผู้ดูแลระบบ';
  return 'เชื่อมต่อไม่สำเร็จ ลองอีกครั้ง';
}

/** Read once as the app starts, before the address bar is tidied: the sign-in's result, shown on the first open. */
let entryCode =
  typeof location === 'undefined' ? '' : (new URLSearchParams(location.search).get('connector') ?? '');

export function ConnectorsSettings({
  host,
  state,
  onChange,
  onError,
}: {
  host: Host;
  state: ConnectorsState;
  onChange: (state: ConnectorsState) => void;
  onError: (error: unknown) => void;
}) {
  const [busy, setBusy] = useState('');
  const [leaving, setLeaving] = useState<ConnectorApp | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!entryCode) return;
    setNotice(connectorResult(entryCode));
    entryCode = '';
  }, []);

  const connect = async (app: ConnectorApp) => {
    setBusy(app.id);
    try {
      const { url } = await host.call<{ url: string }>('connectors.connect', { id: app.id });
      location.assign(url);
    } catch (e) {
      onError(e);
      setBusy('');
    }
  };
  const disconnect = async (app: ConnectorApp) => {
    setBusy(app.id);
    try {
      const next = await host.call<{ apps: ConnectorApp[] }>('connectors.disconnect', { id: app.id });
      onChange({ ...state, apps: next.apps });
      setLeaving(null);
    } catch (e) {
      onError(e);
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <p className="muted">
        แอปที่ผู้ดูแลระบบเปิดให้ AI ใช้ เมื่อถามเรื่องในแอปนั้น AI จะอ่านให้ ถ้าจะส่งหรือแก้ข้อมูลในแอป AI
        จะถามคุณก่อนทุกครั้ง
      </p>
      {notice && (
        <p className="success-notice" role="status">
          {notice}
        </p>
      )}
      {state.apps.map((app) => (
        <div className="settings-card" key={app.id}>
          <div className="service-status">
            <span className={'service-icon' + (app.brand ? ' app-logo' : '')} aria-hidden="true">
              {app.brand ? <AppLogo brand={app.brand} /> : <Blocks size={20} />}
            </span>
            <div>
              <h3>{app.label}</h3>
              {app.description && <p>{app.description}</p>}
            </div>
            <span className={'badge ' + (app.status === 'ready' || app.status === 'org' ? 'ready' : '')}>
              {(app.status === 'ready' || app.status === 'org') && (
                <CheckCircle2 size={13} aria-hidden="true" />
              )}
              {STATUS[app.status]}
            </span>
          </div>
          {!app.shared && (
            <div className="inline-actions">
              {app.status === 'ready' ? (
                <button disabled={busy === app.id} onClick={() => setLeaving(app)}>
                  <Unlink size={16} />
                  ยกเลิกการเชื่อมต่อ
                </button>
              ) : (
                <button className="primary" disabled={busy === app.id} onClick={() => void connect(app)}>
                  <Link2 size={16} />
                  {app.status === 'reauth_required' ? 'เชื่อมอีกครั้ง' : 'เชื่อมต่อ'}
                </button>
              )}
            </div>
          )}
          {busy === app.id && <Busy label="กำลังเปิดหน้าเข้าสู่ระบบ" />}
        </div>
      ))}
      {leaving && (
        <Modal title={`ยกเลิกการเชื่อมต่อ ${leaving.label}?`} onClose={() => setLeaving(null)}>
          <p>AI จะใช้ {leaving.label} ไม่ได้จนกว่าคุณจะเชื่อมใหม่</p>
          <footer>
            <button onClick={() => setLeaving(null)}>ไม่ใช่ตอนนี้</button>
            <button
              className="danger"
              disabled={busy === leaving.id}
              onClick={() => void disconnect(leaving)}
            >
              ยกเลิกการเชื่อมต่อ
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
