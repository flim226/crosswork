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

