// Light, Dark or System, chosen in Settings (Appearance) and kept on this
// device. <html data-theme> always holds the resolved theme, "light" or
// "dark"; a small script in index.html sets it before first paint with the
// same key and rule, so nothing flashes.
export const THEME_KEY = 'dinnercart.theme';
export const THEMES = [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']];
// The phone's status and navigation bars match the banner (--card).
export const BAR = { light: '#FFFFFF', dark: '#191F1C' };

export const resolveTheme = (pref, deviceDark) => (pref === 'light' || pref === 'dark' ? pref : deviceDark ? 'dark' : 'light');

export function loadTheme() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

const deviceDark = () => matchMedia('(prefers-color-scheme: dark)');

function applyTheme(pref) {
  const theme = resolveTheme(pref, deviceDark().matches);
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[theme]);
}

// Fills the picker and follows the device while System is chosen. A blocked
// localStorage still changes the look for this visit.
export function mountTheme(box) {
  let pref = loadTheme();
  box.innerHTML = THEMES.map(([id, name]) => `<label><input type="radio" name="theme" value="${id}"${id === pref ? ' checked' : ''}> ${name}</label>`).join('');
  box.addEventListener('change', (e) => {
    pref = e.target.value;
    try {
      if (pref === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, pref);
    } catch (err) {
      console.warn('localStorage write failed', err);
    }
    applyTheme(pref);
  });
  deviceDark().addEventListener('change', () => applyTheme(pref));
  applyTheme(pref);
}
