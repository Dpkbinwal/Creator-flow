import type { Config } from 'tailwindcss';

// Colours are CSS variables (docs/18 §5), so light/dark switch without rebuilding classes.
// color-mix keeps Tailwind's opacity modifiers (border-bad/40, ring-fg/80) working on variables.
const v = (name: string) => `color-mix(in srgb, var(--${name}) calc(<alpha-value> * 100%), transparent)`;

export default {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: v('bg'), surface: v('surface'), 'surface-2': v('surface-2'), 'surface-3': v('surface-3'),
        line: v('line'), 'line-2': v('line-2'),
        fg: v('fg'), 'fg-2': v('fg-2'), 'fg-3': v('fg-3'),
        ink: v('ink'), 'ink-fg': v('ink-fg'),
        accent: v('accent'), 'accent-soft': v('accent-soft'),
        ok: v('ok'), 'ok-soft': v('ok-soft'), warn: v('warn'), 'warn-soft': v('warn-soft'),
        bad: v('bad'), 'bad-soft': v('bad-soft'), info: v('info'), 'info-soft': v('info-soft'),
      },
      borderRadius: { DEFAULT: '10px', card: '10px', ctl: '8px' },
      fontFamily: { sans: ['var(--font-ui)', 'ui-sans-serif', 'system-ui', 'sans-serif'], mono: ['var(--font-geist-mono)', 'ui-monospace', 'monospace'] },
      keyframes: {
        indeterminate: { '0%': { transform: 'translateX(-100%)' }, '100%': { transform: 'translateX(260%)' } },
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'pop-in': { from: { opacity: '0', transform: 'translateY(8px) scale(0.98)' }, to: { opacity: '1', transform: 'none' } },
        'menu-in': { from: { opacity: '0', transform: 'translateY(-4px)' }, to: { opacity: '1', transform: 'none' } },
        orbit: { to: { transform: 'rotate(360deg)' } },
        'logo-pulse': { '0%,100%': { transform: 'scale(1)', opacity: '1' }, '50%': { transform: 'scale(0.92)', opacity: '0.85' } },
        shimmer: { '0%': { backgroundPosition: '-200% 0' }, '100%': { backgroundPosition: '200% 0' } },
        'flow-x': { to: { backgroundPosition: '16px 0' } },
        'flow-y': { to: { backgroundPosition: '0 16px' } },
        'flow-x-rev': { to: { backgroundPosition: '-16px 0' } },
      },
      animation: {
        indeterminate: 'indeterminate 1.2s ease-in-out infinite',
        'fade-in': 'fade-in 150ms ease-out',
        'pop-in': 'pop-in 180ms cubic-bezier(0.2, 0.9, 0.3, 1.2)',
        'menu-in': 'menu-in 120ms ease-out',
        orbit: 'orbit 0.9s linear infinite',
        'orbit-slow': 'orbit 1.6s linear infinite',
        'logo-pulse': 'logo-pulse 1.6s ease-in-out infinite',
        shimmer: 'shimmer 1.6s linear infinite',
        'flow-x': 'flow-x 0.6s linear infinite',
        'flow-y': 'flow-y 0.6s linear infinite',
        'flow-x-rev': 'flow-x-rev 0.6s linear infinite',
      },
      // rem (16px base), so Settings → Appearance → UI scale resizes text with the spacing scale.
      fontSize: { xs: ['0.75rem', '1rem'], sm: ['0.8125rem', '1.125rem'], base: ['0.875rem', '1.25rem'], md: ['1rem', '1.375rem'], lg: ['1.25rem', '1.625rem'], xl: ['1.625rem', '2rem'] },
    },
  },
  plugins: [],
} satisfies Config;
