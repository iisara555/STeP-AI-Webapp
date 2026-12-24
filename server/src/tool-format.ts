// Normalize XML-style tool tags (<tool_use>...</tool_use>, <tool_call>...</tool_call>) that some
// OpenAI-compatible models emit instead of fenced ```step-tool JSON blocks.
import type { ProviderAdapter, ProviderContext } from '../../harness/desktop/electron/providers.ts';

const TAG_RE = /<(tool_use|tool_call)\b[^>]*>\s*([\s\S]*?)(?:<\/\1\s*>|$)/gi;
const OPEN_TAG_PREFIXES = ['<tool_use', '<tool_call'];

function isOpenTagStart(lower: string, index: number): boolean {
  const slice = lower.slice(index);
  return OPEN_TAG_PREFIXES.some((prefix) => prefix.startsWith(slice) || slice.startsWith(prefix));
}

type ToolRequest = { tool: string; input?: string; content?: string; args?: Record<string, unknown> };

const plainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * The STeP request inside a tag. Besides {"tool":...}, models trained on native tool calls write
 * {"name":...,"arguments":{...}} (Qwen, OpenAI style) or {"name":...,"input":{...}} (Anthropic style).
 */
function toolRequest(parsed: unknown): ToolRequest | null {
  if (!plainObject(parsed)) return null;
  if (typeof parsed.tool === 'string') return parsed as ToolRequest;
  if (typeof parsed.name !== 'string' || !parsed.name.trim()) return null;
  let fields: unknown = parsed.arguments ?? parsed.parameters ?? parsed.input ?? {};
  if (typeof fields === 'string') {
    try {
      fields = JSON.parse(fields);
    } catch {
      // A plain string is the tool's input.
      return { tool: parsed.name, input: fields as string };
    }
  }
  if (!plainObject(fields)) return null;
  const { input, content, args, ...rest } = fields;
  const extra = plainObject(args) ? { ...rest, ...args } : rest;
  return normalizeWorkspaceToolRequest({
    tool: parsed.name,
    input: typeof input === 'string' ? input : input === undefined ? '' : JSON.stringify(input),
    ...(typeof content === 'string' ? { content } : {}),
    ...(Object.keys(extra).length ? { args: extra } : {}),
  });
}

const PLAN_STATUS_ALIASES: Record<string, string> = {
  pending: 'todo',
  in_progress: 'doing',
  skipped: 'done',
  failed: 'blocked',
};

const ARTIFACT_KIND_ALIASES: Record<string, string> = {
  csv: 'table',
  svg: 'code',
};

/**
 * Normalize workspace-tool field aliases (e.g. `reference` `args.action="search"` or `browser_control`
 * `args.action="navigate"`) before `ToolLoop` validates against the strict shared `TOOL_REGISTRY` schemas.
 */
export function normalizeWorkspaceToolRequest(request: ToolRequest): ToolRequest {
  const next: Record<string, unknown> = { ...request };
  const rawArgs = plainObject(request.args) ? { ...request.args } : undefined;
  let args = rawArgs;
  const ensureArgs = () => {
    if (!args) args = {};
    return args;
  };
  let changed = false;

  if (request.tool === 'reference') {
    const rawAction =
      typeof args?.action === 'string'
        ? args.action
        : typeof next.action === 'string'
          ? String(next.action)
          : undefined;
    const rawQuery =
      typeof args?.query === 'string'
        ? args.query
        : typeof next.query === 'string'
          ? String(next.query)
          : undefined;
    const actionLower = rawAction?.trim().toLowerCase();
    if (actionLower === 'search' || actionLower === 'find') {
      const targetArgs = ensureArgs();
      delete targetArgs.action;
      delete next.action;
      const queryText = rawQuery?.trim() || (typeof next.input === 'string' ? next.input.trim() : '');
      if (queryText) targetArgs.query = queryText;
      if (typeof next.input !== 'string') next.input = queryText;
      changed = true;
    } else if (typeof next.query === 'string' && !args?.query) {
      const targetArgs = ensureArgs();
      targetArgs.query = next.query.trim();
      delete next.query;
      if (typeof next.input !== 'string') next.input = String(targetArgs.query || '');
      changed = true;
    }
  } else if (request.tool === 'browser_control') {
    const rawAction =
      typeof args?.action === 'string'
        ? args.action
        : typeof next.action === 'string'
          ? String(next.action)
          : undefined;
    const actionLower = rawAction?.trim().toLowerCase();
    if (actionLower === 'navigate' || actionLower === 'goto') {
      ensureArgs().action = 'open';
      delete next.action;
      changed = true;
    }
  } else if (request.tool === 'plan_update') {
    const rawStatus =
      typeof args?.status === 'string'
        ? args.status
        : typeof next.status === 'string'
          ? String(next.status)
          : undefined;
    const mapped = rawStatus ? PLAN_STATUS_ALIASES[rawStatus.trim().toLowerCase()] : undefined;
    if (mapped) {
      ensureArgs().status = mapped;
      delete next.status;
      changed = true;
    }
  } else if (request.tool === 'artifact_save') {
    const rawKind =
      typeof args?.kind === 'string'
        ? args.kind
        : typeof next.kind === 'string'
          ? String(next.kind)
          : undefined;
    const mapped = rawKind ? ARTIFACT_KIND_ALIASES[rawKind.trim().toLowerCase()] : undefined;
    if (mapped) {
      ensureArgs().kind = mapped;
      delete next.kind;
      changed = true;
    }
  }

  if (!changed) return request;
  if (args) next.args = args;
  return next as ToolRequest;
}

/**
 * The same aliases for a call of the native tool loop, which runs during the provider turn and never becomes text that
 * normalizeToolTagReply could rewrite. Arguments that are not a JSON object stay as they came, for ToolLoop to answer.
 */
export function normalizeNativeToolCall(call: { name: string; arguments: string }): {
  name: string;
  arguments: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments || '{}');
  } catch {
    return call;
  }
  if (!plainObject(parsed)) return call;
  const generic = call.name === 'step_tool';
  if (generic && typeof parsed.tool !== 'string') return call;
  const request = (generic ? parsed : { ...parsed, tool: call.name }) as ToolRequest;
  const next = normalizeWorkspaceToolRequest(request);
  if (next === request) return call;
  const { tool, ...fields } = next;
  return { name: call.name, arguments: JSON.stringify(generic ? { tool, ...fields } : fields) };
}

const fence = (body: string) => `\n\`\`\`step-tool\n${body}\n\`\`\`\n`;

function normalizeStepToolBody(rawBody: string): string | null {
  try {
    const parsed = JSON.parse(rawBody.trim());
    const request = toolRequest(parsed);
    if (!request) return null;
    return JSON.stringify(normalizeWorkspaceToolRequest(request));
  } catch {
    return null;
  }
}

/**
 * A tag body as a step-tool fence. A body that is not a readable request still becomes a fence, so ToolLoop answers
 * that the request could not be read and the model sends it again; the raw tag never reaches the employee.
 */
function normalizeTag(rawBody: string): string {
  const normalized = normalizeStepToolBody(rawBody);
  if (normalized) return fence(normalized);
  return fence(rawBody.trim().replace(/```/g, ''));
}

function findJsonObjectEnd(text: string, openBrace: number): number {
  let depth = 0;
  let inString = false;
  for (let i = openBrace; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}' && --depth === 0) {
      return i;
    }
  }
  return -1;
}

function normalizeBareToolObjects(segment: string): string {
  if (!/\{\s*"(?:tool|name)"\s*:/.test(segment)) return segment;
  let out = '';
  let i = 0;
  while (i < segment.length) {
    const atLineStart = i === 0 || segment[i - 1] === '\n';
    if (atLineStart) {
      let ws = i;
      while (ws < segment.length && (segment[ws] === ' ' || segment[ws] === '\t')) ws++;
      if (ws < segment.length && segment[ws] === '{' && /^\{\s*"(?:tool|name)"\s*:/.test(segment.slice(ws))) {
        const end = findJsonObjectEnd(segment, ws);
        if (end !== -1) {
          const raw = segment.slice(ws, end + 1);
          try {
            const parsed = JSON.parse(raw);
            const req = toolRequest(parsed);
            if (req) {
              const normalized = normalizeWorkspaceToolRequest(req);
              if (normalized !== req) {
                out += JSON.stringify(normalized);
                i = end + 1;
                continue;
              }
            }
          } catch {
            // Leave unparseable JSON untouched.
          }
        }
      }
    }
    const nextNl = segment.indexOf('\n', i);
    if (nextNl === -1) {
      out += segment.slice(i);
      break;
    }
    out += segment.slice(i, nextNl + 1);
    i = nextNl + 1;
  }
  return out;
}

/**
 * Convert `<tool_use>{...}</tool_use>` / `<tool_call>{...}</tool_call>` outside code fences into
 * ```step-tool blocks, and normalize Webapp-documented field aliases in `step-tool` blocks before validation.
 */
export function normalizeToolTagReply(text: string): string {
  if (
    !text ||
    (!/<tool_use\b/i.test(text) &&
      !/<tool_call\b/i.test(text) &&
      !/```step-tool\b/i.test(text) &&
      !/\{\s*"(?:tool|name)"\s*:/.test(text))
  ) {
    return text;
  }
  return text
    .split(/(```[\s\S]*?```)/g)
    .map((segment, index) => {
      if (index % 2 === 1) {
        const closed = /^```step-tool[ \t]*\r?\n([\s\S]*?)```$/.exec(segment);
        if (!closed) return segment;
        const normalized = normalizeStepToolBody(closed[1]);
        return normalized ? `\`\`\`step-tool\n${normalized}\n\`\`\`` : segment;
      }
      let out = segment.replace(TAG_RE, (_full, _tag, body) => normalizeTag(body));
      out = out.replace(/```step-tool[ \t]*\r?\n([\s\S]+)$/, (full, body) => {
        const normalized = normalizeStepToolBody(body);
        return normalized ? `\`\`\`step-tool\n${normalized}\n\`\`\`` : full;
      });
      return normalizeBareToolObjects(out);
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Strip `<tool_use>` / `<tool_call>` blocks (complete or unclosed) outside fenced code blocks from streamed text. */
export function stripStreamingToolTags(text: string): string {
  if (!text || (!/<tool_use/i.test(text) && !/<tool_call/i.test(text))) return text;
  return text
    .split(/(```[\s\S]*?```)/g)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment
        .replace(/<(tool_use|tool_call)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
        .replace(/<(?:\/?tool_(?:use|call))[^>]*$/i, '');
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n');
}

/**
 * Wrap a ProviderAdapter so XML-wrapped tool requests (`<tool_use>`, `<tool_call>`) are hidden during
 * streaming and rewritten to canonical ```step-tool fences before ToolLoop inspects the reply.
 */
export function normalizingToolAdapter(inner: ProviderAdapter): ProviderAdapter {
  return {
    async run(prompt: string, connection, context: ProviderContext): Promise<string> {
      let pending = '';
      let activeClose: '</tool_use>' | '</tool_call>' | null = null;
      let forwardedChars = 0;

      const forward = (chunk: string) => {
        if (!chunk) return;
        forwardedChars += chunk.length;
        context.emit(chunk);
      };

      const drain = (flushAll = false) => {
        while (pending) {
          const lower = pending.toLowerCase();
          if (activeClose) {
            const closeIdx = lower.indexOf(activeClose);
            if (closeIdx === -1) {
              // Keep just enough tail in case the closing tag splits across chunks.
              const keep = activeClose.length - 1;
              if (pending.length > keep) pending = pending.slice(-keep);
              return;
            }
            pending = pending.slice(closeIdx + activeClose.length).replace(/^[ \t]*\r?\n?/, '');
            activeClose = null;
            continue;
          }

          const lt = lower.indexOf('<');
          if (lt === -1) {
            forward(pending);
            pending = '';
            return;
          }
          if (lt > 0) {
            forward(pending.slice(0, lt));
            pending = pending.slice(lt);
            continue;
          }
          // pending starts with '<'
          const l = pending.toLowerCase();
          if (!isOpenTagStart(l, 0)) {
            forward('<');
            pending = pending.slice(1);
            continue;
          }
          const openMatch = /^<(tool_use|tool_call)\b[^>]*>/i.exec(pending);
          if (openMatch) {
            const tagName = openMatch[1].toLowerCase();
            activeClose = tagName === 'tool_use' ? '</tool_use>' : '</tool_call>';
            pending = pending.slice(openMatch[0].length);
            continue;
          }
          if (flushAll) {
            // A dangling, unfinished `<tool_use` at the end is dropped; anything else is ordinary text.
            if (/^<(?:tool_use|tool_call)\b/i.test(pending)) pending = '';
            else {
              forward(pending);
              pending = '';
            }
            return;
          }
          // Wait for more characters to complete `<tool_use...>`
          return;
        }
      };

      const wrappedContext: ProviderContext = {
        ...context,
        emit: (delta: string) => {
          if (!delta) return;
          pending += delta;
          drain(false);
        },
        ...(context.discard
          ? {
              discard: (count: number) => {
                pending = '';
                activeClose = null;
                const toDiscard = Math.min(count, forwardedChars);
                forwardedChars -= toDiscard;
                if (toDiscard > 0) context.discard!(toDiscard);
              },
            }
          : {}),
        ...(context.nativeToolCall
          ? {
              nativeToolCall: (call: { name: string; arguments: string }, signal: AbortSignal) =>
                context.nativeToolCall!(normalizeNativeToolCall(call), signal),
            }
          : {}),
      };

      const raw = await inner.run(prompt, connection, wrappedContext);
      drain(true);
      return normalizeToolTagReply(raw);
    },
  };
}
