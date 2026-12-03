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

