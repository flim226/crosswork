# Plan Viewer — working state

Snapshot: 26 Nov 2026. Covers:
- 13 Nov: text plans and directional link colours; in a parallel session, the OpenFreeMap background, the Node size slider and the 3D Flex-Algo view;
- 14 Nov: the 3D L1/L3 view and the 3D pan fix;
- 16 Nov: the IGPv6 and TEv6 columns on the Interfaces tab;
- 26 Nov: the Topology Maximize button, link hover highlight, dashed parallel links at zero curvature, the Curvature slider in 3D Flex-Algo, multi-circuit tooltips, the Group size slider and site ingress/egress capacity (not yet published).

All checks pass (2 Dec; `npm run check`: lint, build, html-validate, `npm audit` with 0 vulnerabilities, 240/240 smoke tests with no sample skipped). `npm audit fix` on 2 Dec bumped dev dependencies `cross-spawn` 7.0.6 → 7.1.2 and `ws` 8.22.2 → 8.23.1 in `package-lock.json`.

## Where things live

| Location | Contents |
|----------|----------|
| `/Users/limfung/agent/plan-viewer` (this folder; moved from `~/Desktop/Projects/CP8.0/plan-viewer` on 13 Nov) | **Source of truth.** Sources, build, lint config, tests, `node_modules`. |
| `/Users/limfung/agent/plan-viewer/172.20.163.4.20261112-124420+0800.pln` | Sample plan used by the tests (moved here from `CP8.0`; found automatically). The `.txt` export of the same plan sits next to it and is found by swapping the extension. |
| `/Users/limfung/github/crosswork/sample-scripts/plan-viewer` | Published artifacts only: `plan-viewer.html` and `README.md`. |

Repo state (`sample-scripts`, path `plan-viewer/`):
- **Latest commit touching `plan-viewer/`:** `fb9f026` (16 Nov 16:38, "Added IGPv6 and TEv6 columns on interfaces table…"). Before it: `324392f` (14 Nov, "Fixed Panning in 3D view"), `5c6a8dc` (14 Nov, "Added L1 visualization capabilities"), `7924102` ("Update README.md", 13 Nov), `737d1cc`, `a8add39` (OpenFreeMap background), `033d2d3` (directional link colours and `.txt` plans), `7782be9`, `16fe62a` and `318c927`. The repo has since been reorganised (`ff2386e`, `5fb0053`) without touching `plan-viewer/`.
- **`plan-viewer.html` and `README.md`:** the committed copies match the 16 Nov build. The Maximize button (26 Nov) is only in this folder; copy both files to the repo and commit to publish it.

`ac3401e` removed the sources from the repo. This folder's `src/app.js` and `src/styles.css` were recovered from the committed `plan-viewer.html`; rebuilding from them reproduced it byte-for-byte.

Workflow: edit here, then `npm run build` and `npm run check`, then copy `plan-viewer.html` and `README.md` to the repo and commit there.

## Layout

| Path | Purpose |
|------|---------|
| `src/template.html` | Page skeleton with `{{CSP}}`, `{{STYLE}}`, `{{SQLJS}}`, `{{SQLJS_WASM_BASE64}}`, `{{APP}}`, `{{BUILD_INFO}}` placeholders |
| `src/styles.css` | Styles (about 280 lines); MapLibre's CSS is prepended at build time |
| `src/app.js` | Application logic in one strict-mode IIFE (about 3,260 lines) |
| `build.mjs` | Inlines the sources and three libraries, checks the installed versions match the pins, computes the CSP SHA-256 hashes (four scripts plus the style) and writes `plan-viewer.html` (about 3.2 MB). Libraries: sql.js 1.12.0 (JS plus base64 WASM), D3 7.9.2 (`dist/d3.min.js`) and MapLibre GL JS 6.18.0. MapLibre's `dist/maplibre-gl.mjs` is inlined as a module script, with its export list replaced by a frozen `maplibregl` global holding only `Map` and `setWorkerUrl`; its worker is embedded as base64 (`MAPLIBRE_WORKER_BASE64`) and its CSS is inlined |
| `test/smoke.mjs` | Headless Chrome functional and security tests (puppeteer-core, about 1,440 lines) |
| `172.20.163.4.20261112-124420+0800.pln` | Sample CP 8.0 plan (9 nodes, 17 circuits, 34 interfaces, 30G max capacity, Flex-Algos 128–141) used by the tests |
| `172.20.163.4.20261112-124420+0800.txt` | The same plan as a text export, used by the text-plan tests |
| `us_wan_L1.txt` | L1/L3 example plan (12 L1 nodes, 33 L3 nodes), used by test 7d (skipped when missing) |
| `flexalgo-bb-topo.txt`, `flexalgo-bb-topo-lsps.txt`, `flexalgo-bb-topo-lsps-76.txt` | Not used by the tests. "FlexAlgo test - 8-node ladder" plan (R1–R8): without LSPs, with 12 SRv4/SRv6 Flex-Algo LSPs (colours 128–133), and a version 7.6 copy of the LSP plan that has no `Nodes` or `NodeFlexAlgorithms` tables |
| `sim.txt` | Not used by the tests. Crosswork Planning LSP simulation results (MCP `get_lsp_path`, baseline) for `flexalgo-bb-topo-lsps.txt`; the Flex-Algo route is rebuilt from `interface_set`, since `resolved_ordered_path` is the plain IGP path |
| `working.md` | This file |
| `eslint.config.mjs`, `.htmlvalidate.json` | Lint config (ESLint with `no-unsanitized`; html-validate with `no-inline-style` and `require-sri`) |
| `package.json`, `package-lock.json` | Exact-pinned dependencies; `overrides.minimatch = 11.0.8` (fixes a moderate advisory in ESLint's dependency tree) |

Commands: `npm ci`, `npm run build`, `npm run lint`, `npm test`, `npm run check`. Tests use Chrome at its default macOS path (override with `CHROME_PATH`). The sample plan is looked for in this folder first, then in its parent; set `PLAN_FILE` to test a different plan. If no sample is found, the sample-plan checks are skipped (fewer than 240 checks); the same applies to `us_wan_L1.txt`. `PLAN_TEXT_FILE` overrides the text sample.

## Features

- Loads zipped CP 8.x plans (`network.db` plus `version.dat`), raw SQLite plans and text (`.txt`) plans. Everything runs offline except the opt-in OpenFreeMap background.
- **Tabs:** Overview, Utilisation, Topology, Nodes, Circuits, Interfaces, SR Policies / LSPs, Demands, SR & Flex-Algo, SRLGs, All Tables.
- **Common to every table:** global row filter, sortable columns, CSV export, traffic-level selector (appears when a plan has more than one level), and a "Show internal IDs" toggle.
- **Interfaces metrics** (16 Nov): the metric columns are `IGPMetric` (IGP), `TEMetric` (TE), `IPv6IGPMetric` (IGPv6) and `IPv6TEMetric` (TEv6), in that order, followed by Delay. The README lists them too.

### Text plan files

- **Format** (from the sample): a `<Table>` line, a tab-separated header row, tab-separated rows, and a blank line ending each table; `#` lines are comments. The sample has the same 176 tables as the `.pln` (which only adds `ImageMaps`), with identical row counts.
- **Detection:** `isTextPlan()` decodes the first 4 KB, and the first line that is neither blank nor a comment must match `TXT_TABLE_LINE` (`<Name>`, at most 128 characters, no tabs or angle brackets). It is checked before the SQLite and zip signatures. `.txt` is added to `ALLOWED_EXTENSIONS` and to `accept`.
- **Parsing** (`parseTextPlan()`):
  - UTF-8 with `fatal: true`; a BOM is stripped; CRLF is accepted.
  - Limits: `MAX_TEXT_BYTES` 512 MB, `MAX_TEXT_TABLES` 2000, `MAX_TEXT_COLUMNS` 2000.
  - A data line outside a table is an error.
  - A repeated `<Table>` section, matched case-insensitively like SQLite, appends rows and adds any new columns.
  - Duplicate header names get `_2`, `_3`, and so on; an empty header becomes `ColumnN`. Missing cells are NULL and extra cells are dropped.
- **Conversion** (`textPlanDatabase()`): creates a fresh `sql.Database()` and, in one transaction, runs `CREATE TABLE` with `ident()`-quoted names followed by prepared `INSERT`s. `loadFile` then applies the same `query_only`/`trusted_schema` pragmas.
  - Values: a blank cell becomes NULL, and `''` (`TXT_EMPTY_STRING`) becomes the empty string. The sample's demand names are `''`, which the `.pln` stores as empty strings.
  - Types: a column is INTEGER or REAL when every non-empty value matches `TXT_NUMBER` (no leading zeros), otherwise TEXT. `TXT_TEXT_COL` forces identifier columns to TEXT: `AS`, `ASN`, `Domain`, `SRLG`, `Property`, `Option`, `Value`, `Version`, `Title`, and any column ending in Name, Node[AB], Site, Interface[AB], Source, Destination, Tags, Description, UUID, ProcessID, Affinities, Exclude… or Include…. Checked against the `.pln` schema, all 211 populated columns in the sample get the same numeric or text kind.
- **Version:** the `Network` table's `Version` value plus " (text)", e.g. `8.0.-1 (text)`.

### Utilisation tab

- **Capacity ranges:** fixed lower bounds `RANGE_LOWER_BOUNDS = [0, 10G, 40G, 100G, 400G]` (in Mbps). Lower bounds are inclusive and upper bounds exclusive. Ranges whose lower bound is above the plan's largest interface capacity (`maxCap`) are dropped. The top remaining range ends at, and includes, `maxCap`.
  - Labels: `Below 10 Gbps`, `10 Gbps to <40 Gbps`, …; the top range is `X to <max> (max)`, `<max> (max)` when its lower bound equals max, or `Up to <max> (max)` when max is below 10G.
  - Sample plan (30G max): `Below 10 Gbps` (8 interfaces), `10 Gbps to 30 Gbps (max)` (26 interfaces).
- **Bands** (`CAP_BANDS`): `<1%` (`u-idle`), `1–<40%`, `40–<70%`, `70–<90%`, `≥90%`, `No data`. These apply only to this tab; `utilClass()` used elsewhere is unchanged.
- **Capacity source:** `derived.ifCapacity` (the interface's own capacity, falling back to its circuit's). Utilisation comes from `derived.ifUtil` (`InterfaceTraffic.TraffMeas` / capacity at the selected traffic level).
- **UI:** stacked 100% bar per range (segment widths via `data-w`), a summary table (count, % of all, average and peak utilisation, count and % per band), and click-a-segment drill-down (`utilSelection`, `data-action="util-cell"`). An *Unknown capacity* row appears only when needed.
- **Key functions:** `capacityRanges()`, `capacityMatrix()`, `capBar()`, `renderUtilisation()`, `selectUtilCell()`.

### Demands tab: hierarchical edge bundling

- Chart section (`#hebCount`, `#hebNote`, legend, `#hebWrap`) is prepended to the demands `tableBlock` in `renderDemands()`. `drawDemandChart()` runs from `render()` and `onFilter()` and uses `filteredRows('demands')`, which was extracted from `drawTable()`, so the chart follows the row filter.
- **Endpoint resolution** (`endpointResolver()`): node name; `*pfx{…}` looked up (case-insensitive) in `SRv6NodeSIDs.SID`, `NodePrefixLoopbacks` (`/32`), `Nodes.IPAddress` (`/32`) and `IPV6Address` (`/128`); for other `kind{node|…}` endpoints, the first part if it is a node. Anything else becomes an *External* leaf. `p.nodeLoopbacks` was added to `buildPlan`.
- **Hierarchy** (`nodeGroupPathFn()`): the site chain via `Sites.ParentSite` (cycle-guarded, depth ≤ 16), else the AS when there is more than one, else flat under the root.
- **Layout:** `clusterLayout()` ports `d3.cluster` (separation 1 for siblings, 2 otherwise; leaves sorted by height, then natural name order). `treePath()` ports `node.path`. `bundlePath()` ports `curveBundle.beta(0.85)` over `curveBasis`. Only nodes in at least one demand are drawn. Flows are aggregated per source–destination pair.
- **Demands graphed slider** (`#hebLimit`, `data-action="heb-limit"`, handled by a delegated `input` listener): graphs the top N filtered demands by `_traffic` (unknown traffic last), capped at `HEB_MAX_DEMANDS` (1000). `hebLimit` is `null` when the slider is at max, so the chart follows the filter's count, and is reset on file load. `drawDemandChart()` re-syncs the slider's `max`, `value` and `#hebLimitValue` ("N of M") on every draw. Line width is 1 + 3·√(traffic/max).
- **Interaction:** `attachHebEvents()` handles pointerover/pointerout and focusin/focusout on labels (which have `tabindex=0`). It toggles the `hovering`, `in`, `out` and `active` classes, and re-appends highlighted paths so they draw on top. Native `<title>` tooltips are on flows and labels. The SVG has `width` and `height` attributes, so it renders at its natural size and only shrinks to fit (minimum radius 210).
- Sample plan: 5 nodes (R1, R4, R5, R8, R9) and 12 flows; all 18 locator destinations resolve.

### Topology tab: D3 force-directed graph

- Replaces the hand-written Fruchterman–Reingold layout and pan/zoom. It follows the Observable force-directed-graph example: `forceLink` (distance 90, plus a little per parallel circuit), `forceManyBody(-420)`, `forceCollide(28)`, `forceX`/`forceY`; `d3.drag` (reheat with `alphaTarget(0.3)`, release `fx`/`fy` on end) and `d3.zoom` (0.05–8×, double-click zoom off so double-click still opens Nodes).
- On first draw the simulation is pre-ticked (300 ticks, or 150 above 1,000 nodes) and then fitted, so the layout appears settled. Geographic plans pin nodes (`fx`/`fy`) at their lat/long and keep them pinned after a drag.
- **Parallel circuits** (`topoLinks()`, `topoLinkPath()`): circuits grouped by unordered node pair get offsets `(i − (n−1)/2) × 18`, with the sign flipped for circuits defined in the reverse direction. Non-zero offsets draw a quadratic curve whose peak sits at the offset.
- **Styling:** link class is `utilClass(_maxU)` (the existing `u-*` stroke colours); `stroke-width` is 1.5 + 3.5·√(capacity/max), with the CSS width removed so the attribute applies. Elements are created with D3 `append`/`attr`/`text`; no HTML sinks and no `style` attributes.
- **Node hover highlight** (`highlightNodeLinks()`, delegated `pointerover`/`pointerout` in `attachTopologyEvents`): adds `hl` to the node's circuits and re-appends them so they draw on top, `nb` to neighbour nodes, `hover` to the node, and `node-hover` to the SVG. CSS fades other links to 0.12 opacity and colours `hl` links and neighbour rings `--hl` (#00e5ff), distinct from the `<40%` teal. Legend has a matching swatch. `initTopology` clears `node-hover`.
- **Link hover highlight** (26 Nov, `highlightEdge()`): `.edge` is in the `hoverable` selector, and in 2D mode hovering a link reuses the node-hover styling: `node-hover` on the SVG, `hl` on that link (raised only if not already last, to avoid a pointerover loop), and `nb` on its two end nodes. Works for merged Show Groups links too.
- **Plot layouts** (`plotLayoutPositions()`, `topoLayoutOptions()`, `currentTopoLayout()`): `buildPlan` loads `PlotLayouts` and `PlotLayoutElements`. A layout counts when at least two node rows (`ElementNode` set, `ElementInterface` blank, node exists, numeric X/Y) have distinct coordinates. Positions are scaled uniformly (Y down, matching screen/WAE schematic) into a canvas of W = clamp(150·√nodes, 360, 4000), H = 0.6·W, which is also used for geographic. Options are ordered plot layouts (Default first), then `geo`, then `force`; the first is the default. `topoLayout` holds the choice (reset on load); the `#topoLayout` select (`data-action="topo-layout"`, change) clears `topoState` and re-renders. Pinned nodes (`d.pinned`) keep `fx`/`fy` after a drag; unpinned ones are released. The simulation pre-ticks unless every node is pinned. `#topoNote` states the mode and "N of M nodes" placed. `geo` needs at least two distinct anchors (node or site-chain lat/long), not full coverage; unlocated nodes are force-placed. Without `geo`, `geoUnavailableReason()` adds a "No geographic layout" reason to the note.
- **Site anchoring** (`anchoredPositions(nodeRaw, siteRaw, W, H, { uniform, flipY })`, shared by `plotLayoutPositions()` and `geoPositions()`): a node's site is the first site up its `Site` → `ParentSite` chain that has a location (cycle-guarded). Site locations come from `PlotLayoutElements` rows with `ElementSite` set and `ElementNode`/`ElementInterface`/`ElementL1Node` blank (plot), or `Sites.Longitude/Latitude` (geo). Since 2 Dec, **a node's own X/Y (or longitude/latitude) wins**; only members without their own location (`ring`) are placed by the site, on a ring of radius max(40, 46k/2π) in natural name order (a single one sits exactly on the site). Members with their own location still belong to the site (halo, Show Groups, tooltips, filter). Node and site locations are scaled together (plot uniform with Y down; geo per-axis with latitude flipped). The function needs two distinct locations, and geo needs every node placed. It returns `{ positions, sites: [{ name, x, y, r, count, members, ring, pts }], viaSite }` (`pts` = positions of members at their own location; `viaSite` counts ring members only). `initTopology` draws `.site` groups (dashed `.site-halo` circle, `.site-label` "EU (3)") under the links; `siteHaloCircle(s)` gives the halo as the circle around the bounding box of the ring disc (centred on the site) and a `TOPO_HALO_PAD` disc per `pts` entry, so it equals the old centred ring halo when every member is site-placed. `fitTopology` includes the halos, and `#topoNote` adds "N at their site's location across S sites". Force mode has no halos. `l1AnchoredPositions` follows the same rule for L1 nodes.
- **Grouped mode** (formerly the Show Groups checkbox, replaced on 3 Dec by Group size 0: `topoGrouped()` is `topoGroupScale === 0`; crossing 0 on the slider clears `topoState` and re-renders, refocusing the slider): `anchoredPositions` also returns `siteOf` (node → anchor site) and each site's `members`. In grouped mode, `initTopology` builds one pinned `site:<name>` node per site (class `site-node`, `data-site`, radius 20 + 2.5·min(count, 12), "N nodes" caption), plus ungrouped nodes, and no halos. `groupedLinks()` maps circuit endpoints to groups, drops intra-group circuits and merges per group pair into one straight link: `c._maxU` is the max, `c._cap` the sum, `Active` is set if any circuit is up, and `circuits`/`up` are kept for the tooltip. `showTip` has site-node and merged-link branches; `highlightTopology` matches a site by name or by any member; double-click filters Nodes by the members' shared `Site` value (e.g. FR inheriting EU), else by the anchor site.
- Fixed: the topology double-click handler had been nested inside `highlightNodeLinks()` (added on every hover); it is now bound once in `attachTopologyEvents()`.
- **Force basis:** the `force` option carries `basis` (positions of plot layout `Default`, else the first plot option) and `basisLabel`. `initTopology` seeds unpinned nodes from the basis (unless shuffling), and `forceX`/`forceY` target each node's basis position at strength 0.2 (0 at strength 0.1 for nodes without one). `#topoNote` says "starting from plot layout Default … (N of M nodes)".
- **Link spreading for fixed layouts** (`spreadLinks(links, nodes)`, run in `initTopology` when `mode.kind !== 'force'` and again on drag end): it groups links by unordered pair and works in each pair's canonical direction (sorted ids), with `l.offset` sign-flipped for reversed links.
  - Parallel spacing is clamp(0.8·len/(n−1), 6, 18).
  - Near-overlap pass (skipped above 3000 groups): pairs with |sin angle| < 0.1, midpoint within 14 of the other line and more than 20 of overlap along it are each biased away by 9 plus half of each fan.
  - Obstacle pass (skipped above 2e7 group×node checks): for other nodes with 0.06 < t < 0.94 along the link, closest first, if any fan member's curve (displacement 4t(1−t)·offset) comes within `TOPO_NODE_CLEAR` (24), the bias moves to the far side.
  - Offsets are clamped to ±0.7·len. Force mode keeps the fixed 18px parallel fan from `topoLinks()`.
- **Curvature slider** (`topoCurve`, default 1; `#topoCurve` range 0–3 step 0.1, `data-action="topo-curve"`, handled by the delegated `input` listener; `#topoCurveValue` shows `straight` or `N.N×`): `topoLinkPath()` multiplies the control offset by `topoCurve` (0 draws straight). The listener calls `topoState.redraw` (the simulation's `ticked`), so nodes don't move. The value persists across tabs and files.
  - At 0 (27 Nov), parallel circuits overlap, so they are dashed: links with `parallel > 1` get class `multi` (on both `.edge` and `.edge-half`), the SVG gets `straight` (set in `initTopology` and by the slider listener), and CSS applies `stroke-dasharray: 10 6`. Show Groups merged links have `parallel: 1` and stay solid. Hovering a dashed link shows `parallelEdgesTip()`: header oriented like the hovered circuit, count, down count, total capacity, then one row per circuit (interfaces, capacity, both directions, IGP), up to `TIP_MAX_CIRCUITS` (12) plus "+N more".
- **UtilizationColors** (`utilPalette(layout)`, `paletteColor()`, `paletteLabels()`): `buildPlan` loads `PlotLayoutOptions`. The row with `Property = UtilizationColors` for the layout and its `PlotLayouts.PlotLayoutType` is used, falling back to Design, then any.
  - Parsing: odd-length comma list of colour, threshold, colour, …; colours must match `HEX_COLOR`, thresholds must be finite and ascending, else the result is `null`. A band is chosen by counting thresholds ≤ utilisation.
  - Assignment: plot options get their own palette; geo and force share the basis layout's (else `Default`'s).
  - Rendering: links with a colour get class `u-pal` plus a `stroke` presentation attribute (CSS hover/hl rules still override it); no-data links keep `u-none`. The legend (`#topoLegend`) swatches use `data-color`, which `setHtml()` applies via `style.backgroundColor` after re-checking `HEX_COLOR`. `#topoNote` names the source. The sample plan's `Default` palette now colours its force layout.
- Assumption: plot `Y` grows downward (screen-style). If real plans render upside down, flip it in `plotLayoutPositions()`. `Shown` is not used yet. Halos stay at the site location when member nodes are dragged.
- **Directional colouring:** `topoDirectional` (default `true`; `#topoDirectional` checkbox with `data-action="topo-directional"`, which calls `render()` without clearing `topoState`, so positions and zoom are kept).
  - `initTopology` draws an `.edge-halves` layer under the links, with two `.edge-half` paths per link (`half-a` near `l.source` = `NodeA`, coloured by `c._uA`; `half-b` near the target, coloured by `c._uB`). They use the same band or palette logic (`bandOf`/`colorOf`) and width, plus `inactive` dashing, and have `pointer-events: none`.
  - `topoLinkControl()` was extracted from `topoLinkPath()`. `topoHalfPath(l, 'a'|'b')` splits the quadratic at t = ½ (de Casteljau), or a straight line at its midpoint; `ticked` updates both, so drag and the curvature slider work.
  - The full `.edge` path keeps its max-utilisation class/stroke, gets `split`, and is hidden with `stroke-opacity: 0`. It remains the tooltip/hover target and the cyan `hl` highlight (`.edge.hl` overrides to opacity 1). Under `node-hover`, halves fade to 0.12.
  - `groupedLinks()` adds `_uA`/`_uB` per group direction (the highest over circuits, swapping the sides of circuits defined in reverse). The merged tooltip adds "Highest EU→SG x% · SG→EU y%".
- **Site capacity tooltip** (27 Nov, `siteStats()`, `siteCapacityTip()`): hovering a site halo (`.site`, Show Groups off) or a grouped site node shows the circuits with exactly one end among the site's members (anchor-site members, so FR counts under EU), the down and internal counts, ingress capacity (the outside interfaces' `Capacity`, else the circuit's) and egress capacity (the inside interfaces'), each with traffic and utilisation when any traffic is known. Results are cached per `plan.derived` (rebuilt per traffic level) and site object.
- **Group size slider** (27 Nov):
  - Controls: `topoGroupScale`, default 1; `#topoGroupScale`, range 0–3 step 0.1 (0 = grouped, labelled "site view" by `groupScaleLabel`), `data-action="topo-group-scale"`, just left of Node size. Shown in 2D layouts with sites. Ring math uses `ringScale()` (`topoGroupScale || 1`), so the 3D views and grouped mode never collapse rings.
- **Node X/Y first** (3 Dec): `topoOwnXY`, `#topoOwnXY` (`data-action="topo-own-xy"`, change; clears `topoState`), shown when the layout has sites or it is on. `plotLayoutPositions` and `geoPositions` pass `ownFirst`, which turns off `siteRelative` (plot X/Y counts as main-canvas, so it enters the bounds) and, per site, keeps every member with its own location (`authored`, placement `own` with `ownFirst`) while the rest ring the centre at phase −π/2; outliers still apply. `#topoNote` adds a "Node X/Y first" sentence.
  - Behaviour: scales each ring member's offset from its site centre (so dragged members keep their relative place) and the ring disc of the halo (radius (s.r − 26)·group + 26·node); members at their own location don't move. `initTopology`'s `regroup(from)` rescales positions and `fx`/`fy`; positions carried from the previous view carry `topoState.groupScale` (also set by the 3D views), fresh layouts start from 1. The slider calls `topoState.regroup()`, which re-runs `spreadLinks`, `ticked` and `sized`. The value persists across tabs, layouts and files.
- **Site-first placement** (3 Dec): `anchoredPositions` resolves per site. Centre: site raw, else nearest located `ParentSite`, else mean of members' own (`centred`). Plot passes `siteRelative: true`: WAE stores a site member's X/Y in the site's own (expanded) frame, as seen in SESOne (site `and` at 17254,-29787; members at 121403,-14226 and 12.5,-12.5), so those members are excluded from the canvas bounds, always ringed, and their own X/Y only orders and rotates the ring around the members' own centroid. Geo (absolute): outliers (> `TOPO_OUTLIER_RINGS` × max(40, ringRadius) from the site) keep their own spot outside the halo with a `.site-tether`; a site is `authored` (members keep their own spot) when all have one and are ≥ `TOPO_MIN_SPACING` apart. Ring rotation `phase` is the circular mean of (own angle − slot angle). `hasLonLat` treats 0,0 as unset (SESOne has 193 nodes there). Sites carry `phase`, `authored` (names; `placeTopoNodes` swaps `pts` for live node objects), `outliers`, `centred`; options carry `placement` (per node `how`: own / ring / outlier / floating) shown by `placementText` in the node tooltip, and `outlying`. Force copies the basis layout's sites as `floating` rings with a `seed` (Show Groups target). Unplaced nodes start at their placed neighbours' mean (3 passes) and gravity drops to 0.02 when the layout has anchors.
- **Floating site rings** (2 Dec): `addFloatingSites(o)` runs on plot, geo and force options; its sites are `noLocation`. Nodes with a `Site`, not already in `siteOf` and without a position (`o.positions`, or `o.basis` for force), are grouped by their own `Site` into sites marked `floating` (`pts: []`, `r = ringRadius(n) + TOPO_HALO_PAD`); the option gains `ringed` and `floatingSites`. In `placeTopoNodes` (ungrouped), `siteRingForce` runs last each tick: it sets the site centre to the members' predicted mean (or from a dragged member's `fx`/`fy`) and sets each member's velocity so that, after d3's 0.6 decay, it lands exactly on its slot (radius scaled by `topoGroupScale`). The tick handler also calls `sized()` so halos follow. Fresh layouts are already at the current Group size, so `regroup(1, topoGroupScale)` skips floating members. With Show Groups, floating site nodes are unpinned. The note's site count excludes floating sites.
- **Node size slider** (from the parallel session):
  - Controls: `topoNodeScale`, default 1; `#topoNodeScale`, a range from 0.1 to 3 in steps of 0.1 (minimum lowered from 0.3 on 27 Nov) with `data-action="topo-node-scale"`, placed just left of Curvature; `#topoNodeScaleValue` shows the value.
  - Behaviour: it scales node circles, labels and Show Groups site nodes, and grows site halos and their labels to match. Nodes don't move. Fit uses the scaled halo size.
  - The value persists across tabs and layouts. Site members keep their ring spacing, so large sizes can overlap.
- **OpenFreeMap background** (parallel session; geographic layout only):
  - Checkbox: `topoMap`, off by default; `#topoMap` with `data-action="topo-map"`. Toggling clears `topoState`.
  - Projection: when the map is on, `geoPositions(W, H, map)` uses `mercator()` with one scale for both axes and no Y flip. Unticking restores the stretched longitude/latitude layout.
  - Map: `createBaseMap()` builds a non-interactive `maplibregl.Map`. Settings: `OFM_STYLE` is `https://tiles.openfreemap.org/styles/dark` (could be switched to Positron, Bright, Liberty or Fiord); 512-pixel tiles; `fadeDuration` 0; no attribution control.
  - Sync and errors: `syncBaseMap()` moves the map to follow the D3 zoom transform. `topoBaseMap` holds the map and `destroyBaseMap()` tears it down. `#topoMapError` shows a note when WebGL or the map data fails.
  - Attribution: `#topoAttrib` reads "OpenFreeMap © OpenMapTiles Data from OpenStreetMap".
  - Worker: `mapWorkerUrl()` turns the embedded worker into a `blob:` URL, plus a `data:` URL that MapLibre uses under `file://`.
  - This was first built with OpenStreetMap raster tiles, then replaced by OpenFreeMap vector tiles.
- **3D Flex-Algo view** (parallel session):
  - Toggle: `topoFlex3d`; `#topoFlex3d` with `data-action="topo-flex3d"`, shown only when the plan has `FlexAlgorithms`. Ticking it resets the rotation to `FA_START_YAW` 0 and `FA_START_TILT` 60° and clears the saved zoom.
  - Data: `buildPlan` adds `p.flexAlgos`, `p.nodeFlexAlgos`, `p.faExcludeSrlgs` and `p.faSrlgIfs`.
  - Model (`flexAlgoModel()`): links are judged per direction, using the interface the direction leaves from. A direction is usable when:
    - that interface's IGP process defines the algorithm;
    - both nodes are members of the algorithm in that process;
    - its affinities pass `ExcludeAll` (any listed bit excludes), `IncludeAny` and `IncludeAll`. Affinities come from `FlexAlgoAffinities`, falling back to `Affinities` when blank;
    - the interface is in no SRLG excluded for the algorithm.
  - Metric: `FA_METRIC` maps igp, te and delay to `IGPMetric`, `TEMetric` and `Delay`.
  - Panes: an algorithm defined in several IGP processes shares one pane. The Algo 0 baseline pane (`topoShowAlgo0`, default on, `data-action="topo-algo0"`) sits at the bottom with every node and link. Per-algorithm chips (`data-action="topo-algo-chip"`, `topoHiddenAlgos`) hide panes.
  - Rendering (`initFlexAlgo3D()`): 2.5D SVG starting from the current 2D positions, including dragged nodes. Panes are drawn bottom-up. Links are split per direction: solid when usable, dashed when pruned. Non-member nodes are ghosts, and dashed pillars join a node's copies.
  - Controls: drag rotates (`topoYaw`/`topoTilt`), Shift+drag pans, scroll zooms. Pane spacing is `topoPaneGap` (0.2–3, `data-action="topo-pane-gap"`).
  - Tooltips and hover: `faLinkTip()` gives each direction's status with the prune reason or the metric; `faNodeTip()` lists the node's algorithms and SIDs; `highlightFaNode()` highlights a node's copies across panes.
  - Limits and interactions: above `FA_BIG_SCENE` (1,500 nodes × panes), ghosts and pruned links are dropped. Show Groups, Directional and the map are hidden while 3D is on. Curvature stays in 3D Flex-Algo (27 Nov): `draw()` passes `offsets[k] * topoCurve` to `faCurve()`, and the slider redraws via `topoState.redraw`; At 0, usable halves of parallel circuits (`fa-half.fa-ok.multi`, counted per node pair over `model.circuits`) are dashed `10 6` in the pane colour, like 2D; pruned halves keep their thin grey `4 4` dashes. `initFlexAlgo3D` sets the SVG `straight` class. At 0, `faLinkTip()` lists every circuit of the pane between the two nodes (ends, status, both directions), up to 12. 3D L1/L3 still hides it.
  - Sample panes: Algo 128 (delay, 17/17 links), 129 (excl 10, 8/17, pruning R3–R4), 130 (excl 11, 8/17), 140 (te, any 0;2, 1/17) and 141 (3/17).
- **3D L1/L3 view** (14 Nov; example plan `us_wan_L1.txt`):
  - Toggle: `topoL1`; `#topoL1` with `data-action="topo-l1"`, shown when `L1Nodes` has rows. It is exclusive with `topoFlex3d`: the shared `change` case unticks the other and resets the rotation.
  - Pan vs rotate (both 3D views): `paneScene`'s `onPane(e)` ray-casts the press point, read with `d3.pointer` in scene coordinates, against every pane's projected outline. A press on a pane rotates; a press outside every pane, or with Shift, pans.
  - Shared code: `paneScene(svgEl, pts)` was extracted from `initFlexAlgo3D`. It provides the frame, `projector`, `addPane`/`drawPane`, `bounds` and `interact` (zoom plus rotate). `fanOffsets()` gives the parallel-link fans. The Flex-Algo DOM is unchanged.
  - Data: `buildPlan` adds `l1Waypoints`, `l1Circuits`, `l1CircuitPaths`, `l1PathHops`, `l1ActualHops` and `l3l1Links`.
  - Model (`l1Model()`): L3 circuits map to `L1Circuits` by an unordered port key. Routes come from actual hops, else the active path option's hops (`ActivePath`, else the first `Active` path option, else the lowest), else Dijkstra (`l1ShortestFrom`, binary heap, cached per source) on `Metric` over up links. Gaps between hops are filled by shortest path.
  - Positions: `anchoredPositions` now returns `place(raw)`. `l1AnchoredPositions` puts L1 nodes at their site's or own location (`ElementL1Node` rows in plot layouts, longitude/latitude in geo), ringing any that share a spot. Geo also returns `l1Waypoints`. `l1ScenePositions` falls back to the centroid of the attached L3 nodes, then to a force layout with the placed nodes pinned.
  - Rendering (`initL1View3D`): pane 0 holds `.l1-wire`, `.l1-link` and `.l1-node[data-l1]`; pillars are `.fa-pillar[data-name][data-l1]`; pane 1 holds `.l3-half`, `.l3-link` and `.l3-node`. `highlightL1()` lights routes and riders; the tooltips are `l1Tip()` and its helpers.
  - Tests: 7c (`makeL1Db`) and 7d (`us_wan_L1.txt`, skipped when missing).
- **Maximize** (26 Nov):
  - Control: `topoMax`, off by default; `#topoMaxBtn` (`data-action="topo-max"`, `aria-pressed`) sits right of Fit and reads "⛶ Maximize" or "⤡ Restore".
  - Behaviour: `setTopoMax()` toggles `body.topo-max` and the button's label in place, without calling `render()`, then calls `fitTopology()`. CSS makes `#view` a fixed full-window flex column (z-index 10) in which `.topo-wrap` flexes and the SVG fills it. `#topoNote` is hidden, and the header, tabs and filter are covered. MapLibre follows through its own `ResizeObserver`.
  - Exits: Esc (document `keydown`), selecting the button again, leaving the tab (`switchTab` clears `topoMax`) and `closePlan()`. `render()` re-applies the body class, so traffic-level and control re-renders keep the view maximised.
- **State:** `topoState = { nodes, edges, sim, zoom, transform, nodesByName }`. Positions and zoom persist across tab switches and traffic-level changes (which now only recolour). Re-layout reshuffles nodes randomly and re-settles; a new file resets everything. Tooltips (`showTip`) and the filter highlight (`highlightTopology`) are unchanged; `attachTopologyEvents` binds once per SVG.

## Security model (keep intact when editing)

- **CSP:**
  - Base: `default-src 'none'`, and `img-src 'none'`.
  - Scripts and style: allowed by SHA-256 hash only (sql.js, D3, MapLibre, app), plus `'wasm-unsafe-eval'`.
  - Network: `connect-src https://tiles.openfreemap.org blob:`. It was `'none'` until the OpenFreeMap feature; nothing is fetched unless the map box is ticked.
  - Workers: `worker-src blob: data:`, for MapLibre's embedded worker.
  - D3: its `innerHTML` (`selection.html`) and `new Function` (`d3-dsv`) are never called and would be blocked.
- **Trusted Types:**
  - The `plan-viewer` policy is for `setHtml()`.
  - A `default` policy accepts only the two worker URLs created by `mapWorkerUrl()` and rejects every other script URL and all HTML.
  - MapLibre's only `innerHTML` use (`Popup.setHTML`) is never reached, because the app creates no popups or controls.
- **HTML output:** build all HTML with the auto-escaping `` h`...` `` tagged template, and write it only via `setHtml()`. No inline handlers or `style=` attributes; use `data-action` plus the delegated listeners, and `data-w` for widths.
- **SQLite:** `PRAGMA query_only = ON; PRAGMA trusted_schema = OFF`; identifiers quoted with `ident()`.
- **Text plans:** parsed as data only, written with parameterised inserts into a new in-memory DB, then made read-only; identifiers quoted; size, table and column limits.
- **Zip reader:** extracts only `network.db` and `version.dat`. Checks entry count, bounds, declared vs. actual size, the encryption flag and CRC-32. File limit 1 GB, `network.db` limit 1 GB.
- **CSV export:** cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'`.

## Tests (240 checks)

- Sample plan: every tab renders; Interfaces shows IGP, TE, IGPv6, TEv6 in that order with IGPv6 values present; sorting, filtering, no network requests, no CSP violations, Trusted Types blocks other HTML sinks. The probe runs last because its blocked write raises an asynchronous CSP report.
- XSS fixture: hostile values, table names and column names render as text; CSV formula neutralised.
- Utilisation: 400G-max fixture checks every boundary and the `<1%` / exactly-1% placement, that bars sum to 100%, and drill-down open and clear. Range cases for 30G, 500G, 10G and 5G maximums.
- Demand flows: the sample resolves to 5 nodes and 12 flows, and hovering R1 shows 2 outgoing and 4 incoming flows. A fixture (`makeDemandDb`) checks resolution of node, locator, IPv4 loopback, case-insensitive IPv6 and unresolvable endpoints; per-pair aggregation; bundling through the `ParentSite` chain (Bezier segment count per flow); hover; the filter; a hostile endpoint name rendered as inert text; the slider limiting the chart to the top 2 demands and restoring all of them; and a 1,200-demand fixture (`makeManyDemandsDb`) capped at 1000.
- Topology (`makeTopologyDb`): three parallel A–B circuits (one defined B→A) draw as one straight line and two curves on opposite sides; colours cover all five bands; the 100G link is widest; hovering C turns its two circuits cyan (computed stroke), raises them, fades others and marks A and B as neighbours, and moving away clears it; hovering a link turns only that link cyan, raises it, fades the others and marks its two end nodes, and moving away clears it; drag moves a node; scroll zooms; layout and zoom survive a tab switch; no CSP violations.
- Plot layouts (`makePlotLayoutDb`): the menu lists `Default` first and selected, then `Alt`, then force; positions keep a 2:1 X:Y ratio with Y down, and interface rows are ignored; D (no X/Y) is still placed; the note says 3 of 4; a dragged pinned node stays put while the others stay pinned; Alt uses its own coordinates; force names Default as its basis, keeps its shape (B right of A, C below A) and is not pinned (links pull A and B closer).
- Sites (`makeSiteLayoutDb`): FR (no location) inherits EU; US has U1 (own X/Y and lat/long) and U2 (none). In the plot layout P1/P2 ring the EU halo, a lone S1 sits on SG, U1 sits at its own X/Y and U2 on US, the US halo encloses both, and the note says "6 of 7 nodes; 4 at their site's location across 3 sites"; in geo, SG is east and south of EU, nodes without a located site use their own lat/long, U1 keeps its own and U2 sits on US; force has no halos. Show Groups (in geo): nodes become `site:EU`, `site:SG`, `site:US`, X1, Q at the site locations; 3 links remain, and EU↔SG merges 2 circuits with the 95% one setting the colour; the tooltip reads "2 circuits · total capacity 5 Gbps · Highest utilisation 95.0%"; double-click filters Nodes to FR (2 / 7); the checkbox persists across a tab switch; unticking restores halos; force mode hides the checkbox. Puppeteer 25 double-click uses `{ count: 2 }`, not `clickCount`.
- Link spreading (`makeSpreadDb`, plot Default): A–B through M bows to ≥ 23 from M; six A–M circuits have distinct peaks ≥ 5 apart within 0.8·length; C–B/D–B midpoints are 10+ further apart than straight; after dragging M away, A–B is straight again. The merged-link tooltip test hovers the path midpoint (`getPointAtLength`) since links may now curve.
- Curvature: on the topology fixture, 2× turns the A–B fan's −36/0/36 into −72/0/72 with node positions unchanged, 0 is all straight with the six A–B halves dashed (`10px, 6px`) and single links not, and 1× restores it without dashes.
- UtilizationColors (`makePaletteDb`): Default (Design row; the Weathermap row is ignored) gives #111111/#222222/#444444/#555555 for 10/45/85/120% and no-data `u-none`, with legend labels and computed swatch colours; Alt gives #aa0000/#aa0000/#00aa00/#00aa00; malformed Bad falls back to `u-low…u-crit`; force uses Default's palette; the cyan hover still overrides.
- Directional: the topology fixture's ab-crit has 95% A→B and 20% B→A. Its A half is `u-crit` and its B half `u-low`, starting and ending at the node positions. The halves meet at the curve midpoint (`getPointAtLength`), also at 2× curvature. A B→A-defined circuit colours the half next to B. Full links have computed stroke-opacity 0, and the cyan hover has opacity 1 with other halves faded to 0.12. Unticking removes the halves without moving nodes. The merged EU↔SG link has halves `u-crit`/`u-none` and a per-direction tooltip, and the palette fixture's halves use `#555555`.
- Site capacity (site fixture): the EU halo shows 2 circuits leaving, 1 internal, ingress 5 Gbps and egress 5 Gbps with 3.9 Gbps (78.0%); SG shows ingress 6 Gbps with 3.9 Gbps (65.0%) and egress 6 Gbps; the grouped `site:EU` node shows the same EU figures.
- Group size (site fixture): the slider sits left of Node size; 2× doubles P1/P2's distance from EU and grows the halo to (r − 26)·2 + 26 while S1, Q and U1 stay put; kept across a tab switch; 1× restores; 2.5× works in geo; both sliders reach 0.1×; hidden with Show Groups on, and a fresh layout after unticking applies the current value.
- Node size: the slider sits left of Curvature; 2× doubles node circles without moving nodes; the value is shown, kept across tabs and restored at 1×.
- Maximize (site fixture): the button sits right of Fit; maximising grows the SVG to above 80% of the window height and nearly its full width, covers the tabs, flips the label and `aria-pressed`, and keeps node positions. Selecting it again restores the exact standard size, and so does Esc.
- OpenFreeMap: tests serve a stub style rather than the network. Nothing loads until the box is ticked, and then there is one style request, only to `tiles.openfreemap.org`. A red dot at EU's coordinates sits under the EU halo before and after zoom/pan (the zoom is centred on the EU halo so it stays on screen). The map is drawn under the network and the attribution is shown. Unticking restores the longitude/latitude layout. Trusted Types rejects script and worker URLs other than the embedded map worker.
- 3D Flex-Algo (flex-algo fixture plus the sample):
  - Basics: off by default; starts from the 2D plot, including a dragged node, unrotated and tilted 60°.
  - Panes: the baseline is at the bottom, then one pane per algorithm with member and link counts.
  - Prune reasons: exclude, include-any, include-all, SRLG, membership and IGP process, plus the te metric.
  - Rendering: node tooltip SIDs, ghosts and pillars.
  - Controls: 2D-only controls are hidden, Curvature stays; Pane spacing 2× works; re-ticking resets the rotation; hover highlights a node's copies; chips hide panes and the baseline; unticking restores 2D.
  - Sample: algo 129 prunes R3–R4.
  - Curvature (7b2, `makeFlexAlgoDb({ parallel: true })` adds `ab2`): the baseline's A–B fan bows 9 at 1×, 18 at 2× and 0 at straight, where its 4 usable baseline halves are dashed `10px, 6px`, single links stay solid, pruned halves stay `4px, 4px`, and 1× is solid again.
- 3D L1/L3: fixture 7c (`makeL1Db`) and `us_wan_L1.txt` (7d), which shows the panes "L1 · 12 nodes · 16 links · 16 carry L3 circuits" and "L3 · 33 nodes · 50 circuits · 17 over L1". Its chi–sea circuit has no direct L1 link and is routed chi → kcy → slc → sea.
- Rejected inputs: zip bomb, bad CRC, missing `network.db`, wrong extension, unknown content.
- Text plans: the `.txt` sample loads and reports `8.0.-1 (text)`. Every tab has the same row, node and link counts as the `.pln`, and the Nodes, Circuits, Interfaces, LSPs, Demands, SR, SRLGs and Utilisation views render identical text. The demand chart gives the same 5 nodes and 12 flows.
- Text plan fixture (CRLF, BOM, `#` comment): hostile values, a hostile table name and hostile column names stay inert; `<nodes>` merges into `<Nodes>`; a duplicate `Name` header becomes `Name_2`.
- Malformed text plans: rows outside a table, invalid UTF-8, and a `.txt` that does not start with a table are all rejected.

## Open items

- Trade-offs from the OpenFreeMap feature to keep in mind:
  - the page is about 3.2 MB, up from 1.3 MB;
  - it can reach `tiles.openfreemap.org` when the box is ticked;
  - it needs WebGL for the map;
  - it allows the embedded worker.
  The lighter OpenStreetMap raster version was replaced, not kept.
- Flex-Algo assumptions to confirm against WAE: `ExcludeAll` means any listed bit excludes (RFC 9350), and `FlexAlgoAffinities` takes priority over `Affinities`.
- Decide whether the sources should go back into the repo (currently they are only here).
- A `<meta>` CSP cannot set `frame-ancestors`; if hosted, add `frame-ancestors 'none'` and `X-Content-Type-Options: nosniff` as HTTP headers.
