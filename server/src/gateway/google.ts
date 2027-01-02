// A person's own Google account in Cloud Workspace (Desktop's "บัญชีและบริการ" → Google), read-only. The person
// connects it from Settings; Google sends them back to the Gateway with a code, which the Gateway exchanges with the
// organization's OAuth client. The refresh token is kept encrypted in that person's own file, outside every
// Workspace, and never reaches a browser, a runtime or a prompt. Reads are Desktop's own operations
// (desktop/electron/google-operations.ts), limited to the read-only ones of the services the person granted.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hasGoogleScope } from '../../../harness/desktop/src/google-services.ts';
import type { Audit } from './audit.ts';
import { GatewayError } from './runs.ts';
import { UserJsonFile } from './user-json.ts';
import {
  CLOUD_GOOGLE_SERVICES,
  GOOGLE_OPERATION_SERVICES,
  GOOGLE_READS,
  cloudGoogleInvocation,
  type CloudGoogleRequest,
  type CloudGoogleService,
} from '../google-reads.ts';
import { googleMailContent } from '../../../harness/desktop/electron/google-mail.ts';
import { CREATE_FORM, createForm, formAnswers, formsApiOff, type NewForm } from '../google-forms.ts';
import { googleScriptContentHash, mergeScriptContent, scriptApiOff, updateReceipt } from '../apps-script.ts';

const AUTH = 'https://www.googleapis.com/auth/';
export { CLOUD_GOOGLE_SERVICES, type CloudGoogleService };
export const GoogleServices = z
  .array(z.enum(Object.keys(CLOUD_GOOGLE_SERVICES) as [CloudGoogleService, ...CloudGoogleService[]]))
  .min(1)
  .max(10);
const READS = GOOGLE_READS;

export type GoogleStatus = 'none' | 'ready' | 'paused' | 'reauth_required';
export type GoogleState = { status: GoogleStatus; services: CloudGoogleService[]; email?: string };

const Stored = z.object({
  status: z.enum(['ready', 'paused', 'reauth_required']),
  email: z.string(),
  services: z.array(z.string()),
  connectedAt: z.string(),
  activeReadGeneration: z.string().optional(),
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
  /** Apps Script content updates in flight, by person and project, so two never merge over each other. */
  private readonly scriptWrites = new Map<string, Promise<void>>();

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
        ...new Set(services.flatMap((s) => CLOUD_GOOGLE_SERVICES[s].map((x) => AUTH + x))),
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
    const validIssuer =
      claims?.iss === undefined ||
      claims.iss === 'https://accounts.google.com' ||
      claims.iss === 'accounts.google.com';
    const validSub =
      claims?.sub === undefined ||
      !/^g[0-9]{1,40}$/.test(pending.userId) ||
      `g${String(claims.sub)}` === pending.userId;
    const validExp =
      claims?.exp === undefined ||
      (typeof claims.exp === 'number' && claims.exp * 1000 > this.now() - 60_000);
    if (
      !validIssuer ||
      !validSub ||
      !validExp ||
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
      CLOUD_GOOGLE_SERVICES[s].every((scope) => hasGoogleScope(granted, AUTH + scope)),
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
      activeReadGeneration: randomUUID(),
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
      await this.file.change(userId, (grant) => {
        if (!grant) throw new GatewayError('GOOGLE_NOT_CONNECTED');
        if (grant.status === 'reauth_required') throw new GatewayError('GOOGLE_REAUTH_REQUIRED');
        grant.status = state;
        if (state === 'paused') grant.activeReadGeneration = randomUUID();
      });
    }
    this.options.audit({ actor: userId, action: 'google.' + state, outcome: 'saved' });
    return this.state(userId);
  }

  /** Clears cached access tokens and pending OAuth flows for a revoked user without touching stored grants. */
  invalidate(userId: string): void {
    this.tokens.delete(userId);
    for (const [key, value] of this.pending) {
      if (value.userId === userId) this.pending.delete(key);
    }
  }

  /** When the current connection was made, so a remembered OK is tied to it. */
  async connection(userId: string) {
    const stored = await this.file.read(userId);
    return stored?.status === 'ready'
      ? {
          connectedAt: stored.connectedAt,
          activeReadGeneration: stored.activeReadGeneration ?? stored.connectedAt,
          services: stored.services as CloudGoogleService[],
          email: stored.email,
        }
      : null;
  }

  /** One of the supported Google read operations on this person's account. */
  async read(userId: string, request: CloudGoogleRequest, activeReadGeneration?: string): Promise<unknown> {
    const allowed = GOOGLE_OPERATION_SERVICES[request.operation];
    if (!allowed || !(request.operation in READS)) throw new GatewayError('GOOGLE_OPERATION_UNSUPPORTED');
    let invocation;
    try {
      invocation = cloudGoogleInvocation(request);
    } catch {
      throw new GatewayError('INVALID_GOOGLE_INPUT');
    }
    if (invocation.write || invocation.method !== 'GET')
      throw new GatewayError('GOOGLE_OPERATION_UNSUPPORTED');
    // The automated scan needs times and response status only. Request the description only in readMeeting.
    if (activeReadGeneration && request.operation === 'calendar.events') {
      const url = new URL(invocation.url);
      url.searchParams.set(
        'fields',
        'nextPageToken,items(id,status,summary,start,end,transparency,attendees(self,responseStatus))',
      );
      return this.authorizedRead(userId, request.operation, url.href, activeReadGeneration);
    }
    const data = await this.authorizedRead(userId, request.operation, invocation.url, activeReadGeneration);
    // As Desktop: the hash of the whole project, which a later content update must name (no blind overwrite).
    return request.operation === 'appscript.projects.getContent'
      ? { ...(data as object), contentHash: googleScriptContentHash(data) }
      : data;
  }

  /**
   * The manifest of one Apps Script version, so the deploy card can say who the web app opens to and which
   * permissions it runs with. Undefined when it cannot be read; the card then says so.
   */
  async scriptVersionManifest(userId: string, scriptId: unknown, versionNumber: unknown) {
    if (typeof scriptId !== 'string' || !Number.isSafeInteger(versionNumber)) return undefined;
    try {
      const content = (await this.read(userId, {
        operation: 'appscript.projects.getContent',
        params: { scriptId, versionNumber },
      })) as { files?: { name?: unknown; type?: unknown; source?: unknown }[] };
      const manifest = content.files?.find((f) => f.name === 'appsscript' && f.type === 'JSON');
      return typeof manifest?.source === 'string' ? manifest.source : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The answers to a form this person made here, for the register of their own invitation letter. They go to the
   * person's page only: never to the AI, a log or the Workspace.
   */
  async formAnswers(userId: string, link: string) {
    try {
      return await formAnswers(link, (url) => this.authorizedRead(userId, 'forms.responses.list', url));
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError(
        error instanceof Error && ['INVALID_INPUT', 'GOOGLE_FORM_NOT_FOUND'].includes(error.message)
          ? error.message
          : 'GOOGLE_SERVICE_ERROR',
      );
    }
  }

  /** Only the assistant may request an individual invitation. No new tool or general Google operation. */
  async readMeeting(userId: string, eventId: string, grant: string) {
    if (
      !grant ||
      eventId.length === 0 ||
      eventId.length > 1024 ||
      eventId === '.' ||
      eventId.includes('..') ||
      !/^[a-zA-Z0-9_.@:=+-]+$/.test(eventId)
    )
      throw new GatewayError('INVALID_INPUT');
    const url = new URL(
      'https://www.googleapis.com/calendar/v3/calendars/primary/events/' + encodeURIComponent(eventId),
    );
    url.searchParams.set(
      'fields',
      'id,status,summary,start,end,description,location,attendees(self,responseStatus)',
    );
    return this.authorizedRead(userId, 'calendar.events', url.href, grant);
  }

  /**
   * The person's own answer to an invitation on their primary calendar, from an assistant card. Only their own
   * attendee entry changes; everyone else's is sent back as Google gave it. Needs the Calendar write grant.
   */
  async respondToInvite(userId: string, eventId: string, response: 'accepted' | 'declined') {
    if (!/^[a-zA-Z0-9_]{1,1024}$/.test(eventId)) throw new GatewayError('INVALID_INPUT');
    const base =
      'https://www.googleapis.com/calendar/v3/calendars/primary/events/' + encodeURIComponent(eventId);
    const event = (await this.authorizedRead(
      userId,
      'calendar.updateEvent',
      base + '?fields=status,attendees',
    )) as {
      status?: unknown;
      attendees?: unknown;
    };
    const attendees = Array.isArray(event?.attendees) ? (event.attendees as Record<string, unknown>[]) : [];
    if (
      event?.status === 'cancelled' ||
      attendees.length > 500 ||
      attendees.filter((a) => a?.self === true).length !== 1
    )
      throw new GatewayError('INVALID_INPUT');
    const body = JSON.stringify({
      attendees: attendees.map((person) =>
        person.self === true ? { ...person, responseStatus: response } : person,
      ),
    });
    const stored = await this.file.read(userId);
    if (!stored) throw new GatewayError('GOOGLE_NOT_CONNECTED');
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken(userId, stored);
      const reply = await this.fetch(base + '?sendUpdates=all&fields=id', {
        method: 'PATCH',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      if (reply.status === 401 && attempt === 0) {
        this.tokens.delete(userId);
        continue;
      }
      if (!reply.ok) throw await googleFailure(reply);
      return { ok: true as const };
    }
  }

  private async authorizedRead(
    userId: string,
    operation: string,
    url: string,
    activeReadGeneration?: string,
  ): Promise<unknown> {
    const allowed = GOOGLE_OPERATION_SERVICES[operation];
    const stored = await this.file.read(userId);
    if (!stored) throw new GatewayError('GOOGLE_NOT_CONNECTED');
    if (activeReadGeneration && activeReadGeneration !== (stored.activeReadGeneration ?? stored.connectedAt))
      throw new GatewayError('GOOGLE_NOT_CONNECTED');
    if (stored.status === 'paused') throw new GatewayError('GOOGLE_PAUSED');
    if (stored.status === 'reauth_required') throw new GatewayError('GOOGLE_REAUTH_REQUIRED');
    if (!allowed.some((service) => stored.services.includes(service)))
      throw new GatewayError('GOOGLE_SCOPE_MISSING');
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken(userId, stored);
      const response = await this.fetch(url, {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      if (response.status === 401 && attempt === 0) {
        this.tokens.delete(userId);
        continue;
      }
      if (!response.ok) throw await googleFailure(response);
      const text = await response.text();
      if (text.length > RESULT_LIMIT) throw new GatewayError('GOOGLE_RESULT_TOO_LARGE');
      try {
        const data = JSON.parse(text);
        // As Desktop: a message is decoded to its text first; raw MIME and attachment data never go further.
        return operation === 'gmail.get' ? googleMailContent(data) : data;
      } catch {
        throw new GatewayError('GOOGLE_SERVICE_ERROR');
      }
    }
  }

  /** One of the supported Google write/edit operations on this person's account (confirmed per action in tool loop). */
  async write(userId: string, request: CloudGoogleRequest): Promise<unknown> {
    const allowed = GOOGLE_OPERATION_SERVICES[request.operation];
    if (!allowed || request.operation in READS) throw new GatewayError('GOOGLE_OPERATION_UNSUPPORTED');
    let invocation;
    try {
      invocation = cloudGoogleInvocation(request);
    } catch {
      throw new GatewayError('INVALID_GOOGLE_INPUT');
    }
    if (!invocation.write || invocation.method === 'GET')
      throw new GatewayError('GOOGLE_OPERATION_UNSUPPORTED');
    const stored = await this.file.read(userId);
    if (!stored) throw new GatewayError('GOOGLE_NOT_CONNECTED');
    if (stored.status === 'paused') throw new GatewayError('GOOGLE_PAUSED');
    if (stored.status === 'reauth_required') throw new GatewayError('GOOGLE_REAUTH_REQUIRED');
    if (!allowed.some((service) => stored.services.includes(service)))
      throw new GatewayError('GOOGLE_SCOPE_MISSING');
    if (request.operation === CREATE_FORM)
      return createForm(
        invocation.body as unknown as NewForm,
        stored.email.slice(stored.email.lastIndexOf('@') + 1),
        (url, body) => this.send(userId, stored, url, 'POST', JSON.stringify(body)),
      );
    const preflight = (
      invocation as { preflight?: { url: string; contentHash: string; deleteFiles: string[] } }
    ).preflight;
    if (preflight) {
      // An Apps Script content update (Desktop's rule): the project must still be what the AI read, Google replaces
      // every file, so the unchanged ones are carried over here. One update per project at a time.
      const key = JSON.stringify([userId, request.params?.scriptId]);
      const before = this.scriptWrites.get(key) ?? Promise.resolve();
      const run = before.then(async () => {
        const current = (await this.authorizedRead(
          userId,
          'appscript.projects.getContent',
          preflight.url,
        )) as { files?: unknown };
        let hash: string;
        try {
          hash = googleScriptContentHash(current);
        } catch {
          throw new GatewayError('GOOGLE_SERVICE_ERROR');
        }
        if (hash !== preflight.contentHash) throw new GatewayError('GOOGLE_SOURCE_CHANGED');
        let merged;
        try {
          merged = mergeScriptContent(
            current,
            (invocation.body as { files: { name: string; type: string; source: string }[] }).files,
            preflight.deleteFiles,
          );
        } catch {
          throw new GatewayError('INVALID_GOOGLE_INPUT');
        }
        await this.send(userId, stored, invocation.url, invocation.method, JSON.stringify(merged));
        return updateReceipt(String(request.params?.scriptId), request.body as never, merged);
      });
      const settled = run.then(
        () => {},
        () => {},
      );
      this.scriptWrites.set(key, settled);
      void settled.then(() => {
        if (this.scriptWrites.get(key) === settled) this.scriptWrites.delete(key);
      });
      return run;
    }
    const serializedBody =
      typeof invocation.payload === 'string'
        ? invocation.payload
        : invocation.body !== undefined
          ? JSON.stringify(invocation.body)
          : undefined;
    return this.send(
      userId,
      stored,
      invocation.url,
      invocation.method,
      serializedBody,
      invocation.contentType,
    );
  }

  /** One write request with the person's token, asked again once with a fresh token if Google says it expired. */
  private async send(
    userId: string,
    stored: Stored,
    url: string,
    method: string,
    serializedBody: string | undefined,
    givenType?: string,
  ): Promise<unknown> {
    const invocation = { url, method };
    const contentType = givenType || (serializedBody !== undefined ? 'application/json' : undefined);
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken(userId, stored);
      const response = await this.fetch(invocation.url, {
        method: invocation.method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(contentType ? { 'content-type': contentType } : {}),
        },
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      if (response.status === 401 && attempt === 0) {
        this.tokens.delete(userId);
        continue;
      }
      if (!response.ok) throw await googleFailure(response);
      if (response.status === 204) return { ok: true };
      const text = await response.text();
      if (text.length > RESULT_LIMIT) throw new GatewayError('GOOGLE_RESULT_TOO_LARGE');
      if (!text.trim()) return { ok: true };
      try {
        return JSON.parse(text);
      } catch {
        return { ok: true };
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

/** Google's refusal as a Gateway code. Only Apps Script's and Forms' own 403 is read, to tell "API not turned on" apart. */
async function googleFailure(response: Response) {
  if (response.status === 401) return new GatewayError('GOOGLE_REAUTH_REQUIRED');
  if (response.status === 403) {
    if (/^https:\/\/(script|forms)\.googleapis\.com\/|^$/.test(response.url)) {
      const text = await response.text().catch(() => '');
      if (scriptApiOff(403, text.slice(0, 20_000))) return new GatewayError('GOOGLE_SCRIPT_API_OFF');
      if (formsApiOff(text.slice(0, 20_000))) return new GatewayError('GOOGLE_FORMS_API_OFF');
    }
    return new GatewayError('GOOGLE_POLICY_BLOCKED');
  }
  if (response.status === 429) return new GatewayError('GOOGLE_RATE_LIMIT');
  return new GatewayError('GOOGLE_SERVICE_ERROR');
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
