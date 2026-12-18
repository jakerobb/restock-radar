import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'dist-public'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended, reactHooks.configs.flat.recommended, prettier],
    languageOptions: { globals: globals.browser },
    // After prettier, which turns it off: every if, else, for and while gets braces.
    rules: { curly: ['error', 'all'] },
  },
  // The service worker and the bookmarklet: plain JS, held to the same rule.
  { files: ['**/*.js'], rules: { curly: ['error', 'all'] } },
);
