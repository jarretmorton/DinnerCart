import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupName, deviceLibrary, describeChanges, makeBackup, readBackup } from '../web/js/backup.js';

const at = new Date(2026, 11, 26, 9);

test('a backup reads back as it was written', async () => {
  const data = { specimens: [{ id: 'a', note: 'línea\n"x"' }, { id: 'b' }], none: [], prefs: { n: 1 } };
  const read = readBackup('rockid', await makeBackup('rockid', data, at).text());
  assert.deepEqual(read, { app: 'rockid', version: 1, exportedAt: at.toISOString(), ...data });
  assert.equal(backupName('rockid', at), 'rockid-library-2026-12-26.json');
});

test('the wrong file is refused by name', () => {
  const file = (o) => JSON.stringify(o);
  assert.throws(() => readBackup('rockid', '{"app":"rock'), /isn't a Rock ID backup, or it's damaged/);
  assert.throws(() => readBackup('rockid', file({ app: 'addonaut', version: 1 })), /from Addonaut, not Rock ID/);
  for (const other of [{ sources: [], notes: [] }, null, [], { app: 'toString' }]) assert.throws(() => readBackup('rockid', file(other)), /isn't a Rock ID backup\. Nothing/);
  assert.throws(() => readBackup('rockid', file({ app: 'rockid', version: 2 })), /newer Rock ID/);
});

const library = (items) => deviceLibrary({
  key: 'things', noun: 'thing', list: async () => items, valid: (x) => x.ok !== false,
  replace: async (next) => { items.splice(0, items.length, ...next); },
});

test('restore makes the library match the file, and says what that changes', async () => {
  const items = [{ id: 'a', v: 'edited' }, { id: 'same' }, { id: 'new' }];
  const p = await library(items).plan({ things: [{ id: 'a', v: 'old' }, { id: 'same' }, { id: 'b' }, { id: 'c' }, { id: 'd', ok: false }, null] });
  assert.equal(p.holds, '6 things');
  assert.deepEqual(p.changes, ['2 things come back', '1 thing goes back to how it was', '1 thing that isn’t in the backup is deleted']);
  assert.equal(p.loses, true);
  assert.match(p.note, /^2 things .* left out/);
  await p.run();
  assert.deepEqual(items, [{ id: 'a', v: 'old' }, { id: 'same' }, { id: 'b' }, { id: 'c' }]);
  assert.deepEqual((await library(items).plan({ things: [...items] })).changes, []);
  assert.equal((await library([]).plan({ things: items })).loses, false, 'nothing to lose on a new device');
});

test('a damaged file never empties the library', async () => {
  const items = [{ id: 'a' }];
  await assert.rejects(library(items).plan({}), /damaged/);
  await assert.rejects(library(items).plan({ things: [{ id: 'b', ok: false }] }), /Nothing in that backup can be read/);
  assert.deepEqual(describeChanges({ removed: 2 }, 'recipe'), ['2 recipes that aren’t in the backup are deleted']);
});
