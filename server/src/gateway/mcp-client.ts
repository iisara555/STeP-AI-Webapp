// A small MCP client for the Gateway (Streamable HTTP, JSON-RPC 2.0), enough to list and call one server's tools.
// Every request goes to exactly the configured address (no redirects, same origin and path), answers are capped in
// size and time, and the server gets no capabilities: it cannot ask for sampling, roots or elicitation. Built here
// rather than on the MCP SDK so the Gateway takes no new dependencies (docs/mcp-connectors.md).
import { GatewayError } from './runs.ts';

export const MCP_PROTOCOL_VERSION = '2025-11-25';
/** What one answer may be in bytes, as on Desktop (electron/mcp.ts). */
export const MCP_MAX_RESPONSE = 1_000_000;
/** Tools read from one server at most (Desktop's MCP_TOOL_LIMIT). */
export const MCP_MAX_TOOLS = 100;

export type McpToolInfo = {
  name: string;
  title?: string;
  description: string;
  inputSchema: unknown;
  readOnlyHint?: boolean;
};

export type McpCallResult = {
  content?: { type: string; text?: string; [key: string]: unknown }[];
  structuredContent?: unknown;
  isError?: boolean;
};

export type McpClientOptions = {
  url: string;
  /** Called before every request: the bearer token to send, or none. */
  token?: () => Promise<string | undefined>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
};

/** The answer was 401: the token is missing, expired or revoked (resource metadata from WWW-Authenticate). */
export class McpUnauthorized extends Error {
  constructor(readonly resourceMetadata?: string) {
    super('MCP_UNAUTHORIZED');
  }
}

type Message = {
  jsonrpc?: string;
  id?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
};

export class McpSession {
  private readonly endpoint: URL;
  private readonly fetch: typeof fetch;
  private sessionId: string | undefined;
  private protocol: string | undefined;
  private nextId = 1;

  constructor(private readonly options: McpClientOptions) {
    this.endpoint = new URL(options.url);
    this.fetch = options.fetch ?? fetch;
  }

  async initialize() {
    const result = (await this.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'step-cloud-workspace', version: '1.0.0' },
    })) as { protocolVersion?: unknown };
    this.protocol =
      typeof result?.protocolVersion === 'string' ? result.protocolVersion : MCP_PROTOCOL_VERSION;
    await this.notify('notifications/initialized');
  }

  async listTools(): Promise<McpToolInfo[]> {
    const tools: McpToolInfo[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = (await this.request('tools/list', cursor ? { cursor } : {})) as {
        tools?: unknown;
        nextCursor?: unknown;
      };
      if (!Array.isArray(page?.tools)) throw new GatewayError('MCP_UNAVAILABLE');
      for (const raw of page.tools as Record<string, unknown>[]) {
        if (tools.length >= MCP_MAX_TOOLS) throw new GatewayError('MCP_TOOL_LIMIT');
        if (!raw || typeof raw.name !== 'string' || !raw.name || raw.name.length > 120) continue;
        const annotations = (raw.annotations ?? {}) as Record<string, unknown>;
        const tool: McpToolInfo = {
          name: raw.name,
          ...(typeof raw.title === 'string' ? { title: raw.title.slice(0, 200) } : {}),
          description: typeof raw.description === 'string' ? raw.description.slice(0, 2000) : '',
          inputSchema: raw.inputSchema ?? { type: 'object' },
          ...(typeof annotations.readOnlyHint === 'boolean'
            ? { readOnlyHint: annotations.readOnlyHint }
            : {}),
        };
        if (JSON.stringify(tool).length > 20_000) throw new GatewayError('MCP_TOOL_LIMIT');
        tools.push(tool);
      }
      cursor = typeof page.nextCursor === 'string' && page.nextCursor ? page.nextCursor : undefined;
      if (cursor && seen.has(cursor)) throw new GatewayError('MCP_TOOL_LIMIT');
      if (cursor) seen.add(cursor);
    } while (cursor);
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    const result = (await this.request('tools/call', { name, arguments: args })) as McpCallResult;
    if (!result || typeof result !== 'object') throw new GatewayError('MCP_UNAVAILABLE');
    return result;
  }

  /** Ends the server's session when it gave one; a failure here changes nothing. */
  async close() {
    if (!this.sessionId) return;
    await this.fetch(this.endpoint, {
      method: 'DELETE',
      headers: await this.headers(false),
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    }).then(
      (response) => response.body?.cancel(),
      () => {},
    );
  }

  private async headers(json = true) {
    const token = await this.options.token?.();
    return {
      ...(json ? { 'content-type': 'application/json', accept: 'application/json, text/event-stream' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
      ...(this.protocol ? { 'mcp-protocol-version': this.protocol } : {}),
    };
  }

  private async notify(method: string) {
    const response = await this.post({ jsonrpc: '2.0', method });
    await response.body?.cancel();
  }

  private async request(method: string, params: Record<string, unknown>) {
    const id = this.nextId++;
    const response = await this.post({ jsonrpc: '2.0', id, method, params });
    const message = await readAnswer(response, id, this.options.signal);
    if (message.error) {
      // A server's own error text is untrusted and may carry anything: only its number is kept.
      throw new GatewayError(message.error.code === -32602 ? 'MCP_INVALID_ARGUMENTS' : 'MCP_TOOL_FAILED');
    }
    return message.result;
  }

  private async post(body: Record<string, unknown>) {
    const signals = [AbortSignal.timeout(this.options.timeoutMs ?? 30_000)];
    if (this.options.signal) signals.push(this.options.signal);
    let response: Response;
    try {
      response = await this.fetch(this.endpoint, {
        method: 'POST',
        headers: await this.headers(),
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.any(signals),
      });
    } catch (error) {
      if (this.options.signal?.aborted) throw new GatewayError('CANCELLED');
      if (error instanceof GatewayError) throw error;
      throw new GatewayError('MCP_UNAVAILABLE');
    }
    const target = response.url ? new URL(response.url) : this.endpoint;
    if (target.origin !== this.endpoint.origin || target.pathname !== this.endpoint.pathname) {
      await response.body?.cancel();
      throw new GatewayError('MCP_URL_INVALID');
    }
    if (response.status === 401) {
      await response.body?.cancel();
      throw new McpUnauthorized(resourceMetadataOf(response.headers.get('www-authenticate')));
    }
    if (response.status === 403) {
      await response.body?.cancel();
      throw new GatewayError('MCP_FORBIDDEN');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new GatewayError('MCP_UNAVAILABLE');
    }
    const session = response.headers.get('mcp-session-id');
    if (session && /^[\x21-\x7e]{1,200}$/.test(session)) this.sessionId = session;
    return response;
  }
}

/** The JSON-RPC answer with this id, from a JSON body or a text/event-stream of messages. */
async function readAnswer(response: Response, id: number, signal?: AbortSignal): Promise<Message> {
  const type = (response.headers.get('content-type') ?? '').toLowerCase();
  if (type.includes('text/event-stream')) {
    if (!response.body) throw new GatewayError('MCP_UNAVAILABLE');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let size = 0;
    let buffer = '';
    let data: string[] = [];
    try {
      for (;;) {
        if (signal?.aborted) throw new GatewayError('CANCELLED');
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MCP_MAX_RESPONSE) throw new GatewayError('MCP_OUTPUT_LIMIT');
        buffer += value;
        let end: number;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end).replace(/\r$/, '');
          buffer = buffer.slice(end + 1);
          if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
          else if (line === '' && data.length) {
            const found = matching(data.join('\n'), id);
            data = [];
            if (found) return found;
          }
        }
      }
      if (data.length) {
        const found = matching(data.join('\n'), id);
        if (found) return found;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    throw new GatewayError('MCP_UNAVAILABLE');
  }
  const text = await boundedText(response);
  const found = matching(text, id);
  if (!found) throw new GatewayError('MCP_UNAVAILABLE');
  return found;
}

function matching(text: string, id: number): Message | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  for (const message of (Array.isArray(parsed) ? parsed : [parsed]) as Message[])
    if (message && typeof message === 'object' && message.id === id) return message;
  return undefined;
}

/** A response body as text, refused once it passes the size cap. */
export async function boundedText(response: Response, limit = MCP_MAX_RESPONSE) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new GatewayError('MCP_OUTPUT_LIMIT');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

function resourceMetadataOf(header: string | null) {
  const match = /resource_metadata="([^"]{1,500})"/i.exec(header ?? '');
  return match?.[1];
}
