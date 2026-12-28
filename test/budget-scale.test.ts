// The AI budget sliders' range follows the credit, so a bigger budget never needs a code change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orgReach, personReach, sliderScale } from '../web/src/budget-scale.ts';

test('the slider keeps about 100 round stops at any size', () => {
  assert.deepEqual(sliderScale(50), { min: 1, step: 1, max: 50 });
  assert.deepEqual(sliderScale(101.2), { min: 5, step: 5, max: 105 });
  assert.deepEqual(sliderScale(2_340), { min: 50, step: 50, max: 2_350 });
  for (const reach of [1, 50, 99.5, 100, 480, 1_000, 7_777, 50_000, 100_000]) {
    const { step, max } = sliderScale(reach);
    assert.ok(max >= reach && max / step <= 101 && max > step && max % step === 0, String(reach));
  }
});

test('the organization’s slider reaches the credit, the key limit and the budget set now, under a ceiling', () => {
  assert.equal(orgReach({ capUsd: 10, spentUsd: 3 }), 50);
  assert.equal(orgReach({ capUsd: 10, spentUsd: 3, creditLeft: 497, keyLimit: 10 }), 500);
  assert.equal(orgReach({ capUsd: 10, spentUsd: 3, creditLeft: null, keyLimit: 200 }), 200);
  assert.equal(orgReach({ capUsd: 900, spentUsd: 3, creditLeft: 20 }), 900);
  assert.equal(orgReach({ capUsd: 10, spentUsd: 3, creditLeft: 497, ceilingUsd: 100 }), 100);
});

test('one person’s slider has room above the cap set now but stays within the organization’s budget', () => {
  assert.equal(personReach(10, 3), 10);
  assert.equal(personReach(500, 3), 50);
  assert.equal(personReach(500, 60), 120);
});
