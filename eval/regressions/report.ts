/**
 * Grades a regression run (run.ts): one row per case, pass or fail with the reasons, then the count. Open cases (the
 * failure still happens on main) are listed apart and do not count. With --against <older results dir>, each case
 * also says whether it got better or worse than that run.
 *
 *   npx tsx eval/regressions/report.ts <results dir> [--cases id,id | --open] [--against <older results dir>] [--json <file>]
 *
 * Exits 1 when a case that is not open fails, so a release step can stop on it.
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { selectedCases, grade, type RegressionCase, type RunRecord, type Verdict } from './grade.ts';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const here = import.meta.dirname;
const cases: RegressionCase[] = JSON.parse(await readFile(join(here, 'cases.json'), 'utf8')).cases;

const selection = process.argv.includes('--cases') ? (arg('cases') ?? '') : undefined;
const requested = selectedCases(cases, selection, process.argv.includes('--open'));
if (!requested.length) throw new Error('NO_CASES');
async function graded(dir: string, baseline = false) {
  const files = new Set((await readdir(dir)).filter((f) => f.endsWith('.json') && f !== 'meta.json'));
  const result = new Map<string, Verdict & { seconds?: number; invalid?: boolean }>();
  for (const item of requested) {
    const path = item.id + '.json';
    if (!files.has(path)) {
      if (!baseline) result.set(item.id, { invalid: true, pass: false, reasons: ['ไม่มีผลทดสอบ'] });
      continue;
    }
    const record: RunRecord = JSON.parse(await readFile(join(dir, path), 'utf8'));
    if (record?.case !== item.id || typeof record.status !== 'string' || typeof record.answer !== 'string') {
      if (!baseline)
        result.set(item.id, {
          invalid: true,
          pass: false,
          reasons: ['ข้อมูลผลทดสอบไม่ตรงกับกรณีหรือไม่ครบ'],
        });
      continue;
    }
    result.set(item.id, { ...grade(item, record), seconds: record.seconds });
  }
  return result;
}

const dir = process.argv[2];
if (!dir || dir.startsWith('--')) throw new Error('RESULTS_DIR_REQUIRED');
const now = await graded(dir);
const before = arg('against') ? await graded(arg('against')!, true) : undefined;
const change = (id: string, pass: boolean) => {
  const old = before?.get(id);
  if (!old) return '';
  return old.pass === pass ? '' : pass ? ' (ดีขึ้น)' : ' (แย่ลง)';
};
const rows: string[] = [];
let passed = 0;
let counted = 0;
const failed: string[] = [];
for (const item of requested) {
  const v = now.get(item.id);
  if (!v) continue;
  if (item.open && v.invalid) failed.push(item.id);
  if (!item.open) {
    counted++;
    if (v.pass) passed++;
    else failed.push(item.id);
  }
  rows.push(
    `| ${item.id}${item.open ? ' (ยังไม่แก้)' : ''} | ${v.pass ? 'ผ่าน' : 'ไม่ผ่าน'}${change(item.id, v.pass)} | ${v.seconds ?? '-'} | ${v.reasons.join('; ') || '-'} |`,
  );
}
console.log(`\n${dir}\n\n| กรณี | ผล | วินาที | เหตุผล |\n|---|---|---|---|\n${rows.join('\n')}`);
console.log(`\nผ่าน ${passed} จาก ${counted} กรณี (ไม่นับกรณีที่ยังไม่แก้)`);
if (arg('json'))
  await writeFile(
    arg('json')!,
    JSON.stringify({ passed, counted, failed, cases: Object.fromEntries(now) }, null, 2),
  );
if (!counted) console.log('เฉพาะกรณีที่ยังไม่แก้ ไม่ใช่ผลผ่านของชุดเต็ม');
if (failed.length || (!counted && selection === undefined)) process.exitCode = 1;
