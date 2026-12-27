import test from 'node:test';
import assert from 'node:assert/strict';
import { flow, follow, land, makePile, settle, surfaceAt, sweep } from '../web/src/snow-pile.ts';

test('a pile is rounded at both ends and never grows past its cap', () => {
  const pile = makePile(0, 800, 400, 14, 0);
  assert.equal(pile.caps[0], 0);
  assert.equal(pile.caps[pile.caps.length - 1], 0);
  for (let n = 0; n < 5000; n++) land(pile, Math.random() * 400, 3, 3);
  for (let i = 0; i < pile.heights.length; i++) assert.ok(pile.heights[i] <= pile.caps[i] + 1e-6);
  assert.ok(Math.max(...pile.heights) > 10, 'it does fill up');
  assert.ok(Math.max(...pile.caps) <= 14);
});

test('snow lands where the flake falls and nowhere off the ledge', () => {
  const pile = makePile(100, 500, 200, 10, 0);
  land(pile, 200, 2);
  assert.ok(surfaceAt(pile, 200) > 0);
  assert.equal(surfaceAt(pile, 120), 0);
  assert.equal(surfaceAt(pile, 50), -1);
  assert.equal(surfaceAt(pile, 400), -1);
});

test('settling softens a steep step without making snow', () => {
  const pile = makePile(0, 500, 200, 10, 0);
  for (let n = 0; n < 40; n++) land(pile, 100, 3);
  const before = pile.heights.reduce((a, b) => a + b, 0);
  const peak = Math.max(...pile.heights);
  for (let n = 0; n < 20; n++) settle(pile);
  const after = pile.heights.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(before - after) < 1e-3);
  assert.ok(Math.max(...pile.heights) <= peak);
});

test('a ledge that only moves keeps its snow; a new width starts again', () => {
  const pile = makePile(0, 500, 200, 10, 0.5);
  const kept = follow(pile, 0, 460, 200, () => makePile(0, 460, 200, 10, 0));
  assert.equal(kept, pile);
  assert.equal(kept.top, 460);
  const fresh = follow(pile, 0, 460, 300, () => makePile(0, 460, 300, 10, 0));
  assert.notEqual(fresh, pile);
});

test('the pointer clears the snow it passes through and leaves the rest', () => {
  const pile = makePile(0, 500, 400, 12, 1);
  const before = pile.heights.slice();
  const removed = sweep(pile, 200, 498, 20);
  assert.ok(removed > 0);
  assert.equal(surfaceAt(pile, 200), 0);
  assert.equal(pile.heights[10], before[10], 'far columns untouched');
  assert.equal(sweep(pile, 200, 300, 20), 0, 'a pointer high above does nothing');
});

test('water finds its level without making water', () => {
  const pool = makePile(0, 500, 200, 12, 0, 1, true);
  for (let n = 0; n < 30; n++) land(pool, 100, 3);
  const before = pool.heights.reduce((a, b) => a + b, 0);
  for (let n = 0; n < 400; n++) flow(pool);
  const after = pool.heights.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(before - after) < 1e-2);
  const inner = Array.from(pool.heights.slice(5, -5));
  assert.ok(Math.max(...inner) - Math.min(...inner) < 0.5, 'nearly flat');
});
