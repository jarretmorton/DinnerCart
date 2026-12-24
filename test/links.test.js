import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readItemLink } from '../web/js/links.js';

test('links to a saved recipe and to a day on the plan', () => {
  assert.deepEqual(readItemLink('#recipe=0a1b2c3d4e5f6071'), { recipe: '0a1b2c3d4e5f6071' });
  assert.deepEqual(readItemLink('#plan=2026-12-28'), { plan: '2026-12-28' });
});

test('anything else is not an item link', () => {
  for (const hash of ['', undefined, '#plan', '#recipes', '#recipe=', '#recipe=a b', '#recipe="><img>', '#plan=monday', '#plan=2026-13-45', '#setup=abc']) {
    assert.equal(readItemLink(hash), null, String(hash));
  }
});
