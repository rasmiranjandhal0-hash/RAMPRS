import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        ramprs: {
          dark: '#09090b',
          obsidian: '#09090b',
          charcoal: '#18181b',
          stone: '#71717a',
          cream: '#ffffff',
          accent: '#f27319',
          fox: '#f27319',
          holo: '#0dbfef',
          gold: '#f27319',
        },
      },
      fontFamily: {
        sans: ['var(--font-inter)', 'sans-serif'],
        display: ['var(--font-outfit)', 'sans-serif'],
      },
      letterSpacing: {
        luxury: '0.2em',
      },
    },
  },
  plugins: [],
};

export default config;

