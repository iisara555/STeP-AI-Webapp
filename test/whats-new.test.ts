import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasUnseen, LATEST_NOTE, noteDate, WEB_RELEASE_NOTES } from '../web/src/whats-new.ts';

test('"มีอะไรใหม่" notes count up by one, newest first, each with a real day and short lines', () => {
  assert.ok(WEB_RELEASE_NOTES.length > 0);
  WEB_RELEASE_NOTES.forEach((note, i) => {
    // The account remembers a number, so a gap or a reused number would hide a note or never clear the dot.
    assert.equal(note.n, WEB_RELEASE_NOTES.length - i, `note ${note.n} is out of order`);
    assert.match(note.date, /^\d{4}-\d\d-\d\d$/);
    assert.ok(!Number.isNaN(Date.parse(note.date + 'T00:00:00Z')), note.date);
    if (i > 0)
      assert.ok(note.date <= WEB_RELEASE_NOTES[i - 1].date, `note ${note.n} is dated after a newer one`);
    assert.ok(note.items.length > 0 && note.items.length <= 8, `note ${note.n} needs 1–8 lines`);
    for (const item of note.items) {
      assert.ok(item.length <= 140, `too long for one line: ${item}`);
      // Staff wording: no code names, environment switches or PR numbers.
      assert.doesNotMatch(item, /`|STEP_|#\d|\b[a-z]+_[a-z]+\b/, item);
    }
  });
  assert.equal(LATEST_NOTE, WEB_RELEASE_NOTES[0].n);
});

test('the dot shows until the newest note has been seen', () => {
  assert.equal(hasUnseen(0), true);
  assert.equal(hasUnseen(LATEST_NOTE - 1), true);
  assert.equal(hasUnseen(LATEST_NOTE), false);
  assert.equal(hasUnseen(LATEST_NOTE + 5), false);
});

test('note days read in Thai, Buddhist year', () => {
  assert.equal(noteDate('2026-12-24'), '24 ธ.ค. 2569');
  assert.equal(noteDate('2027-01-05'), '5 ม.ค. 2570');
});
