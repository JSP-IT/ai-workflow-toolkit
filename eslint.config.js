import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'coverage/**', 'test-results/**', 'playwright-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['server/**/*.ts', 'e2e/**/*.ts', 'scripts/**/*.{mjs,ts}', '*.{js,ts}'], languageOptions: { globals: { ...globals.node, document: 'readonly', localStorage: 'readonly' } } },
  {
    // Every outbound connection goes through one file, which knows the allowed addresses and the dry run.
    files: ['server/src/**/*.ts'],
    ignores: ['server/src/outbound.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'fetch', message: 'Use the outbound object of outbound.ts.' }, 'WebSocket', 'EventSource', 'XMLHttpRequest'],
      'no-restricted-properties': ['error', { object: 'globalThis', property: 'fetch' }],
      'no-restricted-imports': ['error', 'node:http', 'node:https', 'node:http2', 'node:net', 'node:tls', 'node:dgram', 'node:child_process', 'node:vm', 'undici'],
    },
  },
  {
    files: ['client/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' },
  },
  {
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-control-regex': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
);
