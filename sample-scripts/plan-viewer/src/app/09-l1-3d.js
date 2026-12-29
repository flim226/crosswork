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

