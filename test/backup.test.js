import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupName, deviceLibrary, makeBackup, readBackup } from '../web/js/backup.js';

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

const library = (items, save) => deviceLibrary({
  key: 'things', noun: 'thing', list: async () => items, valid: (x) => x.ok !== false,
  save: save || (async (x) => { items.push(x); }),
});

test('restore adds what is missing and leaves the rest alone', async () => {
  const items = [{ id: 'a', v: 'mine' }, { id: 'new' }];
  const p = await library(items).plan({ things: [{ id: 'a', v: 'old' }, { id: 'b' }, { id: 'c', ok: false }, null] });
  assert.equal(p.holds, '4 things');
  assert.deepEqual(p.adds, ['1 thing']);
  assert.match(p.note, /^2 things .* skipped/);
  assert.equal(await p.run(), 'Restored 1 thing.');
  assert.deepEqual(items, [{ id: 'a', v: 'mine' }, { id: 'new' }, { id: 'b' }]);
  assert.deepEqual((await library(items).plan({ things: [{ id: 'b' }] })).adds, []);
});

test('running out of space says how far it got', async () => {
  const items = [];
  const p = await library(items, async (x) => { if (items.length) throw new Error('quota'); items.push(x); }).plan({ things: [{ id: 'a' }, { id: 'b' }] });
  await assert.rejects(p.run(), /Restored 1 of 2 things/);
});
