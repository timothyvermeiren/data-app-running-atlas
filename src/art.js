(function () {
  'use strict';

  // Running Art — data-art pieces for the "Running Art" sheet of Timothy’s Running Atlas.
  // Uses the model app.js builds from the live Garmin queries. Canvas only, no libraries, no network.
  // window.RunningArt.render(root, model, helpers) builds the page; progress()/done() redraw as routes arrive.

  var RAD = Math.PI / 180;
  // Years: indigo → cyan → mint → gold → coral → pink (oldest → newest)
  var YEAR_STOPS = [[70, 92, 222], [47, 164, 217], [63, 208, 160], [242, 193, 78], [242, 107, 91], [236, 72, 140]];
  // Distance from home for away runs: 30 km (gold) → 10,000 km (blue-violet)
  var AWAY_STOPS = [[255, 206, 96], [255, 132, 80], [240, 72, 130], [176, 92, 232], [108, 124, 255]];
  var HOME_RGB = [172, 190, 214];
  var AWAY_MIN = 30, AWAY_MAX = 10000;
  var PIECES = [
    { id: 'bloom', name: 'Bloom', needsRoutes: true, layoutW: 1000 },
    { id: 'orbit', name: 'Orbit', needsRoutes: false, layoutW: 1000 },
    { id: 'glyphs', name: 'Glyphs', needsRoutes: true, layoutW: 1100 }
  ];
  var MONTHS = 'JFMAMJJASOND';
  var EXPORT = null;   // { w, scale } while rendering for print

  var A = { piece: 'bloom', order: 'date', yearHi: null, m: null, h: null, root: null,
            loaded: 0, total: 0, done: false, stage: null, legend: null, caption: null, title: null, timer: null };

  // ---------- small helpers ----------
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(stops, t) {
    t = clamp(t, 0, 1);
    var x = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), f = x - i, a = stops[i], b = stops[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }
  function rgba(c, a) { return 'rgba(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ',' + a + ')'; }
  function cssGrad(stops) { return 'linear-gradient(90deg,' + stops.map(function (c) { return rgba(c, 1); }).join(',') + ')'; }
  function yearRGB(y) { var m = A.m; var span = m.years[m.years.length - 1] - m.years[0]; return lerp(YEAR_STOPS, span ? (y - m.years[0]) / span : 1); }
  function isHome(a) { return a.lat === null || a.lat === undefined || a.cluster === 0; }
  function awayRGB(km) { return lerp(AWAY_STOPS, Math.log(Math.max(AWAY_MIN, km) / AWAY_MIN) / Math.log(AWAY_MAX / AWAY_MIN)); }
  function runRGB(a) { return isHome(a) ? HOME_RGB : awayRGB(a.dist || AWAY_MIN); }
  function ordinal(a) { return a.date ? a.date.y * 400 + a.date.m * 32 + a.date.d : 0; }
  function doy(d) { return (Date.UTC(d.y, d.m, d.d) - Date.UTC(d.y, 0, 1)) / 864e5; }
  function dateStr(d) { return d ? new Date(Date.UTC(d.y, d.m, d.d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—'; }
  function withRoutes() {
    return A.m.acts.filter(function (a) { return a.route && a.route.length > 1 && a.date; })
      .sort(function (a, b) { return ordinal(a) - ordinal(b); });
  }
  // Route in a local, north-up km frame around its own start point (cached on the activity)
  function local(a) {
    if (a._lk && a._lk.src === a.route) return a._lk;
    var r = a.route, n = r.length, lat0 = r[0][0], lon0 = r[0][1], kx = 111.32 * Math.cos(lat0 * RAD), ky = 110.574;
    var xs = new Float32Array(n), ys = new Float32Array(n), maxR = 0, bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (var i = 0; i < n; i++) {
      var x = (r[i][1] - lon0) * kx, y = (r[i][0] - lat0) * ky;
      xs[i] = x; ys[i] = y;
      var rr = Math.sqrt(x * x + y * y); if (rr > maxR) maxR = rr;
      if (x < bb[0]) bb[0] = x; if (y < bb[1]) bb[1] = y; if (x > bb[2]) bb[2] = x; if (y > bb[3]) bb[3] = y;
    }
    a._lk = { src: r, xs: xs, ys: ys, n: n, maxR: maxR, bb: bb };
    return a._lk;
  }
  function hiDpi(cv, w, h) {
    var dpr = EXPORT ? EXPORT.scale : Math.min(3, window.devicePixelRatio || 1);
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    var ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }
  function placeLine(a) {
    var c = a.country;
    return (a.loc || (c ? c.name : 'Unknown place')) + (c && c.a2 ? ' ' + A.h.flag(c.a2) : '');
  }
  function runTip(evt, a) {
    var lines = [placeLine(a), A.h.fmt(a.km, 1) + ' km'];
    if (a.lat === null) lines.push('no GPS (treadmill or indoor)');
    else if (!isHome(a)) lines.push(A.h.fmt(a.dist) + ' km from home');
    A.h.tip(evt, dateStr(a.date), lines);
  }
  function stageSize(square) {
    if (EXPORT) return { w: EXPORT.w, side: EXPORT.w };
    var w = Math.max(320, Math.floor(A.stage.clientWidth || 800));
    if (!square) return { w: w };
    var top = A.stage.getBoundingClientRect().top + (window.scrollY || 0);
    var avail = Math.max(460, (window.innerHeight || 900) - Math.min(top, 220) - 40);
    return { w: w, side: Math.floor(Math.min(w, avail, 1100)) };
  }
  function loadingNote(parent) {
    if (A.done || EXPORT) return;
    var n = A.total ? 'Drawing routes… ' + A.loaded + ' of ' + A.total + ' years loaded' : 'Loading routes…';
    parent.appendChild(A.h.el('div', 'art-loading', n));
  }

  // ---------- Bloom: every route, moved so it starts in the centre ----------
  function drawBloom() {
    var size = stageSize(true), side = size.side;
    var wrap = A.h.el('div', 'art-canvas'); A.stage.appendChild(wrap);
    var cv = document.createElement('canvas'); wrap.appendChild(cv);
    var ctx = hiDpi(cv, side, side);
    var cx = side / 2, cy = side / 2, R = side * 0.45;

    var bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, side * 0.72);
    bg.addColorStop(0, '#141c2e'); bg.addColorStop(0.66, '#05070c'); bg.addColorStop(1, '#05070c');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, side, side);

    var acts = withRoutes();
    if (!acts.length) { loadingNote(wrap); return; }
    var radii = acts.map(function (a) { return local(a).maxR; }).sort(function (x, y) { return x - y; });
    // Soft radial compression: r → R·tanh(r/k), k set so 90% of runs stay within ~85% of the radius
    var k = Math.max(0.5, radii[Math.floor(0.9 * (radii.length - 1))] / 1.256);
    function rad(km) { return R * Math.tanh(km / k); }

    // Scale rings (distance from the start)
    ctx.save();
    ctx.setLineDash([2, 4]); ctx.lineWidth = 1; ctx.font = '10.5px system-ui, sans-serif'; ctx.textAlign = 'left';
    var lastR = -99;
    [[5, '5 km'], [10, '10 km'], [21.0975, 'half marathon'], [42.195, 'marathon']].forEach(function (rg) {
      var r = rad(rg[0]); if (r - lastR < 26 || r > R * 1.02) return; lastR = r;
      ctx.strokeStyle = 'rgba(255,255,255,0.075)'; ctx.beginPath(); ctx.arc(cx, cy, r, 0, 2 * Math.PI); ctx.stroke();
      ctx.fillStyle = 'rgba(200,214,232,0.42)';
      ctx.fillText(rg[1], cx + r * Math.cos(-Math.PI / 4) + 4, cy + r * Math.sin(-Math.PI / 4) - 4);
    });
    ctx.restore();

    var n = acts.length, alpha = clamp(2.3 / Math.sqrt(n), 0.04, 0.5);
    ctx.globalCompositeOperation = 'lighter'; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    [[2.8, 0.2], [0.8, 1]].forEach(function (pass) {
      ctx.lineWidth = pass[0];
      acts.forEach(function (a) {
        var L = local(a), c = yearRGB(a.year), dim = (A.yearHi !== null && a.year !== A.yearHi) ? 0.1 : 1;
        if (A.yearHi !== null && a.year === A.yearHi) dim = 2.2;
        ctx.strokeStyle = rgba(c, clamp(alpha * pass[1] * dim, 0, 1));
        ctx.beginPath();
        var lx = null, ly = null;
        for (var i = 0; i < L.n; i++) {
          var x = L.xs[i], y = L.ys[i], rr = Math.sqrt(x * x + y * y), sc = rr > 1e-6 ? rad(rr) / rr : 0;
          var px = cx + x * sc, py = cy - y * sc;
          if (i === 0) { ctx.moveTo(px, py); lx = px; ly = py; continue; }
          var dx = px - lx, dy = py - ly;
          if (dx * dx + dy * dy < 0.5 && i < L.n - 1) continue;
          ctx.lineTo(px, py); lx = px; ly = py;
        }
        ctx.stroke();
      });
    });
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx, cy, 1.6, 0, 2 * Math.PI); ctx.fill();
    loadingNote(wrap);

    // Legend: clickable years
    var lg = A.legend; lg.textContent = '';
    lg.appendChild(A.h.el('span', 'art-lg-label', 'Year · click to isolate'));
    A.m.years.forEach(function (y) {
      var b = A.h.el('button', 'art-year' + (A.yearHi === y ? ' on' : ''));
      var dot = A.h.el('span', 'dot'); dot.style.background = rgba(yearRGB(y), 1); b.appendChild(dot);
      b.appendChild(document.createTextNode(String(y)));
      b.addEventListener('click', function () { A.yearHi = A.yearHi === y ? null : y; redraw(); });
      lg.appendChild(b);
    });
    A.caption.textContent = fmtN(n) + ' GPS runs, each shifted so it starts at the centre, north up. Distance from the start is compressed ' +
      '(r → tanh) so long runs still fit; the dotted rings mark 5 km, 10 km, half and full marathon. Lines add up: brighter means more runs ' +
      'went that way. Colour is the year. Treadmill runs have no route and are left out.';
  }

  // ---------- Orbit: every run on a spiral, one turn per year ----------
  function drawOrbit() {
    var size = stageSize(true), side = size.side, m = A.m;
    var wrap = A.h.el('div', 'art-canvas'); A.stage.appendChild(wrap);
    var cv = document.createElement('canvas'); wrap.appendChild(cv);
    var ctx = hiDpi(cv, side, side);
    var cx = side / 2, cy = side / 2, R = side / 2 - 30, r0 = R * 0.14;
    var bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, side * 0.72);
    bg.addColorStop(0, '#111827'); bg.addColorStop(0.66, '#05070c'); bg.addColorStop(1, '#05070c');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, side, side);

    var y0 = m.years[0], nY = m.years[m.years.length - 1] - y0 + 1;
    function pos(d) {
      var f = doy(d) / 365.25, t = (d.y - y0) + f, ang = -Math.PI / 2 + 2 * Math.PI * f, r = r0 + (R - r0) * t / nY;
      return [cx + r * Math.cos(ang), cy + r * Math.sin(ang), ang, r];
    }
    // Guide spiral + month ticks + year labels
    ctx.strokeStyle = 'rgba(255,255,255,0.07)'; ctx.lineWidth = 1; ctx.beginPath();
    for (var s = 0; s <= nY * 240; s++) {
      var t = s / 240, ang = -Math.PI / 2 + 2 * Math.PI * (t % 1), r = r0 + (R - r0) * t / nY;
      if (s === 0) ctx.moveTo(cx + r * Math.cos(ang), cy + r * Math.sin(ang)); else ctx.lineTo(cx + r * Math.cos(ang), cy + r * Math.sin(ang));
    }
    ctx.stroke();
    ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (var mo = 0; mo < 12; mo++) {
      var a2 = -Math.PI / 2 + 2 * Math.PI * (mo + 0.5) / 12;
      ctx.fillStyle = 'rgba(170,186,208,0.55)';
      ctx.fillText(MONTHS[mo], cx + (R + 17) * Math.cos(a2), cy + (R + 17) * Math.sin(a2));
    }

    var acts = m.acts.filter(function (a) { return a.date; }).sort(function (a, b) { return ordinal(a) - ordinal(b); });
    var hits = [];
    function dotR(km) { return 1.1 + Math.sqrt(Math.max(0, km)) * 0.95 * clamp(side / 800, 0.7, 1.4); }
    ctx.globalCompositeOperation = 'lighter';
    acts.forEach(function (a) {
      if (!isHome(a)) return;
      var p = pos(a.date), rr = dotR(a.km);
      ctx.fillStyle = rgba(HOME_RGB, 0.42); ctx.beginPath(); ctx.arc(p[0], p[1], rr, 0, 2 * Math.PI); ctx.fill();
      hits.push({ x: p[0], y: p[1], r: rr, a: a });
    });
    acts.forEach(function (a) {
      if (isHome(a)) return;
      var p = pos(a.date), rr = dotR(a.km), c = awayRGB(a.dist);
      ctx.shadowBlur = 10; ctx.shadowColor = rgba(c, 0.9);
      ctx.fillStyle = rgba(c, 0.92); ctx.beginPath(); ctx.arc(p[0], p[1], rr, 0, 2 * Math.PI); ctx.fill();
      hits.push({ x: p[0], y: p[1], r: rr, a: a });
    });
    ctx.shadowBlur = 0; ctx.globalCompositeOperation = 'source-over';

    // Year labels on the January line, on a dark backing so they read over the dots
    var step = (R - r0) / nY < 12 ? 2 : 1;
    ctx.font = '10px system-ui, sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (var yy = y0; yy < y0 + nY; yy += step) {
      var ry = r0 + (R - r0) * (yy - y0) / nY, tw = ctx.measureText(String(yy)).width;
      ctx.fillStyle = 'rgba(5,7,12,0.72)'; ctx.fillRect(cx - 9 - tw, cy - ry - 6, tw + 6, 12);
      ctx.fillStyle = 'rgba(190,204,224,0.8)'; ctx.fillText(String(yy), cx - 6, cy - ry);
    }

    // Flag at the first run in every new country (home country excluded)
    var homeC = m.clusters[0] && m.clusters[0].country, seen = {};
    if (homeC) seen[homeC.id] = true;
    ctx.font = '13px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",system-ui,sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    acts.forEach(function (a) {
      var c = a.country; if (!c || seen[c.id]) return; seen[c.id] = true;
      var p = pos(a.date), off = p[3] + dotR(a.km) + 11;
      ctx.fillText(c.a2 ? A.h.flag(c.a2) : '•', cx + off * Math.cos(p[2]), cy + off * Math.sin(p[2]));
    });

    cv.addEventListener('mousemove', function (e) {
      var b = cv.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, best = null, bd = 64;
      hits.forEach(function (h) { var d = (h.x - x) * (h.x - x) + (h.y - y) * (h.y - y) - h.r * h.r; if (d < bd) { bd = d; best = h; } });
      if (best) runTip(e, best.a); else A.h.untip();
    });
    cv.addEventListener('mouseleave', A.h.untip);

    legendDistance(true);
    A.caption.textContent = 'Every run since ' + y0 + ' (' + fmtN(acts.length) + ') on a spiral: one turn per year, January at the top, clockwise, ' +
      'years growing outwards. Dot size is distance. Runs near home are pale; runs away glow, coloured by how far from home they were. ' +
      'A flag marks the first run in each new country.';
  }

  // ---------- Glyphs: every run drawn as a letter ----------
  function drawGlyphs() {
    var W = stageSize(false).w, m = A.m;
    var acts = withRoutes();
    var wrap = A.h.el('div', 'art-canvas'); A.stage.appendChild(wrap);
    var byDist = A.order === 'distance';
    var groups = [];
    if (byDist) groups.push({ label: null, acts: acts.slice().sort(function (a, b) { return a.km - b.km; }) });
    else m.years.forEach(function (y) {
      var g = acts.filter(function (a) { return a.year === y; }); if (g.length) groups.push({ label: String(y), acts: g });
    });
    var labelW = byDist ? 8 : 46, pad = 14, target = Math.max(520, W * 1.15), g = 40, cols, H;
    function layout(gs) {
      cols = Math.max(4, Math.floor((W - labelW - pad) / gs));
      var h = pad * 2; groups.forEach(function (gr) { h += Math.ceil(gr.acts.length / cols) * gs + gs * 0.45; });
      return h;
    }
    for (; g > 12; g--) { H = layout(g); if (H <= target) break; }
    H = layout(g);
    var cv = document.createElement('canvas'); wrap.appendChild(cv);
    var ctx = hiDpi(cv, W, Math.max(200, Math.ceil(H)));
    ctx.fillStyle = '#080c14'; ctx.fillRect(0, 0, W, H);
    if (!acts.length) { loadingNote(wrap); legendDistance(false); return; }

    var hits = [], y = pad, inner = g * 0.8;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    groups.forEach(function (gr) {
      if (gr.label) {
        ctx.fillStyle = 'rgba(170,186,208,0.6)'; ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(gr.label, 6, y + g / 2);
      }
      gr.acts.forEach(function (a, i) {
        var col = i % cols, row = Math.floor(i / cols), x0 = labelW + col * g, y0 = y + row * g;
        var L = local(a), w = L.bb[2] - L.bb[0], h = L.bb[3] - L.bb[1], sc = inner / Math.max(w, h, 0.05);
        var ox = x0 + g / 2 - (L.bb[0] + w / 2) * sc, oy = y0 + g / 2 + (L.bb[1] + h / 2) * sc;
        var c = runRGB(a), away = !isHome(a);
        ctx.lineWidth = g > 24 ? 1.15 : 0.9;
        ctx.strokeStyle = rgba(c, away ? 0.95 : 0.72);
        if (away) { ctx.shadowBlur = 6; ctx.shadowColor = rgba(c, 0.8); } else ctx.shadowBlur = 0;
        var stepI = Math.max(1, Math.floor(L.n / 160));
        ctx.beginPath(); ctx.moveTo(ox + L.xs[0] * sc, oy - L.ys[0] * sc);
        for (var j = stepI; j < L.n; j += stepI) ctx.lineTo(ox + L.xs[j] * sc, oy - L.ys[j] * sc);
        ctx.lineTo(ox + L.xs[L.n - 1] * sc, oy - L.ys[L.n - 1] * sc);
        ctx.stroke();
        hits.push({ x: x0, y: y0, a: a });
      });
      y += Math.ceil(gr.acts.length / cols) * g + g * 0.45;
    });
    ctx.shadowBlur = 0;
    cv.addEventListener('mousemove', function (e) {
      var b = cv.getBoundingClientRect(), x = e.clientX - b.left, yy = e.clientY - b.top, hit = null;
      for (var i = 0; i < hits.length; i++) { var h = hits[i]; if (x >= h.x && x < h.x + g && yy >= h.y && yy < h.y + g) { hit = h; break; } }
      if (hit) runTip(e, hit.a); else A.h.untip();
    });
    cv.addEventListener('mouseleave', A.h.untip);
    loadingNote(wrap);

    legendDistance(false);
    var ctr = A.h.el('span', 'art-order');
    [['date', 'By date'], ['distance', 'By distance']].forEach(function (o) {
      var b = A.h.el('button', 'art-year' + (A.order === o[0] ? ' on' : ''), o[1]);
      b.addEventListener('click', function () { A.order = o[0]; redraw(); });
      ctr.appendChild(b);
    });
    A.legend.insertBefore(ctr, A.legend.firstChild);
    A.caption.textContent = fmtN(acts.length) + ' GPS runs, each drawn as its own shape, scaled to fit its cell and north up, like letters in a ' +
      'decade-long text. ' + (byDist ? 'Ordered from shortest to longest run.' : 'One line per year, in date order.') +
      ' Pale shapes are runs near home; glowing ones were away, coloured by distance from home. Hover any glyph for the run.';
  }

  function legendDistance(withSize) {
    var lg = A.legend; lg.textContent = '';
    var hs = A.h.el('span', 'art-sw'); hs.style.background = rgba(HOME_RGB, 0.8); lg.appendChild(hs);
    lg.appendChild(A.h.el('span', 'art-lg-label', 'near home (< 30 km)'));
    lg.appendChild(A.h.el('span', 'art-lg-label gap', '30 km'));
    var gb = A.h.el('span', 'art-grad'); gb.style.background = cssGrad(AWAY_STOPS); lg.appendChild(gb);
    lg.appendChild(A.h.el('span', 'art-lg-label', '10,000+ km from home'));
    if (withSize) lg.appendChild(A.h.el('span', 'art-lg-label gap', 'Dot size = run distance'));
  }
  function fmtN(v) { return A.h.fmt(v); }


  // ---------- print export (src/poster.js) ----------
  // Redraw the current piece offscreen with every canvas pixel multiplied by `scale` (lines, glows and labels keep
  // their proportions). Legend/caption writes go to throwaway elements so the page itself is untouched.
  function exportPiece(layoutW, scale) {
    var saved = { stage: A.stage, legend: A.legend, caption: A.caption, title: A.title };
    var host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:-100000px;top:0;width:' + layoutW + 'px;';
    document.body.appendChild(host);
    A.stage = host; A.legend = document.createElement('div'); A.caption = document.createElement('p'); A.title = null;
    EXPORT = { w: layoutW, scale: scale };
    var cap = '';
    try { if (A.piece === 'bloom') drawBloom(); else if (A.piece === 'orbit') drawOrbit(); else drawGlyphs(); cap = A.caption.textContent; }
    finally { EXPORT = null; A.stage = saved.stage; A.legend = saved.legend; A.caption = saved.caption; A.title = saved.title; }
    var cv = host.querySelector('canvas'); host.remove();
    if (!cv) throw new Error('nothing was drawn');
    return { canvas: cv, caption: cap };
  }
  function openPoster() {
    if (!window.ArtPoster) return;
    var names = { bloom: 'Every route starts in the centre', orbit: 'A decade of running on a spiral', glyphs: 'Every run is a letter' }, p = PIECES.filter(function (x) { return x.id === A.piece; })[0];
    window.ArtPoster.open({
      title: p.name, subtitle: names[p.id] + (A.yearHi !== null ? ' · ' + A.yearHi : ''), slug: p.id + (A.yearHi !== null ? '-' + A.yearHi : ''),
      kicker: 'Timothy’s Running Atlas · Running Art', orientation: p.orient || 'portrait', layoutW: p.layoutW || 1000,
      credit: [h0().fmt(A.m.acts.length) + ' runs · ' + A.m.countries.length + ' countries · ' + A.m.years[0] + '–' + A.m.years[A.m.years.length - 1], 'Garmin data, drawn live in a Tableau data app · ' + new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })], render: exportPiece
    });
  }
  function h0() { return A.h; }
  function posterButton(h, parent) {
    var b = h.el('button', 'art-tab art-poster', '⤓ Poster');
    b.title = 'Render the current piece as a print-ready poster (PDF, PNG or JPEG)';
    b.addEventListener('click', openPoster);
    parent.appendChild(b); A.posterBtn = b;
  }

  // ---------- page ----------
  function redraw() {
    if (!A.stage) return;
    A.h.untip();
    A.stage.textContent = '';
    var p = PIECES.filter(function (x) { return x.id === A.piece; })[0];
    if (A.posterBtn) { var wait = p.needsRoutes && !A.done; A.posterBtn.disabled = wait; A.posterBtn.textContent = wait ? '⤓ Poster (routes loading…)' : '⤓ Poster'; }
    if (A.title) A.title.textContent = ({ bloom: 'Bloom — every route starts in the centre',
      orbit: 'Orbit — a decade of running on a spiral', glyphs: 'Glyphs — every run is a letter' })[p.id];
    try {
      if (p.id === 'bloom') drawBloom(); else if (p.id === 'orbit') drawOrbit(); else drawGlyphs();
    } catch (e) {
      A.stage.appendChild(A.h.el('p', 'error', 'Could not draw this piece: ' + (e.message || String(e))));
    }
  }

  function render(root, m, h) {
    A.root = root; A.m = m; A.h = h;
    document.body.classList.add('art-mode');
    root.textContent = '';
    var withGps = m.gps.length, nC = m.countries.length;
    var hdr = h.el('header', 'art-header');
    hdr.appendChild(h.el('div', 'art-kicker', 'Timothy’s Running Atlas'));
    var h1 = h.el('h1'); h1.appendChild(document.createTextNode('Running Art'));
    hdr.appendChild(h1);
    hdr.appendChild(h.el('p', 'sub', h.fmt(m.acts.length) + ' runs · ' + h.fmt(withGps) + ' with GPS · ' + nC + ' countries · ' +
      m.years[0] + '–' + m.years[m.years.length - 1] + ' · drawn three ways from the live Garmin data'));
    root.appendChild(hdr);

    var tabs = h.el('div', 'art-tabs');
    PIECES.forEach(function (p) {
      var b = h.el('button', 'art-tab' + (A.piece === p.id ? ' on' : ''), p.name);
      b.addEventListener('click', function () {
        A.piece = p.id;
        Array.prototype.forEach.call(tabs.children, function (c) { if (c !== A.posterBtn) c.classList.toggle('on', c === b); });
        redraw();
      });
      tabs.appendChild(b);
    });
    posterButton(h, tabs);
    root.appendChild(tabs);
    A.title = h.el('h2', 'art-title'); root.appendChild(A.title);
    A.stage = h.el('div', 'art-stage'); root.appendChild(A.stage);
    A.legend = h.el('div', 'art-legend'); root.appendChild(A.legend);
    A.caption = h.el('p', 'art-caption'); root.appendChild(A.caption);
    root.appendChild(h.el('footer', null, 'Source: Garmin (published datasource), queried live · loaded ' + h.loadedAt.toLocaleString('en-GB') +
      ' · Scope: running, trail_running, treadmill_running · Guard: Average HR < 40 bpm excluded (missing HR kept) · ' +
      'Home = most-used start area; “near home” = within the 30 km home cluster.'));
    redraw();
  }

  function progress(loaded, total) {
    A.loaded = loaded; A.total = total;
    var p = PIECES.filter(function (x) { return x.id === A.piece; })[0];
    if (!p || !p.needsRoutes) return;
    clearTimeout(A.timer); A.timer = setTimeout(redraw, 160);
  }
  function done() {
    A.done = true; clearTimeout(A.timer);
    var p = PIECES.filter(function (x) { return x.id === A.piece; })[0];
    if (p && p.needsRoutes) redraw();
  }

  window.RunningArt = { render: render, progress: progress, done: done };
})();
