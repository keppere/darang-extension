// Lint for darang-extension. The host repo lints the same files with its full rule set while they are its submodule;
// this keeps the rules that guard the boundary with the host, so a change made here alone cannot cross it.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

const FRONT_DOOR = 'Extensions reach the host only through @host/* (the SDK).';
const HOST_INTERNALS = [
  '@renderer',
  '@renderer/*',
  '@electron',
  '@electron/*',
  '@ext/registry',
  '@ext/registry/*'
];

export default tseslint.config(
  {
    // Host-tier and live-database tests run in the host's CI, where the host's lint covers them.
    ignores: [
      'node_modules/',
      'out-ext/',
      'sdk/',
      '**/*.{js,mjs,cjs}',
      '**/*.host.test.{ts,tsx}',
      '**/*.integration.test.ts'
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
      ],
      '@typescript-eslint/no-empty-object-type': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      'no-console': 'error',
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: HOST_INTERNALS, message: FRONT_DOOR }] }
      ]
    }
  },
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/^@(renderer|electron|core)(\\u002F|$)/]',
          message: FRONT_DOOR
        },
        {
          selector:
            ':matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration)[source.value=/^@core(\\u002F|$)/]',
          message: FRONT_DOOR
        }
      ]
    }
  },
  {
    // Same size limits as the host; eslint-suppressions.json lists the files that are over them today.
    files: ['**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'max-lines': ['error', { max: 800, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': [
        'error',
        { max: 200, skipBlankLines: true, skipComments: true, IIFEs: true }
      ]
    }
  },
  {
    files: ['**/*.{test,spec}.{ts,tsx}'],
    rules: { 'no-console': 'off' }
  }
);
