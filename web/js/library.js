// Grouping for the Save tab, and how full it is.

// The most the relay keeps (LIBRARY_MAX in relay/src/store.js). Saving past it
// drops the recipe saved or picked longest ago, so the app says so well before.
export const LIBRARY_MAX = 500;
export const LIBRARY_WARN = 450;

// How many recipes would be dropped if these were saved now.
export function wouldDrop(library, urls) {
  const have = new Set((library || []).map((r) => r.url));
  const added = new Set(urls.filter((u) => !have.has(u))).size;
  return added ? Math.max(0, have.size + added - LIBRARY_MAX) : 0;
}

export function fullnessNote(count) {
  if (count < LIBRARY_WARN) return '';
  const next = 'drops the one you saved or picked longest ago. Remove some you don’t need, and keep a backup (Settings, Library backup).';
  return count < LIBRARY_MAX
    ? `${count} of ${LIBRARY_MAX} recipes saved. Once it’s full, each new one ${next}`
    : `Save is full, at ${LIBRARY_MAX} recipes. Each new one ${next}`;
}

// Most recent of saving or sending to the cart (ISO strings sort by time).
export const lastActivity = (r) => [r.lastPickedAt, r.savedAt].filter(Boolean).sort().pop() || '';

export const RECENCY_GROUPS = ['This week', 'Last week', 'Last 30 days', 'Older'];

// Weeks start on Monday, local time.
function startOfWeek(now) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

export function recencyGroup(iso, now = new Date()) {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return 'Older';
  const thisWeek = startOfWeek(now).getTime();
  const lastWeek = thisWeek - 7 * 86400000;
  if (t >= thisWeek) return 'This week';
  if (t >= lastWeek) return 'Last week';
  if (t >= now.getTime() - 30 * 86400000) return 'Last 30 days';
  return 'Older';
}

// [{title, recipes}] newest first, skipping empty groups.
export function groupByRecency(recipes, now = new Date()) {
  const sorted = [...recipes].sort((a, b) => lastActivity(b).localeCompare(lastActivity(a)));
  return RECENCY_GROUPS
    .map((title) => ({ title, recipes: sorted.filter((r) => recencyGroup(lastActivity(r), now) === title) }))
    .filter((g) => g.recipes.length);
}
