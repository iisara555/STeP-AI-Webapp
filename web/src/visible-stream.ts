/** Find the matching closing brace `}` of a JSON object at `openBrace`, skipping string literals. */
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

const BARE_TOOL_START_RE =
  /^\{\s*(?:"tool"\s*:|"name"\s*:\s*"[^"]+"\s*,\s*"(?:arguments|parameters|input)"\s*:)/;
const PARTIAL_BARE_TOOL_TAIL_RE =
  /(?:^|\n)[ \t]*\{(?:\s*"(?:t(?:o(?:o(?:l)?)?)?|n(?:a(?:m(?:e)?)?)?)?(?:"\s*(?::\s*)?)?)?$/;

/** Remove bare tool-call JSON objects (complete or streaming) outside fenced code blocks. */
function stripBareToolObjects(segment: string): string {
  let out = '';
  let i = 0;
  while (i < segment.length) {
    const atLineStart = i === 0 || segment[i - 1] === '\n';
    if (atLineStart) {
      let ws = i;
      while (ws < segment.length && (segment[ws] === ' ' || segment[ws] === '\t')) ws++;
      if (ws < segment.length && segment[ws] === '{' && BARE_TOOL_START_RE.test(segment.slice(ws))) {
        const end = findJsonObjectEnd(segment, ws);
        if (end === -1) break;
        i = end + 1;
        while (i < segment.length && (segment[i] === ' ' || segment[i] === '\t' || segment[i] === '\r')) i++;
        if (i < segment.length && segment[i] === '\n') i++;
        continue;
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
  return out.replace(PARTIAL_BARE_TOOL_TAIL_RE, '');
}

// A model that calls tools as functions sometimes types a tool's result back into its answer ("[tool_result]{...}",
// <tool_result>…</tool_result>, or the bare {"ok":…} envelope). That is never words for the employee.
const ECHO_MARK_RE = /\[(?:tool_results?|tool_outputs?|function_results?)\][ \t]*/gi;
const ECHO_TAG_RE = /<(tool_results?|function_results?)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const RESULT_ENVELOPE_RE = /^\{\s*"ok"\s*:\s*(?:true|false)\s*,\s*"(?:result|error|code)"\s*:/;
const PARTIAL_ECHO_TAIL_RE =
  /(?:\[(?:t(?:o(?:o(?:l(?:_[a-z]*\]?)?)?)?)?)?|<(?:t(?:o(?:o(?:l(?:_[a-z]*)?)?)?)?)?)$/i;

/** Drop an echoed tool result (marker + JSON object, a result tag, or a bare result envelope) outside code fences. */
function stripEchoedResults(segment: string): string {
  let out = segment.replace(ECHO_TAG_RE, '');
  for (let at = out.search(ECHO_MARK_RE); at !== -1; at = out.search(ECHO_MARK_RE)) {
    const mark = out.slice(at).match(ECHO_MARK_RE)![0];
    let end = at + mark.length;
    if (out[end] === '{') {
      const close = findJsonObjectEnd(out, end);
      if (close === -1) return out.slice(0, at);
      end = close + 1;
    }
    while (end < out.length && /[ \t\r]/.test(out[end]!)) end++;
    if (out[end] === '\n') end++;
    out = out.slice(0, at) + out.slice(end);
  }
  let kept = '';
  let i = 0;
  while (i < out.length) {
    const lineEnd = out.indexOf('\n', i);
    const line = out.slice(i, lineEnd === -1 ? out.length : lineEnd + 1);
    const start = i + (line.length - line.trimStart().length);
    if (out[start] === '{' && RESULT_ENVELOPE_RE.test(out.slice(start))) {
      const close = findJsonObjectEnd(out, start);
      if (close === -1) break;
      i = close + 1;
      while (i < out.length && /[ \t\r]/.test(out[i]!)) i++;
      if (out[i] === '\n') i++;
      continue;
    }
    kept += line;
    i += line.length;
  }
  return kept;
}

/** The saved answer as the employee should read it: without tool results the model typed back into it. */
export function withoutToolEcho(text: string): string {
  if (!text || !/\[(?:tool|function)_|<(?:tool|function)_result|"ok"\s*:/i.test(text)) return text;
  return text
    .split(/(```[\s\S]*?```)/g)
    .map((segment, index) => (index % 2 === 1 ? segment : stripEchoedResults(segment)))
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Strip reasoning blocks, document envelopes, and tool requests (`step-tool` fences, XML tags, and
 * bare `{"tool":...}` JSON) from a live streaming reply so the user sees only the assistant's words.
 */
export function visibleStream(text: string): string {
  if (!text) return '';
  let shown = text
    .split(/(```[\s\S]*?```)/g)
    .map((segment, index) => {
      if (index % 2 === 1) {
        if (/^```(?:step-tool|json)?[ \t]*\r?\n?\s*\{\s*"(?:tool|name)"\s*:/i.test(segment)) return '';
        if (/^```(?:step-tool|claim-update)\b/i.test(segment)) return '';
        return segment;
      }
      const cleaned = segment
        .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
        .replace(/<document_patch>[\s\S]*?(?:<\/document_patch>|$)/gi, '')
        .replace(/<document_review>[\s\S]*?(?:<\/document_review>|$)/gi, '')
        .replace(/<\/?document_draft>/gi, '')
        .replace(/<(tool_use|tool_call)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
        .replace(/<(?:\/?document_(?:draft|patch|review)|\/?think|\/?tool_(?:use|call))[^>]*$/i, '');
      return stripEchoedResults(stripBareToolObjects(cleaned));
    })
    .join('')
    .replace(/```(?:step-tool|json)?[ \t]*\n?\s*\{\s*"(?:tool|name)"\s*:[\s\S]*?(?:```|$)/gi, '')
    .replace(/```step-tool[\s\S]*?(?:```|$)/gi, '')
    .replace(/```claim-update[\s\S]*?(?:```|$)/gi, '');
  if ((shown.match(/```/g) || []).length % 2 === 1) shown = shown.replace(/```[a-z-]*$/i, '');
  return shown
    .replace(PARTIAL_ECHO_TAIL_RE, '')
    .replace(/(?<!`)`{1,2}$/, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
