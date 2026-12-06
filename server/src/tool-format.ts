// Normalize XML-style tool tags (<tool_use>...</tool_use>, <tool_call>...</tool_call>) that some
// OpenAI-compatible models emit instead of fenced ```step-tool JSON blocks.
import type { ProviderAdapter, ProviderContext } from '../../harness/desktop/electron/providers.ts';

const TAG_RE = /<(tool_use|tool_call)\b[^>]*>\s*([\s\S]*?)(?:<\/\1\s*>|$)/gi;
const OPEN_TAG_PREFIXES = ['<tool_use', '<tool_call'];

function isOpenTagStart(lower: string, index: number): boolean {
  const slice = lower.slice(index);
  return OPEN_TAG_PREFIXES.some((prefix) => prefix.startsWith(slice) || slice.startsWith(prefix));
}

function tryNormalizeTag(rawBody: string): string | null {
  const trimmed = rawBody.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof (parsed as { tool?: unknown }).tool !== 'string') return null;
    return `\n\`\`\`step-tool\n${JSON.stringify(parsed)}\n\`\`\`\n`;
  } catch {
    return null;
  }
}

/** Convert `<tool_use>{...}</tool_use>` and `<tool_call>{...}</tool_call>` outside code fences into ```step-tool blocks. */
export function normalizeToolTagReply(text: string): string {
  if (!text || (!/<tool_use\b/i.test(text) && !/<tool_call\b/i.test(text))) return text;
  return text
    .split(/(```[\s\S]*?```)/g)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment.replace(TAG_RE, (full, _tag, body) => tryNormalizeTag(body) ?? full);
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
            // Do not leak a dangling <tool_use... at EOF; flush only short harmless `<t` if <9 chars? No, hold tool_use.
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
      };

      const raw = await inner.run(prompt, connection, wrappedContext);
      drain(true);
      return normalizeToolTagReply(raw);
    },
  };
}
