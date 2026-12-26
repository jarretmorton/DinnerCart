// Client for the Cloudflare Worker relay.

export class RelayError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// How long to wait for the relay. Most calls are a quick lookup; the slow ones
// wait on other sites (recipe pages, Kroger, a few terms at a time) or, for a
// restore, write the whole library.
const QUICK_MS = 30_000;
const PAGES_MS = 60_000;
const SLOW_MS = 120_000;
const MAYBE_DONE = 'The change may still have gone through, so check before trying again.';

export function createRelay({ url, password, fetchImpl = globalThis.fetch.bind(globalThis), timeoutMs }) {
  if (!url) throw new RelayError('Set the relay URL in Settings.', 0, 'not_configured');
  const base = url.replace(/\/+$/, '');

  // One request, given up on after ms (timeoutMs overrides it, for tests).
  // late: what to add when it ran out of time, for calls that change something.
  async function call(method, path, body, { ms = QUICK_MS, late = '' } = {}) {
    const limit = timeoutMs ?? ms;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), limit);
    let res;
    let data;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: { 'x-relay-password': password || '', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      data = await res.json().catch((err) => { if (ctrl.signal.aborted) throw err; return {}; });
    } catch (err) {
      if (ctrl.signal.aborted) {
        throw new RelayError([`The relay didn't answer within ${Math.round(limit / 1000)} seconds.`, late || 'Try again in a moment.'].join(' '), 0, 'timeout');
      }
      throw new RelayError(`Can't reach the relay (${err.message}). Check the URL and that its ALLOWED_ORIGINS includes this site.`, 0, 'network');
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const e = data.error || {};
      throw new RelayError(e.message || `Relay error ${res.status}`, res.status, e.code, e.details);
    }
    return data;
  }

  return {
    health: () => call('GET', '/health'),
    search: (queries) => call('POST', '/search', { queries }, { ms: PAGES_MS }),
    recipe: (url, refresh = false) => call('POST', '/recipe', { url, refresh }, { ms: PAGES_MS }),
    products: (terms, locationId) => call('POST', '/kroger/products', { terms, locationId }, { ms: SLOW_MS }),
    locations: (zip) => call('GET', `/kroger/locations?zip=${encodeURIComponent(zip)}`),
    cartAdd: (items, modality) => call('POST', '/kroger/cart', { items, modality }, {
      ms: SLOW_MS,
      late: 'Some or all of the products may already be in your Fred Meyer cart, so look there before sending again.',
    }),
    krogerStatus: () => call('GET', '/kroger/status'),
    // rating: 'happy' | 'meh' | 'sad', or null to clear it.
    libraryRate: (id, rating) => call('POST', '/library/rating', { id, rating }, { late: MAYBE_DONE }),
    usuals: () => call('GET', '/usuals'),
    // product null forgets it.
    usualSet: (key, product) => call('PUT', '/usuals', { key, product }, { late: MAYBE_DONE }),
    oauthStart: (returnTo) => call('POST', '/kroger/oauth/start', { returnTo }),
    krogerDisconnect: () => call('POST', '/kroger/disconnect', undefined, { late: MAYBE_DONE }),
    library: () => call('GET', '/library'),
    librarySave: (recipe) => call('POST', '/library', { recipe }, { late: MAYBE_DONE }),
    libraryPicked: (recipes) => call('POST', '/library/picked', { recipes }, { late: MAYBE_DONE }),
    libraryDelete: (id) => call('DELETE', `/library?id=${encodeURIComponent(id)}`, undefined, { late: MAYBE_DONE }),
    plan: () => call('GET', '/plan'),
    // meal: {id?, date, title, cook, recipeUrl, recipeId, pos}; returns {meal, meals}.
    planSave: (meal) => call('PUT', '/plan', { meal }, { late: MAYBE_DONE }),
    planDelete: (id) => call('DELETE', `/plan?id=${encodeURIComponent(id)}`, undefined, { late: MAYBE_DONE }),
    // backup: {recipes, meals, prefs, usuals, dryRun}; returns {changes, recipes, meals, prefs, usuals}
    // (dryRun: only {changes}, and nothing is written).
    restore: (backup) => call('POST', '/restore', backup, {
      ms: SLOW_MS,
      late: backup.dryRun ? 'Nothing was changed. Try again in a moment.' : 'The restore may still have gone through. Restoring the same backup again is safe.',
    }),
    prefs: () => call('GET', '/prefs'),
    prefsUpdate: (prefs) => call('PUT', '/prefs', { prefs }, { late: MAYBE_DONE }),
  };
}
