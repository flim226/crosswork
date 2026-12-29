// Lints the joined app (the fragments share one scope, so they cannot be linted one by one) and reports
// each problem at its fragment's own file and line.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { joinApp, sourceOf } from './app-source.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { code, ranges } = joinApp(root);
const [result] = await new ESLint({ cwd: root }).lintText(code, { filePath: join(root, 'src/app.js') });
let errors = 0;
for (const m of result.messages) {
  const at = sourceOf(ranges, m.line ?? 1, m.column ?? 1);
  if (m.severity === 2) errors++;
  console.log(`${at.file}:${at.line}:${at.column}  ${m.severity === 2 ? 'error' : 'warning'}  ${m.message}${m.ruleId ? `  ${m.ruleId}` : ''}`);
}
if (errors) {
  console.error(`✖ ${errors} error(s) in the app`);
  process.exit(1);
}
