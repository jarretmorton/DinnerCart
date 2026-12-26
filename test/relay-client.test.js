// The app's side of the relay (web/js/relay.js): time limits and errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRelay } from '../web/js/relay.js';

const hang = (url, { signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)));
const stall = async (url, { signal }) => ({ ok: true, status: 200, json: () => hang(url, { signal }) });
const make = (fetchImpl) => createRelay({ url: 'https://relay.test/', password: 'p', fetchImpl, timeoutMs: 20 });

test('a relay that never answers, or stops partway, ends in a timeout', async () => {
  for (const fetchImpl of [hang, stall]) {
    await assert.rejects(make(fetchImpl).library(), (e) => e.code === 'timeout' && /didn't answer within .* Try again/.test(e.message));
  }
});

test('a change that ran out of time says it may have gone through', async () => {
  const relay = make(hang);
  await assert.rejects(relay.cartAdd([], 'PICKUP'), /already be in your Fred Meyer cart/);
  await assert.rejects(relay.planSave({}), /may still have gone through/);
  await assert.rejects(relay.restore({}), /again is safe/);
  await assert.rejects(relay.restore({ dryRun: true }), /Nothing was changed/);
});

test('answers and errors come through as before', async () => {
  assert.deepEqual(await make(async () => new Response('{"meals":[]}')).plan(), { meals: [] });
  await assert.rejects(make(async () => new Response('{"error":{"code":"bad","message":"No."}}', { status: 400 })).plan(), (e) => e.code === 'bad' && e.message === 'No.' && e.status === 400);
  await assert.rejects(make(async () => { throw new TypeError('Failed to fetch'); }).plan(), (e) => e.code === 'network');
});
