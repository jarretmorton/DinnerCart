// The Gemini client shared with Rock ID and Addonaut (web/js/gemini.js).
// These tests cover all three apps' copies, which are kept identical.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MODEL, GeminiError, createGemini, explainError, forgetKey, listModels, loadKey, loadModel, makeSetupLink,
  maskKey, msUntilMidnightPacific, parseJson, readSetupLink, retryDelayMs, saveKey, saveModel, testGemini, waitText,
} from '../web/js/gemini.js';

const reply = (text, extra = {}) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, ...extra }] }), { status: 200 });
const ok = () => reply('{"ok":true}');
const modelOf = (url) => decodeURIComponent(url.split('/models/')[1].split(':')[0]);
const err = (status, error) => new Response(JSON.stringify({ error: { code: status, ...error } }), { status });
// The free tier's daily-limit answer, as Gemini sends it.
const dailyLimit = () => err(429, {
  message: 'You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20',
  details: [
    { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] },
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '14389.4s' },
  ],
});

// A localStorage stand-in for the storage helpers.
function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  globalThis.localStorage = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
  return m;
}
const KEY = 'AIzaSyA-0123456789abcdefghijklmnopqrstu';

test('Flash-Lite by default, the key in a header, never the URL', async () => {
  const seen = [];
  const g = createGemini({ apiKey: KEY, fetchImpl: async (url, init) => { seen.push({ url, init }); return ok(); } });
  assert.equal(g.model, 'gemini-flash-lite-latest');
  assert.deepEqual(await g.json('p', { type: 'OBJECT' }), { ok: true });
  assert.equal(modelOf(seen[0].url), DEFAULT_MODEL);
  assert.ok(!seen[0].url.includes(KEY));
  assert.equal(seen[0].init.headers['x-goog-api-key'], KEY);
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(body.generationConfig.maxOutputTokens, 8192, 'room for thinking as well as the answer');
  assert.deepEqual(body.generationConfig.responseSchema, { type: 'OBJECT' });
  assert.throws(() => createGemini({}), /Add your Gemini API key in Settings/);
});

test('parts (a photo) and a system prompt pass straight through; no schema is fine', async () => {
  let body;
  const g = createGemini({ apiKey: KEY, model: 'gemini-x', fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return ok(); } });
  const parts = [{ text: 'what rock?' }, { inline_data: { mime_type: 'image/jpeg', data: 'AAAA' } }];
  await g.json(parts, null, { system: 'be brief', temperature: 1 });
  assert.deepEqual(body.contents[0].parts, parts);
  assert.equal(body.systemInstruction.parts[0].text, 'be brief');
  assert.equal(body.generationConfig.temperature, 1);
  assert.ok(!('responseSchema' in body.generationConfig));
});

test('nothing switches models: a used-up daily limit is reported, with when it resets', async () => {
  const called = [];
  const g = createGemini({ apiKey: KEY, fetchImpl: async (url) => { called.push(modelOf(url)); return dailyLimit(); } });
  await assert.rejects(g.json('p'), (e) => e.kind === 'daily' && e.status === 429
    && /free daily limit for gemini-flash-lite-latest is used up\. It resets in about 4 hours\.$/.test(e.message)
    && /limit: 20/.test(e.detail) && e.resetAt > Date.now());
  assert.deepEqual(called, [DEFAULT_MODEL], 'asked once, on the same model');
  const picked = createGemini({ apiKey: KEY, model: 'gemini-pro-x', fetchImpl: async () => dailyLimit() });
  await assert.rejects(picked.json('p'), /used up\. It resets in about 4 hours\. The default model has its own, larger allowance/);
});

test('a model with no free allowance says so', async () => {
  const g = createGemini({ apiKey: KEY, model: 'gemini-9-pro', fetchImpl: async () => err(429, { message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0, model: gemini-9-pro' }) });
  await assert.rejects(g.json('p'), (e) => e.kind === 'no-free' && /gemini-9-pro has no free allowance on this key\. Pick the default model/.test(e.message));
});

test('a per-minute limit and an overloaded server are waited out and retried', async () => {
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => realTimeout(fn, ms > 1000 ? 0 : ms, ...a); // skip the waits
  try {
    let n = 0;
    const g = createGemini({ apiKey: KEY, fetchImpl: async () => (++n === 1 ? err(429, { message: 'Resource exhausted' }) : n === 2 ? err(503, { message: 'overloaded' }) : ok()) });
    assert.deepEqual(await g.json('p'), { ok: true });
    assert.equal(n, 3);
    const always = createGemini({ apiKey: KEY, maxRetries: 1, fetchImpl: async () => err(429, { message: 'Resource exhausted' }) });
    await assert.rejects(always.json('p'), (e) => e.kind === 'limit' && /too many requests from this key\. Wait a minute/.test(e.message));
    const down = createGemini({ apiKey: KEY, maxRetries: 1, fetchImpl: async () => err(500, { message: 'internal' }) });
    await assert.rejects(down.json('p'), /having trouble right now \(error 500\)/);
  } finally {
    globalThis.setTimeout = realTimeout;
  }
});

test('plain errors say what to do, with Google\'s words as detail', async () => {
  const cases = [
    [err(400, { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' }), 'key', /didn't accept this API key\. Check it in Settings/],
    [err(403, { message: 'Permission denied' }), 'key', /didn't accept this API key/],
    [err(400, { status: 'FAILED_PRECONDITION', message: 'User location is not supported for the API use.' }), 'region', /isn't available in this country or region/],
    [err(404, { message: 'models/gemini-old is not found' }), 'model', /doesn't offer gemini-old to this key\. Pick another model in Settings/],
    [err(400, { message: 'Invalid JSON payload' }), 'error', /couldn't answer that request \(error 400\)/],
  ];
  for (const [res, kind, re] of cases) {
    const g = createGemini({ apiKey: KEY, model: 'gemini-old', fetchImpl: async () => res });
    await assert.rejects(g.json('p'), (e) => e.kind === kind && re.test(e.message) && e.detail.length > 0, kind);
  }
  const offline = createGemini({ apiKey: KEY, fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(offline.json('p'), (e) => e.kind === 'network' && /Couldn't reach Gemini/.test(e.message) && e.detail === 'Failed to fetch');
});

test('a request that never answers times out', async () => {
  const hang = (_u, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const timings = [];
  const g = createGemini({ apiKey: KEY, timeoutMs: 30, fetchImpl: hang, onTiming: (t) => timings.push(t) });
  await assert.rejects(g.json('p'), (e) => e.status === 'timeout' && /didn't answer within 0 seconds/.test(e.message));
  assert.equal(timings[0].outcome, 'timeout');
  assert.equal(timings[0].model, DEFAULT_MODEL);
});

test('answers: cut short, blocked, empty, fenced, not JSON', async () => {
  const one = (res, opts = {}) => createGemini({ apiKey: KEY, maxRetries: 0, fetchImpl: async () => res(), ...opts }).json('p');
  await assert.rejects(one(() => reply('{"a":', { finishReason: 'MAX_TOKENS' })), (e) => e.kind === 'length' && /ran out of room/.test(e.message));
  await assert.rejects(one(() => new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }))), /wouldn't answer that \(SAFETY\)/);
  await assert.rejects(one(() => reply('')), (e) => e.kind === 'empty');
  await assert.rejects(one(() => reply('sorry, no')), (e) => e.kind === 'json' && e.detail === 'sorry, no');
  assert.deepEqual(await one(() => reply('```json\n{"a":1}\n```')), { a: 1 });
  // Thought summaries are not part of the answer.
  assert.deepEqual(await one(() => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, text: 'hmm' }, { text: '{"a":2}' }] } }] }))), { a: 2 });
  // An unreadable answer is asked for again while retries are left.
  let n = 0;
  assert.deepEqual(await createGemini({ apiKey: KEY, fetchImpl: async () => (++n === 1 ? reply('nope') : ok()) }).json('p'), { ok: true });
  assert.deepEqual(parseJson('Here you go: {"x": [1]} done'), { x: [1] });
});

test('helpers: waits, reset time, masking', () => {
  assert.equal(retryDelayMs({ error: { details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '42s' }] } }), 42_000);
  assert.equal(retryDelayMs({}, new Headers({ 'retry-after': '3' })), 3000);
  assert.equal(waitText(14_389_000), 'about 4 hours');
  assert.equal(waitText(20 * 60_000), 'about 20 minutes');
  assert.equal(waitText(10_000), 'about 1 minute');
  // 2026-12-25 20:00 UTC is noon in Los Angeles: 12 hours to midnight.
  assert.equal(msUntilMidnightPacific(new Date('2026-12-25T20:00:00Z')), 12 * 3600_000);
  // A daily limit with no wait given resets at midnight Pacific.
  const e = explainError(429, { error: { message: 'Quota exceeded: GenerateRequestsPerDayPerProjectPerModel' } }, 'm', { now: Date.parse('2026-12-25T20:00:00Z') });
  assert.equal(e.kind, 'daily');
  assert.match(e.message, /resets in about 12 hours/);
  // Settings can fix it only when another model, with its own limit, can be picked there.
  assert.equal(e.settings, true);
  assert.equal(explainError(429, { error: { message: 'PerDay' } }, DEFAULT_MODEL).settings, false);
  for (const kind of ['key', 'region', 'model', 'no-free']) assert.equal(new GeminiError('', { kind }).settings, true, kind);
  for (const kind of ['limit', 'busy', 'network', 'json']) assert.equal(new GeminiError('', { kind }).settings, false, kind);
  assert.equal(maskKey(KEY), `AIza…${KEY.slice(-4)}`);
  assert.equal(maskKey(''), '');
});

test('one key for all three apps, moved from where each app kept its own', () => {
  // Rock ID's old key wins over nothing; it is copied, so an app not yet
  // updated still finds its own.
  let m = fakeStorage({ 'rockid.apiKey': KEY });
  assert.equal(loadKey(), KEY);
  assert.equal(m.get('gemini.apiKey'), KEY);
  assert.equal(m.get('rockid.apiKey'), KEY);
  // DinnerCart kept it inside its settings; Addonaut under af_key.
  m = fakeStorage({ 'dinnercart.settings': JSON.stringify({ relayPassword: 'p', geminiKey: KEY }) });
  assert.equal(loadKey(), KEY);
  m = fakeStorage({ af_key: 'sk-ant-old0123456789abcdefghij' });
  assert.equal(loadKey(), '', "an Anthropic key left in Addonaut isn't a Gemini key");
  // Google's newer auth keys start "AQ." and carry over too (v1.53.1 skipped them).
  const AQ = 'AQ.Ab8RN6Kq0123456789abcdefghijklmnop_-XY';
  m = fakeStorage({ 'dinnercart.settings': JSON.stringify({ relayPassword: 'p', geminiKey: AQ }) });
  assert.equal(loadKey('dinnercart'), AQ);
  assert.equal(m.get('gemini.apiKey'), AQ);
  assert.equal(maskKey(AQ), `AQ.A…${AQ.slice(-4)}`);
  // Forget clears the shared key and every old copy, so none comes back.
  m = fakeStorage({ 'gemini.apiKey': KEY, 'rockid.apiKey': KEY, af_key: KEY, 'dinnercart.settings': JSON.stringify({ relayPassword: 'p', geminiKey: KEY }) });
  forgetKey();
  assert.equal(loadKey(), '');
  assert.deepEqual(JSON.parse(m.get('dinnercart.settings')), { relayPassword: 'p' }, "DinnerCart's other settings stay");
  assert.ok(!m.has('rockid.apiKey') && !m.has('af_key'));
  saveKey(`  ${KEY}  `);
  assert.equal(m.get('gemini.apiKey'), KEY, 'trimmed');
  saveKey('');
  assert.ok(!m.has('gemini.apiKey'), 'saving an empty key forgets it');
});

test('each app keeps its own model; the old strong/light settings are cleared', () => {
  const m = fakeStorage({ 'rockid.modelOverride': 'gemini-3.5-flash-lite', af_model: 'gemini-3.8-flash', 'dinnercart.strongPausedUntil': '9' });
  assert.equal(loadModel('rockid'), DEFAULT_MODEL);
  assert.ok(!m.has('rockid.modelOverride'));
  assert.ok(m.has('af_model'), "another app's old setting is that app's to clear");
  saveModel('rockid', 'gemini-9-flash');
  assert.equal(loadModel('rockid'), 'gemini-9-flash');
  assert.equal(loadModel('addonaut'), DEFAULT_MODEL);
  assert.ok(!m.has('af_model'));
  saveModel('rockid', DEFAULT_MODEL);
  assert.ok(!m.has('rockid.geminiModel'), 'the default is stored as nothing, so it follows the default');
  loadModel('dinnercart');
  assert.ok(!m.has('dinnercart.strongPausedUntil'));
});

const LIST = {
  models: [
    { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.8-flash-preview', displayName: 'Gemini 3.8 Flash Preview', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-flash-lite-latest', displayName: 'Gemini Flash-Lite Latest', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3.5-flash-image', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemma-3-4b', supportedGenerationMethods: ['generateContent'] },
  ],
};

test('listModels: aliases, then stable newest first, then previews; no special-purpose models', async () => {
  let pages = 0;
  const fetchImpl = async (url) => {
    pages++;
    return new Response(JSON.stringify(url.includes('pageToken') ? { models: [{ name: 'models/gemini-4-pro', supportedGenerationMethods: ['generateContent'] }] } : { ...LIST, nextPageToken: 't' }));
  };
  const ids = (await listModels({ apiKey: KEY, fetchImpl })).map((x) => x.id);
  assert.equal(pages, 2, 'follows the next page');
  assert.deepEqual(ids, ['gemini-flash-lite-latest', 'gemini-4-pro', 'gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-3.8-flash-preview']);
  await assert.rejects(listModels({ apiKey: 'bad', fetchImpl: async () => err(400, { message: 'API key not valid.' }) }), (e) => e.kind === 'key');
});

test('Test: the key (free), then one request, each a line with Google\'s words when it fails', async () => {
  const fetchImpl = async (url) => (url.includes(':generateContent') ? ok() : new Response(JSON.stringify(LIST)));
  const lines = await testGemini({ apiKey: KEY, fetchImpl });
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((l) => l.ok), [true, true]);
  assert.match(lines[0].text, /^Key accepted: 4 models available to it\.$/);
  assert.match(lines[1].text, /^gemini-flash-lite-latest answered in \d+\.\d s\.$/);

  const missing = await testGemini({ apiKey: KEY, model: 'gemini-old', fetchImpl: async (url) => (url.includes(':generateContent') ? err(404, { message: 'not found' }) : new Response(JSON.stringify(LIST))) });
  assert.deepEqual(missing.map((l) => l.ok), [true, false, false]);
  assert.match(missing[1].text, /gemini-old isn't in this key's list/);
  assert.match(missing[2].detail, /404: not found/);

  const bad = await testGemini({ apiKey: 'bad', fetchImpl: async () => err(400, { message: 'API key not valid.' }) });
  assert.equal(bad.length, 1, "a refused key stops there: no request is spent");
  assert.match(bad[0].text, /didn't accept this API key/);
  assert.deepEqual(await testGemini({ apiKey: '' }), [{ ok: false, text: 'No Gemini key saved yet.' }]);
});

test('setup links: #setup= and URL-safe base64 JSON, empty fields left out', () => {
  const link = makeSetupLink('https://example.github.io/RockID/', { g: KEY, m: '' });
  assert.ok(link.startsWith('https://example.github.io/RockID/#setup='));
  assert.doesNotMatch(link.split('#setup=')[1], /[+/=]/);
  assert.deepEqual(readSetupLink(new URL(link).hash), { g: KEY });
  assert.equal(readSetupLink('#find'), null);
  assert.equal(readSetupLink('#setup=%%%'), null);
});

test('listModels gives up when Google never answers, or stops partway', async () => {
  const hang = (url, { signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)));
  const stall = async (url, { signal }) => ({ ok: true, status: 200, json: () => hang(url, { signal }) });
  for (const fetchImpl of [hang, stall]) {
    await assert.rejects(listModels({ apiKey: KEY, timeoutMs: 20, fetchImpl }), (e) => e.kind === 'timeout' && /didn't answer within/.test(e.message));
  }
});
