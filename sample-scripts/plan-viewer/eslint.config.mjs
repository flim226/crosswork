import js from '@eslint/js';
import noUnsanitized from 'eslint-plugin-no-unsanitized';
import globals from 'globals';

const securityRules = {
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-func': 'error',
  'no-script-url': 'error',
  'no-restricted-properties': ['error',
    { object: 'document', property: 'write', message: 'Use setHtml() with h`` templates.' },
    { object: 'document', property: 'writeln', message: 'Use setHtml() with h`` templates.' },
  ],
  'no-restricted-syntax': ['error',
    { selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^on/i]", message: 'Do not set inline event handlers; use addEventListener.' },
    { selector: 'AssignmentExpression[left.property.name=/^on(click|load|error|mouse|key|change|input|submit)/]', message: 'Use addEventListener instead of on* properties.' },
  ],
};

export default [
  // The app fragments share one scope; scripts/lint-app.mjs lints them joined, under the src/**/*.js rules.
  { ignores: ['node_modules/', 'plan-viewer.html', 'src/app/'] },
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: { ...globals.browser, initSqlJs: 'readonly', d3: 'readonly', maplibregl: 'readonly' },
    },
    plugins: { 'no-unsanitized': noUnsanitized },
    rules: {
      ...securityRules,
      'no-unsanitized/method': 'error',
      'no-unsanitized/property': 'error',
      strict: ['error', 'function'],
      eqeqeq: ['error', 'always'],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-shadow': 'error',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    files: ['*.mjs', 'scripts/**/*.mjs', 'test/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      ...securityRules,
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
    },
  },
  {
    // Callbacks passed to page.evaluate() run in the browser.
    files: ['test/**/*.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
];
