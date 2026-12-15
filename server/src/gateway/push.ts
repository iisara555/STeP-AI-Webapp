// Content-free Web Push notifications (RFC 8291 aes128gcm + RFC 8292 VAPID ES256) with zero third-party deps.
// SECURITY: Never send conversation prose, document titles, user names, or emails through Apple/Google push relays.
import {
  createCipheriv,
  createECDH,
  createHash,
  createPrivateKey,
  createPublicKey,
  createSign,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { UserId, parse } from '../workspace/contract.ts';
import type { Audit } from './audit.ts';
import { GatewayError } from './runs.ts';
import { UserJsonFile } from './user-json.ts';

export type PushCategory = 'run-complete' | 'approval-needed' | 'proactive' | 'test';

export type PushPreferences = {
  runComplete: boolean;
  approvalNeeded: boolean;
  proactive: boolean;
};

export const DEFAULT_PUSH_PREFERENCES: PushPreferences = {
  runComplete: true,
  approvalNeeded: true,
  proactive: true,
};

export type PushSubscriptionRecord = {
  id: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  label?: string;
  createdAt: string;
  lastUsedAt?: string;
};

const StoredPushSchema = z.object({
  preferences: z
    .object({
      runComplete: z.boolean().default(true),
      approvalNeeded: z.boolean().default(true),
      proactive: z.boolean().default(true),
    })
    .default({ ...DEFAULT_PUSH_PREFERENCES }),
  subscriptions: z
    .array(
      z.object({
        id: z.string(),
        endpoint: z.string(),
        keys: z.object({ p256dh: z.string(), auth: z.string() }),
        label: z.string().optional(),
        createdAt: z.string(),
        lastUsedAt: z.string().optional(),
      }),
    )
    .default([]),
});

type StoredPushData = z.infer<typeof StoredPushSchema>;

type StoredVapid = {
  publicKey: string;
  privateJwk: Record<string, unknown>;
  subject: string;
};

const MAX_DEVICES_PER_USER = 10;
const PUSH_TIMEOUT_MS = 8_000;
const TEST_LIMIT_PER_HOUR = 5;

/** Fixed content-free payloads: third-party push relays never receive any STeP workspace text or PII. */
const PUSH_MESSAGES: Record<PushCategory, { title: string; body: string; url: string; tag: string }> = {
  'run-complete': {
    title: 'STeP AI ทำงานเสร็จแล้ว',
    body: 'เปิดดูคำตอบหรือร่างเอกสารล่าสุดในแชตของคุณ',
    url: '/',
    tag: 'step-run-complete',
  },
  'approval-needed': {
    title: 'STeP AI รอการยืนยันจากคุณ',
    body: 'มีขั้นตอนหรือคำถามที่รอการตัดสินใจของคุณในแชต',
    url: '/',
    tag: 'step-approval',
  },
  proactive: {
    title: 'ผู้ช่วยของฉันมีรายการสำคัญ',
    body: 'เปิดดูสรุปงาน นัดหมาย หรือคำแนะนำสำหรับวันนี้',
    url: '/',
    tag: 'step-proactive',
  },
  test: {
    title: 'ทดสอบการแจ้งเตือน STeP AI',
    body: 'อุปกรณ์นี้พร้อมรับแจ้งเตือนเมื่อ AI ทำงานเสร็จหรือรอการยืนยันแล้ว',
    url: '/settings',
    tag: 'step-test',
  },
};

const PRIVATE_IPV4 = [
  /^0\./,
  /^10\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.0\.0\./,
  /^192\.168\./,
  /^198\.(1[89])\./,
  /^224\./,
  /^240\./,
  /^255\.255\.255\.255$/,
];

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipVer = isIP(host);
  if (ipVer === 4) {
    return PRIVATE_IPV4.some((re) => re.test(host));
  }
  if (ipVer === 6) {
    if (host === '::' || host === '::1') return true;
    const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mapped) return PRIVATE_IPV4.some((re) => re.test(mapped[1]));
    if (/^(fc|fd|fe80|ff)/i.test(host)) return true;
  }
  return false;
}

export function assertSafePushEndpoint(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new GatewayError('INVALID_INPUT');
  }
  if (url.protocol !== 'https:' || url.username || url.password || raw.length > 1024) {
    throw new GatewayError('INVALID_INPUT');
  }
  if (isPrivateOrLoopbackHost(url.hostname)) {
    throw new GatewayError('FORBIDDEN');
  }
  return url;
}

export const PushSubscribeInput = z.object({
  endpoint: z.string().min(16).max(1024),
  keys: z.object({
    p256dh: z.string().min(40).max(200),
    auth: z.string().min(16).max(100),
  }),
  label: z.string().trim().max(80).optional(),
});

export const PushPreferencesPatch = z
  .object({
    runComplete: z.boolean().optional(),
    approvalNeeded: z.boolean().optional(),
    proactive: z.boolean().optional(),
  })
  .refine((v) => v.runComplete !== undefined || v.approvalNeeded !== undefined || v.proactive !== undefined);

const b64u = (buf: Uint8Array) => Buffer.from(buf).toString('base64url');
const unb64u = (text: string) => Buffer.from(text, 'base64url');

function jwkToUncompressedPublicKey(jwk: Record<string, unknown>): Buffer {
  const x = unb64u(String(jwk.x || ''));
  const y = unb64u(String(jwk.y || ''));
  if (x.length !== 32 || y.length !== 32) throw new Error('INVALID_VAPID_PUBLIC_KEY');
  return Buffer.concat([Buffer.from([0x04]), x, y]);
}

function buildVapidKeys(): {
  publicKey: string;
  privateJwk: Record<string, unknown>;
  privateKeyObj: KeyObject;
} {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
  const privJwk = privateKey.export({ format: 'jwk' }) as Record<string, unknown>;
  const rawPub = jwkToUncompressedPublicKey(pubJwk);
  return {
    publicKey: b64u(rawPub),
    privateJwk: privJwk,
    privateKeyObj: privateKey,
  };
}

function privateKeyFromRawOrJwk(
  rawPublicKey: string,
  rawPrivateKey: string,
): { publicKey: string; privateKeyObj: KeyObject } {
  const pubBytes = unb64u(rawPublicKey.trim());
  const privBytes = unb64u(rawPrivateKey.trim());
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04 || privBytes.length !== 32) {
    throw new GatewayError('PUSH_NOT_CONFIGURED');
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: b64u(pubBytes.subarray(1, 33)),
    y: b64u(pubBytes.subarray(33, 65)),
    d: b64u(privBytes),
  };
  return {
    publicKey: b64u(pubBytes),
    privateKeyObj: createPrivateKey({ key: jwk, format: 'jwk' }),
  };
}

export function buildVapidAuthorizationHeader(
  audience: string,
  vapid: { subject: string; publicKey: string; privateKeyObj: KeyObject },
  nowMs = Date.now(),
): string {
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(nowMs / 1000) + 12 * 3600;
  const payload = b64u(Buffer.from(JSON.stringify({ aud: audience, exp, sub: vapid.subject })));
  const unsigned = `${header}.${payload}`;
  const signer = createSign('SHA256');
  signer.update(unsigned);
  signer.end();
  const sig = signer.sign({ key: vapid.privateKeyObj, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${vapid.publicKey}`;
}

export function encryptWebPushPayload(
  plaintext: string | Buffer,
  keys: { p256dh: string; auth: string },
): Buffer {
  const uaPublic = unb64u(keys.p256dh);
  const authSecret = unb64u(keys.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length !== 16) {
    throw new GatewayError('INVALID_INPUT');
  }
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  const salt = randomBytes(16);
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16),
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12),
  );

  const bodyBytes = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  const padded = Buffer.concat([bodyBytes, Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);
  return Buffer.concat([header, encrypted]);
}

export function vapidPublicKeyToKeyObject(publicKeyB64Url: string): KeyObject {
  const pubBytes = unb64u(publicKeyB64Url);
  return createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: b64u(pubBytes.subarray(1, 33)),
      y: b64u(pubBytes.subarray(33, 65)),
    },
    format: 'jwk',
  });
}

function endpointId(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex').slice(0, 24);
}

export type PushServiceOptions = {
  dataRoot: string;
  audit?: Audit;
  fetcher?: typeof fetch;
  now?: () => number;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject?: string;
  enabled?: boolean;
};

export class PushService {
  private readonly dataRoot: string;
  private readonly files: UserJsonFile<StoredPushData>;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly audit?: Audit;
  private readonly enabled: boolean;
  private readonly testHistory = new Map<string, number[]>();
  private vapidPromise?: Promise<{ publicKey: string; privateKeyObj: KeyObject; subject: string }>;
  private readonly envKeys?: { publicKey: string; privateKey: string; subject: string };

  constructor(options: PushServiceOptions) {
    this.dataRoot = resolve(options.dataRoot);
    this.files = new UserJsonFile<StoredPushData>(
      this.dataRoot,
      'push-subscriptions.json',
      (raw) => StoredPushSchema.parse(raw),
      () => ({ preferences: { ...DEFAULT_PUSH_PREFERENCES }, subscriptions: [] }),
    );
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? Date.now;
    this.audit = options.audit;
    this.enabled = options.enabled !== false;
    if (options.vapidPublicKey && options.vapidPrivateKey) {
      this.envKeys = {
        publicKey: options.vapidPublicKey,
        privateKey: options.vapidPrivateKey,
        subject: options.vapidSubject || 'mailto:noreply@step.cmu.ac.th',
      };
    } else {
      this.envKeys = undefined;
    }
    this.vapidSubjectDefault = options.vapidSubject || 'mailto:noreply@step.cmu.ac.th';
  }

  private readonly vapidSubjectDefault: string;

  private async loadOrCreateVapid(): Promise<{
    publicKey: string;
    privateKeyObj: KeyObject;
    subject: string;
  }> {
    if (this.envKeys) {
      return {
        ...privateKeyFromRawOrJwk(this.envKeys.publicKey, this.envKeys.privateKey),
        subject: this.envKeys.subject,
      };
    }
    const file = join(this.dataRoot, 'push-vapid.json');
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as StoredVapid;
      if (parsed?.publicKey && parsed?.privateJwk) {
        return {
          publicKey: parsed.publicKey,
          privateKeyObj: createPrivateKey({ key: parsed.privateJwk as any, format: 'jwk' }),
          subject: parsed.subject || this.vapidSubjectDefault,
        };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const generated = buildVapidKeys();
    const saved: StoredVapid = {
      publicKey: generated.publicKey,
      privateJwk: generated.privateJwk,
      subject: this.vapidSubjectDefault,
    };
    await mkdir(this.dataRoot, { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(saved), { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
    return { publicKey: generated.publicKey, privateKeyObj: generated.privateKeyObj, subject: saved.subject };
  }

  private vapid() {
    this.vapidPromise ??= this.loadOrCreateVapid();
    return this.vapidPromise;
  }

  private async loadUser(userId: string): Promise<StoredPushData> {
    parse(UserId, userId, 'INVALID_ID');
    const stored = await this.files.read(userId);
    return {
      preferences: { ...DEFAULT_PUSH_PREFERENCES, ...(stored?.preferences ?? {}) },
      subscriptions: Array.isArray(stored?.subscriptions) ? stored.subscriptions : [],
    };
  }

  async config(userId: string) {
    const data = await this.loadUser(userId);
    if (!this.enabled) {
      return {
        enabled: false,
        publicKey: null as string | null,
        preferences: data.preferences,
        deviceCount: data.subscriptions.length,
      };
    }
    const { publicKey } = await this.vapid();
    return {
      enabled: true,
      publicKey,
      preferences: data.preferences,
      deviceCount: data.subscriptions.length,
    };
  }

  async subscribe(userId: string, raw: unknown) {
    if (!this.enabled) throw new GatewayError('NOT_FOUND');
    const input = PushSubscribeInput.parse(raw);
    assertSafePushEndpoint(input.endpoint);
    // Validate EC P-256 uncompressed public key + 16-byte auth secret.
    const ua = unb64u(input.keys.p256dh);
    const auth = unb64u(input.keys.auth);
    if (ua.length !== 65 || ua[0] !== 0x04 || auth.length !== 16) {
      throw new GatewayError('INVALID_INPUT');
    }

    const id = endpointId(input.endpoint);
    const nowIso = new Date(this.now()).toISOString();
    return this.files.change(parse(UserId, userId, 'INVALID_ID'), (current) => {
      const filtered = current.subscriptions.filter((s) => s.id !== id);
      filtered.unshift({
        id,
        endpoint: input.endpoint,
        keys: input.keys,
        ...(input.label ? { label: input.label } : {}),
        createdAt: nowIso,
      });
      current.subscriptions = filtered.slice(0, MAX_DEVICES_PER_USER);
      this.audit?.({ actor: userId, action: 'push.subscribe', outcome: 'saved' });
      return { deviceCount: current.subscriptions.length, preferences: current.preferences };
    });
  }

  async updatePreferences(userId: string, raw: unknown) {
    const patch = PushPreferencesPatch.parse(raw);
    return this.files.change(parse(UserId, userId, 'INVALID_ID'), (current) => {
      current.preferences = { ...current.preferences, ...patch };
      this.audit?.({ actor: userId, action: 'push.preferences', outcome: 'saved' });
      return { preferences: current.preferences, deviceCount: current.subscriptions.length };
    });
  }

  async unsubscribe(userId: string, endpoint?: string) {
    return this.files.change(parse(UserId, userId, 'INVALID_ID'), (current) => {
      current.subscriptions = endpoint
        ? current.subscriptions.filter((s) => s.endpoint !== endpoint && s.id !== endpointId(endpoint))
        : [];
      this.audit?.({ actor: userId, action: 'push.unsubscribe', outcome: 'removed' });
      return { deviceCount: current.subscriptions.length, preferences: current.preferences };
    });
  }

  async sendTest(userId: string) {
    if (!this.enabled) throw new GatewayError('NOT_FOUND');
    const now = this.now();
    const cutoff = now - 3_600_000;
    const recent = (this.testHistory.get(userId) ?? []).filter((t) => t > cutoff);
    if (recent.length >= TEST_LIMIT_PER_HOUR) throw new GatewayError('PUSH_TEST_LIMIT');
    recent.push(now);
    this.testHistory.set(userId, recent);

    const data = await this.loadUser(userId);
    if (!data.subscriptions.length) throw new GatewayError('PUSH_SUBSCRIPTION_MISSING');
    const delivered = await this.notify(userId, 'test');
    return { sent: delivered.sent, removed: delivered.removed };
  }

  async notify(userId: string, category: PushCategory): Promise<{ sent: number; removed: number }> {
    if (!this.enabled) return { sent: 0, removed: 0 };
    try {
      const data = await this.loadUser(userId);
      if (!data.subscriptions.length) return { sent: 0, removed: 0 };
      if (category === 'run-complete' && !data.preferences.runComplete) return { sent: 0, removed: 0 };
      if (category === 'approval-needed' && !data.preferences.approvalNeeded) return { sent: 0, removed: 0 };
      if (category === 'proactive' && !data.preferences.proactive) return { sent: 0, removed: 0 };

      const vapid = await this.vapid();
      const payload = JSON.stringify(PUSH_MESSAGES[category]);
      const staleIds = new Set<string>();
      let sent = 0;

      const usedIds = new Set<string>();
      await Promise.all(
        data.subscriptions.map(async (sub) => {
          try {
            const url = assertSafePushEndpoint(sub.endpoint);
            const body = encryptWebPushPayload(payload, sub.keys);
            const authHeader = buildVapidAuthorizationHeader(url.origin, vapid, this.now());
            const response = await this.fetcher(sub.endpoint, {
              method: 'POST',
              headers: {
                Authorization: authHeader,
                'Content-Encoding': 'aes128gcm',
                'Content-Type': 'application/octet-stream',
                TTL: '3600',
                Urgency: category === 'approval-needed' ? 'high' : 'normal',
              },
              body: new Uint8Array(body),
              signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
            });
            if (response.status === 404 || response.status === 410) {
              staleIds.add(sub.id);
              return;
            }
            if (response.ok) {
              sent++;
              usedIds.add(sub.id);
            }
          } catch {
            /* Best-effort push delivery never interrupts runs or leaks subscription details. */
          }
        }),
      );

      if (staleIds.size > 0 || usedIds.size > 0) {
        const stampIso = new Date(this.now()).toISOString();
        await this.files.change(userId, (current) => {
          current.subscriptions = current.subscriptions
            .filter((s) => !staleIds.has(s.id))
            .map((s) => (usedIds.has(s.id) ? { ...s, lastUsedAt: stampIso } : s));
        });
      }
      if (sent > 0 || staleIds.size > 0) {
        this.audit?.({ actor: userId, action: `push.${category}`, outcome: sent > 0 ? 'sent' : 'pruned' });
      }
      return { sent, removed: staleIds.size };
    } catch {
      return { sent: 0, removed: 0 };
    }
  }
}
