import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeKeyboardViewport } from '../web/src/keyboard-viewport.ts';

test('computeKeyboardViewport detects keyboard across Safari, iOS PWA standalone shrink, offsetTop, blur, and rotation', () => {
  // 1. Standard iOS Safari: innerHeight stays 844 while visualViewport.height shrinks to 508.
  const safari = computeKeyboardViewport({
    editableFocused: true,
    viewportHeight: 508,
    viewportWidth: 390,
    viewportOffsetTop: 0,
    viewportScale: 1,
    innerHeight: 844,
    clientHeight: 844,
    baselineHeight: 844,
    baselineWidth: 390,
  });
  assert.equal(safari.open, true);
  assert.equal(safari.height, 508);
  assert.equal(safari.top, 0);

  // 2. iOS Standalone PWA / interactive-widget=resizes-content: innerHeight ALSO shrinks to 508.
  const standalonePwa = computeKeyboardViewport({
    editableFocused: true,
    viewportHeight: 508,
    viewportWidth: 390,
    viewportOffsetTop: 0,
    viewportScale: 1,
    innerHeight: 508,
    clientHeight: 508,
    baselineHeight: 844,
    baselineWidth: 390,
  });
  assert.equal(standalonePwa.open, true);
  assert.equal(standalonePwa.height, 508);

  // 3. iOS scrolled visualViewport offsetTop > 0.
  const scrolled = computeKeyboardViewport({
    editableFocused: true,
    viewportHeight: 508,
    viewportWidth: 390,
    viewportOffsetTop: 120,
    viewportScale: 1,
    innerHeight: 844,
    clientHeight: 844,
    baselineHeight: 844,
    baselineWidth: 390,
  });
  assert.equal(scrolled.open, true);
  assert.equal(scrolled.top, 120);
  assert.equal(scrolled.height, 508);

  // 4. Hardware keyboard (no shrink, no offset).
  const hwKeyboard = computeKeyboardViewport({
    editableFocused: true,
    viewportHeight: 844,
    viewportWidth: 390,
    viewportOffsetTop: 0,
    viewportScale: 1,
    innerHeight: 844,
    clientHeight: 844,
    baselineHeight: 844,
    baselineWidth: 390,
  });
  assert.equal(hwKeyboard.open, false);

  // 5. Blur updates baseline cleanly and closes keyboard state.
  const blurred = computeKeyboardViewport({
    editableFocused: false,
    viewportHeight: 844,
    viewportWidth: 390,
    viewportOffsetTop: 0,
    viewportScale: 1,
    innerHeight: 844,
    clientHeight: 844,
    baselineHeight: 900,
    baselineWidth: 390,
  });
  assert.equal(blurred.open, false);
  assert.equal(blurred.baselineHeight, 844);

  // 6. Rotation resets baselineHeight to landscape height.
  const rotated = computeKeyboardViewport({
    editableFocused: true,
    viewportHeight: 390,
    viewportWidth: 844,
    viewportOffsetTop: 0,
    viewportScale: 1,
    innerHeight: 390,
    clientHeight: 390,
    baselineHeight: 844,
    baselineWidth: 390,
  });
  assert.equal(rotated.open, false);
  assert.equal(rotated.baselineWidth, 844);
  assert.equal(rotated.baselineHeight, 390);
});
