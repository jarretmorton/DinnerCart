// Links that open one thing in the app, for the Home screen widget:
//   #recipe=<id>       that saved recipe, on its own on the Save tab
//   #plan=YYYY-MM-DD   the Plan tab, at that day's week
// The part after "#" is never sent to a server.
export function readItemLink(hash) {
  const [, kind, value] = /^#(recipe|plan)=([\w-]{1,40})$/.exec(hash || '') || [];
  if (kind === 'recipe') return { recipe: value };
  if (kind === 'plan' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))) return { plan: value };
  return null;
}
