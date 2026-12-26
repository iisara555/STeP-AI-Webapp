import { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, Smartphone } from 'lucide-react';
import { Skeleton } from './components.tsx';
import type { Host } from './host.ts';

type PushPreferences = {
  runComplete: boolean;
  approvalNeeded: boolean;
  proactive: boolean;
};

type PushConfig = {
  enabled: boolean;
  publicKey: string | null;
  preferences: PushPreferences;
  deviceCount: number;
};

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replaceAll('-', '+').replaceAll('_', '/');
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function isAppleMobileNonStandalone(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const appleTouch =
    /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!appleTouch) return false;
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean((navigator as { standalone?: boolean }).standalone);
  return !standalone;
}

function deviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone PWA';
  if (/iPad/i.test(ua)) return 'iPad PWA';
  if (/Android/i.test(ua)) return 'Android Browser';
  return 'Desktop Browser';
}

export function PushSettings({ host, fail }: { host: Host; fail: (error: unknown) => void }) {
  const [config, setConfig] = useState<PushConfig | null>(null);
  const [subscribedHere, setSubscribedHere] = useState(false);
  const [localEndpoint, setLocalEndpoint] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  const supported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;
  const iosGuide = isAppleMobileNonStandalone();
  const permission =
    typeof Notification !== 'undefined' ? Notification.permission : ('default' as NotificationPermission);

  const load = useCallback(async () => {
    try {
      const next = await host.call<PushConfig>('push.config');
      setConfig(next);
      if (supported) {
        const reg = await navigator.serviceWorker.getRegistration();
        const existing = await reg?.pushManager?.getSubscription();
        setSubscribedHere(Boolean(existing));
        setLocalEndpoint(existing?.endpoint ?? '');
      }
    } catch (error) {
      fail(error);
    }
  }, [host, fail, supported]);

  useEffect(() => {
    void load();
  }, [load]);

  const enableDevice = async () => {
    if (!config?.publicKey || !supported) return;
    setBusy(true);
    setStatus('');
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setStatus('เบราว์เซอร์ยังไม่อนุญาตการแจ้งเตือน กรุณาเปิดสิทธิ์แจ้งเตือนในการตั้งค่าอุปกรณ์');
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const sub =
        existing ||
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(config.publicKey),
        }));
      const json = sub.toJSON();
      const p256dh = json.keys?.p256dh || '';
      const auth = json.keys?.auth || '';
      if (!sub.endpoint || !p256dh || !auth) throw new Error('PUSH_SUBSCRIPTION_INVALID');
      const saved = await host.call<{ deviceCount: number; preferences: PushPreferences }>('push.subscribe', {
        endpoint: sub.endpoint,
        keys: { p256dh, auth },
        label: deviceLabel(),
      });
      setSubscribedHere(true);
      setLocalEndpoint(sub.endpoint);
      setConfig((prev) => (prev ? { ...prev, ...saved } : prev));
      setStatus('เปิดการแจ้งเตือนสำหรับอุปกรณ์นี้แล้ว');
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const disableDevice = async () => {
    setBusy(true);
    setStatus('');
    try {
      let endpoint = localEndpoint;
      if (supported) {
        const reg = await navigator.serviceWorker.getRegistration();
        const existing = await reg?.pushManager?.getSubscription();
        if (existing) {
          endpoint = existing.endpoint;
          await existing.unsubscribe().catch(() => {});
        }
      }
      const saved = await host.call<{ deviceCount: number; preferences: PushPreferences }>(
        'push.unsubscribe',
        {
          ...(endpoint ? { endpoint } : {}),
        },
      );
      setSubscribedHere(false);
      setLocalEndpoint('');
      setConfig((prev) => (prev ? { ...prev, ...saved } : prev));
      setStatus('ปิดการแจ้งเตือนบนอุปกรณ์นี้แล้ว');
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const togglePref = async (key: keyof PushPreferences, value: boolean) => {
    if (!config) return;
    const prevConfig = config;
    setConfig({
      ...config,
      preferences: { ...config.preferences, [key]: value },
    });
    setStatus('');
    try {
      const updated = await host.call<{ preferences: PushPreferences; deviceCount: number }>(
        'push.preferences',
        { [key]: value },
      );
      setConfig((curr) => (curr ? { ...curr, ...updated } : curr));
    } catch (error) {
      setConfig(prevConfig);
      fail(error);
    }
  };

  const sendTest = async () => {
    setBusy(true);
    setStatus('');
    try {
      const result = await host.call<{ sent: number }>('push.test');
      setStatus(
        result.sent > 0
          ? `ส่งแจ้งเตือนทดสอบไปยัง ${result.sent} อุปกรณ์แล้ว`
          : 'ส่งคำขอแล้ว แต่ผู้ให้บริการยังไม่ตอบรับ กรุณาลองเปิดรับสิทธิ์ใหม่',
      );
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  if (!config) {
    return (
      <div className="settings-card">
        <Skeleton label="กำลังตรวจสอบการแจ้งเตือน" lines={2} />
      </div>
    );
  }

  return (
    <div className="settings-card push-settings-card">
      <div className="service-status">
        <span className="service-icon">
          <Smartphone size={24} />
        </span>
        <div>
          <h3>การแจ้งเตือนบนมือถือและเบราว์เซอร์</h3>
          <p className="small muted">
            รับแจ้งเตือนเมื่องาน AI เสร็จ รอการยืนยันจากคุณ หรือผู้ช่วยเชิงรุกพบรายการสำคัญ
          </p>
        </div>
        <span className={'badge ' + (config.deviceCount > 0 || subscribedHere ? 'ready' : '')}>
          {config.deviceCount > 0 ? `เชื่อมต่อ ${config.deviceCount} อุปกรณ์` : 'ยังไม่เปิด'}
        </span>
      </div>

      {!config.enabled ? (
        <p className="muted small">ผู้ดูแลระบบปิดการแจ้งเตือนแบบ Push ไว้บนเซิร์ฟเวอร์นี้</p>
      ) : iosGuide ? (
        <p className="warning-note">
          บน iPhone / iPad กดปุ่ม <strong>แชร์ (Share)</strong> แล้วเลือก{' '}
          <strong>เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)</strong> แล้วเปิด STeP AI
          จากไอคอนบนหน้าจอโฮมก่อนจึงจะเปิดแจ้งเตือนได้
        </p>
      ) : !supported ? (
        <p className="muted small">เบราว์เซอร์นี้ยังไม่รองรับ Web Push Notification</p>
      ) : permission === 'denied' ? (
        <p className="warning-note">
          เบราว์เซอร์บล็อกการแจ้งเตือนไว้ กรุณาอนุญาตการแจ้งเตือนให้เว็บไซต์นี้ในการตั้งค่าเบราว์เซอร์ก่อน
        </p>
      ) : null}

      {config.enabled && (
        <>
          <div className="account-actions">
            {supported && !iosGuide && config.publicKey && !subscribedHere && (
              <button type="button" className="primary" disabled={busy} onClick={() => void enableDevice()}>
                <Bell size={16} />
                เปิดการแจ้งเตือนอุปกรณ์นี้
              </button>
            )}
            {(subscribedHere || config.deviceCount > 0) && (
              <button type="button" disabled={busy} onClick={() => void disableDevice()}>
                <BellOff size={16} />
                {subscribedHere ? 'ปิดอุปกรณ์นี้' : 'ล้างอุปกรณ์ที่ผูกไว้'}
              </button>
            )}
            {config.deviceCount > 0 && (
              <button type="button" disabled={busy} onClick={() => void sendTest()}>
                ส่งแจ้งเตือนทดสอบ
              </button>
            )}
          </div>

          <div className="push-pref-list" role="group" aria-label="ประเภทการแจ้งเตือน">
            <label className="push-pref-row">
              <input
                type="checkbox"
                role="switch"
                checked={config.preferences.runComplete}
                disabled={busy}
                onChange={(e) => void togglePref('runComplete', e.currentTarget.checked)}
              />
              <span>แจ้งเมื่อ AI ทำงานเสร็จแล้ว</span>
            </label>
            <label className="push-pref-row">
              <input
                type="checkbox"
                role="switch"
                checked={config.preferences.approvalNeeded}
                disabled={busy}
                onChange={(e) => void togglePref('approvalNeeded', e.currentTarget.checked)}
              />
              <span>แจ้งเมื่อ AI รอคำตอบหรือการอนุมัติจากคุณ</span>
            </label>
            <label className="push-pref-row">
              <input
                type="checkbox"
                role="switch"
                checked={config.preferences.proactive}
                disabled={busy}
                onChange={(e) => void togglePref('proactive', e.currentTarget.checked)}
              />
              <span>แจ้งเมื่อผู้ช่วยเชิงรุกพบนัดหรือรายการเร่งด่วน</span>
            </label>
          </div>

          <p className="small muted">
            เพื่อความปลอดภัย ข้อความแจ้งเตือนจะไม่ส่งเนื้อหาแชต ชื่อเอกสาร
            หรือข้อมูลส่วนบุคคลผ่านบริการแจ้งเตือนภายนอก
          </p>
          {status && (
            <p className="success-notice" role="status">
              {status}
            </p>
          )}
        </>
      )}
    </div>
  );
}
