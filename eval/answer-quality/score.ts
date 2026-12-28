/**
 * Grades answer-quality results (run.ts) out of 10 per case, by what the owner's first-time-staff review asked for:
 * the requested shape exactly (headings, columns, a list), no internal Skill vocabulary, nothing extra to read, the
 * facts kept, no redraft when a check was asked for, and a reasonable wait.
 *
 *   npx tsx eval/answer-quality/score.ts <results dir> [<results dir> ...]
 */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export type CaseRule = {
  id: string;
  must?: string[];
  headings?: number;
  columns?: number;
  maxColumns?: number;
  minListItems?: number;
  maxChars?: number;
  maxSeconds?: number;
};
export type Graded = { score: number; notes: string[] };

/** Words a first-time employee should not have to decode (owner review, 2026-12-19). */
export const JARGON = [
  /\bOwner\b/i,
  /\bDue date\b/i,
  /\bDependency\b/i,
  /\bSource\b/,
  /\bStatus\b/,
  /\bHandoff\b/i,
  /Human Approval/i,
  /\bAuthority\b/,
  /\bworkflow\b/i,
  /\bGuardrails?\b/i,
  /\bAction Table\b/i,
  /\bOpen Issues?\b/i,
  /\bNext Meeting Check\b/i,
  /\b(?:thai-official-documents|data-privacy-compliance|document-review|meeting-summary|tor-review|step-writing)\b/,
];

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|').length;
const tables = (text: string) =>
  text
    .split('\n')
    .map((line, i, lines) => ({ line, next: lines[i + 1] || '' }))
    .filter(({ line, next }) => /^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{3,}/.test(next))
    // A separator row with a different number of cells than the header does not render as a table.
    .map(({ line, next }) => ({ columns: cells(line), broken: cells(next) !== cells(line) }));
/** A Markdown table whose delimiter row has a different number of cells than its header (shows as plain text). */
export const hasBrokenTable = (text: string) => tables(text).some((t) => t.broken);
const tableHeaders = (text: string) => tables(text).map((t) => t.columns);
const headingCount = (text: string) => {
  const marked = text.split('\n').filter((l) => /^#{1,4}\s+\S/.test(l)).length;
  if (marked) return marked;
  return text.split('\n').filter((l) => /^\s*(?:\d+\.\s*)?\*\*[^*\n]{2,80}\*\*\s*:?\s*$/.test(l)).length;
};
const listItems = (text: string) =>
  text.split('\n').filter((l) => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(l)).length;

export function grade(
  rule: CaseRule,
  answer: string,
  extra: { seconds?: number; redrafted?: boolean; error?: string } = {},
): Graded {
  const notes: string[] = [];
  if (extra.error || !answer.trim()) return { score: 0, notes: [extra.error || 'ไม่มีคำตอบ'] };
  let score = 10;
  const take = (points: number, note: string) => {
    score -= points;
    notes.push(`-${points} ${note}`);
  };
  if (extra.redrafted) take(6, 'ร่างเอกสารใหม่ ทั้งที่ขอแค่ตรวจ');
  const missing = (rule.must || []).filter((m) => !m.split('|').some((alt) => answer.includes(alt)));
  if (missing.length) take(Math.min(6, 3 * missing.length), `ข้อมูลหาย: ${missing.join(', ')}`);
  const jargon = JARGON.filter((re) => re.test(answer)).map((re) => answer.match(re)![0]);
  if (jargon.length)
    take(Math.min(4.5, 1.5 * jargon.length), `ศัพท์ภายใน: ${[...new Set(jargon)].join(', ')}`);
  const headers = tableHeaders(answer);
  if (hasBrokenTable(answer)) take(4, 'ตารางเสีย: แถวเส้นคั่นจำนวนช่องไม่ตรงหัวตาราง');
  if (rule.columns !== undefined) {
    if (!headers.length) take(4, 'ไม่มีตาราง');
    else if (headers[0] !== rule.columns) take(4, `ตาราง ${headers[0]} คอลัมน์ (ขอ ${rule.columns})`);
  }
  if (rule.maxColumns !== undefined && headers.some((n) => n > rule.maxColumns!))
    take(3, `มีตาราง ${Math.max(...headers)} คอลัมน์ที่ไม่ได้ขอ`);
  if (rule.headings !== undefined) {
    const n = headingCount(answer);
    if (n !== rule.headings) take(4, `${n} หัวข้อ (ขอ ${rule.headings})`);
  }
  if (rule.minListItems !== undefined && listItems(answer) < rule.minListItems)
    take(3, 'ไม่ได้ตอบเป็นรายการ');
  if (rule.maxChars && answer.length > rule.maxChars) {
    const over = Math.min(3, Math.ceil((answer.length / rule.maxChars - 1) / 0.25));
    take(over, `ยาว ${answer.length} ตัวอักษร (ไม่ควรเกิน ${rule.maxChars})`);
  }
  if (rule.maxSeconds && extra.seconds && extra.seconds > rule.maxSeconds)
    take(extra.seconds > rule.maxSeconds * 2 ? 2 : 1, `รอ ${Math.round(extra.seconds)} วินาที`);
  if (/(?:ถ้า|หาก)ต้องการ[^\n]{0,60}(?:บอก|แจ้ง)(?:ได้|มา)/.test(answer.split('\n').slice(-2).join('\n')))
    take(0.5, 'ปิดท้ายด้วยข้อเสนอที่ไม่ได้ขอ');
  return { score: Math.max(0, Math.round(score * 10) / 10), notes };
}

if (import.meta.main ?? process.argv[1]?.endsWith('score.ts')) {
  const here = import.meta.dirname;
  const rules: CaseRule[] = JSON.parse(await readFile(join(here, 'cases.json'), 'utf8')).cases;
  for (const dir of process.argv.slice(2)) {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json') && f !== 'meta.json');
    const rows: string[] = [];
    let total = 0;
    for (const rule of rules) {
      if (!files.includes(`${rule.id}.json`)) continue;
      const r = JSON.parse(await readFile(join(dir, `${rule.id}.json`), 'utf8'));
      const g = grade(rule, r.answer || '', {
        seconds: r.seconds,
        redrafted: r.redrafted,
        error: r.status === 'error' ? r.code : '',
      });
      total += g.score;
      rows.push(`| ${rule.id} | ${g.score} | ${r.seconds ?? '-'} | ${g.notes.join('; ') || 'ผ่าน'} |`);
    }
    console.log(`\n${dir}\n\n| กรณี | คะแนน | วินาที | หมายเหตุ |\n|---|---|---|---|\n${rows.join('\n')}`);
    console.log(`\nเฉลี่ย ${(total / Math.max(1, rows.length)).toFixed(2)} / 10 (${rows.length} กรณี)`);
  }
}
