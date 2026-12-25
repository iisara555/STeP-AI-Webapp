import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunTrace } from '../../harness/desktop/src/types.ts';
import { keepRunStats, RUN_STATS, runStats } from '../src/workspace/run-stats.ts';

const run = (n: number) =>
  ({
    id: `run-${n}`,
    at: new Date(Date.UTC(2026, 11, 25, 0, n)).toISOString(),
    mode: 'chat',
    route: 'ชื่องานที่ไม่ควรเก็บ',
    outcome: 'review',
    ms: 1000 + n,
    steps: [
      {
        label: 'ข้อความที่ไม่ควรเก็บ',
        references: ['เอกสารลับ.pdf'],
        tools: [
          { id: 't1', tool: 'files', ok: true, ms: 5 },
          { id: 't2', tool: 'sheets', ok: false, code: 'ATTACH_UNSUPPORTED', ms: 7 },
        ],
        providerCalls: [
          {
            kind: 'answer',
            outcome: 'completed',
            ms: 900,
            ttftMs: 300,
            inputEstimate: 10,
            usage: { input: 100, output: 20, total: 120, cachedInput: 60 },
            rounds: [{ ms: 400, ttftMs: 300, tools: 2, input: 50, output: 5 }],
          },
        ],
      },
    ],
  }) as unknown as RunTrace;

test('a run leaves numbers only: times, tokens, rounds and failed tools', () => {
  const stats = runStats(run(1));
  assert.deepEqual(stats.calls, [
    {
      kind: 'answer',
      outcome: 'completed',
      ms: 900,
      ttftMs: 300,
      input: 100,
      output: 20,
      cached: 60,
      rounds: [{ ms: 400, ttftMs: 300, tools: 2, input: 50, output: 5 }],
    },
  ]);
  assert.deepEqual([stats.tools, stats.toolMs, stats.failed], [2, 12, ['sheets:ATTACH_UNSUPPORTED']]);
  assert.doesNotMatch(JSON.stringify(stats), /[ก-๙]|run-1/);
});

test('the file keeps the newest runs once it is full', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'run-stats-'));
  try {
    for (let n = 0; n < 30; n++) await keepRunStats(dir, [run(n)], 4_000);
    const text = await readFile(join(dir, RUN_STATS), 'utf8');
    const lines = text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.ok(text.length <= 4_000 && lines.length > 3);
    assert.equal(lines.at(-1).ms, 1029);
    await keepRunStats(join(dir, 'missing'), [run(1)]); // never fails a run
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
