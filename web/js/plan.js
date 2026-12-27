// Meal plan helpers for the Plan tab: local calendar dates as 'YYYY-MM-DD',
// weeks starting on Monday (like the Save tab's groups).

const pad = (n) => String(n).padStart(2, '0');
export const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function parseDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export const addDays = (iso, n) => {
  const d = parseDate(iso);
  d.setDate(d.getDate() + n);
  return isoDate(d);
};

// The Monday on or before `iso`.
export const weekStart = (iso) => addDays(iso, -((parseDate(iso).getDay() + 6) % 7));
export const weekDays = (start) => Array.from({ length: 7 }, (_, i) => addDays(start, i));

// "Sun, Dec 27, 2026", the same as the date headings in HarkenJot's Library.
export const dayLabel = (iso) => parseDate(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

// "Dec 7 – 13, 2026", or "Dec 28 – Jan 3, 2027" across a month. The year is the
// last day's: both years in a week that crosses them wrap on a phone.
export function weekLabel(start) {
  const a = parseDate(start);
  const b = parseDate(addDays(start, 6));
  const md = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const sameMonth = a.getMonth() === b.getMonth();
  return `${md(a)} – ${sameMonth ? b.getDate() : md(b)}, ${b.getFullYear()}`;
}

// One day's meals, in the order they were put there.
export const mealsOn = (meals, iso) => meals.filter((m) => m.date === iso).sort((a, b) => (a.pos || 0) - (b.pos || 0));

// Everyone who has cooked something on the plan, most recent first.
export function cookNames(meals) {
  const seen = new Map();
  for (const m of [...meals].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))) {
    const name = (m.cook || '').trim();
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()];
}

// The saved recipe a typed meal name refers to, if any (same name, any case).
export function findSaved(library, title) {
  const t = String(title || '').trim().toLowerCase();
  return (t && (library || []).find((r) => (r.name || '').trim().toLowerCase() === t)) || null;
}

// A meal as typed: linked to a saved recipe when the name matches one,
// otherwise written in. `prev` keeps the link when the name didn't change.
export function mealFrom({ title, cook, date }, library, prev = {}) {
  const name = String(title || '').trim();
  const saved = findSaved(library, name);
  const keep = !saved && prev.recipeUrl && prev.title === name;
  return {
    ...prev,
    title: saved ? saved.name : name,
    cook: String(cook || '').trim() || null,
    date: date || prev.date,
    recipeUrl: saved ? saved.url : keep ? prev.recipeUrl : null,
    recipeId: saved ? saved.id : keep ? prev.recipeId : null,
  };
}

// Saved recipes for the Add form's list: most recently picked first, then
// the ones never picked, newest saved first. Typing narrows it to names (or
// sites) containing the text, except once it's exactly a saved recipe's
// name: then the whole list stays, with that one chosen.
export function recipesByRecentPick(library, query = '') {
  const q = String(query || '').trim().toLowerCase();
  const narrow = q && !findSaved(library, q);
  return (library || [])
    .filter((r) => !narrow || `${r.name || ''} ${r.site || ''}`.toLowerCase().includes(q))
    .sort((a, b) => (b.lastPickedAt || '').localeCompare(a.lastPickedAt || '') || (b.savedAt || '').localeCompare(a.savedAt || ''));
}
