// The Vault form the chat's web panel shows when the assistant needs a secret (STeP Desktop's vault prompt): the
// person's Vault PIN, a sign-in to save for the site on screen, or a one-time code. What is typed goes straight to
// the Gateway, which types it into the page; it never enters the chat or reaches the AI.
import { useState } from 'react';
import { Modal } from './components.tsx';
import type { Host } from './host.ts';

export type VaultPromptView = {
  id: string;
  kind: 'unlock' | 'login' | 'code';
  origin: string;
  pin: 'none' | 'unlock' | 'setup';
  error?: string;
};

const MESSAGES: Record<string, string> = {
  VAULT_PIN_WRONG: 'รหัส Vault ไม่ถูกต้อง',
  VAULT_PIN_LOCKED_OUT: 'ใส่รหัสผิดหลายครั้ง ลองอีกครั้งใน 15 นาที',
  VAULT_PIN_INVALID: 'รหัส Vault ต้องยาว 6 ตัวขึ้นไป',
  INVALID_INPUT: 'กรอกให้ครบก่อน',
};
export const vaultMessage = (code: string | undefined) =>
  code ? (MESSAGES[code] ?? 'ทำไม่สำเร็จ ลองอีกครั้ง') : '';
const codeOf = (error: unknown) =>
  typeof (error as { code?: unknown })?.code === 'string'
    ? (error as { code: string }).code
    : error instanceof Error
      ? error.message
      : '';
const hostOf = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

export function VaultPrompt({
  host,
  sessionId,
  prompt,
  onDone,
}: {
  host: Host;
  sessionId: string;
  prompt: VaultPromptView;
  onDone: () => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(prompt.error ?? '');
  const site = hostOf(prompt.origin);
  const title =
    prompt.kind === 'login'
      ? 'บันทึกบัญชีและเข้าสู่ระบบ'
      : prompt.kind === 'code'
        ? 'รหัสยืนยัน'
        : 'ปลดล็อก Vault';
  const ready =
    (prompt.kind !== 'login' || (username.trim() && password)) &&
    (prompt.kind !== 'code' || /^[0-9A-Za-z]{4,10}$/.test(code.trim())) &&
    (prompt.pin === 'none' || pin.length >= 6) &&
    (prompt.pin !== 'setup' || pin === again);

  const cancel = () => {
    void host.call('browser.vaultCancel', { sessionId, id: prompt.id }).catch(() => {});
    onDone();
  };
  const send = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      await host.call('browser.vaultAnswer', {
        sessionId,
        id: prompt.id,
        answer: {
          ...(prompt.pin !== 'none' ? { pin } : {}),
          ...(prompt.kind === 'login' ? { username: username.trim(), password } : {}),
          ...(prompt.kind === 'code' ? { code: code.trim() } : {}),
        },
      });
      setPassword('');
      setPin('');
      setAgain('');
      setCode('');
      onDone();
    } catch (e) {
      setPin('');
      setError(codeOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={cancel} className="vault-prompt">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <p className="vault-prompt-site">{site}</p>
        <p>
          {prompt.kind === 'login'
            ? 'กรอกชื่อผู้ใช้และรหัสผ่านที่คุณใช้เข้าเว็บไซต์นี้ ตรวจชื่อเว็บไซต์ก่อนบันทึก'
            : prompt.kind === 'code'
              ? 'กรอกรหัสยืนยันครั้งเดียวที่เว็บไซต์ขอ เช่น จากแอปยืนยันตัวตน อีเมล หรือ SMS'
              : 'ใส่รหัส Vault ของคุณ เพื่อให้ผู้ช่วยเข้าสู่ระบบด้วยบัญชีที่บันทึกไว้'}
        </p>
        {prompt.kind === 'login' && (
          <>
            <label>
              ชื่อผู้ใช้หรืออีเมล
              <input
                autoComplete="off"
                autoFocus
                maxLength={320}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </label>
            <label>
              รหัสผ่านของเว็บไซต์นี้
              <input
                type="password"
                autoComplete="off"
                maxLength={1024}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          </>
        )}
        {prompt.kind === 'code' && (
          <label>
            รหัสยืนยัน
            <input
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              maxLength={10}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
        )}
        {prompt.pin !== 'none' && (
          <label>
            {prompt.pin === 'setup' ? 'ตั้งรหัส Vault (6 ตัวขึ้นไป)' : 'รหัส Vault'}
            <input
              type="password"
              autoComplete="off"
              autoFocus={prompt.kind === 'unlock'}
              maxLength={128}
              value={pin}
              onChange={(e) => setPin(e.target.value)}
            />
          </label>
        )}
        {prompt.pin === 'setup' && (
          <label>
            ใส่รหัส Vault อีกครั้ง
            <input
              type="password"
              autoComplete="off"
              maxLength={128}
              value={again}
              onChange={(e) => setAgain(e.target.value)}
            />
          </label>
        )}
        <p className="muted vault-prompt-note">
          {prompt.pin === 'setup'
            ? 'Vault เก็บบัญชีไว้ให้คุณคนเดียว ล็อกด้วยรหัสนี้ ผู้ดูแลระบบก็เปิดไม่ได้ ถ้าลืมรหัสต้องลบแล้วบันทึกใหม่'
            : 'ข้อมูลส่งตรงไปกรอกบนหน้าเว็บ ไม่เข้าแชตและผู้ช่วยมองไม่เห็น'}
        </p>
        {error && (
          <p className="vault-prompt-error" role="alert">
            {vaultMessage(error)}
          </p>
        )}
        <footer>
          <button type="button" onClick={cancel}>
            ยกเลิก
          </button>
          <button type="submit" className="primary" disabled={!ready || busy}>
            {prompt.kind === 'login'
              ? 'บันทึกและเข้าสู่ระบบ'
              : prompt.kind === 'code'
                ? 'ส่งรหัส'
                : 'ปลดล็อก'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
