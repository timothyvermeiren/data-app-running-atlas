(function () {
  'use strict';

  // Timothy’s Running Atlas — a geography-first Tableau data app.
  // Queries the published "Garmin" datasource LIVE (activities, then route polylines per year).
  // All maps are hand-rolled SVG/Canvas on vendored Natural Earth borders (window.GEO_DATA): no network.

  var root = document.getElementById('app');
  var tipEl = document.getElementById('tip');
  var DS_CAPTION = 'Garmin';
  var RUN_TYPES = ['running', 'trail_running', 'treadmill_running'];
  var MIN_HR = 40;
  var NULL_MARK = '—';
  var R_EARTH = 6371.0088;
  var TILE_Z = 14;
  var SVGNS = 'http://www.w3.org/2000/svg';
  var C = { blue: '#1f6fd1', blueDark: '#0f3f80', grey: '#b8c0c9', greyMid: '#8a96a3', land: '#e9edf1',
            sea: '#f6f8fb', ink: '#1d2733', night: '#0c1522' };
  var RAMP = ['#d6e5f8', '#a6c6ef', '#6ea2e2', '#3a7fd6', '#1a58a8'];

  var RHYTHM = false; // true on the "Rhythm Art" sheet: non-geographic data art (src/rhythm.js), own query
  var ART = false; // true on the "Running Art" sheet: same extension, data-art pieces (src/art.js)
  var STATE = { model: null, focus: null, routesLoaded: 0, routesTotal: 0, routesDone: false, loadedAt: null, geo: null };

  // ---------- Extensions API plumbing ----------
  function extractData(r) { return r && Array.isArray(r.data) ? r.data : []; }
  function getDataSources() {
    var wb = tableau.extensions.workbook;
    if (wb && typeof wb.getAllDataSourcesAsync === 'function') return wb.getAllDataSourcesAsync();
    var wc = tableau.extensions.worksheetContent;
    if (wc && wc.worksheet && typeof wc.worksheet.getDataSourcesAsync === 'function') return wc.worksheet.getDataSourcesAsync();
    return Promise.resolve([]);
  }
  function findDataSource(list) {
    list = list || [];
    return list.filter(function (d) { return d && d.name === DS_CAPTION; })[0] || list[0] || null;
  }
  function renderError(msg) {
    root.textContent = '';
    root.appendChild(el('p', 'error', 'Live query unavailable: ' + msg));
  }

  // ---------- Queries ----------
  function baseFilters() {
    return [
      { field: { fieldCaption: 'Activity Type Key' }, filterType: 'SET', values: RUN_TYPES },
      { field: { fieldCaption: 'Average Hr Bpm' }, filterType: 'QUANTITATIVE_NUMERICAL',
        quantitativeFilterType: 'MIN', min: MIN_HR, includeNulls: true }
    ];
  }
  var Q_ACTS = { fields: [
    { fieldCaption: 'Activity Id', fieldAlias: 'Id' },
    { fieldCaption: 'Start Time Local', function: 'TRUNC_DAY', fieldAlias: 'Day' },
    { fieldCaption: 'Location Name', fieldAlias: 'Loc' },
    { fieldCaption: 'Distance M', function: 'SUM', fieldAlias: 'DistM' },
    { fieldCaption: 'Start Latitude', function: 'AVG', fieldAlias: 'Lat' },
    { fieldCaption: 'Start Longitude', function: 'AVG', fieldAlias: 'Lon' }
  ] };
  function routesQuery(year) {
    return {
      fields: [ { fieldCaption: 'Activity Id', fieldAlias: 'Id' }, { fieldCaption: 'Summary Polyline', fieldAlias: 'Poly' } ],
      filters: baseFilters().concat([
        { field: { fieldCaption: 'Start Time Local', function: 'YEAR' }, filterType: 'SET', values: [year] },
        { field: { fieldCaption: 'Has Polyline' }, filterType: 'SET', values: [true] }
      ])
    };
  }
  function col(row, alias, caption, fn) {
    if (row[alias] !== undefined) return row[alias];
    if (fn && row[fn + '(' + caption + ')'] !== undefined) return row[fn + '(' + caption + ')'];
    if (caption && row[caption] !== undefined) return row[caption];
    return null;
  }
  function num(v) { if (v === null || v === undefined || v === '') return null; var n = +v; return isFinite(n) ? n : null; }
  function parseDay(v) {
    if (v === null || v === undefined) return null;
    if (v instanceof Date) return { y: v.getFullYear(), m: v.getMonth(), d: v.getDate() };
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    if (m) return { y: +m[1], m: +m[2] - 1, d: +m[3] };
    var dt = new Date(String(v)); return isNaN(dt) ? null : { y: dt.getFullYear(), m: dt.getMonth(), d: dt.getDate() };
  }

  // ---------- Geo math ----------
  var RAD = Math.PI / 180;
  function haversine(a, b) { // [lat, lon]
    var dLat = (b[0] - a[0]) * RAD, dLon = (b[1] - a[1]) * RAD;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function decodePolyline(str) { // Google encoded polyline, precision 5 → [[lat, lon], ...]
    var pts = [], i = 0, lat = 0, lon = 0, len = str ? str.length : 0;
    while (i < len) {
      var r = 0, sh = 0, b;
      do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32 && i < len);
      lat += (r & 1) ? ~(r >> 1) : (r >> 1);
      r = 0; sh = 0;
      do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32 && i < len);
      lon += (r & 1) ? ~(r >> 1) : (r >> 1);
      pts.push([lat / 1e5, lon / 1e5]);
    }
    return pts;
  }
  // Equal Earth projection (Šavrič, Patterson & Jenny 2018)
  var EE = { A1: 1.340264, A2: -0.081106, A3: 0.000893, A4: 0.003796, M: Math.sqrt(3) / 2 };
  function equalEarth(lon, lat) {
    var lam = Math.max(-180, Math.min(180, lon)) * RAD, phi = lat * RAD;
    var th = Math.asin(EE.M * Math.sin(phi)), t2 = th * th, t6 = t2 * t2 * t2;
    var x = lam * Math.cos(th) / (EE.M * (EE.A1 + 3 * EE.A2 * t2 + t6 * (7 * EE.A3 + 9 * EE.A4 * t2)));
    var y = th * (EE.A1 + EE.A2 * t2 + t6 * (EE.A3 + EE.A4 * t2));
    return [x * 100, -y * 100];
  }
  // Azimuthal equidistant centred on (lat0, lon0): distance from centre is true; great circles through it are straight.
  function makeAzEq(lat0, lon0) {
    var p0 = lat0 * RAD, l0 = lon0 * RAD, sp0 = Math.sin(p0), cp0 = Math.cos(p0);
    return function (lon, lat) {
      var p = lat * RAD, dl = lon * RAD - l0, sp = Math.sin(p), cp = Math.cos(p), cdl = Math.cos(dl);
      var cc = Math.max(-1, Math.min(1, sp0 * sp + cp0 * cp * cdl)), c = Math.acos(cc);
      var k = c < 1e-9 ? 1 : c / Math.sin(c);
      if (!isFinite(k)) k = 0;
      return [k * cp * Math.sin(dl) * R_EARTH, -k * (cp0 * sp - sp0 * cp * cdl) * R_EARTH];
    };
  }
  function mercY(lat) { return Math.log(Math.tan(Math.PI / 4 + lat * RAD / 2)) / RAD; }
  function tileXY(lat, lon) {
    var n = 1 << TILE_Z;
    var x = (lon + 180) / 360 * n, lr = lat * RAD;
    var y = (1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * n;
    return [x, y];
  }
  function tileToLatLon(x, y) {
    var n = 1 << TILE_Z, lon = x / n * 360 - 180;
    var lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) / RAD;
    return [lat, lon];
  }

  // ---------- Vendored borders → features ----------
  function buildGeo() {
    var G = window.GEO_DATA;
    if (!G || !G.topo) throw new Error('vendored geodata.js did not load');
    var t = G.topo, sx = t.transform.scale[0], sy = t.transform.scale[1], tx = t.transform.translate[0], ty = t.transform.translate[1];
    var arcs = t.arcs.map(function (a) {
      var x = 0, y = 0;
      return a.map(function (d) { x += d[0]; y += d[1]; return [x * sx + tx, y * sy + ty]; });
    });
    function arc(i) { return i >= 0 ? arcs[i] : arcs[~i].slice().reverse(); }
    function ring(idx) {
      var pts = [];
      idx.forEach(function (i) { var a = arc(i); pts = pts.length ? pts.concat(a.slice(1)) : a.slice(); });
      // unwrap longitudes so antimeridian crossings stay continuous
      for (var k = 1; k < pts.length; k++) {
        var d = pts[k][0] - pts[k - 1][0];
        if (d > 180) pts[k] = [pts[k][0] - 360, pts[k][1]]; else if (d < -180) pts[k] = [pts[k][0] + 360, pts[k][1]];
      }
      return pts;
    }
    var feats = t.objects.countries.geometries.map(function (g) {
      var polys = g.type === 'MultiPolygon' ? g.arcs : g.type === 'Polygon' ? [g.arcs] : [];
      var rings = [];
      polys.forEach(function (poly) { poly.forEach(function (r) { rings.push(ring(r)); }); });
      var bb = [Infinity, Infinity, -Infinity, -Infinity];
      rings.forEach(function (r) { r.forEach(function (p) {
        if (p[0] < bb[0]) bb[0] = p[0]; if (p[1] < bb[1]) bb[1] = p[1]; if (p[0] > bb[2]) bb[2] = p[0]; if (p[1] > bb[3]) bb[3] = p[1];
      }); });
      var meta = (g.id && G.meta[g.id]) || [];
      return { id: g.id || g.properties.name, name: g.properties.name, a2: meta[0] || null,
               cont: meta[1] ? (G.continents[meta[1]] || meta[1]) : null, rings: rings, bbox: bb };
    });
    return { feats: feats };
  }
  function inRing(lon, lat, r) {
    var inside = false;
    for (var i = 0, j = r.length - 1; i < r.length; j = i++) {
      var xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1];
      if (((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function countryAt(geo, lat, lon) {
    var tries = [[0, 0]];
    [0.05, 0.12, 0.25].forEach(function (d) { // coastal/beach starts can sit just outside 1:50m coastlines
      [[d, 0], [-d, 0], [0, d], [0, -d], [d, d], [-d, -d], [d, -d], [-d, d]].forEach(function (o) { tries.push(o); });
    });
    for (var t = 0; t < tries.length; t++) {
      var la = lat + tries[t][0], lo = lon + tries[t][1];
      for (var f = 0; f < geo.feats.length; f++) {
        var ft = geo.feats[f], bb = ft.bbox;
        var cands = [lo, lo + 360, lo - 360];
        for (var c = 0; c < 3; c++) {
          var x = cands[c];
          if (x < bb[0] || x > bb[2] || la < bb[1] || la > bb[3]) continue;
          var hit = false;
          for (var r = 0; r < ft.rings.length; r++) if (inRing(x, la, ft.rings[r])) hit = !hit;
          if (hit) return ft;
        }
      }
    }
    return null;
  }

  // ---------- Model ----------
  function buildModel(rows, geo) {
    var acts = [], cellCount = {};
    rows.forEach(function (r) {
      var p = parseDay(col(r, 'Day', 'Start Time Local', 'TRUNC_DAY'));
      var a = { id: String(col(r, 'Id', 'Activity Id')), date: p, year: p ? p.y : null,
                loc: col(r, 'Loc', 'Location Name'), km: (num(col(r, 'DistM', 'Distance M', 'SUM')) || 0) / 1000,
                lat: num(col(r, 'Lat', 'Start Latitude', 'AVG')), lon: num(col(r, 'Lon', 'Start Longitude', 'AVG')),
                route: null, country: null };
      if (a.lat === 0 && a.lon === 0) { a.lat = null; a.lon = null; }
      if (a.lat !== null) { var k = a.lat.toFixed(2) + '|' + a.lon.toFixed(2); cellCount[k] = (cellCount[k] || 0) + 1; }
      acts.push(a);
    });
    var gps = acts.filter(function (a) { return a.lat !== null; });
    // Home = the most-used 0.01° start cell (no address is stored anywhere).
    var homeKey = Object.keys(cellCount).sort(function (a, b) { return cellCount[b] - cellCount[a]; })[0];
    var home = homeKey ? homeKey.split('|').map(Number) : [50.85, 4.35];

    // Country per distinct start cell
    var cellCountry = {};
    gps.forEach(function (a) {
      var k = a.lat.toFixed(2) + '|' + a.lon.toFixed(2);
      if (!(k in cellCountry)) cellCountry[k] = countryAt(geo, a.lat, a.lon);
      a.country = cellCountry[k];
      a.dist = haversine(home, [a.lat, a.lon]);
    });

    var countries = {}, places = {};
    gps.forEach(function (a) {
      var f = a.country, key = f ? f.id : '??';
      var c = countries[key] || (countries[key] = { feat: f, name: f ? f.name : 'Unknown', a2: f ? f.a2 : null,
        cont: f ? f.cont : null, runs: 0, km: 0, first: null, places: {} });
      c.runs++; c.km += a.km;
      if (a.year && (c.first === null || a.year < c.first)) c.first = a.year;
      if (a.loc) c.places[a.loc] = true;
      if (a.loc) {
        var p = places[a.loc] || (places[a.loc] = { name: a.loc, runs: 0, km: 0, sLat: 0, sLon: 0, first: null, country: c });
        p.runs++; p.km += a.km; p.sLat += a.lat; p.sLon += a.lon;
        if (a.year && (p.first === null || a.year < p.first)) p.first = a.year;
      }
    });
    var placeList = Object.keys(places).map(function (k) {
      var p = places[k]; p.lat = p.sLat / p.runs; p.lon = p.sLon / p.runs; p.dist = haversine(home, [p.lat, p.lon]); return p;
    }).sort(function (a, b) { return b.runs - a.runs; });
    var countryList = Object.keys(countries).map(function (k) { return countries[k]; })
      .filter(function (c) { return c.feat; }).sort(function (a, b) { return b.km - a.km; });
    var continents = {};
    countryList.forEach(function (c) { if (c.cont) continents[c.cont] = (continents[c.cont] || 0) + 1; });

    // Clusters of start points (greedy, 30 km) → focus chips for the route maps
    var sorted = gps.slice().sort(function (a, b) {
      return cellCount[b.lat.toFixed(2) + '|' + b.lon.toFixed(2)] - cellCount[a.lat.toFixed(2) + '|' + a.lon.toFixed(2)];
    });
    var clusters = [];
    sorted.forEach(function (a) {
      for (var i = 0; i < clusters.length; i++) {
        if (haversine(clusters[i].c, [a.lat, a.lon]) <= 30) { clusters[i].acts.push(a); a.cluster = i; return; }
      }
      a.cluster = clusters.length;
      clusters.push({ c: [a.lat, a.lon], acts: [a] });
    });
    clusters.forEach(function (cl, i) {
      var names = {};
      cl.acts.forEach(function (a) { if (a.loc) names[a.loc] = (names[a.loc] || 0) + 1; });
      var top = Object.keys(names).sort(function (a, b) { return names[b] - names[a]; })[0];
      var ctry = cl.acts[0].country;
      cl.idx = i; cl.runs = cl.acts.length;
      cl.label = i === 0 ? 'Home' : (top || (ctry ? ctry.name : 'Unnamed'));
      cl.country = ctry;
      cl.km = cl.acts.reduce(function (s, a) { return s + a.km; }, 0);
    });

    // Extremes
    function ext(fn) { return gps.reduce(function (b, a) { return !b || fn(a, b) ? a : b; }, null); }
    var years = {}; acts.forEach(function (a) { if (a.year) years[a.year] = true; });

    // Atlas growth by year
    var yrs = Object.keys(years).map(Number).sort();
    var seenC = {}, seenP = {}, growth = [];
    yrs.forEach(function (y) {
      var newC = [];
      gps.filter(function (a) { return a.year === y; }).sort(function (a, b) { return a.date.m * 40 + a.date.d - (b.date.m * 40 + b.date.d); })
        .forEach(function (a) {
          if (a.country && !seenC[a.country.id]) { seenC[a.country.id] = true; newC.push(a.country); }
          if (a.loc) seenP[a.loc] = true;
        });
      growth.push({ year: y, countries: Object.keys(seenC).length, places: Object.keys(seenP).length, newC: newC });
    });

    return {
      acts: acts, gps: gps, home: home, countries: countryList, places: placeList, continents: continents,
      clusters: clusters, years: yrs, growth: growth,
      north: ext(function (a, b) { return a.lat > b.lat; }), south: ext(function (a, b) { return a.lat < b.lat; }),
      east: ext(function (a, b) { return a.lon > b.lon; }), west: ext(function (a, b) { return a.lon < b.lon; }),
      furthest: ext(function (a, b) { return a.dist > b.dist; }),
      byId: acts.reduce(function (m, a) { m[a.id] = a; return m; }, {}),
      tiles: null
    };
  }

  // Explorer squares from decoded routes
  function computeTiles(m) {
    var visited = {};
    m.acts.forEach(function (a) {
      if (!a.route || a.route.length < 2) return;
      var prev = tileXY(a.route[0][0], a.route[0][1]);
      for (var i = 1; i < a.route.length; i++) {
        var cur = tileXY(a.route[i][0], a.route[i][1]);
        var steps = Math.max(1, Math.ceil(Math.max(Math.abs(cur[0] - prev[0]), Math.abs(cur[1] - prev[1])) * 3));
        for (var s = 0; s <= steps; s++) {
          var x = Math.floor(prev[0] + (cur[0] - prev[0]) * s / steps), y = Math.floor(prev[1] + (cur[1] - prev[1]) * s / steps);
          visited[x + ',' + y] = true;
        }
        prev = cur;
      }
    });
    var keys = Object.keys(visited);
    var ht = tileXY(m.home[0], m.home[1]), hx = Math.floor(ht[0]), hy = Math.floor(ht[1]);
    // Analyse the home region (±80 tiles ≈ ±120 km at 51°N)
    var R = 80, local = [];
    keys.forEach(function (k) { var p = k.split(',').map(Number); if (Math.abs(p[0] - hx) <= R && Math.abs(p[1] - hy) <= R) local.push(p); });
    var has = function (x, y) { return visited[x + ',' + y] === true; };
    // Cluster tiles: visited with all 4 neighbours visited; largest connected group
    var clusterSet = {};
    local.forEach(function (p) {
      if (has(p[0] + 1, p[1]) && has(p[0] - 1, p[1]) && has(p[0], p[1] + 1) && has(p[0], p[1] - 1)) clusterSet[p[0] + ',' + p[1]] = true;
    });
    var seen = {}, best = [];
    Object.keys(clusterSet).forEach(function (k) {
      if (seen[k]) return;
      var comp = [], q = [k]; seen[k] = true;
      while (q.length) {
        var c = q.pop(), p = c.split(',').map(Number); comp.push(c);
        [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
          var n = (p[0] + d[0]) + ',' + (p[1] + d[1]);
          if (clusterSet[n] && !seen[n]) { seen[n] = true; q.push(n); }
        });
      }
      if (comp.length > best.length) best = comp;
    });
    var maxCluster = {}; best.forEach(function (k) { maxCluster[k] = true; });
    // Max square via DP over the home window
    var size = 2 * R + 1, dp = new Int16Array(size * size), maxSq = { n: 0, x: hx, y: hy };
    for (var yy = 0; yy < size; yy++) for (var xx = 0; xx < size; xx++) {
      var X = hx - R + xx, Y = hy - R + yy;
      if (!has(X, Y)) continue;
      var v = (xx && yy) ? 1 + Math.min(dp[(yy - 1) * size + xx], dp[yy * size + xx - 1], dp[(yy - 1) * size + xx - 1]) : 1;
      dp[yy * size + xx] = v;
      if (v > maxSq.n) maxSq = { n: v, x: X - v + 1, y: Y - v + 1 };
    }
    return { total: keys.length, local: local, visited: visited, cluster: maxCluster, clusterSize: best.length,
             maxSq: maxSq, home: [hx, hy] };
  }

  // ---------- Formatting & DOM ----------
  function fmt(v, dec) { return (v === null || v === undefined || !isFinite(v)) ? NULL_MARK : v.toLocaleString('en-GB', { maximumFractionDigits: dec || 0, minimumFractionDigits: dec || 0 }); }
  function fmtLat(v) { return Math.abs(v).toFixed(2) + '°' + (v >= 0 ? 'N' : 'S'); }
  function fmtLon(v) { return Math.abs(v).toFixed(2) + '°' + (v >= 0 ? 'E' : 'W'); }
  function flag(a2) {
    if (!a2 || a2.length !== 2) return '🏳';
    return String.fromCodePoint(0x1F1E6 + a2.charCodeAt(0) - 65, 0x1F1E6 + a2.charCodeAt(1) - 65);
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; }
  function s(tag, attrs, text) {
    var e = document.createElementNS(SVGNS, tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      // CSS (svg text { font-size }) beats presentation attributes, so explicit sizes go inline.
      if (k === 'font-size') e.style.fontSize = attrs[k] + 'px'; else e.setAttribute(k, attrs[k]);
    });
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function tip(evt, title, lines) {
    tipEl.textContent = ''; tipEl.appendChild(el('div', 't', title));
    (lines || []).forEach(function (l) { tipEl.appendChild(el('div', null, l)); });
    tipEl.hidden = false;
    var x = evt.clientX + 14, y = evt.clientY + 12, w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    if (x + w > window.innerWidth - 4) x = evt.clientX - w - 14;
    if (y + h > window.innerHeight - 4) y = evt.clientY - h - 12;
    tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
  }
  function untip() { tipEl.hidden = true; }
  function hover(node, title, lines) {
    node.addEventListener('mousemove', function (e) { tip(e, typeof title === 'function' ? title() : title, typeof lines === 'function' ? lines() : lines); });
    node.addEventListener('mouseleave', untip);
  }
  function panel(parent, title, hint, cls) {
    var p = el('div', 'panel' + (cls ? ' ' + cls : ''));
    p.appendChild(el('h3', null, title)); if (hint) p.appendChild(el('p', 'hint', hint));
    parent.appendChild(p); return p;
  }
  function box(p) { var c = el('div', 'chart'); p.appendChild(c); return c; }
  function widthOf(n) { return Math.max(300, Math.floor(n.clientWidth || 600)); }
  function ringPath(r, proj) {
    var out = '', last = null;
    for (var i = 0; i < r.length; i++) {
      var q = proj(r[i][0], r[i][1]), x = q[0].toFixed(1), y = q[1].toFixed(1);
      var key = x + ' ' + y; if (key === last) continue; last = key;
      out += (out ? 'L' : 'M') + key;
    }
    return out + 'Z';
  }
  function featPath(f, proj, wrap) {
    var d = '';
    f.rings.forEach(function (r) {
      d += ringPath(r, proj);
      if (wrap) {
        var mx = -Infinity, mn = Infinity; r.forEach(function (p) { if (p[0] > mx) mx = p[0]; if (p[0] < mn) mn = p[0]; });
        if (mx > 180) d += ringPath(r.map(function (p) { return [p[0] - 360, p[1]]; }), proj);
        if (mn < -180) d += ringPath(r.map(function (p) { return [p[0] + 360, p[1]]; }), proj);
      }
    });
    return d;
  }
  function rampColor(m, km) {
    var vals = m.countries.map(function (c) { return Math.log(1 + c.km); });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var t = (Math.log(1 + km) - lo) / ((hi - lo) || 1);
    return RAMP[Math.min(RAMP.length - 1, Math.floor(t * RAMP.length))];
  }
  function setFocus(f) {
    STATE.focus = f; syncCountryList();
    if (!RH) return;
    updateChips();
    flyTo(viewFor(focusActs(STATE.model), RH.W, RH.H));
    var r = RH.panel.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) RH.panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // ---------- 1. World choropleth (Equal Earth) ----------
  var worldPathCache = null;
  function drawWorld(bx, m) {
    var geo = STATE.geo;
    if (!worldPathCache) {
      worldPathCache = {};
      geo.feats.forEach(function (f) { worldPathCache[f.id] = featPath(f, equalEarth, true); });
    }
    var tl = equalEarth(-180, 85), br = equalEarth(180, -57), x0 = equalEarth(-180, 0)[0], x1 = equalEarth(180, 0)[0];
    var vb = [x0 - 2, tl[1] - 2, (x1 - x0) + 4, (br[1] - tl[1]) + 4];
    var svg = s('svg', { viewBox: vb.join(' '), class: 'map', role: 'img', 'aria-label': 'Countries run in, shaded by km' });
    // sphere outline
    var outline = '';
    for (var lat = 85; lat >= -57; lat -= 2) { var p = equalEarth(-180, lat); outline += (outline ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }
    for (lat = -57; lat <= 85; lat += 2) { p = equalEarth(180, lat); outline += 'L' + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }
    svg.appendChild(s('path', { d: outline + 'Z', fill: C.sea, stroke: '#dfe5ec', 'stroke-width': 0.4 }));
    var byId = {}; m.countries.forEach(function (c) { byId[c.feat.id] = c; });
    geo.feats.forEach(function (f) {
      var c = byId[f.id];
      var path = s('path', { d: worldPathCache[f.id], fill: c ? rampColor(m, c.km) : C.land, stroke: '#fff', 'stroke-width': 0.25,
        class: c ? 'country' : '' });
      if (c) {
        hover(path, flag(c.a2) + ' ' + c.name, [fmt(c.km) + ' km · ' + c.runs + ' runs', Object.keys(c.places).length + ' places · since ' + c.first]);
        path.addEventListener('click', function () { setFocus({ kind: 'country', id: f.id }); });
      }
      svg.appendChild(path);
    });
    var maxRuns = Math.max.apply(null, m.places.map(function (p) { return p.runs; }).concat([1]));
    m.places.slice().sort(function (a, b) { return b.runs - a.runs; }).forEach(function (pl) {
      var q = equalEarth(pl.lon, pl.lat);
      var c = s('circle', { cx: q[0], cy: q[1], r: 0.55 + 2.4 * Math.sqrt(pl.runs / maxRuns), fill: C.blueDark, 'fill-opacity': 0.75,
        stroke: '#fff', 'stroke-width': 0.2 });
      hover(c, pl.name, [pl.runs + ' runs · ' + fmt(pl.km) + ' km', 'First run ' + pl.first, fmt(pl.dist) + ' km from home']);
      svg.appendChild(c);
    });
    bx.appendChild(svg);
    var lg = el('div', 'legend'); lg.appendChild(el('span', null, 'Fewer km'));
    RAMP.forEach(function (c) { var sw = el('span', 'sw'); sw.style.background = c; lg.appendChild(sw); });
    lg.appendChild(el('span', null, 'More km (log scale) · dots = places, sized by runs · click a country to focus the route maps'));
    bx.appendChild(lg);
  }

  // ---------- 2. Distance from home (azimuthal equidistant) ----------
  var azCache = null;
  function drawAzimuthal(bx, m) {
    var geo = STATE.geo, proj = makeAzEq(m.home[0], m.home[1]), Rmax = Math.PI * R_EARTH;
    if (!azCache) { azCache = {}; geo.feats.forEach(function (f) { azCache[f.id] = featPath(f, proj, false); }); }
    var pad = 600, vb = [-Rmax - pad, -Rmax - pad, 2 * (Rmax + pad), 2 * (Rmax + pad)];
    var svg = s('svg', { viewBox: vb.join(' '), class: 'map', role: 'img', 'aria-label': 'Places by distance and direction from home' });
    var clipId = 'azclip';
    var defs = s('defs'), cp = s('clipPath', { id: clipId }); cp.appendChild(s('circle', { cx: 0, cy: 0, r: Rmax })); defs.appendChild(cp); svg.appendChild(defs);
    svg.appendChild(s('circle', { cx: 0, cy: 0, r: Rmax, fill: '#f3f6fa', stroke: '#cfd8e3', 'stroke-width': 60 }));
    var g = s('g', { 'clip-path': 'url(#' + clipId + ')' });
    var byId = {}; m.countries.forEach(function (c) { byId[c.feat.id] = c; });
    geo.feats.forEach(function (f) {
      g.appendChild(s('path', { d: azCache[f.id], fill: byId[f.id] ? '#a9c8ef' : '#d9e0e8', stroke: '#fff', 'stroke-width': 30 }));
    });
    svg.appendChild(g);
    [1000, 2500, 5000, 10000, 15000, 20000].forEach(function (d) {
      if (d > Rmax) return;
      svg.appendChild(s('circle', { cx: 0, cy: 0, r: d, fill: 'none', stroke: C.greyMid, 'stroke-opacity': 0.55, 'stroke-width': 30, 'stroke-dasharray': '120 120' }));
      svg.appendChild(s('text', { x: 0, y: -d - 180, 'text-anchor': 'middle', 'font-size': 900, fill: C.greyMid, stroke: '#f3f6fa', 'stroke-width': 200, 'paint-order': 'stroke' }, fmt(d) + ' km'));
    });
    var maxRuns = Math.max.apply(null, m.places.filter(function (p) { return p.dist > 30; }).map(function (p) { return p.runs; }).concat([1]));
    var away = m.places.filter(function (p) { return p.dist > 30; }).sort(function (a, b) { return a.runs - b.runs; });
    away.forEach(function (pl) {
      var q = proj(pl.lon, pl.lat);
      svg.appendChild(s('line', { x1: 0, y1: 0, x2: q[0], y2: q[1], stroke: C.blue, 'stroke-opacity': 0.35, 'stroke-width': 25 + 60 * Math.sqrt(pl.runs / maxRuns) }));
    });
    away.forEach(function (pl) {
      var q = proj(pl.lon, pl.lat);
      var c = s('circle', { cx: q[0], cy: q[1], r: 260 + 380 * Math.sqrt(pl.runs / maxRuns), fill: C.blue, stroke: '#fff', 'stroke-width': 60 });
      hover(c, pl.name, [fmt(pl.dist) + ' km from home', pl.runs + ' runs · ' + fmt(pl.km) + ' km', 'First run ' + pl.first]);
      svg.appendChild(c);
    });
    // label the furthest places, edge-aware and without collisions
    var placed = [], FS = 1050;
    m.places.slice().sort(function (a, b) { return b.dist - a.dist; }).filter(function (p) { return p.dist > 2000; }).forEach(function (pl) {
      if (placed.length >= 7) return;
      var q = proj(pl.lon, pl.lat), text = pl.name + ' · ' + fmt(Math.round(pl.dist / 100) * 100) + ' km';
      var w = text.length * FS * 0.56, right = q[0] + 760 + w < Rmax + pad;
      var x0 = right ? q[0] + 760 : q[0] - 760 - w, y = q[1] + 330;
      if (!right && x0 < -Rmax - pad) return;
      var box = { x0: x0, x1: x0 + w, y0: y - FS, y1: y + 200 };
      var hit = placed.some(function (b) { return !(box.x1 < b.x0 || box.x0 > b.x1 || box.y1 < b.y0 || box.y0 > b.y1); });
      if (hit) return;
      placed.push(box);
      svg.appendChild(s('text', { x: right ? q[0] + 760 : q[0] - 760, y: y, 'text-anchor': right ? 'start' : 'end', 'font-size': FS,
        class: 'val', stroke: '#fff', 'stroke-width': 260, 'paint-order': 'stroke' }, text));
    });
    svg.appendChild(s('circle', { cx: 0, cy: 0, r: 420, fill: C.blueDark, stroke: '#fff', 'stroke-width': 90 }));
    svg.appendChild(s('text', { x: 0, y: 1500, 'text-anchor': 'middle', 'font-size': 1050, class: 'val', stroke: '#fff', 'stroke-width': 260, 'paint-order': 'stroke' }, 'Home'));
    bx.appendChild(svg);
  }

  // ---------- 3. Route heatmap: pannable / zoomable canvas ----------
  // World coords: X = longitude, Y = -mercY(latitude) (north up). View = { cx, cy, s (px per unit) }.
  // Routes are projected ONCE into typed arrays; frames only cull + transform. While a gesture is
  // running we scale/shift a snapshot of the last full render (instant), then redraw fully when idle.
  var RH = null;
  var MIN_SCALE = 1.5, MAX_SCALE = 350000, IDLE_MS = 110;
  function clampScale(v) { return Math.max(MIN_SCALE, Math.min(MAX_SCALE, v)); }
  function prepRoute(a) {
    var n = a.route.length, xs = new Float64Array(n), ys = new Float64Array(n);
    var bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (var i = 0; i < n; i++) {
      var x = a.route[i][1], y = -mercY(a.route[i][0]);
      xs[i] = x; ys[i] = y;
      if (x < bb[0]) bb[0] = x; if (y < bb[1]) bb[1] = y; if (x > bb[2]) bb[2] = x; if (y > bb[3]) bb[3] = y;
    }
    a.px = { xs: xs, ys: ys, bb: bb, n: n };
  }
  function prepFeature(ft) {
    if (ft.prj) return ft.prj;
    ft.prj = ft.rings.map(function (r) {
      var n = r.length, xs = new Float64Array(n), ys = new Float64Array(n), bb = [Infinity, Infinity, -Infinity, -Infinity];
      for (var i = 0; i < n; i++) {
        var x = r[i][0], y = -mercY(Math.max(-85, Math.min(85, r[i][1])));
        xs[i] = x; ys[i] = y;
        if (x < bb[0]) bb[0] = x; if (y < bb[1]) bb[1] = y; if (x > bb[2]) bb[2] = x; if (y > bb[3]) bb[3] = y;
      }
      return { xs: xs, ys: ys, bb: bb, n: n };
    });
    return ft.prj;
  }
  function focusActs(m) {
    var f = STATE.focus || { kind: 'cluster', idx: 0 };
    if (f.kind === 'all') return m.gps;
    if (f.kind === 'country') return m.gps.filter(function (a) { return a.country && a.country.id === f.id; });
    return (m.clusters[f.idx] || m.clusters[0]).acts;
  }
  function focusLabel(m) {
    var f = STATE.focus || { kind: 'cluster', idx: 0 };
    if (f.kind === 'country') { var c = m.countries.filter(function (x) { return x.feat.id === f.id; })[0]; return c ? flag(c.a2) + ' ' + c.name : ''; }
    if (f.kind === 'all') return 'Everywhere';
    return (m.clusters[f.idx] || m.clusters[0]).label;
  }
  // Robust extent (1st–99th percentile of route points; start points as fallback) → a view.
  function viewFor(acts, W, H) {
    var xs = [], ys = [];
    acts.forEach(function (a) {
      if (a.px) { for (var i = 0; i < a.px.n; i += 5) { xs.push(a.px.xs[i]); ys.push(a.px.ys[i]); } }
      else if (a.lat !== null) { xs.push(a.lon); ys.push(-mercY(a.lat)); }
    });
    if (!xs.length) return { cx: 0, cy: -20, s: W / 360 };
    xs.sort(function (a, b) { return a - b; }); ys.sort(function (a, b) { return a - b; });
    var q = function (arr, p) { return arr[Math.max(0, Math.min(arr.length - 1, Math.floor(p * (arr.length - 1))))]; };
    var x0 = q(xs, 0.01), x1 = q(xs, 0.99), y0 = q(ys, 0.01), y1 = q(ys, 0.99);
    var spanX = Math.max(x1 - x0, 0.03), spanY = Math.max(y1 - y0, 0.03);
    return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, s: clampScale(Math.min(W * 0.88 / spanX, H * 0.88 / spanY)) };
  }
  function buildRoutesPanel(pr) {
    var chips = el('div', 'chips'); pr.appendChild(chips);
    var bx = box(pr); bx.classList.add('heat');
    var W = widthOf(bx), H = Math.round(Math.min(W * 0.72, 620)), dpr = window.devicePixelRatio || 1;
    var cv = el('canvas'); cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.height = H + 'px';
    cv.setAttribute('aria-label', 'Route heatmap: drag to pan, scroll to zoom');
    bx.appendChild(cv);
    var snap = document.createElement('canvas'); snap.width = cv.width; snap.height = cv.height;
    var overlay = el('div', 'overlay'); bx.appendChild(overlay);
    var ctrls = el('div', 'mapctrls');
    [['+', 'Zoom in', function () { zoomAt(W / 2, H / 2, 2, true); }],
     ['−', 'Zoom out', function () { zoomAt(W / 2, H / 2, 0.5, true); }],
     ['⟲', 'Reset to selection', function () { flyTo(viewFor(focusActs(STATE.model), W, H)); }]
    ].forEach(function (c) { var b = el('button', null, c[0]); b.type = 'button'; b.title = c[1]; b.addEventListener('click', c[2]); ctrls.appendChild(b); });
    bx.appendChild(ctrls);
    pr.appendChild(el('p', 'hint heat-hint', 'Drag to pan · scroll or pinch to zoom · double-click to zoom in · chips and country clicks fly to a place.'));
    RH = { panel: pr, chips: chips, cv: cv, ctx: cv.getContext('2d'), snap: snap, sctx: snap.getContext('2d'), snapView: null,
           overlay: overlay, W: W, H: H, dpr: dpr, raf: null, idle: null, anim: null, pointers: {}, gesture: null };
    if (!STATE.view) STATE.view = viewFor(focusActs(STATE.model), W, H);
    bindHeatEvents();
    updateChips();
    fullDraw();
  }
  function updateChips() {
    if (!RH) return;
    var m = STATE.model, f = STATE.focus || { kind: 'cluster', idx: 0 };
    RH.chips.textContent = '';
    function chip(label, on, fn) { var b = el('button', 'chip' + (on ? ' on' : ''), label); b.type = 'button'; b.addEventListener('click', fn); RH.chips.appendChild(b); }
    m.clusters.filter(function (c) { return c.runs >= 2 || c.idx === 0; }).slice(0, 14).forEach(function (cl) {
      chip((cl.idx === 0 ? '⌂ ' : (cl.country ? flag(cl.country.a2) + ' ' : '')) + cl.label + ' · ' + cl.runs,
        f.kind === 'cluster' && f.idx === cl.idx, function () { setFocus({ kind: 'cluster', idx: cl.idx }); });
    });
    chip('🌍 Everywhere', f.kind === 'all', function () { setFocus({ kind: 'all' }); });
    if (f.kind === 'country') chip(focusLabel(m), true, function () { setFocus(f); });
  }
  function worldAt(px, py, v) { return [(px - RH.W / 2) / v.s + v.cx, (py - RH.H / 2) / v.s + v.cy]; }
  function zoomAt(px, py, factor, animate) {
    var v = STATE.view, w = worldAt(px, py, v), ns = clampScale(v.s * factor);
    var target = { cx: w[0] - (px - RH.W / 2) / ns, cy: w[1] - (py - RH.H / 2) / ns, s: ns };
    if (animate) { flyTo(target, 260); return; }
    cancelAnim(); STATE.view = target; STATE.viewTouched = true; quick();
  }
  function cancelAnim() { if (RH && RH.anim) { cancelAnimationFrame(RH.anim); RH.anim = null; } }
  function flyTo(target, ms) {
    if (!RH) { STATE.view = target; return; }
    cancelAnim();
    var from = { cx: STATE.view.cx, cy: STATE.view.cy, s: STATE.view.s }, t0 = performance.now(), dur = ms || 520;
    var ls0 = Math.log(from.s), ls1 = Math.log(target.s);
    function step(now) {
      var t = Math.min(1, (now - t0) / dur), e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      STATE.view = { cx: from.cx + (target.cx - from.cx) * e, cy: from.cy + (target.cy - from.cy) * e, s: Math.exp(ls0 + (ls1 - ls0) * e) };
      if (t < 1) { quickDraw(); RH.anim = requestAnimationFrame(step); }
      else { RH.anim = null; fullDraw(); }
    }
    RH.anim = requestAnimationFrame(step);
  }
  function quick() {
    if (!RH) return;
    if (!RH.raf) RH.raf = requestAnimationFrame(function () { RH.raf = null; quickDraw(); });
    clearTimeout(RH.idle); RH.idle = setTimeout(fullDraw, IDLE_MS);
  }
  function quickDraw() {
    if (!RH.snapView) { fullDraw(); return; }
    var ctx = RH.ctx, v = STATE.view, sv = RH.snapView, W = RH.W, H = RH.H;
    ctx.setTransform(RH.dpr, 0, 0, RH.dpr, 0, 0); ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = C.night; ctx.fillRect(0, 0, W, H);
    var k = v.s / sv.s;
    var left = (sv.cx - W / 2 / sv.s - v.cx) * v.s + W / 2, top = (sv.cy - H / 2 / sv.s - v.cy) * v.s + H / 2;
    ctx.drawImage(RH.snap, left, top, W * k, H * k);
    drawScaleBar(ctx, v, W, H);
  }
  function fullDraw() {
    if (!RH || !STATE.model) return;
    clearTimeout(RH.idle);
    var m = STATE.model, ctx = RH.ctx, v = STATE.view, W = RH.W, H = RH.H;
    var vx0 = v.cx - W / 2 / v.s, vx1 = v.cx + W / 2 / v.s, vy0 = v.cy - H / 2 / v.s, vy1 = v.cy + H / 2 / v.s;
    var X = function (x) { return (x - v.cx) * v.s + W / 2; }, Y = function (y) { return (y - v.cy) * v.s + H / 2; };
    var overlaps = function (bb) { return !(bb[2] < vx0 || bb[0] > vx1 || bb[3] < vy0 || bb[1] > vy1); };
    ctx.setTransform(RH.dpr, 0, 0, RH.dpr, 0, 0); ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = C.night; ctx.fillRect(0, 0, W, H);
    // coastlines + borders (culled per ring)
    ctx.strokeStyle = 'rgba(147,164,184,0.33)'; ctx.lineWidth = 0.8;
    STATE.geo.feats.forEach(function (ft) {
      var bb = ft.bbox, fb = [bb[0], -mercY(Math.min(85, bb[3])), bb[2], -mercY(Math.max(-85, bb[1]))];
      if (!overlaps(fb)) return;
      prepFeature(ft).forEach(function (r) {
        if (!overlaps(r.bb)) return;
        var stepR = Math.max(1, Math.floor(r.n / Math.max(12, Math.max(r.bb[2] - r.bb[0], r.bb[3] - r.bb[1]) * v.s / 2)));
        ctx.beginPath(); ctx.moveTo(X(r.xs[0]), Y(r.ys[0]));
        for (var i = stepR; i < r.n; i += stepR) ctx.lineTo(X(r.xs[i]), Y(r.ys[i]));
        ctx.closePath(); ctx.stroke();
      });
    });
    // routes in view
    var vis = m.gps.filter(function (a) { return a.px && overlaps(a.px.bb); });
    var alpha = Math.max(0.05, Math.min(0.7, 2.4 / Math.sqrt(Math.max(1, vis.length))));
    ctx.globalCompositeOperation = 'lighter'; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    var zoomBoost = Math.max(0, Math.min(1.2, Math.log10(v.s / 2000))); // thicker strokes at street level
    [[3.0 + 2 * zoomBoost, alpha * 0.35], [1.1 + 0.6 * zoomBoost, alpha]].forEach(function (pass) {
      ctx.lineWidth = pass[0]; ctx.strokeStyle = 'rgba(77,148,255,' + pass[1].toFixed(3) + ')';
      vis.forEach(function (a) {
        var p = a.px, ext = Math.max(p.bb[2] - p.bb[0], p.bb[3] - p.bb[1]) * v.s;
        var st = Math.max(1, Math.floor(p.n / Math.max(6, ext / 2))); // ~1 point per 2 px
        ctx.beginPath(); ctx.moveTo(X(p.xs[0]), Y(p.ys[0]));
        for (var i = st; i < p.n; i += st) ctx.lineTo(X(p.xs[i]), Y(p.ys[i]));
        ctx.lineTo(X(p.xs[p.n - 1]), Y(p.ys[p.n - 1]));
        ctx.stroke();
      });
    });
    ctx.globalCompositeOperation = 'source-over';
    // snapshot (before scale bar) for instant gestures
    RH.sctx.setTransform(1, 0, 0, 1, 0, 0); RH.sctx.clearRect(0, 0, RH.snap.width, RH.snap.height);
    RH.sctx.drawImage(RH.cv, 0, 0); RH.snapView = { cx: v.cx, cy: v.cy, s: v.s };
    drawScaleBar(ctx, v, W, H);
    var km = vis.reduce(function (s2, a) { return s2 + a.km; }, 0);
    RH.overlay.textContent = vis.length + ' routes in view · ' + fmt(km) + ' km' +
      (STATE.routesDone ? '' : ' · loading routes ' + STATE.routesLoaded + '/' + STATE.routesTotal + ' years…');
  }
  function drawScaleBar(ctx, v, W, H) {
    var latC = Math.atan(Math.sinh(-v.cy * RAD)) / RAD;
    var kmPerPx = (1 / v.s) * 111.32 * Math.cos(latC * RAD);
    var steps = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
    var nice = steps.filter(function (x) { return x / kmPerPx < W * 0.2; }).pop() || steps[0];
    var bw = nice / kmPerPx;
    ctx.strokeStyle = '#c9d6e6'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(W - 14 - bw, H - 14); ctx.lineTo(W - 14, H - 14);
    ctx.moveTo(W - 14 - bw, H - 18); ctx.lineTo(W - 14 - bw, H - 10); ctx.moveTo(W - 14, H - 18); ctx.lineTo(W - 14, H - 10); ctx.stroke();
    ctx.fillStyle = '#c9d6e6'; ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(nice < 1 ? (nice * 1000) + ' m' : fmt(nice) + ' km', W - 14, H - 22);
  }
  function bindHeatEvents() {
    var cv = RH.cv;
    function local(e) { var r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * RH.W / r.width, (e.clientY - r.top) * RH.H / r.height]; }
    cv.addEventListener('wheel', function (e) {
      e.preventDefault();
      var p = local(e), unit = e.deltaMode === 1 ? 0.06 : e.deltaMode === 2 ? 1 : 0.0022;
      zoomAt(p[0], p[1], Math.exp(-e.deltaY * unit), false); // trackpad pinch arrives as ctrl+wheel: same path
    }, { passive: false });
    cv.addEventListener('dblclick', function (e) { var p = local(e); zoomAt(p[0], p[1], e.shiftKey ? 0.5 : 2, true); });
    cv.addEventListener('pointerdown', function (e) {
      cv.setPointerCapture(e.pointerId); cancelAnim();
      RH.pointers[e.pointerId] = local(e); startGesture();
    });
    cv.addEventListener('pointermove', function (e) {
      if (!RH.pointers[e.pointerId]) return;
      RH.pointers[e.pointerId] = local(e);
      var g = RH.gesture, ids = Object.keys(RH.pointers);
      if (!g) return;
      if (ids.length === 1) {
        var p = RH.pointers[ids[0]];
        STATE.view = { cx: g.v.cx - (p[0] - g.p[0]) / g.v.s, cy: g.v.cy - (p[1] - g.p[1]) / g.v.s, s: g.v.s };
      } else if (ids.length >= 2) {
        var a = RH.pointers[ids[0]], b = RH.pointers[ids[1]];
        var mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
        var ns = clampScale(g.v.s * d / g.d), w = [(g.mid[0] - RH.W / 2) / g.v.s + g.v.cx, (g.mid[1] - RH.H / 2) / g.v.s + g.v.cy];
        STATE.view = { cx: w[0] - (mid[0] - RH.W / 2) / ns, cy: w[1] - (mid[1] - RH.H / 2) / ns, s: ns };
      }
      STATE.viewTouched = true; cv.classList.add('dragging'); quick();
    });
    function end(e) {
      delete RH.pointers[e.pointerId];
      if (Object.keys(RH.pointers).length) startGesture(); else { RH.gesture = null; cv.classList.remove('dragging'); }
      clearTimeout(RH.idle); RH.idle = setTimeout(fullDraw, IDLE_MS);
    }
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  }
  function startGesture() {
    var ids = Object.keys(RH.pointers), v = STATE.view;
    if (ids.length === 1) RH.gesture = { p: RH.pointers[ids[0]].slice(), v: { cx: v.cx, cy: v.cy, s: v.s } };
    else if (ids.length >= 2) {
      var a = RH.pointers[ids[0]], b = RH.pointers[ids[1]];
      RH.gesture = { mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, v: { cx: v.cx, cy: v.cy, s: v.s } };
    }
  }

  // ---------- 4. Explorer squares ----------
  function drawSquares(bx, m) {
    bx.textContent = '';
    var T = m.tiles;
    if (!T) { bx.appendChild(el('p', 'hint', 'Waiting for routes…')); return; }
    if (!T.local.length) { bx.appendChild(el('p', 'hint', 'No tiles near home.')); return; }
    var xs = T.local.map(function (p) { return p[0]; }), ys = T.local.map(function (p) { return p[1]; });
    xs.sort(function (a, b) { return a - b; }); ys.sort(function (a, b) { return a - b; });
    var q = function (arr, p) { return arr[Math.floor(p * (arr.length - 1))]; };
    var x0 = q(xs, 0.02) - 3, x1 = q(xs, 0.98) + 3, y0 = q(ys, 0.02) - 3, y1 = q(ys, 0.98) + 3;
    var W = widthOf(bx), cols = x1 - x0 + 1, rows = y1 - y0 + 1;
    var cs = Math.max(2, Math.min(W / cols, 520 / rows)), H = Math.round(rows * cs), Wd = Math.round(cols * cs);
    var dpr = window.devicePixelRatio || 1, cv = el('canvas');
    cv.width = Wd * dpr; cv.height = H * dpr; cv.style.width = Wd + 'px'; cv.style.height = H + 'px'; cv.style.maxWidth = '100%';
    var ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
    ctx.fillStyle = C.sea; ctx.fillRect(0, 0, Wd, H);
    // borders for orientation
    var tl = tileToLatLon(x0, y0), brc = tileToLatLon(x1 + 1, y1 + 1);
    ctx.strokeStyle = '#cfd7e0'; ctx.lineWidth = 1;
    STATE.geo.feats.forEach(function (ft) {
      var bb = ft.bbox; if (bb[2] < tl[1] || bb[0] > brc[1] || bb[3] < brc[0] || bb[1] > tl[0]) return;
      ft.rings.forEach(function (r) {
        ctx.beginPath(); r.forEach(function (p, i) { var t = tileXY(p[1], p[0]); var X = (t[0] - x0) * cs, Y = (t[1] - y0) * cs; if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); });
        ctx.stroke();
      });
    });
    T.local.forEach(function (p) {
      if (p[0] < x0 || p[0] > x1 || p[1] < y0 || p[1] > y1) return;
      var k = p[0] + ',' + p[1];
      ctx.fillStyle = T.cluster[k] ? C.blue : '#a9c8ef';
      ctx.fillRect((p[0] - x0) * cs + 0.5, (p[1] - y0) * cs + 0.5, cs - 1, cs - 1);
    });
    if (T.maxSq.n > 0) {
      ctx.strokeStyle = C.blueDark; ctx.lineWidth = 2.5;
      ctx.strokeRect((T.maxSq.x - x0) * cs, (T.maxSq.y - y0) * cs, T.maxSq.n * cs, T.maxSq.n * cs);
    }
    ctx.fillStyle = '#fff'; ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc((T.home[0] - x0 + 0.5) * cs, (T.home[1] - y0 + 0.5) * cs, Math.max(3, cs * 0.45), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    bx.appendChild(cv);
    var lg = el('div', 'legend');
    [['#a9c8ef', 'visited tile'], [C.blue, 'max cluster (all 4 neighbours visited)']].forEach(function (x) {
      var sw = el('span', 'sw'); sw.style.background = x[0]; lg.appendChild(sw); lg.appendChild(el('span', null, x[1] + '  '));
    });
    var sq = el('span', 'sw'); sq.style.border = '2px solid ' + C.blueDark; sq.style.background = 'transparent'; lg.appendChild(sq);
    lg.appendChild(el('span', null, 'max square · ○ home'));
    bx.appendChild(lg);
  }

  // ---------- 5. Atlas growth ----------
  function drawGrowth(bx, m) {
    var G = m.growth; if (!G.length) return;
    var W = widthOf(bx), H = 240, M = { t: 40, r: 12, b: 26, l: 12 };
    var svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Cumulative countries and places by year' });
    var maxC = Math.max.apply(null, G.map(function (g) { return g.countries; })), maxP = Math.max.apply(null, G.map(function (g) { return g.places; }));
    var bw = (W - M.l - M.r) / G.length;
    var X = function (i) { return M.l + i * bw + bw / 2; };
    var yC = function (v) { return H - M.b - v / Math.max(1, maxC) * (H - M.t - M.b); };
    // places as light bars (right axis, scaled to the same height)
    G.forEach(function (g, i) {
      var h = g.places / Math.max(1, maxP) * (H - M.t - M.b);
      var r = s('rect', { x: X(i) - bw * 0.32, y: H - M.b - h, width: bw * 0.64, height: h, fill: '#e3ebf5', rx: 2 });
      hover(r, String(g.year), [g.countries + ' countries · ' + g.places + ' places so far',
        g.newC.length ? 'New: ' + g.newC.map(function (c) { return c.name; }).join(', ') : 'No new countries']);
      svg.appendChild(r);
      svg.appendChild(s('text', { x: X(i), y: H - M.b + 15, 'text-anchor': 'middle', 'font-size': G.length > 11 ? 9.5 : 11 },
        G.length > 11 ? "'" + String(g.year).slice(2) : String(g.year)));
    });
    // countries as a step line
    var d = '';
    G.forEach(function (g, i) { d += (i ? 'L' + (X(i) - bw / 2) + ' ' + yC(G[i - 1].countries) + 'L' + (X(i) - bw / 2) + ' ' + yC(g.countries) : 'M' + (X(i) - bw / 2) + ' ' + yC(g.countries)) + 'L' + (X(i) + bw / 2) + ' ' + yC(g.countries); });
    svg.appendChild(s('path', { d: d, fill: 'none', stroke: C.blue, 'stroke-width': 2.4 }));
    G.forEach(function (g, i) {
      if (!g.newC.length) return;
      svg.appendChild(s('text', { x: X(i), y: yC(g.countries) - 6, 'text-anchor': 'middle', 'font-size': 12 },
        g.newC.slice(0, 3).map(function (c) { return flag(c.a2); }).join('') + (g.newC.length > 3 ? '+' : '')));
    });
    svg.appendChild(s('text', { x: W - M.r, y: yC(maxC) - 22, 'text-anchor': 'end', class: 'val blue' }, maxC + ' countries'));
    svg.appendChild(s('text', { x: 4, y: 14 }, 'Blue step: countries · grey bars: named places (' + maxP + ' total)'));
    bx.appendChild(svg);
  }

  // ---------- 6. Country list ----------
  var countryListRef = null;
  function drawCountryList(p, m) {
    var ul = el('ul', 'clist'); countryListRef = { ul: ul, items: [] };
    var max = m.countries.length ? m.countries[0].km : 1;
    m.countries.forEach(function (c) {
      var li = el('li'), row = el('div', 'row'), nm = el('span', 'name');
      nm.appendChild(el('span', 'flag', flag(c.a2))); nm.appendChild(document.createTextNode(c.name));
      row.appendChild(nm); row.appendChild(el('span', 'km', fmt(c.km) + ' km · ' + c.runs + ' · since ' + c.first));
      li.appendChild(row);
      var bar = el('div', 'bar'); bar.style.width = Math.max(1.5, c.km / max * 100) + '%'; li.appendChild(bar);
      hover(li, flag(c.a2) + ' ' + c.name, [(c.cont || '') + ' · ' + Object.keys(c.places).length + ' places', 'Click to show its routes']);
      li.addEventListener('click', function () { setFocus({ kind: 'country', id: c.feat.id }); });
      ul.appendChild(li); countryListRef.items.push({ li: li, id: c.feat.id });
    });
    p.appendChild(ul); syncCountryList();
  }
  function syncCountryList() {
    if (!countryListRef) return;
    var f = STATE.focus || {};
    countryListRef.items.forEach(function (it) { it.li.className = f.kind === 'country' && f.id === it.id ? 'on' : ''; });
  }

  // ---------- Page ----------
  function kpi(parent, label, value, note, blue) {
    var k = el('div', 'kpi'); k.appendChild(el('div', 'label', label));
    k.appendChild(el('div', 'value' + (blue ? ' blue' : ''), value)); if (note) k.appendChild(el('div', 'note', note));
    parent.appendChild(k);
  }
  var squaresBox = null;
  function render() {
    var m = STATE.model; if (!m) return;
    root.textContent = '';
    worldPathCache = worldPathCache; // cached across renders (projection-only)
    var nC = m.countries.length, nCont = Object.keys(m.continents).length, far = m.furthest;
    var hdr = el('header'), h1 = el('h1');
    h1.appendChild(document.createTextNode('Timothy’s Running Atlas: '));
    h1.appendChild(el('span', 'accent', nC + ' countries on ' + nCont + ' continents'));
    if (far) h1.appendChild(document.createTextNode(', furthest run ' + fmt(far.dist) + ' km from home' + (far.loc ? ' (' + far.loc + ')' : '')));
    hdr.appendChild(h1);
    hdr.appendChild(el('p', 'sub', fmt(m.gps.length) + ' GPS runs in ' + m.places.length + ' named places since ' + m.years[0] +
      ' · ' + Object.keys(m.continents).join(', ')));
    root.appendChild(hdr);

    var k = el('div', 'kpis');
    kpi(k, 'Countries', String(nC), m.countries.slice(0, 8).map(function (c) { return flag(c.a2); }).join(''), true);
    kpi(k, 'Continents', String(nCont), Object.keys(m.continents).join(' · '));
    kpi(k, 'Places', fmt(m.places.length), 'named Garmin locations');
    kpi(k, 'Furthest from home', far ? fmt(far.dist) + ' km' : NULL_MARK, far ? (far.loc || '') + (far.country ? ' ' + flag(far.country.a2) : '') : null);
    [['Northernmost', m.north, function (a) { return fmtLat(a.lat); }], ['Southernmost', m.south, function (a) { return fmtLat(a.lat); }],
     ['Easternmost', m.east, function (a) { return fmtLon(a.lon); }], ['Westernmost', m.west, function (a) { return fmtLon(a.lon); }]
    ].forEach(function (x) { var a = x[1]; kpi(k, x[0], a ? x[2](a) : NULL_MARK, a ? (a.loc || '') + (a.country ? ' ' + flag(a.country.a2) : '') + (a.year ? ' · ' + a.year : '') : null); });
    var T = m.tiles;
    kpi(k, 'Explorer squares', T ? fmt(T.total) : '…', T ? 'max square ' + T.maxSq.n + '×' + T.maxSq.n + ' · cluster ' + fmt(T.clusterSize) : 'loading routes');
    root.appendChild(k);

    var s1 = el('section'); s1.appendChild(el('h2', null, 'The world')); root.appendChild(s1);
    var g1 = el('div', 'grid-wide'); s1.appendChild(g1);
    var pw = panel(g1, 'Where in the world', nC + ' countries shaded by km run; ' + (m.countries[0] ? m.countries[0].name + ' leads with ' + fmt(m.countries[0].km) + ' km.' : ''));
    drawWorld(box(pw), m);
    var pc = panel(g1, 'Countries', 'Sorted by km · runs · first year. Click to focus the route map.');
    drawCountryList(pc, m);

    var s2 = el('section'); s2.appendChild(el('h2', null, 'Distance & discovery')); root.appendChild(s2);
    var g2 = el('div', 'grid2'); s2.appendChild(g2);
    var pa = panel(g2, 'How far from home', 'Azimuthal equidistant map centred on home: distance and compass direction are true, and every spoke is a great circle.');
    drawAzimuthal(box(pa), m);
    var pg = panel(g2, 'The atlas grows', 'Cumulative countries per year, with the flags each year added.');
    drawGrowth(box(pg), m);

    var s3 = el('section'); s3.appendChild(el('h2', null, 'Routes')); root.appendChild(s3);
    var g3 = el('div', 'grid2'); s3.appendChild(g3);
    var pr = panel(g3, 'Route heatmap', 'Every GPS trace drawn on top of each other; brighter = run more often.', 'dark');
    buildRoutesPanel(pr);
    var ps = panel(g3, 'Explorer squares near home', 'Map tiles (zoom ' + TILE_Z + ', ~1.5 km) touched by any route. Max square = largest fully explored n×n block.');
    squaresBox = box(ps);
    drawSquares(squaresBox, m);

    root.appendChild(el('footer', null, 'Source: Garmin (published datasource), queried live · loaded ' + STATE.loadedAt.toLocaleString('en-GB') +
      ' · Scope: running, trail_running, treadmill_running · Guard: Average HR < ' + MIN_HR + ' bpm excluded (missing HR kept) · ' +
      'Countries derived from start points against Natural Earth 1:50m borders · Home = most-used start area.'));
  }

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { try { if (RHYTHM) { if (STATE.rhythmRows) renderRhythm(); } else if (ART) renderArt(); else render(); } catch (e) { renderError(e.message || String(e)); } }, 200);
  });

  function loadRoutes(ds, m) {
    STATE.routesTotal = m.years.length; STATE.routesLoaded = 0;
    var jobs = m.years.map(function (y) {
      return ds.queryAsync(routesQuery(y)).then(function (res) {
        extractData(res).forEach(function (r) {
          var a = m.byId[String(col(r, 'Id', 'Activity Id'))];
          var poly = col(r, 'Poly', 'Summary Polyline');
          if (a && poly) { a.route = decodePolyline(poly); if (!ART) prepRoute(a); }
        });
      }).catch(function () { /* one failed year shouldn't sink the page; counted below */ })
        .then(function () {
          STATE.routesLoaded++;
          if (ART) { window.RunningArt.progress(STATE.routesLoaded, STATE.routesTotal); return; }
          if (RH && !STATE.viewTouched && !(RH.anim)) STATE.view = viewFor(focusActs(m), RH.W, RH.H);
          if (RH && !RH.anim && !RH.gesture) fullDraw();
        });
    });
    return Promise.all(jobs).then(function () {
      STATE.routesDone = true;
      if (ART) { window.RunningArt.done(); return; }
      m.tiles = computeTiles(m);
      render();
    });
  }

  function renderArt() {
    if (!window.RunningArt) { renderError('art module (src/art.js) not loaded'); return; }
    window.RunningArt.render(root, STATE.model, { el: el, flag: flag, fmt: fmt, tip: tip, untip: untip, loadedAt: STATE.loadedAt });
  }
  function renderRhythm() {
    window.RunningRhythm.render(root, STATE.rhythmRows, { el: el, fmt: fmt, tip: tip, untip: untip, loadedAt: STATE.loadedAt });
  }
  function detectMode() {
    var wc = tableau.extensions.worksheetContent, ws = wc && wc.worksheet;
    var name = ws && ws.name || '';
    RHYTHM = /\brhythm\b/i.test(name);
    ART = !RHYTHM && /\bart\b/i.test(name);
  }

  function boot() {
    if (!root) return;
    root.appendChild(el('p', 'loading', 'Loading the atlas…'));
    if (!window.tableau || !tableau.extensions) { renderError('Extensions API not loaded'); return; }
    tableau.extensions.initializeAsync().then(function () { detectMode(); return getDataSources(); }).then(function (list) {
      var ds = findDataSource(list);
      if (!ds) { renderError('no data source found in the workbook'); return; }
      if (RHYTHM) {
        if (!window.RunningRhythm) { renderError('rhythm module (src/rhythm.js) not loaded'); return; }
        return ds.queryAsync(window.RunningRhythm.query(baseFilters())).then(function (res) {
          STATE.loadedAt = new Date(); STATE.rhythmRows = extractData(res); renderRhythm();
        });
      }
      STATE.geo = buildGeo();
      return ds.queryAsync({ fields: Q_ACTS.fields, filters: baseFilters() }).then(function (res) {
        STATE.loadedAt = new Date();
        STATE.model = buildModel(extractData(res), STATE.geo);
        STATE.focus = { kind: 'cluster', idx: 0 };
        if (ART) renderArt(); else render();
        return loadRoutes(ds, STATE.model);
      });
    }).catch(function (err) { renderError((err && (err.message || err.errorCode)) || String(err)); });
  }
  // Shared with export.js (Tableau → snapshot) and static-host.js (snapshot → GitHub Pages), so all three
  // build byte-identical queries and the snapshot replays exactly what the live app asks for.
  window.RunningQueries = {
    baseFilters: baseFilters,
    acts: function () { return { fields: Q_ACTS.fields, filters: baseFilters() }; },
    routes: routesQuery
  };
  boot();
})();
