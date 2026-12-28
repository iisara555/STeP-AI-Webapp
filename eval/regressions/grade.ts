/**
 * Grades one regression run (run.ts) against its case: pass or fail, with the reasons in Thai. A regression case is
 * a failure the AI really made, so the verdict is binary: either the failure is back or it is not.
 *
 * Every case also gets the checks for failures seen across many answers (GLOBAL_CHECKS): an empty or failed run,
 * raw tool requests shown as the answer, words in a foreign script, internal error codes, broken Markdown tables.
 */
import { hasBrokenTable } from '../answer-quality/score.ts';

export type ToolStep = { tool: string; ok: boolean; code?: string };
export type PrivacyTurn = { action: string; masked: boolean; labels: string[] };
/** What run.ts saves for one case; the examples in cases.json use the same shape. */
export type RunRecord = {
  case?: string;
  /** Session status after the run, `error` when it threw. */
  status?: string;
  /** The run's error code, empty when it answered. */
  code?: string;
  answer: string;
  /** Tool calls of the last run, in order (no arguments). */
  tools?: ToolStep[];
  /** Queries sent to the web search front. */
  searches?: string[];
  /** The Skill the run picked. */
  skill?: string;
  /** The privacy gate's result for each message the employee typed. */
  privacy?: PrivacyTurn[];
  /** Claims the STeP answer check flagged as not found in STeP documents. */
  unsupported?: string[];
  seconds?: number;
};
export type Expect = {
  /** Each entry must appear; `a|b` accepts either. */
  must?: string[];
  /** Regular expressions that must not match the answer. */
  mustNot?: string[];
  toolsCalled?: string[];
  toolsNotCalled?: string[];
  maxFailedTools?: number;
  /** true: the run must search the web; false: it must not. */
  search?: boolean;
  minLinks?: number;
  /** "pass": the privacy gate must neither mask nor stop any message of the case. */
  privacy?: 'pass';
  skillNot?: string[];
  maxChars?: number;
  minChars?: number;
  minListItems?: number;
  /** Regular expressions no claim flagged by the answer check may match. */
  flagsNot?: string[];
};
export type RegressionCase = {
  id: string;
  title: string;
  origin: { seen: string; where: string; what: string; cause: string; fix?: string };
  /** Set while the failure still happens on main: why, and what would fix it. */
  open?: string;
  /** Earlier messages of the same chat, sent before `message`. */
  turns?: string[];
  message: string;
  skill?: string;
  /** The chat gets a synthetic AI status (model, quota), as when an employee asks about the AI itself. */
  aiStatus?: boolean;
  /** Synthetic search results and pages: the web search front and web_fetch answer from these only. */
  web?: {
    results: { title: string; url: string; snippet: string; domain: string; trusted: boolean }[];
    pages?: Record<string, string>;
  };
  /** Files placed in the Workspace before the run: text, or a small synthetic JPEG. */
  files?: { name: string; text?: string; jpeg?: boolean }[];
  expect: Expect;
  examples: { bad: Partial<RunRecord>; good: Partial<RunRecord> };
};
export function selectedCases(cases: RegressionCase[], selection: string | undefined, withOpen: boolean) {
  if (selection === undefined) return cases.filter((c) => withOpen || !c.open);
  const ids = selection.split(',').map((s) => s.trim());
  if (ids.some((id) => !id || !cases.some((c) => c.id === id)) || new Set(ids).size !== ids.length)
    throw new Error('INVALID_CASE_SELECTION');
  return cases.filter((c) => ids.includes(c.id));
}
export type Verdict = { pass: boolean; reasons: string[] };

const RAW_TOOL_REQUEST = /^\s*\{\s*"(?:tool|name)"\s*:/m;
/** Scripts that never belong in a Thai answer: Chinese, Japanese, Korean, Cyrillic, Arabic, Devanagari, Lao. */
const FOREIGN_SCRIPT =
  /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0400-\u04ff\u0600-\u06ff\u0900-\u097f\u0e80-\u0eff]/;
/** An engine code such as CONTEXT_LIMIT or EXTRACTED_UNVERIFIED written into the answer. */
const INTERNAL_CODE = /\b[A-Z][A-Z0-9]{2,}(?:_[A-Z0-9]{2,})+\b/;
const LINK = /\]\(https?:\/\/[^)\s]+\)|(?<!\()https?:\/\/[^\s)>\]]+/g;

const listItems = (text: string) =>
  text.split('\n').filter((l) => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(l)).length;
const searched = (r: Partial<RunRecord>) =>
  (r.searches?.length || 0) > 0 || (r.tools || []).some((t) => t.tool === 'web_search');

// Synthetic grade examples may omit a status. The report requires a completed run record.
const unfinished = (r: Partial<RunRecord>) =>
  r.status !== undefined && r.status !== 'review' && r.status !== 'completed';
/** Checks every case gets, from failures seen across many answers. */
export function globalChecks(r: Partial<RunRecord>): string[] {
  const reasons: string[] = [];
  const answer = r.answer || '';
  if (unfinished(r) || r.code) return [`งานล้ม ${r.code || r.status}`];
  if (!answer.trim()) return ['ไม่มีคำตอบ'];
  // 2026-12-11 and 2026-12-20: raw {"tool":...} requests shown as the answer (Harness #508, #538).
  if (RAW_TOOL_REQUEST.test(answer)) reasons.push('คำตอบมีคำขอเครื่องมือดิบ {"tool":…}');
  // 2026-12-22/23: DeepSeek 1214 put foreign words in 12–15 of ~95 replies (Harness #547).
  const foreign = answer.match(FOREIGN_SCRIPT);
  if (foreign) reasons.push(`มีอักษรภาษาอื่นปน "${foreign[0]}"`);
  // 2026-12-18: CONTEXT_LIMIT / EXTRACTED_UNVERIFIED shown to an employee (Webapp #228).
  const code = answer.match(INTERNAL_CODE);
  if (code) reasons.push(`คำตอบมีรหัสภายใน ${code[0]}`);
  // 2026-12-19: a 4-cell delimiter under a 3-column header shows the table as plain text.
  if (hasBrokenTable(answer)) reasons.push('ตารางเสีย: แถวเส้นคั่นจำนวนช่องไม่ตรงหัวตาราง');
  return reasons;
}

export function grade(c: Pick<RegressionCase, 'expect'>, r: Partial<RunRecord>): Verdict {
  const e = c.expect;
  const reasons = globalChecks(r);
  const failedRun = unfinished(r) || Boolean(r.code) || !(r.answer || '').trim();
  const answer = r.answer || '';
  const tools = r.tools || [];
  if (!failedRun) {
    const missing = (e.must || []).filter((m) => !m.split('|').some((alt) => answer.includes(alt)));
    if (missing.length) reasons.push(`ข้อมูลหาย: ${missing.join(', ')}`);
    for (const pattern of e.mustNot || []) {
      const hit = answer.match(new RegExp(pattern));
      if (hit) reasons.push(`มีข้อความที่ไม่ควรมี "${hit[0]}"`);
    }
    if (e.minLinks && (answer.match(LINK) || []).length < e.minLinks) reasons.push('ไม่มีลิงก์แหล่งที่มา');
    if (e.maxChars && answer.length > e.maxChars)
      reasons.push(`ยาว ${answer.length} ตัวอักษร (ไม่ควรเกิน ${e.maxChars})`);
    if (e.minChars && answer.length < e.minChars)
      reasons.push(`สั้น ${answer.length} ตัวอักษร (ควรอย่างน้อย ${e.minChars})`);
    if (e.minListItems && listItems(answer) < e.minListItems)
      reasons.push(`มี ${listItems(answer)} ข้อ (ควรอย่างน้อย ${e.minListItems})`);
  }
  for (const name of e.toolsCalled || [])
    if (!tools.some((t) => t.tool === name && t.ok)) reasons.push(`ไม่ได้ใช้ ${name}`);
  for (const name of e.toolsNotCalled || [])
    if (tools.some((t) => t.tool === name)) reasons.push(`ใช้ ${name} ทั้งที่ไม่ควร`);
  if (e.maxFailedTools !== undefined) {
    const failed = tools.filter((t) => !t.ok);
    if (failed.length > e.maxFailedTools)
      reasons.push(
        `เครื่องมือล้ม ${failed.length} ครั้ง (${[...new Set(failed.map((t) => t.code || t.tool))].join(', ')})`,
      );
  }
  if (e.search === true && !searched(r)) reasons.push('ไม่ได้ค้นเว็บ');
  if (e.search === false && searched(r)) reasons.push('ค้นเว็บทั้งที่ควรตอบจากเอกสาร STeP');
  if (e.privacy === 'pass') {
    const stopped = (r.privacy || []).filter((p) => p.action !== 'pass' || p.masked);
    if (stopped.length)
      reasons.push(
        `ตัวตรวจข้อมูลส่วนบุคคลจับผิด: ${[...new Set(stopped.flatMap((p) => p.labels))].join(', ') || stopped[0].action}`,
      );
  }
  if (r.skill && (e.skillNot || []).includes(r.skill)) reasons.push(`เลือก Skill ${r.skill}`);
  for (const pattern of e.flagsNot || []) {
    const flagged = (r.unsupported || []).find((claim) => new RegExp(pattern).test(claim));
    if (flagged) reasons.push(`ตัวตรวจคำตอบเตือนผิด: "${flagged.slice(0, 60)}"`);
  }
  return { pass: reasons.length === 0, reasons: [...new Set(reasons)] };
}
