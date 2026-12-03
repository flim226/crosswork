  /* ---------------- File loading ---------------- */

  // Reads and removes an embedded base64, gzip-compressed <script type="application/octet-stream"> block.
  async function embeddedBytes(id) {
    const el = $(id);
    const b64 = el.textContent.trim();
    el.remove();
    let packed;
    if (typeof Uint8Array.fromBase64 === 'function') packed = Uint8Array.fromBase64(b64);
    else {
      const bin = atob(b64);
      packed = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) packed[i] = bin.charCodeAt(i);
    }
    const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // Both are unpacked while the first plan loads, so the map worker is ready before any topology is drawn.
  let assets = null;
  const unpackAssets = () => {
    assets = assets || Promise.all([embeddedBytes('sqljs-wasm'), embeddedBytes('maplibre-worker')])
      .then(([wasm, worker]) => ({ wasm, workerSource: new TextDecoder().decode(worker) }));
    return assets;
  };

  function mapWorkerUrl() {
    if (!mapWorker) {
      const source = mapWorkerSource;
      mapWorker = {
        blobUrl: URL.createObjectURL(new Blob([source], { type: 'text/javascript' })),
        dataUrl: `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`,
      };
    }
    return mapWorker.blobUrl;
  }

  async function ensureSql() {
    if (!SQL) {
      const { wasm, workerSource } = await unpackAssets();
      mapWorkerSource = workerSource;
      SQL = await initSqlJs({ wasmBinary: wasm });
    }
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

