// Watchdog for the Cloud Workspace machine (ik-node-01): checks the services, the machine and the AI money, and tells
// the owner on Telegram once when something goes wrong, once when it is fixed, and in a short morning summary.
// Read-only: it never restarts, edits or deletes anything. Every check is off until its setting is given
// (deploy/watchdog/watchdog.env.example). Run by a systemd --user timer every 2 minutes:
//   node --import tsx server/src/ops/watchdog.ts            check, alert, save state
//   node --import tsx server/src/ops/watchdog.ts --dry-run  print what would be sent, change nothing
//   node --import tsx server/src/ops/watchdog.ts --test     send one test message
// Messages never carry names, e-mail addresses, prompts, answers or keys: counts, codes and machine numbers only.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, statfsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

export type Check = { key: string; ok: boolean; text: string };
export type CheckState = { ok: boolean; fails: number; since: number; alerted: boolean; lastAlert?: number };
export type WatchState = {
  checks: Record<string, CheckState>;
  summaryDay?: string;
  restarts?: Record<string, number>;
};
export type Policy = { failAfter: number; repeatMs: number; summaryHour: number; timeZone: string };

const hour = 3_600_000;

/** Local calendar day and hour in the owner's time zone. */
export function localTime(now: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(now));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
}

/**
 * Decide what to send from this round's results and the saved state. A problem is told after `failAfter` failed
 * rounds in a row (one lost request is not an outage), again every `repeatMs` while it lasts, and its fix once.
 * A check that disappears (setting removed) is forgotten without a message.
 */
export function evaluate(prev: WatchState, results: Check[], now: number, policy: Policy) {
  const checks: Record<string, CheckState> = {};
  const problems: string[] = [];
  const fixed: string[] = [];
  for (const r of results) {
    const before = prev.checks[r.key];
    if (r.ok) {
      if (before && !before.ok && before.alerted) fixed.push(r.text);
      checks[r.key] = { ok: true, fails: 0, since: before?.ok ? before.since : now, alerted: false };
      continue;
    }
    const fails = before && !before.ok ? before.fails + 1 : 1;
    const since = before && !before.ok ? before.since : now;
    let alerted = Boolean(before && !before.ok && before.alerted);
    let lastAlert = before && !before.ok ? before.lastAlert : undefined;
    if (
      fails >= policy.failAfter &&
      (!alerted || (lastAlert !== undefined && now - lastAlert >= policy.repeatMs))
    ) {
      const minutes = Math.round((now - since) / 60_000);
      problems.push(alerted ? `${r.text} (ยังไม่หาย ${Math.round(minutes / 60)} ชม.)` : r.text);
      alerted = true;
      lastAlert = now;
    }
    checks[r.key] = { ok: false, fails, since, alerted, ...(lastAlert !== undefined ? { lastAlert } : {}) };
  }
  const local = localTime(now, policy.timeZone);
  const summaryDue = local.hour >= policy.summaryHour && prev.summaryDay !== local.day;
  return {
    state: { ...prev, checks, ...(summaryDue ? { summaryDay: local.day } : {}) } as WatchState,
    problems,
    fixed,
    summaryDue,
  };
}

export function message(machine: string, problems: string[], fixed: string[]) {
  const lines: string[] = [];
  if (problems.length) lines.push(`⚠️ ${machine}`, ...problems.map((p) => `• ${p}`));
  if (fixed.length)
    lines.push(...(lines.length ? [''] : []), `✅ ${machine} กลับมาปกติ`, ...fixed.map((f) => `• ${f}`));
  return lines.join('\n');
}

export function summary(machine: string, results: Check[], facts: string[]) {
  const bad = results.filter((r) => !r.ok);
  return [
    bad.length
      ? `☀️ สรุปเช้า ${machine}: มีเรื่องต้องดู ${bad.length} ข้อ`
      : `☀️ สรุปเช้า ${machine}: ปกติทุกอย่าง`,
    ...bad.map((r) => `• ${r.text}`),
    ...facts.map((f) => `· ${f}`),
  ].join('\n');
}

/** The newest `runtimes running=A/B` line the Gateway writes to its journal when the numbers change. */
export function parseRuntimeLine(journal: string) {
  const all = [...journal.matchAll(/runtimes running=(\d+)\/(\d+)/g)];
  const last = all.at(-1);
  return last ? { running: Number(last[1]), max: Number(last[2]) } : undefined;
}

/** The last OFFSITE OK / OFFSITE FAIL line that the nightly backup writes to backup.log. */
export function parseOffsite(log: string): 'ok' | 'fail' | undefined {
  const all = [...log.matchAll(/OFFSITE (OK|FAIL)/g)];
  const last = all.at(-1)?.[1];
  return last === 'OK' ? 'ok' : last === 'FAIL' ? 'fail' : undefined;
}

export function parseMeminfo(text: string) {
  const total = Number(/MemTotal:\s+(\d+)/.exec(text)?.[1]);
  const available = Number(/MemAvailable:\s+(\d+)/.exec(text)?.[1]);
  return total && Number.isFinite(available) ? available / total : undefined;
}

/** Failed runs in a window, without the codes that are a person's own action, not a fault. */
export function failedRuns(rows: { status: string; code: string | null }[]) {
  const ignore = new Set(['RUN_ALREADY_ACTIVE', 'RUN_NOT_ACTIVE', 'RUNTIME_CAPACITY']);
  const failed = rows.filter((r) => r.status === 'failed' && !ignore.has(r.code ?? ''));
  const codes = new Map<string, number>();
  for (const r of failed) codes.set(r.code ?? 'ไม่มีรหัส', (codes.get(r.code ?? 'ไม่มีรหัส') ?? 0) + 1);
  return {
    total: rows.length,
    failed: failed.length,
    top: [...codes]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([c, n]) => `${c} ×${n}`),
  };
}

// ---- checks against the real machine ------------------------------------------------------------------------

type Env = Record<string, string | undefined>;
const list = (v?: string) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);
const pct = (x: number) => `${Math.round(x * 100)}%`;

async function httpChecks(env: Env): Promise<Check[]> {
  return Promise.all(
    list(env.STEP_WATCH_HTTP).map(async (entry) => {
      const [name, url] = entry.includes('=') ? entry.split(/=(.*)/s) : [entry, entry];
      const key = `http:${name}`;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
        return { key, ok: res.ok, text: res.ok ? `${name} ตอบปกติ` : `${name} ตอบ HTTP ${res.status}` };
      } catch {
        return { key, ok: false, text: `${name} ไม่ตอบ` };
      }
    }),
  );
}

function diskChecks(env: Env): Check[] {
  const min = num(env.STEP_WATCH_DISK_MIN_FREE_PCT, 15) / 100;
  return list(env.STEP_WATCH_DISKS).map((path) => {
    try {
      const s = statfsSync(path);
      const free = Number(s.bavail) / Number(s.blocks);
      const gb = (Number(s.bavail) * Number(s.bsize)) / 1e9;
      return {
        key: `disk:${path}`,
        ok: free >= min,
        text:
          free >= min
            ? `ดิสก์ ${path} ว่าง ${pct(free)}`
            : `ดิสก์ ${path} เหลือ ${pct(free)} (${gb.toFixed(0)} GB)`,
      };
    } catch {
      return { key: `disk:${path}`, ok: false, text: `อ่านดิสก์ ${path} ไม่ได้` };
    }
  });
}

/** Hottest CPU package/core sensor in °C (hwmon coretemp/k10temp first, then thermal zones). */
export function cpuTemperature(root = '/sys/class'): number | undefined {
  const reads: number[] = [];
  const hwmon = join(root, 'hwmon');
  if (existsSync(hwmon))
    for (const d of readdirSync(hwmon)) {
      const dir = join(hwmon, d);
      const name = existsSync(join(dir, 'name')) ? readFileSync(join(dir, 'name'), 'utf8').trim() : '';
      if (!/coretemp|k10temp|zenpower/.test(name)) continue;
      for (const f of readdirSync(dir))
        if (/^temp\d+_input$/.test(f)) reads.push(Number(readFileSync(join(dir, f), 'utf8')) / 1000);
    }
  if (!reads.length && existsSync(join(root, 'thermal')))
    for (const d of readdirSync(join(root, 'thermal')))
      if (d.startsWith('thermal_zone') && existsSync(join(root, 'thermal', d, 'temp')))
        reads.push(Number(readFileSync(join(root, 'thermal', d, 'temp'), 'utf8')) / 1000);
  const ok = reads.filter((t) => Number.isFinite(t) && t > 0);
  return ok.length ? Math.max(...ok) : undefined;
}

function machineChecks(env: Env): Check[] {
  const out: Check[] = [];
  if (env.STEP_WATCH_TEMP_MAX_C) {
    const max = num(env.STEP_WATCH_TEMP_MAX_C, 85);
    const t = cpuTemperature();
    if (t !== undefined)
      out.push({
        key: 'temp',
        ok: t < max,
        text: t < max ? `CPU ${t.toFixed(0)}°C` : `CPU ร้อน ${t.toFixed(0)}°C`,
      });
  }
  if (env.STEP_WATCH_MEM_MIN_FREE_PCT) {
    const min = num(env.STEP_WATCH_MEM_MIN_FREE_PCT, 10) / 100;
    const free = parseMeminfo(readFileSync('/proc/meminfo', 'utf8'));
    if (free !== undefined)
      out.push({
        key: 'mem',
        ok: free >= min,
        text: free >= min ? `RAM ว่าง ${pct(free)}` : `RAM เหลือ ${pct(free)}`,
      });
  }
  return out;
}

async function unitChecks(
  env: Env,
  state: WatchState,
): Promise<{ checks: Check[]; restarts: Record<string, number>; events: string[] }> {
  const checks: Check[] = [];
  const restarts: Record<string, number> = {};
  const events: string[] = [];
  for (const unit of list(env.STEP_WATCH_UNITS)) {
    const active = await run('systemctl', ['--user', 'is-active', unit]).then(
      (r) => r.stdout.trim(),
      (e: { stdout?: string }) => String(e.stdout ?? '').trim() || 'unknown',
    );
    checks.push({
      key: `unit:${unit}`,
      ok: active === 'active',
      text: active === 'active' ? `${unit} ทำงาน` : `${unit} หยุด (${active})`,
    });
    const n = await run('systemctl', ['--user', 'show', unit, '-p', 'NRestarts', '--value']).then(
      (r) => Number(r.stdout.trim()),
      () => NaN,
    );
    if (Number.isFinite(n)) {
      restarts[unit] = n;
      const before = state.restarts?.[unit];
      if (before !== undefined && n > before)
        events.push(`${unit} ล้มแล้วเริ่มใหม่เอง ${n - before} ครั้ง (ดู journalctl --user -u ${unit})`);
    }
  }
  return { checks, restarts, events };
}

async function runtimeCheck(env: Env): Promise<Check[]> {
  if (!env.STEP_WATCH_RUNTIME_UNIT) return [];
  const limit = num(env.STEP_WATCH_RUNTIME_CAP_PCT, 90) / 100;
  const journal = await run(
    'journalctl',
    ['--user', '-u', env.STEP_WATCH_RUNTIME_UNIT, '-n', '400', '-o', 'cat', '--no-pager'],
    {
      maxBuffer: 4 * 1024 * 1024,
    },
  ).then(
    (r) => r.stdout,
    () => '',
  );
  const r = parseRuntimeLine(journal);
  if (!r || !r.max) return [];
  const ok = r.running / r.max < limit;
  return [
    {
      key: 'runtimes',
      ok,
      text: ok ? `runtime ${r.running}/${r.max}` : `runtime ใกล้เต็ม ${r.running}/${r.max}`,
    },
  ];
}

function backupChecks(env: Env): Check[] {
  const out: Check[] = [];
  if (env.STEP_WATCH_BACKUP_DIR) {
    const maxAge = num(env.STEP_WATCH_BACKUP_MAX_AGE_H, 26) * hour;
    let newest = 0;
    try {
      for (const f of readdirSync(env.STEP_WATCH_BACKUP_DIR))
        newest = Math.max(newest, statSync(join(env.STEP_WATCH_BACKUP_DIR, f)).mtimeMs);
    } catch {
      /* missing folder = no backup */
    }
    const age = Date.now() - newest;
    out.push({
      key: 'backup:age',
      ok: newest > 0 && age <= maxAge,
      text: newest ? `backup ล่าสุด ${Math.round(age / hour)} ชม. ก่อน` : 'ไม่พบ backup เลย',
    });
  }
  if (env.STEP_WATCH_BACKUP_LOG) {
    let log = '';
    try {
      log = readFileSync(env.STEP_WATCH_BACKUP_LOG, 'utf8').slice(-20_000);
    } catch {
      /* no log yet */
    }
    const last = parseOffsite(log);
    if (last)
      out.push({
        key: 'backup:offsite',
        ok: last === 'ok',
        text: last === 'ok' ? 'backup นอกเครื่องสำเร็จ' : 'backup ขึ้น Google Drive ไม่สำเร็จ',
      });
  }
  return out;
}

async function runFailures(env: Env, now: number): Promise<{ checks: Check[]; facts: string[] }> {
  if (!env.STEP_DATA_ROOT) return { checks: [], facts: [] };
  const file = join(resolve(env.STEP_DATA_ROOT), 'gateway-runs.sqlite');
  if (!existsSync(file)) return { checks: [], facts: [] };
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = (since: number) =>
      db
        .prepare('SELECT status, code FROM runs WHERE finished_at >= ?')
        .all(new Date(since).toISOString()) as { status: string; code: string | null }[];
    const windowMin = num(env.STEP_WATCH_FAILED_WINDOW_MIN, 15);
    const recent = failedRuns(rows(now - windowMin * 60_000));
    const day = failedRuns(rows(now - 24 * hour));
    const limit = num(env.STEP_WATCH_FAILED_RUNS, 5);
    const ok = recent.failed < limit;
    return {
      checks: [
        {
          key: 'runs:failed',
          ok,
          text: ok
            ? 'งานของพนักงานไม่ล้มผิดปกติ'
            : `งานล้ม ${recent.failed}/${recent.total} ใน ${windowMin} นาที: ${recent.top.join(', ')}`,
        },
      ],
      facts: [
        `24 ชม.: งาน ${day.total} ครั้ง ล้ม ${day.failed}${day.top.length ? ` (${day.top.join(', ')})` : ''}`,
      ],
    };
  } finally {
    db.close();
  }
}

export async function moneyChecks(env: Env, now: number): Promise<{ checks: Check[]; facts: string[] }> {
  const checks: Check[] = [];
  const facts: string[] = [];
  const minCredit = num(env.STEP_WATCH_CREDIT_MIN_USD, 3);
  const openrouter = async (path: string, keyFile?: string) => {
    if (!keyFile) return undefined;
    const key = (await readFile(keyFile, 'utf8')).trim();
    const res = await fetch(`https://openrouter.ai/api/v1/${path}`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(String(res.status));
    return ((await res.json()) as { data?: Record<string, unknown> }).data;
  };
  for (const [path, file, label] of [
    ['key', env.STEP_WATCH_OPENROUTER_KEY_FILE, 'วงเงิน key'],
    ['credits', env.STEP_WATCH_OPENROUTER_MANAGEMENT_KEY_FILE, 'เครดิต OpenRouter'],
  ] as const) {
    if (!file) continue;
    try {
      const d = await openrouter(path, file);
      const left =
        path === 'key'
          ? (d?.limit_remaining as number | null | undefined)
          : typeof d?.total_credits === 'number' && typeof d?.total_usage === 'number'
            ? d.total_credits - d.total_usage
            : undefined;
      if (typeof left !== 'number') continue; // a key without a limit has nothing to run out of
      const ok = left >= minCredit;
      checks.push({
        key: `money:${path}`,
        ok,
        text: ok ? `${label} เหลือ $${left.toFixed(2)}` : `${label} ใกล้หมด เหลือ $${left.toFixed(2)}`,
      });
      facts.push(`${label} เหลือ $${left.toFixed(2)}`);
    } catch {
      checks.push({ key: `money:${path}`, ok: false, text: `อ่าน${label}จาก OpenRouter ไม่ได้` });
    }
  }
  if (env.STEP_WATCH_AI_DATA_ROOT && env.STEP_WATCH_AI_CONFIG) {
    const { budgetSpend, configFile } = await import('../ai-proxy/config.ts');
    const { monthOf, UsageLedger } = await import('../ai-proxy/ledger.ts');
    const { readBudget, withBudget } = await import('../ai-proxy/budget.ts');
    const fileConfig = await configFile(resolve(env.STEP_WATCH_AI_CONFIG))();
    // The budget set on the web admin page counts first, as in the gateway.
    const saved = await readBudget(resolve(env.STEP_WATCH_AI_DATA_ROOT, 'ai-budget.json'))
      .read()
      .catch(() => undefined);
    const config = saved ? withBudget(fileConfig, saved) : fileConfig;
    const totals = await new UsageLedger(resolve(env.STEP_WATCH_AI_DATA_ROOT)).totals(monthOf(now));
    const budget = config.budget.orgMonthlyUsd;
    // Test accounts have a cap of their own (budget.testing); the alert is about the staff's money.
    const spent = budgetSpend(config, totals).staffUsd;
    const share = budget ? spent / budget : 0;
    const limit = num(env.STEP_WATCH_BUDGET_PCT, 80) / 100;
    const thb = config.budget.thbPerUsd
      ? ` ≈${Math.round(spent * config.budget.thbPerUsd).toLocaleString('th-TH')} บาท`
      : '';
    const line = `งบ AI เดือนนี้ใช้ $${spent.toFixed(2)}${thb} จาก $${budget.toFixed(2)} (${pct(share)})`;
    checks.push({ key: 'money:budget', ok: share < limit, text: share < limit ? line : `ใกล้ชนงบ: ${line}` });
    facts.push(line);
  }
  return { checks, facts };
}

async function upsCheck(env: Env): Promise<Check[]> {
  if (!env.STEP_WATCH_UPS) return [];
  const out = await run('upsc', [env.STEP_WATCH_UPS, 'ups.status']).then(
    (r) => r.stdout.trim(),
    () => '',
  );
  if (!out) return [{ key: 'ups', ok: false, text: 'อ่านสถานะ UPS ไม่ได้' }];
  const onBattery = /\bOB\b/.test(out);
  const low = /\bLB\b/.test(out);
  return [
    {
      key: 'ups',
      ok: !onBattery,
      text: !onBattery ? 'ไฟจากปลั๊กปกติ' : low ? 'ไฟดับ แบต UPS ใกล้หมด' : 'ไฟดับ กำลังใช้แบต UPS',
    },
  ];
}

async function send(env: Env, text: string) {
  const tokenFile = env.STEP_WATCH_TELEGRAM_TOKEN_FILE;
  const chat = env.STEP_WATCH_TELEGRAM_CHAT_ID;
  if (!tokenFile || !chat)
    throw new Error('ต้องตั้ง STEP_WATCH_TELEGRAM_TOKEN_FILE และ STEP_WATCH_TELEGRAM_CHAT_ID');
  const token = (await readFile(tokenFile, 'utf8')).trim();
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Telegram ตอบ ${res.status}`);
}

async function loadState(file: string): Promise<WatchState> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as WatchState;
  } catch {
    return { checks: {} };
  }
}

async function saveState(file: string, state: WatchState) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(`${file}.tmp`, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

async function main() {
  const env = process.env;
  const args = new Set(process.argv.slice(2));
  const machine = env.STEP_WATCH_NAME ?? 'เครื่องเว็บ';
  if (args.has('--test')) {
    await send(env, `✅ ${machine}: ตัวเฝ้าระบบส่งข้อความได้แล้ว`);
    console.log('ส่งข้อความทดสอบแล้ว');
    return;
  }
  const stateFile = env.STEP_WATCH_STATE ?? join(homedir(), '.local/state/step-watchdog/state.json');
  const prev = await loadState(stateFile);
  const now = Date.now();
  const units = await unitChecks(env, prev);
  const runs = await runFailures(env, now).catch(() => ({ checks: [], facts: [] }));
  const money = await moneyChecks(env, now).catch(() => ({ checks: [], facts: [] }));
  const results = [
    ...(await httpChecks(env)),
    ...units.checks,
    ...diskChecks(env),
    ...machineChecks(env),
    ...(await runtimeCheck(env)),
    ...backupChecks(env),
    ...runs.checks,
    ...money.checks,
    ...(await upsCheck(env)),
  ];
  const policy: Policy = {
    failAfter: num(env.STEP_WATCH_FAIL_AFTER, 2),
    repeatMs: num(env.STEP_WATCH_REPEAT_H, 6) * hour,
    summaryHour: num(env.STEP_WATCH_SUMMARY_HOUR, 8),
    timeZone: env.STEP_WATCH_TZ ?? 'Asia/Bangkok',
  };
  const decision = evaluate(prev, results, now, policy);
  const outgoing: string[] = [];
  const alert = message(machine, [...decision.problems, ...units.events], decision.fixed);
  if (alert) outgoing.push(alert);
  if (decision.summaryDue) outgoing.push(summary(machine, results, [...runs.facts, ...money.facts]));
  if (args.has('--dry-run')) {
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.key}: ${r.text}`);
    for (const m of outgoing) console.log(`\n--- จะส่ง ---\n${m}`);
    return;
  }
  let sent = true;
  for (const m of outgoing)
    await send(env, m).catch((e: Error) => {
      sent = false;
      console.error('ส่ง Telegram ไม่สำเร็จ:', e.message);
    });
  // If Telegram is down, keep the old state so the same alert is tried again next round.
  await saveState(stateFile, sent ? { ...decision.state, restarts: units.restarts } : prev);
  const bad = results.filter((r) => !r.ok).map((r) => r.key);
  console.log(bad.length ? `ปัญหา: ${bad.join(', ')}` : 'ปกติ');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch((e: Error) => {
    console.error('watchdog', e.message);
    process.exit(1);
  });
