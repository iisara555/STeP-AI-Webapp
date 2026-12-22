import test from 'node:test';
import assert from 'node:assert/strict';
import { bumpStat, pruneStats, summarizeStats, unbumpStat } from '../src/gateway/assistant-stats.ts';

const day = 86_400_000;
const now = Date.parse('2026-12-22T03:00:00Z');

test('counts per kind add up over the last 7 days, across people', () => {
  const a = {};
  bumpStat(a, now, 'email-reply', 'shown', 3);
  bumpStat(a, now, 'email-reply', 'acted');
  bumpStat(a, now - 2 * day, 'email-reply', 'dismissed');
  bumpStat(a, now - 10 * day, 'email-reply', 'shown', 50); // outside the window
  const b = {};
  bumpStat(b, now, 'meeting-prep', 'shown', 2);
  bumpStat(b, now, 'meeting-prep', 'snoozed');
  const summary = summarizeStats([a, b, {}], now, 7);
  assert.equal(summary.people, 2);
  const mail = summary.kinds.find((k) => k.kind === 'email-reply')!;
  assert.deepEqual(
    { shown: mail.shown, acted: mail.acted, dismissed: mail.dismissed },
    { shown: 3, acted: 1, dismissed: 1 },
  );
  assert.equal(summary.kinds.find((k) => k.kind === 'meeting-prep')!.snoozed, 1);
});

test('undo takes a count back but never below zero', () => {
  const s = {};
  bumpStat(s, now, 'task-due', 'dismissed');
  unbumpStat(s, now, 'task-due', 'dismissed');
  unbumpStat(s, now, 'task-due', 'dismissed');
  assert.equal(summarizeStats([s], now).kinds.find((k) => k.kind === 'task-due')?.dismissed ?? 0, 0);
});

test('old days are dropped so the file stays small', () => {
  const s: Record<string, unknown> = {};
  bumpStat(s as never, now - 40 * day, 'overlap', 'shown');
  bumpStat(s as never, now, 'overlap', 'shown');
  pruneStats(s as never, now);
  assert.equal(Object.keys(s).length, 1);
});
