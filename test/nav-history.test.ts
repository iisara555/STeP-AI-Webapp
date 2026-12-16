import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canStepBack,
  canStepForward,
  createHistoryState,
  currentNavEntry,
  pushNavEntry,
  stepNavBack,
  stepNavForward,
} from '../web/src/nav-history.ts';

test('nav-history pushes, deduplicates, steps back/forward, and truncates forward stack on new navigation', () => {
  let state = createHistoryState({ page: 'chat', sessionId: null });
  assert.equal(canStepBack(state), false);
  assert.equal(canStepForward(state), false);

  // Duplicate push does nothing.
  state = pushNavEntry(state, { page: 'chat', sessionId: null });
  assert.equal(state.entries.length, 1);

  // Navigate: home -> session A -> settings -> documents.
  state = pushNavEntry(state, { page: 'chat', sessionId: 'sess-a' });
  state = pushNavEntry(state, { page: 'settings', sessionId: 'sess-a' });
  state = pushNavEntry(state, { page: 'documents', sessionId: 'sess-a' });
  assert.equal(state.entries.length, 4);
  assert.equal(canStepBack(state), true);
  assert.equal(canStepForward(state), false);

  // Back twice -> session A.
  state = stepNavBack(state);
  assert.deepEqual(currentNavEntry(state), { page: 'settings', sessionId: 'sess-a' });
  state = stepNavBack(state);
  assert.deepEqual(currentNavEntry(state), { page: 'chat', sessionId: 'sess-a' });
  assert.equal(canStepBack(state), true);
  assert.equal(canStepForward(state), true);

  // Forward once -> settings.
  state = stepNavForward(state);
  assert.deepEqual(currentNavEntry(state), { page: 'settings', sessionId: 'sess-a' });

  // New navigation truncates forward ('documents') and appends 'memory'.
  state = pushNavEntry(state, { page: 'memory', sessionId: 'sess-a' });
  assert.equal(canStepForward(state), false);
  assert.deepEqual(
    state.entries.map((e) => e.page),
    ['chat', 'chat', 'settings', 'memory'],
  );
});

test('nav-history enforces max entry cap cleanly', () => {
  let state = createHistoryState({ page: 'chat', sessionId: null });
  for (let i = 1; i <= 60; i++) {
    state = pushNavEntry(state, { page: 'chat', sessionId: `s-${i}` }, 50);
  }
  assert.equal(state.entries.length, 50);
  assert.equal(state.index, 49);
  assert.equal(currentNavEntry(state)?.sessionId, 's-60');
  assert.equal(state.entries[0]?.sessionId, 's-11');
});
