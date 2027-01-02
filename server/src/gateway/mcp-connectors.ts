// Apps outside Google for the AI on the web (docs/mcp-connectors.md): the administrator lists remote MCP servers in a
// file outside the repository (STEP_MCP_CONNECTORS), each person connects their own account from Settings (OAuth 2.1
// with PKCE, as the MCP authorization spec asks) or the server uses one organization token, and the AI reaches them
// with Desktop's own tool names, mcp_search and mcp_call. Tokens stay here, encrypted in the person's own file; no
// runtime, browser or prompt sees one. Every call is tied to the person's active run in that conversation, checked by
// the privacy gate, and asked of the employee on a card unless the administrator marked that tool as a read.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import type { Audit } from './audit.ts';
import {
  executeJournaledAction,
  type ExternalActionJournal,
  type ExternalActionState,
} from './external-action-journal.ts';
import {
  boundedText,
  McpSession,
  McpUnauthorized,
  type McpCallResult,
  type McpToolInfo,
} from './mcp-client.ts';
import { GatewayError } from './runs.ts';
import { UserJsonFile } from './user-json.ts';

const Id = z.string().regex(/^[a-z][a-z0-9-]{1,30}$/);
const ToolName = z.string().min(1).max(120);
const ConnectorConfig = z.strictObject({
  id: Id,
  label: z.string().trim().min(1).max(60),
  /** One line for the AI and Settings: what this app holds (e.g. "บันทึกประชุมและฐานข้อมูลโครงการของทีม"). */
  description: z.string().trim().max(300).optional(),
  /** The app's logo for Settings: an image file (.png .svg .webp .jpg .ico, at most 64 KB), absolute or beside this file. */
  icon: z.string().trim().min(1).max(500).optional(),
  url: z.string().url(),
  auth: z.discriminatedUnion('type', [
    /** Everyone uses one organization token (an MCP token from the app's admin page), named by an env variable. */
    z.strictObject({ type: z.literal('token'), tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/) }),
    /** Each person signs in to the app. Without clientId the Gateway registers itself (RFC 7591) where allowed. */
    z.strictObject({
      type: z.literal('oauth'),
      clientId: z.string().min(1).max(300).optional(),
      clientSecretEnv: z
        .string()
        .regex(/^[A-Z][A-Z0-9_]{2,63}$/)
        .optional(),
      scopes: z.array(z.string().min(1).max(200)).max(60).optional(),
      /** Endpoints to use instead of discovery, for apps whose metadata is incomplete. */
      authorizationUrl: z.string().url().optional(),
      tokenUrl: z.string().url().optional(),
    }),
  ]),
  /** Only these tools are offered (all of the server's when unset): the way to keep an app read-only. */
  allowTools: z.array(ToolName).max(100).optional(),
  /** Tools the administrator knows only read: they run without a card. A server's own readOnlyHint is not trusted. */
  readTools: z.array(ToolName).max(100).optional(),
});
export type ConnectorConfig = z.infer<typeof ConnectorConfig> & {
  /** The logo read from `icon` at start, as a data: URL for Settings. */
  iconData?: string;
};
const ConnectorsFile = z.strictObject({ connectors: z.array(ConnectorConfig).max(20) });

/** What the runtime is told about an app, and what Settings lists. */
export type ConnectorInfo = { id: string; label: string; description?: string; shared: boolean };
export type ConnectorStatus = 'org' | 'none' | 'ready' | 'reauth_required';
export type ConnectorState = ConnectorInfo & { status: ConnectorStatus; connectedAt?: string; icon?: string };

const ICON_MAX = 64 * 1024;
const ICON_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};
/** Whether the bytes are the kind of image the name says: a renamed file of another kind is refused. */
function iconMatches(type: string, bytes: Buffer) {
  const starts = (...b: number[]) => b.every((v, i) => bytes[i] === v);
  if (type === 'image/png') return starts(0x89, 0x50, 0x4e, 0x47);
  if (type === 'image/jpeg') return starts(0xff, 0xd8, 0xff);
  if (type === 'image/webp')
    return (
      bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
      bytes.subarray(8, 12).toString('latin1') === 'WEBP'
    );
  if (type === 'image/x-icon') return starts(0, 0, 1, 0);
  // Shown only through <img>, where an SVG runs no script; still, one that carries any is refused.
  const text = bytes.toString('utf8');
  return (
    /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(text) &&
    !/<script|\son[a-z]+\s*=|javascript:/i.test(text)
  );
}

/** The administrator's logo file as a data: URL; a missing or wrong file stops the Gateway with the reason. */
function readIcon(icon: string, configPath: string, id: string) {
  const file = isAbsolute(icon) ? icon : resolve(dirname(configPath), icon);
  const type = ICON_TYPES[extname(file).toLowerCase()];
  if (!type) throw new Error(`${id}: icon ต้องเป็นไฟล์ .png .svg .webp .jpg หรือ .ico`);
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    throw new Error(`${id}: อ่าน icon ไม่ได้: ${(error as Error).message}`);
  }
  if (bytes.length === 0 || bytes.length > ICON_MAX) throw new Error(`${id}: icon ต้องไม่เกิน 64 KB`);
  if (!iconMatches(type, bytes)) throw new Error(`${id}: icon ไม่ใช่รูป ${extname(file)} ที่ถูกต้อง`);
  return `data:${type};base64,${bytes.toString('base64')}`;
}

/** Reads and checks the administrator's file; an unreadable or wrong file stops the Gateway with the reason. */
export function loadConnectorConfig(path: string, env: NodeJS.ProcessEnv = process.env) {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`STEP_MCP_CONNECTORS อ่านไม่ได้: ${(error as Error).message}`);
  }
  const parsed = ConnectorsFile.safeParse(raw);
  if (!parsed.success)
    throw new Error(`STEP_MCP_CONNECTORS ไม่ถูกต้อง: ${parsed.error.issues[0]?.path.join('.') ?? ''}`);
  const ids = new Set<string>();
  for (const connector of parsed.data.connectors) {
    if (ids.has(connector.id)) throw new Error(`STEP_MCP_CONNECTORS มี id ซ้ำ: ${connector.id}`);
    ids.add(connector.id);
    checkServerUrl(connector.url, connector.id);
    if (connector.auth.type === 'token' && !env[connector.auth.tokenEnv])
      throw new Error(`${connector.id}: ไม่มีค่า ${connector.auth.tokenEnv}`);
    if (
      connector.auth.type === 'oauth' &&
      connector.auth.clientSecretEnv &&
      !env[connector.auth.clientSecretEnv]
    )
      throw new Error(`${connector.id}: ไม่มีค่า ${connector.auth.clientSecretEnv}`);
    if (connector.auth.type === 'oauth')
      for (const url of [connector.auth.authorizationUrl, connector.auth.tokenUrl])
        if (url) checkServerUrl(url, connector.id);
  }
  return parsed.data.connectors.map((c): ConnectorConfig =>
    c.icon ? { ...c, iconData: readIcon(c.icon, path, c.id) } : c,
  );
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** https only; plain http only to this machine (the organization's own MCP server on 127.0.0.1). */
function checkServerUrl(value: string, id: string) {
  const url = new URL(value);
  if (url.username || url.password || url.hash) throw new Error(`${id}: URL ต้องไม่มีชื่อผู้ใช้ รหัส หรือ #`);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname)))
    throw new Error(`${id}: URL ต้องเป็น https (http ได้เฉพาะ 127.0.0.1)`);
}

/** Private, loopback and link-local addresses: an endpoint an app's metadata names must not point there. */
export function privateAddress(address: string) {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const v6 = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (v6.startsWith('::ffff:')) return privateAddress(v6.slice(7));
  return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6);
}

const Tokens = z.object({ access: z.string(), refresh: z.string().optional(), expiresAt: z.number() });
type Tokens = z.infer<typeof Tokens>;
const Connection = z.object({
  status: z.enum(['ready', 'reauth_required']),
  connectedAt: z.string(),
  /** Which registered client and token endpoint these tokens belong to. */
  client: z.string(),
  /** AES-256-GCM of the token JSON: base64 of iv (12) | tag (16) | ciphertext, bound to the person and the app. */
  secret: z.string(),
});
type Connection = z.infer<typeof Connection>;
const Stored = z.record(z.string(), Connection);
type Stored = z.infer<typeof Stored>;

type AuthServer = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  revocationEndpoint?: string;
  scopes?: string[];
};
type Client = { key: string; clientId: string; clientSecret?: string; server: AuthServer };
const RegisteredClient = z.object({
  clientId: z.string(),
  secret: z.string().optional(),
  server: z.object({
    issuer: z.string(),
    authorizationEndpoint: z.string(),
    tokenEndpoint: z.string(),
    registrationEndpoint: z.string().optional(),
    revocationEndpoint: z.string().optional(),
    scopes: z.array(z.string()).optional(),
  }),
});

export type McpHostParams = {
  sessionId: string;
  action: 'list' | 'search' | 'call';
  server?: string;
  query?: string;
  name?: string;
  arguments?: Record<string, unknown>;
};

export type McpConnectorsOptions = {
  connectors: ConnectorConfig[];
  dataRoot: string;
  /** The Gateway's /api/connectors/callback as the browser reaches it. */
  redirectUri: string;
  /** 32 bytes that encrypt tokens at rest; required when any app signs in per person. */
  tokenKey?: Buffer;
  audit: Audit;
  /** The organization's privacy gate on what the AI sends out. */
  privacy: (text: string) => { action: string; redactedText?: string };
  /** The conversation's active run that someone is there to approve for (never scheduled). */
  activeRun: (ownerId: string, workspaceId: string, sessionId: string) => string | undefined;
  confirm: (
    ownerId: string,
    workspaceId: string,
    sessionId: string,
    runId: string,
    input: { question: string; options: string[]; approveValue: string; digest: string },
  ) => Promise<boolean>;
  journal?: ExternalActionJournal;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => number;
  /** Test seam: lets a test MCP server on 127.0.0.1 also serve the sign-in endpoints. */
  allowLoopbackEndpoints?: boolean;
};

const PENDING_MS = 10 * 60_000;
const DISCOVERY_MS = 5 * 60_000;
const ARGS_MAX = 30_000;
const TEXT_MAX = 60_000;
const APPROVE = 'อนุญาตครั้งนี้';
const REPEAT = 'ทำซ้ำอีกครั้ง';
/** Codes raised before anything reached the app, so the same call may be tried again once fixed. */
const NOT_APPLIED = new Set([
  'MCP_NOT_CONNECTED',
  'MCP_REAUTH_REQUIRED',
  'MCP_UNAUTHORIZED',
  'MCP_FORBIDDEN',
  'MCP_URL_INVALID',
  'MCP_INVALID_ARGUMENTS',
]);

/** What the AI is told (and passes on to the employee) when a call to an app is held back. */
export const MCP_NOTES: Record<string, string> = {
  EXTERNAL_ACTION_REVIEW_REQUIRED:
    'ระบบไม่แน่ใจว่าคำสั่งนี้ทำในแอปนั้นสำเร็จหรือไม่ จึงไม่ส่งซ้ำเอง ให้ผู้ใช้ตรวจในแอปก่อน ถ้ายังไม่เกิดผลและต้องการทำอีกครั้ง ให้สั่งใหม่ ระบบจะถามยืนยันการทำซ้ำ',
  EXTERNAL_ACTION_IN_PROGRESS: 'คำสั่งเดียวกันนี้กำลังทำอยู่ รอผลก่อน ไม่ต้องสั่งซ้ำ',
  MCP_NOT_CONNECTED:
    'ผู้ใช้ยังไม่ได้เชื่อมบัญชีแอปนี้ บอกให้ไปที่ การตั้งค่า → แอปอื่น แล้วกดเชื่อมต่อ จากนั้นถามใหม่',
  MCP_REAUTH_REQUIRED:
    'การเชื่อมต่อแอปนี้หมดอายุ บอกให้ผู้ใช้ไปที่ การตั้งค่า → แอปอื่น แล้วกดเชื่อมต่ออีกครั้ง',
  MCP_CALL_CANCELLED: 'ผู้ใช้ไม่อนุญาตคำสั่งนี้ อย่าส่งซ้ำ ถามผู้ใช้ว่าจะทำอย่างไรต่อ',
};

export class McpConnectors {
  private readonly byId: Map<string, ConnectorConfig>;
  private readonly file: UserJsonFile<Stored>;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly pending = new Map<
    string,
    { userId: string; connector: string; verifier: string; client: string; expires: number }
  >();
  private readonly access = new Map<string, { token: string; expires: number }>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly discovery = new Map<string, { at: number; tools: McpToolInfo[] }>();
  private clients: Map<string, Client> | undefined;

  constructor(private readonly options: McpConnectorsOptions) {
    this.byId = new Map(options.connectors.map((c) => [c.id, c]));
    if (options.connectors.some((c) => c.auth.type === 'oauth') && options.tokenKey?.length !== 32)
      throw new Error('STEP_MCP_TOKEN_KEY');
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.env = options.env ?? process.env;
    this.file = new UserJsonFile<Stored>(
      options.dataRoot,
      'mcp-connections.json',
      (raw) => Stored.parse(raw),
      () => ({}),
    );
  }

  /** The apps, for the runtime's instructions: names only, never whether a person is connected. */
  list(): ConnectorInfo[] {
    return this.options.connectors.map((c) => ({
      id: c.id,
      label: c.label,
      ...(c.description ? { description: c.description } : {}),
      shared: c.auth.type === 'token',
    }));
  }

  /** Settings' list: the runtime's names plus each app's logo, which only the page needs. */
  async state(userId: string): Promise<ConnectorState[]> {
    const stored = await this.file.read(userId);
    return this.list().map((app) => {
      const icon = this.byId.get(app.id)?.iconData;
      const info = icon ? { ...app, icon } : app;
      if (info.shared) return { ...info, status: 'org' as const };
      const connection = stored[info.id];
      return connection
        ? { ...info, status: connection.status, connectedAt: connection.connectedAt }
        : { ...info, status: 'none' as const };
    });
  }

  /** The app's sign-in page for this person. */
  async begin(userId: string, id: string) {
    const connector = this.connector(id);
    if (connector.auth.type !== 'oauth') throw new GatewayError('MCP_SHARED_CONNECTOR');
    for (const [key, value] of this.pending) if (value.expires < this.now()) this.pending.delete(key);
    if (this.pending.size > 1_000) throw new GatewayError('MCP_BUSY');
    const client = await this.client(connector);
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    this.pending.set(digest(state), {
      userId,
      connector: id,
      verifier,
      client: client.key,
      expires: this.now() + PENDING_MS,
    });
    const url = new URL(client.server.authorizationEndpoint);
    const scopes = connector.auth.scopes ?? client.server.scopes;
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', client.clientId);
    url.searchParams.set('redirect_uri', this.options.redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('resource', resourceOf(connector.url));
    if (scopes?.length) url.searchParams.set('scope', scopes.join(' '));
    this.options.audit({ actor: userId, action: 'mcp.connect', outcome: 'started', code: idCode(id) });
    return { url: url.toString() };
  }

  /** The app's redirect back: the code becomes this person's stored tokens. Returns the app's id. */
  async callback(query: URLSearchParams): Promise<string> {
    const state = query.get('state') ?? '';
    const pending = this.pending.get(digest(state));
    if (!state || !pending || pending.expires < this.now()) throw new GatewayError('MCP_LOGIN_FAILED');
    this.pending.delete(digest(state));
    const code = query.get('code');
    if (!code) {
      this.options.audit({
        actor: pending.userId,
        action: 'mcp.connect',
        outcome: 'declined',
        code: idCode(pending.connector),
      });
      throw new GatewayError('MCP_LOGIN_FAILED');
    }
    const connector = this.connector(pending.connector);
    const client = await this.client(connector);
    if (client.key !== pending.client) throw new GatewayError('MCP_LOGIN_FAILED');
    const tokens = await this.token(client, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.options.redirectUri,
      code_verifier: pending.verifier,
      resource: resourceOf(connector.url),
    });
    const previous = (await this.file.read(pending.userId))[connector.id];
    await this.file.change(pending.userId, (stored) => {
      stored[connector.id] = {
        status: 'ready',
        connectedAt: new Date(this.now()).toISOString(),
        client: client.key,
        secret: this.seal(pending.userId, connector.id, tokens),
      };
    });
    this.access.set(accessKey(pending.userId, connector.id), {
      token: tokens.access,
      expires: tokens.expiresAt,
    });
    this.discovery.delete(accessKey(pending.userId, connector.id));
    // Connecting again replaces the old grant; the app is told to forget it where it can be.
    if (previous) await this.revoke(pending.userId, connector, previous);
    this.options.audit({
      actor: pending.userId,
      action: 'mcp.connect',
      outcome: 'connected',
      code: idCode(connector.id),
    });
    return connector.id;
  }

  async disconnect(userId: string, id: string) {
    const connector = this.connector(id);
    const previous = (await this.file.read(userId))[id];
    if (!previous) throw new GatewayError('MCP_NOT_CONNECTED');
    await this.file.change(userId, (stored) => {
      delete stored[id];
    });
    this.access.delete(accessKey(userId, id));
    this.discovery.delete(accessKey(userId, id));
    await this.revoke(userId, connector, previous);
    this.options.audit({ actor: userId, action: 'mcp.disconnect', outcome: 'saved', code: idCode(id) });
    return this.state(userId);
  }

  /** A revoked person: cached tokens and sign-ins in progress go; stored grants stay until they reconnect or leave. */
  invalidate(userId: string) {
    for (const key of [...this.access.keys(), ...this.discovery.keys()])
      if (key.startsWith(userId + '\0')) {
        this.access.delete(key);
        this.discovery.delete(key);
      }
    for (const [key, value] of this.pending) if (value.userId === userId) this.pending.delete(key);
  }

  /** Host call `mcp` from a runtime: list the apps, search one app's tools, or call one tool. */
  async host(ownerId: string, workspaceId: string, raw: unknown) {
    const params = HostParams.safeParse(raw);
    if (!params.success) throw new GatewayError('INVALID_INPUT');
    const { sessionId, action } = params.data;
    const runId = this.options.activeRun(ownerId, workspaceId, sessionId);
    if (!runId) throw new GatewayError('MCP_NOT_ALLOWED');
    if (action === 'list') {
      const apps = await this.state(ownerId);
      return {
        apps: apps.map((app) => ({
          server: app.id,
          label: app.label,
          ...(app.description ? { description: app.description } : {}),
          connected: app.status === 'org' || app.status === 'ready',
          ...(app.status === 'reauth_required' ? { reconnect: true } : {}),
        })),
      };
    }
    const connector = this.connector(params.data.server ?? '');
    try {
      if (action === 'search') {
        const tools = await this.tools(ownerId, connector);
        const words = (params.data.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
        const matched = tools.filter(
          (t) =>
            !words.length ||
            words.every((w) => `${t.name} ${t.title ?? ''} ${t.description}`.toLowerCase().includes(w)),
        );
        this.options.audit({
          actor: ownerId,
          action: 'mcp.search',
          workspaceId,
          runId,
          outcome: 'read',
          code: idCode(connector.id),
        });
        return {
          server: connector.id,
          total: tools.length,
          hasMore: matched.length > 12,
          tools: matched.slice(0, 12).map((t) => ({
            name: t.name,
            ...(t.title ? { title: t.title } : {}),
            description: t.description,
            inputSchema: t.inputSchema,
            askFirst: !connector.readTools?.includes(t.name),
          })),
          provenance: 'external-untrusted',
        };
      }
      return await this.call(ownerId, workspaceId, sessionId, runId, connector, params.data);
    } catch (error) {
      const code =
        error instanceof GatewayError ? error.code : error instanceof McpUnauthorized ? error.message : '';
      if (MCP_NOTES[code]) return { server: connector.id, done: false, code, note: MCP_NOTES[code] };
      this.options.audit({
        actor: ownerId,
        action: `mcp.${action}`,
        workspaceId,
        runId,
        outcome: 'failed',
        code: code || 'MCP_UNAVAILABLE',
      });
      throw error instanceof GatewayError ? error : new GatewayError('MCP_UNAVAILABLE');
    }
  }

  private async call(
    ownerId: string,
    workspaceId: string,
    sessionId: string,
    runId: string,
    connector: ConnectorConfig,
    params: McpHostParams,
  ) {
    const name = params.name ?? '';
    const args = params.arguments ?? {};
    const text = JSON.stringify(canonical(args));
    if (!name || text.length > ARGS_MAX) throw new GatewayError('INVALID_INPUT');
    const review = this.options.privacy(text);
    if (review.action === 'block-external') throw new GatewayError('PRIVACY_REVIEW_REQUIRED');
    const tool = (await this.tools(ownerId, connector)).find((t) => t.name === name);
    if (!tool) throw new GatewayError('MCP_TOOL_NOT_FOUND');
    const callDigest = digest(JSON.stringify([connector.id, name, canonical(args)]));
    // A read the administrator vouched for, with nothing the privacy gate would mask, runs without a card.
    const trusted =
      Boolean(connector.readTools?.includes(name)) &&
      review.action === 'pass' &&
      review.redactedText === text;
    const key = { ownerId, workspaceId, sessionId, runId, digest: callDigest };
    let prior: ExternalActionState | undefined;
    if (!trusted) {
      prior = this.options.journal?.externalActionState(key);
      if (prior === 'pending') throw new GatewayError('EXTERNAL_ACTION_IN_PROGRESS');
      const approveValue = prior ? REPEAT : APPROVE;
      const approved = await this.options.confirm(ownerId, workspaceId, sessionId, runId, {
        question: confirmation(connector, tool, args, text, prior),
        options: [approveValue, 'ยกเลิก'],
        approveValue,
        digest: callDigest,
      });
      if (!approved) {
        this.options.audit({
          actor: ownerId,
          action: 'mcp.call',
          workspaceId,
          runId,
          outcome: 'cancelled',
          code: idCode(connector.id),
        });
        throw new GatewayError('MCP_CALL_CANCELLED');
      }
      if (this.options.activeRun(ownerId, workspaceId, sessionId) !== runId)
        throw new GatewayError('MCP_NOT_ALLOWED');
    }
    const run = () => this.session(ownerId, connector, (session) => session.callTool(name, args));
    const result =
      !trusted && this.options.journal
        ? await executeJournaledAction(
            this.options.journal,
            key,
            run,
            (error) =>
              (error instanceof GatewayError && NOT_APPLIED.has(error.code)) ||
              error instanceof McpUnauthorized,
            Boolean(prior),
          ).catch((error) => {
            throw error instanceof GatewayError || error instanceof McpUnauthorized
              ? error
              : new GatewayError(String((error as Error).message || 'MCP_UNAVAILABLE'));
          })
        : await run();
    this.options.audit({
      actor: ownerId,
      action: 'mcp.call',
      workspaceId,
      runId,
      outcome: result.isError ? 'tool_error' : 'done',
      code: idCode(connector.id),
    });
    return { server: connector.id, tool: name, ...shapeResult(result), provenance: 'external-untrusted' };
  }

  /** The server's tools as this person sees them, narrowed to the administrator's list; kept five minutes. */
  private async tools(userId: string, connector: ConnectorConfig) {
    const key = accessKey(userId, connector.id);
    const cached = this.discovery.get(key);
    if (cached && this.now() - cached.at < DISCOVERY_MS) return cached.tools;
    const listed = await this.session(userId, connector, (session) => session.listTools());
    const tools = connector.allowTools
      ? listed.filter((t) => connector.allowTools!.includes(t.name))
      : listed;
    this.discovery.set(key, { at: this.now(), tools });
    return tools;
  }

  /** One short MCP session with this person's token; a 401 refreshes once and tries again. */
  private async session<T>(
    userId: string,
    connector: ConnectorConfig,
    work: (session: McpSession) => Promise<T>,
  ) {
    for (let attempt = 0; ; attempt++) {
      // One token per session: a retry after 401 refreshes once, not on each of the session's requests.
      let token: Promise<string | undefined> | undefined;
      const session = new McpSession({
        url: connector.url,
        fetch: this.fetch,
        token: () => (token ??= this.bearer(userId, connector, attempt > 0)),
      });
      try {
        await session.initialize();
        return await work(session);
      } catch (error) {
        if (error instanceof McpUnauthorized && connector.auth.type === 'oauth' && attempt === 0) {
          this.access.delete(accessKey(userId, connector.id));
          continue;
        }
        if (error instanceof McpUnauthorized) {
          if (connector.auth.type === 'oauth') await this.markReauth(userId, connector.id);
          throw new GatewayError(
            connector.auth.type === 'oauth' ? 'MCP_REAUTH_REQUIRED' : 'MCP_UNAUTHORIZED',
          );
        }
        throw error;
      } finally {
        await session.close();
      }
    }
  }

  private async bearer(userId: string, connector: ConnectorConfig, forceRefresh: boolean) {
    if (connector.auth.type === 'token') return this.env[connector.auth.tokenEnv];
    const key = accessKey(userId, connector.id);
    const cached = this.access.get(key);
    if (!forceRefresh && cached && cached.expires > this.now()) return cached.token;
    return this.locked(key, async () => {
      const again = this.access.get(key);
      if (!forceRefresh && again && again.expires > this.now()) return again.token;
      const stored = (await this.file.read(userId))[connector.id];
      if (!stored) throw new GatewayError('MCP_NOT_CONNECTED');
      if (stored.status !== 'ready') throw new GatewayError('MCP_REAUTH_REQUIRED');
      const tokens = this.open(userId, connector.id, stored.secret);
      if (!forceRefresh && tokens.expiresAt > this.now()) {
        this.access.set(key, { token: tokens.access, expires: tokens.expiresAt });
        return tokens.access;
      }
      if (!tokens.refresh) {
        await this.markReauth(userId, connector.id);
        throw new GatewayError('MCP_REAUTH_REQUIRED');
      }
      const client = await this.client(connector);
      if (client.key !== stored.client) {
        await this.markReauth(userId, connector.id);
        throw new GatewayError('MCP_REAUTH_REQUIRED');
      }
      let fresh: Tokens;
      try {
        fresh = await this.token(client, {
          grant_type: 'refresh_token',
          refresh_token: tokens.refresh,
          resource: resourceOf(connector.url),
        });
      } catch (error) {
        // invalid_grant is final: retrying a rotated-out refresh token can revoke the whole grant.
        if (error instanceof GatewayError && error.code === 'MCP_REAUTH_REQUIRED')
          await this.markReauth(userId, connector.id);
        throw error;
      }
      // The new refresh token replaces the old one at once (rotation); some servers keep the old one.
      const next = { ...fresh, refresh: fresh.refresh ?? tokens.refresh };
      await this.file.change(userId, (all) => {
        const current = all[connector.id];
        if (current) current.secret = this.seal(userId, connector.id, next);
      });
      this.access.set(key, { token: next.access, expires: next.expiresAt });
      return next.access;
    });
  }

  private async markReauth(userId: string, id: string) {
    this.access.delete(accessKey(userId, id));
    await this.file.change(userId, (stored) => {
      if (stored[id]) stored[id].status = 'reauth_required';
    });
    this.options.audit({ actor: userId, action: 'mcp.token', outcome: 'reauth_required', code: idCode(id) });
  }

  private async token(client: Client, form: Record<string, string>): Promise<Tokens> {
    const body = new URLSearchParams({ ...form, client_id: client.clientId });
    if (client.clientSecret) body.set('client_secret', client.clientSecret);
    await this.checkEndpoint(client.server.tokenEndpoint);
    let response: Response;
    try {
      response = await this.fetch(client.server.tokenEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new GatewayError('MCP_UNAVAILABLE');
    }
    let answer: Record<string, unknown> = {};
    try {
      answer = JSON.parse(await boundedText(response, 200_000));
    } catch {}
    // Slack's user tokens come under authed_user; others at the top.
    const user = (answer.authed_user ?? {}) as Record<string, unknown>;
    const access = typeof answer.access_token === 'string' ? answer.access_token : user.access_token;
    if (answer.error === 'invalid_grant' || (response.status === 400 && form.grant_type === 'refresh_token'))
      throw new GatewayError('MCP_REAUTH_REQUIRED');
    if (!response.ok || answer.ok === false || typeof access !== 'string' || !access)
      throw new GatewayError('MCP_LOGIN_FAILED');
    const refresh = typeof answer.refresh_token === 'string' ? answer.refresh_token : user.refresh_token;
    const expiresIn = Number(answer.expires_in ?? user.expires_in ?? 3600);
    return {
      access,
      ...(typeof refresh === 'string' && refresh ? { refresh } : {}),
      expiresAt: this.now() + Math.max(60, (Number.isFinite(expiresIn) ? expiresIn : 3600) - 120) * 1000,
    };
  }

  private async revoke(userId: string, connector: ConnectorConfig, connection: Connection) {
    try {
      const client = await this.client(connector);
      const endpoint = client.server.revocationEndpoint;
      if (!endpoint || client.key !== connection.client) return;
      const tokens = this.open(userId, connector.id, connection.secret);
      await this.checkEndpoint(endpoint);
      const response = await this.fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          token: tokens.refresh ?? tokens.access,
          client_id: client.clientId,
          ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      await response.body?.cancel();
    } catch {}
  }

  /** The OAuth client for this app: from the administrator, or registered once and kept in mcp-clients.json. */
  private async client(connector: ConnectorConfig): Promise<Client> {
    if (connector.auth.type !== 'oauth') throw new GatewayError('MCP_SHARED_CONNECTOR');
    const auth = connector.auth;
    // A registration is only good for the redirect address it named, so the key carries it.
    const key = auth.clientId
      ? `${connector.id}|${auth.clientId}`
      : `${connector.id}|dcr|${digest(this.options.redirectUri).slice(0, 16)}`;
    const known = (await this.loadClients()).get(key);
    if (known) return known;
    return this.locked(`client\0${key}`, async () => {
      const again = (await this.loadClients()).get(key);
      if (again) return again;
      const server = await this.discover(connector);
      let client: Client;
      if (auth.clientId) {
        const secret = auth.clientSecretEnv ? this.env[auth.clientSecretEnv] : undefined;
        client = { key, clientId: auth.clientId, ...(secret ? { clientSecret: secret } : {}), server };
        // An administrator's own client comes from the config at each start; only kept in memory.
        (await this.loadClients()).set(key, client);
        return client;
      }
      if (!server.registrationEndpoint) throw new GatewayError('MCP_CLIENT_REQUIRED');
      await this.checkEndpoint(server.registrationEndpoint);
      let response: Response;
      try {
        response = await this.fetch(server.registrationEndpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            client_name: 'STeP Cloud Workspace',
            redirect_uris: [this.options.redirectUri],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
            ...(auth.scopes?.length ? { scope: auth.scopes.join(' ') } : {}),
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        throw new GatewayError('MCP_UNAVAILABLE');
      }
      let answer: Record<string, unknown> = {};
      try {
        answer = JSON.parse(await boundedText(response, 100_000));
      } catch {}
      if (!response.ok || typeof answer.client_id !== 'string' || !answer.client_id)
        throw new GatewayError('MCP_CLIENT_REQUIRED');
      client = {
        key,
        clientId: answer.client_id,
        ...(typeof answer.client_secret === 'string' ? { clientSecret: answer.client_secret } : {}),
        server,
      };
      await this.saveClient(client);
      return client;
    });
  }

  /** The app's authorization server: protected-resource metadata first, then the server's own well-known paths. */
  private async discover(connector: ConnectorConfig): Promise<AuthServer> {
    const auth = connector.auth;
    if (auth.type !== 'oauth') throw new GatewayError('MCP_SHARED_CONNECTOR');
    const resource = new URL(connector.url);
    const path = resource.pathname === '/' ? '' : resource.pathname.replace(/\/$/, '');
    const prm =
      (await this.metadata(`${resource.origin}/.well-known/oauth-protected-resource${path}`)) ??
      (path ? await this.metadata(`${resource.origin}/.well-known/oauth-protected-resource`) : undefined);
    const issuer =
      (Array.isArray(prm?.authorization_servers) && typeof prm.authorization_servers[0] === 'string'
        ? prm.authorization_servers[0]
        : undefined) ?? resource.origin;
    const base = new URL(issuer);
    const issuerPath = base.pathname === '/' ? '' : base.pathname.replace(/\/$/, '');
    const as =
      (await this.metadata(`${base.origin}/.well-known/oauth-authorization-server${issuerPath}`)) ??
      (await this.metadata(`${base.origin}/.well-known/openid-configuration${issuerPath}`)) ??
      (issuerPath
        ? await this.metadata(`${base.origin}${issuerPath}/.well-known/openid-configuration`)
        : undefined);
    const authorizationEndpoint =
      auth.authorizationUrl ??
      (typeof as?.authorization_endpoint === 'string' ? as.authorization_endpoint : undefined);
    const tokenEndpoint =
      auth.tokenUrl ?? (typeof as?.token_endpoint === 'string' ? as.token_endpoint : undefined);
    if (!authorizationEndpoint || !tokenEndpoint) throw new GatewayError('MCP_AUTH_DISCOVERY_FAILED');
    const methods = as?.code_challenge_methods_supported;
    if (Array.isArray(methods) && !methods.includes('S256'))
      throw new GatewayError('MCP_AUTH_DISCOVERY_FAILED');
    const scopes = Array.isArray(prm?.scopes_supported)
      ? (prm.scopes_supported as unknown[]).filter((s): s is string => typeof s === 'string').slice(0, 60)
      : undefined;
    const url = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
    const server: AuthServer = {
      issuer,
      authorizationEndpoint,
      tokenEndpoint,
      ...(url(as?.registration_endpoint) ? { registrationEndpoint: url(as?.registration_endpoint) } : {}),
      ...(url(as?.revocation_endpoint) ? { revocationEndpoint: url(as?.revocation_endpoint) } : {}),
      ...(scopes?.length ? { scopes } : {}),
    };
    // The sign-in page opens in the person's browser: https only, like every endpoint the Gateway itself calls.
    for (const endpoint of [server.authorizationEndpoint, server.tokenEndpoint])
      if (!this.endpointShape(endpoint)) throw new GatewayError('MCP_AUTH_DISCOVERY_FAILED');
    return server;
  }

  private async metadata(url: string): Promise<Record<string, unknown> | undefined> {
    try {
      await this.checkEndpoint(url);
      const response = await this.fetch(url, {
        headers: { accept: 'application/json', 'mcp-protocol-version': '2025-11-25' },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return undefined;
      }
      const value = JSON.parse(await boundedText(response, 100_000));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  private endpointShape(value: string) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return false;
    }
    if (url.username || url.password) return false;
    if (url.protocol === 'https:') return true;
    return Boolean(
      this.options.allowLoopbackEndpoints && url.protocol === 'http:' && LOOPBACK.has(url.hostname),
    );
  }

  /** An endpoint the Gateway fetches because an app's metadata named it: https, and not inside the organization. */
  private async checkEndpoint(value: string) {
    if (!this.endpointShape(value)) throw new GatewayError('MCP_URL_INVALID');
    const host = new URL(value).hostname.replace(/^\[|\]$/g, '');
    if (this.options.allowLoopbackEndpoints && LOOPBACK.has(new URL(value).hostname)) return;
    const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
    if (!addresses.length || addresses.some((a) => privateAddress(a.address)))
      throw new GatewayError('MCP_URL_INVALID');
  }

  private clientsPath() {
    return join(this.options.dataRoot, 'mcp-clients.json');
  }

  private async loadClients() {
    if (this.clients) return this.clients;
    const clients = new Map<string, Client>();
    try {
      const raw = JSON.parse(await readFile(this.clientsPath(), 'utf8')) as Record<string, unknown>;
      for (const [key, value] of Object.entries(raw)) {
        const parsed = RegisteredClient.safeParse(value);
        if (!parsed.success) continue;
        clients.set(key, {
          key,
          clientId: parsed.data.clientId,
          ...(parsed.data.secret ? { clientSecret: this.openText(`client:${key}`, parsed.data.secret) } : {}),
          server: parsed.data.server,
        });
      }
    } catch {}
    this.clients = clients;
    return clients;
  }

  private async saveClient(client: Client) {
    const clients = await this.loadClients();
    clients.set(client.key, client);
    const out: Record<string, unknown> = {};
    for (const [key, value] of clients) {
      if (!value.key.includes('|dcr|')) continue;
      out[key] = {
        clientId: value.clientId,
        ...(value.clientSecret ? { secret: this.sealText(`client:${key}`, value.clientSecret) } : {}),
        server: value.server,
      };
    }
    const file = this.clientsPath();
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(out), { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }

  private connector(id: string) {
    const connector = this.byId.get(id);
    if (!connector) throw new GatewayError('MCP_SERVER_NOT_ALLOWED');
    return connector;
  }

  private locked<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.locks.set(key, next);
    next
      .finally(() => {
        if (this.locks.get(key) === next) this.locks.delete(key);
      })
      .catch(() => {});
    return next;
  }

  private seal(userId: string, id: string, tokens: Tokens) {
    return this.sealText(`step-mcp:${userId}:${id}`, JSON.stringify(tokens));
  }

  private open(userId: string, id: string, secret: string): Tokens {
    try {
      return Tokens.parse(JSON.parse(this.openText(`step-mcp:${userId}:${id}`, secret)));
    } catch {
      throw new GatewayError('MCP_REAUTH_REQUIRED');
    }
  }

  private sealText(aad: string, text: string) {
    const key = this.options.tokenKey;
    if (!key) throw new GatewayError('MCP_NOT_CONFIGURED');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(aad));
    const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  private openText(aad: string, secret: string) {
    const key = this.options.tokenKey;
    if (!key) throw new GatewayError('MCP_NOT_CONFIGURED');
    const raw = Buffer.from(secret, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  }
}

const HostParams = z.strictObject({
  sessionId: z.string().min(1).max(200),
  action: z.enum(['list', 'search', 'call']),
  server: Id.optional(),
  query: z.string().max(500).optional(),
  name: ToolName.optional(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const DESTINATION_KEY =
  /^(to|cc|bcc|recipients?|destinations?|channels?|channel_?id|target|url|uri|emails?|address(es)?|chat_?id|room_?id|thread_?(id|ts)|parent(_?id)?|page_?id|database_?id|user_?ids?)$/i;
/** Where a call goes: every argument (at any depth) whose name says it is a recipient, channel, page or address. */
function destinations(value: unknown, path = '', depth = 0, found: [string, unknown][] = []) {
  if (depth > 5 || !value || typeof value !== 'object') return found;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const at = Array.isArray(value) ? `${path}[${key}]` : path ? `${path}.${key}` : key;
    if (!Array.isArray(value) && DESTINATION_KEY.test(key) && (item === null || typeof item !== 'object'))
      found.push([at, item]);
    else if (
      !Array.isArray(value) &&
      DESTINATION_KEY.test(key) &&
      Array.isArray(item) &&
      item.every((v) => typeof v !== 'object')
    )
      found.push([at, item]);
    else destinations(item, at, depth + 1, found);
  }
  return found;
}

/** The card the employee answers before the AI's call goes out: which app, which tool, and exactly what is sent. */
function confirmation(
  connector: ConnectorConfig,
  tool: McpToolInfo,
  args: Record<string, unknown>,
  text: string,
  prior: ExternalActionState | undefined,
) {
  // Review the same complete arguments as the call digest. The destination may follow a long body or sit inside an
  // object (Notion `parent.page_id`, a mail `message.to`), so it is shown on its own line first.
  const destination = destinations(args);
  const lines = [
    ...(prior === 'confirmed'
      ? ['คำสั่งเดียวกันนี้ทำสำเร็จไปแล้วในแชตนี้ ถ้าทำอีกครั้งจะได้ผลซ้ำ']
      : prior === 'uncertain'
        ? ['คำสั่งเดียวกันนี้เคยส่งแล้วแต่ระบบไม่แน่ใจผล ตรวจในแอปก่อนว่ายังไม่เกิดผล']
        : []),
    `ให้ AI ใช้ ${connector.label}: ${(tool.title || tool.name).slice(0, 120)}`,
    ...(destination.length
      ? [`ปลายทาง: ${destination.map(([path, value]) => `${path} = ${JSON.stringify(value)}`).join(', ')}`]
      : []),
    `ข้อมูลที่จะส่ง: ${text}`,
    'คำอธิบายเครื่องมือมาจากแอปนั้นเอง ไม่ใช่การรับรองของ STeP',
  ];
  return lines.join('\n');
}

/** The tool's answer for the AI: its text, its structured part when small, and how many other parts were left out. */
export function shapeResult(result: McpCallResult) {
  const parts = Array.isArray(result.content) ? result.content : [];
  let text = parts
    .filter((p) => p?.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('\n\n');
  const truncated = text.length > TEXT_MAX;
  if (truncated) text = text.slice(0, TEXT_MAX);
  const omitted = parts.filter((p) => p?.type !== 'text').length;
  const structured =
    result.structuredContent !== undefined && JSON.stringify(result.structuredContent).length <= TEXT_MAX
      ? { structured: result.structuredContent }
      : {};
  return {
    isError: result.isError === true,
    text,
    ...structured,
    ...(truncated ? { truncated: true } : {}),
    ...(omitted ? { omittedParts: omitted } : {}),
  };
}

/** Same value with object keys in order, so the same call always has the same digest. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  return value;
}

/** RFC 8707 resource: the server's address without query or fragment. */
function resourceOf(value: string) {
  const url = new URL(value);
  url.hash = '';
  url.search = '';
  return url.toString();
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const accessKey = (userId: string, id: string) => `${userId}\0${id}`;
/** The audit log keeps the app's id in its code field (upper case, as codes are). */
const idCode = (id: string) => 'APP_' + id.toUpperCase().replace(/-/g, '_');
