import type { ThemePref } from './api';

const KEY = 'cf-theme';
export type Theme = 'light' | 'dark';

/** Only two modes exist: Light and Dark. A legacy stored 'system' value resolves once to the OS preference. */
export function resolveTheme(pref: ThemePref): Theme {
  if (pref === 'light' || pref === 'dark') return pref;
  try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch { return 'light'; }
}

/** Applies Light / Dark. The profile is the source of truth; localStorage avoids a flash on load. */
export function applyTheme(pref: ThemePref) {
  const theme = resolveTheme(pref);
  document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem(KEY, theme); } catch { /* storage may be blocked */ }
}

/** Inline script for <head>: applies the cached preference before first paint. */
export const themeBootScript = `try{var t=localStorage.getItem('${KEY}');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}`;
