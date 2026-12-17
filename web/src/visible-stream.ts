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
      return stripBareToolObjects(cleaned);
    })
    .join('')
    .replace(/```(?:step-tool|json)?[ \t]*\n?\s*\{\s*"(?:tool|name)"\s*:[\s\S]*?(?:```|$)/gi, '')
    .replace(/```step-tool[\s\S]*?(?:```|$)/gi, '')
    .replace(/```claim-update[\s\S]*?(?:```|$)/gi, '');
  if ((shown.match(/```/g) || []).length % 2 === 1) shown = shown.replace(/```[a-z-]*$/i, '');
  return shown
    .replace(/(?<!`)`{1,2}$/, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
