// The web app's design tokens (apps/web/app/globals.css), so the app and the web look like one product.
import { useColorScheme } from 'react-native';

const light = {
  bg: '#fafafa', surface: '#ffffff', surface2: '#f5f5f6', surface3: '#ededef', line: '#ececee', line2: '#dddde1',
  fg: '#111113', fg2: '#56575f', fg3: '#696a72', accent: '#5a46d4', ink: '#111113', inkFg: '#ffffff',
  ok: '#12733a', okSoft: 'rgba(18,115,58,0.07)', warn: '#965a06', warnSoft: 'rgba(202,138,4,0.09)',
  bad: '#c42f3c', badSoft: 'rgba(196,47,60,0.06)', info: '#2f62c9', infoSoft: 'rgba(47,98,201,0.07)',
};
const dark: typeof light = {
  bg: '#0c0c0e', surface: '#131315', surface2: '#19191c', surface3: '#222226', line: '#202024', line2: '#2d2d32',
  fg: '#ededef', fg2: '#a1a2a9', fg3: '#8b8c94', accent: '#9e91f7', ink: '#ededef', inkFg: '#131315',
  ok: '#47c47c', okSoft: 'rgba(71,196,124,0.09)', warn: '#e3ad4b', warnSoft: 'rgba(227,173,75,0.09)',
  bad: '#ef6672', badSoft: 'rgba(239,102,114,0.09)', info: '#78a3f4', infoSoft: 'rgba(120,163,244,0.09)',
};
export type Palette = typeof light;
export const radius = { ctl: 10, card: 14, pill: 999 } as const;
export const space = (n: number) => n * 4;
export const type = { title: 24, h2: 17, body: 15, small: 13, tiny: 12 } as const;

export function usePalette(): Palette {
  return useColorScheme() === 'dark' ? dark : light;
}
