// A person's own Google account in Cloud Workspace (Desktop's "บัญชีและบริการ" → Google), read-only. The person
// connects it from Settings; Google sends them back to the Gateway with a code, which the Gateway exchanges with the
// organization's OAuth client. The refresh token is kept encrypted in that person's own file, outside every
// Workspace, and never reaches a browser, a runtime or a prompt. Reads are Desktop's own operations
// (desktop/electron/google-operations.ts), limited to the read-only ones of the services the person granted.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { googleInvocation, type GoogleRequest } from '../../../harness/desktop/electron/google-operations.ts';
import type { Audit } from './audit.ts';
import { GatewayError } from './runs.ts';
import { UserJsonFile } from './user-json.ts';

const AUTH = 'https://www.googleapis.com/auth/';
/** What a person may let STeP read; nothing here can send, change or share anything at Google. */
export const CLOUD_GOOGLE_SERVICES = {
  'calendar-read': ['calendar.calendarlist.readonly', 'calendar.events.readonly'],
  'tasks-read': ['tasks.readonly'],
  'gmail-read': ['gmail.readonly'],
  'drive-read': ['drive.readonly'],
} as const;
export type CloudGoogleService = keyof typeof CLOUD_GOOGLE_SERVICES;
export const GoogleServices = z
  .array(z.enum(Object.keys(CLOUD_GOOGLE_SERVICES) as [CloudGoogleService, ...CloudGoogleService[]]))
  .min(1)
  .max(4);

/** Desktop's read operations, by the service that allows them. */
const READS: Record<string, CloudGoogleService> = {
  'calendar.list': 'calendar-read',
  'calendar.events': 'calendar-read',
  'tasks.lists': 'tasks-read',
  'tasks.list': 'tasks-read',
  'gmail.list': 'gmail-read',
  'gmail.get': 'gmail-read',
  'drive.list': 'drive-read',
  'docs.get': 'drive-read',
  'sheets.get': 'drive-read',
  'sheets.values.get': 'drive-read',
  'slides.get': 'drive-read',
};

export type GoogleStatus = 'none' | 'ready' | 'paused' | 'reauth_required';
export type GoogleState = { status: GoogleStatus; services: CloudGoogleService[]; email?: string };

const Stored = z.object({
  status: z.enum(['ready', 'paused', 'reauth_required']),
  email: z.string(),
  services: z.array(z.string()),
  connectedAt: z.string(),
  /** The refresh token, AES-256-GCM: base64 of iv (12) | tag (16) | ciphertext. */
  secret: z.string(),
});
type Stored = z.infer<typeof Stored>;

export type GoogleOptions = {
  dataRoot: string;
  clientId: string;
  clientSecret: string;
  /** The Gateway's /api/google/callback as the browser reaches it; registered on the OAuth client. */
  redirectUri: string;
  /** 32 bytes that encrypt refresh tokens at rest. */
  tokenKey: Buffer;
  audit: Audit;
  fetch?: typeof fetch;
  now?: () => number;
};

const PENDING_MS = 10 * 60_000;
const RESULT_LIMIT = 2_000_000;

export class GoogleService {
  private readonly file: UserJsonFile<Stored | null>;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  /** Connections waiting for Google's answer, by the digest of their state: lost on restart, which only asks again. */
  private readonly pending = new Map<
    string,
    { userId: string; email: string; verifier: string; services: CloudGoogleService[]; expires: number }
  >();
  private readonly tokens = new Map<string, { token: string; expires: number; connectedAt: string }>();

  constructor(private readonly options: GoogleOptions) {
    if (options.tokenKey.length !== 32) throw new Error('STEP_GOOGLE_TOKEN_KEY');
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.file = new UserJsonFile<Stored | null>(
      options.dataRoot,
      'google.json',
      (raw) => (raw === null ? null : Stored.parse(raw)),
      () => null,
    );
  }

  async state(userId: string): Promise<GoogleState> {
    const stored = await this.file.read(userId);
    return stored
      ? { status: stored.status, services: stored.services as CloudGoogleService[], email: stored.email }
      : { status: 'none', services: [] };
  }

  /** Google's consent page for this person, for the services they chose. */
  begin(userId: string, email: string, services: CloudGoogleService[]) {
    for (const [key, value] of this.pending) if (value.expires < this.now()) this.pending.delete(key);
    if (this.pending.size > 1_000) throw new GatewayError('GOOGLE_BUSY');
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    this.pending.set(digest(state), { userId, email, verifier, services, expires: this.now() + PENDING_MS });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: this.options.clientId,
      redirect_uri: this.options.redirectUri,
      response_type: 'code',
      scope: [
        'openid',
        'email',
        ...services.flatMap((s) => CLOUD_GOOGLE_SERVICES[s].map((x) => AUTH + x)),
      ].join(' '),
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent',
      login_hint: email,
      include_granted_scopes: 'false',
    }).toString();
    return { url: url.toString() };
  }

  /** Google's redirect back: the code becomes a stored grant, only for the account the person signed in with. */
  async callback(query: URLSearchParams): Promise<string> {
    const state = query.get('state') ?? '';
    const pending = this.pending.get(digest(state));
    if (!state || !pending || pending.expires < this.now()) throw new GatewayError('GOOGLE_LOGIN_FAILED');
    this.pending.delete(digest(state));
    const code = query.get('code');
    if (!code) {
      this.options.audit({ actor: pending.userId, action: 'google.connect', outcome: 'declined' });
      throw new GatewayError('GOOGLE_LOGIN_FAILED');
    }
    const response = await this.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        redirect_uri: this.options.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: pending.verifier,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const tokens = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok || typeof tokens.refresh_token !== 'string' || typeof tokens.access_token !== 'string')
      throw new GatewayError('GOOGLE_LOGIN_FAILED');
    // The ID token came straight from Google's token endpoint over TLS, so its claims need no signature check here.
    const claims = idClaims(tokens.id_token);
    if (
      claims?.aud !== this.options.clientId ||
      claims.email_verified !== true ||
      String(claims.email ?? '').toLowerCase() !== pending.email.toLowerCase()
    ) {
      await this.revoke(tokens.refresh_token);
      this.options.audit({
        actor: pending.userId,
        action: 'google.connect',
        outcome: 'refused',
        code: 'GOOGLE_ACCOUNT_MISMATCH',
      });
      throw new GatewayError('GOOGLE_ACCOUNT_MISMATCH');
    }
    const granted = String(tokens.scope ?? '').split(/\s+/);
    const services = pending.services.filter((s) =>
      CLOUD_GOOGLE_SERVICES[s].every((scope) => granted.includes(AUTH + scope)),
    );
    if (!services.length) {
      await this.revoke(tokens.refresh_token);
      throw new GatewayError('GOOGLE_SCOPE_MISSING');
    }
    const connectedAt = new Date(this.now()).toISOString();
    const previous = await this.file.read(pending.userId);
    await this.file.put(pending.userId, {
      status: 'ready',
      email: pending.email.toLowerCase(),
      services,
      connectedAt,
      secret: this.seal(pending.userId, tokens.refresh_token),
    });
    // Connecting again replaces the old grant; Google is told to forget it.
    if (previous) await this.revoke(this.open(pending.userId, previous.secret));
    this.tokens.set(pending.userId, {
      token: tokens.access_token,
      expires: this.now() + Math.max(0, Number(tokens.expires_in ?? 0) - 120) * 1000,
      connectedAt,
    });
    this.options.audit({ actor: pending.userId, action: 'google.connect', outcome: 'connected' });
    return pending.userId;
  }

  /** Pause and resume keep the grant; disconnect revokes it at Google and forgets it. */
  async control(userId: string, state: 'ready' | 'paused' | 'disconnect') {
    const stored = await this.file.read(userId);
    if (!stored) throw new GatewayError('GOOGLE_NOT_CONNECTED');
    if (state === 'disconnect') {
      this.tokens.delete(userId);
      await this.file.remove(userId);
      await this.revoke(this.open(userId, stored.secret));
    } else {
      if (stored.status === 'reauth_required') throw new GatewayError('GOOGLE_REAUTH_REQUIRED');
      await this.file.put(userId, { ...stored, status: state });
    }
    this.options.audit({ actor: userId, action: 'google.' + state, outcome: 'saved' });
    return this.state(userId);
  }

  /** When the current connection was made, so a remembered OK is tied to it. */
  async connection(userId: string) {
    const stored = await this.file.read(userId);
    return stored?.status === 'ready'
      ? { connectedAt: stored.connectedAt, services: stored.services, email: stored.email }
      : null;
  }

  /** One of Desktop's read operations on this person's account. */
  async read(userId: string, request: GoogleRequest): Promise<unknown> {
    const service = READS[request.operation];
    if (!service) throw new GatewayError('GOOGLE_OPERATION_UNSUPPORTED');
    let invocation;
    try {
      invocation = googleInvocation(request);
    } catch {
      throw new GatewayError('INVALID_GOOGLE_INPUT');
    }
    if (invocation.write || invocation.method !== 'GET')
      throw new GatewayError('GOOGLE_OPERATION_UNSUPPORTED');
    const stored = await this.file.read(userId);
    if (!stored) throw new GatewayError('GOOGLE_NOT_CONNECTED');
    if (stored.status === 'paused') throw new GatewayError('GOOGLE_PAUSED');
    if (stored.status === 'reauth_required') throw new GatewayError('GOOGLE_REAUTH_REQUIRED');
    if (!stored.services.includes(service)) throw new GatewayError('GOOGLE_SCOPE_MISSING');
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken(userId, stored);
      const response = await this.fetch(invocation.url, {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      if (response.status === 401 && attempt === 0) {
        this.tokens.delete(userId);
        continue;
      }
      if (!response.ok)
        throw new GatewayError(
          response.status === 401
            ? 'GOOGLE_REAUTH_REQUIRED'
            : response.status === 403
              ? 'GOOGLE_POLICY_BLOCKED'
              : response.status === 429
                ? 'GOOGLE_RATE_LIMIT'
                : 'GOOGLE_SERVICE_ERROR',
        );
      const text = await response.text();
      if (text.length > RESULT_LIMIT) throw new GatewayError('GOOGLE_RESULT_TOO_LARGE');
      try {
        return JSON.parse(text);
      } catch {
        throw new GatewayError('GOOGLE_SERVICE_ERROR');
      }
    }
  }

  private async accessToken(userId: string, stored: Stored) {
    const cached = this.tokens.get(userId);
    if (cached && cached.connectedAt === stored.connectedAt && cached.expires > this.now())
      return cached.token;
    const response = await this.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        refresh_token: this.open(userId, stored.secret),
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok || typeof body.access_token !== 'string') {
      // Revoked at Google, expired, or the person's password changed: they connect again.
      if (body.error === 'invalid_grant') {
        await this.file.put(userId, { ...stored, status: 'reauth_required' });
        throw new GatewayError('GOOGLE_REAUTH_REQUIRED');
      }
      throw new GatewayError('GOOGLE_SERVICE_ERROR');
    }
    const token = body.access_token;
    this.tokens.set(userId, {
      token,
      expires: this.now() + Math.max(0, Number(body.expires_in ?? 0) - 120) * 1000,
      connectedAt: stored.connectedAt,
    });
    return token;
  }

  private revoke(token: string) {
    return this.fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(10_000),
    }).then(
      () => {},
      () => {},
    );
  }

  private seal(userId: string, token: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.options.tokenKey, iv);
    cipher.setAAD(Buffer.from('step-google:' + userId));
    const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  private open(userId: string, secret: string) {
    const raw = Buffer.from(secret, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.options.tokenKey, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from('step-google:' + userId));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  }
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function idClaims(token: unknown): Record<string, unknown> | null {
  if (typeof token !== 'string') return null;
  try {
    return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}
