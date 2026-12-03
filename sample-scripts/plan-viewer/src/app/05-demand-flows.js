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

