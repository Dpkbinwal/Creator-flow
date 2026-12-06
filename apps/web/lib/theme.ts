import { DEFAULT_APPEARANCE, type AppearancePrefs } from '@cf/shared';
import type { ThemePref } from './api';

export type { AppearancePrefs };
export { DEFAULT_APPEARANCE };
export type Theme = 'light' | 'dark';

const KEY = 'cf-theme';
const APPEARANCE_KEY = 'cf-appearance';

/** Light / Dark resolve directly; System follows the OS preference (and live changes, see watchSystemTheme). */
export function resolveTheme(pref: ThemePref): Theme {
  if (pref === 'light' || pref === 'dark') return pref;
  try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch { return 'light'; }
}

let current: { pref: ThemePref; appearance: AppearancePrefs } = { pref: 'system', appearance: DEFAULT_APPEARANCE };

/**
 * Applies mode + appearance to <html> (data-theme, data-palette, data-glass, data-font, data-scale). The profile is the
 * source of truth; localStorage lets the boot script apply the same thing before first paint.
 */
export function applyAppearance(pref: ThemePref, appearance: Partial<AppearancePrefs> = current.appearance) {
  const a: AppearancePrefs = { ...DEFAULT_APPEARANCE, ...appearance };
  current = { pref, appearance: a };
  const root = document.documentElement;
  const theme = resolveTheme(pref);
  root.setAttribute('data-theme', theme);
  root.setAttribute('data-palette', theme === 'dark' ? a.darkPalette : a.lightPalette);
  root.setAttribute('data-font', a.font);
  root.setAttribute('data-scale', String(a.scale));
  if (a.glass) root.setAttribute('data-glass', ''); else root.removeAttribute('data-glass');
  try {
    localStorage.setItem(KEY, pref);
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(a));
  } catch { /* storage may be blocked */ }
}

/** Mode only (header toggle); keeps the current appearance. */
export function applyTheme(pref: ThemePref) { applyAppearance(pref, current.appearance); }

/** Re-applies when the OS switches light/dark while the user is on System. Returns an unsubscribe. */
export function watchSystemTheme(): () => void {
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => { if (current.pref === 'system') applyAppearance('system', current.appearance); };
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  } catch { return () => {}; }
}

/** Inline script for <head>: applies the cached mode and appearance before first paint (mirrors applyAppearance). */
export const themeBootScript = `try{var d=document.documentElement,p=localStorage.getItem('${KEY}'),a={};try{a=JSON.parse(localStorage.getItem('${APPEARANCE_KEY}')||'{}')||{}}catch(e){}
if(p==='light'||p==='dark'||p==='system'){var t=p==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):p;d.setAttribute('data-theme',t);
var pl=t==='dark'?a.darkPalette:a.lightPalette;if(pl)d.setAttribute('data-palette',pl);if(a.font)d.setAttribute('data-font',a.font);if(a.scale)d.setAttribute('data-scale',String(a.scale));if(a.glass)d.setAttribute('data-glass','')}}catch(e){}`;
