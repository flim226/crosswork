(() => {
  'use strict';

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

  /* ---------------- Zip reader ---------------- */

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function isSqlite(u8) {
    const magic = 'SQLite format 3\0';
    if (!u8 || u8.length < magic.length) return false;
    for (let i = 0; i < magic.length; i++) if (u8[i] !== magic.charCodeAt(i)) return false;
    return true;
  }

  const isZip = u8 => u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04;

  /* ---------------- Text plan files (.txt) ---------------- */

  const TXT_TABLE_LINE = /^<([^<>\t]{1,128})>\s*$/;
  // A blank cell is NULL; '' is how the text format writes an empty string.
  const TXT_EMPTY_STRING = "''";
  const TXT_NUMBER = /^[-+]?(?:(?:0|[1-9]\d*)(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/;
  // Identifier columns stay TEXT even when every value looks numeric, matching the .pln schema
  // and keeping keys like a node named "100" comparable across tables.
  const TXT_TEXT_COL = /^(?:AS|ASN|Domain|SRLG|Property|Option|Value|Version|Title)$|(?:Name|Node[AB]?|Site|Interface[AB]?|Source|Destination|Tags|Description|UUID|ProcessID|Affinities|Exclude\w*|Include\w*)$/;

  function isTextPlan(u8) {
    const head = new TextDecoder('utf-8', { fatal: false }).decode(u8.subarray(0, 4096));
    for (const line of head.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      return TXT_TABLE_LINE.test(t);
    }
    return false;
  }

  function parseTextPlan(u8) {
    if (u8.length > MAX_TEXT_BYTES) throw new Error(`Text plan files are limited to ${MAX_TEXT_BYTES / 1024 ** 2} MB.`);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch { throw new Error('Invalid text plan: the file is not valid UTF-8.'); }
    const tables = new Map();
    let cur = null;
    let expectHeader = false;
    let lineNo = 0;
    for (const raw of text.split('\n')) {
      lineNo++;
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (!line.trim()) { cur = null; continue; }
      if (line.startsWith('#')) continue;
      const m = TXT_TABLE_LINE.exec(line);
      if (m) {
        const name = m[1].trim();
        cur = tables.get(name.toLowerCase());
        if (!cur) {
          if (tables.size >= MAX_TEXT_TABLES) throw new Error(`Invalid text plan: more than ${MAX_TEXT_TABLES} tables.`);
          cur = { name, cols: [], keys: [], rows: [] };
          tables.set(name.toLowerCase(), cur);
        }
        expectHeader = true;
        continue;
      }
      if (!cur) throw new Error(`Invalid text plan: line ${lineNo} is outside a <Table> section.`);
      const cells = line.split('\t');
      if (expectHeader) {
        // A repeated <Table> section appends to the same table; repeated header names get a suffix.
        const used = new Set();
        cur.map = cells.map((c, i) => {
          const base = c.trim() || `Column${i + 1}`;
          let name = base;
          for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}_${n}`;
          used.add(name.toLowerCase());
          let idx = cur.keys.indexOf(name.toLowerCase());
          if (idx < 0) {
            if (cur.cols.length >= MAX_TEXT_COLUMNS) throw new Error(`Invalid text plan: table ${cur.name} has more than ${MAX_TEXT_COLUMNS} columns.`);
            cur.cols.push(name);
            cur.keys.push(name.toLowerCase());
            idx = cur.cols.length - 1;
          }
          return idx;
        });
        expectHeader = false;
        continue;
      }
      const row = [];
      for (let i = 0; i < cur.map.length; i++) row[cur.map[i]] = cells[i] ?? '';
      cur.rows.push(row);
    }
    return [...tables.values()];
  }

  function textPlanDatabase(sql, u8) {
    const tables = parseTextPlan(u8);
    if (!tables.length) throw new Error('Invalid text plan: no <Table> sections found.');
    const tdb = new sql.Database();
    try {
      tdb.exec('BEGIN');
      for (const t of tables) {
        const types = t.cols.map((c, i) => {
          if (TXT_TEXT_COL.test(c)) return 'TEXT';
          let seen = false;
          let int = true;
          for (const r of t.rows) {
            const v = r[i];
            if (v === undefined || v === '' || v === TXT_EMPTY_STRING) continue;
            if (!TXT_NUMBER.test(v)) return 'TEXT';
            seen = true;
            if (!/^[-+]?\d+$/.test(v)) int = false;
          }
          return seen ? (int ? 'INTEGER' : 'REAL') : 'TEXT';
        });
        tdb.exec(`CREATE TABLE ${ident(t.name)} (${t.cols.map((c, i) => `${ident(c)} ${types[i]}`).join(', ')})`);
        if (!t.rows.length) continue;
        const stmt = tdb.prepare(`INSERT INTO ${ident(t.name)} VALUES (${t.cols.map(() => '?').join(', ')})`);
        try {
          for (const r of t.rows) {
            stmt.run(t.cols.map((_, i) => {
              const v = r[i];
              if (v === undefined || v === '') return null;
              if (v === TXT_EMPTY_STRING) return '';
              return types[i] === 'TEXT' ? v : Number(v);
            }));
          }
        } finally { stmt.free(); }
      }
      tdb.exec('COMMIT');
    } catch (err) {
      tdb.close();
      throw err;
    }
    return tdb;
  }

  function zipError(msg) { return new Error(`Invalid plan archive: ${msg}`); }

  function readZipDirectory(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const need = (off, len) => {
      if (!Number.isSafeInteger(off) || off < 0 || off + len > u8.length) throw zipError('structure points outside the file.');
    };
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw zipError('end of central directory not found.');
    let count = dv.getUint16(eocd + 10, true);
    let cdOffset = dv.getUint32(eocd + 16, true);
    if ((cdOffset === 0xFFFFFFFF || count === 0xFFFF) && eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50) {
      const z64 = Number(dv.getBigUint64(eocd - 12, true));
      need(z64, 56);
      if (dv.getUint32(z64, true) !== 0x06064b50) throw zipError('bad zip64 directory record.');
      count = Number(dv.getBigUint64(z64 + 32, true));
      cdOffset = Number(dv.getBigUint64(z64 + 48, true));
    }
    if (count > MAX_ZIP_ENTRIES) throw zipError(`too many entries (${count}).`);

    const decoder = new TextDecoder();
    const entries = [];
    let p = cdOffset;
    for (let n = 0; n < count; n++) {
      need(p, 46);
      if (dv.getUint32(p, true) !== 0x02014b50) throw zipError('corrupt central directory.');
      const flags = dv.getUint16(p + 8, true);
      const method = dv.getUint16(p + 10, true);
      const crc = dv.getUint32(p + 16, true);
      let compSize = dv.getUint32(p + 20, true);
      let size = dv.getUint32(p + 24, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      let localOff = dv.getUint32(p + 42, true);
      need(p + 46, nameLen + extraLen + commentLen);
      const name = decoder.decode(u8.subarray(p + 46, p + 46 + nameLen));
      let e = p + 46 + nameLen;
      const eEnd = e + extraLen;
      while (e + 4 <= eEnd) {
        const id = dv.getUint16(e, true);
        const sz = dv.getUint16(e + 2, true);
        if (id === 0x0001) {
          let q = e + 4;
          const take = () => { need(q, 8); const v = Number(dv.getBigUint64(q, true)); q += 8; return v; };
          if (size === 0xFFFFFFFF) size = take();
          if (compSize === 0xFFFFFFFF) compSize = take();
          if (localOff === 0xFFFFFFFF) localOff = take();
        }
        e += 4 + sz;
      }
      entries.push({ name, flags, method, crc, compSize, size, localOff });
      p += 46 + nameLen + extraLen + commentLen;
    }

    return { entries, need, dv };
  }

  async function inflateLimited(raw, expectedSize) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser lacks DecompressionStream; please use a recent Chrome, Edge, Firefox or Safari.');
    const out = new Uint8Array(expectedSize);
    const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    let written = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (written + value.length > expectedSize) {
        await reader.cancel();
        throw zipError('entry expands beyond its declared size.');
      }
      out.set(value, written);
      written += value.length;
    }
    if (written !== expectedSize) throw zipError('entry is shorter than its declared size.');
    return out;
  }

  async function extractEntry(u8, zip, entry, limit) {
    const { need, dv } = zip;
    if (entry.flags & 0x1) throw zipError(`${entry.name} is encrypted.`);
    if (entry.size > limit) throw zipError(`${entry.name} is too large (${(entry.size / 1024 ** 2).toFixed(0)} MB uncompressed).`);
    need(entry.localOff, 30);
    if (dv.getUint32(entry.localOff, true) !== 0x04034b50) throw zipError('bad local file header.');
    const dataStart = entry.localOff + 30 + dv.getUint16(entry.localOff + 26, true) + dv.getUint16(entry.localOff + 28, true);
    need(dataStart, entry.compSize);
    const raw = u8.subarray(dataStart, dataStart + entry.compSize);
    let data;
    if (entry.method === 0) {
      if (entry.compSize !== entry.size) throw zipError(`${entry.name} has inconsistent sizes.`);
      data = raw;
    } else if (entry.method === 8) {
      data = await inflateLimited(raw, entry.size);
    } else {
      throw zipError(`unsupported compression method ${entry.method} for ${entry.name}.`);
    }
    if (crc32(data) !== entry.crc) throw zipError(`${entry.name} failed its CRC check (file is corrupt).`);
    return data;
  }

  /* ---------------- File loading ---------------- */

  // Reads and removes an embedded base64 <script type="application/octet-stream"> block.
  function embeddedBytes(id) {
    const el = $(id);
    const b64 = el.textContent.trim();
    el.remove();
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(b64);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  const decodeWasm = () => embeddedBytes('sqljs-wasm');

  function mapWorkerUrl() {
    if (!mapWorker) {
      const source = new TextDecoder().decode(embeddedBytes('maplibre-worker'));
      mapWorker = {
        blobUrl: URL.createObjectURL(new Blob([source], { type: 'text/javascript' })),
        dataUrl: `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`,
      };
    }
    return mapWorker.blobUrl;
  }

  async function ensureSql() {
    if (!SQL) SQL = await initSqlJs({ wasmBinary: decodeWasm() });
    return SQL;
  }

  function setStatus(content) { setHtml($('status'), content); }

  async function loadFile(file) {
    setStatus(h`<div class="loading">⏳ Loading <b>${file.name}</b>…</div>`);
    try {
      if (!ALLOWED_EXTENSIONS.test(file.name)) throw new Error('Unsupported file type. Choose a .pln or .txt plan file (or a .db / .sqlite plan database).');
      if (file.size === 0) throw new Error('The file is empty.');
      if (file.size > MAX_FILE_BYTES) throw new Error(`The file is too large (${(file.size / 1024 ** 2).toFixed(0)} MB; limit ${MAX_FILE_BYTES / 1024 ** 2} MB).`);

      const [sql, buf] = await Promise.all([ensureSql(), file.arrayBuffer()]);
      const u8 = new Uint8Array(buf);
      let dbBytes;
      let textDb = null;
      let version = '';
      let members = [];
      if (isTextPlan(u8)) {
        textDb = textPlanDatabase(sql, u8);
        try {
          const v = textDb.exec(`SELECT Value FROM Network WHERE Property = 'Version' LIMIT 1`);
          version = String(v[0]?.values[0]?.[0] ?? '').slice(0, 64);
        } catch { /* Network table absent */ }
        version = version ? `${version} (text)` : 'text';
      } else if (isSqlite(u8)) {
        dbBytes = u8;
      } else if (isZip(u8)) {
        const zip = readZipDirectory(u8);
        members = zip.entries.map(e => e.name);
        const dbEntry = zip.entries.find(e => /(^|\/)network\.db$/i.test(e.name));
        if (!dbEntry) throw new Error(`No network.db found inside the archive (contents: ${members.join(', ') || 'none'}).`);
        dbBytes = await extractEntry(u8, zip, dbEntry, MAX_DB_BYTES);
        if (!isSqlite(dbBytes)) throw new Error('network.db inside the archive is not a SQLite database.');
        const vEntry = zip.entries.find(e => /(^|\/)version\.dat$/i.test(e.name));
        if (vEntry && vEntry.size <= MAX_VERSION_BYTES) {
          version = new TextDecoder().decode(await extractEntry(u8, zip, vEntry, MAX_VERSION_BYTES)).trim();
        }
      } else {
        throw new Error('Unrecognised file format. Expected a zipped plan file, a text plan file or a SQLite database.');
      }

      if (db) db.close();
      db = textDb || new sql.Database(dbBytes);
      // The plan is untrusted input: never write to it, and refuse unsafe functions in schema definitions.
      db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON;');
      plan = buildPlan({ name: file.name, size: file.size, version, members });

      setStatus(h``);
      const dz = $('dropzone');
      dz.classList.add('compact');
      $('dropzoneTitle').textContent = 'Open another plan';
      $('dropzoneHint').textContent = '— drop a file or click';
      $('app').classList.remove('hidden');
      $('filterText').value = '';
      currentTab = 'overview';
      rawTable = null;
      topoState = null;
      sortState.clear();
      utilSelection = null;
      hebLimit = null;
      setupTrafficLevels();
      render();
    } catch (err) {
      console.error(err);
      setStatus(h`<div class="error">❌ ${err && err.message ? err.message : String(err)}</div>`);
    }
  }

  function closePlan() {
    destroyBaseMap();
    if (db) db.close();
    db = null;
    plan = null;
    topoMax = false;
    document.body.classList.remove('topo-max');
    $('app').classList.add('hidden');
    $('dropzone').classList.remove('compact');
    $('dropzoneTitle').textContent = 'Drop a .pln or .txt file here';
    $('dropzoneHint').textContent = 'or click to browse';
    setStatus(h``);
  }

  /* ---------------- Plan model ---------------- */

  const ident = name => `"${String(name).replace(/"/g, '""')}"`;

  function query(sql) {
    try {
      const res = db.exec(sql);
      if (!res.length) return [];
      const { columns, values } = res[0];
      return values.map(v => Object.fromEntries(columns.map((c, i) => [c, v[i]])));
    } catch (e) {
      console.warn('Query failed:', sql, e);
      return [];
    }
  }

  function tableRows(name) {
    return plan && plan.tables.has(name) ? query(`SELECT * FROM ${ident(name)}`) : [];
  }

  function buildPlan(meta) {
    const tableNames = query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map(r => r.name);
    const counts = {};
    for (const t of tableNames) counts[t] = (query(`SELECT COUNT(*) AS c FROM ${ident(t)}`)[0] || {}).c || 0;

    const p = { meta, tables: new Set(tableNames), tableNames, counts };
    const get = name => (p.tables.has(name) ? query(`SELECT * FROM ${ident(name)}`) : []);

    p.network = get('Network');
    p.options = get('NetworkOptions');
    p.as = get('AS');
    p.sites = get('Sites');
    p.nodes = get('Nodes').filter(n => !isBlank(n.Name));
    p.interfaces = get('Interfaces');
    p.circuits = get('Circuits');
    p.lsps = get('LSPs');
    p.lspPaths = get('LSPPaths');
    p.pathSegLists = get('LSPPathWeightedSegmentLists');
    p.segHops = get('SegmentListHops');
    p.namedPathHops = get('NamedPathHops');
    p.demands = get('Demands');
    p.trafficLevels = get('TrafficLevels').map(r => r.Name).filter(Boolean);
    p.ifTraffic = get('InterfaceTraffic');
    p.demandTraffic = get('DemandTraffic');
    p.lspTraffic = get('LSPTraffic');
    p.nodeSids = get('NodeSIDs');
    p.srv6NodeSids = get('SRv6NodeSIDs');
    p.ifSids = get('InterfaceSIDs');
    p.ifAddrs = get('InterfaceIPAddresses');
    p.flexAlgos = get('FlexAlgorithms');
    p.nodeFlexAlgos = get('NodeFlexAlgorithms');
    p.faExcludeSrlgs = get('FlexAlgoExcludeSRLGs');
    p.faSrlgIfs = get('FlexAlgoSRLGInterfaces');
    p.srlgs = get('SRLGs');
    p.srlgCircuits = get('SRLGCircuits');
    p.srlgNodes = get('SRLGNodes');
    p.igpProcs = get('IGPProcessProtocols');
    p.csPolicies = get('CircuitStyleSRPolicies');
    p.serviceClasses = get('ServiceClasses');
    p.vpns = get('VPNs');
    p.l1Nodes = get('L1Nodes');
    p.l1Links = get('L1Links');
    p.l1Waypoints = get('L1LinkWaypoints');
    p.l1Circuits = get('L1Circuits');
    p.l1CircuitPaths = get('L1CircuitPaths');
    p.l1PathHops = get('L1CircuitPathHops');
    p.l1ActualHops = get('ActualL1CircuitPathHops');
    p.l3l1Links = get('L3L1Links');
    p.genTime = get('NetIntPlanFileGenerationTime');
    p.nodeLoopbacks = get('NodePrefixLoopbacks');
    p.plotLayouts = get('PlotLayouts');
    p.plotElements = get('PlotLayoutElements');
    p.plotOptions = get('PlotLayoutOptions');
    return p;
  }

  const ifKey = (node, intf) => `${node}\u0000${intf}`.toLowerCase();

  function groupBy(rows, keyFn) {
    const m = new Map();
    for (const r of rows) {
      const k = keyFn(r);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(r);
    }
    return m;
  }

  function computeDerived() {
    const p = plan;
    const level = $('trafficLevel').value || p.trafficLevels[0] || 'Default';
    const atLevel = t => (isBlank(t.TrafficLevel) || t.TrafficLevel === level) && isBlank(t.Queue);

    const ifTraffic = new Map();
    for (const t of p.ifTraffic) if (atLevel(t)) ifTraffic.set(ifKey(t.Node, t.Interface), num(t.TraffMeas));

    const circuitByIf = new Map();
    for (const c of p.circuits) {
      circuitByIf.set(ifKey(c.NodeA, c.InterfaceA), { c, side: 'A' });
      circuitByIf.set(ifKey(c.NodeB, c.InterfaceB), { c, side: 'B' });
    }

    const ifByKey = new Map(p.interfaces.map(i => [ifKey(i.Node, i.Interface), i]));

    const addrs = new Map();
    for (const a of p.ifAddrs) {
      const k = ifKey(a.Node, a.Interface);
      if (!addrs.has(k)) addrs.set(k, { v4: [], v6: [] });
      const e = addrs.get(k);
      if (!isBlank(a.IPv4Address)) e.v4.push(a.IPv4Address + (isBlank(a.IPv4PrefixLength) ? '' : `/${a.IPv4PrefixLength}`));
      if (!isBlank(a.IPv6Address)) e.v6.push(a.IPv6Address + (isBlank(a.IPv6PrefixLength) ? '' : `/${a.IPv6PrefixLength}`));
    }

    const adjSids = new Map();
    for (const [k, list] of groupBy(p.ifSids, s => ifKey(s.Node, s.Interface))) adjSids.set(k, list.map(s => s.SID));

    const ifCapacity = i => {
      const own = num(i.Capacity);
      if (own !== null) return own;
      const link = circuitByIf.get(ifKey(i.Node, i.Interface));
      return link ? num(link.c.Capacity) : null;
    };
    const ifUtil = i => {
      const t = ifTraffic.get(ifKey(i.Node, i.Interface));
      const cap = ifCapacity(i);
      return (t === null || t === undefined || !cap) ? null : (t / cap) * 100;
    };

    const circuitKey = c => [ifKey(c.NodeA, c.InterfaceA), ifKey(c.NodeB, c.InterfaceB)].sort().join('|');
    const srlgByCircuit = new Map();
    for (const [k, list] of groupBy(p.srlgCircuits, circuitKey)) srlgByCircuit.set(k, list.map(s => s.SRLG));

    p.derived = { level, ifTraffic, circuitByIf, ifByKey, addrs, adjSids, ifCapacity, ifUtil, srlgByCircuit, circuitKey };
  }

  function setupTrafficLevels() {
    const levels = plan.trafficLevels.length ? plan.trafficLevels : ['Default'];
    setHtml($('trafficLevel'), h`${levels.map(l => h`<option>${l}</option>`)}`);
    $('trafficLevelWrap').classList.toggle('hidden', levels.length < 2);
  }

  /* ---------------- Generic table renderer ---------------- */

  // cols: [{ key, label, type: 'num'|'text', value(row), html(row) -> SafeHtml|string, cls, tip }]
  function tableBlock(id, title, cols, rows, opts = {}) {
    TABLES.set(id, { title, cols, rows });
    return h`
      <div class="section-title">${title}
        <span class="badge badge-blue" id="${id}-count">${rows.length}</span>
        ${opts.badge || ''}
        <div class="actions"><button type="button" class="secondary small" data-action="csv" data-table="${id}">⬇ CSV</button></div>
      </div>
      ${opts.note ? h`<div class="note">${opts.note}</div>` : ''}
      <div class="table-wrap" id="${id}-wrap"></div>`;
  }

  const cellValue = (c, row) => (c.value ? c.value(row) : row[c.key]);

  function compareValues(va, vb) {
    if (isBlank(va) && isBlank(vb)) return 0;
    if (isBlank(va)) return 1;
    if (isBlank(vb)) return -1;
    const na = num(va);
    const nb = num(vb);
    if (na !== null && nb !== null) return na - nb;
    return String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' });
  }

  function filteredRows(id) {
    const t = TABLES.get(id);
    if (!t) return [];
    const filter = $('filterText').value.trim().toLowerCase();
    if (!filter) return t.rows;
    return t.rows.filter(r => t.cols.some(c => String(cellValue(c, r) ?? '').toLowerCase().includes(filter)));
  }

  function drawTable(id) {
    const t = TABLES.get(id);
    const wrap = $(`${id}-wrap`);
    if (!t || !wrap) return;
    const filter = $('filterText').value.trim().toLowerCase();
    let rows = filteredRows(id);
    const s = sortState.get(id);
    const sortCol = s && t.cols.find(c => c.key === s.col);
    if (sortCol) rows = [...rows].sort((a, b) => (s.asc ? 1 : -1) * compareValues(cellValue(sortCol, a), cellValue(sortCol, b)));

    const countEl = $(`${id}-count`);
    if (countEl) countEl.textContent = filter ? `${rows.length} / ${t.rows.length}` : String(t.rows.length);

    if (!t.rows.length) { setHtml(wrap, h`<div class="empty-state">No rows in this table</div>`); return; }
    if (!rows.length) { setHtml(wrap, h`<div class="empty-state">No rows match the filter</div>`); return; }

    const shown = rows.slice(0, MAX_RENDER_ROWS);
    const head = t.cols.map(c => h`<th data-action="sort" data-table="${id}" data-col="${c.key}" title="${c.tip || c.key}">${c.label ?? c.key}${s && s.col === c.key ? h`<span class="sort-arrow">${s.asc ? '▲' : '▼'}</span>` : ''}</th>`);
    const body = shown.map(r => h`<tr>${t.cols.map(c => {
      let content;
      if (c.html) {
        content = c.html(r);
      } else {
        const v = cellValue(c, r);
        content = isBlank(v) ? '' : (c.type === 'num' ? fmtNum(v, 4) : v);
      }
      const empty = content === '' || content === null || content === undefined || (content instanceof SafeHtml && content.html === '');
      const cls = [c.type === 'num' ? 'num' : '', c.cls || ''].join(' ').trim();
      return h`<td class="${cls}">${empty ? h`<span class="empty-cell">—</span>` : content}</td>`;
    })}</tr>`);
    const more = rows.length > shown.length
      ? h`<div class="note pad">Showing first ${MAX_RENDER_ROWS} of ${rows.length} rows — refine the filter or export CSV for all.</div>` : '';
    setHtml(wrap, h`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>${more}`);
  }

  function sortBy(id, colKey) {
    if (!TABLES.has(id)) return;
    const s = sortState.get(id);
    sortState.set(id, (s && s.col === colKey) ? { col: colKey, asc: !s.asc } : { col: colKey, asc: true });
    drawTable(id);
  }

  function drawAllTables() { for (const id of TABLES.keys()) drawTable(id); }

  function onFilter() {
    drawAllTables();
    if (currentTab === 'topology') highlightTopology();
    if (currentTab === 'demands') drawDemandChart();
  }

  // Neutralise values a spreadsheet would evaluate as a formula (CSV injection).
  function csvCell(v) {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  const safeFileStem = s => String(s).replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').replace(/^[.-]+/, '').slice(0, 80) || 'plan';

  function exportCsv(id) {
    const t = TABLES.get(id);
    if (!t) return;
    const lines = [t.cols.map(c => csvCell(c.label ?? c.key)).join(',')];
    for (const r of t.rows) lines.push(t.cols.map(c => csvCell(cellValue(c, r))).join(','));
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${safeFileStem(plan.meta.name)}-${safeFileStem(t.title)}.csv`;
    a.rel = 'noopener';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------------- Tabs ---------------- */

  const TAB_DEFS = [
    { id: 'overview', label: 'Overview', render: renderOverview },
    { id: 'utilisation', label: 'Utilisation', render: renderUtilisation },
    { id: 'topology', label: 'Topology', render: renderTopology },
    { id: 'nodes', label: 'Nodes', render: renderNodes, count: () => plan.nodes.length },
    { id: 'circuits', label: 'Circuits', render: renderCircuits, count: () => plan.circuits.length },
    { id: 'interfaces', label: 'Interfaces', render: renderInterfaces, count: () => plan.interfaces.length },
    { id: 'lsps', label: 'SR Policies / LSPs', render: renderLsps, count: () => plan.lsps.length },
    { id: 'demands', label: 'Demands', render: renderDemands, count: () => plan.demands.length },
    { id: 'sr', label: 'SR & Flex-Algo', render: renderSr, count: () => plan.flexAlgos.length + plan.nodeSids.length + plan.srv6NodeSids.length },
    { id: 'srlgs', label: 'SRLGs', render: renderSrlgs, count: () => plan.srlgs.length },
    { id: 'raw', label: 'All Tables', render: renderRaw, count: () => plan.tableNames.filter(t => plan.counts[t] > 0).length },
  ];

  function switchTab(id) {
    if (!TAB_DEFS.some(t => t.id === id)) return;
    currentTab = id;
    if (id !== 'topology') topoMax = false;
    render();
  }

  function setTopoMax(on) {
    topoMax = on;
    document.body.classList.toggle('topo-max', topoMax && currentTab === 'topology');
    const btn = $('topoMaxBtn');
    if (btn) {
      btn.textContent = topoMax ? '⤡ Restore' : '⛶ Maximize';
      btn.title = topoMax ? 'Restore the standard view (Esc)' : 'Give the topology the whole window';
      btn.setAttribute('aria-pressed', String(topoMax));
    }
    fitTopology();
  }

  function render() {
    if (!plan) return;
    computeDerived();
    const meta = plan.meta;
    const gen = plan.genTime[0] ? Object.values(plan.genTime[0]).filter(v => !isBlank(v)).join(' ') : '';
    setHtml($('fileMeta'), h`<b>${meta.name}</b> · ${(meta.size / 1024).toFixed(1)} KB${meta.version ? h` · plan format <b>${meta.version}</b>` : ''}${gen ? ` · generated ${gen}` : ''}`);

    setHtml($('tabs'), h`${TAB_DEFS.map(t => {
      const c = t.count ? t.count() : null;
      return h`<button type="button" class="tab ${t.id === currentTab ? 'active' : ''}" data-action="tab" data-tab="${t.id}" aria-current="${t.id === currentTab ? 'page' : 'false'}">${t.label}${c !== null ? h`<span class="count">${c}</span>` : ''}</button>`;
    })}`);

    TABLES.clear();
    destroyBaseMap();
    document.body.classList.toggle('topo-max', topoMax && currentTab === 'topology');
    const def = TAB_DEFS.find(t => t.id === currentTab) || TAB_DEFS[0];
    setHtml($('view'), def.render());
    drawAllTables();
    if (currentTab === 'topology') initTopology();
    if (currentTab === 'demands') drawDemandChart();
  }

  /* ---------------- Column helpers ---------------- */

  const col = (key, label, extra = {}) => ({ key, label, ...extra });
  const boolCol = (key, label) => col(key, label, { html: r => boolTag(r[key]) });
  const bwCol = (key, label, getter) => col(key, label, { type: 'num', value: getter || (r => num(r[key])), html: r => fmtBw(getter ? getter(r) : r[key]) });
  const utilCol = (key, label, getter) => col(key, label, { type: 'num', value: getter, html: r => utilBar(getter(r)) });
  const boldCol = (key, label) => col(key, label, { html: r => h`<b>${r[key]}</b>` });
  const tagsCol = () => col('Tags', 'Tags', { html: r => tagList(r.Tags) });

  function internalCols(rows) {
    if (!$('showInternal').checked || !rows.length) return [];
    return Object.keys(rows[0]).filter(k => INTERNAL_COL.test(k)).map(k => col(k, k.replace(/^mate::pln::id::/, ''), { cls: 'muted' }));
  }

  /* ---------------- Overview ---------------- */

  function kvList(rows, k, v) {
    if (!rows.length) return h`<div class="empty-state">None</div>`;
    return h`<dl class="kv">${rows.map(r => h`<dt>${r[k]}</dt><dd>${isBlank(r[v]) ? h`<span class="empty-cell">—</span>` : r[v]}</dd>`)}</dl>`;
  }

  function renderOverview() {
    const p = plan;
    const d = p.derived;
    const activeNodes = p.nodes.filter(n => isTrue(n.Active ?? 'T')).length;
    const activeCircuits = p.circuits.filter(c => isTrue(c.Active ?? 'T') && !isTrue(c.Failed)).length;
    const srPolicies = p.lsps.filter(l => /^SR/i.test(l.Type || '')).length;
    const totalCap = p.circuits.reduce((s, c) => s + (num(c.Capacity) ?? (num((d.ifByKey.get(ifKey(c.NodeA, c.InterfaceA)) || {}).Capacity) || 0)), 0);
    const demandTotal = p.demandTraffic.filter(t => isBlank(t.TrafficLevel) || t.TrafficLevel === d.level).reduce((s, t) => s + (num(t.Traffic) || 0), 0);
    const utils = p.interfaces.map(i => ({ i, u: d.ifUtil(i) })).filter(x => x.u !== null);
    const maxUtil = utils.reduce((m, x) => Math.max(m, x.u), 0);
    const hot = utils.filter(x => x.u >= 70).length;

    const card = (label, value, cls = 'blue', sub = '') =>
      h`<div class="stat-card"><div class="label">${label}</div><div class="value ${cls}">${value}</div>${sub ? h`<div class="sub">${sub}</div>` : ''}</div>`;

    const cards = [
      card('Sites', p.sites.length),
      card('Nodes', p.nodes.length, 'blue', `${activeNodes} active`),
      card('Circuits', p.circuits.length, 'green', `${activeCircuits} up · ${fmtBw(totalCap)}`),
      card('Interfaces', p.interfaces.length, 'green'),
      card('SR Policies / LSPs', p.lsps.length, 'orange', `${srPolicies} SR · ${p.lsps.length - srPolicies} other`),
      card('Demands', p.demands.length, 'orange', `${fmtBw(demandTotal)} total`),
      card('Flex-Algos', new Set(p.flexAlgos.map(f => f.SRAlgorithm)).size),
      card('SRLGs', p.srlgs.length),
      card('Peak Utilisation', utils.length ? `${maxUtil.toFixed(1)}%` : '—', maxUtil >= 90 ? 'red' : maxUtil >= 70 ? 'orange' : 'green', `${hot} interface(s) ≥ 70%`),
    ];
    if (p.vpns.length) cards.push(card('VPNs', p.vpns.length));
    if (p.l1Nodes.length || p.l1Links.length) cards.push(card('L1 Nodes / Links', `${p.l1Nodes.length} / ${p.l1Links.length}`));

    const fileInfo = [
      { k: 'File', v: p.meta.name },
      { k: 'Size', v: `${(p.meta.size / 1024).toFixed(1)} KB` },
      { k: 'Container', v: p.meta.members.length ? `zip (${p.meta.members.join(', ')})` : 'raw SQLite' },
      { k: 'Plan format version', v: p.meta.version },
      { k: 'Tables (non-empty / total)', v: `${p.tableNames.filter(t => p.counts[t] > 0).length} / ${p.tableNames.length}` },
      { k: 'IGP processes', v: p.igpProcs.map(g => `${g.IGPProcessID} (${g.IGPProtocol})`).join(', ') },
      { k: 'Traffic levels', v: p.trafficLevels.join(', ') },
      { k: 'Service classes', v: p.serviceClasses.map(s => s.Name).join(', ') },
    ];

    const top = utils.sort((a, b) => b.u - a.u).slice(0, 10).map(x => x.i);
    const topCols = interfaceCols().filter(c => ['Node', 'Interface', 'Remote', 'Capacity', 'Traffic', 'Util'].includes(c.key));
    const asCols = [col('ASN', 'ASN'), col('Name', 'Name'), col('Type', 'Type'), col('IGPProtocol', 'IGP'), col('ExternalMesh', 'External mesh')];

    return h`
      <div class="stats">${cards}</div>
      <div class="grid-2">
        <div>
          <div class="section-title">Plan file</div>${kvList(fileInfo, 'k', 'v')}
          <div class="section-title">Network properties</div>${kvList(p.network, 'Property', 'Value')}
        </div>
        <div>
          <div class="section-title">Network options</div>${kvList(p.options, 'Option', 'Value')}
          ${p.as.length ? tableBlock('as', 'Autonomous Systems', asCols, p.as) : ''}
        </div>
      </div>
      ${tableBlock('topUtil', 'Top utilised interfaces', topCols, top, { note: h`Measured traffic for level <b>${d.level}</b> divided by interface capacity.` })}`;
  }

  /* ---------------- Utilisation by capacity range ---------------- */

  // Range lower bounds in Mbps. Ranges above the plan's largest capacity are dropped,
  // and the top remaining range ends at (and includes) that maximum.
  const RANGE_LOWER_BOUNDS = [0, 10e3, 40e3, 100e3, 400e3];

  const CAP_BANDS = [
    { id: 'u-idle', label: '<1%', test: u => u < 1 },
    { id: 'u-low', label: '1–<40%', test: u => u < 40 },
    { id: 'u-mid', label: '40–<70%', test: u => u < 70 },
    { id: 'u-high', label: '70–<90%', test: u => u < 90 },
    { id: 'u-crit', label: '≥90%', test: () => true },
    { id: 'u-none', label: 'No data' },
  ];

  const capBand = u => (u === null || u === undefined ? 'u-none' : CAP_BANDS.find(b => b.test && b.test(u)).id);
  const fmtPct = p => `${Math.round(p * 10) / 10}%`;

  function capacityRanges(maxCap) {
    const lows = RANGE_LOWER_BOUNDS.filter(lo => lo <= maxCap);
    return lows.map((lo, i) => {
      const last = i === lows.length - 1;
      let label;
      if (!last) label = i === 0 ? `Below ${fmtBw(lows[1])}` : `${fmtBw(lo)} to <${fmtBw(lows[i + 1])}`;
      else if (i === 0) label = `Up to ${fmtBw(maxCap)} (max)`;
      else if (lo === maxCap) label = `${fmtBw(maxCap)} (max)`;
      else label = `${fmtBw(lo)} to ${fmtBw(maxCap)} (max)`;
      return { id: `r${i + 1}`, min: lo, label };
    });
  }

  function capacityMatrix() {
    const d = plan.derived;
    const items = plan.interfaces.map(i => ({ i, cap: d.ifCapacity(i), util: d.ifUtil(i) }));
    const maxCap = items.reduce((m, x) => (x.cap > 0 && x.cap > m ? x.cap : m), 0) || null;
    const ranges = maxCap ? capacityRanges(maxCap) : [];
    const rows = [...ranges, { id: 'unknown', label: 'Unknown capacity' }].map(range => ({
      range, total: 0, utils: [], bands: Object.fromEntries(CAP_BANDS.map(b => [b.id, []])),
    }));
    const byId = new Map(rows.map(r => [r.range.id, r]));
    for (const x of items) {
      let id = 'unknown';
      if (maxCap && x.cap > 0) id = ranges.findLast(r => x.cap >= r.min).id;
      const row = byId.get(id);
      row.total++;
      row.bands[capBand(x.util)].push(x.i);
      if (x.util !== null) row.utils.push(x.util);
    }
    return { maxCap, total: items.length, rows: rows.filter(r => r.range.id !== 'unknown' || r.total) };
  }

  function capBar(row) {
    if (!row.total) return h`<div class="cap-bar empty">No interfaces</div>`;
    const segs = CAP_BANDS.filter(b => row.bands[b.id].length).map(b => {
      const count = row.bands[b.id].length;
      const pct = (count / row.total) * 100;
      const selected = utilSelection && utilSelection.range === row.range.id && utilSelection.band === b.id;
      const tip = `${row.range.label} · ${b.label}: ${count} of ${row.total} interfaces (${fmtPct(pct)})`;
      return h`<button type="button" class="cap-seg ${b.id} ${selected ? 'selected' : ''}" data-action="util-cell" data-range="${row.range.id}" data-band="${b.id}" data-w="${pct.toFixed(3)}" title="${tip}" aria-label="${tip}" aria-pressed="${selected ? 'true' : 'false'}">${pct >= 7 ? fmtPct(pct) : ''}</button>`;
    });
    return h`<div class="cap-bar">${segs}</div>`;
  }

  function renderUtilisation() {
    if (!plan.interfaces.length) return h`<div class="empty-state">This plan has no interfaces</div>`;
    const m = capacityMatrix();
    if (!m.maxCap) return h`<div class="empty-state">No interface in this plan has a capacity, so capacity ranges cannot be derived</div>`;
    const level = plan.derived.level;

    const legend = h`<div class="cap-legend">${CAP_BANDS.map(b => h`<span><i class="${b.id}"></i>${b.label}</span>`)}</div>`;
    const chart = h`<div class="cap-chart">${m.rows.map(row => h`
      <div class="cap-row">
        <div class="cap-label"><b>${row.range.label}</b><span class="muted">${row.total} interface${row.total === 1 ? '' : 's'} (${fmtPct((row.total / m.total) * 100)})</span></div>
        ${capBar(row)}
      </div>`)}</div>`;

    const summaryRows = m.rows.map(row => ({
      _range: row.range.label,
      _total: row.total,
      _share: (row.total / m.total) * 100,
      _avg: row.utils.length ? row.utils.reduce((s, u) => s + u, 0) / row.utils.length : null,
      _peak: row.utils.length ? row.utils.reduce((p, u) => Math.max(p, u), -Infinity) : null,
      _bands: Object.fromEntries(CAP_BANDS.map(b => [b.id, row.bands[b.id].length])),
    }));
    const pctOf = (n, total) => (total ? (n / total) * 100 : 0);
    const summaryCols = [
      boldCol('_range', 'Capacity range'),
      col('_total', 'Interfaces', { type: 'num' }),
      col('_share', '% of all', { type: 'num', html: r => fmtPct(r._share) }),
      utilCol('_avg', 'Avg util', r => r._avg),
      utilCol('_peak', 'Peak util', r => r._peak),
      ...CAP_BANDS.map(b => col(`band:${b.id}`, b.label, {
        type: 'num',
        value: r => r._bands[b.id],
        html: r => (r._bands[b.id] ? h`${r._bands[b.id]} <span class="muted">(${fmtPct(pctOf(r._bands[b.id], r._total))})</span>` : ''),
      })),
    ];

    const parts = [
      h`<div class="section-title">Interface utilisation by capacity range <span class="badge badge-blue">${m.total} interfaces</span></div>
        <div class="note">Ranges use boundaries at 10G, 40G, 100G and 400G, up to the largest interface capacity in this plan, <b>${fmtBw(m.maxCap)}</b>. Each bar shows the share of that range's interfaces in each utilisation band (traffic level <b>${level}</b>). Click a segment to list its interfaces.</div>
        ${legend}${chart}`,
      tableBlock('capSummary', 'Capacity range summary', summaryCols, summaryRows),
    ];

    const sel = utilSelection && m.rows.find(r => r.range.id === utilSelection.range);
    const band = sel && CAP_BANDS.find(b => b.id === utilSelection.band);
    if (sel && band) {
      parts.push(tableBlock('capDrill', `${sel.range.label} · ${band.label}`, interfaceCols(), sel.bands[band.id],
        { note: 'Interfaces in the selected segment. Click the segment again to clear.' }));
    }
    return h`${parts}`;
  }

  function selectUtilCell(rangeId, bandId) {
    if (!/^(r[1-5]|unknown)$/.test(rangeId || '') || !CAP_BANDS.some(b => b.id === bandId)) return;
    const same = utilSelection && utilSelection.range === rangeId && utilSelection.band === bandId;
    utilSelection = same ? null : { range: rangeId, band: bandId };
    render();
  }

  /* ---------------- Nodes ---------------- */

  function renderNodes() {
    const p = plan;
    const lc = v => String(v).toLowerCase();
    const sidsByNode = groupBy(p.nodeSids, s => lc(s.Node));
    const srv6ByNode = groupBy(p.srv6NodeSids, s => lc(s.Node));
    const ifsByNode = groupBy(p.interfaces, i => lc(i.Node));

    const rows = p.nodes.map(n => {
      const k = lc(n.Name);
      const sids = sidsByNode.get(k) || [];
      return {
        ...n,
        _prefixSid: sids.filter(s => String(s.SRAlgorithm ?? 0) === '0' && !isTrue(s.IPV6)).map(s => s.SID).join(', '),
        _algoSids: sids.filter(s => String(s.SRAlgorithm ?? 0) !== '0'),
        _srv6: srv6ByNode.get(k) || [],
        _ifCount: (ifsByNode.get(k) || []).length,
      };
    });

    const cols = [
      boldCol('Name', 'Node'),
      col('Site', 'Site'),
      col('Function', 'Function'),
      col('Type', 'Type'),
      boolCol('Active', 'Active'),
      boolCol('Failed', 'Failed'),
      col('IPAddress', 'IPv4', { cls: 'mono' }),
      col('IPV6Address', 'IPv6', { cls: 'mono' }),
      col('AS', 'AS'),
      col('_prefixSid', 'Prefix SID', { cls: 'mono' }),
      col('_algoSids', 'Flex-Algo SIDs', {
        value: r => r._algoSids.map(s => `${s.SRAlgorithm}:${s.SID}`).join(' '),
        html: r => h`${r._algoSids.map(s => h`<span class="tag tag-amber" title="Algo ${s.SRAlgorithm}">${s.SRAlgorithm} → ${s.SID}</span>`)}`,
        cls: 'wrap',
      }),
      col('_srv6', 'SRv6 locators', {
        value: r => r._srv6.map(s => s.SID).join(' '),
        html: r => h`${r._srv6.map(s => h`<div class="mono"><span class="muted">${s.SRAlgorithm}</span> ${s.SID}</div>`)}`,
      }),
      col('_ifCount', 'Intfs', { type: 'num' }),
      col('MaximumSIDDepth', 'MSD', { type: 'num', tip: 'Maximum SID depth' }),
      boolCol('SRCapable', 'SR'),
      boolCol('PCEPInstantiation', 'PCEP'),
      col('Vendor', 'Vendor'),
      col('Model', 'Model'),
      col('OS', 'OS'),
      tagsCol(),
      ...internalCols(rows),
    ];
    return tableBlock('nodes', 'Nodes', cols, rows);
  }

  /* ---------------- Interfaces ---------------- */

  function interfaceCols() {
    const d = plan.derived;
    const k = r => ifKey(r.Node, r.Interface);
    const remote = r => {
      const link = d.circuitByIf.get(k(r));
      if (!link) return '';
      return link.side === 'A' ? `${link.c.NodeB} ${link.c.InterfaceB}` : `${link.c.NodeA} ${link.c.InterfaceA}`;
    };
    const traffic = r => d.ifTraffic.get(k(r)) ?? null;
    const addr = r => d.addrs.get(k(r)) || { v4: [], v6: [] };
    const lines = list => h`${list.map((v, i) => h`${i ? h`<br>` : ''}${v}`)}`;
    const sids = r => d.adjSids.get(k(r)) || [];
    return [
      boldCol('Node', 'Node'),
      col('Interface', 'Interface', { cls: 'mono' }),
      col('Remote', 'Remote end', { value: remote, html: r => { const v = remote(r); return v ? h`<span class="arrow">↔</span> ${v}` : ''; } }),
      col('IPv4', 'IPv4', { value: r => addr(r).v4.join(' '), html: r => lines(addr(r).v4), cls: 'mono' }),
      col('IPv6', 'IPv6', { value: r => addr(r).v6.join(' '), html: r => lines(addr(r).v6), cls: 'mono' }),
      bwCol('Capacity', 'Capacity', r => d.ifCapacity(r)),
      bwCol('Traffic', 'Traffic', traffic),
      utilCol('Util', 'Utilisation', r => d.ifUtil(r)),
      col('IGPMetric', 'IGP', { type: 'num' }),
      col('TEMetric', 'TE', { type: 'num' }),
      col('IPv6IGPMetric', 'IGPv6', { type: 'num' }),
      col('IPv6TEMetric', 'TEv6', { type: 'num' }),
      col('Delay', 'Delay (ms)', { type: 'num' }),
      col('AdjSIDs', 'Adj SIDs', { value: r => sids(r).join(' '), html: r => h`${sids(r).map(s => h`<span class="tag tag-amber">${s}</span>`)}`, cls: 'wrap' }),
      col('ISISLevel', 'IS-IS level'),
      col('IGPProcessID', 'IGP proc'),
      col('Affinities', 'Affinities'),
      col('FlexAlgoAffinities', 'FA affinities'),
      col('NetIntOperStatus', 'Oper status'),
      col('Description', 'Description'),
    ];
  }

  function renderInterfaces() {
    const rows = plan.interfaces;
    return tableBlock('interfaces', 'Interfaces', [...interfaceCols(), ...internalCols(rows)], rows,
      { note: h`Traffic is the measured value for level <b>${plan.derived.level}</b>. Bandwidth values are stored in Mbps.` });
  }

  /* ---------------- Circuits ---------------- */

  function circuitRows() {
    const d = plan.derived;
    const pct = (t, cap) => (t === null || t === undefined || !cap) ? null : (t / cap) * 100;
    return plan.circuits.map(c => {
      const ia = d.ifByKey.get(ifKey(c.NodeA, c.InterfaceA)) || {};
      const ib = d.ifByKey.get(ifKey(c.NodeB, c.InterfaceB)) || {};
      const capA = num(ia.Capacity);
      const capB = num(ib.Capacity);
      const cap = num(c.Capacity) ?? (capA !== null && capB !== null ? Math.min(capA, capB) : (capA ?? capB));
      const tA = d.ifTraffic.get(ifKey(c.NodeA, c.InterfaceA)) ?? null;
      const tB = d.ifTraffic.get(ifKey(c.NodeB, c.InterfaceB)) ?? null;
      const uA = pct(tA, capA ?? cap);
      const uB = pct(tB, capB ?? cap);
      return {
        ...c, _ia: ia, _ib: ib, _cap: cap, _tA: tA, _tB: tB, _uA: uA, _uB: uB,
        _maxU: (uA === null && uB === null) ? null : Math.max(uA ?? 0, uB ?? 0),
        _srlgs: d.srlgByCircuit.get(d.circuitKey(c)) || [],
      };
    });
  }

  function renderCircuits() {
    const rows = circuitRows();
    const pair = (a, b) => `${a ?? ''} / ${b ?? ''}`;
    const cols = [
      col('Name', 'Name'),
      boldCol('NodeA', 'Node A'),
      col('InterfaceA', 'Interface A', { cls: 'mono' }),
      boldCol('NodeB', 'Node B'),
      col('InterfaceB', 'Interface B', { cls: 'mono' }),
      bwCol('_cap', 'Capacity', r => r._cap),
      bwCol('_tA', 'Traffic A→B', r => r._tA),
      utilCol('_uA', 'Util A→B', r => r._uA),
      bwCol('_tB', 'Traffic B→A', r => r._tB),
      utilCol('_uB', 'Util B→A', r => r._uB),
      col('_igp', 'IGP A / B', { value: r => pair(r._ia.IGPMetric, r._ib.IGPMetric) }),
      col('_te', 'TE A / B', { value: r => pair(r._ia.TEMetric, r._ib.TEMetric) }),
      col('_delay', 'Delay A / B (ms)', { value: r => pair(r._ia.Delay ?? r.Delay, r._ib.Delay ?? r.Delay) }),
      col('Distance', 'Distance', { type: 'num' }),
      boolCol('Active', 'Active'),
      boolCol('Failed', 'Failed'),
      col('_srlgs', 'SRLGs', { value: r => r._srlgs.join(' '), html: r => h`${r._srlgs.map(s => h`<span class="tag tag-blue">${s}</span>`)}` }),
      col('ParallelGroupName', 'Parallel group'),
      tagsCol(),
      ...internalCols(plan.circuits),
    ];
    return tableBlock('circuits', 'Circuits', cols, rows,
      { note: 'Each circuit joins two interfaces. Metrics, delay and utilisation are shown per direction.' });
  }

  /* ---------------- SR Policies / LSPs ---------------- */

  function buildLspRows() {
    const p = plan;
    const d = p.derived;
    const key = (lsp, src) => `${lsp}\u0000${src}`.toLowerCase();
    const byStep = (a, b) => (num(a.Step) ?? 0) - (num(b.Step) ?? 0);

    const paths = groupBy(p.lspPaths, r => key(r.LSP, r.Source));
    const segLists = groupBy(p.pathSegLists, w => `${key(w.LSP, w.Source)}\u0000${w.PathOption}`);
    const hops = groupBy(p.segHops, r => `${r.Source}\u0000${r.Name}`.toLowerCase());
    for (const list of hops.values()) list.sort(byStep);
    const namedHops = groupBy(p.namedPathHops, r => `${r.Source}\u0000${r.PathName}`.toLowerCase());
    for (const list of namedHops.values()) list.sort(byStep);

    const traffic = new Map();
    for (const t of p.lspTraffic) {
      if ((isBlank(t.TrafficLevel) || t.TrafficLevel === d.level) && isBlank(t.Queue)) traffic.set(key(t.Name, t.Source), num(t.TraffMeas));
    }

    return p.lsps.map(l => {
      const lk = key(l.Name, l.Source);
      const lp = (paths.get(lk) || []).slice().sort((a, b) =>
        (num(b.Preference) ?? 0) - (num(a.Preference) ?? 0) || (num(a.PathOption) ?? 0) - (num(b.PathOption) ?? 0));
      const cps = lp.map(path => ({
        path,
        lists: (segLists.get(`${lk}\u0000${path.PathOption}`) || []).map(w => ({
          weight: w.Weight,
          hops: hops.get(`${w.Source}\u0000${w.SLName}`.toLowerCase()) || [],
        })),
        named: namedHops.get(`${path.Source}\u0000${path.PathName}`.toLowerCase()) || [],
      }));
      return { ...l, _cps: cps, _traffic: traffic.get(lk) ?? null };
    });
  }

  function hopChip(hop) {
    const target = [hop.SegmentNode || hop.Node, hop.SegmentInterface, hop.SegmentLSP, hop.SegmentAnycastGroup].filter(v => !isBlank(v)).join(' ');
    const sid = hop.SRv6SID || hop.SID || '';
    return h`<span class="hop">${hop.Type ? h`<span class="muted">${hop.Type}</span> ` : ''}${target}${sid ? h`<span class="sid">${sid}</span>` : ''}</span>`;
  }

  const hopChain = (source, list) => h`<div class="hops"><span class="hop">${source}</span>${list.map(x => h`<span class="arrow">→</span>${hopChip(x)}`)}</div>`;

  function cpHtml(cp, l) {
    const p = cp.path;
    const active = String(l.ActivePath ?? '') === String(p.PathOption ?? '');
    const name = p.SRCandidatePathName || p.PathName;
    const bits = [
      h`<span class="tag ${active ? 'tag-yes' : 'tag-muted'}" title="Path option ${p.PathOption}">${active ? '★ ' : ''}pref ${p.Preference ?? '—'}</span>`,
      name ? h`<b>${name}</b>` : '',
      p.MetricType ? h`<span class="tag tag-blue">${p.MetricType}</span>` : '',
      isTrue(p.Dynamic) ? h`<span class="tag tag-amber">dynamic</span>` : '',
      isTrue(p.Standby) ? h`<span class="tag tag-muted">standby</span>` : '',
      !isBlank(p.ProtocolOrigin) ? h`<span class="tag tag-muted">origin ${p.ProtocolOrigin}</span>` : '',
      !isBlank(p.Exclude) ? h`<span class="tag tag-no">excl ${p.Exclude}</span>` : '',
      !isBlank(p.Include) ? h`<span class="tag tag-yes">incl ${p.Include}</span>` : '',
    ].filter(Boolean).map(b => h`${b} `);
    const lists = cp.lists.filter(s => s.hops.length);
    const segs = lists.map(s => (cp.lists.length > 1
      ? h`<div class="hops"><span class="muted">w${s.weight}</span></div>${hopChain(l.Source, s.hops)}`
      : hopChain(l.Source, s.hops)));
    const named = !lists.length && cp.named.length ? hopChain(l.Source, cp.named) : '';
    return h`<div class="path-line">${bits}${segs}${named}</div>`;
  }

  function renderLsps() {
    const rows = buildLspRows();
    const typeTag = t => {
      if (isBlank(t)) return '';
      const cls = /srv6/i.test(t) ? 'tag-amber' : /^sr/i.test(t) ? 'tag-blue' : 'tag-muted';
      return h`<span class="tag ${cls}">${t}</span>`;
    };
    const cols = [
      boldCol('Name', 'Name'),
      col('Source', 'Headend'),
      col('Destination', 'Endpoint', { html: r => h`${r.Destination}${r.DestinationIP ? h` <span class="muted mono">${r.DestinationIP}</span>` : ''}` }),
      col('Type', 'Type', { html: r => typeTag(r.Type) }),
      col('PolicyColor', 'Color'),
      boolCol('Active', 'Active'),
      col('_paths', 'Candidate paths & segment lists', {
        value: r => r._cps.map(cp => [cp.path.SRCandidatePathName, cp.path.PathName, cp.path.MetricType,
          ...cp.lists.flatMap(s => s.hops.map(x => `${x.SegmentNode || ''} ${x.SID || x.SRv6SID || ''}`))].join(' ')).join(' '),
        html: r => h`${r._cps.map(cp => cpHtml(cp, r))}`,
        cls: 'wrap wide',
      }),
      bwCol('SetupBW', 'Setup BW'),
      bwCol('_traffic', 'Traffic', r => r._traffic),
      col('ActivePath', 'Active path', { type: 'num' }),
      col('SID', 'BSID'),
      col('DisjointGroup', 'Disjoint group'),
      boolCol('PCEDelegated', 'PCE delegated'),
      col('Class', 'Class'),
      col('Description', 'Description'),
      tagsCol(),
      ...internalCols(plan.lsps),
    ];
    const parts = [tableBlock('lsps', 'SR Policies / LSPs', cols, rows,
      { note: '★ marks the active candidate path. Each hop shows the segment type, target and SID.' })];
    if (plan.csPolicies.length) {
      parts.push(tableBlock('cspol', 'Circuit-Style SR Policies', [
        col('NodeA', 'Node A'), col('NodeAIP', 'Node A IP', { cls: 'mono' }),
        col('NodeB', 'Node B'), col('NodeBIP', 'Node B IP', { cls: 'mono' }),
        col('Color', 'Color'), tagsCol(),
      ], plan.csPolicies));
    }
    return h`${parts}`;
  }

  /* ---------------- Demands ---------------- */

  function renderDemands() {
    const d = plan.derived;
    const key = r => `${r.Name}\u0000${r.Source}\u0000${r.Destination}\u0000${r.ServiceClass}`.toLowerCase();
    const traffic = new Map();
    for (const t of plan.demandTraffic) {
      if (isBlank(t.TrafficLevel) || t.TrafficLevel === d.level) traffic.set(key(t), num(t.Traffic));
    }
    const rows = plan.demands.map(r => ({ ...r, _traffic: traffic.get(key(r)) ?? null }));
    const total = rows.reduce((s, r) => s + (r._traffic || 0), 0);
    const share = r => (total ? ((r._traffic || 0) / total) * 100 : null);
    const cols = [
      col('Name', 'Name'),
      col('Source', 'Source', { html: r => prettyEndpoint(r.Source) }),
      col('Destination', 'Destination', { html: r => prettyEndpoint(r.Destination) }),
      col('ServiceClass', 'Service class'),
      bwCol('_traffic', 'Traffic', r => r._traffic),
      utilCol('_share', 'Share', share),
      boolCol('Active', 'Active'),
      boolCol('Reroutable', 'Reroutable'),
      boolCol('RequireLSP', 'Require LSP'),
      col('PrivateLSPName', 'Private LSP'),
      col('Topology', 'Topology'),
      col('Domain', 'Domain'),
      col('LatencyBound', 'Latency bound', { type: 'num' }),
      tagsCol(),
      ...internalCols(plan.demands),
    ];
    const chart = h`
      <div class="section-title">Demand flows <span class="badge badge-blue" id="hebCount"></span></div>
      <div class="note" id="hebNote"></div>
      <div class="heb-controls">
        <label for="hebLimit">Demands graphed (largest first, max ${HEB_MAX_DEMANDS})</label>
        <input type="range" id="hebLimit" min="1" max="1" step="1" value="1" data-action="heb-limit">
        <output id="hebLimitValue" for="hebLimit"></output>
      </div>
      <div class="cap-legend"><span><i class="heb-sw-link"></i>Demand flow (width = traffic)</span><span><i class="heb-sw-out"></i>Outgoing from hovered node</span><span><i class="heb-sw-in"></i>Incoming to hovered node</span></div>
      <div class="heb-wrap" id="hebWrap"></div>`;
    return h`${chart}${tableBlock('demands', 'Demands', cols, rows, {
      badge: h`<span class="badge badge-green">${fmtBw(total)} total</span>`,
      note: h`Traffic level <b>${d.level}</b>. Share is each demand's fraction of total demand traffic.`,
    })}`;
  }

  /* ---------------- Demand flows: hierarchical edge bundling ---------------- */

  const HEB_BETA = 0.85;
  const HEB_MAX_DEMANDS = 1000;

  // Maps a demand endpoint to a node leaf, or to an "External" leaf when it cannot be resolved.
  function endpointResolver() {
    const nodeByName = new Map(plan.nodes.map(n => [String(n.Name).toLowerCase(), n.Name]));
    const byPrefix = new Map();
    const addPrefix = (prefix, node) => { if (!isBlank(prefix) && !isBlank(node)) byPrefix.set(String(prefix).toLowerCase(), node); };
    for (const s of plan.srv6NodeSids) addPrefix(s.SID, s.Node);
    for (const l of plan.nodeLoopbacks) addPrefix(`${l.IPAddress}/32`, l.Node);
    for (const n of plan.nodes) {
      addPrefix(`${n.IPAddress}/32`, n.Name);
      addPrefix(`${n.IPV6Address}/128`, n.Name);
    }
    return v => {
      if (isBlank(v)) return null;
      const s = String(v);
      const m = s.match(/^(\w+)\{(.*)\}$/);
      if (!m) return nodeByName.has(s.toLowerCase()) ? { node: nodeByName.get(s.toLowerCase()) } : { external: s };
      const inner = m[2].toLowerCase();
      if (/pfx$/i.test(m[1])) {
        const node = byPrefix.get(inner) || byPrefix.get(`${inner}/${inner.includes(':') ? 128 : 32}`);
        return node ? { node } : { external: m[2] };
      }
      const head = inner.split('|')[0];
      return nodeByName.has(head) ? { node: nodeByName.get(head) } : { external: m[2] };
    };
  }

  // Group path from the root for a node: its site chain (via ParentSite), else its AS when there are several.
  function nodeGroupPathFn() {
    const parent = new Map(plan.sites.map(s => [s.Name, s.ParentSite]));
    const nodeInfo = new Map(plan.nodes.map(n => [n.Name, n]));
    const useSites = plan.nodes.some(n => !isBlank(n.Site));
    const useAs = !useSites && new Set(plan.nodes.map(n => n.AS ?? '')).size > 1;
    return name => {
      const n = nodeInfo.get(name) || {};
      if (useSites) {
        const path = [];
        const seen = new Set();
        for (let s = n.Site; !isBlank(s) && !seen.has(s) && path.length < 16; s = parent.get(s)) { seen.add(s); path.unshift(`site:${s}`); }
        return path.length ? path : ['site:(no site)'];
      }
      return useAs ? [`as:${n.AS ?? '(none)'}`] : [];
    };
  }

  // Radial cluster layout (port of d3.cluster): leaves evenly spaced on the outer ring, wider gaps between groups.
  function clusterLayout(root, radius) {
    const natural = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' });
    const visit = (n, depth, parentNode) => {
      n.depth = depth;
      n.parent = parentNode;
      n.children.sort((a, b) => a.height - b.height || natural(a, b));
      for (const c of n.children) visit(c, depth + 1, n);
    };
    const height = n => (n.height = n.children.length ? 1 + n.children.reduce((m, c) => Math.max(m, height(c)), 0) : 0);
    height(root);
    visit(root, 0, null);

    const leaves = [];
    const collect = n => (n.children.length ? n.children.forEach(collect) : leaves.push(n));
    collect(root);
    const sep = (a, b) => (a.parent === b.parent ? 1 : 2);
    let x = 0;
    leaves.forEach((l, i) => { if (i) x += sep(leaves[i - 1], l); l.x = x; });
    const span = x + (leaves.length > 1 ? sep(leaves[leaves.length - 1], leaves[0]) : 1);
    const place = n => {
      if (n.children.length) {
        n.children.forEach(place);
        n.x = n.children.reduce((s, c) => s + c.x, 0) / n.children.length;
      } else {
        n.x = (n.x / span) * 2 * Math.PI;
      }
      n.r = root.height ? radius * (1 - n.height / root.height) : radius;
    };
    place(root);
    return leaves;
  }

  // Node sequence source -> lowest common ancestor -> target (d3 node.path).
  function treePath(a, b) {
    const up = [];
    const down = [];
    while (a.depth > b.depth) { up.push(a); a = a.parent; }
    while (b.depth > a.depth) { down.push(b); b = b.parent; }
    while (a !== b) { up.push(a); down.push(b); a = a.parent; b = b.parent; }
    return [...up, a, ...down.reverse()];
  }

  // d3.curveBundle.beta(HEB_BETA) over a uniform cubic B-spline (d3.curveBasis), as an SVG path.
  function bundlePath(points) {
    const f = v => Math.round(v * 100) / 100;
    const j = points.length - 1;
    const [x0, y0] = points[0];
    const dx = points[j][0] - x0;
    const dy = points[j][1] - y0;
    const pts = points.map(([x, y], i) => {
      const t = j ? i / j : 0;
      return [HEB_BETA * x + (1 - HEB_BETA) * (x0 + t * dx), HEB_BETA * y + (1 - HEB_BETA) * (y0 + t * dy)];
    });
    if (pts.length < 3) return `M${f(pts[0][0])},${f(pts[0][1])}L${f(pts[j][0])},${f(pts[j][1])}`;
    let d = `M${f(pts[0][0])},${f(pts[0][1])}`;
    const seg = (p0, p1, p2) => `C${f((2 * p0[0] + p1[0]) / 3)},${f((2 * p0[1] + p1[1]) / 3)} ${f((p0[0] + 2 * p1[0]) / 3)},${f((p0[1] + 2 * p1[1]) / 3)} ${f((p0[0] + 4 * p1[0] + p2[0]) / 6)},${f((p0[1] + 4 * p1[1] + p2[1]) / 6)}`;
    d += `L${f((5 * pts[0][0] + pts[1][0]) / 6)},${f((5 * pts[0][1] + pts[1][1]) / 6)}`;
    for (let i = 2; i < pts.length; i++) d += seg(pts[i - 2], pts[i - 1], pts[i]);
    d += seg(pts[j - 1], pts[j], pts[j]);
    return `${d}L${f(pts[j][0])},${f(pts[j][1])}`;
  }

  function drawDemandChart() {
    const wrap = $('hebWrap');
    if (!wrap) return;
    const matching = filteredRows('demands');
    const maxShown = Math.min(HEB_MAX_DEMANDS, matching.length);
    const limit = Math.min(hebLimit ?? maxShown, maxShown);
    const rows = [...matching].sort((a, b) => (b._traffic ?? -1) - (a._traffic ?? -1)).slice(0, limit);
    const slider = $('hebLimit');
    slider.max = String(Math.max(1, maxShown));
    slider.value = String(Math.max(1, limit));
    slider.disabled = maxShown <= 1;
    $('hebLimitValue').textContent = `${limit} of ${matching.length}`;
    const resolve = endpointResolver();
    const groupPath = nodeGroupPathFn();

    const root = { name: '', children: [] };
    const nodesById = new Map();
    const ensure = (parentNode, id, name, extra = {}) => {
      let n = nodesById.get(id);
      if (!n) {
        n = { id, name, children: [], ...extra };
        nodesById.set(id, n);
        parentNode.children.push(n);
      }
      return n;
    };
    const leafFor = ep => {
      if (!ep) return null;
      if (ep.node) {
        let parentNode = root;
        for (const g of groupPath(ep.node)) parentNode = ensure(parentNode, `g:${parentNode.id || ''}/${g}`, g);
        return ensure(parentNode, `n:${ep.node}`, ep.node, { leaf: true });
      }
      return ensure(ensure(root, 'g:external', 'External'), `x:${ep.external}`, ep.external, { leaf: true, external: true });
    };

    const links = new Map();
    let unresolved = 0;
    let drawn = 0;
    for (const r of rows) {
      const se = resolve(r.Source);
      const de = resolve(r.Destination);
      if (se && se.external) unresolved++;
      if (de && de.external) unresolved++;
      const s = leafFor(se);
      const t = leafFor(de);
      if (!s || !t || s === t) continue;
      drawn++;
      const k = `${s.id}\u0000${t.id}`;
      const link = links.get(k) || { s, t, traffic: 0, count: 0 };
      link.traffic += r._traffic || 0;
      link.count++;
      links.set(k, link);
    }

    const linkList = [...links.values()].sort((a, b) => b.traffic - a.traffic);
    const limited = rows.length < matching.length;

    $('hebCount').textContent = `${linkList.length} flow${linkList.length === 1 ? '' : 's'}`;
    setHtml($('hebNote'), h`${limited ? h`Graphing the <b>${rows.length}</b> largest of ${matching.length} demands by traffic. ` : ''}${drawn} of ${rows.length} demand${rows.length === 1 ? '' : 's'} drawn as node-to-node flows, bundled through ${plan.sites.length && plan.nodes.some(n => !isBlank(n.Site)) ? 'the site hierarchy' : 'the plan root'}. Prefix destinations are mapped to the node owning the SRv6 locator or loopback${unresolved ? h`; <b>${unresolved}</b> endpoint${unresolved === 1 ? '' : 's'} could not be mapped and appear under <i>External</i>` : ''}. Hover a node to highlight its flows; the chart follows the row filter.`);

    if (!linkList.length) {
      setHtml(wrap, h`<div class="empty-state">No demand flows to draw${rows.length ? ' (no demand has two distinct endpoints)' : ''}</div>`);
      return;
    }

    const leaves0 = [];
    const collect = n => (n.leaf ? leaves0.push(n) : n.children.forEach(collect));
    collect(root);
    const longest = leaves0.reduce((m, l) => Math.max(m, String(l.name).length), 0);
    const radius = Math.max(210, (leaves0.length * 14) / (2 * Math.PI));
    const margin = Math.min(180, 16 + longest * 6.5);
    const size = 2 * (radius + margin);
    const leaves = clusterLayout(root, radius);
    const leafIndex = new Map(leaves.map((l, i) => [l, i]));
    const xy = n => [n.r * Math.sin(n.x), -n.r * Math.cos(n.x)];

    const maxTraffic = linkList.reduce((m, l) => Math.max(m, l.traffic), 0);
    const width = l => (maxTraffic ? 1 + 3 * Math.sqrt(l.traffic / maxTraffic) : 1.5).toFixed(2);
    const stats = new Map(leaves.map(l => [l, { out: 0, in: 0, outT: 0, inT: 0 }]));
    for (const l of linkList) {
      stats.get(l.s).out++; stats.get(l.s).outT += l.traffic;
      stats.get(l.t).in++; stats.get(l.t).inT += l.traffic;
    }

    const linkSvg = linkList.map(l => h`<path class="heb-link" d="${bundlePath(treePath(l.s, l.t).map(xy))}" stroke-width="${width(l)}" data-s="${leafIndex.get(l.s)}" data-t="${leafIndex.get(l.t)}"><title>${l.s.name} → ${l.t.name} · ${fmtBw(l.traffic) || '0 Mbps'} · ${l.count} demand${l.count === 1 ? '' : 's'}</title></path>`);
    const labelSvg = leaves.map((l, i) => {
      const deg = (l.x * 180) / Math.PI;
      const flip = deg >= 180;
      const st = stats.get(l);
      return h`<text class="heb-label ${l.external ? 'external' : ''}" data-i="${i}" tabindex="0" dy="0.31em" text-anchor="${flip ? 'end' : 'start'}" transform="rotate(${(deg - 90).toFixed(3)}) translate(${(l.r + 6).toFixed(2)},0)${flip ? ' rotate(180)' : ''}">${l.name}<title>${l.name}${l.external ? ' (external / unresolved)' : ''}
Outgoing: ${st.out} flow${st.out === 1 ? '' : 's'}, ${fmtBw(st.outT) || '0 Mbps'}
Incoming: ${st.in} flow${st.in === 1 ? '' : 's'}, ${fmtBw(st.inT) || '0 Mbps'}</title></text>`;
    });
    const half = (size / 2).toFixed(2);
    setHtml(wrap, h`<svg class="heb" id="heb" width="${Math.ceil(size)}" height="${Math.ceil(size)}" viewBox="${-half} ${-half} ${size.toFixed(2)} ${size.toFixed(2)}" role="img" aria-label="Hierarchical edge bundling of demand flows"><g class="heb-links">${linkSvg}</g><g>${labelSvg}</g></svg>`);
    attachHebEvents($('heb'));
  }

  function attachHebEvents(svg) {
    const linksG = svg.querySelector('.heb-links');
    const labels = [...svg.querySelectorAll('.heb-label')];
    const clear = () => {
      svg.classList.remove('hovering');
      for (const el of svg.querySelectorAll('.in, .out, .active')) el.classList.remove('in', 'out', 'active');
    };
    const highlight = i => {
      clear();
      svg.classList.add('hovering');
      labels[i].classList.add('active');
      for (const p of linksG.querySelectorAll(`[data-s="${i}"], [data-t="${i}"]`)) {
        const outgoing = p.dataset.s === String(i);
        p.classList.add(outgoing ? 'out' : 'in');
        labels[Number(outgoing ? p.dataset.t : p.dataset.s)].classList.add(outgoing ? 'out' : 'in');
        linksG.appendChild(p);
      }
    };
    const fromEvent = e => {
      const el = e.target.closest('.heb-label');
      return el ? Number(el.dataset.i) : null;
    };
    svg.addEventListener('pointerover', e => { const i = fromEvent(e); if (i !== null) highlight(i); });
    svg.addEventListener('pointerout', e => { if (fromEvent(e) !== null) clear(); });
    svg.addEventListener('focusin', e => { const i = fromEvent(e); if (i !== null) highlight(i); });
    svg.addEventListener('focusout', clear);
  }

  /* ---------------- SR & Flex-Algo ---------------- */

  function renderSr() {
    const p = plan;
    const participants = groupBy(p.nodeFlexAlgos, n => `${n.FlexAlgo}\u0000${n.IGPProcessID ?? ''}`);
    const fa = p.flexAlgos.map(f => ({ ...f, _nodes: (participants.get(`${f.SRAlgorithm}\u0000${f.IGPProcessID ?? ''}`) || []).map(n => n.Node) }));
    const parts = [
      tableBlock('flexalgo', 'Flex-Algorithm definitions', [
        col('SRAlgorithm', 'Algorithm', { type: 'num', html: r => h`<span class="tag tag-amber">${r.SRAlgorithm}</span>` }),
        col('IGPProcessID', 'IGP process'),
        col('MetricType', 'Metric type', { html: r => (r.MetricType ? h`<span class="tag tag-blue">${r.MetricType}</span>` : '') }),
        col('IncludeAll', 'Include all'),
        col('IncludeAny', 'Include any'),
        col('ExcludeAll', 'Exclude all'),
        col('ISISLevel', 'IS-IS level'),
        col('OSPFArea', 'OSPF area'),
        col('_nodes', 'Participating nodes', { value: r => r._nodes.join(' '), html: r => h`<span class="muted">${r._nodes.length}</span> ${r._nodes.join(', ')}`, cls: 'wrap' }),
      ], fa),
      h`<div class="grid-2"><div>${tableBlock('nodesids', 'Node (prefix) SIDs', [
        boldCol('Node', 'Node'),
        col('SID', 'SID', { cls: 'mono' }),
        col('Type', 'Type'),
        col('SRAlgorithm', 'Algorithm', { type: 'num' }),
        boolCol('Protected', 'Protected'),
        boolCol('IPV6', 'IPv6'),
      ], p.nodeSids)}</div><div>${tableBlock('srv6sids', 'SRv6 locators', [
        boldCol('Node', 'Node'),
        col('SID', 'Locator', { cls: 'mono' }),
        col('SRAlgorithm', 'Algorithm', { type: 'num' }),
        boolCol('Protected', 'Protected'),
      ], p.srv6NodeSids)}</div></div>`,
    ];
    if (p.ifSids.length) {
      parts.push(tableBlock('ifsids', 'Adjacency SIDs', Object.keys(p.ifSids[0]).filter(k => !INTERNAL_COL.test(k)).map(k => col(k, k)), p.ifSids));
    }
    return h`${parts}`;
  }

  /* ---------------- Flex-Algo membership ---------------- */

  const affinityBits = v => new Set(String(v ?? '').split(/[;,\s]+/).filter(s => /^\d+$/.test(s)).map(Number));
  const bitList = bits => [...bits].sort((a, b) => a - b).join(';');
  const FA_METRIC = { igp: 'IGPMetric', te: 'TEMetric', delay: 'Delay' };
  const FA_BASE_COLOR = '#8aa0c0';
  const faColor = idx => d3.schemeTableau10[idx % 10];
  const faAlgoList = () => [...new Set(plan.flexAlgos.filter(f => !isBlank(f.SRAlgorithm)).map(f => String(f.SRAlgorithm)))]
    .sort((a, b) => Number(a) - Number(b));

  // One pane per algorithm number, plus the base IGP topology (algo 0). Each direction of a circuit is judged
  // with the attributes of the interface it leaves from, against the definition for that interface's IGP process.
  function flexAlgoModel() {
    const p = plan;
    const proc = v => String(v ?? '');
    const names = new Set(p.nodes.map(n => n.Name));
    const circuits = circuitRows().filter(c => names.has(c.NodeA) && names.has(c.NodeB) && c.NodeA !== c.NodeB);
    const members = new Set(p.nodeFlexAlgos.map(n => `${n.Node}\u0000${n.FlexAlgo}\u0000${proc(n.IGPProcessID)}`));
    const srlgsOf = new Map();
    for (const r of p.faSrlgIfs) {
      const k = ifKey(r.Node, r.Interface);
      if (!srlgsOf.has(k)) srlgsOf.set(k, []);
      srlgsOf.get(k).push(String(r.SRLG));
    }
    const excludedSrlgs = new Map();
    for (const r of p.faExcludeSrlgs) {
      const k = `${r.SRAlgorithm}\u0000${proc(r.IGPProcessID)}`;
      if (!excludedSrlgs.has(k)) excludedSrlgs.set(k, new Set());
      excludedSrlgs.get(k).add(String(r.FlexAlgoSRLG));
    }

    const base = {
      algo: '0', base: true, color: FA_BASE_COLOR, defs: [], nodes: names,
      links: circuits.map(c => ({ c, status: 'both', a: { ok: true, metric: c._ia.IGPMetric, metricType: 'igp' }, b: { ok: true, metric: c._ib.IGPMetric, metricType: 'igp' } })),
    };
    base.label = `Algo 0 · IGP baseline · ${names.size} nodes · ${circuits.length} links`;

    const defsByAlgo = groupBy(p.flexAlgos.filter(f => !isBlank(f.SRAlgorithm)), f => String(f.SRAlgorithm));
    const panes = faAlgoList().map((algo, idx) => {
      const defs = defsByAlgo.get(algo);
      const byProc = new Map(defs.map(f => [proc(f.IGPProcessID), f]));
      const nodes = new Set(p.nodeFlexAlgos.filter(n => String(n.FlexAlgo) === algo && byProc.has(proc(n.IGPProcessID)) && names.has(n.Node)).map(n => n.Node));

      const judge = (from, to, intf, ifName) => {
        const fail = (reason, def) => ({ ok: false, reason, def });
        const def = byProc.get(proc(intf.IGPProcessID)) || (isBlank(intf.IGPProcessID) && byProc.size === 1 ? defs[0] : null);
        if (!def) return fail(`${from} ${ifName} is in IGP process ${proc(intf.IGPProcessID) || '—'}, which does not define algo ${algo}`);
        const dp = proc(def.IGPProcessID);
        const where = dp ? ` (process ${dp})` : '';
        for (const n of [from, to]) if (!members.has(`${n}\u0000${algo}\u0000${dp}`)) return fail(`${n} is not in algo ${algo}${where}`, def);
        const faBits = affinityBits(intf.FlexAlgoAffinities);
        const useLegacy = !faBits.size && affinityBits(intf.Affinities).size > 0;
        const bits = useLegacy ? affinityBits(intf.Affinities) : faBits;
        const has = `${from} ${ifName} has ${useLegacy ? 'affinities' : 'FA affinities'} ${bits.size ? bitList(bits) : 'none'}`;
        const exclude = affinityBits(def.ExcludeAll);
        const includeAny = affinityBits(def.IncludeAny);
        const includeAll = affinityBits(def.IncludeAll);
        if ([...exclude].some(b => bits.has(b))) return fail(`${has} (exclude ${bitList(exclude)})`, def);
        if (includeAny.size && ![...includeAny].some(b => bits.has(b))) return fail(`${has} (include any ${bitList(includeAny)})`, def);
        if ([...includeAll].some(b => !bits.has(b))) return fail(`${has} (include all ${bitList(includeAll)})`, def);
        const banned = excludedSrlgs.get(`${algo}\u0000${dp}`);
        const hit = banned ? (srlgsOf.get(ifKey(from, ifName)) || []).filter(s => banned.has(s)) : [];
        if (hit.length) return fail(`${from} ${ifName} is in excluded SRLG ${hit.join(', ')}`, def);
        const metricType = String(def.MetricType || 'igp').toLowerCase();
        const metric = intf[FA_METRIC[metricType] || 'IGPMetric'];
        return { ok: true, def, metricType, metric };
      };

      const links = circuits.map(c => {
        const a = judge(c.NodeA, c.NodeB, c._ia, c.InterfaceA);
        const b = judge(c.NodeB, c.NodeA, c._ib, c.InterfaceB);
        return { c, a, b, status: a.ok && b.ok ? 'both' : a.ok ? 'a-only' : b.ok ? 'b-only' : 'pruned' };
      });
      const uniq = vs => [...new Set(vs.filter(v => !isBlank(v)).map(String))];
      const constraints = [
        ...uniq(defs.map(d => d.ExcludeAll)).map(v => `excl ${v}`),
        ...uniq(defs.map(d => d.IncludeAny)).map(v => `any ${v}`),
        ...uniq(defs.map(d => d.IncludeAll)).map(v => `all ${v}`),
      ];
      const usable = links.filter(l => l.status !== 'pruned').length;
      const label = [`Algo ${algo}`, uniq(defs.map(d => d.MetricType || 'igp')).join('/'), ...constraints, `${nodes.size} nodes`, `${usable}/${links.length} links`].join(' · ');
      return { algo, defs, nodes, links, label, color: faColor(idx) };
    });
    return { circuits, panes: [base, ...panes] };
  }

  /* ---------------- L1 / L3 layers ---------------- */

  const l1LinkKey = (name, a, b) => `${name ?? ''}\u0000${[String(a ?? ''), String(b ?? '')].sort().join('\u0000')}`;
  const l1PortKey = (na, pa, nb, pb) => [`${na ?? ''}\u0000${pa ?? ''}`, `${nb ?? ''}\u0000${pb ?? ''}`].sort().join('\u0000\u0000');
  const l1CircuitKey = (name, r) => [name, r.L1NodeA, r.L1PortA, r.L1NodeB, r.L1PortB].map(v => String(v ?? '')).join('\u0000');
  const l1Metric = k => Math.max(0, num(k.l.Metric) ?? 1);

  function heapPush(heap, item) {
    heap.push(item);
    for (let i = heap.length - 1; i > 0;) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  }

  function heapPop(heap) {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (l + 1 < heap.length && heap[l + 1][0] < heap[m][0]) m = l + 1;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  }

  // Lowest-metric tree from one L1 node: the link each reachable node is entered by.
  function l1ShortestFrom(adj, src) {
    const dist = new Map([[src, 0]]);
    const via = new Map();
    const heap = [[0, src]];
    while (heap.length) {
      const [d, u] = heapPop(heap);
      if (d > dist.get(u)) continue;
      for (const { link, to, w } of adj.get(u) || []) {
        if (d + w < (dist.get(to) ?? Infinity)) {
          dist.set(to, d + w);
          via.set(to, link);
          heapPush(heap, [d + w, to]);
        }
      }
    }
    return via;
  }

  // L1 nodes and links, L3 node attachments (L3L1Links), and each L3 circuit's L1 circuit with the L1 links it rides.
  // An L1 circuit follows ActualL1CircuitPathHops, else the hops of its active path option (gaps filled by the
  // lowest-Metric path, so loose hops work), else the lowest-Metric path over the L1 links that are up.
  function l1Model() {
    const p = plan;
    const l1Names = new Set(p.l1Nodes.map(n => n.Name).filter(n => !isBlank(n)));
    const l3Names = new Set(p.nodes.map(n => n.Name));
    const links = p.l1Links
      .filter(l => l1Names.has(l.L1NodeA) && l1Names.has(l.L1NodeB) && l.L1NodeA !== l.L1NodeB)
      .map((l, i) => ({ l, i, a: l.L1NodeA, b: l.L1NodeB, up: isTrue(l.Active ?? 'T') && !isTrue(l.Failed), riders: [], l1cs: new Set() }));
    const byName = groupBy(links, k => String(k.l.Name ?? ''));
    const byPair = groupBy(links, k => l1LinkKey('', k.a, k.b));
    const findLink = (name, a, b) => {
      const cands = !isBlank(name) ? byName.get(String(name)) || [] : !isBlank(a) && !isBlank(b) ? byPair.get(l1LinkKey('', a, b)) || [] : [];
      return cands.find(k => (isBlank(a) || k.a === a || k.b === a) && (isBlank(b) || k.a === b || k.b === b)) || null;
    };

    const adj = new Map();
    for (const k of links.filter(x => x.up)) {
      for (const [u, v] of [[k.a, k.b], [k.b, k.a]]) {
        if (!adj.has(u)) adj.set(u, []);
        adj.get(u).push({ link: k, to: v, w: l1Metric(k) });
      }
    }
    const trees = new Map();
    const shortest = (from, to) => {
      if (from === to) return [];
      if (!trees.has(from)) trees.set(from, l1ShortestFrom(adj, from));
      const via = trees.get(from);
      if (!via.has(to)) return null;
      const path = [];
      for (let n = to; n !== from;) {
        const k = via.get(n);
        path.unshift(k);
        n = k.a === n ? k.b : k.a;
      }
      return path;
    };
    const walk = (start, end, hops) => {
      const out = [];
      let cur = start;
      const go = to => {
        const seg = shortest(cur, to);
        if (!seg) return false;
        out.push(...seg);
        cur = to;
        return true;
      };
      for (const hop of hops) {
        const k = findLink(hop.HopL1Link, hop.HopL1NodeA, hop.HopL1NodeB);
        if (k) {
          const entry = cur === k.a || cur === k.b ? cur : hop.HopL1NodeA === k.b ? k.b : k.a;
          if (!go(entry)) return null;
          out.push(k);
          cur = entry === k.a ? k.b : k.a;
        } else {
          for (const n of [hop.HopL1NodeA, hop.HopL1NodeB]) if (l1Names.has(n) && !go(n)) return null;
        }
      }
      return go(end) ? out : null;
    };

    const actual = groupBy(p.l1ActualHops, r => l1CircuitKey(r.L1Circuit, r));
    const configured = groupBy(p.l1PathHops, r => l1CircuitKey(r.L1Circuit, r));
    const paths = groupBy(p.l1CircuitPaths, r => l1CircuitKey(r.L1Circuit, r));
    const byOption = (a, b) => (num(a.PathOption) ?? 0) - (num(b.PathOption) ?? 0);
    const bySteps = rows => [...rows].sort((a, b) => (num(a.Step) ?? 0) - (num(b.Step) ?? 0));
    const routeOf = lc => {
      const key = l1CircuitKey(lc.Name, lc);
      const ps = [...(paths.get(key) || [])].sort(byOption);
      const option = num(lc.ActivePath) ?? num((ps.find(r => isTrue(r.Active ?? 'T')) || ps[0] || {}).PathOption);
      const optionRows = (rows, strict) => {
        if (!rows) return [];
        const exact = option === null ? null : rows.filter(r => num(r.PathOption) === option);
        if (exact && (exact.length || strict)) return bySteps(exact);
        const lowest = rows.reduce((m, r) => Math.min(m, num(r.PathOption) ?? 0), Infinity);
        return bySteps(rows.filter(r => (num(r.PathOption) ?? 0) === lowest));
      };
      let found = null;
      if (l1Names.has(lc.L1NodeA) && l1Names.has(lc.L1NodeB)) {
        for (const [source, hops] of [['actual', optionRows(actual.get(key), false)], ['hops', optionRows(configured.get(key), true)]]) {
          const ks = hops.length ? walk(lc.L1NodeA, lc.L1NodeB, hops) : null;
          if (ks) { found = { links: ks, source }; break; }
        }
        if (!found) {
          const ks = walk(lc.L1NodeA, lc.L1NodeB, []);
          if (ks) found = { links: ks, source: 'shortest' };
        }
      }
      if (!found) return { links: null, nodes: [], source: 'unrouted' };
      const nodes = [lc.L1NodeA];
      for (const k of found.links) nodes.push(k.a === nodes[nodes.length - 1] ? k.b : k.a);
      return { ...found, nodes, metric: found.links.reduce((s, k) => s + l1Metric(k), 0) };
    };

    const l1cByPorts = new Map();
    for (const lc of p.l1Circuits) {
      const k = l1PortKey(lc.L1NodeA, lc.L1PortA, lc.L1NodeB, lc.L1PortB);
      if (!l1cByPorts.has(k)) l1cByPorts.set(k, lc);
    }
    const routes = new Map();
    const circuits = circuitRows().filter(c => l3Names.has(c.NodeA) && l3Names.has(c.NodeB) && c.NodeA !== c.NodeB).map((c, i) => {
      if (isBlank(c.L1CircuitNodeA) && isBlank(c.L1CircuitNodeB)) return { c, i, l1c: null, route: null };
      const lc = l1cByPorts.get(l1PortKey(c.L1CircuitNodeA, c.L1CircuitPortA, c.L1CircuitNodeB, c.L1CircuitPortB));
      if (!lc) return { c, i, l1c: null, route: null, missing: true };
      if (!routes.has(lc)) routes.set(lc, routeOf(lc));
      const route = routes.get(lc);
      for (const k of new Set(route.links || [])) {
        k.riders.push(i);
        k.l1cs.add(lc.Name);
      }
      return { c, i, l1c: lc, route };
    });

    const l3To1 = new Map();
    const l1To3 = new Map();
    const attach = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
    for (const r of p.l3l1Links) {
      if (!l3Names.has(r.Node) || !l1Names.has(r.L1Node)) continue;
      attach(l3To1, r.Node, r.L1Node);
      attach(l1To3, r.L1Node, r.Node);
    }
    return { nodes: [...l1Names], links, circuits, l3To1, l1To3 };
  }

  /* ---------------- SRLGs ---------------- */

  function renderSrlgs() {
    const p = plan;
    const members = new Map();
    const add = (s, label) => { if (!members.has(s)) members.set(s, []); members.get(s).push(label); };
    for (const c of p.srlgCircuits) add(c.SRLG, `${c.NodeA} ${c.InterfaceA} ↔ ${c.NodeB} ${c.InterfaceB}`);
    for (const n of p.srlgNodes) add(n.SRLG, `node ${n.Node}`);
    const rows = p.srlgs.map(s => ({ ...s, _members: members.get(s.Name) || [] }));
    return tableBlock('srlgs', 'Shared Risk Link Groups', [
      col('Name', 'SRLG', { html: r => h`<span class="tag tag-blue">${r.Name}</span>` }),
      boolCol('Active', 'Active'),
      boolCol('Failed', 'Failed'),
      col('_count', 'Members', { type: 'num', value: r => r._members.length }),
      col('_members', 'Member circuits / nodes', { value: r => r._members.join(' '), html: r => h`${r._members.map(m => h`<div>${m}</div>`)}`, cls: 'wrap' }),
      col('Description', 'Description'),
      tagsCol(),
    ], rows);
  }

  /* ---------------- Raw tables ---------------- */

  function renderRaw() {
    const p = plan;
    const names = p.tableNames.filter(t => showEmptyRawTables || p.counts[t] > 0);
    if (!rawTable || !names.includes(rawTable)) rawTable = names[0] || null;
    const list = names.map(t => h`<button type="button" class="${t === rawTable ? 'active' : ''} ${p.counts[t] ? '' : 'zero'}" data-action="raw-select" data-name="${t}"><span>${t}</span><span class="c">${p.counts[t].toLocaleString()}</span></button>`);
    let right = h`<div class="empty-state">No tables</div>`;
    if (rawTable) {
      const info = query(`PRAGMA table_info(${ident(rawTable)})`);
      const showInternal = $('showInternal').checked;
      const cols = info.filter(c => showInternal || !INTERNAL_COL.test(c.name)).map(c => {
        const type = String(c.type || '').toUpperCase();
        if (type === 'BOOLEAN') return boolCol(c.name, c.name);
        if (type === 'TEXT_LIST') return col(c.name, c.name, { html: r => tagList(r[c.name], 6) });
        if (type === 'REAL') return col(c.name, c.name, { type: 'num' });
        return col(c.name, c.name);
      });
      right = tableBlock('raw', rawTable, cols, tableRows(rawTable));
    }
    return h`
      <div class="raw-layout">
        <div>
          <label class="note raw-toggle"><input type="checkbox" data-action="show-empty-raw" ${showEmptyRawTables ? h`checked` : ''}> Show empty tables (${p.tableNames.length} total)</label>
          <div class="raw-list">${list}</div>
        </div>
        <div class="raw-main">${right}</div>
      </div>`;
  }

  function selectRaw(name) {
    if (!plan || !plan.tables.has(name)) return;
    rawTable = name;
    render();
  }

  /* ---------------- Topology ---------------- */

  function renderTopology() {
    if (!plan.nodes.length) return h`<div class="empty-state">This plan has no nodes</div>`;
    const options = topoLayoutOptions();
    const mode = currentTopoLayout(options);
    const placed = mode.positions ? mode.positions.size : 0;
    const located = mode.sites.length - (mode.floatingSites || 0);
    const siteNote = h`${mode.viaSite ? h`; <b>${mode.viaSite}</b> in rings at their site's location across ${located} site${located === 1 ? '' : 's'}` : ''}${mode.outlying ? h`; <b>${mode.outlying}</b> outside their site's halo, being far from it` : ''}`;
    const basisRings = mode.kind === 'force' ? located : 0;
    const ringed = mode.ringed || 0;
    const ringNote = ringed
      ? h`. <b>${ringed}</b> node${ringed === 1 ? '' : 's'} without ${{ plot: 'X/Y', geo: 'a longitude/latitude', force: 'a plot position' }[mode.kind]} ${ringed === 1 ? 'is' : 'are'} drawn in a ring per site (${mode.floatingSites} site${mode.floatingSites === 1 ? '' : 's'} with no location), which the force layout moves as one`
      : '';
    const restNote = mode.kind !== 'force' && placed + ringed < plan.nodes.length ? '; the rest are placed by the force layout' : '';
    const modeNote = {
      plot: h`Nodes are placed at their <b>X/Y</b> in plot layout <b>${mode.label}</b> (${placed} of ${plan.nodes.length} nodes${siteNote})${ringNote}${restNote}. `,
      geo: topoMap
        ? h`Nodes are placed by longitude/latitude on a Web Mercator projection over an OpenFreeMap map (${placed} of ${plan.nodes.length} nodes${siteNote})${ringNote}${restNote}. Map data is loaded from <b>tiles.openfreemap.org</b> while the map is on. `
        : h`Nodes are placed by longitude/latitude (${placed} of ${plan.nodes.length} nodes${siteNote})${ringNote}${restNote}. `,
      force: mode.basis
        ? h`Force-directed layout (D3), starting from plot layout <b>${mode.basisLabel}</b> and gently pulled towards it (${mode.basis.size} of ${plan.nodes.length} nodes${basisRings ? `; its ${basisRings} site${basisRings === 1 ? '' : 's'} keep their rings, each moved as one` : ''})${ringNote}. `
        : h`Force-directed layout (D3)${ringNote}. `,
    }[mode.kind];
    const geoReason = options.some(o => o.kind === 'geo') ? '' : h`<b>No geographic layout:</b> ${geoUnavailableReason()}. `;
    const ownNote = topoOwnXY ? h`<b>Node X/Y first:</b> nodes with their own location keep it even inside a site; only the others ring it. ` : '';
    const paletteNote = mode.palette
      ? h`Link colours use the <b>UtilizationColors</b> of plot layout <b>${mode.palette.layout}</b> (${mode.palette.type}). ` : '';
    const groupNote = topoGrouped() && mode.sites.length
      ? h`<b>Group size 0:</b> each of the ${mode.sites.length} site${mode.sites.length === 1 ? '' : 's'} is drawn as one node; circuits inside a site are hidden and circuits between groups are merged (colour = highest utilisation, width = total capacity). ` : '';
    const l13d = l1View3dActive();
    const fa3d = !l13d && flex3dActive();
    const in3d = fa3d || l13d;
    const algos = faAlgoList();
    const mapOn = mode.kind === 'geo' && topoMap && !in3d;
    const shownPanes = algos.filter(a => !topoHiddenAlgos.has(a)).length + (topoShowAlgo0 ? 1 : 0);
    const faNote = fa3d
      ? h`<b>3D Flex-Algo:</b> one pane per Flex-Algorithm (${shownPanes} shown), stacked over the layout's node positions. A link is on a pane when, in that direction, its interface's IGP process defines the algorithm, both nodes take part in it, its affinities pass the algorithm's exclude / include-any / include-all rules and it is in no excluded SRLG. Each link is split in two: the half next to a node shows the direction leaving that node, solid when usable and dashed when pruned. Faded nodes are not in the algorithm; dashed pillars join a node's copies. Drag a pane to rotate; drag outside the panes or Shift+drag to pan; scroll to zoom; hover a node or link for details. ` : '';
    const l1Note = l13d
      ? h`<b>3D L1/L3:</b> the L1 (optical) topology is the bottom pane and the L3 (IP) topology sits above it, over the layout's node positions. L1 nodes are placed at their site's or their own location in the layout, else under the L3 nodes attached to them. Dashed pillars join each L3 node to its L1 node (<b>L3L1Links</b>). L3 circuits are coloured by utilisation${topoDirectional ? ', each half by the direction leaving the nearer node' : ''}. Each L3 circuit is matched to its L1 circuit by its L1 ports. The L1 circuit's route comes from <b>ActualL1CircuitPathHops</b>, else from its path hops, else it is the lowest L1 <b>Metric</b> path, which the viewer estimates. L1 links are thicker when they carry more L3 circuits, dotted when they carry none${mode.l1Waypoints && mode.l1Waypoints.size ? ', and follow their waypoints' : ''}. Hover an L3 node or circuit to see its L1 route, or an L1 node or link to see the L3 circuits that ride it. Drag a pane to rotate; drag outside the panes or Shift+drag to pan; scroll to zoom. ` : '';
    return h`
      <div class="section-title">Topology <span class="badge badge-blue">${plan.nodes.length} nodes · ${plan.circuits.length} circuits${l13d ? ` · ${plan.l1Nodes.length} L1 nodes · ${plan.l1Links.length} L1 links` : ''}</span>
        <div class="actions">
          ${options.length > 1 ? h`<label class="topo-layout">Layout <select id="topoLayout" data-action="topo-layout">${options.map(o => h`<option value="${o.id}"${o.id === mode.id ? h` selected` : ''}>${o.kind === 'plot' ? `Plot layout: ${o.label}` : o.label}</option>`)}</select></label>` : ''}
          ${plan.l1Nodes.length ? h`<label class="topo-layout" title="Stack the L3 topology over the L1 topology it rides on"><input type="checkbox" id="topoL1" data-action="topo-l1"${l13d ? h` checked` : ''}> 3D L1/L3</label>` : ''}
          ${algos.length ? h`<label class="topo-layout" title="Stack one pane per Flex-Algorithm showing its member nodes and usable links"><input type="checkbox" id="topoFlex3d" data-action="topo-flex3d"${fa3d ? h` checked` : ''}> 3D Flex-Algo</label>` : ''}
          ${!in3d && mode.kind === 'geo' ? h`<label class="topo-layout" title="Draw an OpenFreeMap map under the topology. Map data is fetched from tiles.openfreemap.org, which sees the area you view."><input type="checkbox" id="topoMap" data-action="topo-map"${topoMap ? h` checked` : ''}> OpenFreeMap</label>` : ''}
          ${mode.sites.length || topoOwnXY ? h`<label class="topo-layout" title="Place nodes at their own X/Y (or longitude/latitude) even when they belong to a site; only nodes without one ring their site"><input type="checkbox" id="topoOwnXY" data-action="topo-own-xy"${topoOwnXY ? h` checked` : ''}> Node X/Y first</label>` : ''}
          ${!fa3d ? h`<label class="topo-layout" title="Colour each half of a link by the utilisation leaving its nearer end"><input type="checkbox" id="topoDirectional" data-action="topo-directional"${topoDirectional ? h` checked` : ''}> Directional</label>` : ''}
          ${!in3d && mode.sites.length ? h`<label class="topo-layout" title="Spread or tighten the ring of nodes around each site; 0 draws each site as one node">Group size <input type="range" id="topoGroupScale" min="0" max="3" step="0.1" value="${topoGroupScale}" data-action="topo-group-scale"><output id="topoGroupScaleValue" for="topoGroupScale">${groupScaleLabel(topoGroupScale)}</output></label>` : ''}
          <label class="topo-layout" title="Scale nodes, sites and their labels">Node size <input type="range" id="topoNodeScale" min="0.1" max="3" step="0.1" value="${topoNodeScale}" data-action="topo-node-scale"><output id="topoNodeScaleValue" for="topoNodeScale">${scaleLabel(topoNodeScale)}</output></label>
          ${in3d ? h`<label class="topo-layout" title="Vertical gap between the panes">Pane spacing <input type="range" id="topoPaneGap" min="0.2" max="3" step="0.1" value="${topoPaneGap}" data-action="topo-pane-gap"><output id="topoPaneGapValue" for="topoPaneGap">${scaleLabel(topoPaneGap)}</output></label>` : ''}
          ${!l13d ? h`<label class="topo-layout">Curvature <input type="range" id="topoCurve" min="0" max="3" step="0.1" value="${topoCurve}" data-action="topo-curve"><output id="topoCurveValue" for="topoCurve">${curveLabel(topoCurve)}</output></label>` : ''}
          <button type="button" class="secondary small" data-action="relayout">↻ Re-layout</button>
          <button type="button" class="secondary small" data-action="fit">⤢ Fit</button>
          <button type="button" class="secondary small" id="topoMaxBtn" data-action="topo-max" aria-pressed="${String(topoMax)}" title="${topoMax ? 'Restore the standard view (Esc)' : 'Give the topology the whole window'}">${topoMax ? '⤡ Restore' : '⛶ Maximize'}</button>
        </div>
      </div>
      ${fa3d ? h`<div class="fa-chips" id="faChips">Panes
        <label class="fa-chip" title="Baseline pane at the bottom: every node and link of the IGP topology"><input type="checkbox" id="topoAlgo0" data-action="topo-algo0"${topoShowAlgo0 ? h` checked` : ''}><i data-color="${FA_BASE_COLOR}"></i>Algo 0 (baseline)</label>
        ${algos.map((a, i) => h`<label class="fa-chip"><input type="checkbox" data-action="topo-algo-chip" data-algo="${a}"${topoHiddenAlgos.has(a) ? '' : h` checked`}><i data-color="${faColor(i)}"></i>Algo ${a}</label>`)}
      </div>` : ''}
      <div class="note" id="topoNote">${modeNote}${ownNote}${geoReason}${l13d ? h`${paletteNote}${l1Note}` : fa3d ? faNote : h`${paletteNote}${groupNote}Drag a node to pull the graph around it, drag the background to pan, scroll to zoom. ${topoDirectional
    ? 'Each link is split in two: the half next to a node is coloured by the utilisation of traffic leaving that node (A→B near A, B→A near B).'
    : 'Link colour shows the higher of the two directional utilisations.'} Line width shows capacity; parallel circuits between the same nodes fan out as curves, or draw dashed when Curvature is straight. Hover a node to highlight its circuits in cyan; hover a link to highlight it and see details. `}The row filter highlights matching nodes.</div>
      <div class="topo-wrap" id="topoWrap">
        ${mapOn ? h`<div class="topo-basemap" id="topoBaseMap"></div>` : ''}
        <svg id="topo" role="img" aria-label="Network topology"></svg>
        <div class="topo-tip" id="topoTip"></div>
        ${mapOn ? h`<div class="topo-attrib" id="topoAttrib"><a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a><span id="topoMapError"></span></div>` : ''}
        <div class="topo-legend" id="topoLegend">
          ${fa3d
    ? h`<span><i class="fa-l-ok"></i>usable (direction leaving the nearer node)</span>
          <span><i class="fa-l-pruned"></i>pruned</span>
          <span><i class="fa-l-ghost"></i>node not in algo</span>
          <span><i class="fa-l-pillar"></i>same node across panes</span>`
    : h`${mode.palette
      ? h`${paletteLabels(mode.palette).map(b => h`<span><i data-color="${b.color}"></i>${b.label}</span>`)}`
      : h`<span><i class="u-low"></i>&lt;40%</span>
          <span><i class="u-mid"></i>40–70%</span>
          <span><i class="u-high"></i>70–90%</span>
          <span><i class="u-crit"></i>≥90%</span>`}
          <span><i class="u-none"></i>no data</span>
          ${l13d
    ? h`<span><i class="l1-l-wire"></i>L1 link</span>
          <span><i class="l1-l-idle"></i>L1 link with no L3 circuit</span>
          <span><i class="fa-l-pillar"></i>L3 node on its L1 node</span>
          <span><i class="hl"></i>hovered element's L1 route / L3 circuits</span>`
    : h`<span><i class="hl"></i>hovered node's circuits</span>`}`}
        </div>
      </div>`;
  }

  const TOPO_LINK_SPACING = 18;

  const naturalCompare = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

  // The nearest site up the ParentSite chain that has a location.
  function siteLocator(siteRaw) {
    const parent = new Map(plan.sites.map(s => [s.Name, s.ParentSite]));
    return site => {
      const seen = new Set();
      for (let st = site; !isBlank(st) && !seen.has(st); st = parent.get(st)) {
        seen.add(st);
        if (siteRaw.has(st)) return st;
      }
      return null;
    };
  }

  // Members of an Authored site must be at least this far apart at fit scale (two node circles plus a gap).
  const TOPO_MIN_SPACING = 32;
  // A member further than this many ring radii from its site's location is drawn outside the site's halo.
  const TOPO_OUTLIER_RINGS = 3;

  // Resolves every node with a location in one order, per site rather than per node:
  // 1. The site's centre is its own location, else the nearest one up the ParentSite chain, else the centre of
  //    its members' own locations. Sites with none of these are left to addFloatingSites.
  // 2. Members far from a located site keep their own position outside its halo (outliers).
  // 3. A site is Authored when every remaining member has its own location and none overlap; they keep it.
  //    Otherwise all remaining members form a ring, ordered and rotated to follow the own locations they have.
  // Nodes with a location and no site keep it. Returns null unless two distinct locations are known.
  // With siteRelative (plot layouts), a member's own X/Y in a located site is in that site's own frame (WAE stores
  // the site's expanded view), so it only orders and turns the ring, measured around the members' own centre.
  // With ownFirst (Node X/Y first), members with their own location keep it on the main canvas and only the
  // others ring their site; members far from it are drawn outside its halo.
  function anchoredPositions(nodeRaw, siteRaw, W, H, { uniform, flipY, siteRelative: frameIsSite = false, ownFirst = false }) {
    const siteRelative = frameIsSite && !ownFirst;
    const siteWithLocation = siteLocator(siteRaw);
    const own = new Map();
    const groups = new Map();
    for (const n of plan.nodes) {
      const raw = nodeRaw.get(n.Name);
      if (raw) own.set(n.Name, raw);
      if (isBlank(n.Site)) continue;
      const located = siteWithLocation(n.Site);
      const key = located || n.Site;
      if (!groups.has(key)) groups.set(key, { raw: located ? siteRaw.get(located) : null, members: [] });
      groups.get(key).members.push(n.Name);
    }
    for (const [key, g] of groups) if (!g.raw && !g.members.some(m => own.has(m))) groups.delete(key);
    const inSiteFrame = new Set(siteRelative ? [...groups.values()].filter(g => g.raw).flatMap(g => g.members) : []);
    const points = [...[...own].filter(([name]) => !inSiteFrame.has(name)).map(([, raw]) => raw), ...[...groups.values()].filter(g => g.raw).map(g => g.raw)];
    if (new Set(points.map(p => `${p.x},${p.y}`)).size < 2) return null;
    const [x0, x1, y0, y1] = points.reduce(([a, b, c, d], p) => [Math.min(a, p.x), Math.max(b, p.x), Math.min(c, p.y), Math.max(d, p.y)], [Infinity, -Infinity, Infinity, -Infinity]);
    let sx = x1 > x0 ? W / (x1 - x0) : null;
    let sy = y1 > y0 ? H / (y1 - y0) : null;
    if (uniform) sx = sy = Math.min(sx ?? Infinity, sy ?? Infinity);
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    const place = raw => ({ x: (raw.x - mx) * (sx ?? 0), y: (flipY ? my - raw.y : raw.y - my) * (sy ?? 0) });

    const positions = new Map([...own].map(([name, raw]) => [name, place(raw)]));
    const placement = new Map([...own.keys()].map(name => [name, { how: 'own' }]));
    const siteName = new Map(plan.nodes.map(n => [n.Name, n.Site]));
    const centreOf = names => ({ x: d3.mean(names, m => positions.get(m).x), y: d3.mean(names, m => positions.get(m).y) });
    const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const sites = [];
    const siteOf = new Map();
    let viaSite = 0;
    let outlying = 0;
    for (const [name, g] of [...groups].sort(([a], [b]) => naturalCompare(a, b))) {
      const members = g.members.sort(naturalCompare);
      for (const m of members) siteOf.set(m, name);
      const mine = members.filter(m => own.has(m));
      const centre = g.raw ? place(g.raw) : centreOf(mine);
      const relative = siteRelative && Boolean(g.raw);
      const reach = TOPO_OUTLIER_RINGS * Math.max(40, ringRadius(members.length));
      const outliers = g.raw && !relative ? mine.filter(m => gap(positions.get(m), centre) > reach) : [];
      const inside = members.filter(m => !outliers.includes(m));
      const insideOwn = inside.filter(m => own.has(m));
      const apart = insideOwn.every((a, i) => insideOwn.slice(i + 1).every(b => gap(positions.get(a), positions.get(b)) >= TOPO_MIN_SPACING));
      const authored = !relative && inside.length > 0 && insideOwn.length === inside.length && apart;
      let ring = [];
      let phase = -Math.PI / 2;
      if (ownFirst) {
        ring = inside.filter(m => !own.has(m));
        const r = ringRadius(ring.length);
        const step = (2 * Math.PI) / (ring.length || 1);
        ring.forEach((m, i) => positions.set(m, { x: centre.x + r * Math.cos(phase + i * step), y: centre.y + r * Math.sin(phase + i * step) }));
        viaSite += ring.length;
      } else if (!authored) {
        const pivot = relative && insideOwn.length ? centreOf(insideOwn) : centre;
        const angle = m => Math.atan2(positions.get(m).y - pivot.y, positions.get(m).x - pivot.x);
        const located = insideOwn.slice().sort((a, b) => angle(a) - angle(b));
        ring = [...located, ...inside.filter(m => !own.has(m))];
        const step = (2 * Math.PI) / ring.length;
        if (located.length) {
          // Rotation that best keeps each located member at the angle of its own position (circular mean).
          const sin = d3.sum(located, (m, i) => Math.sin(angle(m) - i * step));
          const cos = d3.sum(located, (m, i) => Math.cos(angle(m) - i * step));
          if (sin || cos) phase = Math.atan2(sin, cos);
        }
        const r = ringRadius(ring.length);
        ring.forEach((m, i) => positions.set(m, { x: centre.x + r * Math.cos(phase + i * step), y: centre.y + r * Math.sin(phase + i * step) }));
        viaSite += ring.length;
      }
      const keepOwn = ownFirst ? insideOwn : authored ? inside : [];
      for (const m of members) {
        const inherited = siteName.get(m) !== name ? siteName.get(m) : null;
        const how = outliers.includes(m) ? 'outlier' : keepOwn.includes(m) ? 'own' : 'ring';
        placement.set(m, { how, site: name, inherited, centred: !g.raw, ownFirst });
      }
      outlying += outliers.length;
      const authoredNames = keepOwn;
      sites.push({
        name, x: centre.x, y: centre.y, r: ringRadius(ring.length) + TOPO_HALO_PAD, phase, count: members.length, members, ring,
        authored: authoredNames, pts: authoredNames.map(m => positions.get(m)), outliers, centred: !g.raw,
      });
    }
    return { positions, sites, viaSite, outlying, siteOf, placement, frame: { mx, my, sx, sy }, place };
  }

  // L1 nodes at their own location, else their site's, in the L3 nodes' frame. L1 nodes sharing a site form a ring.
  function l1AnchoredPositions(res, l1Raw, siteRaw) {
    const locate = siteLocator(siteRaw);
    const spots = new Map();
    for (const n of plan.l1Nodes) {
      if (isBlank(n.Name)) continue;
      const site = l1Raw.has(n.Name) || isBlank(n.Site) ? null : locate(n.Site);
      const raw = site ? siteRaw.get(site) : l1Raw.get(n.Name);
      if (!raw) continue;
      const key = site ? `s:${site}` : `n:${n.Name}`;
      if (!spots.has(key)) spots.set(key, { raw, members: [] });
      spots.get(key).members.push(n.Name);
    }
    const out = new Map();
    for (const { raw, members } of spots.values()) {
      const c = res.place(raw);
      const r = members.length > 1 ? Math.max(24, (40 * members.length) / (2 * Math.PI)) : 0;
      members.sort(naturalCompare).forEach((name, i) => {
        const t = -Math.PI / 2 + (2 * Math.PI * i) / members.length;
        out.set(name, { x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) });
      });
    }
    return out;
  }

  // Schematic X/Y from PlotLayoutElements for one layout, scaled uniformly (Y grows downward).
  function plotLayoutPositions(layout, W, H) {
    const nodeRaw = new Map();
    const siteRaw = new Map();
    const l1Raw = new Map();
    for (const e of plan.plotElements) {
      if (e.PlotLayoutName !== layout || !isBlank(e.ElementInterface)) continue;
      const x = num(e.X);
      const y = num(e.Y);
      if (x === null || y === null) continue;
      if (!isBlank(e.ElementL1Node)) {
        if (isBlank(e.ElementNode)) l1Raw.set(e.ElementL1Node, { x, y });
      } else if (!isBlank(e.ElementNode)) nodeRaw.set(e.ElementNode, { x, y });
      else if (!isBlank(e.ElementSite)) siteRaw.set(e.ElementSite, { x, y });
    }
    const res = anchoredPositions(nodeRaw, siteRaw, W, H, { uniform: true, flipY: false, siteRelative: true, ownFirst: topoOwnXY });
    if (res && plan.l1Nodes.length) res.l1Positions = l1AnchoredPositions(res, l1Raw, siteRaw);
    return res;
  }

  // Web Mercator in world units: x and y run 0..1 across the whole map, y downward (as in map tiles).
  function mercator(lon, lat) {
    const phi = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;
    return { x: (lon + 180) / 360, y: (1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2 };
  }

  // 0, 0 is the usual placeholder for an unset location, so it counts as none.
  const hasLonLat = r => Boolean(r) && num(r.Longitude) !== null && num(r.Latitude) !== null && !(+r.Longitude === 0 && +r.Latitude === 0);

  // Why no node can be placed geographically: nothing has a longitude/latitude, or everything located shares one spot.
  function geoUnavailableReason() {
    const has = hasLonLat;
    const sitesWithLoc = plan.sites.filter(has);
    if (!sitesWithLoc.length && !plan.nodes.some(has)) {
      return plan.sites.length
        ? `none of the ${plan.nodes.length} nodes or ${plan.sites.length} sites has a Longitude and Latitude`
        : `none of the ${plan.nodes.length} nodes has a Longitude and Latitude, and the plan has no sites`;
    }
    const locate = siteLocator(new Map(sitesWithLoc.map(s => [s.Name, s])));
    if (!plan.nodes.some(n => has(n) || (!isBlank(n.Site) && locate(n.Site)))) {
      return `${sitesWithLoc.length} site${sitesWithLoc.length === 1 ? ' has' : 's have'} a Longitude and Latitude, but no node has one or belongs to such a site`;
    }
    return 'every node with a location (its own or its site\'s) is at the same longitude/latitude, so there is nothing to spread out';
  }

  // Longitude/Latitude of nodes or their sites; offered when at least two distinct locations are known.
  // Nodes without one (on themselves or up their site's ParentSite chain) are placed by the force layout.
  // With the map on, positions use Web Mercator at one scale for both axes so they line up with the tiles.
  function geoPositions(W, H, map) {
    const coords = r => {
      if (!hasLonLat(r)) return null;
      return map ? mercator(+r.Longitude, +r.Latitude) : { x: +r.Longitude, y: +r.Latitude };
    };
    const nodeRaw = new Map(plan.nodes.map(n => [n.Name, coords(n)]).filter(([, p]) => p));
    const siteRaw = new Map(plan.sites.map(st => [st.Name, coords(st)]).filter(([, p]) => p));
    const res = anchoredPositions(nodeRaw, siteRaw, W, H, { ...(map ? { uniform: true, flipY: false } : { uniform: false, flipY: true }), ownFirst: topoOwnXY });
    if (!res) return null;
    if (plan.l1Nodes.length) {
      res.l1Positions = l1AnchoredPositions(res, new Map(plan.l1Nodes.map(n => [n.Name, coords(n)]).filter(([, p]) => p)), siteRaw);
      res.l1Waypoints = new Map();
      for (const [key, rows] of groupBy(plan.l1Waypoints, w => l1LinkKey(w.L1LinkName, w.L1NodeA, w.L1NodeB))) {
        const pts = rows.filter(w => coords(w)).sort((a, b) => (num(a.Order) ?? 0) - (num(b.Order) ?? 0));
        if (pts.length) res.l1Waypoints.set(key, { from: rows[0].L1NodeA, pts: pts.map(w => res.place(coords(w))) });
      }
    }
    return res;
  }

  const OFM_STYLE = 'https://tiles.openfreemap.org/styles/dark';
  const MAPLIBRE_TILE_SIZE = 512;

  function destroyBaseMap() {
    if (topoBaseMap) topoBaseMap.remove();
    topoBaseMap = null;
  }

  function showMapError(err) {
    const el = $('topoMapError');
    if (!el || el.textContent) return;
    const msg = String((err && (err.error || err).message) || '');
    el.textContent = /webgl/i.test(msg) ? ' · map unavailable: this browser has no WebGL' : ' · some map data could not be loaded';
  }

  // An OpenFreeMap vector map drawn by MapLibre under the topology SVG; the D3 zoom drives its camera.
  function createBaseMap(container, onError) {
    if (!container || !window.maplibregl) { onError(); return null; }
    try {
      window.maplibregl.setWorkerUrl(mapWorkerUrl());
      const map = new window.maplibregl.Map({
        container, style: OFM_STYLE, interactive: false, attributionControl: false,
        center: [0, 0], zoom: 0, minZoom: -2, maxZoom: 22, fadeDuration: 0,
        // The topology may be panned past the poles or zoomed out further than MapLibre allows by default.
        transformConstrain: (center, zoom) => ({ center, zoom }),
      });
      map.on('error', onError);
      return map;
    } catch (err) {
      onError(err);
      return null;
    }
  }

  // Centres the map on the Web Mercator point under the middle of the view, at the scale the topology is drawn.
  function syncBaseMap(map, frame, t, W, H) {
    const wx = (W / 2 - t.x) / t.k / frame.sx + frame.mx;
    const wy = (H / 2 - t.y) / t.k / frame.sx + frame.my;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * wy))) * 180) / Math.PI;
    map.jumpTo({ center: [wx * 360 - 180, lat], zoom: Math.log2((frame.sx * t.k) / MAPLIBRE_TILE_SIZE) });
  }

  // UtilizationColors for a layout, e.g. "#075E39,30,#45991F,50,…,#CC2D37": colours separated by ascending % thresholds.
  function utilPalette(layout) {
    if (isBlank(layout)) return null;
    const type = (plan.plotLayouts.find(l => l.Name === layout) || {}).PlotLayoutType || 'Design';
    const rows = plan.plotOptions.filter(o => o.PlotLayoutName === layout && o.Property === 'UtilizationColors' && !isBlank(o.Value));
    const row = rows.find(o => o.PlotLayoutType === type) || rows.find(o => o.PlotLayoutType === 'Design') || rows[0];
    if (!row) return null;
    const parts = String(row.Value).split(',').map(s => s.trim());
    const colors = parts.filter((_, i) => i % 2 === 0);
    const thresholds = parts.filter((_, i) => i % 2 === 1).map(Number);
    const valid = parts.length % 2 === 1 && colors.every(c => HEX_COLOR.test(c)) &&
      thresholds.every((t, i) => Number.isFinite(t) && (i === 0 || t > thresholds[i - 1]));
    return valid ? { layout, type: row.PlotLayoutType, colors, thresholds } : null;
  }

  function paletteColor(pal, u) {
    if (u === null || u === undefined) return null;
    let i = 0;
    while (i < pal.thresholds.length && u >= pal.thresholds[i]) i++;
    return pal.colors[i];
  }

  function paletteLabels(pal) {
    const t = pal.thresholds;
    return pal.colors.map((c, i) => ({
      color: c,
      label: !t.length ? 'all' : i === 0 ? `<${t[0]}%` : i === t.length ? `≥${t[i - 1]}%` : `${t[i - 1]}–<${t[i]}%`,
    }));
  }

  const ringRadius = n => (n > 1 ? Math.max(40, (46 * n) / (2 * Math.PI)) : 0);

  // Sites with no location at all (nor any member with one): their members without a position form a ring
  // that the force layout moves as one (see siteRingForce).
  function addFloatingSites(o) {
    const positioned = o.positions || o.basis || new Map();
    const rings = new Map();
    for (const n of plan.nodes) {
      if (isBlank(n.Site) || o.siteOf.has(n.Name) || positioned.has(n.Name)) continue;
      if (!rings.has(n.Site)) rings.set(n.Site, []);
      rings.get(n.Site).push(n.Name);
    }
    const sites = [...o.sites];
    const siteOf = new Map(o.siteOf);
    const placement = new Map(o.placement || []);
    for (const [name, ring] of [...rings].sort(([a], [b]) => naturalCompare(a, b))) {
      ring.sort(naturalCompare);
      for (const m of ring) {
        siteOf.set(m, name);
        placement.set(m, { how: 'floating', site: name });
      }
      sites.push({
        name, x: 0, y: 0, r: ringRadius(ring.length) + TOPO_HALO_PAD, phase: -Math.PI / 2, count: ring.length, members: ring, ring,
        authored: [], pts: [], outliers: [], floating: true, noLocation: true,
      });
    }
    const unlocated = sites.filter(s => s.noLocation);
    return { ...o, sites, siteOf, placement, ringed: d3.sum(unlocated, s => s.ring.length), floatingSites: unlocated.length };
  }

  // Keeps each floating site's members on a rigid ring (radius scaled by Group size) around their moving centre.
  // A held (dragged) member fixes the centre; the others are set to their slots after the decay d3 applies.
  function siteRingForce(groups) {
    const keep = 1 - 0.4;
    return () => {
      for (const { site, members } of groups) {
        const r = (site.r - TOPO_HALO_PAD) * ringScale();
        const slot = i => {
          const t = site.phase + (2 * Math.PI * i) / members.length;
          return [r * Math.cos(t), r * Math.sin(t)];
        };
        const held = members.findIndex(d => d.fx !== null && d.fx !== undefined);
        if (held >= 0) {
          const [ox, oy] = slot(held);
          site.x = members[held].fx - ox;
          site.y = members[held].fy - oy;
        } else {
          site.x = d3.mean(members, d => d.x + d.vx * keep);
          site.y = d3.mean(members, d => d.y + d.vy * keep);
        }
        members.forEach((d, i) => {
          if (i === held) return;
          const [ox, oy] = slot(i);
          d.vx = (site.x + ox - d.x) / keep;
          d.vy = (site.y + oy - d.y) / keep;
        });
      }
    };
  }

  // How a node got its position in a layout, for its tooltip.
  function placementText(mode, p) {
    const force = mode.kind === 'force';
    const coords = mode.kind === 'geo' ? 'longitude/latitude' : 'X/Y';
    const where = force ? ` in plot layout ${mode.basisLabel}` : mode.kind === 'plot' ? ` in plot layout ${mode.label}` : '';
    const pulled = force ? ', pulled towards it by the force layout' : '';
    if (!p) return force && mode.basis ? `placed by the force layout (no X/Y in plot layout ${mode.basisLabel})` : 'placed by the force layout';
    if (p.how === 'floating') return `ring of site ${p.site}, which has no location; placed by the force layout`;
    if (p.how === 'own') {
      const why = p.ownFirst ? `in site ${p.site}, kept by Node X/Y first` : `site ${p.site} keeps its members' own ${coords}`;
      return `own ${coords}${where}${p.site ? ` (${why})` : ''}${pulled}`;
    }
    if (p.how === 'outlier') return `own ${coords}${where}, outside the halo of site ${p.site}, which is far away${pulled}`;
    const at = p.inherited ? `parent site ${p.site} (site ${p.inherited} has no location)` : `site ${p.site}`;
    return `ring at ${at}${p.centred ? `, centred on its members' own ${coords}` : ''}${where}${force ? ', moved as one by the force layout' : ''}`;
  }

  // Plot layouts with node coordinates (Default first), then geographic when available, then force-directed.
  function topoLayoutOptions() {
    const names = [...new Set([...plan.plotLayouts.map(l => l.Name), ...plan.plotElements.map(e => e.PlotLayoutName)])]
      .filter(n => !isBlank(n))
      .sort((a, b) => (b === 'Default') - (a === 'Default'));
    // Canvas grows with node count so fixed-position nodes keep roughly the force layout's spacing.
    const W = Math.min(4000, Math.max(360, 150 * Math.sqrt(plan.nodes.length)));
    const H = W * 0.6;
    const options = [];
    for (const name of names) {
      const res = plotLayoutPositions(name, W, H);
      if (res) options.push(addFloatingSites({ id: `plot:${name}`, kind: 'plot', label: name, ...res }));
    }
    const geo = geoPositions(W, H, topoMap);
    if (geo) options.push(addFloatingSites({ id: 'geo', kind: 'geo', label: 'Geographic (longitude/latitude)', ...geo }));
    const basis = options.find(o => o.kind === 'plot' && o.label === 'Default') || options.find(o => o.kind === 'plot');
    // The basis layout's sites, resolved the same way, become rings that move with the force layout.
    const forceSites = basis ? basis.sites.map(s => ({ ...s, floating: true, seed: { x: s.x, y: s.y } })) : [];
    options.push(addFloatingSites({
      id: 'force', kind: 'force', label: 'Force-directed', positions: null, sites: forceSites, viaSite: 0, siteOf: new Map(basis ? basis.siteOf : []),
      placement: new Map(basis ? basis.placement : []), basis: basis ? basis.positions : null, basisLabel: basis ? basis.label : null,
    }));
    const shared = (basis && utilPalette(basis.label)) || utilPalette('Default');
    for (const o of options) o.palette = o.kind === 'plot' ? utilPalette(o.label) : shared;
    return options;
  }

  function currentTopoLayout(options = topoLayoutOptions()) {
    return options.find(o => o.id === topoLayout) || options[0];
  }

  // Circuits between the same pair of nodes fan out as evenly spaced curves, the middle one straight when the count is odd.
  function topoLinks(nodeNames) {
    const links = circuitRows()
      .filter(c => nodeNames.has(c.NodeA) && nodeNames.has(c.NodeB) && c.NodeA !== c.NodeB)
      .map(c => ({ source: c.NodeA, target: c.NodeB, a: c.NodeA, b: c.NodeB, c }));
    for (const group of groupBy(links, l => [l.a, l.b].sort().join('\u0000')).values()) {
      group.forEach((l, i) => {
        const dir = l.a <= l.b ? 1 : -1;
        l.offset = (i - (group.length - 1) / 2) * TOPO_LINK_SPACING * dir;
        l.parallel = group.length;
      });
    }
    return links;
  }

  const TOPO_NODE_CLEAR = 24;

  // For fixed layouts: fans parallel circuits by link length, separates near-overlapping links and bows
  // links around nodes they would cross. Offsets are the curve's peak distance from the straight line.
  function spreadLinks(links, nodeList) {
    const pos = new Map(nodeList.map(d => [d.id, d]));
    const groups = [...groupBy(links, l => [l.a, l.b].sort().join('\u0000')).values()].map(ls => {
      const [u, v] = [ls[0].a, ls[0].b].sort();
      const p = pos.get(u);
      const q = pos.get(v);
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      const ux = (q.x - p.x) / len;
      const uy = (q.y - p.y) / len;
      const spacing = ls.length > 1 ? Math.max(6, Math.min(TOPO_LINK_SPACING, (0.8 * len) / (ls.length - 1))) : 0;
      return { ls, u, v, p, q, len, ux, uy, nx: -uy, ny: ux, bias: 0, spacing, half: ((ls.length - 1) / 2) * spacing };
    });
    const side = (g, x, y) => (x - g.p.x) * g.nx + (y - g.p.y) * g.ny;
    const along = (g, x, y) => (x - g.p.x) * g.ux + (y - g.p.y) * g.uy;

    if (groups.length <= 3000) {
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        for (let j = i + 1; j < groups.length; j++) {
          const k = groups[j];
          if (Math.abs(g.ux * k.uy - g.uy * k.ux) > 0.1) continue;
          const d = side(g, (k.p.x + k.q.x) / 2, (k.p.y + k.q.y) / 2);
          if (Math.abs(d) > 14) continue;
          const t1 = along(g, k.p.x, k.p.y);
          const t2 = along(g, k.q.x, k.q.y);
          if (Math.min(g.len, Math.max(t1, t2)) - Math.max(0, Math.min(t1, t2)) < 20) continue;
          const s = d >= 0 ? 1 : -1;
          const push = TOPO_LINK_SPACING / 2 + g.half / 2 + k.half / 2;
          g.bias -= s * push;
          k.bias -= Math.sign(side(k, (g.p.x + g.q.x) / 2, (g.p.y + g.q.y) / 2) || -s) * push;
        }
      }
    }

    if (groups.length * nodeList.length <= 2e7) {
      for (const g of groups) {
        const obstacles = nodeList
          .filter(w => w.id !== g.u && w.id !== g.v)
          .map(w => ({ t: along(g, w.x, w.y) / g.len, d: side(g, w.x, w.y) }))
          .filter(o => o.t > 0.06 && o.t < 0.94)
          .sort((a, b) => Math.abs(a.d) - Math.abs(b.d));
        for (const o of obstacles) {
          const f = 4 * o.t * (1 - o.t);
          if (o.d <= f * (g.bias - g.half) - TOPO_NODE_CLEAR || o.d >= f * (g.bias + g.half) + TOPO_NODE_CLEAR) continue;
          g.bias = o.d >= f * g.bias ? (o.d - TOPO_NODE_CLEAR) / f - g.half : (o.d + TOPO_NODE_CLEAR) / f + g.half;
        }
      }
    }

    for (const g of groups) {
      const max = 0.7 * g.len;
      g.ls.forEach((l, i) => {
        const o = Math.max(-max, Math.min(max, g.bias + (i - (g.ls.length - 1) / 2) * g.spacing));
        l.offset = l.a === g.u ? o : -o;
      });
    }
  }

  // One link per pair of groups; circuits inside a group are dropped.
  function groupedLinks(groupOf, ids) {
    const byPair = new Map();
    for (const c of circuitRows()) {
      const a = groupOf(c.NodeA);
      const b = groupOf(c.NodeB);
      if (!ids.has(a) || !ids.has(b) || a === b) continue;
      const key = [a, b].sort().join('\u0000');
      if (!byPair.has(key)) byPair.set(key, { source: a, target: b, a, b, circuits: [] });
      byPair.get(key).circuits.push(c);
    }
    const highest = us => (us.length ? us.reduce((m, u) => Math.max(m, u), -Infinity) : null);
    return [...byPair.values()].map(l => {
      const us = l.circuits.map(c => c._maxU).filter(u => u !== null);
      const fromA = l.circuits.map(c => (groupOf(c.NodeA) === l.a ? c._uA : c._uB)).filter(u => u !== null);
      const fromB = l.circuits.map(c => (groupOf(c.NodeA) === l.a ? c._uB : c._uA)).filter(u => u !== null);
      const up = l.circuits.filter(c => isTrue(c.Active ?? 'T') && !isTrue(c.Failed));
      return {
        ...l, offset: 0, parallel: 1,
        c: { _maxU: highest(us), _uA: highest(fromA), _uB: highest(fromB), _cap: l.circuits.reduce((s, c) => s + (c._cap || 0), 0), Active: up.length ? 'T' : 'F' },
        up: up.length,
      };
    });
  }

  const curveLabel = v => (v === 0 ? 'straight' : `${v.toFixed(1)}×`);
  const scaleLabel = v => `${v.toFixed(1)}×`;
  const groupScaleLabel = v => (v === 0 ? 'site view' : scaleLabel(v));

  // Halo padding around a site's ring of nodes (node radius 14 + 12), scaled with the nodes.
  const TOPO_HALO_PAD = 26;
  // Circle around the site's ring (scaled by Group size) and its members drawn at their own location.
  function siteHaloCircle(s) {
    const pad = TOPO_HALO_PAD * topoNodeScale;
    const discs = s.pts.map(p => ({ x: p.x, y: p.y, r: pad }));
    if (s.ring.length) discs.push({ x: s.x, y: s.y, r: (s.r - TOPO_HALO_PAD) * ringScale() + pad });
    // Every member is outside the halo (Node X/Y first): mark the site's own location for their tethers.
    if (!discs.length) return { x: s.x, y: s.y, r: pad };
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const d of discs) {
      x0 = Math.min(x0, d.x - d.r); x1 = Math.max(x1, d.x + d.r);
      y0 = Math.min(y0, d.y - d.r); y1 = Math.max(y1, d.y + d.r);
    }
    const x = (x0 + x1) / 2;
    const y = (y0 + y1) / 2;
    return { x, y, r: discs.reduce((m, d) => Math.max(m, Math.hypot(d.x - x, d.y - y) + d.r), 0) };
  }

  function topoLinkControl(l) {
    const s = l.source;
    const t = l.target;
    if (!l.offset || !topoCurve) return null;
    const dx = t.x - s.x;
    const dy = t.y - s.y;
    const len = Math.hypot(dx, dy) || 1;
    const k = 2 * l.offset * topoCurve;
    return { x: (s.x + t.x) / 2 - (dy / len) * k, y: (s.y + t.y) / 2 + (dx / len) * k };
  }

  function topoLinkPath(l) {
    const s = l.source;
    const t = l.target;
    const c = topoLinkControl(l);
    return c ? `M${s.x},${s.y}Q${c.x},${c.y} ${t.x},${t.y}` : `M${s.x},${s.y}L${t.x},${t.y}`;
  }

  // The source (A) and target (B) halves of the link, split at the curve's midpoint (de Casteljau, t = ½).
  function topoHalfPath(l, half) {
    const s = l.source;
    const t = l.target;
    const c = topoLinkControl(l);
    if (!c) {
      const mx = (s.x + t.x) / 2;
      const my = (s.y + t.y) / 2;
      return half === 'a' ? `M${s.x},${s.y}L${mx},${my}` : `M${mx},${my}L${t.x},${t.y}`;
    }
    const mx = (s.x + 2 * c.x + t.x) / 4;
    const my = (s.y + 2 * c.y + t.y) / 4;
    return half === 'a'
      ? `M${s.x},${s.y}Q${(s.x + c.x) / 2},${(s.y + c.y) / 2} ${mx},${my}`
      : `M${mx},${my}Q${(c.x + t.x) / 2},${(c.y + t.y) / 2} ${t.x},${t.y}`;
  }

  // Node objects for the layout (pinned at fixed positions, others settled by the force simulation) and their links.
  function placeTopoNodes(mode, { grouped, prev, shuffle }) {
    const fixed = mode.positions;
    const basis = mode.basis || null;
    const items = [
      ...(grouped ? mode.sites.map(s => ({ id: `site:${s.name}`, site: s, pin: s.floating ? null : { x: s.x, y: s.y } })) : []),
      ...plan.nodes.filter(n => !grouped || !mode.siteOf.has(n.Name)).map(n => ({ id: n.Name, n, pin: fixed && fixed.get(n.Name) })),
    ];
    const target = d => (basis && basis.get(d.id)) || (d.site && d.site.seed) || null;
    const nodes = items.map(it => {
      const d = { id: it.id, n: it.n, site: it.site, pinned: Boolean(it.pin) };
      const p = (prev && prev.get(it.id)) || it.pin || (!shuffle && target(d));
      if (p) { d.x = p.x; d.y = p.y; } else if (shuffle) { d.x = (Math.random() - 0.5) * 800; d.y = (Math.random() - 0.5) * 500; }
      if (it.pin) { d.fx = d.x; d.fy = d.y; }
      return d;
    });
    const allPinned = nodes.every(d => d.pinned);
    const links = grouped
      ? groupedLinks(name => (mode.siteOf.has(name) ? `site:${mode.siteOf.get(name)}` : name), new Set(nodes.map(d => d.id)))
      : topoLinks(new Set(plan.nodes.map(n => n.Name)));
    const byId = new Map(nodes.map(d => [d.id, d]));
    // Unplaced nodes start next to the placed nodes they connect to, a few hops deep, rather than at the centre.
    if (!shuffle) {
      const near = new Map();
      for (const l of links) {
        for (const [a, b] of [[l.source, l.target], [l.target, l.source]]) {
          if (!near.has(a)) near.set(a, []);
          near.get(a).push(b);
        }
      }
      for (let pass = 0; pass < 3; pass++) {
        const seeded = [];
        nodes.forEach((d, i) => {
          if (d.x !== undefined) return;
          const placed = (near.get(d.id) || []).map(id => byId.get(id)).filter(o => o && o.x !== undefined);
          if (!placed.length) return;
          const t = i * 2.39996;
          seeded.push([d, d3.mean(placed, o => o.x) + 30 * Math.cos(t), d3.mean(placed, o => o.y) + 30 * Math.sin(t)]);
        });
        for (const [d, x, y] of seeded) { d.x = x; d.y = y; }
        if (!seeded.length) break;
      }
    }
    // With anchors in the layout, unplaced nodes are pulled only gently towards the centre, so their links place them.
    const gravity = fixed || basis ? 0.02 : 0.1;
    const pull = d => (target(d) ? 0.2 : gravity);
    const sim = d3.forceSimulation(nodes)
      .force('link', d3.forceLink(links).id(d => d.id).distance(l => 90 + 6 * Math.min(l.parallel - 1, 6)))
      .force('charge', d3.forceManyBody().strength(-420))
      .force('collide', d3.forceCollide(28))
      .force('x', d3.forceX(d => (target(d) ? target(d).x : 0)).strength(pull))
      .force('y', d3.forceY(d => (target(d) ? target(d).y : 0)).strength(pull))
      .stop();
    if (!grouped) {
      for (const s of mode.sites) s.pts = (s.authored || []).map(m => byId.get(m)).filter(Boolean);
      const rings = mode.sites.filter(s => s.floating && s.ring.length).map(s => ({ site: s, members: s.ring.map(m => byId.get(m)) }));
      for (const { site, members } of rings) {
        site.x = d3.mean(members, d => d.x);
        site.y = d3.mean(members, d => d.y);
      }
      if (rings.length) sim.force('ring', siteRingForce(rings));
    }
    if (!prev && !allPinned) {
      const ticks = nodes.length > 1000 ? 150 : 300;
      for (let i = 0; i < ticks; i++) sim.tick();
    }
    sim.alpha(0);
    return { nodes, links, sim };
  }

  // Settled X/Y of every plan node in the layout, ungrouped; shared by the 2D graph and the 3D Flex-Algo panes.
  function topoBasePositions(mode, opts) {
    const { nodes, sim } = placeTopoNodes(mode, { ...opts, grouped: false });
    sim.stop();
    return new Map(nodes.map(d => [d.id, { x: d.x, y: d.y }]));
  }

  function initTopology({ shuffle = false } = {}) {
    const svgEl = $('topo');
    if (!svgEl) return;
    const prevState = topoState;
    if (prevState && prevState.sim) prevState.sim.stop();
    const prev = prevState && !shuffle ? new Map(prevState.nodes.map(n => [n.id, n])) : null;
    const mode = currentTopoLayout();
    if (l1View3dActive()) { initL1View3D(svgEl, mode, { prev, shuffle, prevState }); return; }
    if (flex3dActive()) { initFlexAlgo3D(svgEl, mode, { prev, shuffle, prevState }); return; }
    const grouped = topoGrouped() && mode.sites.length > 0;
    const { nodes, links, sim } = placeTopoNodes(mode, { grouped, prev, shuffle });
    // Positions carried over from the previous view already include its group scale.
    const siteByMember = new Map(grouped ? [] : mode.sites.flatMap(s => s.ring.map(m => [m, s])));
    // Floating rings are settled at the current Group size, so a fresh layout leaves them as they are.
    const regroup = (from, floatingFrom = from) => {
      for (const d of nodes) {
        const s = siteByMember.get(d.id);
        if (!s) continue;
        const k = ringScale() / (s.floating ? floatingFrom : from);
        if (k === 1) continue;
        d.x = s.x + (d.x - s.x) * k;
        d.y = s.y + (d.y - s.y) * k;
        if (d.fx !== null && d.fx !== undefined) { d.fx = d.x; d.fy = d.y; }
      }
    };
    if (prev) regroup(prevState.groupScale ?? 1);
    else regroup(1, ringScale());
    const maxCap = links.reduce((m, l) => Math.max(m, l.c._cap || 0), 0);
    const width = l => (maxCap && l.c._cap ? 1.5 + 3.5 * Math.sqrt(l.c._cap / maxCap) : 2);
    const fixedLayout = mode.kind !== 'force';
    if (fixedLayout) spreadLinks(links, nodes);

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();
    svgEl.classList.remove('node-hover');
    const root = svg.append('g');
    const mapFrame = mode.kind === 'geo' && topoMap ? mode.frame : null;
    destroyBaseMap();
    const baseMap = mapFrame ? createBaseMap($('topoBaseMap'), showMapError) : null;
    topoBaseMap = baseMap;
    const site = root.append('g').selectAll('g').data(grouped ? [] : mode.sites).join('g')
      .attr('class', 'site')
      .attr('data-site', s => s.name);
    const siteHalo = site.append('circle').attr('class', 'site-halo');
    const siteLabel = site.append('text').attr('class', 'site-label').attr('text-anchor', 'middle')
      .text(s => `${s.name} (${s.count})`);
    const nodeById = new Map(nodes.map(d => [d.id, d]));
    const tethers = grouped ? [] : mode.sites.flatMap(s => (s.outliers || []).map(m => ({ s, d: nodeById.get(m) })).filter(t => t.d));
    const tether = root.append('g').selectAll('line').data(tethers).join('line').attr('class', 'site-tether');
    const pal = mode.palette;
    const colorOf = u => (pal ? paletteColor(pal, u) : null);
    const bandOf = u => (colorOf(u) ? 'u-pal' : utilClass(u));
    const linkColor = l => colorOf(l.c._maxU);
    const down = l => (isTrue(l.c.Active ?? 'T') && !isTrue(l.c.Failed) ? '' : ' inactive') + (l.parallel > 1 ? ' multi' : '');
    svgEl.classList.toggle('straight', topoCurve === 0);
    const halves = topoDirectional
      ? links.flatMap((l, i) => [{ l, i, half: 'a', u: l.c._uA ?? null }, { l, i, half: 'b', u: l.c._uB ?? null }])
      : [];
    const half = root.append('g').attr('class', 'edge-halves').selectAll('path').data(halves).join('path')
      .attr('class', d => `edge-half half-${d.half} ${bandOf(d.u)}${down(d.l)}`)
      .attr('data-i', d => d.i)
      .attr('stroke', d => colorOf(d.u))
      .attr('stroke-width', d => width(d.l));
    // With directional colouring the full-length path is only the hover/tooltip target and the cyan highlight.
    const link = root.append('g').selectAll('path').data(links).join('path')
      .attr('class', l => `edge ${linkColor(l) ? 'u-pal' : utilClass(l.c._maxU)}${down(l)}${topoDirectional ? ' split' : ''}`)
      .attr('data-i', (l, i) => i)
      .attr('stroke', linkColor)
      .attr('stroke-width', width);
    const siteRadius = s => 20 + 2.5 * Math.min(s.count, 12);
    const node = root.append('g').selectAll('g').data(nodes).join('g')
      .attr('class', d => (d.site ? 'node site-node' : 'node'))
      .attr('data-name', d => d.id)
      .attr('data-site', d => (d.site ? d.site.name : null));
    node.append('circle')
      .attr('class', d => `node-circle${d.site || (isTrue(d.n.Active ?? 'T') && !isTrue(d.n.Failed)) ? '' : ' inactive'}`)
      .attr('r', d => (d.site ? siteRadius(d.site) : 14));
    node.append('text')
      .attr('class', 'node-label')
      .attr('text-anchor', 'middle')
      .attr('dy', 4)
      .text(d => {
        const label = d.site ? d.site.name : d.id;
        const max = d.site ? 12 : 8;
        return label.length > max ? `${label.slice(0, max - 1)}…` : label;
      });
    node.filter(d => d.site).append('text')
      .attr('class', 'site-count')
      .attr('text-anchor', 'middle')
      .attr('y', d => siteRadius(d.site) + 13)
      .text(d => `${d.site.count} node${d.site.count === 1 ? '' : 's'}`);

    const ticked = () => {
      link.attr('d', topoLinkPath);
      half.attr('d', d => topoHalfPath(d.l, d.half));
      node.attr('transform', d => `translate(${d.x},${d.y}) scale(${topoNodeScale})`);
    };
    const sized = () => {
      const halo = new Map(mode.sites.map(s => [s, siteHaloCircle(s)]));
      site.attr('transform', s => `translate(${halo.get(s).x},${halo.get(s).y})`);
      siteHalo.attr('r', s => halo.get(s).r);
      siteLabel.attr('y', s => -halo.get(s).r - 6 * topoNodeScale).style('font-size', `${11 * topoNodeScale}px`);
      // From the outlier to the nearest point of its site's halo.
      const edgeOf = t => {
        const c = halo.get(t.s);
        const len = Math.hypot(t.d.x - c.x, t.d.y - c.y) || 1;
        return { x: c.x + ((t.d.x - c.x) / len) * c.r, y: c.y + ((t.d.y - c.y) / len) * c.r };
      };
      tether.each(function (t) {
        const p = edgeOf(t);
        d3.select(this).attr('x1', t.d.x).attr('y1', t.d.y).attr('x2', p.x).attr('y2', p.y);
      });
    };
    sim.on('tick', !grouped && mode.sites.length ? () => { ticked(); sized(); } : ticked);
    ticked();
    sized();

    node.call(d3.drag()
      .on('start', e => {
        if (!e.active) sim.alphaTarget(0.3).restart();
        e.subject.fx = e.subject.x;
        e.subject.fy = e.subject.y;
      })
      .on('drag', e => {
        e.subject.fx = e.x;
        e.subject.fy = e.y;
      })
      .on('end', e => {
        if (!e.active) sim.alphaTarget(0);
        if (!e.subject.pinned) { e.subject.fx = null; e.subject.fy = null; }
        if (fixedLayout) { spreadLinks(links, nodes); ticked(); }
      }));

    const zoom = d3.zoom()
      .scaleExtent([0.05, 8])
      .on('start', e => { if (e.sourceEvent && e.sourceEvent.type !== 'wheel') svgEl.classList.add('panning'); })
      .on('zoom', e => {
        root.attr('transform', e.transform);
        topoState.transform = e.transform;
        if (baseMap) syncBaseMap(baseMap, mapFrame, e.transform, svgEl.clientWidth || 1200, svgEl.clientHeight || 700);
      })
      .on('end', () => svgEl.classList.remove('panning'));
    svg.call(zoom).on('dblclick.zoom', null);

    topoState = {
      nodes, sites: mode.sites, edges: links, sim, zoom, redraw: ticked, resize: sized, transform: null, nodesByName: new Map(plan.nodes.map(n => [n.Name, n])),
      placement: mode.placement || new Map(), layout: mode,
      groupScale: ringScale(),
      regroup: () => {
        regroup(topoState.groupScale);
        topoState.groupScale = ringScale();
        if (fixedLayout) spreadLinks(links, nodes);
        ticked();
        sized();
      },
    };
    if (prevState && prevState.transform && !shuffle) svg.call(zoom.transform, prevState.transform);
    else fitTopology();
    attachTopologyEvents(svgEl);
    highlightTopology();
  }

  /* ---------------- 3D Flex-Algo panes ---------------- */

  const FA_BIG_SCENE = 1500;
  const flex3dActive = () => topoFlex3d && Boolean(plan) && faAlgoList().length > 0;
  const faVisiblePanes = model => model.panes.filter(p => (p.base ? topoShowAlgo0 : !topoHiddenAlgos.has(p.algo)));

  // Quadratic curve s→t bowed by `offset` in the pane plane, projected, plus its two halves split at t = ½.
  function faCurve(P, s, t, offset, i) {
    const len = Math.hypot(t.x - s.x, t.y - s.y) || 1;
    const c = { x: (s.x + t.x) / 2 - ((t.y - s.y) / len) * 2 * offset, y: (s.y + t.y) / 2 + ((t.x - s.x) / len) * 2 * offset };
    const [ax, ay] = P(s.x, s.y, i);
    const [bx, by] = P(t.x, t.y, i);
    const [cx, cy] = P(c.x, c.y, i);
    const mx = (ax + 2 * cx + bx) / 4;
    const my = (ay + 2 * cy + by) / 4;
    return {
      full: `M${ax},${ay}Q${cx},${cy} ${bx},${by}`,
      a: `M${ax},${ay}Q${(ax + cx) / 2},${(ay + cy) / 2} ${mx},${my}`,
      b: `M${mx},${my}Q${(cx + bx) / 2},${(cy + by) / 2} ${bx},${by}`,
    };
  }

  // Signed offsets that fan out parallel links between the same two ends, as in the 2D graph.
  function fanOffsets(items, ends) {
    const offsets = new Array(items.length).fill(0);
    for (const group of groupBy(items.map((it, k) => ({ it, k })), ({ it }) => ends(it).slice().sort().join('\u0000')).values()) {
      group.forEach(({ it, k }, j) => {
        const [a, b] = ends(it);
        offsets[k] = (j - (group.length - 1) / 2) * TOPO_LINK_SPACING * (a <= b ? 1 : -1);
      });
    }
    return offsets;
  }

  // Frame, projection, pane outlines and rotate / pan / zoom shared by the stacked 3D views. Pane i is lifted by i gaps.
  function paneScene(svgEl, pts) {
    const xs = pts.map(p => p.x);
    const ys = pts.map(p => p.y);
    const pad = 60;
    const [x0, x1, y0, y1] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
    const mid = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    const ext = Math.max(x1 - x0, y1 - y0);
    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();
    svgEl.classList.remove('node-hover', 'fa-hover');
    destroyBaseMap();
    const root = svg.append('g').attr('class', 'fa-scene');

    const rad = Math.PI / 180;
    const projector = () => {
      const cy = Math.cos(topoYaw * rad);
      const sy = Math.sin(topoYaw * rad);
      const ct = Math.cos(topoTilt * rad);
      const st = Math.sin(topoTilt * rad);
      const gap = ext * 0.35 * topoPaneGap;
      return (x, y, i) => {
        const dx = x - mid.x;
        const dy = y - mid.y;
        return [dx * cy - dy * sy, (dx * sy + dy * cy) * ct - i * gap * st];
      };
    };
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const leftCorner = (P, i) => corners.map(([x, y]) => P(x, y, i)).reduce((m, p) => (p[0] < m[0] ? p : m));
    let paneCount = 0;
    const addPane = (g, color, text) => {
      paneCount++;
      return {
        text,
        plane: g.append('polygon').attr('class', 'fa-plane').attr('fill', color).attr('stroke', color),
        label: g.append('text').attr('class', 'fa-pane-label').attr('text-anchor', 'end').attr('fill', color).text(text),
      };
    };
    // Whether a press lands on any pane's projected outline (ray casting in scene coordinates).
    const onPane = e => {
      const pt = e.touches ? e.touches[0] : e;
      if (!pt || pt.clientX === undefined) return false;
      const [px, py] = d3.pointer(pt, root.node());
      const P = projector();
      for (let i = 0; i < paneCount; i++) {
        const poly = corners.map(([x, y]) => P(x, y, i));
        let inside = false;
        for (let j = 0, k = poly.length - 1; j < poly.length; k = j++) {
          const [xj, yj] = poly[j];
          const [xk, yk] = poly[k];
          if ((yj > py) !== (yk > py) && px < ((xk - xj) * (py - yj)) / (yk - yj) + xj) inside = !inside;
        }
        if (inside) return true;
      }
      return false;
    };
    const drawPane = (P, pane, i) => {
      pane.plane.attr('points', corners.map(([x, y]) => P(x, y, i).join(',')).join(' '));
      const [lx, ly] = leftCorner(P, i);
      pane.label.attr('x', lx - 12).attr('y', ly + 4);
    };
    const bounds = panes => () => {
      const P = projector();
      return panes.flatMap((pane, i) => {
        const box = corners.map(([x, y]) => ({ x: P(x, y, i)[0], y: P(x, y, i)[1], r: 14 }));
        const [lx, ly] = leftCorner(P, i);
        return [...box, { x: lx - 12 - 6.5 * pane.text.length, y: ly, r: 0 }];
      });
    };
    const interact = draw => {
      const zoom = d3.zoom()
        .scaleExtent([0.05, 8])
        .filter(e => e.type === 'wheel' || (!e.button && (e.shiftKey || !onPane(e))))
        .on('start', e => { if (e.sourceEvent && e.sourceEvent.type !== 'wheel') svgEl.classList.add('panning'); })
        .on('zoom', e => { root.attr('transform', e.transform); topoState.transform = e.transform; })
        .on('end', () => svgEl.classList.remove('panning'));
      svg.call(zoom).on('dblclick.zoom', null);
      svg.call(d3.drag()
        .filter(e => !e.shiftKey && !e.button && onPane(e))
        .on('start', () => svgEl.classList.add('panning'))
        .on('drag', e => {
          topoYaw = (((topoYaw + e.dx * 0.4) % 360) + 540) % 360 - 180;
          topoTilt = Math.max(0, Math.min(85, topoTilt - e.dy * 0.3));
          draw();
        })
        .on('end', () => svgEl.classList.remove('panning')));
      return zoom;
    };
    return { svg, root, projector, addPane, drawPane, bounds, interact };
  }

  // One tilted pane per visible algorithm, stacked bottom (first) to top. Each pane repeats the layout's node
  // positions; links are split per direction (solid = usable, dashed = pruned) and pillars join a node's copies.
  function initFlexAlgo3D(svgEl, mode, { prev, shuffle, prevState }) {
    const model = flexAlgoModel();
    const panes = faVisiblePanes(model);
    const pos = topoBasePositions(mode, { prev, shuffle });
    const names = plan.nodes.map(n => n.Name);
    const big = names.length * panes.length > FA_BIG_SCENE;
    const offsets = fanOffsets(model.circuits, c => [c.NodeA, c.NodeB]);
    const pairOf = c => nodePairKey(c.NodeA, c.NodeB);
    const pairCount = new Map();
    for (const c of model.circuits) pairCount.set(pairOf(c), (pairCount.get(pairOf(c)) || 0) + 1);
    const multi = k => (pairCount.get(pairOf(model.circuits[k])) > 1 ? ' multi' : '');

    const scene = paneScene(svgEl, [...pos.values()]);
    const { root } = scene;
    svgEl.classList.toggle('straight', topoCurve === 0);
    const span = names.map(n => {
      const idx = panes.map((p, i) => (p.nodes.has(n) ? i : -1)).filter(i => i >= 0);
      return { n, lo: idx.length ? idx[0] : -1, hi: idx.length ? idx[idx.length - 1] : -1 };
    });
    const layers = panes.map((pane, i) => {
      const pillars = i === 0 ? null : root.append('g').attr('class', 'fa-pillars').selectAll('line')
        .data(span.filter(s => s.lo >= 0 && s.lo <= i - 1 && s.hi >= i)).join('line')
        .attr('class', 'fa-pillar').attr('data-name', s => s.n);
      const g = root.append('g').attr('class', `fa-pane${pane.base ? ' fa-base' : ''}`).attr('data-algo', pane.algo);
      const frame = scene.addPane(g, pane.color, pane.label);
      const shown = pane.links.map((l, k) => ({ l, k })).filter(({ l }) => !big || l.status !== 'pruned');
      const halves = g.append('g').selectAll('path')
        .data(shown.flatMap(({ l, k }) => [{ l, k, half: 'a', ok: l.a.ok }, { l, k, half: 'b', ok: l.b.ok }])).join('path')
        .attr('class', d => `fa-half ${d.ok ? 'fa-ok' : 'fa-pruned'}${multi(d.k)}`)
        .attr('data-a', d => d.l.c.NodeA).attr('data-b', d => d.l.c.NodeB)
        .attr('stroke', pane.color);
      const hits = g.append('g').selectAll('path').data(shown).join('path')
        .attr('class', ({ l }) => `fa-link fa-${l.status}`)
        .attr('data-algo', pane.algo).attr('data-i', ({ k }) => k)
        .attr('data-a', ({ l }) => l.c.NodeA).attr('data-b', ({ l }) => l.c.NodeB);
      const node = g.append('g').selectAll('g').data(names.filter(n => pane.nodes.has(n) || !big)).join('g')
        .attr('class', n => `fa-node${pane.nodes.has(n) ? '' : ' ghost'}`)
        .attr('data-name', n => n).attr('data-algo', pane.algo);
      node.append('circle').attr('r', 10).attr('stroke', pane.color);
      node.append('text').attr('class', 'node-label').attr('text-anchor', 'middle').attr('dy', 3.5)
        .text(n => (n.length > 8 ? `${n.slice(0, 7)}…` : n));
      return { pane, frame, pillars, halves, hits, node };
    });

    const draw = () => {
      const P = scene.projector();
      layers.forEach(({ frame, pillars, halves, hits, node }, i) => {
        scene.drawPane(P, frame, i);
        const curve = new Map();
        const curveOf = k => {
          if (!curve.has(k)) {
            const c = model.circuits[k];
            curve.set(k, faCurve(P, pos.get(c.NodeA), pos.get(c.NodeB), offsets[k] * topoCurve, i));
          }
          return curve.get(k);
        };
        halves.attr('d', d => curveOf(d.k)[d.half]);
        hits.attr('d', d => curveOf(d.k).full);
        node.attr('transform', n => { const [sx, sy] = P(pos.get(n).x, pos.get(n).y, i); return `translate(${sx},${sy}) scale(${topoNodeScale})`; });
        if (pillars) {
          pillars.each(function (s) {
            const p = pos.get(s.n);
            const [ax, ay] = P(p.x, p.y, i - 1);
            const [bx, by] = P(p.x, p.y, i);
            d3.select(this).attr('x1', ax).attr('y1', ay).attr('x2', bx).attr('y2', by);
          });
        }
      });
    };
    draw();
    const zoom = scene.interact(draw);

    topoState = {
      fa: { model, byAlgo: new Map(model.panes.map(p => [p.algo, p])), big },
      nodes: names.map(n => ({ id: n, ...pos.get(n) })), sites: [], edges: [], sim: null, zoom, bounds: scene.bounds(layers.map(l => l.frame)),
      redraw: draw, resize: draw, transform: null, nodesByName: new Map(plan.nodes.map(n => [n.Name, n])), groupScale: prev ? (prevState.groupScale ?? 1) : 1,
    };
    if (prevState && prevState.transform && !shuffle) scene.svg.call(zoom.transform, prevState.transform);
    else fitTopology();
    attachTopologyEvents(svgEl);
    highlightTopology();
  }

  /* ---------------- 3D L1 / L3 panes ---------------- */

  const L1_COLOR = '#c08cff';
  const L3_COLOR = '#5db6ff';
  const l1View3dActive = () => topoL1 && Boolean(plan) && plan.l1Nodes.length > 0;
  const L1_ROUTE_SOURCE = {
    actual: 'Route from ActualL1CircuitPathHops',
    hops: 'Route from the L1 circuit path hops',
    shortest: 'Lowest L1 Metric route, estimated by the viewer (the plan has no path hops for it)',
  };

  // L1 node positions: the layout's own (site or L1 node X/Y, or longitude/latitude), else under the L3 nodes
  // attached to it, else settled by a force layout along the L1 links around the placed ones.
  function l1ScenePositions(mode, model, l3pos) {
    const pos = new Map();
    for (const n of model.nodes) if (mode.l1Positions && mode.l1Positions.has(n)) pos.set(n, mode.l1Positions.get(n));
    for (const n of model.nodes) {
      const under = [...(model.l1To3.get(n) || [])].map(m => l3pos.get(m)).filter(Boolean);
      if (!pos.has(n) && under.length) pos.set(n, { x: d3.mean(under, p => p.x), y: d3.mean(under, p => p.y) });
    }
    if (pos.size === model.nodes.length) return pos;
    const nbrs = groupBy(model.links.flatMap(k => [{ n: k.a, m: k.b }, { n: k.b, m: k.a }]), e => e.n);
    const sims = model.nodes.map((n, i) => {
      if (pos.has(n)) return { id: n, ...pos.get(n), fx: pos.get(n).x, fy: pos.get(n).y };
      const near = (nbrs.get(n) || []).map(e => pos.get(e.m)).filter(Boolean);
      return near.length ? { id: n, x: d3.mean(near, p => p.x) + 30 * Math.cos(i), y: d3.mean(near, p => p.y) + 30 * Math.sin(i) } : { id: n };
    });
    const sim = d3.forceSimulation(sims)
      .force('link', d3.forceLink(model.links.map(k => ({ source: k.a, target: k.b }))).id(d => d.id).distance(90))
      .force('charge', d3.forceManyBody().strength(-300))
      .force('collide', d3.forceCollide(28))
      .stop();
    for (let i = 0; i < 300; i++) sim.tick();
    for (const d of sims) if (!pos.has(d.id)) pos.set(d.id, { x: d.x, y: d.y });
    return pos;
  }

  // The L1 topology as the bottom pane and the L3 topology above it, over the layout's node positions. Pillars join
  // each L3 node to its L1 node; hovering shows an L3 circuit's L1 route or the L3 circuits an L1 link carries.
  function initL1View3D(svgEl, mode, { prev, shuffle, prevState }) {
    const model = l1Model();
    const l3pos = topoBasePositions(mode, { prev, shuffle });
    const l1pos = l1ScenePositions(mode, model, l3pos);
    const names = plan.nodes.map(n => n.Name);
    const l1Rows = new Map(plan.l1Nodes.map(n => [n.Name, n]));
    const l3Rows = new Map(plan.nodes.map(n => [n.Name, n]));
    const up = r => isTrue(r.Active ?? 'T') && !isTrue(r.Failed);
    const pal = mode.palette;
    const colorOf = u => (pal ? paletteColor(pal, u ?? null) : null);
    const bandOf = u => (colorOf(u) ? 'u-pal' : utilClass(u ?? null));
    const maxCap = model.circuits.reduce((m, r) => Math.max(m, r.c._cap || 0), 0);
    const width = c => (maxCap && c._cap ? 1.5 + 3.5 * Math.sqrt(c._cap / maxCap) : 2);
    const maxRiders = model.links.reduce((m, k) => Math.max(m, k.riders.length), 0);
    const wireWidth = k => (k.riders.length ? 2 + 4 * Math.sqrt(k.riders.length / maxRiders) : 1.5);
    const offsets = fanOffsets(model.circuits, r => [r.c.NodeA, r.c.NodeB]);
    const l1Offsets = fanOffsets(model.links, k => [k.a, k.b]);
    const carrying = model.links.filter(k => k.riders.length).length;
    const overL1 = model.circuits.filter(r => r.route && r.route.links).length;

    const scene = paneScene(svgEl, [...l3pos.values(), ...l1pos.values()]);
    const { root } = scene;
    const g1 = root.append('g').attr('class', 'fa-pane l1-pane').attr('data-layer', 'l1');
    const f1 = scene.addPane(g1, L1_COLOR, `L1 · ${model.nodes.length} nodes · ${model.links.length} links · ${carrying} carry L3 circuits`);
    const wires = g1.append('g').selectAll('path').data(model.links).join('path')
      .attr('class', k => `l1-wire${k.riders.length ? '' : ' idle'}${k.up ? '' : ' inactive'}`)
      .attr('data-i', k => k.i).attr('stroke', L1_COLOR).attr('stroke-width', wireWidth);
    const wireHits = g1.append('g').selectAll('path').data(model.links).join('path')
      .attr('class', 'fa-link l1-link').attr('data-i', k => k.i).attr('data-a', k => k.a).attr('data-b', k => k.b);
    const l1Node = g1.append('g').selectAll('g').data(model.nodes).join('g')
      .attr('class', n => `fa-node l1-node${up(l1Rows.get(n) || {}) ? '' : ' inactive'}`).attr('data-l1', n => n);
    l1Node.append('rect').attr('x', -9).attr('y', -9).attr('width', 18).attr('height', 18).attr('rx', 3).attr('stroke', L1_COLOR);
    l1Node.append('text').attr('class', 'node-label').attr('text-anchor', 'middle').attr('dy', 3)
      .text(n => (n.length > 6 ? `${n.slice(0, 5)}…` : n));

    const pillarData = [...model.l3To1].flatMap(([l3, l1s]) => [...l1s].map(l1 => ({ l3, l1 })));
    const pillars = root.append('g').attr('class', 'fa-pillars').selectAll('line').data(pillarData).join('line')
      .attr('class', 'fa-pillar').attr('data-name', d => d.l3).attr('data-l1', d => d.l1);

    const g3 = root.append('g').attr('class', 'fa-pane l3-pane').attr('data-layer', 'l3');
    const f3 = scene.addPane(g3, L3_COLOR, `L3 · ${names.length} nodes · ${model.circuits.length} circuits · ${overL1} over L1`);
    const halfData = model.circuits.flatMap(r => [
      { r, half: 'a', u: topoDirectional ? r.c._uA : r.c._maxU },
      { r, half: 'b', u: topoDirectional ? r.c._uB : r.c._maxU },
    ]);
    const halves = g3.append('g').selectAll('path').data(halfData).join('path')
      .attr('class', d => `l3-half half-${d.half} ${bandOf(d.u)}${up(d.r.c) ? '' : ' inactive'}`)
      .attr('data-i', d => d.r.i).attr('stroke', d => colorOf(d.u)).attr('stroke-width', d => width(d.r.c));
    const hits = g3.append('g').selectAll('path').data(model.circuits).join('path')
      .attr('class', r => `fa-link l3-link${r.l1c ? '' : ' no-l1'}`)
      .attr('data-i', r => r.i).attr('data-a', r => r.c.NodeA).attr('data-b', r => r.c.NodeB);
    const l3Node = g3.append('g').selectAll('g').data(names).join('g')
      .attr('class', n => `fa-node l3-node${up(l3Rows.get(n)) ? '' : ' inactive'}`).attr('data-name', n => n);
    l3Node.append('circle').attr('r', 10).attr('stroke', L3_COLOR);
    l3Node.append('text').attr('class', 'node-label').attr('text-anchor', 'middle').attr('dy', 3.5)
      .text(n => (n.length > 8 ? `${n.slice(0, 7)}…` : n));

    const l1Path = (P, k) => {
      const wp = mode.l1Waypoints && mode.l1Waypoints.get(l1LinkKey(k.l.Name, k.a, k.b));
      if (!wp) return faCurve(P, l1pos.get(k.a), l1pos.get(k.b), l1Offsets[k.i], 0).full;
      const via = wp.from === k.a ? wp.pts : [...wp.pts].reverse();
      return `M${[l1pos.get(k.a), ...via, l1pos.get(k.b)].map(p => P(p.x, p.y, 0).join(',')).join('L')}`;
    };
    const at = (P, p, i) => {
      const [sx, sy] = P(p.x, p.y, i);
      return `translate(${sx},${sy}) scale(${topoNodeScale})`;
    };
    const draw = () => {
      const P = scene.projector();
      scene.drawPane(P, f1, 0);
      scene.drawPane(P, f3, 1);
      const wireD = model.links.map(k => l1Path(P, k));
      wires.attr('d', k => wireD[k.i]);
      wireHits.attr('d', k => wireD[k.i]);
      l1Node.attr('transform', n => at(P, l1pos.get(n), 0));
      pillars.each(function (d) {
        const [ax, ay] = P(l1pos.get(d.l1).x, l1pos.get(d.l1).y, 0);
        const [bx, by] = P(l3pos.get(d.l3).x, l3pos.get(d.l3).y, 1);
        d3.select(this).attr('x1', ax).attr('y1', ay).attr('x2', bx).attr('y2', by);
      });
      const curves = model.circuits.map(r => faCurve(P, l3pos.get(r.c.NodeA), l3pos.get(r.c.NodeB), offsets[r.i], 1));
      halves.attr('d', d => curves[d.r.i][d.half]);
      hits.attr('d', r => curves[r.i].full);
      l3Node.attr('transform', n => at(P, l3pos.get(n), 1));
    };
    draw();
    const zoom = scene.interact(draw);

    topoState = {
      l1: { model, nodesByName: l1Rows },
      nodes: names.map(n => ({ id: n, ...l3pos.get(n) })), sites: [], edges: [], sim: null, zoom, bounds: scene.bounds([f1, f3]),
      redraw: draw, resize: draw, transform: null, nodesByName: l3Rows, groupScale: prev ? (prevState.groupScale ?? 1) : 1,
    };
    if (prevState && prevState.transform && !shuffle) scene.svg.call(zoom.transform, prevState.transform);
    else fitTopology();
    attachTopologyEvents(svgEl);
    highlightTopology();
  }

  // Hovered element and what is layered with it: an L3 node's or circuit's L1 route, or the L3 circuits an L1 link
  // or node carries. Pillars light up when both their ends do.
  function highlightL1(svg, el) {
    svg.classList.toggle('fa-hover', Boolean(el));
    for (const x of svg.querySelectorAll('.fa-scene .hl')) x.classList.remove('hl');
    if (!el) return;
    const m = topoState.l1.model;
    const l3 = new Set();
    const l1 = new Set();
    const cs = new Set();
    const ws = new Set();
    const addWire = k => { ws.add(k.i); l1.add(k.a); l1.add(k.b); };
    const addCircuit = (r, withRoute) => {
      cs.add(r.i);
      l3.add(r.c.NodeA);
      l3.add(r.c.NodeB);
      if (withRoute && r.route && r.route.links) r.route.links.forEach(addWire);
    };
    const d = el.dataset;
    if (el.classList.contains('l3-link')) addCircuit(m.circuits[Number(d.i)], true);
    else if (el.classList.contains('l1-link')) {
      const k = m.links[Number(d.i)];
      addWire(k);
      for (const i of k.riders) addCircuit(m.circuits[i], false);
    } else if (d.l1) {
      l1.add(d.l1);
      for (const n of m.l1To3.get(d.l1) || []) l3.add(n);
      for (const k of m.links) if (k.a === d.l1 || k.b === d.l1) addWire(k);
      for (const r of m.circuits) if (r.route && r.route.nodes.includes(d.l1)) addCircuit(r, false);
    } else if (d.name) {
      l3.add(d.name);
      for (const n of m.l3To1.get(d.name) || []) l1.add(n);
      for (const r of m.circuits) if (r.c.NodeA === d.name || r.c.NodeB === d.name) addCircuit(r, true);
    }
    const mark = (sel, hit) => { for (const x of svg.querySelectorAll(sel)) if (hit(x.dataset)) x.classList.add('hl'); };
    mark('.l3-node', x => l3.has(x.name));
    mark('.l1-node', x => l1.has(x.l1));
    mark('.l3-half, .l3-link', x => cs.has(Number(x.i)));
    mark('.l1-wire, .l1-link', x => ws.has(Number(x.i)));
    mark('.fa-pillar', x => l3.has(x.name) && l1.has(x.l1));
  }

  function l3CircuitTip(i) {
    const r = topoState.l1.model.circuits[i];
    if (!r) return null;
    const c = r.c;
    const u = v => (v === null || v === undefined ? '—' : `${v.toFixed(1)}%`);
    let l1 = h`<span class="muted">No L1 circuit: L3 only</span>`;
    if (r.missing) {
      l1 = h`<span class="fa-tip-pruned">L1 circuit not found</span> for <span class="mono">${c.L1CircuitNodeA} ${c.L1CircuitPortA} ↔ ${c.L1CircuitNodeB} ${c.L1CircuitPortB}</span>`;
    } else if (r.l1c && !r.route.links) {
      l1 = h`L1 circuit <b>${r.l1c.Name}</b> · <span class="fa-tip-pruned">no L1 route</span> from ${r.l1c.L1NodeA} to ${r.l1c.L1NodeB}`;
    } else if (r.l1c) {
      l1 = h`L1 circuit <b>${r.l1c.Name}</b> · ${r.route.links.length} L1 link${r.route.links.length === 1 ? '' : 's'}, metric ${r.route.metric}<br>
        Route <span class="mono">${r.route.nodes.join(' → ')}</span><br><span class="muted">${L1_ROUTE_SOURCE[r.route.source]}</span>`;
    }
    return h`<b>${c.NodeA}</b> <span class="mono muted">${c.InterfaceA}</span> ↔ <b>${c.NodeB}</b> <span class="mono muted">${c.InterfaceB}</span><br>
      Capacity ${fmtBw(c._cap) || '—'} · A→B ${u(c._uA)} · B→A ${u(c._uB)}<br>${l1}`;
  }

  function l1LinkTip(i) {
    const m = topoState.l1.model;
    const k = m.links[i];
    if (!k) return null;
    const riders = k.riders.map(j => m.circuits[j].c);
    const shown = riders.slice(0, 10);
    return h`<b>${isBlank(k.l.Name) ? `${k.a}–${k.b}` : k.l.Name}</b> <span class="muted">L1 link</span>${k.up ? '' : h` · <span class="fa-tip-pruned">down</span>`}<br>
      <b>${k.a}</b> ↔ <b>${k.b}</b> · Metric ${k.l.Metric ?? '—'}${isBlank(k.l.Delay) ? '' : ` · Delay ${k.l.Delay} ms`}${isBlank(k.l.Distance) ? '' : ` · Distance ${k.l.Distance}`}<br>
      ${riders.length
    ? h`Carries ${riders.length} L3 circuit${riders.length === 1 ? '' : 's'} over ${k.l1cs.size} L1 circuit${k.l1cs.size === 1 ? '' : 's'}:<br>
        ${shown.map(c => h`<span class="mono">${c.NodeA} ↔ ${c.NodeB}</span><br>`)}${riders.length > shown.length ? h`<span class="muted">+${riders.length - shown.length} more</span>` : ''}`
    : h`<span class="muted">Carries no L3 circuit</span>`}`;
  }

  function l1NodeTip(name) {
    const m = topoState.l1.model;
    const n = topoState.l1.nodesByName.get(name) || {};
    const l3 = [...(m.l1To3.get(name) || [])].sort(naturalCompare);
    const links = m.links.filter(k => k.a === name || k.b === name).length;
    const through = m.circuits.filter(r => r.route && r.route.nodes.includes(name)).length;
    return h`<b>${name}</b> <span class="muted">L1 node${isBlank(n.Site) ? '' : ` @ ${n.Site}`}</span>${isBlank(n.Type) ? '' : ` · ${n.Type}`}<br>
      ${l3.length ? `L3 nodes: ${l3.join(', ')}` : h`<span class="muted">No L3 node attached</span>`}<br>
      ${links} L1 link${links === 1 ? '' : 's'} · ${through} L3 circuit${through === 1 ? '' : 's'} routed over it`;
  }

  function l3NodeTip(name) {
    const n = topoState.nodesByName.get(name);
    if (!n) return null;
    const m = topoState.l1.model;
    const l1 = [...(m.l3To1.get(name) || [])].sort(naturalCompare);
    const mine = m.circuits.filter(r => r.c.NodeA === name || r.c.NodeB === name);
    return h`<b>${n.Name}</b>${n.Site ? h` <span class="muted">@ ${n.Site}</span>` : ''}<br>
      ${l1.length ? `Attached to L1 node ${l1.join(', ')}` : h`<span class="muted">Not attached to an L1 node</span>`}<br>
      ${mine.length} circuit${mine.length === 1 ? '' : 's'}, ${mine.filter(r => r.l1c).length} over L1<br><span class="muted">Double-click to open in Nodes</span>`;
  }

  function l1Tip(target) {
    const el = target.closest('.l1-node, .l3-node, .l1-link, .l3-link');
    if (!el) return null;
    if (el.dataset.l1) return l1NodeTip(el.dataset.l1);
    if (el.classList.contains('l1-link')) return l1LinkTip(Number(el.dataset.i));
    if (el.classList.contains('l3-link')) return l3CircuitTip(Number(el.dataset.i));
    return l3NodeTip(el.dataset.name);
  }

  // Hovered node: its copies, pillars and links on every pane stay bright; everything else fades.
  function highlightFaNode(svg, name) {
    svg.classList.toggle('fa-hover', Boolean(name));
    for (const el of svg.querySelectorAll('.fa-scene .hl')) el.classList.remove('hl');
    if (!name) return;
    for (const el of svg.querySelectorAll('.fa-node, .fa-pillar, .fa-half, .fa-link')) {
      const d = el.dataset;
      if (d.name === name || d.a === name || d.b === name) el.classList.add('hl');
    }
  }

  function faNodeTip(name) {
    const n = topoState.nodesByName.get(name);
    if (!n) return null;
    const sids = new Map(plan.nodeSids.filter(s => s.Node === name && !isTrue(s.IPV6)).map(s => [String(s.SRAlgorithm ?? 0), s.SID]));
    const rows = plan.nodeFlexAlgos.filter(r => r.Node === name)
      .sort((a, b) => Number(a.FlexAlgo) - Number(b.FlexAlgo) || String(a.IGPProcessID ?? '').localeCompare(String(b.IGPProcessID ?? '')));
    const missing = faAlgoList().filter(a => !rows.some(r => String(r.FlexAlgo) === a));
    return h`<b>${n.Name}</b>${n.Site ? h` <span class="muted">@ ${n.Site}</span>` : ''}<br>
      ${rows.length ? rows.map(r => h`Algo <b>${r.FlexAlgo}</b>${isBlank(r.IGPProcessID) ? '' : h` <span class="muted">process ${r.IGPProcessID}</span>`}${sids.has(String(r.FlexAlgo)) ? h` · SID <span class="mono">${sids.get(String(r.FlexAlgo))}</span>` : ''}<br>`) : h`<span class="muted">In no Flex-Algorithm</span><br>`}
      ${missing.length ? h`<span class="muted">Not in algo ${missing.join(', ')}</span><br>` : ''}<span class="muted">Double-click to open in Nodes</span>`;
  }

  // At straight curvature, parallel circuits overlap, so the tooltip lists every circuit between the two nodes.
  function faLinkTip(algo, i) {
    const pane = topoState.fa.byAlgo.get(algo);
    const l = pane && pane.links[i];
    if (!l) return null;
    const key = nodePairKey(l.c.NodeA, l.c.NodeB);
    const ls = topoCurve === 0 ? pane.links.filter(x => nodePairKey(x.c.NodeA, x.c.NodeB) === key) : [l];
    const procs = [...new Set(ls.flatMap(x => [x.a, x.b]).map(d => d.def && d.def.IGPProcessID).filter(v => !isBlank(v)))];
    const dir = (from, to, d) => (d.ok
      ? h`<b>${from}→${to}</b> <span class="fa-tip-ok">usable</span> · ${d.metricType} metric ${d.metric ?? '—'}<br>`
      : h`<b>${from}→${to}</b> <span class="fa-tip-pruned">pruned</span>: ${d.reason}<br>`);
    const status = x => ({ both: 'usable both ways', 'a-only': `only ${x.c.NodeA}→${x.c.NodeB}`, 'b-only': `only ${x.c.NodeB}→${x.c.NodeA}`, pruned: 'pruned both ways' }[x.status]);
    const ends = c => h`<b>${c.NodeA}</b> <span class="mono muted">${c.InterfaceA}</span> ↔ <b>${c.NodeB}</b> <span class="mono muted">${c.InterfaceB}</span>`;
    const title = h`<b>${pane.base ? 'Algo 0 (IGP baseline)' : `Algo ${algo}`}</b>${procs.length ? h` <span class="muted">process ${procs.join(', ')}</span>` : ''}`;
    if (ls.length === 1) {
      const c = l.c;
      return h`${title} · ${status(l)}<br>${ends(c)}<br>${dir(c.NodeA, c.NodeB, l.a)}${dir(c.NodeB, c.NodeA, l.b)}`;
    }
    const shown = ls.slice(0, TIP_MAX_CIRCUITS);
    return h`${title} · ${ls.length} parallel circuits<br>
      ${shown.map(x => h`${ends(x.c)} · ${status(x)}<br>${dir(x.c.NodeA, x.c.NodeB, x.a)}${dir(x.c.NodeB, x.c.NodeA, x.b)}`)}
      ${ls.length > shown.length ? h`<span class="muted">+${ls.length - shown.length} more</span>` : ''}`;
  }

  const TIP_MAX_CIRCUITS = 12;
  const nodePairKey = (a, b) => [a, b].sort().join('\u0000');

  // Every circuit between the hovered link's two nodes, oriented like the hovered one.
  function parallelEdgesTip(l0) {
    const key = nodePairKey(l0.a, l0.b);
    const ls = topoState.edges.filter(l => !l.circuits && nodePairKey(l.a, l.b) === key);
    const a = l0.c.NodeA;
    const b = l0.c.NodeB;
    const u = v => (v === null || v === undefined ? '—' : `${v.toFixed(1)}%`);
    const or = v => v ?? '—';
    const cap = ls.reduce((s, l) => s + (l.c._cap || 0), 0);
    const down = ls.filter(l => !(isTrue(l.c.Active ?? 'T') && !isTrue(l.c.Failed))).length;
    const shown = ls.slice(0, TIP_MAX_CIRCUITS);
    const row = c => {
      const [ia, ib, ua, ub, ma, mb] = c.NodeA === a
        ? [c.InterfaceA, c.InterfaceB, c._uA, c._uB, c._ia, c._ib]
        : [c.InterfaceB, c.InterfaceA, c._uB, c._uA, c._ib, c._ia];
      return h`<span class="mono">${ia}</span> ↔ <span class="mono">${ib}</span> · ${fmtBw(c._cap) || '—'} · ${a}→${b} ${u(ua)} · ${b}→${a} ${u(ub)} · IGP ${or(ma.IGPMetric)}/${or(mb.IGPMetric)}<br>`;
    };
    return h`<b>${a}</b> ↔ <b>${b}</b><br>
      ${ls.length} parallel circuits${down ? ` (${down} down)` : ''} · total capacity ${fmtBw(cap) || '—'}<br>
      ${shown.map(l => row(l.c))}
      ${ls.length > shown.length ? h`<span class="muted">+${ls.length - shown.length} more</span>` : ''}`;
  }

  function relayout() { initTopology({ shuffle: true }); }

  function fitTopology() {
    const svgEl = $('topo');
    if (!svgEl || !topoState || !topoState.nodes.length) return;
    const all = topoState.bounds ? topoState.bounds() : [...topoState.nodes.map(n => ({ x: n.x, y: n.y, r: 0 })), ...topoState.sites.map(s => { const c = siteHaloCircle(s); return { x: c.x, y: c.y, r: c.r + 14 * topoNodeScale }; })];
    const boxes = all.filter(b => Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.r));
    if (!boxes.length) return;
    const [x0, x1, y0, y1] = boxes.reduce(([a, b, c, d], n) => [Math.min(a, n.x - n.r), Math.max(b, n.x + n.r), Math.min(c, n.y - n.r), Math.max(d, n.y + n.r)], [Infinity, -Infinity, Infinity, -Infinity]);
    const pad = 50;
    const W = svgEl.clientWidth || 1200;
    const H = svgEl.clientHeight || 700;
    const k = Math.min(2, W / (x1 - x0 + 2 * pad), H / (y1 - y0 + 2 * pad));
    // A widely spread layout may need to fit below the usual minimum zoom; keep room to zoom out further.
    const [kMin, kMax] = topoState.zoom.scaleExtent();
    if (k < kMin * 2) topoState.zoom.scaleExtent([k / 2, kMax]);
    const t = d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    d3.select(svgEl).call(topoState.zoom.transform, t);
  }

  function attachTopologyEvents(svg) {
    if (svg.dataset.bound) return;
    svg.dataset.bound = '1';
    const tip = $('topoTip');
    const wrap = $('topoWrap');
    svg.addEventListener('pointermove', e => { if (!svg.classList.contains('panning')) showTip(e, tip, wrap); });
    svg.addEventListener('pointerleave', () => { tip.style.display = 'none'; });
    const hoverable = '.node, .fa-node, .l1-link, .l3-link, .edge';
    const highlight = el => {
      if (topoState && topoState.l1) highlightL1(svg, el);
      else if (topoState && topoState.fa) highlightFaNode(svg, el && el.dataset.name);
      else if (el && el.classList.contains('edge')) highlightEdge(svg, el);
      else highlightNodeLinks(svg, el && el.dataset.name);
    };
    svg.addEventListener('pointerover', e => {
      const g = e.target.closest(hoverable);
      if (g && !svg.classList.contains('panning')) highlight(g);
    });
    svg.addEventListener('pointerout', e => {
      const g = e.target.closest(hoverable);
      if (g && !(e.relatedTarget && g.contains(e.relatedTarget))) highlight(null);
    });
    svg.addEventListener('dblclick', e => {
      const g = e.target.closest('.node, .fa-node');
      if (!g || !g.dataset.name) return;
      let filter = g.dataset.name;
      if (g.dataset.site) {
        const own = new Set(topoState.nodes.find(d => d.id === g.dataset.name).site.members.map(m => topoState.nodesByName.get(m).Site));
        filter = own.size === 1 ? [...own][0] : g.dataset.site;
      }
      $('filterText').value = filter;
      switchTab('nodes');
    });
  }

  // Colours the circuits of the hovered node, raises them above other links and marks its neighbours.
  function highlightNodeLinks(svg, name) {
    svg.classList.toggle('node-hover', Boolean(name));
    for (const el of svg.querySelectorAll('.edge.hl, .node.nb, .node.hover')) el.classList.remove('hl', 'nb', 'hover');
    if (!name || !topoState) return;
    const neighbours = new Set();
    for (const el of svg.querySelectorAll('.edge')) {
      const l = topoState.edges[Number(el.dataset.i)];
      if (!l || (l.a !== name && l.b !== name)) continue;
      el.classList.add('hl');
      el.parentNode.appendChild(el);
      neighbours.add(l.a === name ? l.b : l.a);
    }
    for (const g of svg.querySelectorAll('.node')) {
      if (g.dataset.name === name) g.classList.add('hover');
      else if (neighbours.has(g.dataset.name)) g.classList.add('nb');
    }
  }

  // Colours the hovered link, raises it above other links and marks its two end nodes.
  function highlightEdge(svg, el) {
    highlightNodeLinks(svg, null);
    const l = topoState && topoState.edges[Number(el.dataset.i)];
    if (!l) return;
    svg.classList.add('node-hover');
    el.classList.add('hl');
    // Re-append only when not already last, so moving the hovered element cannot re-trigger pointerover forever.
    if (el.nextSibling) el.parentNode.appendChild(el);
    for (const g of svg.querySelectorAll('.node')) if (g.dataset.name === l.a || g.dataset.name === l.b) g.classList.add('nb');
  }

  // Circuits with one end in the site: egress is the inside interfaces' capacity and traffic, ingress the outside ones'.
  const siteStatsCache = new WeakMap();
  function siteStats(s) {
    if (!siteStatsCache.has(plan.derived)) siteStatsCache.set(plan.derived, new WeakMap());
    const cache = siteStatsCache.get(plan.derived);
    if (cache.has(s)) return cache.get(s);
    const inside = new Set(s.members);
    const st = { circuits: 0, down: 0, internal: 0, egress: { cap: 0, t: 0, known: false }, ingress: { cap: 0, t: 0, known: false } };
    const add = (dir, ifRow, t, cap) => {
      dir.cap += num(ifRow.Capacity) ?? cap ?? 0;
      if (t !== null) { dir.t += t; dir.known = true; }
    };
    for (const c of circuitRows()) {
      const a = inside.has(c.NodeA);
      const b = inside.has(c.NodeB);
      if (a && b) { st.internal++; continue; }
      if (!a && !b) continue;
      st.circuits++;
      if (!(isTrue(c.Active ?? 'T') && !isTrue(c.Failed))) st.down++;
      add(st.egress, a ? c._ia : c._ib, a ? c._tA : c._tB, c._cap);
      add(st.ingress, a ? c._ib : c._ia, a ? c._tB : c._tA, c._cap);
    }
    cache.set(s, st);
    return st;
  }

  function siteCapacityTip(s) {
    const st = siteStats(s);
    const line = (label, d) => h`${label} <b>${fmtBw(d.cap) || '0'}</b>${d.known ? h` <span class="muted">· traffic ${fmtBw(d.t) || '0'}${d.cap ? ` (${((d.t / d.cap) * 100).toFixed(1)}%)` : ''}</span>` : ''}<br>`;
    return h`${st.circuits} circuit${st.circuits === 1 ? '' : 's'} leaving the site${st.down ? ` (${st.down} down)` : ''}${st.internal ? ` · ${st.internal} internal` : ''}<br>
      ${line('Ingress capacity', st.ingress)}${line('Egress capacity', st.egress)}`;
  }

  function showTip(e, tip, wrap) {
    const node = e.target.closest('.node');
    const edge = e.target.closest('.edge');
    let content = null;
    const groupDeg = id => topoState.edges.filter(x => x.a === id || x.b === id);
    const faNode = e.target.closest('.fa-node');
    const faLink = e.target.closest('.fa-link');
    if (topoState.l1) content = l1Tip(e.target);
    else if (faNode) content = faNodeTip(faNode.dataset.name);
    else if (faLink) content = faLinkTip(faLink.dataset.algo, Number(faLink.dataset.i));
    else if (node && node.dataset.site) {
      const s = topoState.nodes.find(d => d.id === node.dataset.name).site;
      const ls = groupDeg(node.dataset.name);
      const shown = s.members.slice(0, 12);
      content = h`<b>${s.name}</b> <span class="muted">site</span><br>
        ${s.count} node${s.count === 1 ? '' : 's'}: ${shown.join(', ')}${s.members.length > shown.length ? ` +${s.members.length - shown.length} more` : ''}<br>
        ${ls.reduce((t, l) => t + l.circuits.length, 0)} circuit(s) to ${ls.length} other group(s)<br>
        ${siteCapacityTip(s)}<span class="muted">Double-click to list its nodes</span>`;
    } else if (!node && !edge && e.target.closest('.site')) {
      const s = topoState.sites.find(x => x.name === e.target.closest('.site').dataset.site);
      if (s) {
        const shown = s.members.slice(0, 12);
        content = h`<b>${s.name}</b> <span class="muted">site</span><br>
          ${s.count} node${s.count === 1 ? '' : 's'}: ${shown.join(', ')}${s.members.length > shown.length ? ` +${s.members.length - shown.length} more` : ''}<br>
          ${siteCapacityTip(s)}`;
      }
    } else if (node) {
      const n = topoState.nodesByName.get(node.dataset.name);
      if (!n) return;
      const deg = topoState.edges.filter(x => x.a === n.Name || x.b === n.Name).length;
      content = h`<b>${n.Name}</b>${n.Site ? h` <span class="muted">@ ${n.Site}</span>` : ''}<br>
        ${n.IPAddress ? h`IPv4 <span class="mono">${n.IPAddress}</span><br>` : ''}
        ${n.IPV6Address ? h`IPv6 <span class="mono">${n.IPV6Address}</span><br>` : ''}
        ${deg} circuit(s)${n.Vendor ? ` · ${n.Vendor} ${n.Model || ''}` : ''}<br>
        <span class="muted">Position: ${placementText(topoState.layout, topoState.placement.get(n.Name))}</span><br><span class="muted">Double-click to open in Nodes</span>`;
    } else if (edge && topoState.edges[Number(edge.dataset.i)].circuits) {
      const l = topoState.edges[Number(edge.dataset.i)];
      const label = id => (id.startsWith('site:') ? id.slice(5) : id);
      const worst = l.circuits.reduce((m, c) => ((c._maxU ?? -1) > (m._maxU ?? -1) ? c : m));
      content = h`<b>${label(l.a)}</b> ↔ <b>${label(l.b)}</b><br>
        ${l.circuits.length} circuit${l.circuits.length === 1 ? '' : 's'}${l.up < l.circuits.length ? ` (${l.circuits.length - l.up} down)` : ''} · total capacity ${fmtBw(l.c._cap) || '—'}<br>
        Highest utilisation ${l.c._maxU === null ? '—' : `${l.c._maxU.toFixed(1)}%`}${l.c._maxU === null ? '' : h` on <span class="mono">${worst.NodeA} ${worst.InterfaceA}</span> ↔ <span class="mono">${worst.NodeB} ${worst.InterfaceB}</span>`}<br>
        Highest ${label(l.a)}→${label(l.b)} ${l.c._uA === null ? '—' : `${l.c._uA.toFixed(1)}%`} · ${label(l.b)}→${label(l.a)} ${l.c._uB === null ? '—' : `${l.c._uB.toFixed(1)}%`}`;
    } else if (edge && topoCurve === 0 && edge.classList.contains('multi')) {
      content = parallelEdgesTip(topoState.edges[Number(edge.dataset.i)]);
    } else if (edge) {
      const c = topoState.edges[Number(edge.dataset.i)].c;
      const u = v => (v === null ? '—' : `${v.toFixed(1)}%`);
      const or = v => v ?? '—';
      content = h`<b>${c.NodeA}</b> <span class="mono muted">${c.InterfaceA}</span> ↔ <b>${c.NodeB}</b> <span class="mono muted">${c.InterfaceB}</span><br>
        Capacity ${fmtBw(c._cap) || '—'}<br>
        A→B ${fmtBw(c._tA) || '—'} (${u(c._uA)}) · B→A ${fmtBw(c._tB) || '—'} (${u(c._uB)})<br>
        IGP ${or(c._ia.IGPMetric)}/${or(c._ib.IGPMetric)} · TE ${or(c._ia.TEMetric)}/${or(c._ib.TEMetric)} · Delay ${or(c._ia.Delay)}/${or(c._ib.Delay)} ms
        ${c._srlgs.length ? h`<br>SRLG ${c._srlgs.join(', ')}` : ''}`;
    }
    if (!content) { tip.style.display = 'none'; return; }
    setHtml(tip, content);
    tip.style.display = 'block';
    const r = wrap.getBoundingClientRect();
    let x = e.clientX - r.left + 14;
    let y = e.clientY - r.top + 14;
    if (x + tip.offsetWidth > r.width) x = e.clientX - r.left - tip.offsetWidth - 14;
    if (y + tip.offsetHeight > r.height) y = e.clientY - r.top - tip.offsetHeight - 14;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }

  function highlightTopology() {
    const svg = $('topo');
    if (!svg || !topoState) return;
    const f = $('filterText').value.trim().toLowerCase();
    const matches = n => n && [n.Name, n.Site, n.IPAddress, n.IPV6Address].some(v => String(v ?? '').toLowerCase().includes(f));
    for (const g of svg.querySelectorAll('.node, .fa-node')) {
      if (g.dataset.l1) {
        const n = topoState.l1.nodesByName.get(g.dataset.l1) || {};
        g.classList.toggle('dim', Boolean(f) && ![g.dataset.l1, n.Site].some(v => String(v ?? '').toLowerCase().includes(f)));
        continue;
      }
      const s = g.dataset.site && topoState.nodes.find(d => d.id === g.dataset.name).site;
      const hit = !f || (s
        ? s.name.toLowerCase().includes(f) || s.members.some(m => matches(topoState.nodesByName.get(m)))
        : matches(topoState.nodesByName.get(g.dataset.name)));
      g.classList.toggle('dim', !hit);
    }
  }

  /* ---------------- Event wiring ---------------- */

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    switch (el.dataset.action) {
      case 'open-file': $('fileInput').click(); break;
      case 'close': closePlan(); break;
      case 'tab': switchTab(el.dataset.tab); break;
      case 'sort': sortBy(el.dataset.table, el.dataset.col); break;
      case 'csv': exportCsv(el.dataset.table); break;
      case 'raw-select': selectRaw(el.dataset.name); break;
      case 'relayout': relayout(); break;
      case 'fit': fitTopology(); break;
      case 'topo-max': setTopoMax(!topoMax); break;
      case 'util-cell': selectUtilCell(el.dataset.range, el.dataset.band); break;
      default: break;
    }
  });

  document.addEventListener('change', e => {
    switch (e.target.dataset.action) {
      case 'show-internal': render(); break;
      case 'traffic-level': render(); break;
      case 'topo-layout': topoLayout = e.target.value; topoState = null; render(); break;
      case 'topo-map': topoMap = e.target.checked; topoState = null; render(); break;
      case 'topo-flex3d':
      case 'topo-l1':
        if (e.target.dataset.action === 'topo-l1') topoL1 = e.target.checked;
        else topoFlex3d = e.target.checked;
        if (e.target.checked) {
          if (e.target.dataset.action === 'topo-l1') topoFlex3d = false;
          else topoL1 = false;
          topoYaw = FA_START_YAW;
          topoTilt = FA_START_TILT;
        }
        if (topoState) topoState.transform = null;
        render();
        break;
      case 'topo-algo0': topoShowAlgo0 = e.target.checked; render(); break;
      case 'topo-algo-chip':
        if (e.target.checked) topoHiddenAlgos.delete(e.target.dataset.algo);
        else topoHiddenAlgos.add(e.target.dataset.algo);
        render();
        break;
      case 'topo-own-xy': topoOwnXY = e.target.checked; topoState = null; render(); break;
      case 'topo-directional': topoDirectional = e.target.checked; render(); break;
      case 'show-empty-raw': showEmptyRawTables = e.target.checked; render(); break;
      default: break;
    }
  });

  $('filterText').addEventListener('input', onFilter);

  document.addEventListener('input', e => {
    if (e.target.dataset.action === 'topo-curve') {
      topoCurve = Math.max(0, Math.min(3, Number(e.target.value) || 0));
      $('topoCurveValue').textContent = curveLabel(topoCurve);
      if ($('topo')) $('topo').classList.toggle('straight', topoCurve === 0);
      if (topoState && topoState.redraw) topoState.redraw();
      return;
    }
    if (e.target.dataset.action === 'topo-pane-gap') {
      topoPaneGap = Math.max(0.2, Math.min(3, Number(e.target.value) || 1));
      $('topoPaneGapValue').textContent = scaleLabel(topoPaneGap);
      if (topoState && (topoState.fa || topoState.l1)) topoState.redraw();
      return;
    }
    if (e.target.dataset.action === 'topo-group-scale') {
      const wasGrouped = topoGrouped();
      const v = Number(e.target.value);
      topoGroupScale = Number.isFinite(v) ? Math.max(0, Math.min(3, v)) : 1;
      $('topoGroupScaleValue').textContent = groupScaleLabel(topoGroupScale);
      if (wasGrouped !== topoGrouped()) {
        topoState = null;
        render();
        $('topoGroupScale')?.focus();
      } else if (topoState && topoState.regroup) topoState.regroup();
      return;
    }
    if (e.target.dataset.action === 'topo-node-scale') {
      topoNodeScale = Math.max(0.1, Math.min(3, Number(e.target.value) || 1));
      $('topoNodeScaleValue').textContent = scaleLabel(topoNodeScale);
      if (topoState && topoState.redraw) { topoState.redraw(); topoState.resize(); }
      return;
    }
    if (e.target.dataset.action !== 'heb-limit') return;
    const v = Number(e.target.value);
    hebLimit = v >= Number(e.target.max) ? null : v;
    drawDemandChart();
  });

  $('fileInput').addEventListener('change', e => {
    const f = e.target.files[0];
    if (f) loadFile(f);
    e.target.value = '';
  });

  let dragDepth = 0;
  window.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    const f = e.dataTransfer.files[0];
    if (f) loadFile(f);
  });
  window.addEventListener('resize', () => { if (currentTab === 'topology' && topoState) fitTopology(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && topoMax && currentTab === 'topology') setTopoMax(false); });
})();
