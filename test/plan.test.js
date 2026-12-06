import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, cookNames, findSaved, mealFrom, mealsOn, weekDays, weekStart } from '../web/js/plan.js';

test('weeks start on Monday, in local dates', () => {
  assert.equal(weekStart('2026-12-06'), '2026-11-30', 'Sunday belongs to the week before');
  assert.equal(weekStart('2026-12-07'), '2026-12-07');
  assert.equal(weekStart('2026-12-09'), '2026-12-07');
  assert.deepEqual(weekDays('2026-12-28'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29', 'leap day');
  assert.equal(addDays('2026-11-01', 7), '2026-11-08', 'across a clock change');
});

test('mealsOn keeps the order meals were put on a day', () => {
  const meals = [{ id: 'b', date: '2026-12-07', pos: 2 }, { id: 'x', date: '2026-12-08', pos: 0 }, { id: 'a', date: '2026-12-07', pos: 1 }];
  assert.deepEqual(mealsOn(meals, '2026-12-07').map((m) => m.id), ['a', 'b']);
  assert.deepEqual(mealsOn(meals, '2026-12-09'), []);
});

test('cookNames lists each name once, most recent first', () => {
  const meals = [
    { cook: 'Sam', updatedAt: '2026-12-01' },
    { cook: 'alex', updatedAt: '2026-12-03' },
    { cook: ' ', updatedAt: '2026-12-04' },
    { cook: 'Alex', updatedAt: '2026-12-02' },
    { updatedAt: '2026-12-05' },
  ];
  assert.deepEqual(cookNames(meals), ['alex', 'Sam']);
});

const library = [
  { id: 'r1', name: 'Lemon Chicken Orzo', url: 'https://x.example/orzo' },
  { id: 'r2', name: 'Tacos', url: 'https://x.example/tacos' },
];

test('a typed meal links to the saved recipe of that name, or is written in', () => {
  assert.equal(findSaved(library, ' lemon chicken orzo ').id, 'r1');
  assert.equal(findSaved(library, 'Lemon'), null);

  const linked = mealFrom({ title: 'tacos', cook: ' Sam ', date: '2026-12-07' }, library);
  assert.deepEqual(linked, { title: 'Tacos', cook: 'Sam', date: '2026-12-07', recipeUrl: 'https://x.example/tacos', recipeId: 'r2' });

  const written = mealFrom({ title: 'Leftovers', cook: '' }, library, { id: 'm1', date: '2026-12-08' });
  assert.deepEqual(written, { id: 'm1', title: 'Leftovers', cook: null, date: '2026-12-08', recipeUrl: null, recipeId: null });
});

test('editing a linked meal keeps the link unless the name changes', () => {
  const prev = { id: 'm1', date: '2026-12-07', title: 'Old Saved Name', recipeUrl: 'https://x.example/gone', recipeId: 'r9' };
  assert.equal(mealFrom({ title: 'Old Saved Name', cook: 'Sam' }, library, prev).recipeUrl, 'https://x.example/gone');
  assert.equal(mealFrom({ title: 'Pizza night' }, library, prev).recipeUrl, null);
  assert.equal(mealFrom({ title: 'Tacos' }, library, prev).recipeId, 'r2');
});
