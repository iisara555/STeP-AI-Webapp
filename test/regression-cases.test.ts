// The regression cases (eval/regressions) run against a live model only by hand, so CI checks the cases themselves:
// each one says where its failure came from, uses no real staff data, and its grader really tells the recorded
// failure from a good answer. A grader that passes the failure would let that failure come back unnoticed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { grade, globalChecks, type RegressionCase } from '../eval/regressions/grade.ts';

const suite = JSON.parse(readFileSync(new URL('../eval/regressions/cases.json', import.meta.url), 'utf8'));
const cases: RegressionCase[] = suite.cases;

test('regression cases are well formed and say where each failure came from', () => {
  assert.ok(cases.length >= 20, 'at least 20 cases');
  const ids = new Set<string>();
  for (const c of cases) {
    assert.match(c.id, /^[a-z0-9-]+$/, c.id);
    assert.ok(!ids.has(c.id), `duplicate id ${c.id}`);
    ids.add(c.id);
    assert.ok(c.title && c.message, `${c.id}: title and message`);
    assert.match(c.origin?.seen || '', /^\d{4}-\d{2}-\d{2}$/, `${c.id}: origin.seen is a date`);
    for (const key of ['where', 'what', 'cause'] as const) assert.ok(c.origin[key], `${c.id}: origin.${key}`);
    assert.ok(c.origin.fix || c.open, `${c.id}: either what fixed it or why it is still open`);
    assert.ok(Object.keys(c.expect || {}).length, `${c.id}: something to check`);
    for (const pattern of [...(c.expect.mustNot || []), ...(c.expect.flagsNot || [])]) new RegExp(pattern);
    for (const r of c.web?.results || []) assert.match(r.url, /^https:\/\//, `${c.id}: web result url`);
  }
});

test('regression cases hold synthetic data only', () => {
  const text = JSON.stringify(cases);
  // No e-mail addresses other than the organization's published service mailboxes, no phone numbers, no Thai IDs.
  const mails = text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) || [];
  assert.deepEqual(
    mails.filter((m) => !/^(?:hr|procurement)@step\.cmu\.ac\.th$/.test(m)),
    [],
  );
  assert.doesNotMatch(text, /(?<!\d)0\d{1,2}[-\s]?\d{3}[-\s]?\d{4}(?!\d)/, 'phone number');
  for (const c of cases)
    assert.doesNotMatch(c.message, /(?<![\w-])\d{13}(?![\w-])/, `${c.id}: 13-digit number`);
});

for (const c of cases) {
  test(`grader tells the recorded failure from a good answer: ${c.id}`, () => {
    const bad = grade(c, { answer: '', ...c.examples.bad });
    assert.equal(bad.pass, false, `${c.id}: the recorded failure must fail`);
    const good = grade(c, { answer: '', ...c.examples.good });
    assert.deepEqual(good.reasons, [], `${c.id}: the good answer must pass`);
  });
}

test('global checks catch the failures seen across many answers', () => {
  const ok = 'คำตอบปกติ';
  assert.deepEqual(globalChecks({ answer: ok }), []);
  assert.match(globalChecks({ answer: '' })[0], /ไม่มีคำตอบ/);
  assert.match(globalChecks({ answer: ok, code: 'TOOL_REQUEST_UNREADABLE' })[0], /TOOL_REQUEST_UNREADABLE/);
  assert.match(
    globalChecks({ answer: 'ขอเปิดดู\n{"tool":"reference","input":"x"}' }).join(),
    /เครื่องมือดิบ/,
  );
  assert.match(globalChecks({ answer: 'ลาพักผ่อน 10 天 ต่อปี' }).join(), /ภาษาอื่น/);
  assert.match(globalChecks({ answer: 'เปิดไม่ได้ CONTEXT_LIMIT' }).join(), /CONTEXT_LIMIT/);
  assert.match(
    globalChecks({ answer: '| ก | ข | ค |\n|---|---|---|---|\n| 1 | 2 | 3 |' }).join(),
    /ตารางเสีย/,
  );
  // Ordinary Thai, a form code, a URL and a proper table stay clean.
  assert.deepEqual(
    globalChecks({
      answer: 'ใช้แบบ FM-AF-020 ที่ https://mis.step.cmu.ac.th\n\n| ก | ข |\n|---|---|\n| 1 | 2 |',
    }),
    [],
  );
});

test('unfinished runs cannot pass even if an earlier reply is present', () => {
  for (const status of ['cancelled', 'waiting', 'running', 'error', 'unknown'])
    assert.equal(grade({ expect: {} }, { status, answer: 'ข้อความเดิม' }).pass, false);
});
test('reports require the requested cases, including when a run was interrupted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'step-reg-report-'));
  const report = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'eval/regressions/report.ts', dir, ...args], {
      encoding: 'utf8',
    });
  try {
    const item = cases.find((c) => !c.open)!;
    const expected = ['--cases', item.id];
    assert.equal(report().status, 1);
    assert.equal(report(...expected).status, 1);
    const output = join(dir, item.id + '.json');
    writeFileSync(output, JSON.stringify({ ...item.examples.good, case: item.id, status: 'review' }));
    assert.equal(report().status, 1);
    assert.equal(report(...expected).status, 0);
    assert.notEqual(report('--cases', 'unknown-case').status, 0);
    writeFileSync(output, JSON.stringify({ ...item.examples.good, case: 'different', status: 'review' }));
    assert.equal(report(...expected).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
