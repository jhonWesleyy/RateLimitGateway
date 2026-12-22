import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

/**
 * Layer rule (plan, section 2.3): each layer may only import from the inner ones.
 *
 * @param {string[]} layers folders under src/ that the layer must not import
 * @param {string[]} [packages] packages and Node modules that the layer must not import
 * @returns {import('eslint').Linter.RulesRecord}
 */
function forbidImports(layers, packages = []) {
  return {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            group: layers.map((layer) => `**/${layer}/**`),
            message: 'Layer rule: see section 2.3 of docs/plan.md.',
          },
          ...(packages.length > 0
            ? [{ group: packages, message: 'This layer must not use I/O libraries.' }]
            : []),
        ],
      },
    ],
  };
}

const IO_PACKAGES = [
  'fastify',
  '@fastify/*',
  'ioredis',
  'undici',
  'prom-client',
  ...['fs', 'http', 'http2', 'https', 'net', 'tls', 'dns', 'dgram', 'child_process'].flatMap(
    (name) => [name, `${name}/*`, `node:${name}`, `node:${name}/*`],
  ),
];

export default defineConfig(
  globalIgnores(['coverage/', 'dist/']),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    // The type checker already reports undefined names, and knows Node's globals.
    rules: { 'no-undef': 'off' },
  },
  {
    files: ['src/domain/**'],
    rules: forbidImports(
      ['services', 'adapters', 'http', 'app', 'config', 'observability'],
      IO_PACKAGES,
    ),
  },
  {
    files: ['src/services/**'],
    rules: forbidImports(['adapters', 'http', 'app', 'config', 'observability'], IO_PACKAGES),
  },
  { files: ['src/http/**'], rules: forbidImports(['adapters', 'app']) },
  { files: ['src/adapters/**'], rules: forbidImports(['http', 'app']) },
  prettier,
);
