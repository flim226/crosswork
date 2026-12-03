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
