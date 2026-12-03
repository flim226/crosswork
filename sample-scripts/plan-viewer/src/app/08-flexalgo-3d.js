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

