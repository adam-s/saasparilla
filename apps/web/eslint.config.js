import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tailwindcss from 'eslint-plugin-tailwindcss'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
  // ui.md: arbitrary values are the mechanical drift a prompt can't stop.
  // Registry-vendored code (ui/, hooks/) is exempt: it is canonical shadcn
  // output that `shadcn add` re-clobbers; the gate is for code we author.
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['src/components/ui/**', 'src/hooks/**'],
    plugins: { tailwindcss },
    rules: {
      'tailwindcss/no-arbitrary-value': 'error',
    },
    settings: {
      tailwindcss: { config: 'src/index.css' },
    },
  },
  // Tests and their harness export fixtures and helpers alongside components;
  // fast refresh is irrelevant to code that never ships.
  {
    files: ['src/test/**', '**/*.test.{ts,tsx}'],
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },
  {
    files: ['src/components/ui/**', 'src/hooks/**'],
    rules: {
      'react-refresh/only-export-components': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'off',
    },
  },
  // Temporal footguns. Both of these shipped here on 2026-08-13, and neither
  // throws — a wrong date is a plausible date, so a linter is the only thing
  // that sees it before a user does. See .agents/skills/red-team-temporal.
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['src/components/ui/**', 'src/hooks/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.property.name='slice'][callee.object.callee.property.name='toISOString']",
          message:
            'Slicing a date out of an ISO instant reads it in UTC, which is a third calendar on top of the two already in play. Use calendarDateIn(zone, instant) from core.',
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length>1]",
          message:
            "new Date(y, m, d) builds an instant in the BROWSER's zone, so anything derived from it moves with the reader. Do calendar arithmetic on YYYY-MM-DD strings with addCalendarDays from core.",
        },
      ],
    },
  },
])
