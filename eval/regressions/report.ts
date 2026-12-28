/**
 * Grades a regression run (run.ts): one row per case, pass or fail with the reasons, then the count. Open cases (the
 * failure still happens on main) are listed apart and do not count. With --against <older results dir>, each case
 * also says whether it got better or worse than that run.
 *
 *   npx tsx eval/regressions/report.ts <results dir> [--against <older results dir>] [--json <file>]
 *
 * Exits 1 when a case that is not open fails, so a release step can stop on it.
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { grade, type RegressionCase, type RunRecord, type Verdict } from './grade.ts';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const here = import.meta.dirname;
const cases: RegressionCase[] = JSON.parse(await readFile(join(here, 'cases.json'), 'utf8')).cases;

async function graded(dir: string) {
  const files = new Set((await readdir(dir)).filter((f) => f.endsWith('.json') && f !== 'meta.json'));
  const result = new Map<string, Verdict & { seconds?: number }>();
  for (const item of cases) {
    if (!files.has(`${item.id}.json`)) continue;
    const record: RunRecord = JSON.parse(await readFile(join(dir, `${item.id}.json`), 'utf8'));
    result.set(item.id, { ...grade(item, record), seconds: record.seconds });
  }
  return result;
}

const dir = process.argv[2];
if (!dir || dir.startsWith('--')) throw new Error('RESULTS_DIR_REQUIRED');
const now = await graded(dir);
const before = arg('against') ? await graded(arg('against')!) : undefined;
const change = (id: string, pass: boolean) => {
  const old = before?.get(id);
  if (!old) return '';
  return old.pass === pass ? '' : pass ? ' (ดีขึ้น)' : ' (แย่ลง)';
};
const rows: string[] = [];
let passed = 0;
let counted = 0;
const failed: string[] = [];
for (const item of cases) {
  const v = now.get(item.id);
  if (!v) continue;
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
if (failed.length) process.exitCode = 1;
