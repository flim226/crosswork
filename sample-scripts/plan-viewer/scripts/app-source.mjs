// Joins src/app/*.js (in file-name order) into the app's single strict IIFE. Fragments keep the IIFE's
// two-space indent so multi-line template literals are copied unchanged.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const HEAD = "(() => {\n  'use strict';\n\n";
const TAIL = '})();\n';

export function joinApp(root) {
  const dir = join(root, 'src/app');
  const files = readdirSync(dir).filter(f => f.endsWith('.js')).sort();
  if (!files.length) throw new Error('src/app has no fragments');
  const parts = [];
  // Where each fragment starts in the joined code (1-based line), for mapping lint results back.
  const ranges = [];
  let line = HEAD.split('\n').length;
  for (const f of files) {
    const text = readFileSync(join(dir, f), 'utf8');
    if (!text.endsWith('\n')) throw new Error(`src/app/${f} must end with a newline`);
    const count = text.split('\n').length - 1;
    ranges.push({ file: `src/app/${f}`, start: line, end: line + count - 1 });
    parts.push(text);
    line += count;
  }
  return { code: HEAD + parts.join('') + TAIL, ranges };
}

// Maps a joined-code line/column to the fragment it came from.
export function sourceOf(ranges, line, column) {
  const r = ranges.find(x => line >= x.start && line <= x.end);
  return r ? { file: r.file, line: line - r.start + 1, column } : { file: 'src/app (wrapper)', line, column };
}
