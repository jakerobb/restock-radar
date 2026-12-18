import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['worker-configuration.d.ts', '.wrangler', 'dist'] },
  {
    files: ['**/*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended, prettier],
    // After prettier, which turns it off: every if, else, for and while gets braces.
    rules: { curly: ['error', 'all'] },
  },
);
