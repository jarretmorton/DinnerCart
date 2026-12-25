import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dinnersForWidget, widgetLink } from '../web/js/widget-send.js';

const library = [{ id: 'orzo1', url: 'https://x.example/orzo', totalMinutes: 35 }];
const meals = [
  { id: 'c', date: '2026-12-25', title: 'Ham', pos: 2 },
  { id: 'b', date: '2026-12-25', title: 'Lemon orzo', cook: 'Sam', pos: 1, recipeUrl: 'https://x.example/orzo', recipeId: 'orzo1' },
  { id: 'a', date: '2026-12-20', title: 'Last Sunday', pos: 1 },
  { id: 'd', date: '2026-12-21', title: 'Monday', pos: 1, recipeUrl: 'https://x.example/removed', recipeId: 'gone' },
  { id: 'e', date: '2027-01-17', title: 'Last day', pos: 1 },
  { id: 'f', date: '2027-01-18', title: 'Too far', pos: 1 },
];

test('from Monday, 4 weeks, in order, with only what the widget shows', () => {
  const list = dinnersForWidget(meals, library, '2026-12-25');
  assert.equal(list.app, 'DinnerCart');
  assert.equal(list.schema, 1);
  assert.deepEqual(list.meals.map((m) => m.title), ['Monday', 'Lemon orzo', 'Ham', 'Last day']);
  assert.deepEqual(list.meals[1], { date: '2026-12-25', title: 'Lemon orzo', cook: 'Sam', recipeId: 'orzo1', minutes: 35 });
  assert.equal(list.meals[0].recipeId, null, 'a recipe no longer saved is not linked');
});

test('a new day in the same week is not a change', () => {
  assert.deepEqual(dinnersForWidget(meals, library, '2026-12-21'), dinnersForWidget(meals, library, '2026-12-27'));
});

test('the link carries the list, accents and all', () => {
  const list = { app: 'DinnerCart', schema: 1, meals: [{ date: '2026-12-25', title: 'Crème brûlée “ñ” 日本 🍋' }] };
  const link = widgetLink(list, true);
  const [, data] = /^intent:\/\/dinnercart\?say=1&d=([\w-]+)#Intent;scheme=droidwidgets;package=com\.jarretmorton\.obsidianwidget;end$/.exec(link);
  assert.deepEqual(JSON.parse(Buffer.from(data, 'base64url').toString('utf8')), list);
  assert.ok(!widgetLink(list).includes('say='));
});
