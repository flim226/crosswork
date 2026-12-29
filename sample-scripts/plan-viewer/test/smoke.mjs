// Headless smoke + security test for the built plan-viewer.html.
// Usage: PLAN_FILE=/path/to/plan.pln CHROME_PATH=/path/to/chrome npm test
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync, inflateSync } from 'node:zlib';
import initSqlJs from 'sql.js';
import puppeteer from 'puppeteer-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const viewerUrl = pathToFileURL(join(root, 'plan-viewer.html')).href;
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SAMPLE_NAME = '172.20.163.4.20261112-124420+0800.pln';
const samplePlan = process.env.PLAN_FILE
  || [join(root, SAMPLE_NAME), resolve(root, '..', SAMPLE_NAME)].find(p => existsSync(p))
  || join(root, SAMPLE_NAME);
const sampleText = process.env.PLAN_TEXT_FILE || samplePlan.replace(/\.pln$/i, '.txt');
const work = mkdtempSync(join(tmpdir(), 'plan-viewer-test-'));

let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!ok) failures++;
};

/* ---------- Fixtures ---------- */

const XSS = '<img src=x onerror="window.__xss=1">';

async function makeXssDb() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run(`CREATE TABLE Nodes (Name TEXT, Site TEXT, Active BOOLEAN, IPAddress TEXT, Tags TEXT_LIST)`);
  d.run(`INSERT INTO Nodes VALUES (?, ?, 'T', '=HYPERLINK("http://evil")', ?)`, [`R1${XSS}`, `"><svg onload="window.__xss=1">`, `${XSS};b`]);
  d.run(`INSERT INTO Nodes VALUES ('R2', 'x', 'T', '1.1.1.2', '')`);
  d.run(`CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT, Capacity REAL)`);
  d.run(`INSERT INTO Circuits VALUES (?, ?, 'Gi0', 'R2', ?, 1000)`, [XSS, `R1${XSS}`, XSS]);
  const evil = '"evil""]; DROP TABLE Nodes; --"';
  d.run(`CREATE TABLE ${evil} ("<svg onload=window.__xss=1>" TEXT, "x"" onmouseover=""window.__xss=1" TEXT)`);
  // eslint-disable-next-line no-script-url -- hostile fixture value; must render as inert text.
  d.run(`INSERT INTO ${evil} VALUES (?, ?)`, [XSS, 'javascript:window.__xss=1']);
  const p = join(work, 'xss.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Interfaces-only plan: each entry is [capacityMbps | null, trafficMbps | null].
async function makeCapacityDb(name, interfaces) {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Interfaces (Node TEXT, Interface TEXT, Capacity REAL)');
  d.run('CREATE TABLE InterfaceTraffic (Node TEXT, Interface TEXT, TrafficLevel TEXT, Queue TEXT, TraffMeas REAL)');
  interfaces.forEach(([cap, traffic], i) => {
    d.run('INSERT INTO Interfaces VALUES (?, ?, ?)', ['R1', `if${i}-${cap}`, cap]);
    if (traffic !== null) d.run("INSERT INTO InterfaceTraffic VALUES (?, ?, 'Default', NULL, ?)", ['R1', `if${i}-${cap}`, traffic]);
  });
  const p = join(work, name);
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Demands across a nested site hierarchy, with node, locator, loopback, unresolvable and hostile endpoints.
async function makeDemandDb() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Sites (Name TEXT, ParentSite TEXT)');
  d.run("INSERT INTO Sites VALUES ('APAC', NULL), ('SG', 'APAC'), ('HK', 'APAC'), ('EU', NULL)");
  d.run('CREATE TABLE Nodes (Name TEXT, Site TEXT, IPAddress TEXT, IPV6Address TEXT)');
  d.run("INSERT INTO Nodes VALUES ('A1', 'SG', '10.0.0.1', NULL), ('A2', 'HK', '10.0.0.2', NULL), ('B1', 'EU', '10.0.0.3', '2001:db8::b1')");
  d.run('CREATE TABLE SRv6NodeSIDs (Node TEXT, SID TEXT, SRAlgorithm INTEGER)');
  d.run("INSERT INTO SRv6NodeSIDs VALUES ('A2', 'fcbb:bb00:2::/48', 0)");
  d.run('CREATE TABLE Demands (Name TEXT, Source TEXT, Destination TEXT, ServiceClass TEXT)');
  d.run('CREATE TABLE DemandTraffic (Name TEXT, Source TEXT, Destination TEXT, ServiceClass TEXT, TrafficLevel TEXT, Traffic REAL)');
  const demands = [
    ['d1', 'A1', 'A2', 100],
    ['d2', 'A1', 'ipv6pfx{fcbb:bb00:2::/48}', 50],
    ['d3', 'A2', 'ipv4pfx{10.0.0.1/32}', 200],
    ['d4', 'A2', 'ipv6pfx{2001:DB8::B1/128}', 10],
    ['d5', 'B1', 'ipv4pfx{192.0.2.0/24}', 5],
    ['d6', XSS, 'A1', 1],
  ];
  for (const [name, src, dst, traffic] of demands) {
    d.run("INSERT INTO Demands VALUES (?, ?, ?, 'Default')", [name, src, dst]);
    d.run("INSERT INTO DemandTraffic VALUES (?, ?, ?, 'Default', 'Default', ?)", [name, src, dst, traffic]);
  }
  const p = join(work, 'demands.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// More demands than the chart's 1000-demand cap, each with distinct traffic.
async function makeManyDemandsDb(count) {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Nodes (Name TEXT)');
  d.run("INSERT INTO Nodes VALUES ('A1'), ('A2')");
  d.run('CREATE TABLE Demands (Name TEXT, Source TEXT, Destination TEXT, ServiceClass TEXT)');
  d.run('CREATE TABLE DemandTraffic (Name TEXT, Source TEXT, Destination TEXT, ServiceClass TEXT, TrafficLevel TEXT, Traffic REAL)');
  for (let i = 0; i < count; i++) {
    d.run("INSERT INTO Demands VALUES (?, 'A1', 'A2', 'Default')", [`d${i}`]);
    d.run("INSERT INTO DemandTraffic VALUES (?, 'A1', 'A2', 'Default', 'Default', ?)", [`d${i}`, i + 1]);
  }
  const p = join(work, 'many-demands.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Three parallel A–B circuits (the first defined B→A) plus A–C and B–C, one per utilisation band.
async function makeTopologyDb() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Nodes (Name TEXT)');
  d.run("INSERT INTO Nodes VALUES ('A'), ('B'), ('C')");
  d.run('CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT, Capacity REAL)');
  d.run('CREATE TABLE InterfaceTraffic (Node TEXT, Interface TEXT, TrafficLevel TEXT, Queue TEXT, TraffMeas REAL)');
  const circuits = [
    ['ab-mid', 'B', 'b1', 'A', 'a1', 10000, 5000],
    ['ab-low', 'A', 'a2', 'B', 'b2', 10000, 1000],
    ['ab-crit', 'A', 'a3', 'B', 'b3', 10000, 9500],
    ['ac-none', 'A', 'a4', 'C', 'c1', 100000, null],
    ['bc-high', 'B', 'b4', 'C', 'c2', 10000, 8000],
  ];
  for (const [name, na, ia, nb, ib, cap, traffic] of circuits) {
    d.run('INSERT INTO Circuits VALUES (?, ?, ?, ?, ?, ?)', [name, na, ia, nb, ib, cap]);
    if (traffic !== null) d.run("INSERT INTO InterfaceTraffic VALUES (?, ?, 'Default', NULL, ?)", [na, ia, traffic]);
  }
  // ab-crit is 95% A→B but only 20% B→A.
  d.run("INSERT INTO InterfaceTraffic VALUES ('B', 'b3', 'Default', NULL, 2000)");
  const p = join(work, 'topology.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Two plot layouts: Default places A, B, C (D has no coordinates); Alt stacks A above B.
async function makePlotLayoutDb() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Nodes (Name TEXT)');
  d.run("INSERT INTO Nodes VALUES ('A'), ('B'), ('C'), ('D')");
  d.run('CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT, Capacity REAL)');
  d.run("INSERT INTO Circuits VALUES ('ab', 'A', 'a1', 'B', 'b1', 10000), ('bc', 'B', 'b2', 'C', 'c1', 10000), ('cd', 'C', 'c2', 'D', 'd1', 10000)");
  d.run('CREATE TABLE PlotLayouts (Name TEXT, PlotLayoutType TEXT)');
  d.run("INSERT INTO PlotLayouts VALUES ('Alt', 'Design'), ('Default', 'Design')");
  d.run('CREATE TABLE PlotLayoutElements (PlotLayoutName TEXT, ElementSite TEXT, ElementNode TEXT, ElementInterface TEXT, ElementL1Node TEXT, X REAL, Y REAL, Shown BOOLEAN)');
  d.run(`INSERT INTO PlotLayoutElements VALUES
    ('Default', NULL, 'A', NULL, NULL, 100, 100, 'T'),
    ('Default', NULL, 'B', NULL, NULL, 500, 100, 'T'),
    ('Default', NULL, 'C', NULL, NULL, 100, 300, 'T'),
    ('Default', NULL, 'A', 'a1', NULL, 9999, 9999, 'T'),
    ('Alt', NULL, 'A', NULL, NULL, 0, 0, 'T'),
    ('Alt', NULL, 'B', NULL, NULL, 0, 50, 'T')`);
  const p = join(work, 'plot-layout.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Sites: EU has coordinates, FR (child of EU) has none, SG has coordinates, XX has none. Q has no site.
// US has coordinates; its U1 has its own, U2 has none.
async function makeSiteLayoutDb() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Sites (Name TEXT, ParentSite TEXT, Longitude REAL, Latitude REAL)');
  d.run("INSERT INTO Sites VALUES ('EU', NULL, 2, 48), ('FR', 'EU', NULL, NULL), ('SG', NULL, 103.8, 1.3), ('XX', NULL, NULL, NULL), ('US', NULL, -100, 40)");
  d.run('CREATE TABLE Nodes (Name TEXT, Site TEXT, Longitude REAL, Latitude REAL)');
  d.run("INSERT INTO Nodes VALUES ('P1', 'FR', NULL, NULL), ('P2', 'FR', NULL, NULL), ('S1', 'SG', NULL, NULL), ('X1', 'XX', 50, 20), ('Q', NULL, -70, 40), ('U1', 'US', -80, 30), ('U2', 'US', NULL, NULL)");
  d.run('CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT, Capacity REAL)');
  d.run("INSERT INTO Circuits VALUES ('1', 'P1', 'a', 'P2', 'b', 1000), ('2', 'P2', 'c', 'S1', 'd', 1000), ('3', 'S1', 'e', 'X1', 'f', 1000), ('4', 'X1', 'g', 'Q', 'h', 1000), ('5', 'P1', 'i', 'S1', 'j', 4000)");
  d.run('CREATE TABLE InterfaceTraffic (Node TEXT, Interface TEXT, TrafficLevel TEXT, Queue TEXT, TraffMeas REAL)');
  d.run("INSERT INTO InterfaceTraffic VALUES ('P2', 'c', 'Default', NULL, 100), ('P1', 'i', 'Default', NULL, 3800)");
  d.run('CREATE TABLE PlotLayoutElements (PlotLayoutName TEXT, ElementSite TEXT, ElementNode TEXT, ElementInterface TEXT, ElementL1Node TEXT, X REAL, Y REAL)');
  d.run(`INSERT INTO PlotLayoutElements VALUES
    ('Default', 'EU', NULL, NULL, NULL, 100, 100),
    ('Default', 'SG', NULL, NULL, NULL, 400, 300),
    ('Default', 'US', NULL, NULL, NULL, 100, 300),
    ('Default', NULL, 'Q', NULL, NULL, 250, 0),
    ('Default', NULL, 'U1', NULL, NULL, 300, 50)`);
  const p = join(work, 'sites.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Flex-Algo: 128 excludes affinity 5, 129 needs any of 1;2, 130 needs all of 1;2, 131 excludes SRLG "red".
// A, B, C take part in every algorithm, D only in 128. A–D runs in IGP process 2, which defines no algorithm.
// With `parallel`, a second A–B circuit (ab2) is added.
async function makeFlexAlgoDb({ parallel = false } = {}) {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Nodes (Name TEXT)');
  d.run("INSERT INTO Nodes VALUES ('A'), ('B'), ('C'), ('D')");
  d.run('CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT, Capacity REAL)');
  d.run("INSERT INTO Circuits VALUES ('ab', 'A', 'x', 'B', 'x', 1000), ('bc', 'B', 'y', 'C', 'y', 1000), ('cd', 'C', 'z', 'D', 'z', 1000), ('ad', 'A', 'w', 'D', 'w', 1000)");
  if (parallel) d.run("INSERT INTO Circuits VALUES ('ab2', 'A', 'v', 'B', 'v', 1000)");
  d.run('CREATE TABLE Interfaces (Node TEXT, Interface TEXT, IGPProcessID TEXT, IGPMetric REAL, TEMetric REAL, Delay REAL, Affinities TEXT, FlexAlgoAffinities TEXT, Capacity REAL)');
  d.run(`INSERT INTO Interfaces VALUES
    ('A', 'x', '1', 10, 20, 3, NULL, '5', 1000), ('B', 'x', '1', 11, 21, 4, NULL, '1;2', 1000),
    ('B', 'y', '1', 10, 20, 3, NULL, '1', 1000), ('C', 'y', '1', 10, 20, 3, NULL, '1', 1000),
    ('C', 'z', '1', 10, 20, 3, NULL, NULL, 1000), ('D', 'z', '1', 10, 20, 3, NULL, NULL, 1000),
    ('A', 'w', '2', 10, 20, 3, NULL, NULL, 1000), ('D', 'w', '2', 10, 20, 3, NULL, NULL, 1000)`);
  d.run('CREATE TABLE FlexAlgorithms (SRAlgorithm INTEGER, IGPProcessID TEXT, MetricType TEXT, IncludeAll TEXT, IncludeAny TEXT, ExcludeAll TEXT)');
  d.run(`INSERT INTO FlexAlgorithms VALUES (128, '1', 'igp', NULL, NULL, '5'), (129, '1', 'te', NULL, '1;2', NULL),
    (130, '1', 'delay', '1;2', NULL, NULL), (131, '1', 'igp', NULL, NULL, NULL)`);
  d.run('CREATE TABLE NodeFlexAlgorithms (Node TEXT, FlexAlgo INTEGER, IGPProcessID TEXT)');
  for (const n of ['A', 'B', 'C']) for (const a of [128, 129, 130, 131]) d.run('INSERT INTO NodeFlexAlgorithms VALUES (?, ?, ?)', [n, a, '1']);
  d.run("INSERT INTO NodeFlexAlgorithms VALUES ('D', 128, '1')");
  d.run('CREATE TABLE NodeSIDs (Node TEXT, SID INTEGER, Type TEXT, SRAlgorithm INTEGER, IPV6 TEXT)');
  d.run("INSERT INTO NodeSIDs VALUES ('A', 16001, 'Regular', 0, 'F'), ('A', 17001, 'FLEX-ALGO', 128, 'F')");
  d.run('CREATE TABLE FlexAlgoSRLGInterfaces (SRLG TEXT, Node TEXT, Interface TEXT)');
  d.run("INSERT INTO FlexAlgoSRLGInterfaces VALUES ('red', 'C', 'y')");
  d.run('CREATE TABLE FlexAlgoExcludeSRLGs (SRAlgorithm INTEGER, IGPProcessID TEXT, FlexAlgoSRLG TEXT)');
  d.run("INSERT INTO FlexAlgoExcludeSRLGs VALUES (131, '1', 'red')");
  d.run('CREATE TABLE PlotLayoutElements (PlotLayoutName TEXT, ElementSite TEXT, ElementNode TEXT, ElementInterface TEXT, ElementL1Node TEXT, X REAL, Y REAL)');
  d.run(`INSERT INTO PlotLayoutElements VALUES ('Default', NULL, 'A', NULL, NULL, 0, 0), ('Default', NULL, 'B', NULL, NULL, 200, 0),
    ('Default', NULL, 'C', NULL, NULL, 200, 150), ('Default', NULL, 'D', NULL, NULL, 0, 150)`);
  const p = join(work, parallel ? 'flexalgo-parallel.db' : 'flexalgo.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// L1 under L3. ac1 rides L1 circuit c1 (no hops: lowest metric la–lb–lc), ac2 rides c2 (hop ax, then lx–lc),
// ad rides c3 (actual hop ad, which overrides its configured hop ab), ab is L3 only and bd names a missing L1 circuit.
// lx has no site or location and no L3 node; cd is down. One Flex-Algo makes both 3D views available.
async function makeL1Db() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Sites (Name TEXT, Longitude REAL, Latitude REAL)');
  d.run("INSERT INTO Sites VALUES ('SA', 0, 10), ('SB', 10, 10), ('SC', 10, 0), ('SD', 0, 0)");
  d.run('CREATE TABLE Nodes (Name TEXT, Site TEXT)');
  d.run("INSERT INTO Nodes VALUES ('A', 'SA'), ('B', 'SB'), ('C', 'SC'), ('D', 'SD')");
  d.run('CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT, Capacity REAL, L1CircuitNodeA TEXT, L1CircuitPortA TEXT, L1CircuitNodeB TEXT, L1CircuitPortB TEXT)');
  d.run(`INSERT INTO Circuits VALUES ('ac1', 'A', 'x1', 'C', 'x1', 1000, 'la', 'p1', 'lc', 'p1'), ('ac2', 'A', 'x2', 'C', 'x2', 1000, 'lc', 'p2', 'la', 'p2'),
    ('ad', 'A', 'x3', 'D', 'x3', 1000, 'la', 'p3', 'ld', 'p3'), ('ab', 'A', 'x4', 'B', 'x4', 1000, NULL, NULL, NULL, NULL),
    ('bd', 'B', 'x5', 'D', 'x5', 1000, 'lb', 'p9', 'ld', 'p9')`);
  d.run('CREATE TABLE L1Nodes (Name TEXT, Site TEXT)');
  d.run("INSERT INTO L1Nodes VALUES ('la', 'SA'), ('lb', 'SB'), ('lc', 'SC'), ('ld', 'SD'), ('lx', NULL)");
  d.run('CREATE TABLE L1Links (Name TEXT, L1NodeA TEXT, L1NodeB TEXT, Metric REAL, Delay REAL, Active TEXT)');
  d.run(`INSERT INTO L1Links VALUES ('ab', 'la', 'lb', 1, 1, 'T'), ('bc', 'lb', 'lc', 1, 1, 'T'), ('ax', 'la', 'lx', 2, 1, 'T'),
    ('xc', 'lx', 'lc', 2, 1, 'T'), ('cd', 'lc', 'ld', 5, 1, 'F'), ('ad', 'la', 'ld', 20, 1, 'T')`);
  d.run('CREATE TABLE L1LinkWaypoints (L1NodeA TEXT, L1NodeB TEXT, L1LinkName TEXT, "Order" INTEGER, Longitude REAL, Latitude REAL)');
  d.run("INSERT INTO L1LinkWaypoints VALUES ('la', 'ld', 'ad', 1, -3, 5)");
  d.run('CREATE TABLE L1Circuits (Name TEXT, L1NodeA TEXT, L1PortA TEXT, L1NodeB TEXT, L1PortB TEXT)');
  d.run("INSERT INTO L1Circuits VALUES ('c1', 'la', 'p1', 'lc', 'p1'), ('c2', 'la', 'p2', 'lc', 'p2'), ('c3', 'la', 'p3', 'ld', 'p3')");
  d.run('CREATE TABLE L1CircuitPathHops (L1Circuit TEXT, L1NodeA TEXT, L1PortA TEXT, L1NodeB TEXT, L1PortB TEXT, PathOption INTEGER, Type TEXT, Step INTEGER, HopL1NodeA TEXT, HopL1NodeB TEXT, HopL1Link TEXT)');
  d.run(`INSERT INTO L1CircuitPathHops VALUES ('c2', 'la', 'p2', 'lc', 'p2', 1, 'Loose', 1, 'la', 'lx', 'ax'),
    ('c3', 'la', 'p3', 'ld', 'p3', 1, 'Strict', 1, 'la', 'lb', 'ab')`);
  d.run('CREATE TABLE ActualL1CircuitPathHops (L1Circuit TEXT, L1NodeA TEXT, L1PortA TEXT, L1NodeB TEXT, L1PortB TEXT, PathOption INTEGER, Step INTEGER, HopL1NodeA TEXT, HopL1NodeB TEXT, HopL1Link TEXT)');
  d.run("INSERT INTO ActualL1CircuitPathHops VALUES ('c3', 'la', 'p3', 'ld', 'p3', 1, 1, 'la', 'ld', 'ad')");
  d.run('CREATE TABLE L3L1Links (Node TEXT, L1Node TEXT)');
  d.run("INSERT INTO L3L1Links VALUES ('A', 'la'), ('B', 'lb'), ('C', 'lc'), ('D', 'ld')");
  d.run('CREATE TABLE FlexAlgorithms (SRAlgorithm INTEGER, IGPProcessID TEXT, MetricType TEXT)');
  d.run("INSERT INTO FlexAlgorithms VALUES (128, NULL, 'igp')");
  const p = join(work, 'l1.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Sites with no location anywhere: A1–A3 in S1 and B2 in S2 have no X/Y, B1 and C do.
async function makeFloatingSiteDb() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Sites (Name TEXT)');
  d.run("INSERT INTO Sites VALUES ('S1'), ('S2')");
  d.run('CREATE TABLE Nodes (Name TEXT, Site TEXT)');
  d.run("INSERT INTO Nodes VALUES ('A1', 'S1'), ('A2', 'S1'), ('A3', 'S1'), ('B1', 'S2'), ('B2', 'S2'), ('C', NULL)");
  d.run('CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT)');
  d.run("INSERT INTO Circuits VALUES ('1', 'A1', 'a', 'C', 'a'), ('2', 'A2', 'b', 'B1', 'b'), ('3', 'B2', 'c', 'C', 'c'), ('4', 'A3', 'd', 'A1', 'd')");
  d.run('CREATE TABLE PlotLayoutElements (PlotLayoutName TEXT, ElementSite TEXT, ElementNode TEXT, ElementInterface TEXT, ElementL1Node TEXT, X REAL, Y REAL)');
  d.run("INSERT INTO PlotLayoutElements VALUES ('Default', NULL, 'C', NULL, NULL, 0, 0), ('Default', NULL, 'B1', NULL, NULL, 400, 200)");
  const p = join(work, 'floating-sites.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Geographic outlier: A2 is far from its site SA; Z's 0, 0 is a placeholder, so it rings SB with B1.
async function makeGeoOutlierDb() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Sites (Name TEXT, Longitude REAL, Latitude REAL)');
  d.run("INSERT INTO Sites VALUES ('SA', 0, 50), ('SB', 10, 40), ('SC', 50, 0)");
  d.run('CREATE TABLE Nodes (Name TEXT, Site TEXT, Longitude REAL, Latitude REAL)');
  d.run("INSERT INTO Nodes VALUES ('A1', 'SA', NULL, NULL), ('A2', 'SA', 120, -30), ('B1', 'SB', NULL, NULL), ('Z', 'SB', 0, 0), ('C1', 'SC', -120, 60)");
  d.run('CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT)');
  d.run("INSERT INTO Circuits VALUES ('1', 'A1', 'a', 'B1', 'a'), ('2', 'A2', 'b', 'Z', 'b')");
  const p = join(work, 'geo-outlier.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Geographic data for some nodes only: A by its site, B by its own lat/long, N has neither.
async function makePartialGeoDb() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Sites (Name TEXT, Longitude REAL, Latitude REAL)');
  d.run("INSERT INTO Sites VALUES ('SA', 0, 50), ('SX', NULL, NULL)");
  d.run('CREATE TABLE Nodes (Name TEXT, Site TEXT, Longitude REAL, Latitude REAL)');
  d.run("INSERT INTO Nodes VALUES ('A', 'SA', NULL, NULL), ('B', NULL, 10, 40), ('N', 'SX', NULL, NULL)");
  d.run('CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT)');
  d.run("INSERT INTO Circuits VALUES ('an', 'A', 'x', 'N', 'x'), ('bn', 'B', 'y', 'N', 'y')");
  const p = join(work, 'partial-geo.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Plot layout where A–B runs through M, A–M has six parallel circuits, and C–B / D–B nearly coincide.
async function makeSpreadDb() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Nodes (Name TEXT)');
  d.run("INSERT INTO Nodes VALUES ('A'), ('M'), ('B'), ('C'), ('D')");
  d.run('CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT, Capacity REAL)');
  d.run("INSERT INTO Circuits VALUES ('ab', 'A', 'x', 'B', 'x', 1000), ('cb', 'C', 'x', 'B', 'y', 1000), ('db', 'D', 'x', 'B', 'z', 1000)");
  for (let i = 0; i < 6; i++) d.run('INSERT INTO Circuits VALUES (?, ?, ?, ?, ?, 1000)', [`am${i}`, 'A', `a${i}`, 'M', `m${i}`]);
  d.run('CREATE TABLE PlotLayoutElements (PlotLayoutName TEXT, ElementSite TEXT, ElementNode TEXT, ElementInterface TEXT, ElementL1Node TEXT, X REAL, Y REAL)');
  d.run(`INSERT INTO PlotLayoutElements VALUES
    ('Default', NULL, 'A', NULL, NULL, 0, 0), ('Default', NULL, 'M', NULL, NULL, 100, 0), ('Default', NULL, 'B', NULL, NULL, 200, 0),
    ('Default', NULL, 'C', NULL, NULL, 0, 150), ('Default', NULL, 'D', NULL, NULL, 12, 150)`);
  const p = join(work, 'spread.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Three plot layouts with different UtilizationColors (Bad is malformed); circuits at 10/45/85/120% and one without data.
async function makePaletteDb() {
  const SQL = await initSqlJs();
  const d = new SQL.Database();
  d.run('CREATE TABLE Nodes (Name TEXT)');
  d.run("INSERT INTO Nodes VALUES ('A'), ('B'), ('C'), ('D')");
  d.run('CREATE TABLE Circuits (Name TEXT, NodeA TEXT, InterfaceA TEXT, NodeB TEXT, InterfaceB TEXT, Capacity REAL)');
  d.run('CREATE TABLE InterfaceTraffic (Node TEXT, Interface TEXT, TrafficLevel TEXT, Queue TEXT, TraffMeas REAL)');
  for (const [name, a, b, traffic] of [['ab', 'A', 'B', 100], ['bc', 'B', 'C', 450], ['cd', 'C', 'D', 850], ['da', 'D', 'A', 1200], ['ac', 'A', 'C', null]]) {
    d.run('INSERT INTO Circuits VALUES (?, ?, ?, ?, ?, 1000)', [name, a, `${name}-a`, b, `${name}-b`]);
    if (traffic !== null) d.run("INSERT INTO InterfaceTraffic VALUES (?, ?, 'Default', NULL, ?)", [a, `${name}-a`, traffic]);
  }
  d.run('CREATE TABLE PlotLayouts (Name TEXT, PlotLayoutType TEXT)');
  d.run("INSERT INTO PlotLayouts VALUES ('Default', 'Design'), ('Alt', 'Design'), ('Bad', 'Design')");
  d.run('CREATE TABLE PlotLayoutOptions (PlotLayoutName TEXT, PlotLayoutType TEXT, Property TEXT, Value TEXT)');
  d.run(`INSERT INTO PlotLayoutOptions VALUES
    ('Default', 'Weathermap', 'UtilizationColors', '#999999'),
    ('Default', 'Design', 'UtilizationColors', '#111111,30,#222222,50,#333333,80,#444444,100,#555555'),
    ('Default', 'Design', 'CircuitWidthMinimum', '3'),
    ('Alt', 'Design', 'UtilizationColors', '#aa0000,60,#00aa00'),
    ('Bad', 'Design', 'UtilizationColors', 'red;x,10,#000000')`);
  d.run('CREATE TABLE PlotLayoutElements (PlotLayoutName TEXT, ElementSite TEXT, ElementNode TEXT, ElementInterface TEXT, ElementL1Node TEXT, X REAL, Y REAL)');
  for (const layout of ['Default', 'Alt', 'Bad']) {
    for (const [n, x, y] of [['A', 0, 0], ['B', 100, 0], ['C', 100, 100], ['D', 0, 100]]) d.run('INSERT INTO PlotLayoutElements VALUES (?, NULL, ?, NULL, NULL, ?, ?)', [layout, n, x, y]);
  }
  const p = join(work, 'palette.db');
  writeFileSync(p, d.export());
  d.close();
  return p;
}

// Per circuit (DOM order = Circuits order): explicit stroke colour, or the u-* class; plus legend swatches.
async function readPalette(page) {
  return page.evaluate(() => ({
    edges: [...document.querySelectorAll('#topo .edge')].map(e => e.getAttribute('stroke') || [...e.classList].find(c => c.startsWith('u-'))),
    legend: [...document.querySelectorAll('#topoLegend span')].map(s => [s.textContent.trim(), getComputedStyle(s.querySelector('i')).backgroundColor]),
  }));
}

// Each link as its endpoint names and 41 sampled points, in graph coordinates.
async function readCurves(page) {
  return page.evaluate(() => {
    const nodes = [...document.querySelectorAll('#topo .node')].map(g => {
      const m = g.getAttribute('transform').match(/translate\(([-\d.e]+),([-\d.e]+)\)/);
      return { name: g.dataset.name, x: Number(m[1]), y: Number(m[2]) };
    });
    const nearest = (x, y) => nodes.reduce((b, n) => (Math.hypot(n.x - x, n.y - y) < Math.hypot(b.x - x, b.y - y) ? n : b)).name;
    return {
      nodes: Object.fromEntries(nodes.map(n => [n.name, [n.x, n.y]])),
      links: [...document.querySelectorAll('#topo .edge')].map(e => {
        const len = e.getTotalLength();
        const pts = Array.from({ length: 41 }, (_, i) => { const p = e.getPointAtLength((len * i) / 40); return [p.x, p.y]; });
        return { ends: [nearest(...pts[0]), nearest(...pts[40])].sort().join('-'), pts };
      }),
    };
  });
}

const siteHalos = page => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#topo .site')].map(g => {
  const m = g.getAttribute('transform').match(/translate\(([-\d.e]+),([-\d.e]+)\)/);
  return [g.querySelector('text').textContent, { x: Number(m[1]), y: Number(m[2]), r: Number(g.querySelector('circle').getAttribute('r')) }];
})));

const nodePositions = page => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#topo .node')].map(g => {
  const m = g.getAttribute('transform').match(/translate\(([-\d.e]+),([-\d.e]+)\)/);
  return [g.dataset.name, [Number(m[1]), Number(m[2])]];
})));

// Directional halves of circuit i: band, end points, and the full link's midpoint.
async function readHalves(page, i) {
  return page.evaluate(idx => {
    const ends = d => { const n = d.match(/[-\d.e]+/g).map(Number); return [[n[0], n[1]], [n[n.length - 2], n[n.length - 1]]]; };
    const band = e => e.getAttribute('stroke') || [...e.classList].find(c => c.startsWith('u-'));
    const a = document.querySelector(`#topo .edge-half.half-a[data-i="${idx}"]`);
    const b = document.querySelector(`#topo .edge-half.half-b[data-i="${idx}"]`);
    const full = document.querySelectorAll('#topo .edge')[idx];
    if (!a || !b || !full) return null;
    const m = full.getPointAtLength(full.getTotalLength() / 2);
    return { a: band(a), b: band(b), aEnds: ends(a.getAttribute('d')), bEnds: ends(b.getAttribute('d')), fullEnds: ends(full.getAttribute('d')), mid: [m.x, m.y] };
  }, i);
}

// Signed distance of each A–B link's curve control point from the A→B line (0 for straight links).
async function readTopology(page) {
  return page.evaluate(() => {
    const pos = Object.fromEntries([...document.querySelectorAll('#topo .node')].map(g => {
      const m = g.getAttribute('transform').match(/translate\(([-\d.e]+),([-\d.e]+)\)/);
      return [g.dataset.name, [Number(m[1]), Number(m[2])]];
    }));
    const [ax, ay] = pos.A;
    const [bx, by] = pos.B;
    const len = Math.hypot(bx - ax, by - ay);
    const edges = [...document.querySelectorAll('#topo .edge')].map(e => {
      const d = e.getAttribute('d');
      const nums = d.match(/[-\d.e]+/g).map(Number);
      const q = d.includes('Q') ? [nums[2], nums[3]] : null;
      const ends = [[nums[0], nums[1]], [nums[nums.length - 2], nums[nums.length - 1]]];
      const near = (p, [x, y]) => Math.hypot(p[0] - x, p[1] - y) < 0.01;
      const isAB = ends.some(p => near(p, pos.A)) && ends.some(p => near(p, pos.B));
      const side = q ? ((bx - ax) * (q[1] - ay) - (by - ay) * (q[0] - ax)) / len : 0;
      return { cls: [...e.classList].find(c => c.startsWith('u-')), width: Number(e.getAttribute('stroke-width')), isAB, side };
    });
    return { pos, edges, transform: document.querySelector('#topo > g').getAttribute('transform') };
  });
}

async function setDemandLimit(page, value) {
  await page.$eval('#hebLimit', (el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  return page.$eval('#hebLimitValue', el => el.textContent);
}

// Reads the demand-flow chart: leaf labels, flow titles and Bezier segment count per flow.
async function readFlowChart(page) {
  return page.evaluate(() => ({
    leaves: [...document.querySelectorAll('#heb .heb-label')].map(t => t.firstChild.textContent).sort(),
    flows: Object.fromEntries([...document.querySelectorAll('#heb .heb-link')].map(p => [p.querySelector('title').textContent, (p.getAttribute('d').match(/C/g) || []).length])),
  }));
}

async function hoverFlows(page, leaf) {
  await page.evaluate(name => {
    const el = [...document.querySelectorAll('#heb .heb-label')].find(t => t.firstChild.textContent === name);
    el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  }, leaf);
  return page.evaluate(() => ({ out: document.querySelectorAll('#heb .heb-link.out').length, in: document.querySelectorAll('#heb .heb-link.in').length }));
}

// Reads the Utilisation chart as { label: { total, bands: { bandId: count }, widthSum } }.
async function readCapacityChart(page) {
  return page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.cap-row')].map(row => {
    const label = row.querySelector('.cap-label b').textContent;
    const total = Number(row.querySelector('.cap-label .muted').textContent.match(/^(\d+)/)[1]);
    const segs = [...row.querySelectorAll('.cap-seg')];
    const bands = Object.fromEntries(segs.map(s => [s.dataset.band, Number(s.getAttribute('aria-label').match(/: (\d+) of/)[1])]));
    const widthSum = segs.reduce((s, x) => s + parseFloat(x.style.width), 0);
    return [label, { total, bands, widthSum }];
  })));
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const dist2 = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

async function rangeTotals(page, file) {
  const err = await upload(page, await makeCapacityDb(file.name, file.interfaces));
  if (err) return `load error: ${err}`;
  await page.click('[data-tab="utilisation"]');
  return Object.entries(await readCapacityChart(page)).map(([k, v]) => `${k}=${v.total}`);
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = buf => {
  let c = 0xFFFFFFFF;
  for (const b of buf) c = crcTable[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
};

// Single-entry deflate zip with optionally falsified header fields.
function makeZip(name, data, { declaredSize = data.length, crc = crc32(data) } = {}) {
  const comp = deflateRawSync(data);
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(declaredSize, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(declaredSize, 24);
  cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(0, 42);
  const cdOffset = local.length + nameBuf.length + comp.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + nameBuf.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, nameBuf, comp, cd, nameBuf, eocd]);
}

// RGB of one pixel of a small 8-bit, non-interlaced RGB/RGBA PNG (as produced by page.screenshot).
function pngPixel(buf, x, y) {
  let off = 8;
  let width = 0;
  let channels = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); channels = data[9] === 6 ? 4 : 3; }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  let prev = Buffer.alloc(stride);
  let row = prev;
  for (let r = 0; r <= y; r++) {
    const filter = raw[r * (stride + 1)];
    const src = raw.subarray(r * (stride + 1) + 1, (r + 1) * (stride + 1));
    row = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      row[i] = (src[i] + [0, a, b, (a + b) >> 1, paeth][filter]) & 255;
    }
    prev = row;
  }
  return [...row.subarray(x * channels, x * channels + 3)];
}

/* ---------- Browser helpers ---------- */

async function openPage(browser) {
  const page = await browser.newPage();
  const events = { errors: [], requests: [] };
  page.on('pageerror', e => events.errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/Query failed|Invalid plan archive|Unsupported file type/.test(m.text())) events.errors.push(`console: ${m.text()}`); });
  page.on('request', r => { if (!/^(file|data|blob|about):/.test(r.url())) events.requests.push(r.url()); });
  await page.evaluateOnNewDocument(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await page.goto(viewerUrl);
  return { page, events };
}

async function upload(page, file) {
  const input = await page.$('#fileInput');
  await input.uploadFile(file);
  await page.waitForFunction(() => !document.querySelector('#status .loading'), { timeout: 30000 });
  return page.evaluate(() => document.querySelector('#status .error')?.textContent || null);
}

// Drags from the SVG's top-left corner, which lies outside every 3D pane after Fit.
async function dragBackground(page, read) {
  const box = await (await page.$('#topo')).boundingBox();
  const before = await read();
  await page.mouse.move(box.x + 6, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(box.x + 86, box.y + 46, { steps: 5 });
  await page.mouse.up();
  return { before, after: await read() };
}

async function checkNoCsp(page) {
  const v = await page.evaluate(() => window.__csp);
  check(v.length === 0, `no CSP violations ${v.join(' | ')}`);
}

const TABS = ['overview', 'utilisation', 'topology', 'nodes', 'circuits', 'interfaces', 'lsps', 'demands', 'sr', 'srlgs', 'raw'];

async function visitAllTabs(page) {
  const out = {};
  for (const tab of TABS) {
    await page.click(`[data-tab="${tab}"]`);
    out[tab] = await page.evaluate(() => document.querySelectorAll('#view tbody tr').length + document.querySelectorAll('#topo .node').length);
  }
  return out;
}

/* ---------- Run ---------- */

if (!existsSync(chromePath)) {
  console.error(`Chrome not found at ${chromePath}; set CHROME_PATH.`);
  process.exit(2);
}

const browser = await puppeteer.launch({ executablePath: chromePath, headless: true, defaultViewport: { width: 1400, height: 900 } });
try {
  // 1. Real plan file renders every view.
  if (existsSync(samplePlan)) {
    const { page, events } = await openPage(browser);
    const err = await upload(page, samplePlan);
    check(!err, `sample plan loads${err ? `: ${err}` : ''}`);
    const counts = await visitAllTabs(page);
    check(TABS.every(t => counts[t] > 0), `every tab renders content ${JSON.stringify(counts)}`);
    await page.click('[data-tab="nodes"]');
    await page.click('th[data-col="Name"]');
    await page.click('th[data-col="Name"]');
    const first = await page.evaluate(() => document.querySelector('#nodes-wrap tbody td')?.textContent);
    check(Boolean(first), `sorting works (first node after desc sort: ${first})`);
    await page.type('#filterText', 'R3');
    const filtered = await page.evaluate(() => document.getElementById('nodes-count').textContent);
    check(/^\d+ \/ \d+$/.test(filtered), `filter narrows rows (${filtered})`);
    await page.$eval('#filterText', el => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.click('[data-tab="interfaces"]');
    const metricCols = await page.$$eval('#interfaces-wrap thead th', ths => ths.map(th => th.dataset.col).filter(c => /^(IPv6)?(IGP|TE)Metric$/.test(c)));
    const v6Cells = await page.$$eval('#interfaces-wrap thead th', ths => {
      const i = ths.findIndex(th => th.dataset.col === 'IPv6IGPMetric');
      return [...document.querySelectorAll('#interfaces-wrap tbody tr')].map(tr => tr.children[i]?.textContent.trim()).filter(t => /^\d/.test(t)).length;
    });
    check(sameJson(metricCols, ['IGPMetric', 'TEMetric', 'IPv6IGPMetric', 'IPv6TEMetric']) && v6Cells > 0,
      `Interfaces shows IGP, TE, IGPv6, TEv6 in that order (${metricCols.join(', ')}; ${v6Cells} IGPv6 values)`);
    await page.click('[data-tab="demands"]');
    const flowChart = await readFlowChart(page);
    check(sameJson(flowChart.leaves, ['R1', 'R4', 'R5', 'R8', 'R9']) && Object.keys(flowChart.flows).length === 12,
      `demand chart resolves locator destinations to nodes (${flowChart.leaves.join(', ')}; ${Object.keys(flowChart.flows).length} flows)`);
    const r1 = await hoverFlows(page, 'R1');
    check(r1.out === 2 && r1.in === 4, `hovering R1 highlights 2 outgoing and 4 incoming flows (${r1.out}/${r1.in})`);
    await page.click('[data-tab="topology"]');
    await page.click('#topoFlex3d');
    const r3r4 = await page.$$eval('#topo .fa-link[data-algo="129"]', ls => ls.filter(l => [l.dataset.a, l.dataset.b].sort().join() === 'R3,R4').map(l => l.getAttribute('class')));
    check(r3r4.length === 1 && r3r4[0].includes('fa-pruned'), `sample plan: algo 129 (exclude affinity 10) prunes R3–R4 (${r3r4.join(' | ')})`);
    await page.click('#topoFlex3d');
    check(events.requests.length === 0, `no network requests (${events.requests.join(', ') || 'none'})`);
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    // Runs last: the deliberately blocked write raises an asynchronous CSP violation report.
    const ttBlocked = await page.evaluate(() => { try { document.body.insertAdjacentHTML('beforeend', '<b>x</b>'); return false; } catch { return true; } });
    check(ttBlocked, 'Trusted Types blocks raw HTML sinks outside setHtml()');
    const urlBlocked = await page.evaluate(() => {
      const tries = [() => new Worker('https://example.com/w.js'), () => { document.createElement('script').src = 'https://example.com/s.js'; }];
      return tries.every(t => { try { t(); return false; } catch { return true; } });
    });
    check(urlBlocked, 'Trusted Types rejects script and worker URLs other than the embedded map worker');
    await page.close();
  } else {
    console.log(`SKIP  sample plan not found at ${samplePlan} (set PLAN_FILE)`);
  }

  // 2. Hostile plan content is rendered as text, never executed.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeXssDb());
    check(!err, `XSS fixture loads${err ? `: ${err}` : ''}`);
    await visitAllTabs(page);
    const evilBtn = await page.$('[data-action="raw-select"][data-name^="evil"]');
    if (evilBtn) await evilBtn.click();
    const rawRows = await page.evaluate(() => document.querySelectorAll('#raw-wrap tbody tr').length);
    check(rawRows === 1, 'table with a hostile name is listed and queried safely');
    await page.click('[data-tab="nodes"]');
    await page.hover('#nodes-wrap tbody td');
    const result = await page.evaluate(() => ({
      xss: window.__xss,
      injected: document.querySelectorAll('img, #view svg [onload], [onerror], [onmouseover]').length,
      text: document.querySelector('#nodes-wrap tbody td')?.textContent,
    }));
    check(result.xss === undefined && result.injected === 0, `no injected markup or script execution (injected elements: ${result.injected})`);
    check(String(result.text).includes('<img'), 'hostile values are shown as literal text');
    const cdp = await page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: work });
    await page.click('[data-action="csv"][data-table="nodes"]');
    const csvPath = join(work, 'xss-Nodes.csv');
    for (let i = 0; i < 50 && !existsSync(csvPath); i++) await new Promise(r => setTimeout(r, 100));
    const csv = existsSync(csvPath) ? readFileSync(csvPath, 'utf8') : '';
    check(csv.includes(`"'=HYPERLINK(""http://evil"")"`) && !/,=HYPERLINK/.test(csv), 'CSV export neutralises formula values');
    check(events.requests.length === 0, `no network requests (${events.requests.join(', ') || 'none'})`);
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 3. Utilisation by capacity range: fixed 10/40/100/400G boundaries, [min, max), capped at the plan max.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeCapacityDb('cap400.db', [
      [1000, 5],          // 0.5%  -> range 1, <1%
      [9999, 9000],       // 90%   -> range 1, >=90%
      [10000, 100],       // 1%    -> range 2, 1-<40%
      [39999, null],      // none  -> range 2, no data
      [40000, 20000],     // 50%   -> range 3, 40-<70%
      [100000, 80000],    // 80%   -> range 4, 70-<90%
      [399999, 0],        // 0%    -> range 4, <1%
      [400000, 380000],   // 95%   -> range 5, >=90%
      [null, 10],         // no capacity -> unknown
    ]));
    check(!err, `400G-max capacity fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="utilisation"]');
    const chart = await readCapacityChart(page);
    const expected = {
      'Below 10 Gbps': { total: 2, bands: { 'u-idle': 1, 'u-crit': 1 } },
      '10 Gbps to <40 Gbps': { total: 2, bands: { 'u-low': 1, 'u-none': 1 } },
      '40 Gbps to <100 Gbps': { total: 1, bands: { 'u-mid': 1 } },
      '100 Gbps to <400 Gbps': { total: 2, bands: { 'u-idle': 1, 'u-high': 1 } },
      '400 Gbps (max)': { total: 1, bands: { 'u-crit': 1 } },
      'Unknown capacity': { total: 1, bands: { 'u-none': 1 } },
    };
    const actual = Object.fromEntries(Object.entries(chart).map(([k, v]) => [k, { total: v.total, bands: v.bands }]));
    check(sameJson(actual, expected), `400G max gives all five ranges with correct boundary and <1% placement ${sameJson(actual, expected) ? '' : JSON.stringify(actual)}`);
    check(Object.values(chart).every(r => Math.abs(r.widthSum - 100) < 0.01), 'each range bar sums to 100%');

    await page.click('.cap-seg[data-range="r2"][data-band="u-low"]');
    const drill = await page.evaluate(() => [...document.querySelectorAll('#capDrill-wrap tbody tr')].map(tr => tr.children[1].textContent));
    check(sameJson(drill, ['if2-10000']), `clicking a segment lists its interfaces (${drill.join(', ')})`);
    await page.click('.cap-seg[data-range="r2"][data-band="u-low"]');
    check(!(await page.$('#capDrill-wrap')), 'clicking the segment again clears the drill-down');

    const cases = [
      { name: 'cap30.db', interfaces: [[500, 1], [9999, 1], [10000, 1], [30000, 1]],
        want: ['Below 10 Gbps=2', '10 Gbps to 30 Gbps (max)=2'], msg: '30G max keeps two ranges, top capped at 30G' },
      { name: 'cap500.db', interfaces: [[1000, 1], [400000, 1], [500000, 1]],
        want: ['Below 10 Gbps=1', '10 Gbps to <40 Gbps=0', '40 Gbps to <100 Gbps=0', '100 Gbps to <400 Gbps=0', '400 Gbps to 500 Gbps (max)=2'], msg: '500G max caps the top range at 500G' },
      { name: 'cap10.db', interfaces: [[1000, 1], [10000, 1]],
        want: ['Below 10 Gbps=1', '10 Gbps (max)=1'], msg: '10G max makes the top range exactly 10G' },
      { name: 'cap5.db', interfaces: [[1000, 1], [5000, 1]],
        want: ['Up to 5 Gbps (max)=2'], msg: 'max below 10G gives a single range' },
    ];
    for (const c of cases) {
      const got = await rangeTotals(page, c);
      check(sameJson(got, c.want), `${c.msg} (${Array.isArray(got) ? got.join(', ') : got})`);
    }
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 4. Demand flows: endpoint resolution, site hierarchy bundling, hover, filter and hostile labels.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeDemandDb());
    check(!err, `demand fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="demands"]');
    const { leaves, flows } = await readFlowChart(page);
    check(sameJson(leaves, ['192.0.2.0/24', XSS, 'A1', 'A2', 'B1'].sort()),
      `node, locator, loopback and IPv6 prefixes resolve; others go to External (${leaves.join(', ')})`);
    const expected = {
      'A1 → A2 · 150 Mbps · 2 demands': 4,
      'A2 → A1 · 200 Mbps · 1 demand': 4,
      'A2 → B1 · 10 Mbps · 1 demand': 5,
      'B1 → 192.0.2.0/24 · 5 Mbps · 1 demand': 4,
      [`${XSS} → A1 · 1 Mbps · 1 demand`]: 5,
    };
    check(sameJson(Object.keys(flows).sort(), Object.keys(expected).sort()), `demands aggregate into per-pair flows (${Object.keys(flows).join(' | ')})`);
    check(Object.entries(expected).every(([k, v]) => flows[k] === v), `flows bundle through the ParentSite hierarchy ${JSON.stringify(flows)}`);
    const note = await page.$eval('#hebNote', el => el.textContent);
    check(/2 endpoints could not be mapped/.test(note), 'unresolved endpoints are counted in the note');
    const a1 = await hoverFlows(page, 'A1');
    check(a1.out === 1 && a1.in === 2, `hovering A1 highlights 1 outgoing and 2 incoming flows (${a1.out}/${a1.in})`);
    const limitLabel = await setDemandLimit(page, 2);
    const top2 = Object.keys((await readFlowChart(page)).flows).sort();
    check(limitLabel === '2 of 6' && sameJson(top2, ['A1 → A2 · 100 Mbps · 1 demand', 'A2 → A1 · 200 Mbps · 1 demand']),
      `slider graphs only the largest demands (${limitLabel}: ${top2.join(' | ')})`);
    await setDemandLimit(page, 6);
    check(Object.keys((await readFlowChart(page)).flows).length === 5, 'slider at max graphs every demand again');
    await page.type('#filterText', 'B1');
    const filtered = await readFlowChart(page);
    check(Object.keys(filtered.flows).length === 2, `chart follows the row filter (${Object.keys(filtered.flows).join(' | ')})`);
    const injected = await page.evaluate(() => ({ xss: window.__xss, imgs: document.querySelectorAll('#view img').length }));
    check(injected.xss === undefined && injected.imgs === 0, 'hostile endpoint names render as inert chart text');
    await page.$eval('#filterText', el => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    const manyErr = await upload(page, await makeManyDemandsDb(1200));
    await page.click('[data-tab="demands"]');
    const cap = await page.evaluate(() => ({
      max: document.getElementById('hebLimit').max,
      label: document.getElementById('hebLimitValue').textContent,
      flow: document.querySelector('#heb .heb-link title').textContent,
    }));
    check(!manyErr && cap.max === '1000' && cap.label === '1000 of 1200' && /· 1000 demands$/.test(cap.flow),
      `chart caps at 1000 demands by default (${manyErr || `${cap.label}; ${cap.flow}`})`);
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 5. D3 force-directed topology: parallel circuits fan out, utilisation colours, drag and zoom.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeTopologyDb());
    check(!err, `topology fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    const t = await readTopology(page);
    const sides = t.edges.filter(e => e.isAB).map(e => Math.round(e.side)).sort((a, b) => a - b);
    check(sides.length === 3 && sides[1] === 0 && sides[0] < 0 && sides[2] === -sides[0],
      `three parallel circuits draw as one straight line and two opposite curves, regardless of direction (${sides.join(', ')})`);
    const setCurve = async v => {
      await page.$eval('#topoCurve', (el, x) => { el.value = String(x); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
      const r = await readTopology(page);
      return { label: await page.$eval('#topoCurveValue', el => el.textContent), sides: r.edges.filter(e => e.isAB).map(e => Math.round(e.side)).sort((a, b) => a - b), pos: r.pos };
    };
    const c2 = await setCurve(2);
    check(c2.label === '2.0×' && sameJson(c2.sides, sides.map(s => s * 2)) && sameJson(c2.pos, t.pos), `curvature 2× doubles the curve offsets without moving nodes (${c2.sides.join(', ')})`);
    const c0 = await setCurve(0);
    check(c0.label === 'straight' && c0.sides.every(s => s === 0), 'curvature 0 draws straight lines');
    const readDash = () => page.evaluate(() => {
      const dash = sel => [...document.querySelectorAll(sel)].map(e => getComputedStyle(e).strokeDasharray);
      return { multi: dash('#topo .edge-half.multi'), single: dash('#topo .edge-half:not(.multi)') };
    });
    const dash0 = await readDash();
    check(dash0.multi.length === 6 && dash0.multi.every(d => d === '10px, 6px') && dash0.single.length > 0 && dash0.single.every(d => d !== '10px, 6px'),
      `at curvature 0, parallel circuits draw dashed and single links do not ${JSON.stringify(dash0)}`);
    const edgeTip = cls => page.$eval(`#topo .edge${cls}`, el => {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      return document.getElementById('topoTip').textContent.replace(/\s+/g, ' ').trim();
    });
    const multiTip = await edgeTip('.multi');
    const [ta, tb] = multiTip.match(/^(\S+) ↔ (\S+)/)?.slice(1) ?? [];
    const multiRows = multiTip.match(new RegExp(`${ta}→${tb} \\S+ · ${tb}→${ta}`, 'g')) || [];
    check(/3 parallel circuits/.test(multiTip) && (multiTip.match(/↔/g) || []).length === 4 && multiRows.length === 3,
      `at curvature 0, hovering a dashed link lists all its parallel circuits, oriented alike (${multiTip})`);
    const singleTip = await edgeTip(':not(.multi)');
    check(!/parallel circuits/.test(singleTip) && /Capacity/.test(singleTip), 'a single link keeps its own tooltip at curvature 0');
    const c1 = await setCurve(1);
    const curvedTip = await edgeTip('.multi');
    check(!/parallel circuits/.test(curvedTip) && /Capacity/.test(curvedTip), 'curved parallel circuits show one circuit each');
    check(sameJson(c1.sides, sides), 'curvature 1× restores the default curves');
    const dash1 = await readDash();
    check(dash1.multi.every(d => d !== '10px, 6px'), 'curved parallel circuits are not dashed');
    check(sameJson(t.edges.map(e => e.cls).sort(), ['u-crit', 'u-high', 'u-low', 'u-mid', 'u-none']), `link colour follows utilisation (${t.edges.map(e => e.cls).join(', ')})`);
    const widest = t.edges.reduce((m, e) => (e.width > m.width ? e : m));
    check(widest.cls === 'u-none' && !widest.isAB, 'line width follows capacity (100G A–C link is widest)');

    const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01;
    const dirOn = await page.$eval('#topoDirectional', el => el.checked);
    const halfCount = await page.$$eval('#topo .edge-half', es => es.length);
    check(dirOn && halfCount === 10, `Directional is on by default and splits every link into two halves (${halfCount})`);
    const crit = await readHalves(page, 2);
    check(crit && crit.a === 'u-crit' && crit.b === 'u-low' && near(crit.aEnds[0], t.pos.A) && near(crit.bEnds[1], t.pos.B),
      `each half is coloured by the traffic leaving its nearer node (ab-crit: near A ${crit?.a}, near B ${crit?.b})`);
    check(crit && near(crit.aEnds[1], crit.bEnds[0]) && Math.hypot(crit.aEnds[1][0] - crit.mid[0], crit.aEnds[1][1] - crit.mid[1]) < 0.5,
      'the halves meet at the midpoint of the curved link');
    const mid = await readHalves(page, 0);
    check(mid && mid.a === 'u-mid' && mid.b === 'u-none' && near(mid.aEnds[0], t.pos.B),
      `a circuit defined B→A colours the half next to its A end (B) (${mid?.a}/${mid?.b})`);
    const hidden = await page.$$eval('#topo .edge', es => es.map(e => getComputedStyle(e).strokeOpacity));
    check(hidden.every(o => o === '0'), 'the full-length link stays as an invisible hover target');
    await setCurve(2);
    const curved = await readHalves(page, 2);
    check(near(curved.aEnds[1], curved.bEnds[0]) && Math.hypot(curved.aEnds[1][0] - curved.mid[0], curved.aEnds[1][1] - curved.mid[1]) < 0.5,
      'halves follow the curvature slider');
    await setCurve(1);
    await page.click('#topoDirectional');
    const off = await page.evaluate(() => ({
      halves: document.querySelectorAll('#topo .edge-half').length,
      opacity: [...document.querySelectorAll('#topo .edge')].map(e => getComputedStyle(e).strokeOpacity),
    }));
    const offPos = (await readTopology(page)).pos;
    check(off.halves === 0 && off.opacity.every(o => o === '1') && sameJson(offPos, t.pos),
      'unticking Directional draws single-colour links by the higher utilisation, without moving nodes');
    await page.click('#topoDirectional');

    const box = await (await page.$('#topo .node[data-name="C"] circle')).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const hover = await page.evaluate(() => {
      const edges = [...document.querySelectorAll('#topo .edge')];
      const hl = edges.filter(e => e.classList.contains('hl'));
      const other = edges.find(e => !e.classList.contains('hl'));
      const otherHalf = document.querySelector(`#topo .edge-half[data-i="${other.dataset.i}"]`);
      return {
        hl: hl.length,
        stroke: hl.map(e => getComputedStyle(e).stroke),
        hlOpacity: hl.map(e => getComputedStyle(e).strokeOpacity),
        lastTwo: edges.slice(-2).every(e => e.classList.contains('hl')),
        otherOpacity: getComputedStyle(otherHalf).strokeOpacity,
        nb: [...document.querySelectorAll('#topo .node.nb')].map(g => g.dataset.name).sort(),
      };
    });
    check(hover.hl === 2 && hover.stroke.every(s => s === 'rgb(0, 229, 255)') && hover.hlOpacity.every(o => o === '1') && hover.lastTwo && hover.otherOpacity === '0.12' && sameJson(hover.nb, ['A', 'B']),
      `hovering a node turns its circuits cyan, raises them and fades the rest ${JSON.stringify(hover)}`);
    await page.mouse.move(5, 5);
    const cleared = await page.evaluate(() => document.querySelectorAll('#topo .edge.hl, #topo .node.nb').length + document.querySelectorAll('#topo.node-hover').length);
    check(cleared === 0, 'moving off the node clears the highlight');
    const edgeAt = await page.evaluate(() => {
      for (const e of document.querySelectorAll('#topo .edge')) {
        const p = e.getPointAtLength(e.getTotalLength() / 2);
        const m = e.getScreenCTM();
        const x = m.a * p.x + m.c * p.y + m.e, y = m.b * p.x + m.d * p.y + m.f;
        if (document.elementFromPoint(x, y) === e) return { i: e.dataset.i, x, y };
      }
      return null;
    });
    await page.mouse.move(edgeAt.x, edgeAt.y);
    const edgeHover = await page.evaluate(i => {
      const edges = [...document.querySelectorAll('#topo .edge')];
      const hl = edges.filter(e => e.classList.contains('hl'));
      const other = edges.find(e => !e.classList.contains('hl'));
      return {
        hl: hl.map(e => e.dataset.i),
        stroke: hl.map(e => getComputedStyle(e).stroke),
        opacity: hl.map(e => getComputedStyle(e).strokeOpacity),
        last: edges[edges.length - 1].dataset.i === i,
        otherHalf: getComputedStyle(document.querySelector(`#topo .edge-half[data-i="${other.dataset.i}"]`)).strokeOpacity,
        nb: document.querySelectorAll('#topo .node.nb').length,
      };
    }, edgeAt.i);
    check(sameJson(edgeHover.hl, [edgeAt.i]) && edgeHover.stroke[0] === 'rgb(0, 229, 255)' && edgeHover.opacity[0] === '1' && edgeHover.last && edgeHover.otherHalf === '0.12' && edgeHover.nb === 2,
      `hovering a link turns it cyan, raises it, fades the rest and marks its two end nodes ${JSON.stringify(edgeHover)}`);
    await page.mouse.move(5, 5);
    const edgeCleared = await page.evaluate(() => document.querySelectorAll('#topo .edge.hl, #topo .node.nb').length + document.querySelectorAll('#topo.node-hover').length);
    check(edgeCleared === 0, 'moving off the link clears the highlight');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 200, box.y + 120, { steps: 6 });
    await page.mouse.up();
    await new Promise(r => setTimeout(r, 300));
    const dragged = await readTopology(page);
    check(!sameJson(dragged.pos.C, t.pos.C), `dragging a node moves it (${t.pos.C.map(Math.round)} -> ${dragged.pos.C.map(Math.round)})`);
    await page.mouse.move(700, 500);
    await page.mouse.wheel({ deltaY: -300 });
    await new Promise(r => setTimeout(r, 200));
    const zoomed = await readTopology(page);
    check(zoomed.transform !== dragged.transform, 'scrolling zooms the view');
    await page.click('[data-tab="nodes"]');
    await page.click('[data-tab="topology"]');
    const back = await readTopology(page);
    check(back.transform === zoomed.transform && Math.abs(back.pos.C[0] - zoomed.pos.C[0]) < 60, 'layout and zoom are kept when returning to the tab');
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 6. PlotLayoutElements X/Y pin nodes; layouts are selectable.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makePlotLayoutDb());
    check(!err, `plot layout fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    const options = await page.$$eval('#topoLayout option', o => o.map(x => [x.value, x.selected]));
    check(sameJson(options, [['plot:Default', true], ['plot:Alt', false], ['force', false]]), `Default plot layout is listed first and selected (${JSON.stringify(options)})`);
    const p = await nodePositions(page);
    const ratio = (p.B[0] - p.A[0]) / (p.C[1] - p.A[1]);
    check(Math.abs(ratio - 2) < 1e-6 && Math.abs(p.A[1] - p.B[1]) < 1e-6 && Math.abs(p.A[0] - p.C[0]) < 1e-6,
      `nodes sit at their X/Y with uniform scale, Y downward, interface rows ignored (dx:dy = ${ratio.toFixed(3)})`);
    check(Array.isArray(p.D) && Number.isFinite(p.D[0]), 'a node without X/Y is still placed by the force layout');
    const note = await page.$eval('#topoNote', el => el.textContent);
    check(/plot layout Default \(3 of 4 nodes\)/.test(note), 'note names the layout and how many nodes it places');

    const box = await (await page.$('#topo .node[data-name="A"] circle')).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 80, box.y + 80, { steps: 5 });
    await page.mouse.up();
    await new Promise(r => setTimeout(r, 600));
    const afterDrag = await nodePositions(page);
    check(Math.hypot(afterDrag.A[0] - p.A[0], afterDrag.A[1] - p.A[1]) > 20 && Math.hypot(afterDrag.B[0] - p.B[0], afterDrag.B[1] - p.B[1]) < 1e-6,
      'a dragged plot node stays where it is dropped and other plot nodes stay pinned');

    await page.select('#topoLayout', 'plot:Alt');
    const alt = await nodePositions(page);
    check(Math.abs(alt.A[0] - alt.B[0]) < 1e-6 && alt.B[1] > alt.A[1], 'switching to another plot layout uses its coordinates');
    await page.select('#topoLayout', 'force');
    const force = await nodePositions(page);
    const forceNote = await page.$eval('#topoNote', el => el.textContent);
    check(/starting from plot layout Default .*\(3 of 4 nodes\)/.test(forceNote), `force-directed names Default as its basis (${forceNote.slice(0, 90)}…)`);
    check(force.A[0] < force.B[0] && force.C[1] > force.A[1] && force.B[0] - force.A[0] > Math.abs(force.C[0] - force.A[0]),
      `force-directed keeps the Default layout's shape: B right of A, C below A (${JSON.stringify(force)})`);
    check(Math.hypot(force.B[0] - force.A[0], force.B[1] - force.A[1]) < Math.hypot(p.B[0] - p.A[0], p.B[1] - p.A[1]) - 1,
      'force-directed nodes are not pinned to the plot coordinates (links pull them closer)');
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 7. Nodes are drawn at their own location, else at their site's (plot X/Y or longitude/latitude).
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeSiteLayoutDb());
    check(!err, `site fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    const dist = (p, h) => Math.hypot(p[0] - h.x, p[1] - h.y);

    let pos = await nodePositions(page);
    let halos = await siteHalos(page);
    const plotNote = await page.$eval('#topoNote', el => el.textContent);
    check(sameJson(Object.keys(halos).sort(), ['EU (2)', 'SG (1)', 'US (2)', 'XX (1)']), `plot layout draws a halo per site; FR inherits EU and XX has no location (${Object.keys(halos).join(', ')})`);
    check(dist(pos.X1, halos['XX (1)']) < 1e-6, 'a node without X/Y whose site has no location sits in its own floating site halo');
    const eu = halos['EU (2)'];
    const sg = halos['SG (1)'];
    check(Math.abs(dist(pos.P1, eu) - dist(pos.P2, eu)) < 1e-6 && dist(pos.P1, eu) > 10 && dist(pos.P1, eu) < eu.r,
      'nodes without their own X/Y ring their site\'s location');
    check(dist(pos.S1, sg) < 1e-6, 'a lone node sits exactly on its site');
    // Raw plot X/Y: EU (100, 100), SG (400, 300), US (100, 300), U1 (300, 50).
    const at = (fx, fy) => ({ x: eu.x + fx * (sg.x - eu.x), y: eu.y + fy * (sg.y - eu.y) });
    // U1's own X/Y is in US's own frame, so it only turns the ring: U1 is its only located member, at angle 0.
    const us = halos['US (2)'];
    const usPlot = at(0, 1);
    check(dist([us.x, us.y], usPlot) < 1e-6 && dist(pos.U1, { x: usPlot.x + 40, y: usPlot.y }) < 1e-6 && dist(pos.U2, { x: usPlot.x - 40, y: usPlot.y }) < 1e-6,
      `a plot site rings all its members, its members' own X/Y only turning the ring (U1 ${pos.U1}, U2 ${pos.U2})`);
    check((await page.$$('#topo .site-tether')).length === 0, 'plot layouts draw no outlier tethers');
    check(/6 of 7 nodes; 5 in rings at their site's location across 3 sites\)\. 1 node without X\/Y is drawn in a ring per site \(1 site with no location\)/.test(plotNote), `note counts site-placed nodes (${plotNote.match(/\(([^)]*)\)/)?.[1]})`);

    const setNodeScale = v => page.$eval('#topoNodeScale', (el, val) => { el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); }, String(v));
    const nodeBox = async () => (await (await page.$('#topo .node[data-name="Q"] circle')).boundingBox()).width;
    const w1 = await nodeBox();
    check(await page.$eval('#topoNodeScale', el => el.closest('label').nextElementSibling.querySelector('#topoCurve') !== null), 'Node size slider sits just left of Curvature');
    await setNodeScale(2);
    const scaledHalos = await siteHalos(page);
    const scaledLabelY = await page.$eval('#topo .site .site-label', el => Number(el.getAttribute('y')));
    check(Math.abs((await nodeBox()) / w1 - 2) < 0.02 && sameJson(await nodePositions(page), pos), `Node size 2× doubles node circles without moving nodes (${((await nodeBox()) / w1).toFixed(2)}×)`);
    check(Math.abs(scaledHalos['EU (2)'].r - (eu.r + 26)) < 1e-6 && scaledLabelY < -scaledHalos['EU (2)'].r,
      `site halos and their labels grow with the nodes (EU halo ${eu.r.toFixed(1)} → ${scaledHalos['EU (2)'].r.toFixed(1)})`);
    check(await page.$eval('#topoNodeScaleValue', el => el.textContent) === '2.0×', 'Node size shows its value');
    await page.click('[data-tab="nodes"]');
    await page.click('[data-tab="topology"]');
    check(await page.$eval('#topoNodeScale', el => el.value) === '2' && Math.abs((await nodeBox()) / w1 - 2) < 0.02, 'Node size is kept when returning to the tab');
    await setNodeScale(1);
    check(Math.abs((await nodeBox()) - w1) < 0.5 && Math.abs((await siteHalos(page))['EU (2)'].r - eu.r) < 1e-6, 'Node size 1× restores the default size');

    const setGroupScale = v => page.$eval('#topoGroupScale', (el, val) => { el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); }, String(v));
    check(await page.$eval('#topoGroupScale', el => el.closest('label').nextElementSibling.querySelector('#topoNodeScale') !== null), 'Group size slider sits just left of Node size');
    await setGroupScale(2);
    let gPos = await nodePositions(page);
    const gHalo = (await siteHalos(page))['EU (2)'];
    check(Math.abs(dist(gPos.P1, eu) - 2 * dist(pos.P1, eu)) < 1e-6 && Math.abs(dist(gPos.P2, eu) - 2 * dist(pos.P2, eu)) < 1e-6
      && Math.abs(gHalo.r - ((eu.r - 26) * 2 + 26)) < 1e-6 && sameJson(gPos.S1, pos.S1) && sameJson(gPos.Q, pos.Q) && Math.abs(dist(gPos.U1, us) - 80) < 1e-6 && await page.$eval('#topoGroupScaleValue', el => el.textContent) === '2.0×',
      `Group size 2× doubles the ring around each site and grows its halo, leaving other nodes put (EU halo ${eu.r.toFixed(1)} → ${gHalo.r.toFixed(1)})`);
    await page.click('[data-tab="nodes"]');
    await page.click('[data-tab="topology"]');
    check(sameJson(await nodePositions(page), gPos) && await page.$eval('#topoGroupScale', el => el.value) === '2', 'Group size is kept when returning to the tab');
    await setGroupScale(1);
    gPos = await nodePositions(page);
    check(['P1', 'P2', 'S1', 'Q'].every(n => Math.hypot(gPos[n][0] - pos[n][0], gPos[n][1] - pos[n][1]) < 1e-6) && Math.abs((await siteHalos(page))['EU (2)'].r - eu.r) < 1e-6,
      'Group size 1× restores the default rings');
    await setGroupScale(0.1);
    await setNodeScale(0.1);
    const tiny = await nodePositions(page);
    check(Math.abs(dist(tiny.P1, eu) - 0.1 * dist(pos.P1, eu)) < 1e-6 && Math.abs((await nodeBox()) / w1 - 0.1) < 0.02
      && await page.$eval('#topoGroupScaleValue', el => el.textContent) === '0.1×' && await page.$eval('#topoNodeScaleValue', el => el.textContent) === '0.1×',
      `Group size and Node size go down to 0.1× (node ${((await nodeBox()) / w1).toFixed(2)}×)`);
    await setNodeScale(1);
    await setGroupScale(1);

    await page.click('#topoOwnXY');
    const ownPos = await nodePositions(page);
    const ownHalos = await siteHalos(page);
    const ownTethers = await page.$$('#topo .site-tether');
    const ownTip = await page.$eval('#topo .node[data-name="U1"] circle', el => {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      return document.getElementById('topoTip').textContent.replace(/\s+/g, ' ').trim();
    });
    // With U1 on the main canvas again, the frame spans EU (100, 100) to SG (400, 300) as well as U1 (300, 50).
    const oEu = ownHalos['EU (2)'];
    const oSg = ownHalos['SG (1)'];
    const oAt = (fx, fy) => ({ x: oEu.x + fx * (oSg.x - oEu.x), y: oEu.y + fy * (oSg.y - oEu.y) });
    check(dist(ownPos.U1, oAt(2 / 3, -1 / 4)) < 1e-6 && dist(ownPos.U2, oAt(0, 1)) < 1e-6 && ownTethers.length === 1 && /Node X\/Y first/.test(await page.$eval('#topoNote', n => n.textContent)),
      `Node X/Y first keeps U1 at its own X/Y, tethered to its far site, and puts U2 on the site (U1 ${ownPos.U1})`);
    check(/Position: own X\/Y in plot layout Default, outside the halo of site US/.test(ownTip), `the tooltip explains it (${ownTip})`);
    await page.click('#topoOwnXY');
    check(sameJson(await nodePositions(page), pos), 'unticking Node X/Y first restores the site rings');

    const siteTip = sel => page.$eval(sel, el => {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      return document.getElementById('topoTip').textContent.replace(/\s+/g, ' ').trim();
    });
    const euTip = await siteTip('#topo .site[data-site="EU"] .site-halo');
    check(/^EU site 2 nodes: P1, P2 2 circuits leaving the site · 1 internal Ingress capacity 5 Gbps\s*Egress capacity 5 Gbps · traffic 3\.9 Gbps \(78\.0%\)$/.test(euTip),
      `hovering a site halo shows its ingress and egress capacity (${euTip})`);
    const sgTip = await siteTip('#topo .site[data-site="SG"] .site-halo');
    check(/3 circuits leaving the site Ingress capacity 6 Gbps · traffic 3\.9 Gbps \(65\.0%\)\s*Egress capacity 6 Gbps$/.test(sgTip),
      `ingress counts the far ends' capacity and traffic (${sgTip})`);

    const topoBox = () => page.$eval('#topo', el => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }; });
    const maxBtn = () => page.$eval('#topoMaxBtn', el => ({ text: el.textContent, pressed: el.getAttribute('aria-pressed'), afterFit: el.previousElementSibling.dataset.action === 'fit' }));
    const std = await topoBox();
    check((await maxBtn()).afterFit && (await maxBtn()).pressed === 'false', 'Maximize button sits just right of Fit');
    await page.click('#topoMaxBtn');
    const big = await topoBox();
    const covered = await page.$eval('#tabs', el => { const r = el.getBoundingClientRect(); return !el.contains(document.elementFromPoint(r.left + 5, r.top + 5)); });
    check(big.h > std.h + 50 && big.h > big.vh * 0.8 && big.w > big.vw - 40 && covered && (await maxBtn()).text.includes('Restore') && (await maxBtn()).pressed === 'true' && sameJson(await nodePositions(page), pos),
      `Maximize gives the topology the window without moving nodes (${Math.round(std.w)}×${Math.round(std.h)} → ${Math.round(big.w)}×${Math.round(big.h)})`);
    await page.click('#topoMaxBtn');
    const back = await topoBox();
    check(Math.abs(back.h - std.h) < 1 && Math.abs(back.w - std.w) < 1 && (await maxBtn()).text.includes('Maximize'), 'selecting it again restores the standard view');
    await page.click('#topoMaxBtn');
    await page.keyboard.press('Escape');
    check(Math.abs((await topoBox()).h - std.h) < 1 && !(await page.$eval('body', b => b.classList.contains('topo-max'))), 'Escape also restores the standard view');

    await page.select('#topoLayout', 'geo');
    pos = await nodePositions(page);
    halos = await siteHalos(page);
    const geo = { eu: halos['EU (2)'], sg: halos['SG (1)'] };
    check(geo.eu && geo.sg && geo.sg.x > geo.eu.x && geo.sg.y > geo.eu.y && pos.Q[0] < geo.eu.x && pos.X1[0] > geo.eu.x,
      'geographic mode uses site longitude/latitude (SG east and south of EU), nodes without a located site use their own');
    check(Math.abs(dist(pos.P1, geo.eu) - dist(pos.P2, geo.eu)) < 1e-6 && dist(pos.S1, geo.sg) < 1e-6, 'geographic site members ring the site location');
    // Longitude/latitude: EU (2, 48), SG (103.8, 1.3), US (-100, 40), U1 (-80, 30); each axis is scaled linearly.
    const geoAt = (lon, lat) => ({ x: geo.eu.x + ((lon - 2) / 101.8) * (geo.sg.x - geo.eu.x), y: geo.eu.y + ((lat - 48) / -46.7) * (geo.sg.y - geo.eu.y) });
    const usAt = geoAt(-100, 40);
    const u1Own = geoAt(-80, 30);
    const usHalo = halos['US (2)'];
    const angleOf = p => Math.atan2(p.y - usAt.y, p.x - usAt.x);
    check(dist([usHalo.x, usHalo.y], usAt) < 1e-6 && Math.abs(dist(pos.U1, usAt) - 40) < 1e-6 && Math.abs(dist(pos.U2, usAt) - 40) < 1e-6
      && Math.abs(angleOf({ x: pos.U1[0], y: pos.U1[1] }) - angleOf(u1Own)) < 1e-3,
    'in geographic mode a site with a member lacking a location rings all of them, turned so U1 points towards its own location');
    check(dist(pos.X1, halos['XX (1)']) < 1e-6, 'a site with no location is centred on its members\' own longitude/latitude');
    await setGroupScale(2.5);
    gPos = await nodePositions(page);
    check(Math.abs(dist(gPos.P1, geo.eu) - 2.5 * dist(pos.P1, geo.eu)) < 1e-6 && Math.abs((await siteHalos(page))['EU (2)'].r - ((geo.eu.r - 26) * 2.5 + 26)) < 1e-6,
      'Group size also spreads the rings in the geographic layout');
    await setGroupScale(0);
    check(!(await page.$('#topoGroups')) && (await page.$$('#topo .site-node')).length === 4 && await page.$eval('#topoGroupScaleValue', el => el.textContent) === 'site view'
      && await page.$eval('#topoGroupScale', el => el.min) === '0',
    'Group size 0 draws one node per site, replacing the Show Groups checkbox');
    await setGroupScale(2.5);
    const regrouped = await nodePositions(page);
    check(Math.abs(dist(regrouped.P1, geo.eu) - 2.5 * dist(pos.P1, geo.eu)) < 1e-6 && await page.$eval('#topoGroupScale', el => el.value) === '2.5',
      'a fresh layout applies the current Group size');
    await setGroupScale(1);

    check(!(await page.$('#topoBaseMap')) && !(await page.$('#topoAttrib')), 'geographic layout loads no map until OpenFreeMap is ticked');
    // A stub style: black background with a red dot at the EU site (2°E, 48°N).
    const stubStyle = JSON.stringify({
      version: 8,
      sources: { eu: { type: 'geojson', data: { type: 'Feature', geometry: { type: 'Point', coordinates: [2, 48] }, properties: {} } } },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#000000' } },
        { id: 'eu', type: 'circle', source: 'eu', paint: { 'circle-radius': 7, 'circle-color': '#ff0000' } },
      ],
    });
    const mapRequests = [];
    await page.setRequestInterception(true);
    const serveMap = r => {
      if (!r.url().startsWith('https://tiles.openfreemap.org/')) return r.continue();
      mapRequests.push(r.url());
      return r.url() === 'https://tiles.openfreemap.org/styles/dark'
        ? r.respond({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: stubStyle })
        : r.respond({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
    };
    page.on('request', serveMap);
    // Colour of the map pixel under the EU halo's centre, read from a screenshot with the SVG hidden.
    const pixelAtEu = async () => {
      const c = await page.$eval('#topo .site[data-site="EU"] .site-halo', el => { const b = el.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; });
      await page.$eval('#topo', el => { el.style.visibility = 'hidden'; });
      const png = await page.screenshot({ clip: { x: Math.round(c[0]) - 1, y: Math.round(c[1]) - 1, width: 3, height: 3 }, captureBeyondViewport: false });
      await page.$eval('#topo', el => { el.style.visibility = ''; });
      return pngPixel(Buffer.from(png), 1, 1);
    };
    const isRed = ([r, g, b]) => r > 150 && g < 90 && b < 110;
    const waitRed = async () => {
      for (let i = 0; i < 50; i++) { const px = await pixelAtEu(); if (isRed(px)) return px; await new Promise(res => setTimeout(res, 200)); }
      return pixelAtEu();
    };
    await page.click('#topoMap');
    check(Boolean(await page.$('#topoBaseMap canvas')) && mapRequests.includes('https://tiles.openfreemap.org/styles/dark'),
      `ticking OpenFreeMap draws a MapLibre map from the OpenFreeMap style (${mapRequests.length} request(s))`);
    let px = await waitRed();
    check(isRed(px), `the map lines up with the topology: the EU site sits on its longitude/latitude (pixel rgb ${px.join(',')})`);
    check(await page.$eval('#topoBaseMap', el => el.nextElementSibling.id === 'topo'), 'the map is drawn underneath sites, links and nodes');
    check(/OpenFreeMap © OpenMapTiles Data from OpenStreetMap/.test(await page.$eval('#topoAttrib', el => el.textContent)), 'OpenFreeMap attribution is shown');
    const box = await (await page.$('#topo')).boundingBox();
    const euBox = await (await page.$('#topo .site[data-site="EU"] .site-halo')).boundingBox();
    await page.mouse.move(euBox.x + euBox.width * 0.3, euBox.y + euBox.height * 0.4);
    for (let i = 0; i < 4; i++) await page.mouse.wheel({ deltaY: -300 });
    await page.mouse.move(box.x + 5, box.y + 5);
    px = await waitRed();
    check(isRed(px), `the map follows zoom and pan (pixel rgb ${px.join(',')})`);
    check(mapRequests.every(u => u.startsWith('https://tiles.openfreemap.org/')), 'map requests only go to tiles.openfreemap.org');
    await page.click('#topoMap');
    check(!(await page.$('#topoBaseMap')) && !(await page.$('#topoAttrib')) && sameJson(await nodePositions(page), pos),
      'unticking OpenFreeMap removes the map and restores the longitude/latitude layout');
    page.off('request', serveMap);
    await page.setRequestInterception(false);

    await setGroupScale(0);
    const groupedPos = await nodePositions(page);
    const groupedEdges = await page.$$eval('#topo .edge', es => es.map(e => [...e.classList].find(c => c.startsWith('u-'))));
    check(sameJson(Object.keys(groupedPos).sort(), ['Q', 'site:EU', 'site:SG', 'site:US', 'site:XX']) && (await page.$$('#topo .site')).length === 0,
      `Show Groups draws one node per site and keeps ungrouped nodes (${Object.keys(groupedPos).join(', ')})`);
    check(dist(groupedPos['site:EU'], geo.eu) < 1e-6 && dist(groupedPos['site:SG'], geo.sg) < 1e-6 && dist(groupedPos['site:US'], geoAt(-100, 40)) < 1e-6,
      'group nodes sit at their site location, even when members have their own');
    check(groupedEdges.length === 3 && groupedEdges.includes('u-crit'), `circuits inside a site are hidden and parallel inter-site circuits merge, keeping the highest utilisation (${groupedEdges.join(', ')})`);
    const euSg = await page.evaluate(() => {
      const i = [...document.querySelectorAll('#topo .edge')].findIndex(e => e.classList.contains('u-crit'));
      return i;
    });
    const mid = await page.evaluate(i => {
      const e = document.querySelectorAll('#topo .edge')[i];
      const pt = e.getPointAtLength(e.getTotalLength() / 2).matrixTransform(e.getScreenCTM());
      return [pt.x, pt.y];
    }, euSg);
    await page.mouse.move(mid[0], mid[1]);
    const tipText = await page.$eval('#topoTip', el => el.textContent.replace(/\s+/g, ' '));
    check(/EU ↔ SG 2 circuits · total capacity 5 Gbps Highest utilisation 95\.0%/.test(tipText), `merged link tooltip summarises its circuits (${tipText.trim()})`);
    const euSgHalves = await page.evaluate(i => [...document.querySelectorAll(`#topo .edge-half[data-i="${i}"]`)].map(e => [...e.classList].find(c => c.startsWith('u-'))), euSg);
    check(sameJson(euSgHalves, ['u-crit', 'u-none']) && /Highest EU→SG 95\.0% · SG→EU —/.test(tipText),
      `merged links keep the highest utilisation per direction (EU half ${euSgHalves[0]}, SG half ${euSgHalves[1]})`);
    const euNodeTip = await page.$eval('#topo .node[data-name="site:EU"] circle', el => {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      return document.getElementById('topoTip').textContent.replace(/\s+/g, ' ').trim();
    });
    check(/Ingress capacity 5 Gbps\s*Egress capacity 5 Gbps · traffic 3\.9 Gbps \(78\.0%\)\s*Double-click/.test(euNodeTip), `a grouped site node shows its ingress and egress capacity too (${euNodeTip})`);
    const sb = await (await page.$('#topo .node[data-site="EU"] circle')).boundingBox();
    await page.mouse.click(sb.x + sb.width / 2, sb.y + sb.height / 2, { count: 2 });
    const filtered = await page.evaluate(() => [document.getElementById('filterText').value, document.getElementById('nodes-count').textContent]);
    check(sameJson(filtered, ['FR', '2 / 7']), `double-clicking a group lists its nodes (${filtered.join(' → ')})`);
    await page.$eval('#filterText', el => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.click('[data-tab="topology"]');
    check(await page.$eval('#topoGroupScale', el => el.value) === '0' && (await page.$$('#topo .site-node')).length === 4, 'Group size 0 is kept when returning to the tab');
    await setGroupScale(1);
    check((await page.$$('#topo .site-node')).length === 0 && (await page.$$('#topo .site')).length === 4, 'raising Group size from 0 restores individual nodes and halos');

    await page.select('#topoLayout', 'force');
    const forceHalos = await siteHalos(page);
    const fPos = await nodePositions(page);
    const euRing = ['P1', 'P2'].map(m => dist(fPos[m], forceHalos['EU (2)']));
    check(sameJson(Object.keys(forceHalos).sort(), ['EU (2)', 'SG (1)', 'US (2)', 'XX (1)']) && euRing.every(v => Math.abs(v - 40) < 0.5) && Boolean(await page.$('#topoGroupScale')),
      `force-directed mode keeps the plot layout's site rings, moved as one, and offers Group size (${Object.keys(forceHalos).join(', ')}; EU radii ${euRing.map(v => v.toFixed(1))})`);
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 7b. Flex-Algo panes: membership, per-direction link evaluation, pillars, rotation, pane toggles.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeFlexAlgoDb());
    check(!err, `flex-algo fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    check(Boolean(await page.$('#topoFlex3d')) && !(await page.$('#topo .fa-pane')), '3D Flex-Algo is offered and off by default');
    const plotD = (await nodePositions(page)).D;
    const dBox = await (await page.$('#topo .node[data-name="D"] circle')).boundingBox();
    await page.mouse.move(dBox.x + dBox.width / 2, dBox.y + dBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(dBox.x + dBox.width / 2 + 60, dBox.y + dBox.height / 2 + 40, { steps: 5 });
    await page.mouse.up();
    const flat = await nodePositions(page);
    await page.click('#topoFlex3d');
    const basePane = () => page.$$eval('#topo .fa-pane[data-algo="0"] .fa-node', ns => Object.fromEntries(ns.map(g => [g.dataset.name, g.getAttribute('transform').match(/translate\(([-\d.e]+),([-\d.e]+)\)/).slice(1).map(Number)])));
    const start3d = await basePane();
    const sameShape = ['B', 'C', 'D'].every(n => Math.abs((start3d[n][0] - start3d.A[0]) - (flat[n][0] - flat.A[0])) < 1e-6
      && Math.abs((start3d[n][1] - start3d.A[1]) - 0.5 * (flat[n][1] - flat.A[1])) < 1e-6);
    check(sameShape && dist2(flat.D, plotD) > 20, `3D panes start from the current 2D plot, including a dragged node, unrotated and tilted 60° (D moved ${dist2(flat.D, plotD).toFixed(0)} before switching)`);
    const labels = await page.$$eval('#topo .fa-pane-label', ls => ls.map(l => l.textContent));
    check(sameJson(labels, [
      'Algo 0 · IGP baseline · 4 nodes · 4 links',
      'Algo 128 · igp · excl 5 · 4 nodes · 3/4 links',
      'Algo 129 · te · any 1;2 · 3 nodes · 2/4 links',
      'Algo 130 · delay · all 1;2 · 3 nodes · 1/4 links',
      'Algo 131 · igp · 3 nodes · 2/4 links',
    ]), `an Algo 0 baseline at the bottom, then one pane per algorithm, with member and usable-link counts (${labels.join(' | ')})`);
    const status = await page.$$eval('#topo .fa-link', ls => Object.fromEntries(ls.map(l => [`${l.dataset.algo}:${l.dataset.a}${l.dataset.b}`, l.getAttribute('class').replace('fa-link fa-', '')])));
    check(sameJson(status, {
      '0:AB': 'both', '0:BC': 'both', '0:CD': 'both', '0:AD': 'both',
      '128:AB': 'b-only', '128:BC': 'both', '128:CD': 'both', '128:AD': 'pruned',
      '129:AB': 'b-only', '129:BC': 'both', '129:CD': 'pruned', '129:AD': 'pruned',
      '130:AB': 'b-only', '130:BC': 'pruned', '130:CD': 'pruned', '130:AD': 'pruned',
      '131:AB': 'both', '131:BC': 'a-only', '131:CD': 'pruned', '131:AD': 'pruned',
    }), `links are judged per direction on exclude, include-any, include-all, SRLG, membership and IGP process ${JSON.stringify(status)}`);
    const halves = await page.$$eval('#topo .fa-pane[data-algo="128"] .fa-half', hs => hs.filter(h => h.dataset.a === 'A' && h.dataset.b === 'B').map(h => h.getAttribute('class')));
    check(sameJson(halves, ['fa-half fa-pruned', 'fa-half fa-ok']), `a one-way link is drawn half solid, half dashed (${halves.join(' | ')})`);

    const tipOf = sel => page.$eval(sel, el => {
      const b = el.getBoundingClientRect();
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 }));
      return document.getElementById('topoTip').textContent.replace(/\s+/g, ' ').trim();
    });
    const linkSel = (algo, a, b) => `#topo .fa-link[data-algo="${algo}"][data-a="${a}"][data-b="${b}"]`;
    const tips = {
      ab128: await tipOf(linkSel(128, 'A', 'B')),
      bc130: await tipOf(linkSel(130, 'B', 'C')),
      bc131: await tipOf(linkSel(131, 'B', 'C')),
      cd129: await tipOf(linkSel(129, 'C', 'D')),
      ad128: await tipOf(linkSel(128, 'A', 'D')),
      ab129: await tipOf(linkSel(129, 'A', 'B')),
    };
    check(/A→B pruned: A x has FA affinities 5 \(exclude 5\)/.test(tips.ab128) && /B→A usable · igp metric 11/.test(tips.ab128) && /only B→A/.test(tips.ab128),
      `link tooltip gives the exclude reason and the usable direction's metric (${tips.ab128})`);
    check(/B y has FA affinities 1 \(include all 1;2\)/.test(tips.bc130), `include-all reason (${tips.bc130})`);
    check(/C→B pruned: C y is in excluded SRLG red/.test(tips.bc131) && /B→C usable/.test(tips.bc131), `SRLG exclusion prunes one direction (${tips.bc131})`);
    check(/D is not in algo 129 \(process 1\)/.test(tips.cd129), `membership reason (${tips.cd129})`);
    check(/A w is in IGP process 2, which does not define algo 128/.test(tips.ad128), `IGP process reason (${tips.ad128})`);
    check(/A x has FA affinities 5 \(include any 1;2\)/.test(tips.ab129) && /te metric 21/.test(tips.ab129), `include-any reason and te metric (${tips.ab129})`);
    const nodeTip = await tipOf('#topo .fa-node[data-algo="128"][data-name="A"]');
    check(/Algo 128 process 1 · SID 17001/.test(nodeTip) && /Algo 131 process 1/.test(nodeTip), `node tooltip lists its algorithms and Flex-Algo SIDs (${nodeTip})`);

    const ghosts = await page.$$eval('#topo .fa-node.ghost', ns => ns.map(n => `${n.dataset.algo}:${n.dataset.name}`));
    check(sameJson(ghosts, ['129:D', '130:D', '131:D']), `nodes outside an algorithm are drawn as ghosts (${ghosts.join(', ')})`);
    const pillars = await page.$$eval('#topo .fa-pillar', ps => ps.map(p => p.dataset.name).sort().join(''));
    check(pillars === 'AAAABBBBCCCCD', `pillars join each member node's copies across panes; D only links the baseline to 128 (${pillars})`);
    check(!(await page.$('#topoDirectional')) && !(await page.$('#topoGroupScale')) && Boolean(await page.$('#topoPaneGap')) && Boolean(await page.$('#topoCurve')),
      '2D-only controls are hidden; Pane spacing and Curvature are shown');

    const nodeAt = (algo, n) => page.$eval(`#topo .fa-node[data-algo="${algo}"][data-name="${n}"]`, g => g.getAttribute('transform').match(/translate\(([-\d.e]+),([-\d.e]+)\)/).slice(1).map(Number));
    const a0 = await nodeAt(0, 'A');
    const a128 = await nodeAt(128, 'A');
    await page.$eval('#topoPaneGap', el => { el.value = '2'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    const a128wide = await nodeAt(128, 'A');
    check(sameJson(await nodeAt(0, 'A'), a0) && Math.abs((a128wide[1] - a0[1]) / (a128[1] - a0[1]) - 2) < 1e-6 && a128wide[0] === a128[0],
      'Pane spacing 2× doubles the vertical gap between panes; the baseline stays put');
    const sceneTf = () => page.$eval('#topo .fa-scene', g => g.getAttribute('transform'));
    const panned = await dragBackground(page, sceneTf);
    check(panned.before !== panned.after && sameJson(await nodeAt(0, 'A'), a0), `dragging outside the panes pans without rotating (${panned.before} → ${panned.after})`);
    const plane = await page.evaluate(() => {
      const s = document.getElementById('topo').getBoundingClientRect();
      return [...document.querySelectorAll('#topo .fa-node circle')].map(p => p.getBoundingClientRect())
        .map(({ x, y, width, height }) => ({ x, y, width, height }))
        .find(r => r.y + r.height / 2 > s.y + 30 && r.y + r.height / 2 < Math.min(s.y + s.height, innerHeight) - 30 && r.x + r.width / 2 > s.x && r.x + r.width / 2 < s.x + s.width - 120);
    });
    await page.mouse.move(plane.x + plane.width / 2, plane.y + plane.height / 2);
    await page.mouse.down();
    await page.mouse.move(plane.x + plane.width / 2 + 100, plane.y + plane.height / 2 - 20, { steps: 5 });
    await page.mouse.up();
    const a0rot = await nodeAt(0, 'A');
    check(dist2(a0rot, a0) > 1 && sameJson(await page.$$eval('#topo .fa-pane-label', ls => ls.map(l => l.textContent)), labels), 'dragging a pane rotates the scene without changing membership');
    await page.click('#topoFlex3d');
    await page.click('#topoFlex3d');
    const again = await basePane();
    check(['B', 'C', 'D'].every(n => Math.abs((again[n][0] - again.A[0]) - (start3d[n][0] - start3d.A[0])) < 1e-6 && Math.abs((again[n][1] - again.A[1]) - (start3d[n][1] - start3d.A[1])) < 1e-6),
      'ticking 3D Flex-Algo again resets the rotation to the 2D plot orientation');

    await page.$eval('#topo .fa-node[data-algo="128"][data-name="A"]', el => el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    const hl = await page.evaluate(() => [document.getElementById('topo').classList.contains('fa-hover'), [...document.querySelectorAll('#topo .fa-node.hl')].map(n => n.dataset.name).join(''), document.querySelectorAll('#topo .fa-pillar.hl').length]);
    check(hl[0] && hl[1] === 'AAAAA' && hl[2] === 4, `hovering a node highlights its copies and pillars on every pane (${hl.join(', ')})`);
    await page.$eval('#topo .fa-node[data-algo="128"][data-name="A"]', el => el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })));

    const baseline = await page.evaluate(() => {
      const panes = [...document.querySelectorAll('#topo .fa-pane')];
      const base = panes[0];
      return [base.dataset.algo, base.querySelectorAll('.fa-node:not(.ghost)').length, base.querySelectorAll('.fa-half.fa-pruned').length, document.getElementById('topoAlgo0').checked];
    });
    check(sameJson(baseline, ['0', 4, 0, true]), `the baseline is on by default, bottom-most, with every node and link usable (${baseline.join(', ')})`);
    await page.click('.fa-chip input[data-algo="130"]');
    await page.click('#topoAlgo0');
    const shown = await page.$$eval('#topo .fa-pane', ps => ps.map(p => p.dataset.algo));
    check(sameJson(shown, ['128', '129', '131']), `pane chips hide algo 130 and the baseline (${shown.join(', ')})`);
    await page.click('#topoAlgo0');
    check((await page.$eval('#topo .fa-pane', p => p.dataset.algo)) === '0', 'ticking the baseline again puts it back at the bottom');
    await page.click('#topoFlex3d');
    check(!(await page.$('#topo .fa-pane')) && Boolean(await page.$('#topoDirectional')) && (await page.$$('#topo .node')).length === 4, 'unticking 3D Flex-Algo restores the 2D graph');
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 7b2. The Curvature slider bends the parallel-circuit fans in the 3D Flex-Algo panes.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeFlexAlgoDb({ parallel: true }));
    check(!err, `flex-algo fixture with parallel A–B circuits loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    await page.click('#topoFlex3d');
    const faBows = async v => {
      await page.$eval('#topoCurve', (el, x) => { el.value = String(x); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
      return page.$$eval('#topo .fa-link[data-algo="0"]', ls => ls.map(l => {
        const [ax, ay, cx, cy, bx, by] = l.getAttribute('d').match(/-?[\d.]+(?:e-?\d+)?/g).map(Number);
        return Math.round(Math.hypot(cx - (ax + bx) / 2, cy - (ay + by) / 2) * 10) / 10;
      }));
    };
    const bow1 = await faBows(1);
    const bow2 = await faBows(2);
    const bow0 = await faBows(0);
    check(bow1.length === 5 && bow1.filter(b => b > 1).length === 2 && bow2.every((b, k) => Math.abs(b - 2 * bow1[k]) < 0.3) && bow0.every(b => b === 0),
      `3D Flex-Algo: Curvature scales the A–B fan and 0 draws it straight (bows ${bow1.join('/')} → ${bow2.join('/')} → ${bow0.join('/')})`);
    const faDash = () => page.evaluate(() => {
      const dash = sel => [...document.querySelectorAll(sel)].map(e => getComputedStyle(e).strokeDasharray);
      return {
        okMulti: dash('#topo .fa-pane[data-algo="0"] .fa-half.fa-ok.multi'),
        okSingle: dash('#topo .fa-half.fa-ok:not(.multi)'),
        prunedMulti: dash('#topo .fa-half.fa-pruned.multi'),
      };
    });
    const faTip = () => page.$eval('#topo .fa-link[data-algo="0"][data-a="A"][data-b="B"]', el => {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      return document.getElementById('topoTip').textContent.replace(/\s+/g, ' ').trim();
    });
    const faTip0 = await faTip();
    check(/2 parallel circuits/.test(faTip0) && /A x ↔ B x/.test(faTip0) && /A v ↔ B v/.test(faTip0) && (faTip0.match(/A→B/g) || []).length === 2,
      `3D Flex-Algo at curvature 0: hovering a dashed link lists all its parallel circuits (${faTip0})`);
    const fd0 = await faDash();
    check(fd0.okMulti.length === 4 && fd0.okMulti.every(d => d === '10px, 6px') && fd0.okSingle.every(d => d === 'none') && fd0.prunedMulti.length > 0 && fd0.prunedMulti.every(d => d === '4px, 4px'),
      `3D Flex-Algo at curvature 0: usable parallel circuits are dashed, single links solid, pruned ones keep their own dashes ${JSON.stringify({ okMulti: fd0.okMulti, pruned: [...new Set(fd0.prunedMulti)] })}`);
    await faBows(1);
    check((await faDash()).okMulti.every(d => d === 'none'), '3D Flex-Algo: curved parallel circuits are solid');
    const faTip1 = await faTip();
    check(!/parallel circuits/.test(faTip1) && (faTip1.match(/↔/g) || []).length === 1, `3D Flex-Algo: a curved parallel circuit shows only itself (${faTip1})`);
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 7c. L1 / L3 panes: L1 at the bottom, L3 above, L1 routes from actual hops, path hops or lowest metric.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeL1Db());
    check(!err, `L1 fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    check(Boolean(await page.$('#topoL1')) && !(await page.$('#topo .fa-pane')), '3D L1/L3 is offered and off by default');
    await page.click('#topoL1');
    const panes = await page.$$eval('#topo .fa-pane', ps => ps.map(p => `${p.dataset.layer}: ${p.querySelector('.fa-pane-label').textContent}`));
    check(sameJson(panes, ['l1: L1 · 5 nodes · 6 links · 5 carry L3 circuits', 'l3: L3 · 4 nodes · 5 circuits · 3 over L1']),
      `the L1 pane is at the bottom and the L3 pane above it (${panes.join(' | ')})`);
    const pillars = await page.$$eval('#topo .fa-pillar', ps => ps.map(p => `${p.dataset.name}/${p.dataset.l1}`).sort().join(' '));
    check(pillars === 'A/la B/lb C/lc D/ld', `pillars join each L3 node to its L1 node (${pillars})`);
    const xy = sel => page.$eval(sel, g => g.getAttribute('transform').match(/translate\(([-\d.e]+),([-\d.e]+)\)/).slice(1).map(Number));
    const [la, a, lx] = [await xy('#topo .l1-node[data-l1="la"]'), await xy('#topo .l3-node[data-name="A"]'), await xy('#topo .l1-node[data-l1="lx"]')];
    check(Math.abs(la[0] - a[0]) < 1e-6 && la[1] > a[1] && lx.every(Number.isFinite) && dist2(lx, la) > 20,
      `L1 nodes sit under their site's L3 nodes; lx, with no location, is placed along its links (la ${la.map(v => v.toFixed(0))}, lx ${lx.map(v => v.toFixed(0))})`);
    const wire = name => page.$$eval('#topo .l1-link', (ls, n) => ls.findIndex(l => l.dataset.a + l.dataset.b === n), name);
    const adPath = await page.$eval(`#topo .l1-wire[data-i="${await wire('lald')}"]`, p => p.getAttribute('d'));
    check((adPath.match(/L/g) || []).length === 2, `an L1 link with a waypoint is drawn through it in the geographic layout (${adPath.slice(0, 60)})`);
    const cdCls = await page.$eval(`#topo .l1-wire[data-i="${await wire('lcld')}"]`, p => p.getAttribute('class'));
    check(/idle/.test(cdCls) && /inactive/.test(cdCls), `a down L1 link carrying nothing is drawn idle and inactive (${cdCls})`);

    const tipOf = sel => page.$eval(sel, el => {
      const b = el.getBoundingClientRect();
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 }));
      return document.getElementById('topoTip').textContent.replace(/\s+/g, ' ').trim();
    });
    const circuitSel = i => `#topo .l3-link[data-i="${i}"]`;
    const tips = [await tipOf(circuitSel(0)), await tipOf(circuitSel(1)), await tipOf(circuitSel(2)), await tipOf(circuitSel(3)), await tipOf(circuitSel(4))];
    check(/L1 circuit c1 · 2 L1 links, metric 2 Route la → lb → lc ?Lowest L1 Metric route/.test(tips[0]), `without hops an L1 circuit takes the lowest-metric route (${tips[0]})`);
    check(/L1 circuit c2 · 2 L1 links, metric 4 Route la → lx → lc ?Route from the L1 circuit path hops/.test(tips[1]),
      `path hops are followed, gaps filled by the lowest-metric route, and L1 ports match in either order (${tips[1]})`);
    check(/L1 circuit c3 · 1 L1 link, metric 20 Route la → ld ?Route from ActualL1CircuitPathHops/.test(tips[2]), `actual hops win over configured hops (${tips[2]})`);
    check(/No L1 circuit: L3 only/.test(tips[3]) && /L1 circuit not found for lb p9 ↔ ld p9/.test(tips[4]), `L3-only and unmatched circuits are reported (${tips[3]} | ${tips[4]})`);
    const abTip = await tipOf(`#topo .l1-link[data-i="${await wire('lalb')}"]`);
    check(/Carries 1 L3 circuit over 1 L1 circuit: A ↔ C/.test(abTip), `an L1 link tooltip lists the L3 circuits it carries (${abTip})`);
    const lxTip = await tipOf('#topo .l1-node[data-l1="lx"]');
    check(/No L3 node attached/.test(lxTip) && /2 L1 links · 1 L3 circuit routed over it/.test(lxTip), `L1 node tooltip (${lxTip})`);

    const hover = async (sel, fn) => {
      await page.$eval(sel, el => el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
      const out = await page.evaluate(fn);
      await page.$eval(sel, el => el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })));
      return out;
    };
    const lit = () => ({
      wires: [...document.querySelectorAll('#topo .l1-link.hl')].map(l => l.dataset.a + l.dataset.b).sort().join(' '),
      circuits: [...document.querySelectorAll('#topo .l3-link.hl')].map(l => l.dataset.i).join(' '),
      pillars: document.querySelectorAll('#topo .fa-pillar.hl').length,
    });
    const onAc2 = await hover(circuitSel(1), lit);
    check(onAc2.wires === 'lalx lxlc' && onAc2.circuits === '1' && onAc2.pillars === 2, `hovering an L3 circuit lights its L1 route and end pillars ${JSON.stringify(onAc2)}`);
    const onAb = await hover(`#topo .l1-link[data-i="${await wire('lalb')}"]`, lit);
    check(onAb.circuits === '0' && onAb.wires === 'lalb', `hovering an L1 link lights the L3 circuits riding it ${JSON.stringify(onAb)}`);
    const onA = await hover('#topo .l3-node[data-name="A"]', lit);
    check(onA.wires === 'lalb lald lalx lblc lxlc' && onA.circuits === '0 1 2 3', `hovering an L3 node lights its circuits and their L1 routes ${JSON.stringify(onA)}`);
    check(!(await page.evaluate(() => document.getElementById('topo').classList.contains('fa-hover'))), 'moving away clears the highlight');

    const laBefore = await xy('#topo .l1-node[data-l1="la"]');
    const panned = await dragBackground(page, () => page.$eval('#topo .fa-scene', g => g.getAttribute('transform')));
    check(panned.before !== panned.after && sameJson(await xy('#topo .l1-node[data-l1="la"]'), laBefore), `L1/L3: dragging outside the panes pans without rotating (${panned.after})`);

    await page.type('#filterText', 'lx');
    const dims = await page.$$eval('#topo .l1-node', ns => ns.filter(n => n.classList.contains('dim')).map(n => n.dataset.l1).join(''));
    check(dims === 'lalblcld', `the row filter matches L1 nodes by name (${dims} dimmed)`);
    await page.$eval('#filterText', el => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });

    await page.click('#topoFlex3d');
    const toFlex = await page.evaluate(() => [document.getElementById('topoL1').checked, [...document.querySelectorAll('#topo .fa-pane')].map(p => p.dataset.algo).join()]);
    check(!toFlex[0] && toFlex[1] === '0,128', `ticking 3D Flex-Algo unticks 3D L1/L3 (${toFlex.join(' · ')})`);
    await page.click('#topoL1');
    check(!(await page.$eval('#topoFlex3d', el => el.checked)) && (await page.$$('#topo .l1-node')).length === 5, 'ticking 3D L1/L3 unticks 3D Flex-Algo');
    await page.click('#topoL1');
    check(!(await page.$('#topo .fa-pane')) && (await page.$$('#topo .node')).length === 4, 'unticking 3D L1/L3 restores the 2D graph');
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 7e. A geographic layout is offered when only some nodes have a location; otherwise the note says why not.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makePartialGeoDb());
    check(!err, `partial geo fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    const opts = await page.$$eval('#topoLayout option', os => os.map(o => o.value));
    const note = await page.$eval('#topoNote', n => n.textContent);
    const pos = await nodePositions(page);
    check(sameJson(opts, ['geo', 'force']) && /longitude\/latitude \(2 of 3 nodes; 1 in rings at their site's location across 1 site\)\. 1 node without a longitude\/latitude is drawn in a ring per site \(1 site with no location\)/.test(note),
      `Geographic is offered when one node has no location, which the force layout places (${opts.join(', ')}; ${note.slice(0, 140)})`);
    check(pos.B[0] > pos.A[0] && pos.B[1] > pos.A[1] && pos.N.every(Number.isFinite), `located nodes keep their geography and N is placed (${JSON.stringify(pos)})`);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    if (existsSync(samplePlan)) {
      await upload(page, samplePlan);
      await page.click('[data-tab="topology"]');
      const sampleNote = await page.$eval('#topoNote', n => n.textContent);
      check(/No geographic layout: none of the 9 nodes has a Longitude and Latitude, and the plan has no sites/.test(sampleNote), `a plan without coordinates explains why Geographic is missing (${sampleNote.slice(0, 160)})`);
    }
    await page.close();
  }

  // 7g. Geographic: a member far from its site is tethered outside its halo; 0, 0 counts as no location.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeGeoOutlierDb());
    check(!err, `geo outlier fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    const pos = await nodePositions(page);
    const halos = await siteHalos(page);
    const tethers = await page.$$eval('#topo .site-tether', ls => ls.map(l => ['x1', 'y1', 'x2', 'y2'].map(a => Number(l.getAttribute(a)))));
    const sa = halos['SA (2)'];
    const sb = halos['SB (2)'];
    const d = (p, c) => Math.hypot(p[0] - c.x, p[1] - c.y);
    check(Math.abs(d(pos.A1, sa)) < 1e-6 && Math.abs(sa.r - 26) < 1e-6 && tethers.length === 2 && d(tethers[0], { x: pos.A2[0], y: pos.A2[1] }) < 1e-6
      && Math.abs(d(tethers[0].slice(2), sa) - sa.r) < 1e-6,
    `a member far from its site keeps its longitude/latitude outside the halo, tethered to it (${tethers.length} tethers)`);
    check(Math.abs(d(pos.B1, sb) - 40) < 1e-6 && Math.abs(d(pos.Z, sb) - 40) < 1e-6, 'a node at 0, 0 counts as unlocated and rings its site');
    const sc = halos['SC (1)'];
    const zoomT = await page.$eval('#topo > g', g => g.getAttribute('transform'));
    check(sc && Number.isFinite(sc.x) && Math.abs(sc.r - 26) < 1e-6 && !/NaN/.test(zoomT), `a site whose only member is far away keeps a small halo at its location, and Fit stays finite (${zoomT})`);
    const note = await page.$eval('#topoNote', n => n.textContent);
    check(/\(5 of 5 nodes; 3 in rings at their site's location across 3 sites; 2 outside their site's halo, being far from it\)/.test(note), `the note counts outliers (${note.slice(0, 150)})`);
    const tip = await page.$eval('#topo .node[data-name="A2"] circle', el => {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      return document.getElementById('topoTip').textContent.replace(/\s+/g, ' ').trim();
    });
    check(/Position: own longitude\/latitude, outside the halo of site SA, which is far away/.test(tip), `an outlier's tooltip explains its position (${tip})`);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 7f. Nodes without X/Y whose site has no location form a rigid ring per site in plot and force-directed layouts.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeFloatingSiteDb());
    check(!err, `floating site fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    const radii = async () => {
      const pos = await nodePositions(page);
      const halos = await siteHalos(page);
      const s1 = halos['S1 (3)'];
      return { pos, halos, r: ['A1', 'A2', 'A3'].map(m => Math.hypot(pos[m][0] - s1.x, pos[m][1] - s1.y)) };
    };
    const ring = (r, want) => r.every(v => Math.abs(v - want) < 0.5);
    const first = await radii();
    const { pos } = first;
    let { halos, r } = first;
    const note = await page.$eval('#topoNote', n => n.textContent);
    const s2 = halos['S2 (2)'];
    check(sameJson(Object.keys(halos).sort(), ['S1 (3)', 'S2 (2)']) && ring(r, 40) && s2.y > pos.C[1] && Math.abs(s2.x - pos.C[0] - 2 * (s2.y - pos.C[1])) < 1e-6
      && Math.abs(pos.B1[0] - s2.x - 40) < 1e-6 && Math.abs(pos.B1[1] - s2.y) < 1e-6 && Math.abs(pos.B2[0] - s2.x + 40) < 1e-6,
    `plot layout: S1 floats; S2 rings around B1's X/Y with B1 on its own side (${Object.keys(halos).join(', ')}; radii ${r.map(v => v.toFixed(1))})`);
    check(/\(3 of 6 nodes; 2 in rings at their site's location across 1 site\)\. 3 nodes without X\/Y are drawn in a ring per site \(1 site with no location\), which the force layout moves as one\./.test(note), `plot note counts the floating rings (${note.slice(0, 190)})`);
    const tip = await page.$eval('#topo .node[data-name="A1"] circle', el => {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      return document.getElementById('topoTip').textContent.replace(/\s+/g, ' ').trim();
    });
    check(/Position: ring of site S1, which has no location; placed by the force layout/.test(tip), `the node tooltip says how it was placed (${tip})`);
    await page.$eval('#topoGroupScale', el => { el.value = '2'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    ({ r } = await radii());
    check(ring(r, 80), `Group size 2× doubles a floating ring (${r.map(v => v.toFixed(1))})`);
    const box = await (await page.$('#topo .node[data-name="A1"] circle')).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 90, { steps: 8 });
    await page.mouse.up();
    await new Promise(res => setTimeout(res, 400));
    const moved = await radii();
    check(ring(moved.r, 80) && Math.hypot(moved.pos.A1[0] - pos.A1[0], moved.pos.A1[1] - pos.A1[1]) > 30, `dragging a member moves its ring as one (${moved.r.map(v => v.toFixed(1))})`);

    await page.select('#topoLayout', 'force');
    ({ halos, r } = await radii());
    check(sameJson(Object.keys(halos).sort(), ['S1 (3)', 'S2 (2)']) && ring(r, 80), `force-directed layout rings the nodes without a plot position (${Object.keys(halos).join(', ')}; radii ${r.map(v => v.toFixed(1))})`);
    await page.$eval('#topoGroupScale', el => { el.value = '0'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    const grouped = Object.keys(await nodePositions(page)).sort();
    check(sameJson(grouped, ['C', 'site:S1', 'site:S2']), `Group size 0 in force-directed draws one node per floating site (${grouped.join(', ')})`);
    await page.$eval('#topoGroupScale', el => { el.value = '1'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 7d. The us_wan_L1 example: L1 circuits without hops are routed over the L1 links.
  if (existsSync(join(root, 'us_wan_L1.txt'))) {
    const { page, events } = await openPage(browser);
    const err = await upload(page, join(root, 'us_wan_L1.txt'));
    check(!err, `us_wan_L1 loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    await page.click('#topoL1');
    const labels = await page.$$eval('#topo .fa-pane-label', ls => ls.map(l => l.textContent));
    check(sameJson(labels, ['L1 · 12 nodes · 16 links · 16 carry L3 circuits', 'L3 · 33 nodes · 50 circuits · 17 over L1']), `us_wan_L1 panes (${labels.join(' | ')})`);
    const tip = await page.$eval('#topo .l3-link[data-a="cr1.chi"][data-b="cr2.sea"]', el => {
      const b = el.getBoundingClientRect();
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 }));
      return document.getElementById('topoTip').textContent.replace(/\s+/g, ' ').trim();
    });
    check(/Route chi → kcy → slc → sea/.test(tip), `us_wan_L1: chi–sea, with no direct L1 link, rides chi → kcy → slc → sea (${tip})`);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 8. Fixed layouts space out circuits: parallel fans, node avoidance, near-overlap separation.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makeSpreadDb());
    check(!err, `spread fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    const { nodes, links } = await readCurves(page);
    const minDist = (pts, [x, y]) => pts.reduce((m, p) => Math.min(m, Math.hypot(p[0] - x, p[1] - y)), Infinity);
    const ab = links.find(l => l.ends === 'A-B');
    check(minDist(ab.pts, nodes.M) >= 23, `a link that would cross another node bows around it (closest approach to M: ${minDist(ab.pts, nodes.M).toFixed(1)})`);

    const [ax, ay] = nodes.A;
    const [mx, my] = nodes.M;
    const len = Math.hypot(mx - ax, my - ay);
    const peaks = links.filter(l => l.ends === 'A-M').map(l => {
      const [px, py] = l.pts[20];
      return Math.round(((mx - ax) * (py - ay) - (my - ay) * (px - ax)) / len);
    }).sort((a, b) => a - b);
    const gaps = peaks.slice(1).map((p, i) => p - peaks[i]);
    check(peaks.length === 6 && new Set(peaks).size === 6 && gaps.every(g => g >= 5) && peaks[5] - peaks[0] <= 0.8 * len + 1,
      `six parallel circuits fan out evenly within the link length (peaks ${peaks.join(', ')}; length ${Math.round(len)})`);

    const cb = links.find(l => l.ends === 'B-C');
    const db = links.find(l => l.ends === 'B-D');
    const sep = Math.hypot(cb.pts[20][0] - db.pts[20][0], cb.pts[20][1] - db.pts[20][1]);
    const straightSep = Math.hypot((nodes.C[0] - nodes.D[0]) / 2, (nodes.C[1] - nodes.D[1]) / 2);
    check(sep >= straightSep + 10, `near-overlapping links are pushed apart (midpoints ${sep.toFixed(1)} apart vs ${straightSep.toFixed(1)} if straight)`);

    const box = await (await page.$('#topo .node[data-name="M"] circle')).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + 160, { steps: 5 });
    await page.mouse.up();
    await new Promise(r => setTimeout(r, 300));
    const moved = await readCurves(page);
    const ab2 = moved.links.find(l => l.ends === 'A-B');
    const straight = ab2.pts.every(([x, y]) => Math.abs(((moved.nodes.B[0] - moved.nodes.A[0]) * (y - moved.nodes.A[1]) - (moved.nodes.B[1] - moved.nodes.A[1]) * (x - moved.nodes.A[0])) / Math.hypot(moved.nodes.B[0] - moved.nodes.A[0], moved.nodes.B[1] - moved.nodes.A[1])) < 0.5);
    check(straight, 'after dragging M out of the way, A–B is recomputed as a straight line');
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 9. Topology honours each plot layout's UtilizationColors.
  {
    const { page, events } = await openPage(browser);
    const err = await upload(page, await makePaletteDb());
    check(!err, `palette fixture loads${err ? `: ${err}` : ''}`);
    await page.click('[data-tab="topology"]');
    let pal = await readPalette(page);
    check(sameJson(pal.edges, ['#111111', '#222222', '#444444', '#555555', 'u-none']),
      `Default layout colours links by its Design UtilizationColors ranges, ignoring the Weathermap row (${pal.edges.join(', ')})`);
    const palHalves = await readHalves(page, 3);
    check(palHalves && palHalves.a === '#555555' && palHalves.b === 'u-none', `directional halves use the palette too (da: ${palHalves?.a}/${palHalves?.b})`);
    check(sameJson(pal.legend.slice(0, 6), [['<30%', 'rgb(17, 17, 17)'], ['30–<50%', 'rgb(34, 34, 34)'], ['50–<80%', 'rgb(51, 51, 51)'], ['80–<100%', 'rgb(68, 68, 68)'], ['≥100%', 'rgb(85, 85, 85)'], ['no data', 'rgb(58, 74, 102)']]),
      `legend shows the layout's ranges and colours (${pal.legend.map(l => l[0]).join(', ')})`);
    check(/UtilizationColors of plot layout Default \(Design\)/.test(await page.$eval('#topoNote', el => el.textContent)), 'note names the palette source');

    await page.select('#topoLayout', 'plot:Alt');
    pal = await readPalette(page);
    check(sameJson(pal.edges, ['#aa0000', '#aa0000', '#00aa00', '#00aa00', 'u-none']) && sameJson(pal.legend.slice(0, 2).map(l => l[0]), ['<60%', '≥60%']),
      `each plot layout uses its own palette (Alt: ${pal.edges.join(', ')})`);
    await page.select('#topoLayout', 'plot:Bad');
    pal = await readPalette(page);
    check(sameJson(pal.edges, ['u-low', 'u-mid', 'u-high', 'u-crit', 'u-none']) && !/UtilizationColors/.test(await page.$eval('#topoNote', el => el.textContent)),
      `a malformed palette falls back to the built-in bands (${pal.edges.join(', ')})`);
    await page.select('#topoLayout', 'force');
    pal = await readPalette(page);
    check(pal.edges[0] === '#111111', 'force-directed uses the palette of its Default basis layout');

    await page.select('#topoLayout', 'plot:Default');
    const box = await (await page.$('#topo .node[data-name="A"] circle')).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const hl = await page.$$eval('#topo .edge.hl', es => es.map(e => getComputedStyle(e).stroke));
    check(hl.length === 3 && hl.every(s => s === 'rgb(0, 229, 255)'), 'hover highlight still overrides palette colours');
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  }

  // 10. Malformed and malicious archives are rejected with a clear message.
  {
    const { page } = await openPage(browser);
    const bomb = join(work, 'bomb.pln');
    writeFileSync(bomb, makeZip('network.db', Buffer.alloc(8 * 1024 * 1024), { declaredSize: 1024 }));
    check(/declared size/.test(await upload(page, bomb) || ''), 'zip entry expanding past its declared size is rejected');

    const badCrc = join(work, 'badcrc.pln');
    writeFileSync(badCrc, makeZip('network.db', Buffer.from('SQLite format 3\0hello'), { crc: 1234 }));
    check(/CRC/.test(await upload(page, badCrc) || ''), 'zip entry with a wrong CRC is rejected');

    const noDb = join(work, 'nodb.pln');
    writeFileSync(noDb, makeZip('readme.txt', Buffer.from('hi')));
    check(/No network\.db/.test(await upload(page, noDb) || ''), 'archive without network.db is rejected');

    const wrongExt = join(work, 'plan.exe');
    writeFileSync(wrongExt, 'MZ');
    check(/Unsupported file type/.test(await upload(page, wrongExt) || ''), 'disallowed file extension is rejected');

    const garbage = join(work, 'garbage.pln');
    writeFileSync(garbage, 'not a plan');
    check(/Unrecognised file format/.test(await upload(page, garbage) || ''), 'unknown content is rejected by magic-byte check');
    await page.close();
  }

  // 11. Text (.txt) plan files load into the same views as the .pln.
  if (existsSync(sampleText) && existsSync(samplePlan)) {
    const snapshot = async page => {
      const out = {};
      for (const tab of TABS) {
        await page.click(`[data-tab="${tab}"]`);
        out[tab] = await page.evaluate(() => ({
          rows: document.querySelectorAll('#view tbody tr').length,
          nodes: document.querySelectorAll('#topo .node').length,
          edges: document.querySelectorAll('#topo .edge').length,
          text: document.querySelector('#view').innerText,
        }));
      }
      return out;
    };
    const { page: pp } = await openPage(browser);
    await upload(pp, samplePlan);
    const fromPln = await snapshot(pp);
    await pp.close();

    const { page, events } = await openPage(browser);
    const err = await upload(page, sampleText);
    check(!err, `text plan sample loads${err ? `: ${err}` : ''}`);
    const meta = await page.evaluate(() => document.getElementById('fileMeta').textContent);
    check(/plan format 8\.0\.-1 \(text\)/.test(meta), `text plan reports its Network version (${meta})`);
    const fromTxt = await snapshot(page);
    const counts = TABS.map(t => `${t} ${fromTxt[t].rows}/${fromPln[t].rows}`);
    check(TABS.every(t => fromTxt[t].rows === fromPln[t].rows && fromTxt[t].nodes === fromPln[t].nodes && fromTxt[t].edges === fromPln[t].edges),
      `every tab shows the same rows, nodes and links as the .pln (${counts.join(', ')})`);
    const textTabs = TABS.filter(t => !['overview', 'raw', 'topology'].includes(t));
    const differ = textTabs.filter(t => fromTxt[t].text !== fromPln[t].text);
    check(differ.length === 0, `table views render identical text to the .pln (${textTabs.length - differ.length}/${textTabs.length}${differ.length ? `; differ: ${differ.join(', ')}` : ''})`);
    await page.click('[data-tab="demands"]');
    const flowChart = await readFlowChart(page);
    check(sameJson(flowChart.leaves, ['R1', 'R4', 'R5', 'R8', 'R9']) && Object.keys(flowChart.flows).length === 12,
      `text plan demand chart matches the .pln (${flowChart.leaves.join(', ')}; ${Object.keys(flowChart.flows).length} flows)`);
    check(events.requests.length === 0, 'text plan makes no network requests');
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);
    await page.close();
  } else {
    console.log(`SKIP  text plan sample not found at ${sampleText} (set PLAN_TEXT_FILE)`);
  }

  // 12. Hostile, quirky and malformed text plans.
  {
    const { page, events } = await openPage(browser);
    const evil = '"evil""]; DROP TABLE Nodes; --"';
    const hostile = join(work, 'hostile.txt');
    writeFileSync(hostile, [
      '\uFEFF# exported by a test',
      '<Nodes>',
      'Name\tSite\tActive\tName',
      `R1${XSS}\t"><svg onload="window.__xss=1">\tT\tdup`,
      '100\t\tT\t',
      '',
      `<${evil}>`,
      `<svg onload=window.__xss=1>\tx" onmouseover="window.__xss=1`,
      `${XSS}\t2`,
      '',
      '<nodes>',
      'Name\tIPAddress',
      'R3\t1.1.1.3',
      '',
      '<Circuits>',
      'Name\tNodeA\tInterfaceA\tNodeB\tInterfaceB\tCapacity',
      `c1\tR1${XSS}\tGi0\t100\tGi1\t1000`,
      '',
    ].join('\r\n'));
    const err = await upload(page, hostile);
    check(!err, `hostile text plan loads${err ? `: ${err}` : ''}`);
    await visitAllTabs(page);
    check(await page.evaluate(() => !window.__xss), 'hostile text plan content never executes');
    await page.click('[data-tab="nodes"]');
    const nodes = await page.$$eval('#nodes-wrap tbody tr td:first-child', tds => tds.map(td => td.textContent));
    check(nodes.length === 3 && nodes.includes('100') && nodes.includes('R3'),
      `repeated <Table> sections merge case-insensitively (${nodes.join(' | ')})`);
    await page.click('[data-tab="raw"]');
    const evilBtn = await page.$('[data-action="raw-select"][data-name^="\\"evil"]');
    if (evilBtn) await evilBtn.click();
    const rawRows = await page.evaluate(() => document.querySelectorAll('#raw-wrap tbody tr').length);
    check(Boolean(evilBtn) && rawRows === 1, 'text table with a hostile name is created and queried safely');
    await page.click('[data-action="raw-select"][data-name="Nodes"]');
    const cols = await page.$$eval('#raw-wrap thead th', ths => ths.map(th => th.dataset.col));
    check(sameJson(cols, ['Name', 'Site', 'Active', 'Name_2', 'IPAddress']), `duplicate header names get a suffix (${cols.join(', ')})`);
    await checkNoCsp(page);
    check(events.errors.length === 0, `no page errors ${events.errors.join(' | ')}`);

    const orphan = join(work, 'orphan.txt');
    writeFileSync(orphan, '# comment\n<Nodes>\nName\nR1\n\nR2 without a table\n');
    check(/outside a <Table> section/.test(await upload(page, orphan) || ''), 'text plan rows outside a table are rejected');
    const badUtf8 = join(work, 'latin1.txt');
    writeFileSync(badUtf8, Buffer.concat([Buffer.from('<Nodes>\nName\nR'), Buffer.from([0xff, 0xfe, 0x0a])]));
    check(/not valid UTF-8/.test(await upload(page, badUtf8) || ''), 'text plan with invalid UTF-8 is rejected');
    const notPlan = join(work, 'notes.txt');
    writeFileSync(notPlan, 'just some notes\n<Nodes>\n');
    check(/Unrecognised file format/.test(await upload(page, notPlan) || ''), 'a .txt that is not a plan is rejected');
    await page.close();
  }
} finally {
  await browser.close();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
