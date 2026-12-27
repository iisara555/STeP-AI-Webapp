import test from 'node:test';
import assert from 'node:assert/strict';
import { flakeCount, inSnowSeason, snowWanted } from '../web/src/snow-season.ts';

const day = (text: string) => new Date(text + 'T12:00:00');

test('snow falls from 1 December to 6 January only', () => {
  assert.equal(inSnowSeason(day('2026-11-30')), false);
  assert.equal(inSnowSeason(day('2026-12-01')), true);
  assert.equal(inSnowSeason(day('2026-12-27')), true);
  assert.equal(inSnowSeason(day('2027-01-06')), true);
  assert.equal(inSnowSeason(day('2027-01-07')), false);
  assert.equal(inSnowSeason(day('2027-06-15')), false);
});

test('snow is on by default in season and stays off once turned off', () => {
  assert.equal(snowWanted(null, day('2026-12-27')), true);
  assert.equal(snowWanted('on', day('2026-12-27')), true);
  assert.equal(snowWanted('off', day('2026-12-27')), false);
  assert.equal(snowWanted('on', day('2027-03-01')), false);
});

test('a phone gets fewer flakes than a wide screen, within bounds', () => {
  const phone = flakeCount(390, 844);
  const wide = flakeCount(1920, 1080);
  assert.ok(phone >= 18 && phone < wide);
  assert.ok(wide <= 90);
});
