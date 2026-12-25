// The Home screen widget in the DroidWidgets app, on the same Android phone.
// Android lets no app read a web app's own storage, so DinnerCart hands the
// dinners over in a link that opens DroidWidgets, which keeps them and closes
// at once. Nothing goes over the network, and only on this device.
import { addDays, weekStart } from './plan.js';

const APP = 'com.jarretmorton.obsidianwidget'; // DroidWidgets' package, from its first name
const DAYS = 28;
const MOST = 60;

// This week's dinners and the next three weeks', as DroidWidgets reads them
// (it checks `app` and `schema`; change both ends together). It starts on
// Monday, not today, so that a new day alone isn't a change to send.
export function dinnersForWidget(meals, library, today) {
  const from = weekStart(today);
  const to = addDays(from, DAYS);
  return {
    app: 'DinnerCart',
    schema: 1,
    meals: (meals || [])
      .filter((m) => m.date >= from && m.date < to && m.title)
      .sort((a, b) => a.date.localeCompare(b.date) || (a.pos || 0) - (b.pos || 0))
      .slice(0, MOST)
      .map((m) => {
        const saved = m.recipeUrl ? (library || []).find((r) => r.url === m.recipeUrl || r.id === m.recipeId) : null;
        return {
          date: m.date,
          title: String(m.title).slice(0, 120),
          cook: m.cook ? String(m.cook).slice(0, 40) : null,
          recipeId: saved?.id || null,
          minutes: saved?.totalMinutes || null,
        };
      }),
  };
}

export function widgetLink(list, say = false) {
  let bytes = '';
  for (const b of new TextEncoder().encode(JSON.stringify(list))) bytes += String.fromCharCode(b);
  const data = btoa(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `intent://dinnercart?${say ? 'say=1&' : ''}d=${data}#Intent;scheme=droidwidgets;package=${APP};end`;
}

// Sends a changed list after a tap. `list()` gives the list, or null while
// it isn't a good moment. `load`/`save` keep {on, at, sent, missed}.
//
// Chrome opens another app only within a few seconds of a tap, and drops the
// link without a word if its own window isn't quite back in front, as just
// after the last handover. The page loses focus only when the other app
// really opens, so that is what counts as sent. A drop is tried again.
export function createWidgetSender({ list, load, save, onChange = () => {} }) {
  let timer = null;
  let busy = null;
  let focusedAt = 0;
  let failed = { text: '', times: 0 }; // one that never goes doesn't try on every tap
  const set = (record) => { save(record); onChange(record); };

  function send(value, { say = false } = {}) {
    const text = JSON.stringify(value);
    set({ ...load(), on: true, missed: false });
    busy = new Promise((resolve) => {
      const done = (went) => {
        clearTimeout(limit);
        window.removeEventListener('blur', onBlur);
        busy = null;
        const now = load();
        if (now.on) set(went ? { on: true, at: Date.now(), sent: text } : { ...now, missed: true });
        resolve(went);
      };
      const onBlur = () => done(true);
      const limit = setTimeout(() => done(false), 3000);
      window.addEventListener('blur', onBlur);
    });
    const a = document.createElement('a');
    a.href = widgetLink(value, say);
    document.body.append(a);
    a.click();
    a.remove();
    return busy;
  }

  function later(ms = 400) {
    clearTimeout(timer);
    if (!load().on) return;
    timer = setTimeout(async () => {
      if (busy) {
        await busy;
        return later(300);
      }
      if (document.visibilityState !== 'visible') return undefined;
      if (navigator.userActivation && !navigator.userActivation.isActive) return undefined; // the next tap
      const value = list();
      const text = value && JSON.stringify(value);
      if (!text || text === load().sent) return undefined;
      if (!document.hasFocus() || Date.now() - focusedAt < 500) return later(100);
      if (failed.text !== text) failed = { text, times: 0 };
      if (failed.times >= 3) return undefined;
      if (!await send(value)) {
        failed.times += 1;
        later(300);
      }
      return undefined;
    }, ms);
  }

  window.addEventListener('focus', () => { focusedAt = Date.now(); });
  document.addEventListener('click', () => later(), true);
  return { send, later, off: () => set({ on: false }) };
}
