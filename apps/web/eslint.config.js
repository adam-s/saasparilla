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
    ignores: ['src/components/ui/**', 'src/components/blocks/**', 'src/hooks/**'],
    plugins: { tailwindcss },
    rules: {
      'tailwindcss/no-arbitrary-value': 'error',
    },
    settings: {
      tailwindcss: { config: 'src/index.css' },
    },
  },
  {
    files: ['src/components/ui/**', 'src/components/blocks/**', 'src/hooks/**'],
    rules: {
      'react-refresh/only-export-components': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'off',
    },
  },
])
