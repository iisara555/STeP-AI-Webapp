export type ApprovalFact = {
  label?: string;
  value: string;
};

export type ParsedApprovalPrompt = {
  warning?: string;
  headline: string;
  facts: ApprovalFact[];
};

const APPROVAL_OPTIONS = new Set(['ยืนยันดำเนินการ', 'ทำซ้ำอีกครั้ง']);
const CANCEL_OPTION_RE = /^(?:ยกเลิก|ปฏิเสธ|ไม่ทำ|ไม่ยืนยัน|ไม่ส่ง)$/;
const REPEAT_WARNING_RE = /^คำสั่งนี้เคย/;

export function isCancelOption(label: string): boolean {
  return CANCEL_OPTION_RE.test(label.trim());
}

/**
 * Distinguishes an external-effect authorization prompt (Google Workspace writes, task-browser
 * navigation/submission/uploads, MCP calls, schedule mutations) from an ordinary `ask_user` question.
 */
export function isApprovalQuestion(question: {
  question: string;
  options: readonly string[];
  kind?: string;
}): boolean {
  if (question.kind === 'approval') return true;
  if (question.options.some((opt) => APPROVAL_OPTIONS.has(opt.trim()))) return true;
  const text = question.question.trim();
  return /^(?:ยืนยัน|คำสั่งนี้เคย)/.test(text) && question.options.some((opt) => isCancelOption(opt));
}

/**
 * Splits a multi-line confirmation prompt (`ยืนยัน...\n• ถึง: ...\n• เรื่อง: ...`) into a structured
 * warning, headline, and labeled facts so staff can inspect recipients/targets cleanly before confirming.
 */
export function parseApprovalPrompt(raw: string): ParsedApprovalPrompt {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return { headline: 'ยืนยันการดำเนินการ', facts: [] };

  let cursor = 0;
  let warning: string | undefined;
  if (lines.length > 1 && REPEAT_WARNING_RE.test(lines[0]!)) {
    warning = lines[0];
    cursor = 1;
  }

  const headlineLines: string[] = [];
  const facts: ApprovalFact[] = [];

  for (let i = cursor; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^[•*-]\s+/.test(line)) {
      const body = line.replace(/^[•*-]\s+/, '').trim();
      if (!body) continue;
      const colon = body.indexOf(':');
      if (colon > 0 && colon <= 40) {
        const label = body.slice(0, colon).trim();
        const value = body.slice(colon + 1).trim();
        if (label && value) {
          facts.push({ label, value });
          continue;
        }
      }
      facts.push({ value: body });
    } else if (!facts.length) {
      headlineLines.push(line);
    } else {
      facts.push({ value: line });
    }
  }

  return {
    ...(warning ? { warning } : {}),
    headline: headlineLines.join(' ') || 'ยืนยันการดำเนินการ',
    facts,
  };
}
