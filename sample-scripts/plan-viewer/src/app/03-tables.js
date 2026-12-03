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

