import assert from 'node:assert/strict';
import test from 'node:test';
import { selectMemories, type Memory } from '../packages/harness-core/src/index.ts';
import { costOf } from '../server/src/ai-proxy/proxy.ts';

function makeMemory(
  partial: Partial<Memory> & { id: string; title: string; body: string; kind: Memory['kind'] },
): Memory {
  return {
    tenant_id: 't1',
    owner_id: 'u1',
    workspace_id: null,
    visibility: 'private',
    confirmed: true,
    origin: 'user',
    expires_at: null,
    created_at: '2026-12-09T00:00:00Z',
    ...partial,
  };
}

test('PERF-005: selectMemories combines preference/feedback base score with query term hits', () => {
  const rows: Memory[] = [
    makeMemory({
      id: 'm1',
      kind: 'preference',
      title: 'รูปแบบทั่วไป',
      body: 'ชอบให้สรุปสั้นกระชับ',
    }),
    makeMemory({
      id: 'm2',
      kind: 'preference',
      title: 'รูปแบบเอกสาร TOR งบประมาณ',
      body: 'เวลาร่าง TOR งบประมาณให้ใส่ตารางราคากลางเสมอ',
    }),
    makeMemory({
      id: 'm3',
      kind: 'feedback',
      title: 'ข้อแก้ไขที่เคยแจ้ง',
      body: 'อย่าลืมใส่เลขที่เอกสารอ้างอิงทุกครั้ง',
    }),
    makeMemory({
      id: 'm4',
      kind: 'reference',
      title: 'ไม่เกี่ยวข้อง',
      body: 'ข้อมูลงานกีฬาประจำปี',
    }),
  ];

  const picked = selectMemories(rows, 'ช่วยร่าง TOR งบประมาณพร้อมราคากลาง', 'private');
  // m2 (preference base 2 + matching terms) MUST outrank m1 (preference base 2 + 0 terms).
  assert.equal(picked[0].id, 'm2');
  // m3 (feedback base 1) MUST still be retained even without exact query term overlap.
  assert.ok(picked.some((m) => m.id === 'm3'));
  // Unrelated reference memory (base 0 + 0 hits) is excluded.
  assert.ok(!picked.some((m) => m.id === 'm4'));
});

test('PERF-007: ai-proxy costOf applies optional cachedInput discount in fallback pricing', () => {
  const discounted = costOf(
    { price: { input: 2.0, output: 8.0, cachedInput: 0.2 } },
    {
      prompt_tokens: 100_000,
      completion_tokens: 10_000,
      prompt_tokens_details: { cached_tokens: 80_000 },
    },
  );
  // 20k uncached * $2/1M = $0.04; 80k cached * $0.2/1M = $0.016; 10k output * $8/1M = $0.08 => $0.136
  assert.equal(discounted.costSource, 'price');
  assert.equal(discounted.cachedTokens, 80_000);
  assert.equal(discounted.costUsd, 0.136);

  // Without cachedInput configured, falls back cleanly to standard input rate.
  const standard = costOf(
    { price: { input: 2.0, output: 8.0 } },
    {
      prompt_tokens: 100_000,
      completion_tokens: 10_000,
      prompt_tokens_details: { cached_tokens: 80_000 },
    },
  );
  assert.equal(standard.costUsd, 0.28);
});
