// Client for the Cloudflare Worker relay.

export class RelayError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function createRelay({ url, password, fetchImpl = globalThis.fetch.bind(globalThis) }) {
  if (!url) throw new RelayError('Set the relay URL in Config.', 0, 'not_configured');
  const base = url.replace(/\/+$/, '');

  async function call(method, path, body) {
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: { 'x-relay-password': password || '', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new RelayError(`Can't reach the relay (${err.message}). Check the URL and that its ALLOWED_ORIGINS includes this site.`, 0, 'network');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = data.error || {};
      throw new RelayError(e.message || `Relay error ${res.status}`, res.status, e.code, e.details);
    }
    return data;
  }

  return {
    health: () => call('GET', '/health'),
    search: (queries) => call('POST', '/search', { queries }),
    recipe: (url, refresh = false) => call('POST', '/recipe', { url, refresh }),
    products: (terms, locationId) => call('POST', '/kroger/products', { terms, locationId }),
    locations: (zip) => call('GET', `/kroger/locations?zip=${encodeURIComponent(zip)}`),
    cartAdd: (items, modality) => call('POST', '/kroger/cart', { items, modality }),
    krogerStatus: () => call('GET', '/kroger/status'),
    // rating: 'happy' | 'meh' | 'sad', or null to clear it.
    libraryRate: (id, rating) => call('POST', '/library/rating', { id, rating }),
    usuals: () => call('GET', '/usuals'),
    // product null forgets it.
    usualSet: (key, product) => call('PUT', '/usuals', { key, product }),
    oauthStart: (returnTo) => call('POST', '/kroger/oauth/start', { returnTo }),
    krogerDisconnect: () => call('POST', '/kroger/disconnect'),
    library: () => call('GET', '/library'),
    librarySave: (recipe) => call('POST', '/library', { recipe }),
    libraryPicked: (recipes) => call('POST', '/library/picked', { recipes }),
    libraryDelete: (id) => call('DELETE', `/library?id=${encodeURIComponent(id)}`),
    plan: () => call('GET', '/plan'),
    // meal: {id?, date, title, cook, recipeUrl, recipeId, pos}; returns {meal, meals}.
    planSave: (meal) => call('PUT', '/plan', { meal }),
    planDelete: (id) => call('DELETE', `/plan?id=${encodeURIComponent(id)}`),
    // The Home screen widget's private link: {key}, or {key: null} while it's off.
    widgetLink: () => call('GET', '/widget-link'),
    widgetLinkOn: () => call('POST', '/widget-link'),
    widgetLinkOff: () => call('DELETE', '/widget-link'),
    prefs: () => call('GET', '/prefs'),
    prefsUpdate: (prefs) => call('PUT', '/prefs', { prefs }),
  };
}
