(function () {
  'use strict';

  // Rhythm Art — non-geographic data art for the "Rhythm Art" sheet of Timothy’s Running Atlas.
  // Body & time: start time, duration, heart-rate zones, pace, cadence, elevation, training effect.
  // Has its own live query (RunningRhythm.query); app.js runs it and hands over the rows. Canvas only, no network.

  var YEAR_STOPS = [[70, 92, 222], [47, 164, 217], [63, 208, 160], [242, 193, 78], [242, 107, 91], [236, 72, 140]];
  var ZONE_RGB = [[74, 120, 228], [42, 180, 196], [150, 212, 80], [246, 166, 42], [240, 62, 92]];
  var ZONE_NAMES = ['Zone 1 · warm-up', 'Zone 2 · easy', 'Zone 3 · aerobic', 'Zone 4 · threshold', 'Zone 5 · max'];
  var NO_HR_RGB = [92, 104, 124];
  var PIECES = [{ id: 'pulse', name: 'Pulse', layoutW: 860 }, { id: 'wave', name: 'Waveform', layoutW: 1200, orient: 'landscape' },
                { id: 'harp', name: 'Harp', layoutW: 1200, orient: 'landscape' }];
  var EXPORT = null;   // { w, scale } while rendering for print
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var A = { piece: 'pulse', yearHi: null, runs: null, years: null, h: null, stage: null, legend: null, caption: null, title: null };

  // ---------- query ----------
  function query(baseFilters) {
    var f = [
      { fieldCaption: 'Activity Id', fieldAlias: 'Id' },
      { fieldCaption: 'Start Time Local', fieldAlias: 'Start' },
      { fieldCaption: 'Distance M', function: 'SUM', fieldAlias: 'DistM' },
      { fieldCaption: 'Duration S', function: 'SUM', fieldAlias: 'DurS' },
      { fieldCaption: 'Average Speed Mps', function: 'AVG', fieldAlias: 'Speed' },
      { fieldCaption: 'Average Hr Bpm', function: 'AVG', fieldAlias: 'HR' },
      { fieldCaption: 'Avg Run Cadence Spm', function: 'AVG', fieldAlias: 'Cad' },
      { fieldCaption: 'Elevation Gain M', function: 'SUM', fieldAlias: 'Elev' },
      { fieldCaption: 'Aerobic Training Effect', function: 'AVG', fieldAlias: 'TE' }
    ];
    for (var z = 1; z <= 5; z++) f.push({ fieldCaption: 'Hr Time In Zone ' + z + ' S', function: 'SUM', fieldAlias: 'Z' + z });
    return { fields: f, filters: baseFilters };
  }

  // ---------- parsing ----------
  function get(r, alias, caption, fn) {
    if (r[alias] !== undefined) return r[alias];
    if (fn && r[fn + '(' + caption + ')'] !== undefined) return r[fn + '(' + caption + ')'];
    if (r[caption] !== undefined) return r[caption];
    return null;
  }
  function num(v) { if (v === null || v === undefined || v === '') return null; var n = +v; return isFinite(n) ? n : null; }
  function parseStart(v) {
    if (v === null || v === undefined) return null;
    if (v instanceof Date) return { y: v.getFullYear(), m: v.getMonth(), d: v.getDate(), hr: v.getHours() + v.getMinutes() / 60 };
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(String(v));
    if (m) return { y: +m[1], m: +m[2] - 1, d: +m[3], hr: m[4] !== undefined ? +m[4] + (+m[5]) / 60 : null };
    var dt = new Date(String(v));
    return isNaN(dt) ? null : { y: dt.getFullYear(), m: dt.getMonth(), d: dt.getDate(), hr: dt.getHours() + dt.getMinutes() / 60 };
  }
  function buildRuns(rows) {
    var runs = [];
    rows.forEach(function (r) {
      var t = parseStart(get(r, 'Start', 'Start Time Local')); if (!t) return;
      var speed = num(get(r, 'Speed', 'Average Speed Mps', 'AVG'));
      var z = [], zt = 0;
      for (var i = 1; i <= 5; i++) { var v = num(get(r, 'Z' + i, 'Hr Time In Zone ' + i + ' S', 'SUM')) || 0; z.push(v); zt += v; }
      var hr = num(get(r, 'HR', 'Average Hr Bpm', 'AVG')), cad = num(get(r, 'Cad', 'Avg Run Cadence Spm', 'AVG'));
      var te = num(get(r, 'TE', 'Aerobic Training Effect', 'AVG'));
      runs.push({
        id: String(get(r, 'Id', 'Activity Id')), t: t, year: t.y,
        km: (num(get(r, 'DistM', 'Distance M', 'SUM')) || 0) / 1000,
        min: (num(get(r, 'DurS', 'Duration S', 'SUM')) || 0) / 60,
        pace: speed && speed > 1.2 && speed < 7.5 ? 1000 / speed / 60 : null,
        hr: hr && hr >= 40 ? hr : null, cad: cad && cad > 100 ? cad : null,
        elev: num(get(r, 'Elev', 'Elevation Gain M', 'SUM')), te: te && te > 0 ? te : null,
        zones: zt > 0 ? z : null, zt: zt
      });
    });
    runs.sort(function (a, b) { return key(a) - key(b); });
    return runs;
  }
  function key(r) { return r.t.y * 400 + r.t.m * 32 + r.t.d + (r.t.hr || 0) / 25; }

  // ---------- helpers ----------
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(stops, t) {
    t = clamp(t, 0, 1);
    var x = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), f = x - i, a = stops[i], b = stops[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }
  function rgba(c, a) { return 'rgba(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ',' + a + ')'; }
  function yearRGB(y) { var s = A.years[A.years.length - 1] - A.years[0]; return lerp(YEAR_STOPS, s ? (y - A.years[0]) / s : 1); }
  function doy(t) { return (Date.UTC(t.y, t.m, t.d) - Date.UTC(t.y, 0, 1)) / 864e5; }
  function hhmm(h) { var hh = Math.floor(h), mm = Math.round((h - hh) * 60); if (mm === 60) { hh++; mm = 0; } return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm; }
  function paceStr(p) { var mm = Math.floor(p), ss = Math.round((p - mm) * 60); if (ss === 60) { mm++; ss = 0; } return mm + ':' + (ss < 10 ? '0' : '') + ss + ' /km'; }
  function durStr(min) { var h = Math.floor(min / 60), m = Math.round(min - h * 60); return h ? h + 'h ' + (m < 10 ? '0' : '') + m : m + ' min'; }
  function dateStr(t) { return new Date(Date.UTC(t.y, t.m, t.d)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); }
  function quantile(arr, q) { if (!arr.length) return null; var s = arr.slice().sort(function (a, b) { return a - b; }); return s[Math.floor(q * (s.length - 1))]; }
  function hiDpi(cv, w, h) {
    var dpr = EXPORT ? EXPORT.scale : Math.min(3, window.devicePixelRatio || 1);
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.width = w + 'px'; cv.style.height = h + 'px';
    var ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); return ctx;
  }
  function canvasIn(w, h) {
    var wrap = A.h.el('div', 'art-canvas'); A.stage.appendChild(wrap);
    var cv = document.createElement('canvas'); wrap.appendChild(cv);
    return { cv: cv, ctx: hiDpi(cv, w, h) };
  }
  function stageW() { if (EXPORT) return EXPORT.w; return Math.max(320, Math.floor(A.stage.clientWidth || 900)); }
  function runTip(e, r) {
    var lines = [(r.t.hr !== null ? hhmm(r.t.hr) + ' · ' : '') + A.h.fmt(r.km, 1) + ' km in ' + durStr(r.min)];
    if (r.pace) lines.push('pace ' + paceStr(r.pace));
    if (r.hr) lines.push('avg HR ' + Math.round(r.hr) + ' bpm' + (r.te ? ' · training effect ' + r.te.toFixed(1) : ''));
    if (r.zones) lines.push('zones ' + r.zones.map(function (z) { return Math.round(z / r.zt * 100) + '%'; }).join(' · '));
    A.h.tip(e, dateStr(r.t), lines);
  }
  function yearLegend(label) {
    var lg = A.legend; lg.textContent = '';
    lg.appendChild(A.h.el('span', 'art-lg-label', label));
    A.years.forEach(function (y) {
      var b = A.h.el('button', 'art-year' + (A.yearHi === y ? ' on' : ''));
      var d = A.h.el('span', 'dot'); d.style.background = rgba(yearRGB(y), 1); b.appendChild(d);
      b.appendChild(document.createTextNode(String(y)));
      b.addEventListener('click', function () { A.yearHi = A.yearHi === y ? null : y; redraw(); });
      lg.appendChild(b);
    });
  }

  // ---------- Pulse: ridgelines of start time, one line per quarter ----------
  function drawPulse() {
    var runs = A.runs.filter(function (r) { return r.t.hr !== null; });
    var W = stageW(), y0 = A.years[0], y1 = A.years[A.years.length - 1];
    var rows = [];
    for (var y = y0; y <= y1; y++) for (var q = 0; q < 4; q++) rows.push({ y: y, q: q, runs: [] });
    runs.forEach(function (r) { rows[(r.t.y - y0) * 4 + Math.floor(r.t.m / 3)].runs.push(r); });
    while (rows.length && !rows[rows.length - 1].runs.length) rows.pop();   // drop future quarters
    while (rows.length && !rows[0].runs.length) rows.shift();
    var H0 = 3, H1 = 25, N = 265, BW = 0.75;            // 03:00–01:00, 5-minute grid, 45-minute kernel
    var kern = [];
    rows.forEach(function (row) {
      var d = new Float64Array(N);
      row.runs.forEach(function (r) {
        var w = r.min > 0 ? r.min : 30, h = r.t.hr < 3 ? r.t.hr + 24 : r.t.hr;
        for (var i = 0; i < N; i++) { var x = H0 + (H1 - H0) * i / (N - 1), u = (x - h) / BW; if (u > -4 && u < 4) d[i] += w * Math.exp(-0.5 * u * u); }
      });
      row.d = d; var mx = 0; for (var i = 0; i < N; i++) if (d[i] > mx) mx = d[i]; row.max = mx; kern.push(mx);
    });
    var gmax = quantile(kern, 0.97) || 1;
    var plotW = Math.min(W - 110, 700), left = Math.round((W - plotW) / 2);
    var dy = EXPORT ? clamp(Math.floor(W * 1.1 / rows.length), 7, 24) : clamp(Math.floor(600 / rows.length), 7, 16);   // taller, album-cover proportion for print
    var amp = dy * 5.2, top = Math.ceil(amp) + 18, H = top + rows.length * dy + 46;
    var c = canvasIn(W, H), ctx = c.ctx;
    ctx.fillStyle = '#05070c'; ctx.fillRect(0, 0, W, H);
    function X(i) { return left + plotW * i / (N - 1); }
    var hits = [];
    rows.forEach(function (row, k) {
      var base = top + k * dy, hi = A.yearHi !== null && row.y === A.yearHi, dim = A.yearHi !== null && !hi;
      ctx.beginPath(); ctx.moveTo(left - 30, base); ctx.lineTo(X(0), base);
      for (var i = 0; i < N; i++) ctx.lineTo(X(i), base - amp * 1.3 * Math.tanh(row.d[i] / gmax / 1.3));   // soft ceiling for outlier quarters
      ctx.lineTo(left + plotW + 30, base);
      ctx.fillStyle = '#05070c'; ctx.fill();
      ctx.lineWidth = hi ? 1.6 : 1.15;
      ctx.strokeStyle = hi ? rgba(yearRGB(row.y), 1) : (dim ? 'rgba(230,236,245,0.22)' : 'rgba(236,241,248,0.92)');
      ctx.stroke();
      if (row.q === 0) {
        ctx.fillStyle = dim ? 'rgba(150,164,184,0.3)' : 'rgba(170,186,208,0.75)'; ctx.font = '10.5px system-ui, sans-serif';
        ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(String(row.y), left - 38, base);
      }
      hits.push({ y: base, row: row });
    });
    ctx.fillStyle = 'rgba(150,164,184,0.7)'; ctx.font = '10.5px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    [6, 9, 12, 15, 18, 21].forEach(function (h) {
      var x = left + plotW * (h - H0) / (H1 - H0);
      ctx.fillRect(x - 0.5, H - 40, 1, 5); ctx.fillText(hhmm(h), x, H - 32);
    });
    c.cv.addEventListener('mousemove', function (e) {
      var b = c.cv.getBoundingClientRect(), yy = e.clientY - b.top, best = null;
      hits.forEach(function (h) { if (yy <= h.y + dy / 2 && yy > h.y - dy / 2) best = h; });
      if (!best) { A.h.untip(); return; }
      var row = best.row, n = row.runs.length, peak = 0, pi = 0;
      for (var i = 0; i < N; i++) if (row.d[i] > peak) { peak = row.d[i]; pi = i; }
      A.h.tip(e, 'Q' + (row.q + 1) + ' ' + row.y, n ? [n + ' runs · ' + durStr(row.runs.reduce(function (s, r) { return s + r.min; }, 0)),
        'busiest around ' + hhmm(H0 + (H1 - H0) * pi / (N - 1))] : ['no runs']);
    });
    c.cv.addEventListener('mouseleave', A.h.untip);
    yearLegend('Highlight a year');
    A.caption.textContent = 'When in the day the running happens. One line per quarter, oldest at the top; each line is the spread of start ' +
      'times that quarter (03:00 → 01:00), weighted by time on feet, so a tall peak means a lot of running started then. ' +
      A.h.fmt(runs.length) + ' runs, treadmill included. After Joy Division’s Unknown Pleasures, which drew a pulsar the same way.';
  }

  // ---------- Waveform: each year as an audio track ----------
  function drawWave() {
    var W = stageW(), runs = A.runs, left = 52, right = 14, rowH = clamp(Math.floor(760 / A.years.length), 44, 74);
    var H = 22 + A.years.length * rowH + 30, plotW = W - left - right;
    var c = canvasIn(W, H), ctx = c.ctx;
    ctx.fillStyle = '#05070c'; ctx.fillRect(0, 0, W, H);
    var maxMin = quantile(runs.map(function (r) { return r.min; }), 0.995) || 120;
    // envelope scale: smoothed daily minutes at a busy-but-normal week (p98 over all days)
    var envMax = (function () {
      var byDay = {}, kd = 6, vals = [];
      runs.forEach(function (r) { var k = Math.round(Date.UTC(r.t.y, r.t.m, r.t.d) / 864e5); byDay[k] = (byDay[k] || 0) + r.min; });
      var ks = Object.keys(byDay).map(Number); if (!ks.length) return 1;
      var lo = Math.min.apply(null, ks), hi = Math.max.apply(null, ks);
      for (var d = lo; d <= hi; d += 3) { var s2 = 0; for (var j = -18; j <= 18; j++) { var v = byDay[d + j]; if (v) s2 += v * Math.exp(-0.5 * (j / kd) * (j / kd)); } vals.push(s2); }
      return quantile(vals, 0.98) || 1;
    })();
    var bw = Math.max(1.4, Math.min(4, plotW / 366 * 0.9)), hits = [];
    A.years.forEach(function (y, k) {
      var mid = 22 + k * rowH + rowH / 2, half = rowH / 2 - 4, dim = A.yearHi !== null && A.yearHi !== y;
      ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.fillRect(left, mid - 0.5, plotW, 1);
      ctx.fillStyle = dim ? 'rgba(150,164,184,0.3)' : 'rgba(170,186,208,0.8)'; ctx.font = '10.5px system-ui, sans-serif';
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(String(y), left - 10, mid);
      // volume envelope: time on feet per day, smoothed over ~2 weeks (incl. the neighbouring years' edges)
      var env = new Float64Array(366), kd = 6;
      runs.forEach(function (r) {
        var off = (r.year - y) * 365.25 + doy(r.t); if (off < -3 * kd || off > 366 + 3 * kd) return;
        for (var d = Math.max(0, Math.floor(off - 3 * kd)); d < Math.min(366, Math.ceil(off + 3 * kd)); d++) { var u = (d - off) / kd; env[d] += r.min * Math.exp(-0.5 * u * u); }
      });
      ctx.beginPath(); ctx.moveTo(left, mid);
      for (var d = 0; d < 366; d++) ctx.lineTo(left + plotW * (d + 0.5) / 366, mid - half * Math.min(1, Math.sqrt(env[d] / envMax)));
      ctx.lineTo(left + plotW, mid);
      for (var d2 = 365; d2 >= 0; d2--) ctx.lineTo(left + plotW * (d2 + 0.5) / 366, mid + half * Math.min(1, Math.sqrt(env[d2] / envMax)));
      ctx.closePath();
      ctx.fillStyle = dim ? 'rgba(255,255,255,0.015)' : 'rgba(150,175,215,0.075)'; ctx.fill();
      ctx.strokeStyle = dim ? 'rgba(255,255,255,0.04)' : 'rgba(180,200,235,0.22)'; ctx.lineWidth = 0.8; ctx.stroke();
      ctx.globalAlpha = dim ? 0.18 : 1;
      runs.forEach(function (r) {
        if (r.year !== y) return;
        var x = left + plotW * (doy(r.t) + 0.5) / 366, len = half * Math.min(1, Math.sqrt(r.min / maxMin));
        if (r.zones) {
          var acc = 0;
          for (var z = 0; z < 5; z++) {   // zone 1 at the centre line, zone 5 at the tips
            var seg = len * r.zones[z] / r.zt; if (seg <= 0) continue;
            ctx.fillStyle = rgba(ZONE_RGB[z], 0.95);
            ctx.fillRect(x - bw / 2, mid - acc - seg, bw, seg); ctx.fillRect(x - bw / 2, mid + acc, bw, seg);
            acc += seg;
          }
        } else {
          ctx.fillStyle = rgba(NO_HR_RGB, 0.9); ctx.fillRect(x - bw / 2, mid - len, bw, len * 2);
        }
        hits.push({ x: x, y0: mid - len, y1: mid + len, r: r, mid: mid });
      });
      ctx.globalAlpha = 1;
    });
    ctx.fillStyle = 'rgba(150,164,184,0.7)'; ctx.font = '10.5px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    var cum = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    cum.forEach(function (d0, i) { ctx.fillText(MONTHS[i], left + plotW * (d0 + 15) / 366, H - 22); });
    c.cv.addEventListener('mousemove', function (e) {
      var b = c.cv.getBoundingClientRect(), x = e.clientX - b.left, yy = e.clientY - b.top, best = null, bd = 6;
      hits.forEach(function (h) { if (Math.abs(yy - h.mid) > rowH / 2) return; var d = Math.abs(h.x - x); if (d < bd) { bd = d; best = h; } });
      if (best) runTip(e, best.r); else A.h.untip();
    });
    c.cv.addEventListener('mouseleave', A.h.untip);

    var lg = A.legend; lg.textContent = '';
    ZONE_RGB.forEach(function (zc, i) {
      var sw = A.h.el('span', 'art-sw'); sw.style.background = rgba(zc, 1); lg.appendChild(sw);
      lg.appendChild(A.h.el('span', 'art-lg-label', ZONE_NAMES[i]));
    });
    var sw0 = A.h.el('span', 'art-sw'); sw0.style.background = rgba(NO_HR_RGB, 1); lg.appendChild(sw0);
    lg.appendChild(A.h.el('span', 'art-lg-label', 'no zone data'));
    var withZ = runs.filter(function (r) { return r.zones; }).length;
    A.caption.textContent = 'Each year played back as a sound file. Every run is a bar on its date; its height is time on feet (square-root scale), ' +
      'mirrored around the centre line; the pale envelope behind is the volume, time on feet smoothed over about two weeks. The colours are heart-rate zones stacked outwards: easy running hugs the line, hard efforts light up the tips. ' +
      'Silence is time off. ' + A.h.fmt(withZ) + ' of ' + A.h.fmt(runs.length) + ' runs have zone data. Hover a bar for the run.';
  }

  // ---------- Harp: every run as a string through seven measures ----------
  var AXES = [
    { k: 'start', label: 'Start time', get: function (r) { return r.t.hr; }, fmt: hhmm, fixed: [4, 24] },
    { k: 'km', label: 'Distance', get: function (r) { return r.km > 0.3 ? r.km : null; }, fmt: function (v) { return v.toFixed(0) + ' km'; } },
    { k: 'pace', label: 'Pace', get: function (r) { return r.pace; }, fmt: paceStr, invert: true },
    { k: 'hr', label: 'Avg heart rate', get: function (r) { return r.hr; }, fmt: function (v) { return Math.round(v) + ' bpm'; } },
    { k: 'cad', label: 'Cadence', get: function (r) { return r.cad; }, fmt: function (v) { return Math.round(v) + ' spm'; } },
    { k: 'elev', label: 'Climb', get: function (r) { return r.elev; }, fmt: function (v) { return Math.round(v) + ' m'; } },
    { k: 'te', label: 'Training effect', get: function (r) { return r.te; }, fmt: function (v) { return v.toFixed(1); }, fixed: [0, 5] }
  ];
  function drawHarp() {
    var W = stageW(), runs = A.runs, H = Math.round(clamp(W * 0.56, 440, 640));
    var c = canvasIn(W, H), ctx = c.ctx, top = 52, bot = H - 40, left = 70, right = W - 70;
    var bg = ctx.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, EXPORT ? '#05070c' : '#0a0f1a'); bg.addColorStop(1, '#05070c');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    var axes = AXES.map(function (a, i) {
      var vals = runs.map(a.get).filter(function (v) { return v !== null && v !== undefined && isFinite(v); });
      var lo = a.fixed ? a.fixed[0] : quantile(vals, 0.02), hi = a.fixed ? a.fixed[1] : quantile(vals, 0.98);
      if (lo === null || hi === null || hi <= lo) { lo = 0; hi = 1; }
      return { a: a, lo: lo, hi: hi, n: vals.length, x: left + (right - left) * i / (AXES.length - 1) };
    });
    function Y(ax, v) { var t = clamp((v - ax.lo) / (ax.hi - ax.lo), 0, 1); if (ax.a.invert) t = 1 - t; return bot - t * (bot - top); }
    // strings, oldest first so recent years sit on top
    var n = runs.length, alpha = clamp(5.5 / Math.sqrt(n), 0.04, 0.4);
    ctx.globalCompositeOperation = 'lighter'; ctx.lineWidth = 0.9;
    runs.forEach(function (r) {
      var hi = A.yearHi !== null && r.year === A.yearHi, dim = A.yearHi !== null && !hi;
      ctx.strokeStyle = rgba(yearRGB(r.year), clamp(alpha * (dim ? 0.12 : hi ? 3 : 1), 0, 1));
      ctx.beginPath(); var prev = null;
      axes.forEach(function (ax) {
        var v = ax.a.get(r);
        if (v === null || v === undefined || !isFinite(v)) { prev = null; return; }
        var p = [ax.x, Y(ax, v)];
        if (!prev) ctx.moveTo(p[0], p[1]);
        else { var mx = (prev[0] + p[0]) / 2; ctx.bezierCurveTo(mx, prev[1], mx, p[1], p[0], p[1]); }
        prev = p;
      });
      ctx.stroke();
    });
    ctx.globalCompositeOperation = 'source-over';
    // axes ("harp strings" frame)
    axes.forEach(function (ax) {
      ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fillRect(ax.x - 0.5, top - 6, 1, bot - top + 12);
      ctx.fillStyle = 'rgba(226,233,243,0.92)'; ctx.font = '600 11.5px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(ax.a.label, ax.x, top - 24);
      ctx.fillStyle = 'rgba(150,164,184,0.75)'; ctx.font = '10px system-ui, sans-serif';
      var tv = ax.a.invert ? ax.lo : ax.hi, bv = ax.a.invert ? ax.hi : ax.lo;
      ctx.fillText(ax.a.fmt(tv), ax.x, top - 10);
      ctx.textBaseline = 'top'; ctx.fillText(ax.a.fmt(bv), ax.x, bot + 9);
    });
    yearLegend('Year · click to isolate');
    A.caption.textContent = 'Every run (' + A.h.fmt(n) + ', treadmill included) is one string, plucked through seven measures from left to right; ' +
      'colour is the year. Where strings bundle, that is your typical run; strays are the odd ones out (late-night runs, races, hills). ' +
      'Pace is flipped so faster is higher. Each axis spans the 2nd–98th percentile; values beyond are pinned to the edge. A string breaks where the watch recorded nothing.';
  }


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
    try { if (A.piece === 'pulse') drawPulse(); else if (A.piece === 'wave') drawWave(); else drawHarp(); cap = A.caption.textContent; }
    finally { EXPORT = null; A.stage = saved.stage; A.legend = saved.legend; A.caption = saved.caption; A.title = saved.title; }
    var cv = host.querySelector('canvas'); host.remove();
    if (!cv) throw new Error('nothing was drawn');
    return { canvas: cv, caption: cap };
  }
  function openPoster() {
    if (!window.ArtPoster) return;
    var names = { pulse: 'When the running happens', wave: 'A decade as a sound file', harp: 'Every run is a string' }, p = PIECES.filter(function (x) { return x.id === A.piece; })[0];
    window.ArtPoster.open({
      title: p.name, subtitle: names[p.id] + (A.yearHi !== null ? ' · ' + A.yearHi : ''), slug: p.id + (A.yearHi !== null ? '-' + A.yearHi : ''),
      kicker: 'Timothy’s Running Atlas · Rhythm Art', orientation: p.orient || 'portrait', layoutW: p.layoutW || 1000,
      credit: [A.h.fmt(A.runs.length) + ' runs · ' + A.h.fmt(A.runs.reduce(function (s, r) { return s + r.min; }, 0) / 60) + ' hours on feet · ' + A.years[0] + '–' + A.years[A.years.length - 1], 'Garmin data, drawn live in a Tableau data app · ' + new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })], render: exportPiece
    });
  }
  function posterButton(h, parent) {
    var b = h.el('button', 'art-tab art-poster', '⤓ Poster');
    b.title = 'Render the current piece as a print-ready poster (PDF, PNG or JPEG)';
    b.addEventListener('click', openPoster);
    parent.appendChild(b); A.posterBtn = b;
  }

  // ---------- page ----------
  function redraw() {
    if (!A.stage) return;
    A.h.untip(); A.stage.textContent = '';
    if (A.title) A.title.textContent = ({ pulse: 'Pulse — when the running happens', wave: 'Waveform — a decade as a sound file',
      harp: 'Harp — every run is a string' })[A.piece];
    try { if (A.piece === 'pulse') drawPulse(); else if (A.piece === 'wave') drawWave(); else drawHarp(); }
    catch (e) { A.stage.appendChild(A.h.el('p', 'error', 'Could not draw this piece: ' + (e.message || String(e)))); }
  }
  function render(root, rows, h) {
    A.h = h; if (!A.runs) A.runs = buildRuns(rows);
    var yrs = {}; A.runs.forEach(function (r) { yrs[r.year] = true; });
    A.years = Object.keys(yrs).map(Number).sort(function (a, b) { return a - b; });
    document.body.classList.add('art-mode');
    root.textContent = '';
    if (!A.runs.length) { root.appendChild(h.el('p', 'error', 'No runs returned by the query.')); return; }
    var totMin = A.runs.reduce(function (s, r) { return s + r.min; }, 0);
    var hdr = h.el('header', 'art-header');
    hdr.appendChild(h.el('div', 'art-kicker', 'Timothy’s Running Atlas'));
    hdr.appendChild(h.el('h1', null, 'Rhythm Art'));
    hdr.appendChild(h.el('p', 'sub', h.fmt(A.runs.length) + ' runs · ' + h.fmt(totMin / 60) + ' hours on feet · ' +
      A.years[0] + '–' + A.years[A.years.length - 1] + ' · body and clock, no maps · drawn from the live Garmin data'));
    root.appendChild(hdr);
    var tabs = h.el('div', 'art-tabs');
    PIECES.forEach(function (p) {
      var b = h.el('button', 'art-tab' + (A.piece === p.id ? ' on' : ''), p.name);
      b.addEventListener('click', function () {
        A.piece = p.id; Array.prototype.forEach.call(tabs.children, function (x) { if (x !== A.posterBtn) x.classList.toggle('on', x === b); }); redraw();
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
      'Start times are local time on the watch.'));
    redraw();
  }

  window.RunningRhythm = { query: query, render: render };
})();
