// Each person's saved web sign-ins on the web (STeP Desktop's Vault, harness/desktop/electron/vault.ts), kept in
// <dataRoot>/users/<id>/vault.json outside every Workspace. The secrets are sealed with AES-256-GCM under a data key
// that is itself sealed with a key made from the person's own Vault PIN (scrypt), so the file and the server's
// backups alone open nothing: neither the server's settings nor an administrator hold that key. After the person
// unlocks, the data key stays in this process's memory for 30 minutes. A forgotten PIN means deleting and saving
// again. The AI never receives a secret: only labels, user names and short-lived handles (browser-actions.ts).
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { totp } from '../../../harness/desktop/electron/vault-otp.ts';
import { GatewayError } from './runs.ts';
import { UserJsonFile } from './user-json.ts';

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

const KDF = { N: 2 ** 15, r: 8, p: 1 } as const;
export const UNLOCK_MS = 30 * 60_000;
const MAX_ENTRIES = 200;
const MAX_FAILS = 5;
const LOCKOUT_MS = 15 * 60_000;

const Sealed = z.object({ nonce: z.string(), tag: z.string(), data: z.string() });
type Sealed = z.infer<typeof Sealed>;
const Entry = z.object({
  id: z.string(),
  label: z.string(),
  origin: z.string(),
  at: z.string(),
  secret: Sealed,
});
const File = z.object({
  version: z.literal(1),
  salt: z.string(),
  key: Sealed,
  entries: z.array(Entry),
});
type VaultFile = z.infer<typeof File>;

export type VaultSecret = { username: string; password: string; otpSecret?: string };
export type VaultEntryView = { id: string; label: string; origin: string; at: string };
export type VaultState = { setUp: boolean; unlocked: boolean; entries: VaultEntryView[] };

/** The site a sign-in belongs to: https only, origin only (Desktop's vaultOrigin / websiteOrigin). */
export function vaultOrigin(value: string) {
  const text = typeof value === 'string' ? value.trim() : '';
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : 'https://' + text);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
    return url.origin;
  } catch {
    throw new GatewayError('VAULT_ORIGIN_INVALID');
  }
}

const seal = (key: Buffer, plain: Buffer): Sealed => {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    nonce: nonce.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
};
const open = (key: Buffer, sealed: Sealed) => {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.nonce, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]);
};
const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value);

export class WebVault {
  private file: UserJsonFile<VaultFile | null>;
  private keys = new Map<string, { key: Buffer; until: number }>();
  private fails = new Map<string, { count: number; until: number }>();
  private readonly now: () => number;

  constructor(dataRoot: string, now: () => number = Date.now) {
    this.now = now;
    this.file = new UserJsonFile(
      dataRoot,
      'vault.json',
      (raw) => File.parse(raw),
      () => null,
    );
  }

  private key(userId: string) {
    const held = this.keys.get(userId);
    if (!held || held.until <= this.now()) {
      if (held) held.key.fill(0);
      this.keys.delete(userId);
      return undefined;
    }
    return held.key;
  }

  private requireKey(userId: string) {
    const key = this.key(userId);
    if (!key) throw new GatewayError('VAULT_LOCKED');
    return key;
  }

  private static pin(value: unknown) {
    if (typeof value !== 'string' || value.length < 6 || value.length > 128)
      throw new GatewayError('VAULT_PIN_INVALID');
    return value.normalize('NFC');
  }

  private async derive(pin: string, salt: string) {
    return scrypt(pin, Buffer.from(salt, 'base64'), 32, { ...KDF, maxmem: 64 * 1024 * 1024 });
  }

  unlocked(userId: string) {
    return Boolean(this.key(userId));
  }

  async state(userId: string): Promise<VaultState> {
    const file = await this.file.read(userId);
    return {
      setUp: Boolean(file),
      unlocked: Boolean(file) && this.unlocked(userId),
      entries: (file?.entries ?? []).map(({ id, label, origin, at }) => ({ id, label, origin, at })),
    };
  }

  /** Makes the person's Vault with their PIN (and unlocks it). */
  async setUp(userId: string, pinValue: unknown) {
    const pin = WebVault.pin(pinValue);
    const salt = randomBytes(16).toString('base64');
    const dataKey = randomBytes(32);
    const wrap = await this.derive(pin, salt);
    await this.file.change(userId, (current) => {
      if (current) throw new GatewayError('VAULT_EXISTS');
    });
    await this.file.put(userId, { version: 1, salt, key: seal(wrap, dataKey), entries: [] });
    wrap.fill(0);
    this.keys.set(userId, { key: dataKey, until: this.now() + UNLOCK_MS });
  }

  async unlock(userId: string, pinValue: unknown) {
    const pin = WebVault.pin(pinValue);
    const fail = this.fails.get(userId);
    if (fail && fail.count >= MAX_FAILS && fail.until > this.now())
      throw new GatewayError('VAULT_PIN_LOCKED_OUT');
    const file = await this.file.read(userId);
    if (!file) throw new GatewayError('VAULT_NOT_SET_UP');
    const wrap = await this.derive(pin, file.salt);
    try {
      const dataKey = open(wrap, file.key);
      this.fails.delete(userId);
      this.keys.set(userId, { key: dataKey, until: this.now() + UNLOCK_MS });
    } catch {
      const count = (fail && fail.until > this.now() ? fail.count : 0) + 1;
      this.fails.set(userId, { count, until: this.now() + LOCKOUT_MS });
      throw new GatewayError(count >= MAX_FAILS ? 'VAULT_PIN_LOCKED_OUT' : 'VAULT_PIN_WRONG');
    } finally {
      wrap.fill(0);
    }
  }

  lock(userId: string) {
    this.keys.get(userId)?.key.fill(0);
    this.keys.delete(userId);
  }

  async changePin(userId: string, oldPin: unknown, newPin: unknown) {
    await this.unlock(userId, oldPin);
    const pin = WebVault.pin(newPin);
    const key = this.requireKey(userId);
    const salt = randomBytes(16).toString('base64');
    const wrap = await this.derive(pin, salt);
    await this.file.change(userId, (current) => {
      if (!current) throw new GatewayError('VAULT_NOT_SET_UP');
      current.salt = salt;
      current.key = seal(wrap, key);
    });
    wrap.fill(0);
  }

  /** Deletes the whole Vault (the way out of a forgotten PIN). */
  async reset(userId: string) {
    this.lock(userId);
    this.fails.delete(userId);
    await this.file.remove(userId);
  }

  async save(userId: string, input: { origin: string; label?: string; secret: VaultSecret }) {
    const key = this.requireKey(userId);
    const origin = vaultOrigin(input.origin);
    const { username, password, otpSecret } = input.secret;
    if (!text(username, 320) || !text(password, 1024)) throw new GatewayError('INVALID_INPUT');
    if (otpSecret !== undefined) {
      if (!text(otpSecret, 512)) throw new GatewayError('VAULT_OTP_INVALID');
      try {
        totp(otpSecret, this.now());
      } catch {
        throw new GatewayError('VAULT_OTP_INVALID');
      }
    }
    const label = (input.label?.trim() || new URL(origin).host).slice(0, 120);
    const id = randomUUID();
    const secret = seal(
      key,
      Buffer.from(JSON.stringify({ username, password, ...(otpSecret ? { otpSecret } : {}) })),
    );
    await this.file.change(userId, (current) => {
      if (!current) throw new GatewayError('VAULT_NOT_SET_UP');
      // A second save for the same site and user name replaces the first.
      current.entries = current.entries.filter(
        (e) => !(e.origin === origin && this.peekUsername(key, e) === username),
      );
      if (current.entries.length >= MAX_ENTRIES) throw new GatewayError('VAULT_LIMIT');
      current.entries.push({ id, label, origin, at: new Date(this.now()).toISOString(), secret });
    });
    return { id, label, origin };
  }

  private peekUsername(key: Buffer, entry: z.infer<typeof Entry>) {
    try {
      return (JSON.parse(open(key, entry.secret).toString('utf8')) as VaultSecret).username;
    } catch {
      return undefined;
    }
  }

  async remove(userId: string, id: string) {
    await this.file.change(userId, (current) => {
      if (!current) throw new GatewayError('NOT_FOUND');
      const before = current.entries.length;
      current.entries = current.entries.filter((e) => e.id !== id);
      if (current.entries.length === before) throw new GatewayError('NOT_FOUND');
    });
  }

  /** The sign-ins for exactly this site, with user names, for the AI's list (no secrets). */
  async forSite(userId: string, origin: string) {
    const key = this.requireKey(userId);
    const file = await this.file.read(userId);
    return (file?.entries ?? [])
      .filter((e) => e.origin === origin)
      .map((e) => {
        const secret = JSON.parse(open(key, e.secret).toString('utf8')) as VaultSecret;
        return {
          id: e.id,
          label: e.label,
          identifier: secret.username,
          twoFactor: Boolean(secret.otpSecret),
        };
      });
  }

  /** The secret itself, only for filling a page on its own site (browser-actions.ts); never sent to a runtime. */
  async secret(userId: string, id: string, origin: string): Promise<VaultSecret> {
    const key = this.requireKey(userId);
    const file = await this.file.read(userId);
    const entry = file?.entries.find((e) => e.id === id);
    if (!entry) throw new GatewayError('VAULT_ENTRY_NOT_FOUND');
    if (entry.origin !== origin) throw new GatewayError('VAULT_ORIGIN_CHANGED');
    return JSON.parse(open(key, entry.secret).toString('utf8')) as VaultSecret;
  }

  /** A one-time code from the saved authenticator seed, made here. */
  async code(userId: string, id: string, origin: string) {
    const secret = await this.secret(userId, id, origin);
    if (!secret.otpSecret) return undefined;
    return totp(secret.otpSecret, this.now());
  }
}
