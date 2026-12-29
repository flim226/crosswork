  /* ---------------- Limits ---------------- */

  const MAX_FILE_BYTES = 1024 ** 3;
  const MAX_DB_BYTES = 1024 ** 3;
  const MAX_VERSION_BYTES = 4096;
  const MAX_ZIP_ENTRIES = 1000;
  const MAX_TEXT_BYTES = 512 * 1024 ** 2;
  const MAX_TEXT_TABLES = 2000;
  const MAX_TEXT_COLUMNS = 2000;
  const ALLOWED_EXTENSIONS = /\.(pln|txt|db|sqlite3?)$/i;
  const MAX_RENDER_ROWS = 2000;
  const INTERNAL_COL = /^mate::pln::/;

  /* ---------------- State ---------------- */

  let SQL = null;
  let db = null;
  let plan = null;
  let currentTab = 'overview';
  let rawTable = null;
  let showEmptyRawTables = false;
  const sortState = new Map();
  const TABLES = new Map();
  let topoState = null;
  let topoLayout = null;
  // Prefer a node's own X/Y (or longitude/latitude) over its site's.
  let topoOwnXY = false;
  let topoDirectional = true;
  let topoCurve = 1;
  let topoNodeScale = 1;
  // Group size: 0 draws each site as one node; above 0 it scales the rings around each site.
  let topoGroupScale = 1;
  const topoGrouped = () => topoGroupScale === 0;
  const ringScale = () => topoGroupScale || 1;
  let topoMax = false;
  let topoMap = false;
  let topoBaseMap = null;
  let topoFlex3d = false;
  let topoL1 = false;
  // Starting camera for the 3D panes: no rotation, so each pane keeps the 2D plot's orientation.
  const FA_START_YAW = 0;
  const FA_START_TILT = 60;
  let topoYaw = FA_START_YAW;
  let topoTilt = FA_START_TILT;
  let topoPaneGap = 1;
  let topoShowAlgo0 = true;
  const topoHiddenAlgos = new Set();
  let mapWorker = null;
  let mapWorkerSource = '';
  let utilSelection = null;
  let hebLimit = null;

  const $ = id => document.getElementById(id);

  /* ---------------- Safe HTML ---------------- */

  class SafeHtml {
    constructor(html) { this.html = html; }
    toString() { return this.html; }
  }

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function toHtml(v) {
    if (v instanceof SafeHtml) return v.html;
    if (Array.isArray(v)) return v.map(toHtml).join('');
    if (v === null || v === undefined || v === false) return '';
    return esc(v);
  }

  // Tagged template: every interpolated value is HTML-escaped unless it is already SafeHtml.
  function h(strings, ...values) {
    let out = strings[0];
    for (let i = 0; i < values.length; i++) out += toHtml(values[i]) + strings[i + 1];
    return new SafeHtml(out);
  }

  const ttPolicy = window.trustedTypes && window.trustedTypes.createPolicy
    ? window.trustedTypes.createPolicy('plan-viewer', { createHTML: s => s })
    : null;

  // The only script URLs the page may load are MapLibre's embedded worker, as the blob: URL made for it or the
  // data: URL MapLibre derives from that when the page has an opaque (file://) origin. Everything else is rejected.
  if (window.trustedTypes && window.trustedTypes.createPolicy) {
    window.trustedTypes.createPolicy('default', {
      createScriptURL: s => (mapWorker && (s === mapWorker.blobUrl || s === mapWorker.dataUrl) ? s : null),
    });
  }

  function setHtml(el, content) {
    if (!(content instanceof SafeHtml)) throw new TypeError('setHtml() only accepts SafeHtml built with h``');
    // eslint-disable-next-line no-unsanitized/property -- sole HTML sink; content comes from h``, which escapes all values.
    el.innerHTML = ttPolicy ? ttPolicy.createHTML(content.html) : content.html;
    for (const bar of el.querySelectorAll('[data-w]')) bar.style.width = `${bar.dataset.w}%`;
    for (const sw of el.querySelectorAll('[data-color]')) if (HEX_COLOR.test(sw.dataset.color)) sw.style.backgroundColor = sw.dataset.color;
  }

  const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

  /* ---------------- Formatting ---------------- */

  const isBlank = v => v === null || v === undefined || v === '';
  const num = v => (isBlank(v) || Number.isNaN(+v)) ? null : +v;
  const isTrue = v => ['T', 'TRUE', '1', 'YES'].includes(String(v ?? '').toUpperCase());
  const isFalse = v => ['F', 'FALSE', '0', 'NO'].includes(String(v ?? '').toUpperCase());

  function fmtNum(v, digits = 2) {
    const n = num(v);
    if (n === null) return '';
    // No digit grouping: integer columns are mostly identifiers (SIDs, ASNs, colors).
    return n.toLocaleString(undefined, { maximumFractionDigits: digits, useGrouping: false });
  }

  // Plan bandwidth values are in Mbps.
  function fmtBw(mbps) {
    const n = num(mbps);
    if (n === null) return '';
    const a = Math.abs(n);
    const trim = s => s.replace(/\.?0+$/, '');
    if (a >= 1e6) return `${trim((n / 1e6).toFixed(2))} Tbps`;
    if (a >= 1e3) return `${trim((n / 1e3).toFixed(2))} Gbps`;
    if (a >= 1 || a === 0) return `${trim(n.toFixed(2))} Mbps`;
    return `${trim((n * 1e3).toFixed(2))} Kbps`;
  }

  function boolTag(v) {
    if (isBlank(v)) return '';
    if (isTrue(v)) return h`<span class="tag tag-yes">Yes</span>`;
    if (isFalse(v)) return h`<span class="tag tag-no">No</span>`;
    return String(v);
  }

  function utilClass(p) {
    if (p === null || p === undefined) return 'u-none';
    if (p >= 90) return 'u-crit';
    if (p >= 70) return 'u-high';
    if (p >= 40) return 'u-mid';
    return 'u-low';
  }

  function utilBar(p) {
    if (p === null || p === undefined) return '';
    const w = Math.max(0, Math.min(100, p)).toFixed(2);
    return h`<div class="util"><div class="bar"><span class="${utilClass(p)}" data-w="${w}"></span></div><span class="pct">${p.toFixed(p < 10 ? 2 : 1)}%</span></div>`;
  }

  function tagList(v, max = 4) {
    if (isBlank(v)) return '';
    const items = String(v).split(';').filter(Boolean);
    return h`${items.slice(0, max).map(t => h`<span class="tag tag-muted">${t}</span>`)}${items.length > max
      ? h`<span class="tag tag-muted" title="${items.slice(max).join('\n')}">+${items.length - max}</span>` : ''}`;
  }

  // Demand endpoints look like "ipv6pfx{fcbb:bb03:101::/48}" or a plain node name.
  function prettyEndpoint(v) {
    if (isBlank(v)) return '';
    const m = String(v).match(/^(\w+)\{(.*)\}$/);
    if (!m) return String(v);
    const kindMap = { ipv6pfx: 'IPv6 prefix', ipv4pfx: 'IPv4 prefix', if: 'Interface', ee: 'External endpoint', as: 'AS', site: 'Site' };
    return h`<span class="tag tag-blue">${kindMap[m[1]] || m[1]}</span><span class="mono">${m[2]}</span>`;
  }

