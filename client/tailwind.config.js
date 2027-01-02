/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html','./src/**/*.{js,jsx}'],
  theme: {
    extend: {
      // Design tokens live in src/ds/tokens.css (RGB channels → opacity modifiers work).
      // Legacy names (bg-*, text-*, success, …) read the --ui-* layer in
      // index.css: the classic palette by default, the design tokens with
      // VITE_PLAYER_UI=redesign (playerUi.js), so pages that predate the
      // redesign follow whichever interface is built.
      colors: {
        ds: {
          bg: 'rgb(var(--ds-bg) / <alpha-value>)',
          surface: 'rgb(var(--ds-surface) / <alpha-value>)',
          'surface-2': 'rgb(var(--ds-surface-2) / <alpha-value>)',
          'surface-3': 'rgb(var(--ds-surface-3) / <alpha-value>)',
          border: 'rgb(var(--ds-border) / <alpha-value>)',
          'border-strong': 'rgb(var(--ds-border-strong) / <alpha-value>)',
          text: 'rgb(var(--ds-text) / <alpha-value>)',
          'text-2': 'rgb(var(--ds-text-2) / <alpha-value>)',
          'text-3': 'rgb(var(--ds-text-3) / <alpha-value>)',
          focus: 'rgb(var(--ds-focus) / <alpha-value>)',
          danger: 'rgb(var(--ds-danger) / <alpha-value>)',
          warning: 'rgb(var(--ds-warning) / <alpha-value>)',
          success: 'rgb(var(--ds-success) / <alpha-value>)',
          info: 'rgb(var(--ds-info) / <alpha-value>)',
          'on-accent': 'rgb(var(--ds-on-accent) / <alpha-value>)',
          accent: 'var(--ds-accent)',
          'accent-strong': 'var(--ds-accent-strong)',
          'accent-soft': 'var(--ds-accent-soft)',
        },
        bg: {
          deep: 'rgb(var(--ui-bg-deep) / <alpha-value>)',
          base: 'rgb(var(--ui-bg-base) / <alpha-value>)',
          card: 'rgb(var(--ui-bg-card) / <alpha-value>)',
          hover: 'rgb(var(--ui-bg-hover) / <alpha-value>)',
        },
        primary: { DEFAULT: 'var(--color-primary)', dark: 'var(--color-primary-dark)' },
        accent: 'var(--color-accent)',
        // Text on a bg-primary fill: white in the classic UI, --ds-on-accent in the redesign.
        'on-primary': 'rgb(var(--ui-on-primary) / <alpha-value>)',
        success: 'rgb(var(--ui-success) / <alpha-value>)',
        danger: 'rgb(var(--ui-danger) / <alpha-value>)',
        warning: 'rgb(var(--ui-warning) / <alpha-value>)',
        info: 'rgb(var(--ui-info) / <alpha-value>)',
        live: 'rgb(var(--ui-danger) / <alpha-value>)',
        text: {
          1: 'rgb(var(--ui-text-1) / <alpha-value>)',
          2: 'rgb(var(--ui-text-2) / <alpha-value>)',
          3: 'rgb(var(--ui-text-3) / <alpha-value>)',
        },
        neon: {
          cyan:   '#00d4ff',
          purple: '#9d00ff',
          green:  '#00ff88',
        },
        'bg-void': 'rgb(var(--ui-bg-void) / <alpha-value>)',
        'bg-cell': 'rgb(var(--ui-bg-cell) / <alpha-value>)',
        gold: {
          DEFAULT: '#f0b429',
          light: '#ffd66b',
          dark: '#a86e0a',
          soft: 'rgba(240,180,41,0.12)',
        },
      },
      borderRadius: {
        'ds-sm': 'var(--ds-radius-sm)',
        'ds-md': 'var(--ds-radius-md)',
        'ds-lg': 'var(--ds-radius-lg)',
      },
      boxShadow: {
        'ds-1': 'var(--ds-shadow-1)',
        'ds-2': 'var(--ds-shadow-2)',
      },
      fontFamily: {
        ds: ['var(--ds-font-sans)'],
        display: ['Anton', 'Impact', 'sans-serif'],
        ui: ['Manrope', 'Inter', 'system-ui', 'sans-serif'],
      },
      animation: {
        'marquee':       'marquee 30s linear infinite',
        'fade-in':       'fadeIn 0.2s ease-out',
        'slide-up':      'slideUp 0.15s ease-out',
        'slide-down':    'slideDown 0.18s ease-out',
        'crash-shake':   'crashShake 0.55s ease-in-out',
        'mult-tick':     'multTick 0.22s ease-out',
        'pulse-glow':    'pulseGlow 1.4s ease-in-out infinite',
        'float':         'float 3.2s ease-in-out infinite',
        'fade-up':       'fadeUp 0.3s ease-out',
        'countdown-ring':'countdownRing 1s linear',
        'gem-pop':     'gemPop 0.25s cubic-bezier(0.34,1.56,0.64,1) forwards',
        'mine-flash':  'mineFlash 0.35s ease-out forwards',
        'win-wave':    'winWave 0.6s ease-in-out',
        'astro-hover':  'astrotremor 0.18s ease-in-out',
        'blast-flash':  'blastFlash 0.8s ease-out forwards',
        'win-flash':    'winFlash 1.2s ease-out forwards',
        'balloon':      'balloon 0.38s cubic-bezier(0.34,1.56,0.64,1) forwards',
        'scan-line':    'scanLine 4s linear infinite',
      },
      keyframes: {
        marquee:     { '0%': { transform: 'translateX(0)' }, '100%': { transform: 'translateX(-50%)' } },
        fadeIn:      { from: { opacity: '0', transform: 'translateY(-8px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        shrink:      { '0%': { width: '100%' }, '100%': { width: '0%' } },
        slideUp:     { from: { opacity: '0', transform: 'translateY(6px) scale(0.97)' }, to: { opacity: '1', transform: 'translateY(0) scale(1)' } },
        slideDown:   { from: { opacity: '0', transform: 'translateY(-10px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        crashShake:  {
          '0%,100%': { transform: 'translate(0,0) rotate(0deg)' },
          '15%':     { transform: 'translate(-5px,-2px) rotate(-0.5deg)' },
          '30%':     { transform: 'translate(5px, 2px) rotate( 0.5deg)' },
          '45%':     { transform: 'translate(-4px,-1px) rotate(-0.3deg)' },
          '60%':     { transform: 'translate(4px, 1px) rotate( 0.3deg)' },
          '75%':     { transform: 'translate(-2px, 0px)' },
        },
        multTick:    { '0%': { transform: 'scale(1.08)' }, '100%': { transform: 'scale(1)' } },
        pulseGlow:   {
          '0%,100%': { boxShadow: '0 0 16px rgba(34,197,94,0.35)' },
          '50%':     { boxShadow: '0 0 42px rgba(34,197,94,0.75), 0 0 80px rgba(34,197,94,0.2)' },
        },
        float:       { '0%,100%': { transform: 'translateY(0px)' }, '50%': { transform: 'translateY(-5px)' } },
        fadeUp:      { from: { opacity: '0', transform: 'translateY(12px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        countdownRing: { from: { strokeDashoffset: '0' }, to: { strokeDashoffset: '100' } },
        gemPop:    { '0%': { transform: 'scale(0.25)', opacity: '0' }, '70%': { transform: 'scale(1.2)', opacity: '1' }, '100%': { transform: 'scale(1)', opacity: '1' } },
        mineFlash: { '0%': { filter: 'brightness(1)' }, '20%': { filter: 'brightness(3)' }, '50%': { transform: 'scale(1.25)' }, '100%': { transform: 'scale(1)', filter: 'brightness(1)' } },
        winWave:   { '0%,100%': { boxShadow: '0 0 0 rgba(251,191,36,0)' }, '50%': { boxShadow: '0 0 24px rgba(251,191,36,0.8)' } },
        astrotremor: { '0%,100%': { transform: 'scale(1.05)' }, '33%': { transform: 'scale(1.05) rotate(0.6deg)' }, '66%': { transform: 'scale(1.05) rotate(-0.5deg)' } },
        blastFlash: {
          '0%':   { opacity: '1' },
          '40%':  { opacity: '0.85' },
          '100%': { opacity: '0' },
        },
        balloon: {
          '0%':   { transform: 'scale(0.22) translateY(10px)', opacity: '0' },
          '68%':  { transform: 'scale(1.07) translateY(-2px)', opacity: '1' },
          '100%': { transform: 'scale(1)    translateY(0)',    opacity: '1' },
        },
        winFlash: {
          '0%':   { opacity: '0', transform: 'scale(0.85)' },
          '25%':  { opacity: '1', transform: 'scale(1.05)' },
          '60%':  { opacity: '0.7' },
          '100%': { opacity: '0', transform: 'scale(1)' },
        },
        scanLine: {
          '0%':   { top: '-2px', opacity: '0' },
          '10%':  { opacity: '0.25' },
          '90%':  { opacity: '0.25' },
          '100%': { top: '100%', opacity: '0' },
        },
      },
    }
  },
  plugins: [
    function({ addUtilities }) {
      addUtilities({
        '.no-scrollbar::-webkit-scrollbar': { display: 'none' },
        '.no-scrollbar': { '-ms-overflow-style': 'none', 'scrollbar-width': 'none' },
      });
    }
  ]
}

