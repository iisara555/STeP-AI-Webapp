// The machine watchdog (server/src/ops/watchdog.ts): when it speaks, what it says, and the parsers it reads the
// machine with. Synthetic values only; nothing here calls Telegram, OpenRouter or systemd.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cpuTemperature,
  evaluate,
  failedRuns,
  localTime,
  message,
  moneyChecks,
  parseMeminfo,
  parseOffsite,
  parseRuntimeLine,
  summary,
  type Check,
  type Policy,
  type WatchState,
} from '../server/src/ops/watchdog.ts';

const policy: Policy = { failAfter: 2, repeatMs: 6 * 3_600_000, summaryHour: 8, timeZone: 'Asia/Bangkok' };
// 2026-12-19 03:00 Bangkok (20:00 UTC the day before): before the morning summary hour.
const night = Date.UTC(2026, 11, 18, 20, 0);
const down: Check = { key: 'http:gateway', ok: false, text: 'gateway ไม่ตอบ' };
const up: Check = { key: 'http:gateway', ok: true, text: 'gateway ตอบปกติ' };

function rounds(results: Check[][], start = night, step = 120_000, state: WatchState = { checks: {} }) {
  const out: { problems: string[]; fixed: string[] }[] = [];
  results.forEach((r, i) => {
    const d = evaluate(state, r, start + i * step, policy);
    state = d.state;
    out.push({ problems: d.problems, fixed: d.fixed });
  });
  return { out, state };
}

test('one failed round is not an outage; the second tells once, the fix is told once', () => {
  const { out } = rounds([[down], [down], [down], [up], [up]]);
  assert.deepEqual(
    out.map((o) => o.problems.length),
    [0, 1, 0, 0, 0],
  );
  assert.deepEqual(
    out.map((o) => o.fixed.length),
    [0, 0, 0, 1, 0],
  );
  assert.equal(out[1].problems[0], 'gateway ไม่ตอบ');
});

test('a blip that heals before it was told stays silent both ways', () => {
  const { out } = rounds([[down], [up]]);
  assert.deepEqual(out, [
    { problems: [], fixed: [] },
    { problems: [], fixed: [] },
  ]);
});

test('a long problem is told again after the repeat time, with how long it has lasted', () => {
  const hourly = Array.from({ length: 8 }, () => [down]);
  const { out } = rounds(hourly, night, 3_600_000);
  const told = out.map((o, i) => (o.problems.length ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(told, [1, 7]);
  assert.match(out[7].problems[0], /ยังไม่หาย 7 ชม\./);
});

test('the morning summary is due once per Bangkok day, from the summary hour', () => {
  assert.deepEqual(localTime(Date.UTC(2026, 11, 19, 1, 5), 'Asia/Bangkok'), { day: '2026-12-19', hour: 8 });
  let state: WatchState = { checks: {} };
  const at = (h: number, m = 0) => Date.UTC(2026, 11, 19, h - 7, m);
  const due = [at(7, 58), at(8, 0), at(8, 2), at(14)].map((t) => {
    const d = evaluate(state, [up], t, policy);
    state = d.state;
    return d.summaryDue;
  });
  assert.deepEqual(due, [false, true, false, false]);
  assert.equal(evaluate(state, [up], at(32), policy).summaryDue, true); // next day 08:00
});

test('messages name the machine, list problems first and fixes after', () => {
  assert.equal(message('ik-node-01', [], []), '');
  assert.equal(
    message('ik-node-01', ['gateway ไม่ตอบ'], ['ดิสก์ / ว่าง 40%']),
    '⚠️ ik-node-01\n• gateway ไม่ตอบ\n\n✅ ik-node-01 กลับมาปกติ\n• ดิสก์ / ว่าง 40%',
  );
  assert.match(
    summary('ik-node-01', [up], ['24 ชม.: งาน 3 ครั้ง ล้ม 0']),
    /^☀️ สรุปเช้า ik-node-01: ปกติทุกอย่าง\n· 24/,
  );
  assert.match(summary('ik-node-01', [up, down], []), /มีเรื่องต้องดู 1 ข้อ\n• gateway ไม่ตอบ/);
});

test('parsers read the Gateway journal line, backup.log and /proc/meminfo', () => {
  const journal =
    'x\nruntimes running=3/100 busy=1 queued=0\nother\nruntimes running=97/100 busy=9 queued=2\n';
  assert.deepEqual(parseRuntimeLine(journal), { running: 97, max: 100 });
  assert.equal(parseRuntimeLine('nothing'), undefined);
  assert.equal(parseOffsite('… OFFSITE FAIL …\n… OFFSITE OK daily/x.tar.gz env=4\n'), 'ok');
  assert.equal(parseOffsite('OFFSITE OK\nOFFSITE FAIL rclone exit 1\n'), 'fail');
  assert.equal(parseOffsite('local only'), undefined);
  assert.equal(parseMeminfo('MemTotal: 1000 kB\nMemFree: 10 kB\nMemAvailable: 250 kB\n'), 0.25);
});

test('failed runs leave out a person’s own actions and name the top codes', () => {
  const r = failedRuns([
    { status: 'done', code: null },
    { status: 'failed', code: 'PROVIDER_STREAM_INVALID' },
    { status: 'failed', code: 'PROVIDER_STREAM_INVALID' },
    { status: 'failed', code: 'RUN_INTERRUPTED' },
    { status: 'failed', code: 'RUN_ALREADY_ACTIVE' },
    { status: 'cancelled', code: null },
  ]);
  assert.deepEqual(r, { total: 6, failed: 3, top: ['PROVIDER_STREAM_INVALID ×2', 'RUN_INTERRUPTED ×1'] });
});

test('the AI budget line uses the budget set on the admin page, else the settings file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'watch-budget-'));
  try {
    const example = join(import.meta.dirname, '../deploy/ai-gateway/ai-gateway.example.json');
    const env = { STEP_WATCH_AI_DATA_ROOT: root, STEP_WATCH_AI_CONFIG: example };
    assert.match((await moneyChecks(env, night)).facts.join(), /จาก \$55\.00/);
    await writeFile(join(root, 'ai-budget.json'), JSON.stringify({ orgMonthlyUsd: 10, userMonthlyUsd: 3 }));
    assert.match((await moneyChecks(env, night)).facts.join(), /จาก \$10\.00/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('CPU temperature comes from coretemp sensors, in °C', async () => {
  const root = await mkdtemp(join(tmpdir(), 'watch-sys-'));
  try {
    await mkdir(join(root, 'hwmon/hwmon0'), { recursive: true });
    await mkdir(join(root, 'hwmon/hwmon1'), { recursive: true });
    await writeFile(join(root, 'hwmon/hwmon0/name'), 'nvme\n');
    await writeFile(join(root, 'hwmon/hwmon0/temp1_input'), '90000\n');
    await writeFile(join(root, 'hwmon/hwmon1/name'), 'coretemp\n');
    await writeFile(join(root, 'hwmon/hwmon1/temp1_input'), '41000\n');
    await writeFile(join(root, 'hwmon/hwmon1/temp2_input'), '38000\n');
    assert.equal(cpuTemperature(root), 41);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
