// Builds the single-file, offline plan-viewer.html from src/ (the app joined from src/app/*.js) and the pinned packages.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build as esbuild } from 'esbuild';
import { joinApp } from './scripts/app-source.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const read = p => readFileSync(join(root, p));
const sha256 = (data, enc = 'base64') => createHash('sha256').update(data).digest(enc);

const pkg = JSON.parse(read('package.json'));
const pinned = name => {
  const installed = JSON.parse(read(`node_modules/${name}/package.json`));
  if (installed.version !== pkg.dependencies[name]) {
    throw new Error(`Installed ${name} ${installed.version} does not match pinned ${pkg.dependencies[name]}; run "npm ci".`);
  }
  return installed;
};
const sqlPkg = pinned('sql.js');
const d3Pkg = pinned('d3');
const maplibrePkg = pinned('maplibre-gl');
const stripSourceMap = s => s.replace(/^\/\/# sourceMappingURL=.*$/gm, '').replace(/\/\*# sourceMappingURL=.*?\*\//g, '');
const vendor = p => stripSourceMap(read(p).toString('utf8')).replace(/<\/script/gi, '<\\/script');

// MapLibre ships as an ES module; its export list is replaced by the global the app reads.
const maplibreExports = code => {
  const m = code.match(/export\s*\{([^}]*)\};?\s*$/);
  if (!m) throw new Error('maplibre-gl.mjs: export list not found');
  const names = new Map(m[1].split(',').map(s => s.trim().split(/\s+as\s+/)).map(([local, exported]) => [exported || local, local]));
  const pick = ['Map', 'setWorkerUrl'].map(n => {
    if (!names.has(n)) throw new Error(`maplibre-gl.mjs does not export ${n}`);
    return `${n}:${names.get(n)}`;
  });
  return `${code.slice(0, m.index)}globalThis.maplibregl=Object.freeze({${pick.join(',')}});`;
};

const wasm = read('node_modules/sql.js/dist/sql-wasm.wasm');
const sqljs = vendor('node_modules/sql.js/dist/sql-wasm.js');
const { code: app } = joinApp(root);

// Only the d3 functions the app names (d3.select, d3.zoom, …) are bundled, under the same global and copyright.
const d3Names = [...new Set([...app.matchAll(/\bd3\.([A-Za-z_$][\w$]*)/g)].map(m => m[1]))].sort();
const d3Notice = read('node_modules/d3/dist/d3.min.js').toString('utf8').split('\n')[0];
if (!/^\/\/ https:\/\/d3js\.org v/.test(d3Notice)) throw new Error('d3.min.js: copyright line not found');
const d3Bundle = await esbuild({
  stdin: { contents: `export { ${d3Names.join(', ')} } from 'd3';`, resolveDir: root, loader: 'js' },
  bundle: true, format: 'iife', globalName: 'd3', minify: true, legalComments: 'none', target: 'es2020', write: false, logLevel: 'error',
});
const d3js = `${d3Notice} (subset: ${d3Names.join(', ')})\n${d3Bundle.outputFiles[0].text}`.replace(/<\/script/gi, '<\\/script');
const maplibre = maplibreExports(vendor('node_modules/maplibre-gl/dist/maplibre-gl.mjs').trim());
const maplibreWorker = Buffer.from(stripSourceMap(read('node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs').toString('utf8')));
const maplibreCss = stripSourceMap(read('node_modules/maplibre-gl/dist/maplibre-gl.css').toString('utf8'));
const style = `${maplibreCss.trim()}\n${read('src/styles.css').toString('utf8')}`;
const template = read('src/template.html').toString('utf8');

for (const [name, code] of [['sql-wasm.js', sqljs], ['d3.min.js', d3js], ['maplibre-gl.mjs', maplibre], ['app.js', app]]) {
  if (/<\/script/i.test(code)) throw new Error(`${name} contains a closing script tag`);
}

// Blocks are wrapped in newlines; the CSP hash must cover the exact text between the tags.
const block = s => `\n${s.trim()}\n`;
const styleBlock = block(style);
const sqljsBlock = block(sqljs);
const d3Block = block(d3js);
const maplibreBlock = block(maplibre);
const appBlock = block(app);

const csp = [
  "default-src 'none'",
  `script-src 'sha256-${sha256(sqljsBlock)}' 'sha256-${sha256(d3Block)}' 'sha256-${sha256(maplibreBlock)}' 'sha256-${sha256(appBlock)}' 'wasm-unsafe-eval'`,
  `style-src 'sha256-${sha256(styleBlock)}'`,
  "img-src 'none'",
  // Only the opt-in OpenFreeMap background of the geographic topology reaches the network. MapLibre runs
  // its worker from a blob: URL, which it re-reads into a data: URL when the page is opened from file://.
  'connect-src https://tiles.openfreemap.org blob:',
  'worker-src blob: data:',
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "require-trusted-types-for 'script'",
  'trusted-types plan-viewer default',
].join('; ');

const buildInfo = `plan-viewer ${pkg.version}; sql.js ${sqlPkg.version}; d3 ${d3Pkg.version}; maplibre-gl ${maplibrePkg.version}; sql-wasm.wasm sha256 ${sha256(wasm, 'hex')}`;

const replacements = {
  CSP: csp,
  BUILD_INFO: buildInfo,
  STYLE: styleBlock,
  // The binaries are gzipped; the app unpacks them with the browser's DecompressionStream.
  SQLJS_WASM_BASE64: gzipSync(wasm, { level: 9 }).toString('base64'),
  SQLJS: sqljsBlock,
  D3: d3Block,
  MAPLIBRE: maplibreBlock,
  MAPLIBRE_WORKER_BASE64: gzipSync(maplibreWorker, { level: 9 }).toString('base64'),
  APP: appBlock,
};

const html = template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, key) => {
  if (!(key in replacements)) throw new Error(`Unknown template placeholder ${m}`);
  return replacements[key];
});

writeFileSync(join(root, 'plan-viewer.html'), html);
console.log(`Built plan-viewer.html (${(html.length / 1024).toFixed(0)} KB)`);
console.log(`  ${buildInfo}`);
