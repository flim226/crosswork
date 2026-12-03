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

