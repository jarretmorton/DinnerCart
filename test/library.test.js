import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIBRARY_MAX, fullnessNote, groupByRecency, lastActivity, recencyGroup, wouldDrop } from '../web/js/library.js';
import { LIBRARY_MAX as RELAY_MAX } from '../relay/src/store.js';

// Wednesday Oct 21 2026, local time; this week starts Monday Oct 19.
const now = new Date(2026, 9, 21, 12);
const at = (y, m, d, h = 12) => new Date(y, m, d, h).toISOString();

test('recencyGroup buckets by calendar week, then 30 days', () => {
  assert.equal(recencyGroup(at(2026, 9, 19, 0), now), 'This week', 'Monday starts the week');
  assert.equal(recencyGroup(at(2026, 9, 21), now), 'This week');
  assert.equal(recencyGroup(at(2026, 9, 18, 23), now), 'Last week', 'the Sunday before is last week');
  assert.equal(recencyGroup(at(2026, 9, 12), now), 'Last week', 'previous Monday');
  assert.equal(recencyGroup(at(2026, 9, 11), now), 'Last 30 days');
  // On a Sunday, the week began the previous Monday.
  assert.equal(recencyGroup(at(2026, 9, 19), new Date(2026, 9, 25, 12)), 'This week');
  assert.equal(recencyGroup(at(2026, 8, 22), now), 'Last 30 days');
  assert.equal(recencyGroup(at(2026, 8, 20), now), 'Older');
  assert.equal(recencyGroup(undefined, now), 'Older');
});

test('groupByRecency uses the latest of save or pick, newest first, skips empty groups', () => {
  const recipes = [
    { name: 'old save, picked today', savedAt: at(2026, 5, 1), lastPickedAt: at(2026, 9, 21) },
    { name: 'saved this week', savedAt: at(2026, 9, 20) },
    { name: 'ancient', savedAt: at(2025, 1, 1) },
  ];
  assert.equal(lastActivity(recipes[0]), at(2026, 9, 21));
  const groups = groupByRecency(recipes, now);
  assert.deepEqual(groups.map((g) => g.title), ['This week', 'Older']);
  assert.deepEqual(groups[0].recipes.map((r) => r.name), ['old save, picked today', 'saved this week']);
});

test('warns before the library is full, and counts what saving would drop', () => {
  assert.equal(LIBRARY_MAX, RELAY_MAX, 'the app and the relay agree on the limit');
  assert.equal(fullnessNote(449), '');
  assert.match(fullnessNote(450), /^450 of 500/);
  assert.match(fullnessNote(500), /^Save is full/);
  const full = Array.from({ length: 499 }, (_, i) => ({ url: `u${i}` }));
  assert.equal(wouldDrop(full, ['new']), 0);
  assert.equal(wouldDrop(full, ['new', 'new2', 'new2', 'u1']), 1);
  assert.equal(wouldDrop([...full, { url: 'last' }], ['u1']), 0, 'saving one again drops nothing');
  assert.equal(wouldDrop(null, ['new']), 0);
});
