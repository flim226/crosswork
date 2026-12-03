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

