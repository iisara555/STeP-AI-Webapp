// Settings → ความเป็นส่วนตัว → Vault: the web sign-ins this person saved for the assistant's browser, locked by their
// own Vault PIN (docs/browser-actions.md). Shows sites and names only; a password never comes back from the Gateway.
import { useEffect, useState } from 'react';
import { Modal } from './components.tsx';
import type { Host } from './host.ts';
import { vaultMessage } from './VaultPrompt.tsx';
import './browser-panel.css';

type Entry = { id: string; label: string; origin: string; at: string };
type State = { enabled: boolean; setUp?: boolean; unlocked?: boolean; entries?: Entry[] };
const codeOf = (error: unknown) =>
  typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'FAILED';

export function VaultSettings({ host }: { host: Host }) {
  const [state, setState] = useState<State | null>(null);
  const [dialog, setDialog] = useState<'' | 'setup' | 'unlock' | 'add' | 'pin' | 'reset'>('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    host
      .call<State>('vault.state')
      .then((next) => live && setState(next))
      .catch(() => live && setState({ enabled: false }));
    return () => {
      live = false;
    };
  }, [host]);

  if (!state?.enabled) return null;
  const run = async (action: string, input: Record<string, unknown> = {}) => {
    setBusy(true);
    setError('');
    try {
      setState(await host.call<State>(action, input));
      setDialog('');
    } catch (e) {
      setError(codeOf(e));
    } finally {
      setBusy(false);
    }
  };
  const form = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
  };
  const close = () => {
    setDialog('');
    setError('');
  };
  const entries = state.entries ?? [];

  return (
    <li className="vault-settings">
      <strong>Vault บัญชีเว็บที่บันทึกไว้</strong>
      <p>
        ผู้ช่วยใช้เข้าสู่ระบบเว็บไซต์แทนคุณในแผงเว็บของแชต ล็อกด้วยรหัส Vault ของคุณเอง
        ผู้ดูแลระบบก็เปิดไม่ได้ ผู้ช่วยไม่เห็นรหัสผ่าน
      </p>
      {!state.setUp ? (
        <button type="button" onClick={() => setDialog('setup')}>
          ตั้งรหัส Vault
        </button>
      ) : (
        <>
          {entries.length ? (
            <ul className="vault-entries">
              {entries.map((e) => (
                <li key={e.id}>
                  <span>
                    {e.label}
                    <span className="muted"> · {e.origin.replace(/^https:\/\//, '')}</span>
                  </span>
                  <button
                    type="button"
                    className="vault-remove"
                    disabled={busy}
                    onClick={() => void run('vault.remove', { id: e.id })}
                  >
                    ลบ
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">ยังไม่มีบัญชี ผู้ช่วยจะถามให้บันทึกเมื่อเจอหน้าเข้าสู่ระบบ</p>
          )}
          <div className="vault-actions">
            {state.unlocked ? (
              <>
                <button type="button" onClick={() => setDialog('add')}>
                  เพิ่มบัญชี
                </button>
                <button type="button" disabled={busy} onClick={() => void run('vault.lock')}>
                  ล็อกตอนนี้
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setDialog('unlock')}>
                ปลดล็อก
              </button>
            )}
            <button type="button" onClick={() => setDialog('pin')}>
              เปลี่ยนรหัส
            </button>
            <button type="button" className="danger" onClick={() => setDialog('reset')}>
              ลบ Vault
            </button>
          </div>
        </>
      )}

      {(dialog === 'setup' || dialog === 'unlock') && (
        <Modal
          title={dialog === 'setup' ? 'ตั้งรหัส Vault' : 'ปลดล็อก Vault'}
          onClose={close}
          className="vault-prompt"
        >
          <form
            onSubmit={(e) => {
              const v = form(e);
              if (dialog === 'setup' && v.pin !== v.again) return setError('VAULT_PIN_MISMATCH');
              void run(dialog === 'setup' ? 'vault.setup' : 'vault.unlock', { pin: v.pin });
            }}
          >
            <label>
              {dialog === 'setup' ? 'รหัส Vault (6 ตัวขึ้นไป)' : 'รหัส Vault'}
              <input
                name="pin"
                type="password"
                autoComplete="off"
                autoFocus
                minLength={6}
                maxLength={128}
                required
              />
            </label>
            {dialog === 'setup' && (
              <>
                <label>
                  ใส่อีกครั้ง
                  <input
                    name="again"
                    type="password"
                    autoComplete="off"
                    minLength={6}
                    maxLength={128}
                    required
                  />
                </label>
                <p className="muted vault-prompt-note">ถ้าลืมรหัส ต้องลบ Vault แล้วบันทึกบัญชีใหม่</p>
              </>
            )}
            {error && (
              <p className="vault-prompt-error" role="alert">
                {error === 'VAULT_PIN_MISMATCH' ? 'รหัสสองช่องไม่ตรงกัน' : vaultMessage(error)}
              </p>
            )}
            <footer>
              <button type="button" onClick={close}>
                ยกเลิก
              </button>
              <button type="submit" className="primary" disabled={busy}>
                {dialog === 'setup' ? 'ตั้งรหัส' : 'ปลดล็อก'}
              </button>
            </footer>
          </form>
        </Modal>
      )}

      {dialog === 'add' && (
        <Modal title="เพิ่มบัญชีเว็บ" onClose={close} className="vault-prompt">
          <form
            onSubmit={(e) => {
              const v = form(e);
              void run('vault.save', {
                entry: {
                  origin: v.origin,
                  username: v.username,
                  password: v.password,
                  ...(v.otpSecret ? { otpSecret: v.otpSecret } : {}),
                },
              });
            }}
          >
            <label>
              เว็บไซต์ (https)
              <input
                name="origin"
                autoComplete="off"
                autoFocus
                placeholder="https://"
                required
                maxLength={300}
              />
            </label>
            <label>
              ชื่อผู้ใช้หรืออีเมล
              <input name="username" autoComplete="off" required maxLength={320} />
            </label>
            <label>
              รหัสผ่าน
              <input name="password" type="password" autoComplete="off" required maxLength={1024} />
            </label>
            <label>
              รหัสลับแอปยืนยันตัวตน (ถ้ามี)
              <input name="otpSecret" type="password" autoComplete="off" maxLength={512} />
            </label>
            {error && (
              <p className="vault-prompt-error" role="alert">
                {error === 'VAULT_ORIGIN_INVALID'
                  ? 'ใส่ที่อยู่เว็บไซต์แบบ https'
                  : error === 'VAULT_OTP_INVALID'
                    ? 'รหัสลับแอปยืนยันตัวตนไม่ถูกต้อง'
                    : vaultMessage(error)}
              </p>
            )}
            <footer>
              <button type="button" onClick={close}>
                ยกเลิก
              </button>
              <button type="submit" className="primary" disabled={busy}>
                บันทึก
              </button>
            </footer>
          </form>
        </Modal>
      )}

      {dialog === 'pin' && (
        <Modal title="เปลี่ยนรหัส Vault" onClose={close} className="vault-prompt">
          <form
            onSubmit={(e) => {
              const v = form(e);
              if (v.newPin !== v.again) return setError('VAULT_PIN_MISMATCH');
              void run('vault.pin', { pin: v.pin, newPin: v.newPin });
            }}
          >
            <label>
              รหัสเดิม
              <input name="pin" type="password" autoComplete="off" autoFocus required maxLength={128} />
            </label>
            <label>
              รหัสใหม่ (6 ตัวขึ้นไป)
              <input
                name="newPin"
                type="password"
                autoComplete="off"
                minLength={6}
                required
                maxLength={128}
              />
            </label>
            <label>
              ใส่รหัสใหม่อีกครั้ง
              <input name="again" type="password" autoComplete="off" minLength={6} required maxLength={128} />
            </label>
            {error && (
              <p className="vault-prompt-error" role="alert">
                {error === 'VAULT_PIN_MISMATCH' ? 'รหัสใหม่สองช่องไม่ตรงกัน' : vaultMessage(error)}
              </p>
            )}
            <footer>
              <button type="button" onClick={close}>
                ยกเลิก
              </button>
              <button type="submit" className="primary" disabled={busy}>
                เปลี่ยนรหัส
              </button>
            </footer>
          </form>
        </Modal>
      )}

      {dialog === 'reset' && (
        <Modal title="ลบ Vault" onClose={close}>
          <p>ลบบัญชีเว็บที่บันทึกไว้ทั้งหมดและรหัส Vault ใช้เมื่อลืมรหัส แล้วค่อยตั้งใหม่ ย้อนกลับไม่ได้</p>
          <footer>
            <button type="button" onClick={close}>
              ยกเลิก
            </button>
            <button type="button" className="danger" disabled={busy} onClick={() => void run('vault.reset')}>
              ลบ Vault
            </button>
          </footer>
        </Modal>
      )}
    </li>
  );
}
