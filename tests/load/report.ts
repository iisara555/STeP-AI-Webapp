// Turns one load-test run into summary.json (raw numbers), report.md (tables) and SVG charts.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type Summary = {
  startedAt: string;
  finishedAt: string;
  stopReason: string;
  commit: string;
  harness: string;
  machine: Record<string, unknown>;
  settings: Record<string, any> & { phases: { users: number; seconds: number }[] };
  phaseWindows: { users: number; from: number; to: number }[];
  timings: { name: string; ms: number; status: number; code?: string; at: number; phase: number }[];
  appOpens?: { phase: number; ms: number; at: number }[];
  runs: {
    phase: number;
    at: number;
    kind: string;
    accepted: boolean;
    status?: string;
    code?: string;
    ttftMs?: number;
    totalMs?: number;
    maxGapMs?: number;
    streamComplete?: boolean;
    lost?: boolean;
    lateMs?: number;
    duplicate?: boolean;
  }[];
  samples: {
    at: number;
    memAvailable: number;
    memTotal: number;
    cpuBusy: number;
    load1: number;
    runtimes: number;
    runtimeRss: number;
    aiStreams: number;
    gateway?: {
      rss: number;
      heapUsed: number;
      cpuPercent: number;
      loopP99Ms: number;
      loopMaxMs: number;
      runtimes: { running: number; busy: number; queued: number; starts?: number; evictions?: number };
    };
    watch?: { ok: boolean; ms: number };
  }[];
  correctness: Record<string, number>;
  aiStub: Record<string, number>;
};

const pct = (list: number[], p: number) => {
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
};
const r = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? null
    : Math.round(value * 10 ** digits) / 10 ** digits;
const gb = (bytes: number) => r(bytes / 2 ** 30, 1);
const max = (list: number[]) => (list.length ? Math.max(...list) : null);
const avg = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

/** Webapp overhead only: API calls, not the answer streams (those are external-model time). */
function apiStats(timings: Summary['timings']) {
  const ms = timings.map((t) => t.ms);
  const errors = timings.filter((t) => t.code);
  const codes: Record<string, number> = {};
  for (const t of errors) codes[t.code!] = (codes[t.code!] ?? 0) + 1;
  return {
    calls: timings.length,
    errors: errors.length,
    successRate: timings.length ? r((1 - errors.length / timings.length) * 100, 2) : null,
    p50: r(pct(ms, 0.5)),
    p95: r(pct(ms, 0.95)),
    p99: r(pct(ms, 0.99)),
    max: r(max(ms)),
    codes,
  };
}

function runStats(runs: Summary['runs']) {
  const accepted = runs.filter((x) => x.accepted);
  const done = accepted.filter((x) => x.status === 'done');
  const codes: Record<string, number> = {};
  for (const x of runs) if (x.status !== 'done' && x.code) codes[x.code] = (codes[x.code] ?? 0) + 1;
  const expectedEnd = (x: Summary['runs'][number]) =>
    x.status === 'done' || (x.kind === 'cancel' && x.status === 'cancelled');
  return {
    sent: runs.length,
    accepted: accepted.length,
    refused: runs.length - accepted.length,
    done: done.length,
    cancelled: accepted.filter((x) => x.status === 'cancelled').length,
    failed: accepted.filter((x) => x.status === 'failed').length,
    successRate: runs.length ? r((runs.filter(expectedEnd).length / runs.length) * 100, 2) : null,
    codes,
    ttftP50s: r(
      (pct(
        done.map((x) => x.ttftMs ?? 0),
        0.5,
      ) ?? NaN) / 1000,
      2,
    ),
    ttftP95s: r(
      (pct(
        done.map((x) => x.ttftMs ?? 0),
        0.95,
      ) ?? NaN) / 1000,
      2,
    ),
    answerP50s: r(
      (pct(
        done.map((x) => x.totalMs ?? 0),
        0.5,
      ) ?? NaN) / 1000,
      1,
    ),
    answerP95s: r(
      (pct(
        done.map((x) => x.totalMs ?? 0),
        0.95,
      ) ?? NaN) / 1000,
      1,
    ),
    maxStreamGapP95s: r(
      (pct(
        done.map((x) => x.maxGapMs ?? 0),
        0.95,
      ) ?? NaN) / 1000,
      2,
    ),
    streamIncomplete: done.filter((x) => x.streamComplete === false).length,
    lost: accepted.filter((x) => x.lost).length,
    /** Ended only after the stream wait (3 × the expected answer + 3 min) ran out: slow, not lost. */
    late: accepted.filter((x) => x.lateMs !== undefined).length,
    lateMaxS: r((max(accepted.map((x) => x.lateMs ?? 0)) ?? 0) / 1000, 1),
    duplicates: runs.filter((x) => x.duplicate).length,
  };
}

/** Growth of a running counter per minute between the first and last sample that carry it. */
function perMinute(
  samples: Summary['samples'],
  value: (s: Summary['samples'][number]) => number | undefined,
) {
  const points = samples.filter((s) => value(s) !== undefined);
  if (points.length < 2) return null;
  const first = points[0]!;
  const last = points.at(-1)!;
  const minutes = (last.at - first.at) / 60_000;
  return minutes > 0 ? r((value(last)! - value(first)!) / minutes, 1) : null;
}

function resourceStats(samples: Summary['samples']) {
  const used = samples.map((s) => (s.memTotal - s.memAvailable) / Math.max(1, s.memTotal));
  return {
    cpuAvgPercent: r(avg(samples.map((s) => s.cpuBusy)), 1),
    cpuMaxPercent: r(max(samples.map((s) => s.cpuBusy)), 1),
    memoryUsedMaxPercent: r((max(used) ?? 0) * 100, 1),
    memoryUsedAvgPercent: r((avg(used) ?? 0) * 100, 1),
    memoryLeftMinGb: gb(Math.min(...samples.map((s) => s.memAvailable))),
    load1Max: r(max(samples.map((s) => s.load1)), 1),
    runtimesMax: max(samples.map((s) => s.runtimes)),
    runtimeMemoryMaxGb: gb(max(samples.map((s) => s.runtimeRss)) ?? 0),
    queuedMax: max(samples.map((s) => s.gateway?.runtimes.queued ?? 0)),
    // Churn: runtimes started, and idle ones stopped to free a slot, per minute over the window.
    runtimeStartsPerMin: perMinute(samples, (s) => s.gateway?.runtimes.starts),
    evictionsPerMin: perMinute(samples, (s) => s.gateway?.runtimes.evictions),
    gatewayRssMaxMb: r((max(samples.map((s) => s.gateway?.rss ?? 0)) ?? 0) / 2 ** 20),
    gatewayCpuMaxPercent: r(max(samples.map((s) => s.gateway?.cpuPercent ?? 0)), 1),
    gatewayLoopP99MaxMs: r(max(samples.map((s) => s.gateway?.loopP99Ms ?? 0)), 1),
    gatewayLoopMaxMs: r(max(samples.map((s) => s.gateway?.loopMaxMs ?? 0)), 1),
    aiStreamsMax: max(samples.map((s) => s.aiStreams)),
    productionHealth: samples.some((s) => s.watch)
      ? {
          checks: samples.filter((s) => s.watch).length,
          failures: samples.filter((s) => s.watch && !s.watch.ok).length,
          maxMs: max(samples.filter((s) => s.watch).map((s) => s.watch!.ms)),
        }
      : null,
  };
}

/** The acceptance criteria from the handoff brief, judged on fault-free traffic. */
function acceptance(
  summary: Summary,
  api: ReturnType<typeof apiStats>,
  runs: ReturnType<typeof runStats>,
  res: ReturnType<typeof resourceStats>,
) {
  const injected =
    Object.values(summary.settings.faults ?? {}).some((v) => typeof v === 'number' && v > 0) ||
    summary.settings.crashEverySeconds > 0;
  const rows: [string, string, string | number | null, boolean | null][] = [
    ['Webapp API latency P95', '≤ 500 ms', api.p95, api.p95 === null ? null : api.p95 <= 500],
    [
      'Request success rate (API)',
      '≥ 99.5%',
      api.successRate,
      injected ? null : (api.successRate ?? 0) >= 99.5,
    ],
    ['Run success rate', '≥ 99.5%', runs.successRate, injected ? null : (runs.successRate ?? 0) >= 99.5],
    ['Duplicate submissions', '0', runs.duplicates, runs.duplicates === 0],
    [
      'Cross-user data leakage',
      '0',
      (summary.correctness.isolationLeaks ?? 0) + (summary.correctness.expiredSessionAccepted ?? 0),
      (summary.correctness.isolationLeaks ?? 0) + (summary.correctness.expiredSessionAccepted ?? 0) === 0,
    ],
    ['Lost accepted task references', '0', runs.lost, runs.lost === 0],
    ['Sustained CPU (average)', '< 80%', res.cpuAvgPercent, (res.cpuAvgPercent ?? 0) < 80],
    ['Sustained memory (average)', '< 80%', res.memoryUsedAvgPercent, (res.memoryUsedAvgPercent ?? 0) < 80],
  ];
  return { injected, rows };
}

function chart(
  title: string,
  unit: string,
  series: { name: string; color: string; points: [number, number][] }[],
) {
  const width = 760;
  const height = 260;
  const pad = { left: 56, right: 16, top: 34, bottom: 34 };
  const xs = series.flatMap((s) => s.points.map((p) => p[0]));
  const ys = series.flatMap((s) => s.points.map((p) => p[1]));
  const x0 = Math.min(...xs, 0);
  const x1 = Math.max(...xs, 1);
  const y1 = Math.max(...ys, 1) * 1.1;
  const sx = (x: number) => pad.left + ((x - x0) / (x1 - x0 || 1)) * (width - pad.left - pad.right);
  const sy = (y: number) => height - pad.bottom - (y / y1) * (height - pad.top - pad.bottom);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * y1);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="sans-serif" font-size="11">
<rect width="100%" height="100%" fill="#fff"/>
<text x="${pad.left}" y="18" font-size="13" font-weight="600">${esc(title)}</text>
${ticks
  .map(
    (t) =>
      `<line x1="${pad.left}" x2="${width - pad.right}" y1="${sy(t)}" y2="${sy(t)}" stroke="#e5e5e5"/><text x="${pad.left - 6}" y="${sy(t) + 4}" text-anchor="end" fill="#666">${r(t, t < 10 ? 1 : 0)}</text>`,
  )
  .join('\n')}
<text x="${pad.left - 6}" y="${pad.top - 8}" text-anchor="end" fill="#666">${esc(unit)}</text>
<text x="${width - pad.right}" y="${height - 8}" text-anchor="end" fill="#666">นาที</text>
${[0, 0.5, 1].map((f) => `<text x="${sx(x0 + f * (x1 - x0))}" y="${height - 18}" text-anchor="middle" fill="#666">${r(x0 + f * (x1 - x0), 1)}</text>`).join('')}
${series
  .map(
    (s, i) =>
      `<polyline fill="none" stroke="${s.color}" stroke-width="2" points="${s.points.map(([x, y]) => `${sx(x).toFixed(1)},${sy(y).toFixed(1)}`).join(' ')}"/><text x="${width - pad.right - 140}" y="${18 + i * 0}" dx="${i * 70}" fill="${s.color}">${esc(s.name)}</text>`,
  )
  .join('\n')}
</svg>`;
}

export async function writeReport(summary: Summary, outDir: string) {
  const start = Date.parse(summary.startedAt);
  const minute = (at: number) => (at - start) / 60_000;
  const api = apiStats(summary.timings);
  const runs = runStats(summary.runs);
  const res = resourceStats(summary.samples);
  const opens = (list: { ms: number }[]) => ({
    count: list.length,
    p50: r(
      pct(
        list.map((o) => o.ms),
        0.5,
      ),
    ),
    p95: r(
      pct(
        list.map((o) => o.ms),
        0.95,
      ),
    ),
    max: r(max(list.map((o) => o.ms))),
  });
  const appOpen = opens(summary.appOpens ?? []);
  const phases = summary.phaseWindows.map((w, i) => ({
    phase: i + 1,
    users: w.users,
    minutes: r((w.to - w.from) / 60_000, 1),
    appOpen: opens((summary.appOpens ?? []).filter((o) => o.phase === i)),
    api: apiStats(summary.timings.filter((t) => t.phase === i)),
    runs: runStats(summary.runs.filter((x) => x.phase === i)),
    resources: resourceStats(summary.samples.filter((s) => s.at >= w.from && s.at <= w.to)),
  }));
  const routes = Object.entries(
    summary.timings.reduce<Record<string, Summary['timings']>>(
      (acc, t) => ((acc[t.name] ??= []).push(t), acc),
      {},
    ),
  )
    .map(([name, list]) => ({ name, ...apiStats(list) }))
    .sort((a, b) => b.calls - a.calls);
  const verdict = acceptance(summary, api, runs, res);

  // 30-second buckets for the charts.
  const bucketMs = 30_000;
  const end = Date.parse(summary.finishedAt);
  const buckets: {
    m: number;
    apiP95: number;
    ttftP95: number;
    errors: number;
    calls: number;
    users: number;
  }[] = [];
  for (let from = start; from < end; from += bucketMs) {
    const t = summary.timings.filter((x) => x.at >= from && x.at < from + bucketMs);
    const done = summary.runs.filter((x) => x.at >= from && x.at < from + bucketMs && x.status === 'done');
    const w = summary.phaseWindows.find((p) => from >= p.from && from < p.to);
    buckets.push({
      m: minute(from + bucketMs / 2),
      apiP95:
        pct(
          t.map((x) => x.ms),
          0.95,
        ) ?? 0,
      ttftP95:
        (pct(
          done.map((x) => x.ttftMs ?? 0),
          0.95,
        ) ?? 0) / 1000,
      errors: t.filter((x) => x.code).length,
      calls: t.length,
      users: w?.users ?? 0,
    });
  }
  const sm = summary.samples.map((s) => ({ ...s, m: minute(s.at) }));
  const charts: Record<string, string> = {
    'chart-users-cpu.svg': chart('ผู้ใช้พร้อมกัน และ CPU ทั้งเครื่อง', '% / คน', [
      { name: 'CPU %', color: '#d9480f', points: sm.map((s) => [s.m, s.cpuBusy]) },
      { name: 'ผู้ใช้', color: '#1c7ed6', points: buckets.map((b) => [b.m, b.users]) },
    ]),
    'chart-memory.svg': chart('หน่วยความจำ (GB)', 'GB', [
      {
        name: 'ใช้ทั้งเครื่อง',
        color: '#5f3dc4',
        points: sm.map((s) => [s.m, (s.memTotal - s.memAvailable) / 2 ** 30]),
      },
      { name: 'runtime รวม', color: '#2b8a3e', points: sm.map((s) => [s.m, s.runtimeRss / 2 ** 30]) },
    ]),
    'chart-api-latency.svg': chart('API P95 ต่อ 30 วินาที (ms) — เฉพาะ Webapp ไม่รวมเวลาตอบของ AI', 'ms', [
      { name: 'API P95', color: '#1c7ed6', points: buckets.map((b) => [b.m, b.apiP95]) },
      { name: 'loop P99', color: '#e8590c', points: sm.map((s) => [s.m, s.gateway?.loopP99Ms ?? 0]) },
    ]),
    'chart-ttft.svg': chart('เวลาถึงคำแรก P95 (วินาที) รวม AI จำลอง 1.5 วินาที', 's', [
      { name: 'TTFT P95', color: '#2b8a3e', points: buckets.map((b) => [b.m, b.ttftP95]) },
    ]),
    'chart-runtimes.svg': chart('runtime ที่ทำงาน / คิวรอ', 'จำนวน', [
      {
        name: 'runtime',
        color: '#1c7ed6',
        points: sm.map((s) => [s.m, s.gateway?.runtimes.running ?? s.runtimes]),
      },
      { name: 'คิวรอ', color: '#c92a2a', points: sm.map((s) => [s.m, s.gateway?.runtimes.queued ?? 0]) },
    ]),
  };

  const json = {
    ...summary,
    analysis: { api, appOpen, runs, resources: res, phases, routes, acceptance: verdict },
  };
  const md: string[] = [];
  const row = (cells: unknown[]) =>
    `| ${cells.map((c) => (c === null || c === undefined ? '–' : String(c))).join(' | ')} |`;
  md.push(`# Load test: ${summary.settings.profile} (${summary.settings.description})`, '');
  md.push(`- เริ่ม ${summary.startedAt} · จบ ${summary.finishedAt} · เหตุที่หยุด: ${summary.stopReason}`);
  md.push(`- commit \`${summary.commit}\` · harness \`${summary.harness}\``);
  md.push(
    `- เครื่อง: ${summary.machine.cpus} CPU (${summary.machine.cpuModel}), RAM ${summary.machine.memoryGb} GB, Node ${summary.machine.node}`,
  );
  md.push(
    `- ตั้งค่า: sandbox ${summary.settings.sandbox}, เพดาน runtime ${summary.settings.maxRunning}, คิว ${summary.settings.queueSeconds} วินาที/${summary.settings.maxQueued} คน, AI จำลอง ${summary.settings.tokens} token @ ${summary.settings.tokensPerSecond}/วินาที, token แรก ${summary.settings.firstTokenSeconds} วินาที, พัก ${summary.settings.thinkSeconds} วินาที, time scale ${summary.settings.timeScale}`,
  );
  if (verdict.injected)
    md.push(
      `- **มีการจำลองความล้มเหลว**: ${JSON.stringify(summary.settings.faults)}, crash runtime ทุก ${summary.settings.crashEverySeconds} วินาที`,
    );
  md.push(
    '',
    '## เกณฑ์ยอมรับ',
    '',
    row(['เกณฑ์', 'เป้า', 'วัดได้', 'ผล']),
    row(['---', '---', '---', '---']),
  );
  for (const [name, target, value, ok] of verdict.rows)
    md.push(row([name, target, value, ok === null ? 'ไม่ประเมิน (มี fault)' : ok ? 'ผ่าน' : '**ไม่ผ่าน**']));
  md.push('', '## ตามช่วง', '');
  md.push(
    row([
      'ช่วง',
      'คน',
      'นาที',
      'API calls',
      'API P95 ms',
      'API ok %',
      'runs',
      'done',
      'ปฏิเสธ',
      'TTFT P95 s',
      'ตอบเสร็จ P95 s',
      'CPU avg/max %',
      'RAM ใช้ max %',
      'runtime max',
      'คิว max',
      'start/นาที',
      'ไล่ออก/นาที',
      'loop P99 max ms',
    ]),
  );
  md.push(row(Array(18).fill('---')));
  for (const p of phases)
    md.push(
      row([
        p.phase,
        p.users,
        p.minutes,
        p.api.calls,
        p.api.p95,
        p.api.successRate,
        p.runs.sent,
        p.runs.done,
        p.runs.refused,
        p.runs.ttftP95s,
        p.runs.answerP95s,
        `${p.resources.cpuAvgPercent}/${p.resources.cpuMaxPercent}`,
        p.resources.memoryUsedMaxPercent,
        p.resources.runtimesMax,
        p.resources.queuedMax,
        p.resources.runtimeStartsPerMin ?? '–',
        p.resources.evictionsPerMin ?? '–',
        p.resources.gatewayLoopP99MaxMs,
      ]),
    );
  md.push(
    '',
    '## เปิดแอป (คำขอชุดแรกหลังลงชื่อเข้าใช้ รวม runtime cold start)',
    '',
    '```json',
    JSON.stringify(appOpen),
    '```',
  );
  md.push('', '## งานแชต (runs)', '', '```json', JSON.stringify(runs, null, 2), '```');
  md.push('', '## ความถูกต้อง', '', '```json', JSON.stringify(summary.correctness, null, 2), '```');
  md.push('', '## ทรัพยากร (ทั้งรอบ)', '', '```json', JSON.stringify(res, null, 2), '```');
  md.push(
    '',
    '## API แยกตาม route',
    '',
    row(['route', 'calls', 'errors', 'P50', 'P95', 'P99', 'max', 'codes']),
    row(Array(8).fill('---')),
  );
  for (const x of routes)
    md.push(
      row([
        x.name,
        x.calls,
        x.errors,
        x.p50,
        x.p95,
        x.p99,
        x.max,
        Object.keys(x.codes).length ? JSON.stringify(x.codes) : '',
      ]),
    );
  md.push('', '## AI จำลอง', '', '```json', JSON.stringify(summary.aiStub), '```', '');
  md.push(...Object.keys(charts).map((name) => `![${name}](${name})`), '');

  await writeFile(join(outDir, 'summary.json'), JSON.stringify(json));
  await writeFile(join(outDir, 'report.md'), md.join('\n'));
  for (const [name, svg] of Object.entries(charts)) await writeFile(join(outDir, name), svg);
  return ['summary.json', 'report.md', ...Object.keys(charts)].map((name) => join(outDir, name));
}
