import js from '@eslint/js';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}', 'tests/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      'jsx-a11y': jsxA11y,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // A screen reader says "button" for an icon without a name, and nothing for a field whose label is not tied to it.
      'jsx-a11y/label-has-associated-control': ['error', { assert: 'either', depth: 6 }],
      'jsx-a11y/control-has-associated-label': [
        'error',
        // Fields have their label by `htmlFor`, which this rule does not see: tests/names.test.ts looks after them.
        { controlComponents: ['OmniButton'], ignoreElements: ['audio', 'canvas', 'input', 'option', 'select', 'td', 'textarea', 'th', 'tr', 'video'], depth: 6 },
      ],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
      },
    },
  },
  {
    ignores: [
      'dist/**',
      'coverage/**',
      'node_modules/**',
      'playwright-report/**',
      'test-results/**',
    ],
  }
);
