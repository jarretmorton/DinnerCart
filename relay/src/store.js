// Workers KV helpers. One namespace (binding: DC_KV) holds everything,
// separated by key prefix:
//   kroger:user        Fred Meyer account tokens (shared household cart)
//   kroger:app         client-credentials token for product search
//   oauth:state:<s>    pending OAuth logins (10 minute TTL)
//   brave:<hash>       cached search results (7 days)
//   recipe:<hash>      cached parsed recipes (30 days), or a "none" marker
//   products:<hash>    cached Kroger product searches per store + term (6 hours)
//   library            saved recipe library (one JSON array, with each recipe's Cook steps)
//   prefs              shared household preferences (store, pantry, rating floor, daily ideas, ...)
//   usuals             the product the household chose for each shopping item, by item name
//   plan               the meal plan: dinners by day, each a saved recipe or written in
import { HttpError, sha256Hex } from './http.js';

export const DAY = 86400;

export function kv(env) {
  if (!env.DC_KV) throw new HttpError(500, 'not_configured', 'KV namespace binding DC_KV is missing.');
  return env.DC_KV;
}

export async function getJson(env, key) {
  return (await kv(env).get(key, 'json')) ?? null;
}

export async function putJson(env, key, value, ttlSeconds) {
  const opts = ttlSeconds ? { expirationTtl: Math.max(60, Math.round(ttlSeconds)) } : undefined;
  await kv(env).put(key, JSON.stringify(value), opts);
}

export async function del(env, key) {
  await kv(env).delete(key);
}

export async function urlKey(prefix, url) {
  return `${prefix}:${(await sha256Hex(url)).slice(0, 32)}`;
}

// ---- library ----

const LIBRARY_KEY = 'library';
export const LIBRARY_MAX = 500;

// One shared list of saved recipes, whether saved by hand or automatically
// when sent to the Fred Meyer cart. Each entry is a recipe plus:
//   savedAt        when it entered the library
//   lastPickedAt   when it was last sent to the Fred Meyer cart
//   pickedCount    how many times it has been sent
//   familyRating   the household's verdict: 'happy', 'meh' or 'sad' (or absent)
export async function libraryList(env) {
  return (await getJson(env, LIBRARY_KEY)) || [];
}

function checkRecipe(recipe) {
  if (!/^https?:\/\//i.test(recipe?.url || '') || !Array.isArray(recipe.ingredients)) {
    throw new HttpError(400, 'bad_recipe', 'Recipe needs an http(s) url and ingredients.');
  }
}

// Insert or update entries (newest first), keeping what's already known
// about each recipe (saved flag, pick history).
async function libraryUpsert(env, recipes, update) {
  const list = await libraryList(env);
  const out = [];
  for (const recipe of recipes) {
    checkRecipe(recipe);
    const id = (await sha256Hex(recipe.url)).slice(0, 16);
    const i = list.findIndex((r) => r.id === id || r.url === recipe.url);
    const prev = i >= 0 ? list.splice(i, 1)[0] : {};
    const entry = { ...prev, ...stripRecipe(recipe), id, ...update(prev) };
    list.unshift(entry);
    out.push(entry);
  }
  await putJson(env, LIBRARY_KEY, list.slice(0, LIBRARY_MAX));
  return out;
}

export async function librarySave(env, recipe) {
  const [entry] = await libraryUpsert(env, [recipe], (prev) => ({ savedAt: prev.savedAt || new Date().toISOString() }));
  return entry;
}

// Recipes just sent to the Fred Meyer cart are saved automatically.
export async function libraryPicked(env, recipes) {
  if (!Array.isArray(recipes) || !recipes.length || recipes.length > 20) {
    throw new HttpError(400, 'bad_request', 'Send 1-20 recipes.');
  }
  const now = new Date().toISOString();
  return libraryUpsert(env, recipes, (prev) => ({ savedAt: prev.savedAt || now, lastPickedAt: now, pickedCount: (prev.pickedCount || 0) + 1 }));
}

export const FAMILY_RATINGS = ['happy', 'meh', 'sad'];

// Set (or with null, clear) one saved recipe's family rating.
export async function libraryRate(env, id, rating) {
  if (rating !== null && !FAMILY_RATINGS.includes(rating)) throw new HttpError(400, 'bad_rating', 'Rating must be happy, meh, sad or null.');
  const list = await libraryList(env);
  const entry = list.find((r) => r.id === id);
  if (!entry) throw new HttpError(404, 'not_found', 'That recipe is no longer saved.');
  if (rating) {
    entry.familyRating = rating;
    entry.ratedAt = new Date().toISOString();
  } else {
    delete entry.familyRating;
    delete entry.ratedAt;
  }
  await putJson(env, LIBRARY_KEY, list);
  return entry;
}

export async function libraryDelete(env, id) {
  const list = await libraryList(env);
  const next = list.filter((r) => r.id !== id);
  if (next.length !== list.length) await putJson(env, LIBRARY_KEY, next);
  return list.length - next.length;
}

// Only keep the fields the app uses. Never the original instructions; the
// app's own easy Cook steps (written by Gemini from them) are kept as `cook`.
const RECIPE_FIELDS = ['url', 'name', 'description', 'image', 'author', 'site', 'ingredients', 'totalMinutes', 'prepMinutes', 'cookMinutes', 'servings', 'yieldText', 'rating', 'nutrition', 'cuisine', 'category', 'keywords', 'diet', 'notes'];

export function stripRecipe(recipe) {
  const out = {};
  for (const f of RECIPE_FIELDS) if (recipe[f] !== undefined) out[f] = recipe[f];
  if (typeof out.notes === 'string') out.notes = out.notes.slice(0, 1000);
  const cook = cleanCook(recipe.cook);
  if (cook) out.cook = cook;
  return out;
}

const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

// Cook steps: {v, prep: [text], steps: [{text, timerMinutes, timerLabel}], warnings, model, generatedAt}.
// Returns null (dropped) unless it has at least one step.
export function cleanCook(cook) {
  if (!cook || typeof cook !== 'object' || !Array.isArray(cook.steps)) return null;
  const steps = cook.steps.slice(0, 80).map((s) => {
    const text = str(s?.text, 600);
    if (!text) return null;
    const minutes = Number(s.timerMinutes);
    const timed = Number.isFinite(minutes) && minutes > 0 && minutes <= 2880;
    return { text, timerMinutes: timed ? Math.round(minutes * 10) / 10 : null, timerLabel: timed ? str(s.timerLabel, 40) : null };
  }).filter(Boolean);
  if (!steps.length) return null;
  const list = (v, n, max) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, n) : []);
  return {
    v: Number.isInteger(cook.v) ? cook.v : 1,
    prep: list(cook.prep, 30, 400),
    steps,
    warnings: list(cook.warnings, 5, 300),
    model: str(cook.model, 60),
    generatedAt: str(cook.generatedAt, 40),
  };
}

// ---- prefs ----

const PREF_FIELDS = {
  store: (v) => v === null || (typeof v === 'object' && typeof v.locationId === 'string'),
  pantry: (v) => Array.isArray(v) && v.every((s) => typeof s === 'string'),
  leaveOut: (v) => Array.isArray(v) && v.every((s) => typeof s === 'string'),
  modality: (v) => v === 'PICKUP' || v === 'DELIVERY',
  minRating: (v) => typeof v === 'number' && v >= 0 && v <= 5,
  maxMinutes: (v) => v === null || (Number.isInteger(v) && v > 0 && v <= 600),
  servings: (v) => Number.isInteger(v) && v >= 1 && v <= 40,
  easy: (v) => typeof v === 'boolean',
  easyMaxIngredients: (v) => Number.isInteger(v) && v >= 1 && v <= 50,
  easyMaxSteps: (v) => Number.isInteger(v) && v >= 1 && v <= 50,
  // "Organic produce", "Tillamook cheese", "2% milk": steers product picks.
  shoppingPrefs: (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s.length <= 200),
  // Today's Gemini-written "What sounds good?" ideas, shared by both devices.
  dailyIdeas: (v) => typeof v === 'object' && v !== null && /^\d{4}-\d{2}-\d{2}$/.test(v.date)
    && Array.isArray(v.ideas) && v.ideas.length <= 50 && v.ideas.every((s) => typeof s === 'string' && s.length <= 80),
};

// ---- usuals: when someone swaps a product on the shopping list, that
// product becomes the household's usual for the item and is offered first
// next time. Set one at a time so two phones don't overwrite each other.

const MAX_USUALS = 300;

export async function usualsGet(env) {
  return (await getJson(env, 'usuals')) || {};
}

const isProduct = (p) => Boolean(p && /^\d{6,14}$/.test(String(p.upc || '')) && str(p.description, 200));

const cleanUsual = (product, at) => ({
  upc: String(product.upc),
  description: str(product.description, 200),
  brand: str(product.brand, 80),
  size: str(product.size, 40),
  image: /^https:\/\//.test(product.image || '') ? product.image.slice(0, 500) : null,
  at,
});

// Keep the most recent ones.
function trimUsuals(usuals) {
  const keys = Object.keys(usuals).sort((a, b) => (usuals[b].at || '').localeCompare(usuals[a].at || ''));
  for (const old of keys.slice(MAX_USUALS)) delete usuals[old];
}

// product null forgets the item's usual.
export async function usualSet(env, key, product) {
  const name = str(key, 80);
  if (!name) throw new HttpError(400, 'bad_usual', 'Missing item name.');
  if (product !== null && !isProduct(product)) {
    throw new HttpError(400, 'bad_usual', 'A usual needs a product with a numeric UPC and a description.');
  }
  const usuals = await usualsGet(env);
  if (product === null) {
    delete usuals[name];
  } else {
    usuals[name] = cleanUsual(product, new Date().toISOString());
    trimUsuals(usuals);
  }
  await putJson(env, 'usuals', usuals);
  return usuals;
}

export async function prefsGet(env) {
  return (await getJson(env, 'prefs')) || {};
}

const cleanPref = (value) => (Array.isArray(value) ? value.map((s) => s.trim()).filter(Boolean).slice(0, 300) : value);

export async function prefsUpdate(env, patch) {
  const current = await prefsGet(env);
  for (const [key, value] of Object.entries(patch || {})) {
    const valid = PREF_FIELDS[key];
    if (!valid) throw new HttpError(400, 'bad_pref', `Unknown preference "${key}".`);
    if (!valid(value)) throw new HttpError(400, 'bad_pref', `Invalid value for "${key}".`);
    current[key] = cleanPref(value);
  }
  current.updatedAt = new Date().toISOString();
  await putJson(env, 'prefs', current);
  return current;
}

// ---- meal plan: what's for dinner each day, and who's making it. Each meal
// is a saved recipe (recipeUrl, recipeId) or anything written in. Saved one
// at a time so two phones don't overwrite each other; keeps 26 weeks back.

const PLAN_KEY = 'plan';
const PLAN_MAX = 500;
const PLAN_KEEP_DAYS = 182;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[\w-]{1,40}$/;

export async function planList(env) {
  return (await getJson(env, PLAN_KEY)) || [];
}

function cleanMeal(meal) {
  const title = str(meal?.title, 120);
  if (!title) throw new HttpError(400, 'bad_meal', 'A meal needs a name.');
  if (!DATE_RE.test(meal.date || '') || Number.isNaN(Date.parse(meal.date))) {
    throw new HttpError(400, 'bad_meal', 'A meal needs a date (YYYY-MM-DD).');
  }
  const recipeUrl = /^https?:\/\//i.test(meal.recipeUrl || '') ? String(meal.recipeUrl).slice(0, 1000) : null;
  const pos = Number(meal.pos);
  return {
    date: meal.date,
    title,
    recipeUrl,
    recipeId: recipeUrl ? str(meal.recipeId, 40) : null,
    cook: str(meal.cook, 40),
    pos: Number.isFinite(pos) ? pos : Date.now(),
  };
}

const byDay = (a, b) => a.date.localeCompare(b.date) || a.pos - b.pos;

const planCutoff = (now) => new Date(now.getTime() - PLAN_KEEP_DAYS * DAY * 1000).toISOString().slice(0, 10);

// Add or change one meal (moving it is changing its date). Returns it and the plan.
export async function planSave(env, meal, now = new Date()) {
  const clean = cleanMeal(meal);
  if (meal.id != null && !ID_RE.test(String(meal.id))) throw new HttpError(400, 'bad_meal', 'Bad meal id.');
  const id = meal.id ? String(meal.id) : crypto.randomUUID();
  const cutoff = planCutoff(now);
  const entry = { id, ...clean, updatedAt: now.toISOString() };
  const meals = [...(await planList(env)).filter((m) => m.id !== id && m.date >= cutoff), entry].sort(byDay).slice(-PLAN_MAX);
  await putJson(env, PLAN_KEY, meals);
  return { meal: entry, meals };
}

export async function planDelete(env, id) {
  const list = await planList(env);
  const meals = list.filter((m) => m.id !== id);
  if (meals.length !== list.length) await putJson(env, PLAN_KEY, meals);
  return meals;
}

// ---- restore from a backup (Settings → Library backup). Puts the household's
// recipes, plan, settings and usuals back exactly as they were in the file,
// deleting anything added since. Everything is checked before anything is
// written; dryRun stops there and only says what would change.

const iso = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

// A saved recipe as it was: the recipe, when it was saved and picked, its rating.
async function restoredRecipe(recipe) {
  checkRecipe(recipe);
  const out = { ...stripRecipe(recipe), id: (await sha256Hex(recipe.url)).slice(0, 16) };
  for (const f of ['savedAt', 'lastPickedAt']) if (iso(recipe[f])) out[f] = iso(recipe[f]);
  if (Number.isInteger(recipe.pickedCount) && recipe.pickedCount > 0) out.pickedCount = recipe.pickedCount;
  if (FAMILY_RATINGS.includes(recipe.familyRating)) {
    out.familyRating = recipe.familyRating;
    if (iso(recipe.ratedAt)) out.ratedAt = iso(recipe.ratedAt);
  }
  return out;
}

function restoredMeal(meal) {
  const clean = cleanMeal(meal);
  if (!ID_RE.test(String(meal.id ?? ''))) throw new HttpError(400, 'bad_meal', 'Bad meal id.');
  return { id: String(meal.id), ...clean, updatedAt: iso(meal.updatedAt) };
}

function restoredPrefs(prefs) {
  const out = {};
  // Today's ideas aren't settings: the ones in use stay.
  for (const [key, valid] of Object.entries(PREF_FIELDS)) {
    if (key !== 'dailyIdeas' && prefs[key] !== undefined && valid(prefs[key])) out[key] = cleanPref(prefs[key]);
  }
  return out;
}

function restoredUsuals(usuals) {
  const out = {};
  for (const [key, product] of Object.entries(usuals)) {
    const name = str(key, 80);
    if (name && isProduct(product)) out[name] = cleanUsual(product, iso(product.at));
  }
  trimUsuals(out);
  return out;
}

const isMap = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : isMap(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

// How many entries come back, change and go when next replaces current.
function countChanges(current, next, key) {
  const was = new Map(current.map((x) => [x[key], x]));
  const will = new Set(next.map((x) => x[key]));
  return {
    added: next.filter((x) => !was.has(x[key])).length,
    changed: next.filter((x) => was.has(x[key]) && !same(was.get(x[key]), x)).length,
    removed: current.filter((x) => !will.has(x[key])).length,
  };
}

const uniqueBy = (list, key) => [...new Map(list.map((x) => [x[key], x])).values()];

export async function restoreBackup(env, body, now = new Date()) {
  const { recipes, meals, prefs, usuals, dryRun = false } = body || {};
  // All four, so a file missing one can't wipe it.
  if (!Array.isArray(recipes) || !Array.isArray(meals) || !isMap(prefs) || !isMap(usuals)) {
    throw new HttpError(400, 'bad_backup', 'That backup is damaged: part of it is missing. Nothing was changed.');
  }
  const next = {
    recipes: uniqueBy(await Promise.all(recipes.map(restoredRecipe)), 'url'),
    meals: uniqueBy(meals.map(restoredMeal), 'id').sort(byDay).slice(-PLAN_MAX),
    prefs: restoredPrefs(prefs),
    usuals: restoredUsuals(usuals),
  };
  if (next.recipes.length > LIBRARY_MAX) {
    throw new HttpError(400, 'library_full', `That backup holds ${next.recipes.length} recipes, and Save holds ${LIBRARY_MAX}. Nothing was changed.`);
  }

  const before = { recipes: await libraryList(env), meals: await planList(env), prefs: await prefsGet(env), usuals: await usualsGet(env) };
  const changes = {
    recipes: countChanges(await Promise.all(before.recipes.map(restoredRecipe)), next.recipes, 'url'),
    meals: countChanges(before.meals.map(restoredMeal), next.meals, 'id'),
    settings: !same(restoredPrefs(before.prefs), next.prefs) || !same(restoredUsuals(before.usuals), next.usuals),
  };
  if (dryRun) return { changes };

  if (before.prefs.dailyIdeas) next.prefs.dailyIdeas = before.prefs.dailyIdeas;
  next.prefs.updatedAt = now.toISOString();
  // KV has no transactions: if a write fails, put back what was already replaced.
  const written = [];
  try {
    for (const [part, key] of [['recipes', LIBRARY_KEY], ['meals', PLAN_KEY], ['prefs', 'prefs'], ['usuals', 'usuals']]) {
      written.push([key, before[part]]);
      await putJson(env, key, next[part]);
    }
  } catch (err) {
    console.error(err);
    const undone = await Promise.allSettled(written.map(([key, value]) => putJson(env, key, value)));
    throw new HttpError(503, 'restore_failed', undone.every((r) => r.status === 'fulfilled')
      ? 'The relay couldn’t save the backup, so everything was put back as it was. Try again in a minute.'
      : 'The relay stopped partway, so some of the library is from the backup and some isn’t. Restore the same backup again in a minute to finish.');
  }
  return { changes, ...next };
}
