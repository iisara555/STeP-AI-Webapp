// What each AI request was for, worked out by the gateway from what it already sees, so the monthly report can show
// which kind of work uses AI most without any change to Desktop or the web runtimes. Only a kind, a yes/no for a tool
// step and the names of the host tools the answer asked for are kept: never prompt or answer text.

/** Kinds of work in the order the admin page lists them when counts tie. */
export const FEATURES = {
  chat: 'แชต',
  document: 'ร่างเอกสาร',
  file: 'อ่านรูป/ใบเสร็จ/PDF',
  image: 'สร้างรูป',
  speech: 'เสียงพูด',
  trial: 'ทดลองโมเดล',
  unknown: 'ก่อนเริ่มแยกประเภท',
} as const;
export type Feature = keyof typeof FEATURES;

export const featureName = (id: string) => FEATURES[id as Feature] ?? id;

/**
 * The kind of a chat request: a picture or PDF in it means reading a file (receipts, scans); the organization's
 * document model (step-long, which Desktop and the web use for official documents) means drafting; anything else is chat.
 */
export function chatFeature(askedModelId: string, hasAttachment: boolean): Feature {
  if (hasAttachment) return 'file';
  if (askedModelId === 'step-long') return 'document';
  return 'chat';
}

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) =>
      typeof (part as { text?: unknown })?.text === 'string' ? (part as { text: string }).text : '',
    )
    .join('\n');
};

/**
 * True when the request carries the results of host tools back to the AI: a native `tool` message, or the
 * `<tool_results>` block of the step-tool text protocol in the last user message.
 */
export function continuesTool(messages: unknown[]): boolean {
  const last = messages.at(-1) as { role?: unknown; content?: unknown } | undefined;
  if (!last) return false;
  if (last.role === 'tool') return true;
  if (last.role !== 'user') return false;
  const text = textOf(last.content);
  return text.includes('<tool_results>');
}

const TOOL_NAME = /^[a-z][a-z0-9_.-]{0,63}$/i;
const MAX_TOOLS = 8;
/** An answer longer than this is not scanned further for tool requests (they come first in a reply). */
const MAX_SCAN_CHARS = 256_000;
const MAX_ARGUMENT_CHARS = 64_000;

/**
 * Collects the names of the host tools an answer asks for, from the streamed or complete answer: step-tool fences
 * in the text (```step-tool {"tool":"web_search",...}```) and native function calls (the step_tool function's `tool`
 * field, or the function's own name). The text is held only until the answer ends.
 */
export class ToolNames {
  private text = '';
  private calls = new Map<number, { name: string; args: string }>();

  addText(delta: string) {
    if (this.text.length < MAX_SCAN_CHARS) this.text += delta.slice(0, MAX_SCAN_CHARS - this.text.length);
  }

  addToolCalls(toolCalls: unknown[]) {
    for (const [position, raw] of toolCalls.entries()) {
      const call = raw as { index?: unknown; function?: { name?: unknown; arguments?: unknown } };
      const index = typeof call?.index === 'number' ? call.index : position;
      const entry = this.calls.get(index) ?? { name: '', args: '' };
      if (typeof call?.function?.name === 'string') entry.name += call.function.name;
      if (typeof call?.function?.arguments === 'string' && entry.args.length < MAX_ARGUMENT_CHARS)
        entry.args += call.function.arguments.slice(0, MAX_ARGUMENT_CHARS - entry.args.length);
      this.calls.set(index, entry);
    }
  }

  /** A complete (non-streamed) answer message. */
  addMessage(message: unknown) {
    const m = message as { content?: unknown; tool_calls?: unknown };
    this.addText(textOf(m?.content));
    if (Array.isArray(m?.tool_calls)) this.addToolCalls(m.tool_calls);
  }

  names(): string[] {
    const found: string[] = [];
    for (const match of this.text.matchAll(/```step-tool[ \t]*\n([\s\S]*?)(?:```|$)/g)) {
      const name = /"tool"\s*:\s*"([^"\\]{1,64})"/.exec(match[1])?.[1];
      if (name) found.push(name);
    }
    for (const { name, args } of this.calls.values()) {
      if (name === 'step_tool') {
        const inner = /"tool"\s*:\s*"([^"\\]{1,64})"/.exec(args)?.[1];
        if (inner) found.push(inner);
      } else if (name) found.push(name);
    }
    return [...new Set(found.filter((n) => TOOL_NAME.test(n)))].slice(0, MAX_TOOLS);
  }
}
