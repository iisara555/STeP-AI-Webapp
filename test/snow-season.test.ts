import test from 'node:test';
import assert from 'node:assert/strict';
import { effectWanted, flakeCount, flakeRadius, hitsLedge, seasonOn } from '../web/src/snow-season.ts';

const day = (text: string) => new Date(text + 'T12:00:00');

test('snow falls from 1 December to 6 January; Songkran water from 10 to 16 April', () => {
  assert.equal(seasonOn(day('2026-11-30')), null);
  assert.equal(seasonOn(day('2026-12-01')), 'snow');
  assert.equal(seasonOn(day('2026-12-27')), 'snow');
  assert.equal(seasonOn(day('2027-01-06')), 'snow');
  assert.equal(seasonOn(day('2027-01-07')), null);
  assert.equal(seasonOn(day('2027-04-09')), null);
  assert.equal(seasonOn(day('2027-04-10')), 'songkran');
  assert.equal(seasonOn(day('2027-04-13')), 'songkran');
  assert.equal(seasonOn(day('2027-04-16')), 'songkran');
  assert.equal(seasonOn(day('2027-04-17')), null);
});

test('a season is on by default and stays off once turned off', () => {
  assert.equal(effectWanted('snow', null), true);
  assert.equal(effectWanted('snow', 'on'), true);
  assert.equal(effectWanted('snow', 'off'), false);
  assert.equal(effectWanted('songkran', null), true);
  assert.equal(effectWanted(null, 'on'), false);
});

test('a phone gets fewer flakes than a wide screen, and water fewer drops than snow', () => {
  const phone = flakeCount(390, 844);
  const wide = flakeCount(1920, 1080);
  assert.ok(phone >= 30 && phone < wide);
  assert.ok(wide <= 150);
  assert.ok(flakeCount(1920, 1080, 'songkran') < wide);
});

test('near flakes land on the message box for both fine snow and Songkran drops', () => {
  assert.equal(hitsLedge(flakeRadius(0.1, 'snow'), 'snow'), false);
  assert.equal(hitsLedge(flakeRadius(0.5, 'snow'), 'snow'), true);
  assert.equal(hitsLedge(flakeRadius(0.99, 'snow'), 'snow'), true);
  assert.equal(hitsLedge(flakeRadius(0.1, 'songkran'), 'songkran'), false);
  assert.equal(hitsLedge(flakeRadius(0.5, 'songkran'), 'songkran'), true);
});
