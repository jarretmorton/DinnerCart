import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BAR, THEMES, THEME_KEY, resolveTheme } from '../web/js/theme.js';

const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');

test('Appearance offers Light, Dark and System, in that order', () => {
  assert.deepEqual(THEMES.map(([, name]) => name), ['Light', 'Dark', 'System']);
});

test('the script in index.html picks the same theme and bar color as theme.js', () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  for (const stored of [null, 'light', 'dark', 'junk']) {
    for (const dark of [false, true]) {
      const root = { dataset: {} };
      let bar;
      const document = { documentElement: root, querySelector: () => ({ setAttribute: (_, v) => { bar = v; } }) };
      const localStorage = { getItem: (k) => (k === THEME_KEY ? stored : null) };
      new Function('document', 'localStorage', 'matchMedia', script)(document, localStorage, () => ({ matches: dark }));
      const want = resolveTheme(stored, dark);
      assert.equal(root.dataset.theme, want);
      assert.equal(bar, BAR[want]);
    }
  }
});

test("the phone's bars match the banner's color in both themes", () => {
  const cards = [...css.matchAll(/--card: (#\w+);/g)].map((m) => m[1]);
  assert.deepEqual(cards, [BAR.light, BAR.dark]);
});
