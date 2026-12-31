// DinnerCart UI controller. Plain DOM; views are re-rendered from `state`.
import { generateCook } from './cook.js';
import { NoStepsError, createCookView } from './cook-view.js';
import { DEFAULT_MODEL, createGemini, forgetHere, loadKey as loadSharedKey, loadModel, mountSettings } from './gemini.js';
import { findStores as findStoresNearby, productSearcher } from './kroger.js';
import { createRelay } from './relay.js';
import { findRecipes, recipeFromLink, recipeLinkIn, scaleFor } from './recipes.js';
import { MAX_CANDIDATES, estimateTotal, heuristicPick, itemKey, resolveIngredients, setPackages } from './resolver.js';
import * as storage from './storage.js';
import { summarizeNeeds } from './units.js';
import { escapeHtml as h, money } from './util.js';
import { IDEAS, generateIdeas, rotatePlaceholder, todayKey } from './suggestions.js';
import { hydrateIcons, icon } from './icons.js';
import { describeChanges, mountBackup, plural } from './backup.js';
import { LIBRARY_MAX, LIBRARY_WARN, fullnessNote, groupByRecency, wouldDrop } from './library.js';
import { readItemLink } from './links.js';
import { addDays, cookNames, dayLabel, findSaved, isoDate, mealFrom, mealsOn, recipesByRecentPick, weekDays, weekLabel, weekStart } from './plan.js';
import { mountTheme } from './theme.js';
import { VERSION } from './version.js';
import { DEFAULT_RELAY_URL } from './config.js';
import { ask } from './dialog.js';
import { makeSetupLink, readSetupLink } from './setup-link.js';
import { createWidgetSender, dinnersForWidget } from './widget-send.js';

const $ = (sel) => document.querySelector(sel);
const VIEWS = ['find', 'cart', 'plan', 'recipes', 'settings'];
// These open the Fred Meyer app on phones that have it installed. The Kroger
// API can't read orders, so "orders" is Fred Meyer's purchases page (newest first).
const FM_CART_URL = 'https://www.fredmeyer.com/cart';
const FM_ORDERS_URL = 'https://www.fredmeyer.com/mypurchases';
const extLink = (url, text) => `<a class="ext" href="${url}" target="_blank" rel="noopener">${text}${icon('external')}</a>`;
const fmLinks = () => `<div class="fm-links">${extLink(FM_CART_URL, 'Fred Meyer cart')}${extLink(FM_ORDERS_URL, 'Fred Meyer orders')}</div>`;
// The bottom card on Pick, cut down to the Fred Meyer links while there's no list to send.
const linksBar = () => `<div class="card sendbar">${fmLinks()}</div>`;

let settings = storage.loadSettings();
// Moves a key saved before it was shared into the shared place, before
// anything rewrites the settings it was kept in.
loadSharedKey('dinnercart');
let prefs = storage.loadPrefs();
const state = { criteria: null, results: null, selected: [], cart: null, ...storage.loadState() };
let library = null;
let busy = false;

const persist = () => storage.saveState({ criteria: state.criteria, results: state.results, selected: state.selected, cart: state.cart });
// The deploy builds in this repo's relay URL; Settings can override it.
const relayUrl = () => settings.relayUrl || DEFAULT_RELAY_URL;
// The Gemini key is shared with Rock ID and Addonaut (see gemini.js), unless
// DinnerCart has forgotten it (Forget config).
const loadKey = () => loadSharedKey('dinnercart');
const configured = () => Boolean(relayUrl() && settings.relayPassword && loadKey());
const relay = () => createRelay({ url: relayUrl(), password: settings.relayPassword });
// Flash-Lite unless another model was picked in Settings (Advanced). Every
// request's timing is kept on this device for "Check setup".
const gemini = () => createGemini({ apiKey: loadKey(), model: loadModel('dinnercart'), onTiming: storage.addGeminiTiming });

// ---------------------------------------------------------------- helpers

// settings: Settings can fix it, so the message comes with a button that opens it.
function setStatus(el, text, kind = 'busy', { settings = false } = {}) {
  el.hidden = !text;
  el.className = `status ${kind}`;
  el.textContent = text || '';
  if (!settings) return;
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'go';
  open.textContent = 'Open Settings';
  open.addEventListener('click', () => { location.hash = 'settings'; });
  el.append(open);
}

// Only <main> scrolls, under the banner (see styles.css).
const scroller = () => $('main');

let toastTimer;
// Messages sit at the bottom, above whatever is pinned there: the picked bar,
// the send bar, or a cook timer.
function placeToast() {
  const pinned = ($('#cook').hidden ? ['#tray', '.sendbar', '#timers'] : ['#timers'])
    .map((sel) => $(sel)?.getBoundingClientRect())
    .filter((r) => r?.height && r.top < innerHeight && r.bottom > innerHeight - 100)
    .map((r) => innerHeight - r.top + 12);
  $('#toast').style.bottom = `${Math.max(16, ...pinned)}px`;
}
function toast(text, kind = '') {
  const el = $('#toast');
  el.textContent = text;
  el.className = `toast ${kind}`;
  el.hidden = false;
  placeToast();
  requestAnimationFrame(placeToast); // again once the caller has redrawn the page
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, kind === 'error' ? 7000 : 3500);
}

// Resolves true if fn finished, false if it failed or something else was running.
async function guarded(statusEl, fn) {
  if (busy) {
    syncButtons();
    return false;
  }
  busy = true;
  document.body.classList.add('busy');
  try {
    await fn();
    return true;
  } catch (err) {
    console.error(err);
    if (statusEl) setStatus(statusEl, err.message, 'error', { settings: err.settings });
    else toast(err.message, 'error');
    return false;
  } finally {
    busy = false;
    document.body.classList.remove('busy');
    syncButtons();
  }
}

// ---------------------------------------------------------------- button states

// Green (go), lemon (save) and red (drop) buttons go solid the moment they're tapped.
// syncButtons() then settles the ones backed by state to what's true (picked,
// saved, steps written, list matched or sent), so a cancel or a failure turns
// them back to an outline. Settings buttons settle where they're handled.
document.addEventListener('click', (e) => {
  const b = e.target.closest('button.go, button.save, button.drop');
  if (b && !b.disabled) b.classList.add('on');
}, true);

let searchingMode = null; // the search running now, if any

function syncButtons() {
  markSearchMethod(searchingMode || state.results?.mode);
  document.querySelectorAll('button[data-url]').forEach((b) => {
    const { action, url } = b.dataset;
    if (action === 'toggle-pick' && b.classList.contains('go')) b.classList.toggle('on', isPicked(url));
    if (action === 'save') b.classList.toggle('on', Boolean(savedEntry(url)));
    if (action === 'cook') b.classList.toggle('on', hasCook(url));
  });
  document.querySelectorAll('[data-action="lib-delete"]').forEach((b) => b.classList.remove('on'));
  $('[data-action="build-cart"]')?.classList.toggle('on', listMatchesPicks());
  $('[data-action="send-cart"]')?.classList.toggle('on', listSent());
  $('[data-action="plan-pick"]')?.classList.toggle('on', weekRecipes().every((r) => isPicked(r.url)));
}

function allKnownRecipes() {
  const map = new Map();
  for (const r of state.results?.ranked || []) map.set(r.recipe.url, r.recipe);
  for (const r of library || []) map.set(r.url, r);
  for (const s of state.selected) map.set(s.recipe.url, s.recipe);
  return map;
}

// 1500 -> "1.5 s", 5000 -> "5 s".
const seconds = (ms) => (ms == null ? '–' : `${Number.isInteger(ms / 1000) ? ms / 1000 : (ms / 1000).toFixed(1)} s`);
const isPicked = (url) => state.selected.some((s) => s.recipe.url === url);
const savedEntry = (url) => (library || []).find((r) => r.url === url);
const pickSignature = () => state.selected.map((s) => `${s.recipe.url}@${s.servings}`).join('|');

// What "Add to Fred Meyer cart" sends: one line per product, packages summed.
function cartLines(cart) {
  const byUpc = new Map();
  for (const item of cart.items) {
    const p = item.candidates[item.choice];
    if (item.removed || !p || item.packages < 1) continue;
    byUpc.set(p.upc, (byUpc.get(p.upc) || 0) + item.packages);
  }
  return [...byUpc].map(([upc, quantity]) => ({ upc, quantity }));
}
const linesSignature = (cart) => cartLines(cart).map((l) => `${l.upc}x${l.quantity}`).join('|');
const listMatchesPicks = () => Boolean(state.cart) && state.cart.signature === pickSignature();
// Sent, and unchanged since (older carts didn't record what was sent).
const listSent = () => Boolean(state.cart?.sentAt) && (state.cart.sentSignature ?? linesSignature(state.cart)) === linesSignature(state.cart);

// ---------------------------------------------------------------- routing

// Opened from a link to one thing (the Home screen widget's dinners): show it,
// and leave the plain tab in the address, so a reload or the same link again
// both work. Returns whether there was one.
let focusRecipe = null; // the saved recipe shown on its own on Save
let focusDay = null; // the day Plan scrolls to once it's drawn
function openItemLink() {
  const link = readItemLink(location.hash);
  if (!link) {
    if (location.hash !== '#recipes') focusRecipe = null;
    return false;
  }
  focusRecipe = link.recipe || null;
  if (link.recipe) $('#library-filter').value = '';
  if (link.plan) {
    planWeek = weekStart(link.plan);
    planAdding = null;
    planEditing = null;
    focusDay = link.plan;
  }
  history.replaceState(null, '', `${location.pathname}${location.search}${!configured() ? '#settings' : link.recipe ? '#recipes' : '#plan'}`);
  scroller().scrollTo(0, 0);
  return true;
}

function route() {
  const hash = location.hash.slice(1) === 'library' ? 'recipes' : location.hash.slice(1); // old links
  const view = VIEWS.includes(hash) ? hash : configured() ? 'find' : 'settings';
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === view));
  if (view === 'find') renderResults();
  if (view === 'cart') renderCart();
  if (view === 'plan') loadPlan();
  if (view === 'recipes') loadLibrary();
  if (view === 'settings') renderSettings();
  renderTray(view);
  // So Page Down and Space scroll the page after a tap on a tab.
  if (!$('main').contains(document.activeElement)) $('main').focus({ preventScroll: true });
}

function renderTray(view = location.hash.slice(1)) {
  const n = state.selected.length;
  const badge = $('#pick-count');
  badge.hidden = !n;
  badge.textContent = n;
  const tray = $('#tray');
  tray.hidden = !n || view === 'cart' || view === 'settings';
  tray.textContent = `${plural(n, 'recipe')} picked · Review ingredients →`;
}

// ---------------------------------------------------------------- recipe cards

// Solid Cook = steps already written (saved with the recipe or on this phone).
const hasCook = (url) => Boolean(savedEntry(url)?.cook || storage.loadCook(url));

// The family's verdict on a saved recipe: the faces on Save tab cards.
const FACES = [['happy', 'Loved it'], ['meh', 'It was OK'], ['sad', 'Not again']];
const faceLabel = Object.fromEntries(FACES);

function familyRating(recipe, libraryId) {
  const current = recipe.familyRating;
  return `<div class="family-rating" role="group" aria-label="Family rating">
      <span class="muted small-text">Family</span>
      ${FACES.map(([face, label]) => `<button type="button" class="face ${face} ${current === face ? 'on' : ''}" data-action="rate" data-id="${h(libraryId)}" data-rating="${face}" aria-pressed="${current === face}" title="${label}" aria-label="${label}">${icon(face)}</button>`).join('')}
      ${current ? `<span class="small-text">${faceLabel[current]}</span>` : ''}
    </div>`;
}

function recipeCard(recipe, { reason, libraryId, open } = {}) {
  const picked = isPicked(recipe.url);
  const saved = savedEntry(recipe.url);
  const meta = [
    recipe.site && `<span>${h(recipe.site)}</span>`,
    `<span>${icon('clock')} ${recipe.totalMinutes ? `${recipe.totalMinutes} min` : 'time ?'}</span>`,
    `<span>${icon('people')} ${recipe.servings ? `serves ${h(recipe.servings)}` : 'servings ?'}</span>`,
    recipe.rating && `<span>${icon('star', { filled: true })} ${h(recipe.rating.value)}${recipe.rating.count ? ` (${h(recipe.rating.count)})` : ''}</span>`,
    recipe.nutrition?.caloriesNumber && `<span>${icon('flame')} ${h(recipe.nutrition.caloriesNumber)} cal</span>`,
    // A saved recipe turning up in Search shows the family's verdict.
    !libraryId && saved?.familyRating && `<span title="Family rating">${icon(saved.familyRating)} ${faceLabel[saved.familyRating]}</span>`,
  ].filter(Boolean).join('');
  return `
    <article class="card recipe ${picked ? 'selected' : ''}">
      <a class="photo" href="${h(recipe.url)}" target="_blank" rel="noopener" aria-label="Open the original recipe: ${h(recipe.name)}">
        ${recipe.image ? `<img src="${h(recipe.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="dcImageFallback(this)">` : `<div class="noimg">${icon('bowl')}</div>`}
        <span class="photo-go">${icon('external')}</span></a>
      <div class="body">
        <h3>${h(recipe.name)}</h3>
        <div class="meta">${meta}</div>
        ${reason ? `<div class="why">${h(reason)}</div>` : ''}
        ${libraryId ? familyRating(recipe, libraryId) : ''}
        <details ${open ? 'open' : ''}><summary>${plural((recipe.ingredients || []).length, 'ingredient')}</summary>
          <ul>${(recipe.ingredients || []).map((i) => `<li>${h(i)}</li>`).join('')}</ul>
        </details>
        <div class="buttons">
          <button class="go ${picked ? 'on' : ''}" data-action="toggle-pick" data-url="${h(recipe.url)}">${picked ? `${icon('check')} Picked` : `${icon('cart')} Pick`}</button>
          ${libraryId
            ? `<button class="drop" data-action="lib-delete" data-id="${h(libraryId)}">${icon('trash')} Remove</button>`
            : `<button class="save ${saved ? 'on' : ''}" data-action="save" data-url="${h(recipe.url)}" ${saved ? 'disabled' : ''}>${saved ? `${icon('book', { filled: true })} Saved` : `${icon('book')} Save`}</button>`}
          <button class="go ${hasCook(recipe.url) ? 'on' : ''}" data-action="cook" data-url="${h(recipe.url)}">${icon('pan')} Cook</button>
        </div>
      </div>
    </article>`;
}

function togglePick(url) {
  const i = state.selected.findIndex((s) => s.recipe.url === url);
  if (i >= 0) {
    state.selected.splice(i, 1);
  } else {
    const recipe = allKnownRecipes().get(url);
    if (!recipe) return;
    state.selected.push({ recipe, servings: Number(state.criteria?.servings) || prefs.servings || recipe.servings || storage.DEFAULT_SERVINGS });
  }
  persist();
  route();
}

// ---------------------------------------------------------------- find

function readCriteria(form) {
  const f = new FormData(form);
  const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
  return {
    wants: String(f.get('wants') || '').trim(),
    maxMinutes: Number(f.get('maxMinutes')) || null,
    servings: Number(f.get('servings')) || null,
    easy: f.get('easy') === 'on',
  };
}

// Max time, servings and Easy start from the household defaults on every load,
// unless the user has already edited the form this visit.
let findFormTouched = false;
function applySearchDefaults() {
  if (findFormTouched) return;
  const form = $('#criteria');
  const time = form.elements.maxMinutes;
  time.value = prefs.maxMinutes ? String(prefs.maxMinutes) : '';
  if (time.selectedIndex < 0) time.value = String(storage.DEFAULT_MAX_MINUTES);
  form.elements.servings.value = prefs.servings || storage.DEFAULT_SERVINGS;
  form.elements.easy.checked = Boolean(prefs.easy);
  form.querySelector('.check-field').title = `Up to ${easyLimits().maxIngredients} ingredients (not counting pantry staples) and ${easyLimits().maxSteps} steps`;
}

const easyLimits = () => ({
  maxIngredients: prefs.easyMaxIngredients || storage.DEFAULT_EASY_MAX_INGREDIENTS,
  maxSteps: prefs.easyMaxSteps || storage.DEFAULT_EASY_MAX_STEPS,
});

async function runSearch(event) {
  event.preventDefault();
  const status = $('#find-status');
  if (!configured()) {
    setStatus(status, 'Finish Settings first (relay URL, password, Gemini key).', 'error', { settings: true });
    return syncButtons();
  }
  // Search, Suggest (more like your saved recipes) or New (unlike them).
  const mode = { 'suggest-btn': 'recommend', 'new-btn': 'new' }[event.submitter?.id] || 'find';
  const recommend = mode !== 'find';
  markSearchMethod(mode);
  // What to leave out, the pantry and the Easy limits come from Settings.
  const criteria = {
    ...readCriteria(event.target),
    exclude: prefs.leaveOut || [],
    minRating: prefs.minRating ?? storage.DEFAULT_MIN_RATING,
    pantry: prefs.pantry || [],
    easyMaxIngredients: easyLimits().maxIngredients,
    easyMaxSteps: easyLimits().maxSteps,
  };
  // A recipe link instead of words: read that page and add it to the results.
  const link = recipeLinkIn(criteria.wants);
  if (link) return addLinkResult(link, criteria, event.target);
  if (!recommend && !criteria.wants) {
    setStatus(status, 'Tell me what sounds good, or try Suggest or New.', 'error');
    return syncButtons();
  }
  const buttons = [$('#search-btn'), $('#suggest-btn'), $('#new-btn')];
  await guarded(status, async () => {
    buttons.forEach((b) => { b.disabled = true; });
    searchingMode = mode;
    try {
      state.criteria = criteria;
      let liked;
      if (recommend) {
        if (!library) library = (await relay().library()).recipes;
        liked = library;
      }
      const results = await findRecipes({ gemini: gemini(), relay: relay(), criteria, liked, novel: mode === 'new', onProgress: (t) => setStatus(status, t) });
      state.results = { ...results, mode, basedOn: liked?.length || 0, minRating: criteria.minRating, at: Date.now() };
      persist();
      setStatus(status, '');
      renderResults();
    } finally {
      searchingMode = null;
      buttons.forEach((b) => { b.disabled = false; });
    }
  });
}

// A pasted recipe link joins the results like a search hit: first in the
// list, alongside any results already there (or as the only one).
async function addLinkResult(url, criteria, form) {
  const status = $('#find-status');
  const buttons = [$('#search-btn'), $('#suggest-btn'), $('#new-btn')];
  await guarded(status, async () => {
    buttons.forEach((b) => { b.disabled = true; });
    searchingMode = state.results?.mode || 'find';
    try {
      setStatus(status, 'Reading recipe…');
      const hit = await recipeFromLink({ relay: relay(), url, criteria });
      const prev = state.results;
      state.results = prev
        ? { ...prev, ranked: [hit, ...prev.ranked.filter((x) => x.recipe.url !== hit.recipe.url)] }
        : { queries: [], ranked: [hit], rejected: [], failed: [], mode: 'find', basedOn: 0, minRating: null, at: Date.now() };
      if (!prev) state.criteria = criteria;
      persist();
      form.elements.wants.value = ''; // so the next Search is a normal one
      setStatus(status, '');
      renderResults();
    } finally {
      searchingMode = null;
      buttons.forEach((b) => { b.disabled = false; });
    }
  });
}

function resultsBasis(r) {
  if (r.mode === 'recommend') return r.basedOn ? `Based on ${plural(r.basedOn, 'saved recipe')} · ` : 'No saved recipes yet, so these are popular picks · ';
  if (r.mode === 'new') return r.basedOn ? `Unlike your ${plural(r.basedOn, 'saved recipe')} · ` : 'A mix of cuisines to start · ';
  return '';
}

// The method behind the results below shows solid.
function markSearchMethod(mode) {
  const ids = { find: 'search-btn', recommend: 'suggest-btn', new: 'new-btn' };
  for (const [m, id] of Object.entries(ids)) $(`#${id}`).classList.toggle('on', m === mode);
}

function renderResults() {
  const el = $('#results');
  const r = state.results;
  markSearchMethod(r?.mode);
  if (!r) {
    el.innerHTML = '';
    return;
  }
  const rejected = r.rejected || [];
  const failed = r.failed || [];
  el.innerHTML = `
    <div class="section-title">
      <h2>${r.ranked.length ? `${{ recommend: 'Suggested: ', new: 'New to you: ' }[r.mode] || ''}${plural(r.ranked.length, 'recipe')}` : 'No recipes matched'}</h2>
      <button class="small clear" data-action="clear-results">Clear results</button>
    </div>
    <p class="muted small-text">${r.queries.length ? `${resultsBasis(r)}Searched: ${r.queries.map(h).join(' · ')}${r.minRating ? ` · rated ${h(r.minRating)}★ and up` : ''}` : 'From a link you pasted'}</p>
    <div class="grid">${r.ranked.map((x) => recipeCard(x.recipe, { reason: x.reason })).join('')}</div>
    ${rejected.length ? `<details class="card small-text"><summary>${rejected.length} filtered out</summary><ul>${rejected.map((x) =>
      `<li><a href="${h(x.recipe.url)}" target="_blank" rel="noopener">${h(x.recipe.name)}</a> — ${h(x.reason)}</li>`).join('')}</ul></details>` : ''}
    ${failed.length ? `<details class="card small-text"><summary>${plural(failed.length, 'page')} couldn't be read</summary><ul>${failed.map((x) =>
      `<li><a href="${h(x.failed)}" target="_blank" rel="noopener">${h(x.failed)}</a> — ${h(x.reason)}</li>`).join('')}</ul></details>` : ''}`;
}

// ---------------------------------------------------------------- cart

function renderCart() {
  const picked = $('#picked');
  const cart = state.cart;
  const storeName = prefs.store?.name;
  if (!state.selected.length && !cart) {
    picked.innerHTML = `<div class="card"><h2>Nothing picked yet</h2><p class="muted">Pick recipes from <a href="#find">Search</a> or <a href="#recipes">Save</a></p></div>`;
    $('#cart').innerHTML = linksBar();
    return;
  }
  picked.innerHTML = `
    <div class="card">
      <div class="section-title" style="margin-top:0"><h2>Picked recipes</h2><button class="small clear" data-action="clear-cart">Clear picks</button></div>
      ${state.selected.map((s) => `
        <div class="picked-row">
          <div class="name"><a href="${h(s.recipe.url)}" target="_blank" rel="noopener">${h(s.recipe.name)}</a>
            <div class="muted small-text">${h(s.recipe.site || '')}${s.recipe.servings ? ` · recipe makes ${h(s.recipe.servings)}` : ' · servings unknown, not scaled'}</div></div>
          <label class="small-text">serves <input type="number" min="1" max="40" value="${h(s.servings)}" data-action="servings" data-url="${h(s.recipe.url)}"></label>
          <button class="clear" data-action="toggle-pick" data-url="${h(s.recipe.url)}" aria-label="Remove">${icon('trash')}</button>
        </div>`).join('')}
      <div class="actions" style="margin-top:12px">
        <button class="go" data-action="build-cart" ${state.selected.length ? '' : 'disabled'}>${cart ? 'Rebuild' : 'Match'} ingredients${storeName ? ` at ${h(storeName)}` : ''}</button>
      </div>
      ${storeName ? '' : '<p class="notice" style="margin:12px 0 0">Choose your Fred Meyer store in <a href="#settings">Settings</a> first.</p>'}
    </div>`;
  renderShoppingList();
}

function renderShoppingList() {
  const el = $('#cart');
  const cart = state.cart;
  // Servings edits only redraw from here.
  $('[data-action="build-cart"]')?.classList.toggle('on', listMatchesPicks());
  if (!cart) {
    el.innerHTML = linksBar();
    return;
  }
  const active = cart.items.filter((i) => !i.removed);
  const removed = cart.items.filter((i) => i.removed);
  const sendable = active.filter((i) => i.candidates[i.choice] && i.packages > 0);
  const missing = active.filter((i) => !i.candidates[i.choice]);
  const unchanged = listSent() || !cart.sentAt;
  el.innerHTML = `
    ${cart.signature !== pickSignature() ? '<div class="notice">Your picks or servings changed since this list was built. Rebuild to update it.</div>' : ''}
    <div class="card">
      <div class="section-title" style="margin-top:0"><h2>Shopping list</h2><span class="muted small-text">${plural(active.length, 'item')}${missing.length ? ` · ${missing.length} need a product` : ''}</span></div>
      ${active.map(itemRow).join('') || '<p class="muted">Everything is covered by the pantry.</p>'}
    </div>
    ${cart.skipped.length ? `<div class="card"><h3>Not adding</h3><p class="muted small-text">Pantry staples, optional garnishes and water. Tap + to add one anyway.</p>
      <div class="chips">${cart.skipped.map((s, i) => `<span class="chip" title="${h(s.text)}">${h(s.name)} <span class="reason">${h(s.reason)}</span><button class="small link" data-action="add-skipped" data-idx="${i}" aria-label="Add">${icon('plus')}</button></span>`).join('')}</div></div>` : ''}
    ${removed.length ? `<div class="card"><h3>Removed</h3><div class="chips">${removed.map((i) => `<span class="chip">${h(i.name)}<button class="small link" data-action="restore-item" data-key="${h(i.key)}">undo</button></span>`).join('')}</div></div>` : ''}
    <div class="card sendbar">
      <div><strong>${plural(sendable.length, 'product')}</strong> · est. ${money(estimateTotal(sendable))}
        ${cart.sentAt ? `<div class="muted small-text">Sent ${new Date(cart.sentAt).toLocaleString()}${unchanged ? '' : ' · list changed since'}</div>` : ''}</div>
      <div class="sendbar-side">
        <div class="sendbar-actions">
          <button class="go ${listSent() ? 'on' : ''}" data-action="send-cart" ${sendable.length ? '' : 'disabled'}>${cart.sentAt ? 'Send again' : 'Add to Fred Meyer cart'}</button>
          <button class="clear" data-action="clear-list">Clear list</button>
        </div>
        ${fmLinks()}
      </div>
    </div>`;
}

function itemRow(item) {
  const p = item.candidates[item.choice];
  const options = item.candidates.map((c, i) => `<option value="${i}" ${i === item.choice ? 'selected' : ''}>${h(c.description)}${c.size ? ` · ${h(c.size)}` : ''}${c.price ? ` · ${money(c.promoPrice || c.price)}` : ''}${c.inStock === false ? ' · out of stock' : ''}${c.usual ? ' · your usual' : ''}</option>`).join('');
  const lines = item.needs.map((n) => `<li>${h(n.text)} <span class="muted">(${h(n.recipe)})</span></li>`).join('');
  return `
    <div class="item ${p ? '' : 'nomatch'}" data-key="${h(item.key)}">
      ${p?.image ? `<img src="${h(p.image)}" alt="" loading="lazy">` : `<div class="noimg">${icon(p ? 'basket' : 'question')}</div>`}
      <div>
        <div class="need"><strong>${h(item.name)}</strong> · ${h(summarizeNeeds(item.needs))}${item.recipes.length > 1 ? ` · ${item.recipes.length} recipes` : ''}</div>
        ${item.candidates.length
          ? `<select data-action="swap" data-key="${h(item.key)}" aria-label="Product">${options}<option value="-1" ${item.choice === -1 ? 'selected' : ''}>— none of these —</option></select>`
          : `<div class="product-meta">${item.searchError ? `Fred Meyer search failed: ${h(item.searchError)}` : 'No products found. Try another search below.'}</div>`}
        ${p ? `<div class="product-meta">${[
          p.brand && h(p.brand),
          p.size && h(p.size),
          // Lemon tags for what's worth noticing: a sale, the household's usual.
          p.price && `${h(money(p.promoPrice || p.price))}${p.promoPrice ? ' <span class="tag">sale</span>' : ''}`,
          p.aisle && h(p.aisle),
          p.inStock === false && `${icon('warning')} out of stock`,
          item.reason && !/^your usual$/i.test(item.reason) && h(item.reason),
          p.usual && '<span class="tag">your usual</span>',
        ].filter(Boolean).join(' · ')}</div>` : ''}
        <details ${p ? '' : 'open'}><summary>Recipe lines · search again</summary>
          <ul>${lines}</ul>
          <span class="row"><input value="${h(item.searchTerm)}" data-search-for="${h(item.key)}" aria-label="Search term"><button class="small" data-action="research" data-key="${h(item.key)}">Search</button></span>
        </details>
      </div>
      <div class="side">
        <div class="qty">
          <button data-action="qty" data-delta="-1" data-key="${h(item.key)}" aria-label="Fewer" ${p ? '' : 'disabled'}>−</button>
          <span title="${h(item.packagesSource || '')}">${p ? item.packages : 0}</span>
          <button data-action="qty" data-delta="1" data-key="${h(item.key)}" aria-label="More" ${p ? '' : 'disabled'}>+</button>
        </div>
        <button class="small clear" data-action="remove-item" data-key="${h(item.key)}">remove</button>
      </div>
    </div>`;
}

const findItem = (key) => state.cart?.items.find((i) => i.key === key);

async function buildCart() {
  const status = $('#cart-status');
  if (!configured() || !prefs.store?.locationId) {
    syncButtons();
    return setStatus(status, configured() ? 'Choose your Fred Meyer store first.' : 'Finish Settings first.', 'error', { settings: true });
  }
  await guarded(status, async () => {
    const recipes = state.selected.map((s) => ({ name: s.recipe.name, ingredients: s.recipe.ingredients || [], scale: scaleFor(s.recipe, s.servings) }));
    // Without the usuals (relay hiccup) the list still builds, just without them.
    usuals = (await relay().usuals().catch(() => ({ usuals }))).usuals || {};
    const result = await resolveIngredients({
      recipes,
      pantry: prefs.pantry || [],
      preferences: prefs.shoppingPrefs || [],
      usuals,
      gemini: gemini(),
      searchProducts: productSearcher(relay(), prefs.store.locationId),
      onProgress: (t) => setStatus(status, t),
    });
    state.cart = { ...result, signature: pickSignature(), builtAt: Date.now(), sentAt: null };
    persist();
    const failed = result.items.filter((i) => i.searchError);
    setStatus(status, failed.length ? `Fred Meyer search failed for ${plural(failed.length, 'item')}: ${failed[0].searchError}.` : '', 'error');
    renderCart();
  });
}

async function searchFor(item, term) {
  const found = (await productSearcher(relay(), prefs.store?.locationId)([term]))[term];
  item.searchTerm = term;
  item.candidates = (Array.isArray(found) ? found : []).filter((p) => p.upc).slice(0, MAX_CANDIDATES);
  item.searchError = item.candidates.length ? null : found?.error || null;
  item.choice = item.candidates.length ? heuristicPick(item, item.candidates) : -1;
  item.geminiChoice = undefined;
  item.reason = item.candidates.length ? 'your search' : item.searchError ? 'search failed' : 'no products found';
  setPackages(item);
}

async function sendCart() {
  const cart = state.cart;
  const items = cartLines(cart);
  if (cart.sentAt && !await ask({
    title: 'Send these again?',
    text: 'These were already sent. The Fred Meyer cart can\'t be read or edited from here, so sending again will add duplicates.',
    action: 'Send again',
    kind: 'go',
  })) return syncButtons();
  const status = $('#cart-status');
  await guarded(status, async () => {
    // Sending saves the picked recipes, which can push old ones out.
    if (!await okToDrop(state.selected.slice(0, 20).map((s) => s.recipe.url), 'Send anyway')) return;
    setStatus(status, `Adding ${items.length} products to your Fred Meyer cart…`);
    try {
      const r = await relay().cartAdd(items, prefs.modality);
      cart.sentAt = Date.now();
      cart.sentSignature = linesSignature(cart);
      persist();
      // The send bar shows "Sent …" and the Fred Meyer links, so just a toast.
      setStatus(status, '');
      toast(`Added ${r.added} products to your Fred Meyer cart`);
      renderCart();
      // Picked recipes are saved to the shared Save tab automatically.
      relay().libraryPicked(state.selected.slice(0, 20).map((s) => withCook(s.recipe)))
        .then((r) => { library = r.recipes; })
        .catch((err) => console.warn('could not record picked recipes', err));
    } catch (err) {
      if (err.code === 'kroger_auth_required') {
        setStatus(status, '');
        if (await ask({ title: 'Connect Fred Meyer first?', text: 'Sending needs your Fred Meyer account. You\'ll come back here afterwards.', action: 'Connect', kind: 'go' })) await connectKroger('#cart');
        return;
      }
      throw err;
    }
  });
}

// ---------------------------------------------------------------- plan

// The household's dinners by day, shared through the relay. Each meal is a
// saved recipe (picked from Save by name) or anything written in, with who's
// making it. Move one by dragging its handle to another day, with its
// up/down arrows (a day at a time), or by changing its day when editing it.
let plan = null; // meals, as the relay last returned them
let planSaved = null; // the same, but never a change the relay hasn't taken yet, nor an empty stand-in
let planWeek = weekStart(isoDate(new Date()));
let planAdding = null; // the day whose Add form is open
let planEditing = null; // the meal open for editing

const newId = () => globalThis.crypto?.randomUUID?.() || `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const planMeal = (id) => (plan || []).find((m) => m.id === id);
// Saved recipes planned this week, for "Pick this week's recipes".
function weekRecipes() {
  const days = new Set(weekDays(planWeek));
  const out = new Map();
  for (const m of plan || []) {
    const saved = days.has(m.date) && m.recipeUrl && savedEntry(m.recipeUrl);
    if (saved) out.set(saved.url, saved);
  }
  return [...out.values()];
}

async function loadPlan() {
  const status = $('#plan-status');
  if (!configured()) {
    setStatus(status, 'Set up the relay in Settings to plan meals.', 'error');
    return;
  }
  renderPlan();
  try {
    if (!plan) setStatus(status, 'Loading the plan…');
    // Always fetched: the other phone may have changed it.
    const [meals, saved] = await Promise.all([relay().plan(), library ? null : relay().library()]);
    plan = planSaved = meals.meals;
    if (saved) library = saved.recipes;
    widgetSender?.later();
    setStatus(status, '');
  } catch (err) {
    setStatus(status, err.message, 'error');
    plan = plan || [];
  }
  renderPlan();
  if (focusDay) $(`#plan .plan-day[data-date="${focusDay}"]`)?.scrollIntoView({ block: 'center' });
  focusDay = null;
}

function planMealRow(m) {
  const open = planEditing === m.id;
  const saved = m.recipeUrl && savedEntry(m.recipeUrl);
  return `
    <li class="plan-meal ${open ? 'open' : ''}" data-id="${h(m.id)}">
      <span class="grip" data-drag="${h(m.id)}" title="Drag to another day" aria-hidden="true">${icon('grip')}</span>
      <button type="button" class="plan-main" data-action="plan-edit" data-id="${h(m.id)}" aria-expanded="${open}">
        <span class="plan-title">${m.recipeUrl ? icon('book') : ''}${h(m.title)}</span>
        ${m.cook ? `<span class="plan-cook">${icon('chef')} ${h(m.cook)}</span>` : ''}
      </button>
      <span class="plan-move">
        <button type="button" class="link" data-action="plan-move" data-id="${h(m.id)}" data-delta="-1" aria-label="Move to ${h(dayLabel(addDays(m.date, -1)))}">${icon('chevron-up')}</button>
        <button type="button" class="link" data-action="plan-move" data-id="${h(m.id)}" data-delta="1" aria-label="Move to ${h(dayLabel(addDays(m.date, 1)))}">${icon('chevron-down')}</button>
      </span>
      ${open ? `
        <form class="plan-form" data-form="plan-edit" data-id="${h(m.id)}">
          <label>Meal <input name="title" list="plan-recipes" value="${h(m.title)}" required autocomplete="off"></label>
          <label>Who's cooking <input name="cook" list="plan-cooks" value="${h(m.cook || '')}" autocomplete="off"></label>
          <label>Day <input name="date" type="date" value="${h(m.date)}" required></label>
          <div class="actions">
            <button type="submit" class="save small">Save</button>
            ${saved ? `
              <button type="button" class="go small ${isPicked(saved.url) ? 'on' : ''}" data-action="toggle-pick" data-url="${h(saved.url)}">${isPicked(saved.url) ? `${icon('check')} Picked` : `${icon('cart')} Pick`}</button>
              <button type="button" class="go small ${hasCook(saved.url) ? 'on' : ''}" data-action="cook" data-url="${h(saved.url)}">${icon('pan')} Cook</button>` : ''}
            <button type="button" class="small clear" data-action="plan-remove" data-id="${h(m.id)}">${icon('trash')} Remove</button>
          </div>
          ${m.recipeUrl ? `<p class="small-text">${extLink(h(m.recipeUrl), 'Open the recipe')}</p>` : ''}
        </form>` : ''}
    </li>`;
}

function renderPlan() {
  const el = $('#plan');
  // Keep anything half typed in an open form across the redraw.
  const typed = [...el.querySelectorAll('.plan-form input')].map((i) => [`${i.form.dataset.form}:${i.form.dataset.id || i.form.dataset.date}:${i.name}`, i.value]);
  const focused = document.activeElement?.closest?.('#plan') ? document.activeElement.name : null;
  const today = isoDate(new Date());
  const thisWeek = weekStart(today);
  const meals = plan || [];
  const toPick = weekRecipes();
  el.innerHTML = `
    <div class="card plan-week">
      <div class="plan-week-head">
        <button type="button" class="link" data-action="plan-week" data-delta="-7" aria-label="Previous week">${icon('chevron-left')}</button>
        <div class="plan-week-title">
          <h2>${h(weekLabel(planWeek))}</h2>
          ${planWeek === thisWeek ? '<span class="muted small-text">This week</span>'
            : `<button type="button" class="small link" data-action="plan-week" data-delta="0">Back to this week</button>`}
        </div>
        <button type="button" class="link" data-action="plan-week" data-delta="7" aria-label="Next week">${icon('chevron-right')}</button>
      </div>
      ${weekDays(planWeek).map((day) => `
        <section class="plan-day ${day === today ? 'today' : ''} ${day < today ? 'past' : ''}" data-date="${day}">
          <div class="plan-day-head">
            <h3>${h(dayLabel(day))}</h3>${day === today ? '<span class="tag">Today</span>' : ''}
            <button type="button" class="small link" data-action="plan-add" data-date="${day}">${icon('plus')} Add</button>
          </div>
          <ul class="plan-meals">${mealsOn(meals, day).map(planMealRow).join('')}</ul>
          ${planAdding === day ? `
            <form class="plan-form" data-form="plan-add" data-date="${day}">
              <label>Meal <input name="title" placeholder="Choose a saved recipe below, or write one in" required autocomplete="off"></label>
              <div class="plan-picker" aria-label="Saved recipes, most recently picked first"></div>
              <label>Who's cooking <input name="cook" list="plan-cooks" autocomplete="off"></label>
              <div class="actions">
                <button type="submit" class="go small">${icon('plus')} Add</button>
                <button type="button" class="small clear" data-action="plan-cancel">Cancel</button>
              </div>
            </form>` : ''}
        </section>`).join('')}
    </div>
    ${toPick.length ? `<div class="actions plan-actions"><button type="button" class="go" data-action="plan-pick">${icon('cart')} Pick this week's ${toPick.length === 1 ? 'recipe' : `${toPick.length} recipes`}</button></div>` : ''}`;
  $('#plan-recipes').innerHTML = (library || []).map((r) => `<option value="${h(r.name)}"></option>`).join('');
  $('#plan-cooks').innerHTML = cookNames(meals).map((n) => `<option value="${h(n)}"></option>`).join('');
  for (const [key, value] of typed) {
    const [form, id, name] = key.split(':');
    const input = el.querySelector(`.plan-form[data-form="${form}"][data-${form === 'plan-add' ? 'date' : 'id'}="${CSS.escape(id)}"] [name="${name}"]`);
    if (input) input.value = value;
  }
  el.querySelectorAll('.plan-form[data-form="plan-add"]').forEach(renderPicker);
  if (focused) el.querySelector(`.plan-form [name="${focused}"]`)?.focus();
  syncButtons();
}

// The Add form's scrolling list of saved recipes, most recently picked
// first. Typing narrows it; tapping one puts its name in the Meal field.
const pickNote = (r) => (r.lastPickedAt
  ? `Picked ${shortDate(r.lastPickedAt)}${r.pickedCount > 1 ? ` · ${r.pickedCount}× so far` : ''}`
  : r.savedAt ? `Saved ${shortDate(r.savedAt)}, not picked yet` : '');
function renderPicker(form) {
  const box = form.querySelector('.plan-picker');
  const typed = form.elements.title.value;
  const chosen = findSaved(library, typed);
  const list = recipesByRecentPick(library, typed);
  box.innerHTML = list.length
    ? list.map((r) => `
        <button type="button" class="plan-pick ${r === chosen ? 'chosen' : ''}" data-action="plan-choose" data-name="${h(r.name)}" aria-pressed="${r === chosen}">
          <span class="thumb">${r.image ? `<img src="${h(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="dcImageFallback(this)">` : `<span class="noimg">${icon('bowl')}</span>`}</span>
          <span class="txt"><span class="name">${h(r.name)}</span><span class="muted small-text">${h(pickNote(r))}</span></span>
          ${r === chosen ? icon('check') : ''}
        </button>`).join('')
    : `<p class="muted small-text">${library?.length ? 'No saved recipe matches. Add writes it in as typed.' : 'Nothing saved yet. Write one in.'}</p>`;
  // Keep the chosen one in view inside the list (without scrolling the page).
  const on = box.querySelector('.chosen');
  if (on && (on.offsetTop < box.scrollTop || on.offsetTop + on.offsetHeight > box.scrollTop + box.clientHeight)) box.scrollTop = on.offsetTop - box.offsetTop;
  else if (!on) box.scrollTop = 0;
}
document.addEventListener('input', (e) => {
  const form = e.target.closest?.('.plan-form[data-form="plan-add"]');
  if (form && e.target.name === 'title') renderPicker(form);
});

// Shown at once, then saved; the relay's answer (with the other phone's
// changes) replaces the local copy.
async function savePlanMeal(meal) {
  const before = plan;
  plan = [...(plan || []).filter((m) => m.id !== meal.id), meal];
  renderPlan();
  try {
    plan = planSaved = (await relay().planSave(meal)).meals;
    widgetSender?.later();
  } catch (err) {
    plan = before;
    toast(`Couldn't save the plan: ${err.message}`, 'error');
  }
  renderPlan();
}

// To another day, at the end of that day's meals.
function movePlanMeal(id, date) {
  const m = planMeal(id);
  if (!m || !date || date === m.date) return;
  savePlanMeal({ ...m, date, pos: Date.now() });
  if (!weekDays(planWeek).includes(date)) toast(`Moved to ${dayLabel(date)}`);
}

async function removePlanMeal(id) {
  const m = planMeal(id);
  if (!m) return;
  if (!await ask({ title: 'Remove this meal?', name: m.title, text: 'This removes it from the plan for both of you.', action: 'Remove' })) return syncButtons();
  const before = plan;
  plan = plan.filter((x) => x.id !== id);
  planEditing = null;
  renderPlan();
  try {
    plan = planSaved = (await relay().planDelete(id)).meals;
    widgetSender?.later();
  } catch (err) {
    plan = before;
    toast(`Couldn't remove it: ${err.message}`, 'error');
  }
  renderPlan();
}

function pickWeek() {
  let added = 0;
  for (const recipe of weekRecipes()) {
    if (isPicked(recipe.url)) continue;
    state.selected.push({ recipe, servings: prefs.servings || recipe.servings || storage.DEFAULT_SERVINGS });
    added++;
  }
  persist();
  toast(added ? `Picked ${plural(added, 'recipe')}. Match them on Pick.` : 'Already picked.');
  route();
}

document.addEventListener('submit', (e) => {
  const form = e.target.closest('.plan-form');
  if (!form) return;
  e.preventDefault();
  const typed = Object.fromEntries(new FormData(form));
  if (!String(typed.title || '').trim()) return syncButtons();
  if (form.dataset.form === 'plan-add') {
    const date = form.dataset.date;
    planAdding = null;
    savePlanMeal({ ...mealFrom({ ...typed, date }, library), id: newId(), pos: Date.now() });
  } else {
    const prev = planMeal(form.dataset.id);
    if (!prev) return;
    const meal = mealFrom(typed, library, prev);
    if (meal.date !== prev.date) meal.pos = Date.now();
    planEditing = null;
    savePlanMeal(meal);
    if (!weekDays(planWeek).includes(meal.date)) toast(`Moved to ${dayLabel(meal.date)}`);
  }
});

// Drag a meal by its handle onto another day. Pointer events, so it works
// with a finger as well as a mouse; the page scrolls near the top and bottom.
let drag = null;
function dayUnder(x, y) {
  return document.elementFromPoint(x, y)?.closest('#plan .plan-day') || null;
}
function dragScroll() {
  if (!drag) return;
  const edge = 90;
  const step = drag.y < edge ? -(edge - drag.y) / 5 : drag.y > innerHeight - edge ? (drag.y - innerHeight + edge) / 5 : 0;
  if (step) {
    scroller().scrollBy(0, step);
    dragOver(dayUnder(drag.x, drag.y));
  }
  requestAnimationFrame(dragScroll);
}
function dragOver(day) {
  if (drag.over === day) return;
  drag.over?.classList.remove('drop-here');
  drag.over = day;
  day?.classList.add('drop-here');
}
$('#plan').addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('[data-drag]');
  if (!grip || drag || e.button > 0) return;
  e.preventDefault();
  const row = grip.closest('.plan-meal');
  const rect = row.getBoundingClientRect();
  const ghost = row.cloneNode(true);
  ghost.querySelector('.plan-form')?.remove();
  ghost.classList.add('plan-ghost');
  Object.assign(ghost.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px` });
  document.body.append(ghost);
  row.classList.add('dragging');
  grip.setPointerCapture(e.pointerId);
  drag = { id: grip.dataset.drag, row, ghost, offset: e.clientY - rect.top, x: e.clientX, y: e.clientY, over: null };
  dragOver(row.closest('.plan-day'));
  requestAnimationFrame(dragScroll);
});
document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  drag.x = e.clientX;
  drag.y = e.clientY;
  drag.ghost.style.top = `${e.clientY - drag.offset}px`;
  dragOver(dayUnder(e.clientX, e.clientY));
});
function endDrag(drop) {
  if (!drag) return;
  const { id, row, ghost, over } = drag;
  drag = null;
  ghost.remove();
  row.classList.remove('dragging');
  over?.classList.remove('drop-here');
  if (drop && over) movePlanMeal(id, over.dataset.date);
}
document.addEventListener('pointerup', () => endDrag(true));
document.addEventListener('pointercancel', () => endDrag(false));

// ---------------------------------------------------------------- library

async function loadLibrary(force = false) {
  const status = $('#library-status');
  if (!configured()) {
    setStatus(status, 'Set up the relay in Settings to use your saved recipes.', 'error');
    return;
  }
  // A linked recipe may have been saved on the other phone since this was loaded.
  const missing = () => focusRecipe && !library.some((r) => r.id === focusRecipe);
  if (library && !force && !missing()) return renderLibrary();
  try {
    setStatus(status, 'Loading recipes…');
    library = (await relay().library()).recipes;
    setStatus(status, '');
    if (missing()) {
      focusRecipe = null;
      toast("That recipe isn't saved any more.", 'error');
    }
  } catch (err) {
    setStatus(status, err.message, 'error');
    library = library || [];
  }
  renderLibrary();
}

const shortDate = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// One list (saved by hand or automatically when sent to Fred Meyer), grouped
// by when it was last saved or picked. Each can be picked again or removed.
function renderLibrary() {
  $('#library-full').textContent = fullnessNote((library || []).length);
  $('#library-full').hidden = !$('#library-full').textContent;
  const q = $('#library-filter').value.trim().toLowerCase();
  const list = (library || [])
    .filter((r) => !q || [r.name, r.site, ...(r.ingredients || []), ...(r.cuisine || [])].join(' ').toLowerCase().includes(q));
  const note = (r) => (r.lastPickedAt
    ? `Picked ${shortDate(r.lastPickedAt)}${r.pickedCount > 1 ? ` · ${r.pickedCount}× so far` : ''}`
    : r.savedAt ? `Saved ${shortDate(r.savedAt)}` : '');
  // Opened from a link: that recipe on its own, with its ingredients showing.
  const only = focusRecipe && (library || []).find((r) => r.id === focusRecipe);
  if (only) {
    $('#library').innerHTML = `
      <div class="section-title"><h2>Saved recipe</h2><button type="button" class="small link" data-action="library-all">Show all saved recipes</button></div>
      <div class="grid">${recipeCard(only, { libraryId: only.id, reason: note(only), open: true })}</div>`;
    return;
  }
  $('#library').innerHTML = list.length
    ? groupByRecency(list).map((g) => `
        <div class="section-title"><h2>${g.title}</h2><span class="muted small-text">${g.recipes.length}</span></div>
        <div class="grid">${g.recipes.map((r) => recipeCard(r, { libraryId: r.id, reason: note(r) })).join('')}</div>`).join('')
    : `<p class="muted">${library?.length ? 'No matches.' : 'Nothing saved yet. Save recipes from search results or add one by link below. Recipes you send to Fred Meyer are saved here automatically.'}</p>`;
}

// From one linked recipe back to the whole list.
function showAllSaved() {
  focusRecipe = null;
  renderLibrary();
}

// Save holds LIBRARY_MAX recipes; asks before anything would be dropped for these.
async function okToDrop(urls, action) {
  // Not loaded yet, and can't be: don't hold up the save (or a cart send) over it.
  if (!library) library = await relay().library().then((r) => r.recipes, () => null);
  const n = wouldDrop(library, urls);
  if (!n) return true;
  return ask({
    title: 'Save is full',
    text: `It holds ${LIBRARY_MAX} recipes. Saving ${n === 1 ? 'this drops the recipe' : `these drops the ${n} recipes`} you saved or picked longest ago, for both of you.`,
    action,
  });
}
const savedText = (text) => (library.length >= LIBRARY_WARN ? `${text} · ${Math.min(library.length, LIBRARY_MAX)} of ${LIBRARY_MAX} recipes` : text);
// The relay drops the same ones, from the end of the same newest-first list.
const withSaved = (saved) => [saved, ...(library || []).filter((r) => r.url !== saved.url)].slice(0, LIBRARY_MAX);

async function saveRecipe(url) {
  const recipe = allKnownRecipes().get(url);
  if (!recipe) return;
  await guarded(null, async () => {
    if (!await okToDrop([recipe.url], 'Save anyway')) return;
    const saved = (await relay().librarySave(withCook(recipe))).recipe;
    library = withSaved(saved);
    toast(savedText('Saved'));
    route();
  });
}

async function addByUrl() {
  const input = $('#add-url');
  const url = input.value.trim();
  if (!url) return;
  const status = $('#library-status');
  await guarded(status, async () => {
    setStatus(status, 'Reading recipe…');
    const r = await relay().recipe(url, true);
    if (!r.recipe) throw new Error(`No recipe found on that page (${r.reason}).`);
    if (!await okToDrop([r.recipe.url], 'Save anyway')) return setStatus(status, '');
    const saved = (await relay().librarySave(r.recipe)).recipe;
    library = withSaved(saved);
    input.value = '';
    setStatus(status, `Added “${saved.name}”.`, 'ok');
    renderLibrary();
  });
}

// ---------------------------------------------------------------- cook

const cookView = createCookView({ root: $('#cook'), timersEl: $('#timers'), toast, onClose: syncButtons });

// Steps written on this device ride along when a recipe gets saved, so
// they're in the shared library for both of you.
function withCook(recipe) {
  const cook = recipe.cook || storage.loadCook(recipe.url);
  return cook ? { ...recipe, cook } : recipe;
}

function openCook(url) {
  // Search results carry the original steps; saved entries carry Cook steps.
  const fromResults = state.results?.ranked?.find((r) => r.recipe.url === url)?.recipe;
  const pick = state.selected.find((s) => s.recipe.url === url);
  const recipe = { ...pick?.recipe, ...fromResults, ...savedEntry(url) };
  if (!recipe.url) return syncButtons();
  recipe.ingredients ||= [];
  const view = location.hash.slice(1);
  const servings = pick?.servings || (view === 'find' && state.criteria?.servings) || prefs.servings || recipe.servings;
  cookView.open({ recipe, servings, load: ({ fresh }) => loadCook(recipe, { fresh }) });
}

// fresh: write new steps (Regenerate) instead of using saved ones.
async function loadCook(recipe, { fresh = false } = {}) {
  const saved = savedEntry(recipe.url);
  if (saved?.cook && !fresh) return saved.cook;
  let cook = fresh ? null : storage.loadCook(recipe.url);
  if (!cook) {
    if (!configured()) throw Object.assign(new Error('finish Settings first.'), { settings: true });
    let { instructions } = recipe;
    if (!Array.isArray(instructions)) {
      // Pages read before Cook existed were cached without their steps: fetch again.
      let fresh = (await relay().recipe(recipe.url)).recipe;
      if (fresh && !Array.isArray(fresh.instructions)) fresh = (await relay().recipe(recipe.url, true)).recipe;
      instructions = fresh?.instructions || [];
    }
    if (!instructions.length) throw new NoStepsError();
    cook = await generateCook(gemini(), recipe, instructions);
    storage.saveCook(recipe.url, cook);
  }
  if (saved) {
    relay().librarySave({ ...saved, cook })
      .then((r) => { library = (library || []).map((x) => (x.url === r.recipe.url ? r.recipe : x)); })
      .catch((err) => console.warn('could not save Cook steps', err));
  }
  return cook;
}

// ---------------------------------------------------------------- settings

function renderSettings() {
  const form = $('#settings-form');
  for (const k of ['relayUrl', 'relayPassword']) form.elements[k].value = settings[k] || '';
  geminiSettings.refresh();
  backupSettings.refresh();
  if (DEFAULT_RELAY_URL) form.elements.relayUrl.placeholder = DEFAULT_RELAY_URL;
  $('#relay-url-hint').hidden = !DEFAULT_RELAY_URL;
  const pf = $('#prefs-form');
  pf.elements.pantry.value = (prefs.pantry || []).join('\n');
  pf.elements.leaveOut.value = (prefs.leaveOut || []).join('\n');
  pf.elements.shoppingPrefs.value = (prefs.shoppingPrefs || []).join('\n');
  pf.elements.modality.value = prefs.modality || 'PICKUP';
  pf.elements.minRating.value = String(prefs.minRating ?? storage.DEFAULT_MIN_RATING);
  pf.elements.maxMinutes.value = prefs.maxMinutes ? String(prefs.maxMinutes) : '';
  pf.elements.servings.value = prefs.servings || storage.DEFAULT_SERVINGS;
  pf.elements.easy.checked = Boolean(prefs.easy);
  pf.elements.easyMaxIngredients.value = easyLimits().maxIngredients;
  pf.elements.easyMaxSteps.value = easyLimits().maxSteps;
  $('#store-current').innerHTML = prefs.store
    ? `Store: <strong>${h(prefs.store.name)}</strong> <span class="muted small-text">${h(prefs.store.address || '')} · #${h(prefs.store.locationId)}</span>`
    : '<span class="notice">No store chosen yet.</span>';
  if (configured()) {
    refreshKrogerStatus();
    loadUsuals();
    showWidgetSend();
  }
}

async function refreshKrogerStatus() {
  const el = $('#kroger-status');
  try {
    const s = await relay().krogerStatus();
    el.textContent = s.connected ? `Connected${s.connectedAt ? ` since ${new Date(s.connectedAt).toLocaleDateString()}` : ''}.` : 'Not connected.';
    // Not connected: one green Connect. Connected: red Disconnect and green Reconnect.
    $('#kroger-connect').textContent = s.connected ? 'Reconnect' : 'Connect Fred Meyer';
    $('#kroger-connect').classList.remove('on');
    $('#kroger-disconnect').hidden = !s.connected;
  } catch (err) {
    el.textContent = `Couldn't check: ${err.message}`;
  }
}

// The Home screen widget in the DroidWidgets app (Android, this phone only).
// While it's on, a changed plan goes over after a tap on Plan. Only there,
// because the phone switches to the other app and back for a moment: never
// while a form is being typed in or something covers the page.
const dinners = () => planSaved && library && dinnersForWidget(planSaved, library, isoDate(new Date()));
const widgetSender = !/android/i.test(navigator.userAgent) ? null : createWidgetSender({
  load: storage.loadWidgetSend,
  save: storage.saveWidgetSend,
  onChange: showWidgetSend,
  list: () => (!$('#view-plan').hidden && $('#cook').hidden && !$('dialog[open]') && !busy && !document.activeElement?.closest?.('input, textarea, select') ? dinners() : null),
});
function showWidgetSend(record = storage.loadWidgetSend()) {
  $('#droid-card').hidden = !widgetSender;
  $('#droid-status').textContent = !record.on
    ? 'Off. Install DroidWidgets first.'
    : `On. A changed plan goes over on your next tap on Plan. Last sent: ${record.at ? new Date(record.at).toLocaleString() : 'not yet'}.${record.missed ? ' The last try didn’t open DroidWidgets.' : ''}`;
  $('#droid-send-label').textContent = record.on ? 'Send now' : 'Turn on';
  $('#droid-off').hidden = !record.on;
}
$('#droid-send').addEventListener('click', () => guarded(null, async () => {
  const [meals, saved] = await Promise.all([relay().plan(), library ? null : relay().library()]);
  plan = planSaved = meals.meals;
  if (saved) library = saved.recipes;
  widgetSender.send(dinners(), { say: true });
}).then(() => $('#droid-send').classList.remove('on')));
$('#droid-off').addEventListener('click', () => {
  widgetSender.off();
  $('#droid-off').classList.remove('on');
});

async function connectKroger(hash = '#settings') {
  const returnTo = `${location.origin}${location.pathname}${hash}`;
  const { url } = await relay().oauthStart(returnTo);
  location.href = url;
}

async function loadRemotePrefs() {
  if (!configured()) return;
  try {
    const remote = (await relay().prefs()).prefs || {};
    prefs = { ...storage.loadPrefs(), ...remote };
    storage.savePrefs(prefs);
  } catch (err) {
    console.warn('prefs load failed', err);
  }
}

// ---------------------------------------------------------------- usuals

// The product the household chose for each shopping item (shared on the
// relay). Picking a product on the shopping list makes it the usual; Match
// offers it first next time.
let usuals = null;

function rememberUsual(item, product) {
  item.candidates.forEach((c) => { c.usual = c === product; });
  item.reason = 'your choice'; // the "your usual" tag says the rest
  relay().usualSet(itemKey(item.name), product)
    .then((r) => { usuals = r.usuals; renderUsuals(); })
    .catch((err) => toast(`Couldn't remember it as your usual: ${err.message}`, 'error'));
}

async function loadUsuals() {
  try {
    usuals = (await relay().usuals()).usuals || {};
  } catch (err) {
    $('#usuals').innerHTML = `<li class="muted">Couldn't load them: ${h(err.message)}</li>`;
    return;
  }
  renderUsuals();
}

function renderUsuals() {
  const entries = Object.entries(usuals || {}).sort(([a], [b]) => a.localeCompare(b));
  $('#usuals').innerHTML = entries.length
    ? entries.map(([name, u]) => `<li><span><strong>${h(name)}</strong> <span class="muted">${h(u.description)}${u.size ? ` · ${h(u.size)}` : ''}</span></span>
        <button type="button" class="clear" data-action="forget-usual" data-key="${h(name)}" aria-label="Forget the usual for ${h(name)}">${icon('trash')}</button></li>`).join('')
    : '<li class="muted">None yet.</li>';
}

async function savePrefsRemote(patch) {
  const updated = (await relay().prefsUpdate(patch)).prefs;
  prefs = { ...prefs, ...updated, ...patch };
  storage.savePrefs(prefs);
}

const line = (ok, text) => `<li class="${ok ? 'ok' : 'bad'}">${ok ? icon('check', { label: 'OK' }) : icon('warning', { label: 'Problem' })} <span>${h(text)}</span></li>`;
const OK_TEST = ['Reply with {"ok": true}.', { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } }, required: ['ok'] }];

async function diagnose() {
  const out = $('#diagnostics');
  out.innerHTML = '<li>Checking…</li>';
  const rows = [];
  try {
    const health = await relay().health();
    const c = health.configured;
    rows.push(line(true, 'Relay reachable and password accepted.'));
    rows.push(line(c.brave, `Brave key ${c.brave ? 'set' : 'missing'} · Kroger keys ${c.kroger ? 'set' : 'missing'} · KV ${c.kv ? 'bound' : 'missing'}`));
  } catch (err) {
    rows.push(line(false, `Relay: ${err.message}`));
  }
  try {
    const g = gemini();
    const r = await g.json(...OK_TEST);
    const t = storage.loadGeminiTimings().at(-1);
    rows.push(line(r.ok === true, `Gemini (${g.model}) responding${t ? ` in ${seconds(t.totalMs)}` : ''}.`));
  } catch (err) {
    rows.push(line(false, `Gemini: ${err.message}`));
  }
  // How fast Gemini has really been on this device, per model.
  for (const t of summarizeTimings(storage.loadGeminiTimings())) {
    const trouble = [
      t.timeout && `${t.timeout} didn't answer in time`,
      t.limit && `${t.limit} hit a limit`,
    ].filter(Boolean);
    rows.push(line(!t.timeout, `${t.model}, last ${plural(t.count, 'request')} on this device: done typically in ${seconds(t.doneTypical)} (slowest ${seconds(t.doneSlowest)})${trouble.length ? `; ${trouble.join(', ')}` : ''}.`));
  }
  // A real product search, through the relay.
  try {
    const milk = (await productSearcher(relay(), prefs.store?.locationId)(['milk'])).milk;
    rows.push(Array.isArray(milk) && milk.length
      ? line(true, `Fred Meyer product search works (${milk.length} results for "milk").`)
      : line(false, `Fred Meyer product search failed: ${milk?.error || 'no results'}`));
  } catch (err) {
    rows.push(line(false, `Fred Meyer product search: ${err.message}`));
  }
  rows.push(line(Boolean(prefs.store), prefs.store ? `Store: ${prefs.store.name}` : 'No store chosen yet.'));
  out.innerHTML = rows.join('');
  $('#diagnose-btn').classList.add('on');
}

// Per model, how long the recent requests on this device took, and how many
// ran out of time or hit a limit.
function summarizeTimings(records = []) {
  const median = (xs) => {
    const sorted = [...xs].sort((x, y) => x - y);
    return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
  };
  const byModel = new Map();
  for (const r of records) {
    if (!byModel.has(r.model)) byModel.set(r.model, []);
    byModel.get(r.model).push(r);
  }
  return [...byModel].map(([model, rs]) => {
    const done = rs.filter((r) => r.outcome === 'ok').map((r) => r.totalMs);
    return {
      model,
      count: rs.length,
      doneTypical: median(done),
      doneSlowest: done.length ? Math.max(...done) : null,
      timeout: rs.filter((r) => r.outcome === 'timeout' || r.outcome === 'too-slow' || r.outcome === 'no-start').length,
      limit: rs.filter((r) => r.outcome === 'limit').length,
    };
  });
}

const sameRelay = (link) => (link.relayUrl || DEFAULT_RELAY_URL) === relayUrl() && link.relayPassword === settings.relayPassword;

// Settings → Gemini: built by gemini.js, the same block as in Rock ID and
// Addonaut. Its setup link also sets up the household's relay.
const geminiSettings = mountSettings($('#gemini-settings'), {
  app: 'dinnercart',
  appName: 'DinnerCart',
  cls: {
    section: 'gemini-block', heading: 'gemini-head', intro: 'hint', steps: 'hint steps', label: 'field-label',
    status: 'key-status', hint: 'hint', row: 'actions', get: 'go', go: 'go', save: 'save', drop: 'drop',
    quiet: '', confirm: 'confirm-box', message: 'key-message', check: 'inline-check', results: 'diagnostics', details: 'advanced',
  },
  setupLink: {
    needsKey: false,
    note: 'Copy link copies a link that sets up DinnerCart on another phone in your household: the relay, its password, and your Gemini key and model. Send it only to people in your household.',
    make: () => {
      if (!relayUrl() || !settings.relayPassword) throw new Error('Save the relay URL and password on this device first.');
      return makeSetupLink(`${location.origin}${location.pathname}`, {
        relayUrl: settings.relayUrl,
        relayPassword: settings.relayPassword,
        geminiKey: loadKey(),
        model: loadModel('dinnercart') === DEFAULT_MODEL ? '' : loadModel('dinnercart'),
      });
    },
    read: (hash) => {
      const link = readSetupLink(hash);
      return link && { ...link, g: link.geminiKey, m: link.model };
    },
    conflict: (link) => (settings.relayPassword && !sameRelay(link)
      ? 'This link has different relay details. Replace the ones saved here? Recipes, the meal plan and household settings would then come from the link’s relay.'
      : ''),
    apply: (link) => {
      if (sameRelay(link)) return ['relay details'];
      settings = { ...settings, relayUrl: link.relayUrl || '', relayPassword: link.relayPassword };
      storage.saveSettings(settings);
      library = plan = planSaved = usuals = null; // the old relay's
      // Once the key in the link is saved too.
      queueMicrotask(() => loadRemotePrefs().then(() => { applySearchDefaults(); if (location.hash === '#settings') renderSettings(); }));
      return ['relay details'];
    },
  },
  // A tapped button goes solid at once (the click listener above); it stays
  // solid only while what it did is still in effect.
  settle: (b, done) => { if (!done) b.classList.remove('on'); },
});

// Settings → Library backup: built by backup.js, the same block as in Rock ID
// and Addonaut. The household's data is on the relay, so that's where a backup
// is read from and restored to. No passwords, keys or Fred Meyer login in it.
const backupSettings = mountBackup($('#backup-settings'), {
  app: 'dinnercart',
  cls: {
    section: 'backup-block', intro: 'hint', row: 'actions', save: 'save', go: 'go', drop: 'drop', quiet: '',
    confirm: 'confirm-box', message: 'key-message', hint: 'hint',
  },
  intro: 'Back up and restore the household’s saved recipes, ratings, meal plan and settings with one file.',
  blocked: () => (relayUrl() && settings.relayPassword ? '' : 'Set up the relay above first: that’s where the library is kept.'),
  summary: async () => {
    const [recipes, meals] = await Promise.all([library || relay().library().then((r) => r.recipes), planSaved || relay().plan().then((r) => r.meals)]);
    return `${plural(recipes.length, 'recipe')} · ${plural(meals.length, 'planned meal')}`;
  },
  collect: async () => {
    const r = relay();
    const [saved, meals, shared, usual] = await Promise.all([r.library(), r.plan(), r.prefs(), r.usuals()]);
    const { dailyIdeas, updatedAt, ...household } = shared.prefs || {}; // today's ideas aren't worth keeping
    return { recipes: saved.recipes, meals: meals.meals, prefs: household, usuals: usual.usuals };
  },
  plan: async ({ recipes, meals, prefs: household, usuals: products }) => {
    const backup = { recipes, meals, prefs: household, usuals: products };
    const { changes: c } = await relay().restore({ ...backup, dryRun: true });
    const changes = [
      ...describeChanges(c.recipes, 'recipe'),
      ...describeChanges(c.meals, 'planned meal'),
      c.settings && 'the household settings go back to the backup’s',
    ].filter(Boolean);
    return {
      holds: `${plural(recipes.length, 'recipe')}, ${plural(meals.length, 'planned meal')} and the household settings`,
      changes,
      loses: c.settings || [c.recipes, c.meals].some((x) => x.changed + x.removed > 0),
      note: 'This changes it for everyone in your household.',
      run: async () => {
        const now = await relay().restore(backup);
        library = now.recipes;
        plan = planSaved = now.meals;
        usuals = now.usuals;
        storage.savePrefs({}); // a setting the backup doesn't have goes back to its default
        prefs = { ...storage.loadPrefs(), ...now.prefs };
        storage.savePrefs(prefs);
        applySearchDefaults();
        renderSettings();
      },
    };
  },
  settle: (b) => b.classList.remove('on'),
});

async function findStores() {
  const zip = $('#zip').value.trim();
  const el = $('#store-list');
  return guarded(null, async () => {
    el.innerHTML = '<p class="muted">Searching…</p>';
    const locations = await findStoresNearby(relay(), zip);
    el.innerHTML = locations.length
      ? `<div class="stores">${locations.map((l) => `<label><input type="radio" name="store" value="${h(l.locationId)}" ${prefs.store?.locationId === l.locationId ? 'checked' : ''} data-store='${h(JSON.stringify(l))}'> <span><strong>${h(l.name)}</strong><br><span class="muted small-text">${h(l.address)}</span></span></label>`).join('')}</div>`
      : '<p class="muted">No Kroger-family stores within 25 miles of that ZIP.</p>';
  });
}

// ---------------------------------------------------------------- events

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn || btn.tagName === 'SELECT' || btn.tagName === 'INPUT') return;
  const { action, url, key, id } = btn.dataset;
  const cart = state.cart;
  switch (action) {
    case 'toggle-pick': return togglePick(url);
    case 'save': return saveRecipe(url);
    case 'cook': return openCook(url);
    case 'rate': {
      // Tap a face to set it, tap it again to clear it. Shown at once, then saved.
      const entry = library?.find((r) => r.id === id);
      if (!entry) return;
      const before = entry.familyRating ?? null;
      const next = before === btn.dataset.rating ? null : btn.dataset.rating;
      entry.familyRating = next ?? undefined;
      renderLibrary();
      try {
        const updated = (await relay().libraryRate(id, next)).recipe;
        library = library.map((r) => (r.id === updated.id ? updated : r));
      } catch (err) {
        entry.familyRating = before ?? undefined;
        renderLibrary();
        toast(`Couldn't save the rating: ${err.message}`, 'error');
      }
      return;
    }
    case 'lib-delete':
      if (!await ask({ title: 'Remove this recipe?', name: library.find((r) => r.id === id)?.name, text: 'This removes it from Save for both of you.', action: 'Remove' })) return syncButtons();
      return guarded($('#library-status'), async () => {
        await relay().libraryDelete(id);
        library = library.filter((r) => r.id !== id);
        renderLibrary();
      });
    case 'library-all': return showAllSaved();
    case 'plan-week':
      planWeek = Number(btn.dataset.delta) ? addDays(planWeek, Number(btn.dataset.delta)) : weekStart(isoDate(new Date()));
      planAdding = null;
      planEditing = null;
      return renderPlan();
    case 'plan-add':
      planAdding = planAdding === btn.dataset.date ? null : btn.dataset.date;
      planEditing = null;
      renderPlan();
      return $('#plan .plan-form [name="title"]')?.focus();
    case 'plan-choose': {
      const form = btn.closest('.plan-form');
      form.elements.title.value = btn.dataset.name;
      return renderPicker(form);
    }
    case 'plan-cancel':
      planAdding = null;
      return renderPlan();
    case 'plan-edit':
      planEditing = planEditing === id ? null : id;
      planAdding = null;
      return renderPlan();
    case 'plan-move': {
      const m = planMeal(id);
      return m && movePlanMeal(id, addDays(m.date, Number(btn.dataset.delta)));
    }
    case 'plan-remove': return removePlanMeal(id);
    case 'plan-pick': return pickWeek();
    case 'build-cart': return buildCart();
    case 'clear-results':
      state.results = null;
      persist();
      setStatus($('#find-status'), '');
      return renderResults();
    case 'clear-cart':
      if (!await ask({ title: 'Clear picks and list?', text: 'This clears the picked recipes and the shopping list. It doesn\'t change your Fred Meyer cart.', action: 'Clear' })) return;
      state.selected = [];
      state.cart = null;
      persist();
      setStatus($('#cart-status'), '');
      return route();
    case 'clear-list':
      // Shopping list only; the picked recipes stay so it can be rebuilt.
      if (!await ask({ title: 'Clear the shopping list?', text: 'Your picked recipes stay. This doesn\'t change your Fred Meyer cart.', action: 'Clear' })) return;
      state.cart = null;
      persist();
      setStatus($('#cart-status'), '');
      return renderCart();
    case 'send-cart': return sendCart();
    case 'qty': {
      const item = findItem(key);
      item.packages = Math.max(1, Math.min(99, item.packages + Number(btn.dataset.delta)));
      item.packagesSource = 'you';
      break;
    }
    case 'remove-item': findItem(key).removed = true; break;
    case 'restore-item': findItem(key).removed = false; break;
    case 'forget-usual':
      return guarded(null, async () => {
        usuals = (await relay().usualSet(key, null)).usuals;
        renderUsuals();
      });
    case 'research': {
      const term = document.querySelector(`[data-search-for="${CSS.escape(key)}"]`).value.trim();
      if (!term) return;
      await guarded($('#cart-status'), () => searchFor(findItem(key), term));
      break;
    }
    case 'add-skipped': {
      const [s] = cart.skipped.splice(Number(btn.dataset.idx), 1);
      const item = { key: `added:${s.line}`, name: s.name, searchTerm: s.searchTerm, needs: s.needs, recipes: [s.recipe], lines: [s.line], candidates: [], choice: -1 };
      cart.items.push(item);
      await guarded($('#cart-status'), () => searchFor(item, s.searchTerm));
      break;
    }
    default: return;
  }
  persist();
  renderShoppingList();
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.action === 'swap') {
    const item = findItem(el.dataset.key);
    item.choice = Number(el.value);
    const product = item.candidates[item.choice];
    item.reason = item.choice === item.geminiChoice ? item.reason : 'your choice';
    if (product && !product.usual) rememberUsual(item, product);
    setPackages(item);
    persist();
    renderShoppingList();
  } else if (el.dataset.action === 'servings') {
    const s = state.selected.find((x) => x.recipe.url === el.dataset.url);
    s.servings = Math.max(1, Number(el.value) || 1);
    persist();
    renderShoppingList();
  } else if (el.name === 'store') {
    const store = JSON.parse(el.dataset.store);
    guarded(null, async () => {
      await savePrefsRemote({ store });
      toast(`Store set to ${store.name}`);
      $('#store-list').innerHTML = ''; // chosen: the list folds away (Find stores stays solid)
      renderSettings();
    });
  }
});

$('#criteria').addEventListener('submit', runSearch);
$('#library-filter').addEventListener('input', showAllSaved);
// Tapping Save while a linked recipe is open shows the whole list.
$('[data-nav=recipes]').addEventListener('click', () => { if (focusRecipe) showAllSaved(); });
// Add is solid while it reads the page; Find stores stays solid once it has found stores.
$('#add-url-btn').addEventListener('click', () => addByUrl().finally(() => $('#add-url-btn').classList.remove('on')));
$('#zip-btn').addEventListener('click', async () => {
  if (await findStores()) return;
  $('#zip-btn').classList.remove('on');
  if ($('#store-list').textContent === 'Searching…') $('#store-list').innerHTML = '';
});
$('#diagnose-btn').addEventListener('click', diagnose);
$('#kroger-connect').addEventListener('click', async () => {
  if (!await guarded(null, () => connectKroger())) $('#kroger-connect').classList.remove('on');
});
$('#kroger-disconnect').addEventListener('click', async () => {
  const ok = await ask({ title: 'Disconnect Fred Meyer?', text: 'This disconnects the account for both of you.', action: 'Disconnect' }) && await guarded(null, async () => {
    await relay().krogerDisconnect();
    refreshKrogerStatus();
  });
  if (!ok) $('#kroger-disconnect').classList.remove('on');
});

// Sign out of this phone only; the household's data on the relay stays.
$('#sign-out-btn').addEventListener('click', async () => {
  if (!await ask({
    title: 'Sign out on this phone?',
    text: 'It forgets the relay password, the Gemini key and this phone\'s searches, picks and list. Saved recipes, household settings and Fred Meyer stay for the rest of the household. Your other local web apps keep the Gemini key.',
    action: 'Sign out',
  })) {
    $('#sign-out-btn').classList.remove('on');
    return;
  }
  storage.clearDevice();
  forgetHere('dinnercart'); // only DinnerCart's: the other apps keep the key
  // A fresh start, so nothing signed-in lingers in memory; opens on Settings.
  history.replaceState(null, '', `${location.pathname}#settings`);
  location.reload();
});

$('#settings-form').addEventListener('input', () => $('#device-save').classList.remove('on'));
$('#prefs-form').addEventListener('input', () => $('#prefs-save').classList.remove('on'));
$('#settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  settings = {
    relayUrl: ((u) => (u === DEFAULT_RELAY_URL ? '' : u))(f.relayUrl.value.trim().replace(/\/+$/, '')),
    relayPassword: f.relayPassword.value,
  };
  storage.saveSettings(settings);
  toast('Saved on this device');
  $('#device-save').classList.add('on');
  library = null;
  await loadRemotePrefs();
  renderSettings();
});

$('#prefs-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const lines = (text) => text.split('\n').map((s) => s.trim()).filter(Boolean);
  const pantry = lines(f.pantry.value);
  guarded(null, async () => {
    await savePrefsRemote({
      pantry,
      leaveOut: lines(f.leaveOut.value),
      shoppingPrefs: lines(f.shoppingPrefs.value),
      modality: f.modality.value,
      minRating: Number(f.minRating.value),
      maxMinutes: Number(f.maxMinutes.value) || null,
      servings: Math.min(20, Math.max(1, Math.round(Number(f.servings.value) || storage.DEFAULT_SERVINGS))),
      easy: f.easy.checked,
      easyMaxIngredients: Math.min(50, Math.max(1, Math.round(Number(f.easyMaxIngredients.value) || storage.DEFAULT_EASY_MAX_INGREDIENTS))),
      easyMaxSteps: Math.min(50, Math.max(1, Math.round(Number(f.easyMaxSteps.value) || storage.DEFAULT_EASY_MAX_STEPS))),
    });
    applySearchDefaults();
    toast('Household settings saved');
    $('#prefs-save').classList.add('on');
  }).then((ok) => { if (!ok) $('#prefs-save').classList.remove('on'); });
});

// ---------------------------------------------------------------- start

// Opened from a "Copy link" link, at the start or in a tab already open: saves
// its settings here, or asks in Settings first if it would replace others.
function openSetupLink() {
  const { hash } = location;
  if (!hash.startsWith('#setup=')) return false;
  const go = (view) => { history.replaceState(null, '', `${location.pathname}${location.search}${view}`); route(); };
  go('#settings'); // also takes the link, which holds the key, out of the address
  if (geminiSettings.useLink(hash) === 'done' && loadKey()) {
    go('#find');
    toast('This device is set up.');
  }
  return true;
}

// Opening the app starts on Search (a home-screen app can come back on
// whatever tab it was left on). A reload keeps its tab, except Settings, which
// is somewhere to visit, not to come back to (an iPhone home-screen app can
// reopen as a reload). The Fred Meyer login coming back, a setup link and
// the boot check's retry keep their tab; until the app is set up it opens
// on Settings. A link to one recipe or day (openItemLink) comes before all this.
function startOnSearch() {
  const nav = performance.getEntriesByType?.('navigation')[0]?.type;
  const params = new URLSearchParams(location.search);
  if (params.has('kroger') || params.has('r')) return;
  if (!configured() || readSetupLink(location.hash) || !location.hash || location.hash === '#find') return;
  if ((nav === 'reload' || nav === 'back_forward') && location.hash !== '#settings') return;
  history.replaceState(null, '', `${location.pathname}${location.search}#find`);
}

// A home-screen app often isn't reloaded at all, just shown again: back
// after a while on Settings, go to Search too.
const RESUME_TO_SEARCH_MS = 10 * 60_000;
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
    return;
  }
  if (hiddenAt && Date.now() - hiddenAt >= RESUME_TO_SEARCH_MS && location.hash === '#settings' && configured()) location.hash = 'find';
  hiddenAt = 0;
});

function handleOAuthReturn() {
  const params = new URLSearchParams(location.search);
  const result = params.get('kroger');
  if (!result) return;
  if (result === 'connected') toast('Fred Meyer account connected.');
  else toast(`Fred Meyer login didn't finish (${params.get('reason') || 'unknown'}).`, 'error');
  history.replaceState(null, '', `${location.pathname}${location.hash}`);
}

mountTheme($('#theme-picker'));
$('#app-version').textContent = `v${VERSION}`;
// The brand reloads the app, so a new version arrives without closing it.
$('#brand').setAttribute('aria-label', `DinnerCart v${VERSION}. Reload`);
$('#brand').addEventListener('click', () => location.reload());
hydrateIcons();
// Recipe photos that fail to load get the bowl placeholder.
window.dcImageFallback = (img) => {
  const div = document.createElement('div');
  div.className = 'noimg';
  div.innerHTML = icon('bowl');
  img.replaceWith(div);
};
applySearchDefaults();
$('#criteria').addEventListener('change', () => { findFormTouched = true; });

// Rotating "What sounds good?" ideas; tapping the label fills in the one showing.
// Gemini writes a fresh batch once a day for the household (light model,
// so it doesn't use up the strong model's limit). The first device to open
// the app that day generates it and shares it via the relay's prefs; the
// other picks it up from there. Built-in ideas until then.
let dailyIdeas = storage.loadIdeas();
const ideas = rotatePlaceholder($('#criteria').elements.wants, () => (dailyIdeas?.ideas?.length ? dailyIdeas.ideas : IDEAS));
async function refreshDailyIdeas() {
  if (!configured()) return;
  const today = todayKey();
  const use = (batch) => {
    dailyIdeas = batch;
    storage.saveIdeas(batch);
    ideas.refresh();
  };
  if (prefs.dailyIdeas?.date === today && prefs.dailyIdeas.ideas?.length) {
    if (dailyIdeas?.date !== today || dailyIdeas.ideas.join() !== prefs.dailyIdeas.ideas.join()) use(prefs.dailyIdeas);
    return;
  }
  try {
    if (dailyIdeas?.date === today) {
      // Made here earlier but never reached the relay (e.g. offline): share it now.
      await savePrefsRemote({ dailyIdeas });
      return;
    }
    const fresh = await generateIdeas(gemini(), { liked: library || [] });
    if (!fresh) return;
    use({ date: today, ideas: fresh });
    await savePrefsRemote({ dailyIdeas: dailyIdeas });
  } catch (err) {
    console.warn('daily ideas failed; using built-in list', err);
  }
}
document.querySelectorAll('[data-suggest]').forEach((label) => label.addEventListener('click', (e) => {
  e.preventDefault();
  const input = $('#criteria').elements[label.dataset.suggest];
  input.value = ideas.current();
  input.focus();
}));
if (!openItemLink()) startOnSearch();
openSetupLink();
handleOAuthReturn();
window.addEventListener('hashchange', () => { if (openSetupLink()) return; openItemLink(); route(); });
route();
window.dcStarted = true; // the boot check in index.html stands down
// Drop the ?r= the boot check adds when it reloads.
if (new URLSearchParams(location.search).has('r')) history.replaceState(history.state, '', `${location.pathname}${location.hash}`);
if (configured()) {
  const prefsLoaded = loadRemotePrefs().then(() => { applySearchDefaults(); if (location.hash === '#settings') renderSettings(); if (location.hash === '#cart') renderCart(); });
  const libraryLoaded = relay().library().then((r) => { library = r.recipes; if (location.hash !== '#cart' && location.hash !== '#settings') route(); });
  // Needs the shared prefs (today's batch, if any) and the library (taste).
  Promise.allSettled([prefsLoaded, libraryLoaded]).then(refreshDailyIdeas);
}
