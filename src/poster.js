(function () {
  'use strict';

  // Poster export for the art sheets. A piece module supplies render(layoutW, scale) → { canvas, caption }: it redraws
  // the piece offscreen with every canvas pixel multiplied by `scale`, so lines, glows and labels keep their proportions.
  // This file lays out the sheet (any paper size, optional bleed), and writes PNG / JPEG / PDF with the physical size
  // embedded. Delivery is a script-triggered <a download> on a blob URL (works in Tableau Desktop, 2026-11-20).

  var BG = '#05070c';
  var PAPERS = [   // portrait width × height in mm
    ['A4', 210, 297], ['A3', 297, 420], ['A2', 420, 594], ['A1', 594, 841], ['A0', 841, 1189],
    ['30 × 40 cm', 300, 400], ['40 × 50 cm', 400, 500], ['50 × 70 cm', 500, 700], ['70 × 100 cm', 700, 1000],
    ['US Letter', 215.9, 279.4], ['11 × 17 in', 279.4, 431.8], ['18 × 24 in', 457.2, 609.6], ['24 × 36 in', 609.6, 914.4],
    ['Custom', null, null]
  ];
  var UNITS = { mm: 1, cm: 10, in: 25.4 };
  var MAX_MP = 120;   // larger canvases risk running out of memory in the embedded browser
  var FORMATS = [['pdf', 'PDF'], ['png', 'PNG'], ['jpg', 'JPEG']];
  var D = { overlay: null, url: null };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; }
  function fmt1(v) { return (Math.round(v * 10) / 10).toLocaleString('en-GB'); }
  function wrapText(ctx, text, maxW) {
    var words = String(text).split(/\s+/), lines = [], line = '';
    words.forEach(function (w) { var t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; });
    if (line) lines.push(line); return lines;
  }
  function spaced(ctx, px) { if ('letterSpacing' in ctx) ctx.letterSpacing = px + 'px'; }

  // ---------- sheet geometry ----------
  // spec: { label, wmm, hmm (trim size), dpi, bleed (mm) }
  function geometry(spec) {
    var mm = spec.dpi / 25.4;
    return { mm: mm, W: Math.round((spec.wmm + 2 * spec.bleed) * mm), H: Math.round((spec.hmm + 2 * spec.bleed) * mm) };
  }

  function compose(opts, spec) {
    var g = geometry(spec), mm = g.mm, W = g.W, H = g.H, b = spec.bleed * mm;
    if (W * H / 1e6 > MAX_MP) throw new Error('that is ' + Math.round(W * H / 1e6) + ' megapixels; the limit here is ' + MAX_MP + '. Lower the resolution.');
    var k = Math.min(spec.wmm, spec.hmm) / 297;            // type and margins scale with the sheet (A3 = 1)
    var landscape = spec.wmm > spec.hmm;
    var tw = spec.wmm * mm, th = spec.hmm * mm;             // trim box in px (offset by b)
    var m = 18 * k * mm, textH = (landscape ? 38 : 50) * k * mm, gap = 8 * k * mm;
    var areaW = tw - 2 * m, areaH = th - 2 * m - textH - gap;
    var probe = opts.render(opts.layoutW, 1);
    var scale = Math.min(areaW / probe.canvas.width, areaH / probe.canvas.height);
    var out = opts.render(opts.layoutW, scale), art = out.canvas;

    var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var ctx = cv.getContext('2d');
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);           // background runs into the bleed
    ctx.drawImage(art, Math.round(b + (tw - art.width) / 2), Math.round(b + m + (areaH - art.height) / 2));

    var font = 'system-ui, -apple-system, "Segoe UI", sans-serif', u = k * mm;
    var tx = b + m, ty = b + th - m - textH + 4 * u, textW = (landscape ? 0.5 : 0.62) * (tw - 2 * m);
    ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    ctx.fillStyle = 'rgb(127,141,163)'; ctx.font = '500 ' + Math.round(3 * u) + 'px ' + font;
    spaced(ctx, 0.55 * u); ctx.fillText(opts.kicker.toUpperCase(), tx, ty); spaced(ctx, 0);
    ty += 5.5 * u;
    ctx.fillStyle = '#f2f5fa'; ctx.font = '300 ' + Math.round(13 * u) + 'px ' + font; ctx.fillText(opts.title, tx - 0.6 * u, ty);
    ty += 16 * u;
    ctx.fillStyle = 'rgba(214,224,238,0.95)'; ctx.font = '400 ' + Math.round(4.2 * u) + 'px ' + font; ctx.fillText(opts.subtitle, tx, ty);
    ty += 7.5 * u;
    ctx.fillStyle = 'rgb(139,153,173)'; ctx.font = '400 ' + Math.round(2.9 * u) + 'px ' + font;
    wrapText(ctx, out.caption || '', textW).slice(0, 5).forEach(function (l, i) { ctx.fillText(l, tx, ty + i * 4.3 * u); });
    ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillStyle = 'rgb(95,109,130)'; ctx.font = '400 ' + Math.round(2.6 * u) + 'px ' + font;
    opts.credit.forEach(function (l, i, arr) { ctx.fillText(l, b + tw - m, b + th - m - (arr.length - 1 - i) * 4 * u); });
    return { canvas: cv, W: W, H: H };
  }

  // ---------- encoders ----------
  function toBlob(cv, type, q) { return new Promise(function (res, rej) { cv.toBlob(function (bl) { bl ? res(bl) : rej(new Error('could not encode ' + type)); }, type, q); }); }
  var CRC = (function () { var t = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var j = 0; j < 8; j++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(bytes) { var c = 0xFFFFFFFF; for (var i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

  // PNG: insert a pHYs chunk (pixels per metre) right after IHDR so the file carries its print size
  function png(cv, dpi) {
    return toBlob(cv, 'image/png').then(function (bl) {
      return bl.slice(0, 33).arrayBuffer().then(function (head) {
        var h = new Uint8Array(head);
        if (h[12] !== 73 || h[13] !== 72 || h[14] !== 68 || h[15] !== 82) return bl;   // not IHDR-first: leave untouched
        var ppm = Math.round(dpi / 0.0254), c = new Uint8Array(21), dv = new DataView(c.buffer);
        dv.setUint32(0, 9); c.set([112, 72, 89, 115], 4); dv.setUint32(8, ppm); dv.setUint32(12, ppm); c[16] = 1;
        dv.setUint32(17, crc32(c.subarray(4, 17)));
        return new Blob([bl.slice(0, 33), c, bl.slice(33)], { type: 'image/png' });
      });
    });
  }
  // JPEG: set the JFIF density to the chosen dpi
  function jpeg(cv, dpi, q) {
    return toBlob(cv, 'image/jpeg', q).then(function (bl) {
      return bl.slice(0, 20).arrayBuffer().then(function (head) {
        var h = new Uint8Array(head);
        if (!(h[2] === 0xFF && h[3] === 0xE0 && h[6] === 74 && h[7] === 70 && h[8] === 73 && h[9] === 70)) return bl;
        var p = new Uint8Array(5), dv = new DataView(p.buffer); p[0] = 1; dv.setUint16(1, dpi); dv.setUint16(3, dpi);
        return new Blob([bl.slice(0, 13), p, bl.slice(18)], { type: 'image/jpeg' });
      });
    });
  }
  // Raw RGB rows → zlib (FlateDecode), in bands to keep memory down
  function deflateRGB(cv) {
    if (typeof CompressionStream !== 'function') return Promise.reject(new Error('lossless PDF needs CompressionStream, which this browser lacks'));
    var ctx = cv.getContext('2d'), W = cv.width, H = cv.height, band = 128;
    var cs = new CompressionStream('deflate'), writer = cs.writable.getWriter(), reader = cs.readable.getReader(), chunks = [];
    function pump() { return reader.read().then(function (r) { if (r.done) return; chunks.push(r.value); return pump(); }); }
    var reading = pump();
    function step(y) {
      if (y >= H) return writer.close();
      var h = Math.min(band, H - y), d = ctx.getImageData(0, y, W, h).data, rgb = new Uint8Array(W * h * 3);
      for (var i = 0, j = 0; i < d.length; i += 4, j += 3) { rgb[j] = d[i]; rgb[j + 1] = d[i + 1]; rgb[j + 2] = d[i + 2]; }
      return writer.write(rgb).then(function () { return step(y + h); });
    }
    return step(0).then(function () { return reading; }).then(function () { return new Blob(chunks); });
  }
  function pdfText(s) { var hex = 'FEFF'; for (var i = 0; i < s.length; i++) hex += ('000' + s.charCodeAt(i).toString(16).toUpperCase()).slice(-4); return '<' + hex + '>'; }
  // One-page PDF: MediaBox/BleedBox = sheet incl. bleed, TrimBox = finished size; the art is one full-page image
  function pdf(cv, spec, meta, lossless) {
    var enc = lossless ? deflateRGB(cv) : toBlob(cv, 'image/jpeg', 0.95);
    return enc.then(function (img) {
      var pt = 72 / 25.4, Wp = (spec.wmm + 2 * spec.bleed) * pt, Hp = (spec.hmm + 2 * spec.bleed) * pt, bp = spec.bleed * pt;
      var f = function (v) { return (Math.round(v * 1000) / 1000).toString(); };
      var parts = [], offs = [], len = 0;
      function add(x) { parts.push(x); len += typeof x === 'string' ? x.length : x.size; }   // strings here are ASCII only
      add('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
      function obj(n, body) { offs[n] = len; add(n + ' 0 obj\n' + body + '\nendobj\n'); }
      obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
      obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
      obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + f(Wp) + ' ' + f(Hp) + '] /BleedBox [0 0 ' + f(Wp) + ' ' + f(Hp) + ']' +
        ' /TrimBox [' + f(bp) + ' ' + f(bp) + ' ' + f(Wp - bp) + ' ' + f(Hp - bp) + '] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>');
      offs[4] = len;
      add('4 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + cv.width + ' /Height ' + cv.height + ' /ColorSpace /DeviceRGB /BitsPerComponent 8' +
        ' /Filter ' + (lossless ? '/FlateDecode' : '/DCTDecode') + ' /Length ' + img.size + ' >>\nstream\n');
      add(img); add('\nendstream\nendobj\n');
      var content = 'q ' + f(Wp) + ' 0 0 ' + f(Hp) + ' 0 0 cm /Im0 Do Q';
      obj(5, '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream');
      obj(6, '<< /Title ' + pdfText(meta.title) + ' /Author ' + pdfText(meta.author) + ' /Creator ' + pdfText('Timothy’s Running Atlas (Tableau data app)') + ' >>');
      var xref = len, x = 'xref\n0 7\n0000000000 65535 f \n';
      for (var n = 1; n <= 6; n++) x += ('000000000' + offs[n]).slice(-10) + ' 00000 n \n';
      add(x + 'trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
      // header bytes \xE2.. must be written as bytes, not UTF-8: convert strings via latin-1
      return new Blob(parts.map(function (p) {
        if (typeof p !== 'string') return p;
        var a = new Uint8Array(p.length); for (var i = 0; i < p.length; i++) a[i] = p.charCodeAt(i) & 0xFF; return a;
      }), { type: 'application/pdf' });
    });
  }

  // ---------- dialog ----------
  function slugSize(spec) { return spec.label === 'Custom' ? Math.round(spec.wmm) + 'x' + Math.round(spec.hmm) + 'mm' : spec.label.replace(/\s|×/g, '').replace(/[^\w]/g, ''); }
  function fname(opts, spec, ext) {
    var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return 'running-atlas-' + opts.slug + '-' + slugSize(spec) + '-' + (spec.wmm > spec.hmm ? 'landscape' : 'portrait') + '-' + spec.dpi + 'dpi' +
      (spec.bleed ? '-bleed' + spec.bleed + 'mm' : '') + '-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '.' + ext;
  }
  function download(href, name) {
    var a = document.createElement('a'); a.href = href; a.download = name; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); setTimeout(function () { a.remove(); }, 1000);
  }
  function close() { if (D.overlay) D.overlay.remove(); D.overlay = null; if (D.url) URL.revokeObjectURL(D.url); D.url = null; }

  function open(opts) {
    close();
    var st = { paper: 'A3', orient: opts.orientation || 'portrait', dpi: 300, bleed: 0, format: 'pdf', pdfq: 'lossless', cw: 500, ch: 700, unit: 'mm' };
    var ov = el('div', 'poster-overlay'); D.overlay = ov;
    var dlg = el('div', 'poster-dialog'); ov.appendChild(dlg);
    var head = el('div', 'poster-head'); head.appendChild(el('h3', null, 'Poster — ' + opts.title));
    var x = el('button', 'poster-x', '×'); x.addEventListener('click', close); head.appendChild(x); dlg.appendChild(head);

    var form = el('div', 'poster-form'); dlg.appendChild(form);
    function field(label) { var f = el('div', 'poster-field'); f.appendChild(el('span', 'poster-lbl', label)); form.appendChild(f); return f; }
    function chips(parent, key, choices, after) {
      var wrap = el('span', 'poster-chips'); parent.appendChild(wrap);
      choices.forEach(function (c) {
        var b = el('button', 'art-year' + (st[key] === c[0] ? ' on' : ''), c[1]);
        b.addEventListener('click', function () { st[key] = c[0]; Array.prototype.forEach.call(wrap.children, function (n) { n.classList.toggle('on', n === b); }); update(); if (after) after(); });
        wrap.appendChild(b);
      });
      return wrap;
    }
    var fPaper = field('Paper');
    var sel = el('select', 'poster-select');
    PAPERS.forEach(function (p) { var o = el('option', null, p[0] + (p[1] ? '  ·  ' + fmt1(p[1]) + ' × ' + fmt1(p[2]) + ' mm' : '')); o.value = p[0]; if (p[0] === st.paper) o.selected = true; sel.appendChild(o); });
    sel.addEventListener('change', function () { st.paper = sel.value; update(); });
    fPaper.appendChild(sel);
    var custom = el('span', 'poster-custom'); fPaper.appendChild(custom);
    function numIn(key) {
      var i = el('input', 'poster-num'); i.type = 'number'; i.min = '1'; i.step = 'any'; i.value = st[key];
      i.addEventListener('input', function () { st[key] = parseFloat(i.value) || 0; update(); }); return i;
    }
    custom.appendChild(numIn('cw')); custom.appendChild(el('span', 'poster-x2', '×')); custom.appendChild(numIn('ch'));
    var usel = el('select', 'poster-select small');
    Object.keys(UNITS).forEach(function (u) { var o = el('option', null, u); o.value = u; usel.appendChild(o); });
    usel.addEventListener('change', function () { st.unit = usel.value; update(); }); custom.appendChild(usel);
    var orientWrap = chips(field('Orientation'), 'orient', [['portrait', 'Portrait'], ['landscape', 'Landscape']]);
    chips(field('Resolution'), 'dpi', [[150, '150 dpi'], [200, '200 dpi'], [300, '300 dpi']]);
    chips(field('Bleed'), 'bleed', [[0, 'None'], [3, '3 mm'], [5, '5 mm']]);
    var fFmt = field('Format');
    chips(fFmt, 'format', FORMATS);
    var pdfq = chips(fFmt, 'pdfq', [['lossless', 'Lossless'], ['jpeg', 'Smaller (JPEG 95)']]); pdfq.classList.add('sub');

    var bar = el('div', 'poster-bar'); dlg.appendChild(bar);
    var summary = el('div', 'poster-summary'); bar.appendChild(summary);
    var go = el('button', 'poster-go', 'Render & download'); bar.appendChild(go);
    var body = el('div', 'poster-body'); dlg.appendChild(body);
    var prev = el('div', 'poster-preview'); body.appendChild(prev);
    var side = el('div', 'poster-side'); body.appendChild(side);
    side.appendChild(el('p', 'poster-note', 'For a print shop: PDF with 3 mm bleed (unless they ask otherwise). The PDF has the finished size as its ' +
      'trim box and the background runs into the bleed. Colours are sRGB; the shop converts to CMYK, so ask for a proof if the neons matter. ' +
      'From A2 up, 150–200 dpi is plenty at normal viewing distance.'));
    var status = el('ul', 'poster-status'); side.appendChild(status);
    document.body.appendChild(ov);

    function spec() {
      var p = PAPERS.filter(function (q) { return q[0] === st.paper; })[0], w, h;
      if (!p[1]) { w = st.cw * UNITS[st.unit]; h = st.ch * UNITS[st.unit]; return { label: 'Custom', wmm: w, hmm: h, dpi: st.dpi, bleed: st.bleed }; }
      w = p[1]; h = p[2]; if (st.orient === 'landscape') { var t = w; w = h; h = t; }
      return { label: p[0], wmm: w, hmm: h, dpi: st.dpi, bleed: st.bleed };
    }
    function update() {
      var c = st.paper === 'Custom';
      custom.style.display = c ? '' : 'none';
      orientWrap.style.opacity = c ? 0.4 : 1; orientWrap.style.pointerEvents = c ? 'none' : '';
      pdfq.style.display = st.format === 'pdf' ? '' : 'none';
      var s = spec(), g = geometry(s), mp = g.W * g.H / 1e6, ok = s.wmm >= 50 && s.hmm >= 50 && s.wmm <= 3000 && s.hmm <= 3000;
      summary.textContent = (c ? 'Custom' : s.label) + ' · ' + fmt1(s.wmm) + ' × ' + fmt1(s.hmm) + ' mm' + (s.bleed ? ' + ' + s.bleed + ' mm bleed' : '') +
        ' · ' + g.W.toLocaleString('en-GB') + ' × ' + g.H.toLocaleString('en-GB') + ' px (' + Math.round(mp) + ' MP)';
      var bad = !ok ? 'Size must be between 50 and 3000 mm per side.' : mp > MAX_MP ? 'Too large to render here (' + Math.round(mp) + ' MP > ' + MAX_MP + '). Lower the resolution.' : '';
      summary.classList.toggle('warn', !!bad); go.disabled = !!bad; go.title = bad;
      if (bad) summary.textContent += ' — ' + bad;
    }
    update();

    go.addEventListener('click', function () {
      var s = spec(), fmt = st.format, lossless = st.pdfq === 'lossless';
      go.disabled = true; go.textContent = 'Rendering…'; prev.textContent = '';
      setTimeout(function () {
        var t0 = performance.now(), res;
        try { res = compose(opts, s); }
        catch (e) { log(status, false, 'Render failed: ' + (e.message || e)); go.disabled = false; go.textContent = 'Render & download'; return; }
        var pv = res.canvas, pw = 520;
        while (pv.width / 2 >= pw) {   // halve in steps so hairlines survive the downscale
          var hcv = document.createElement('canvas'); hcv.width = Math.round(pv.width / 2); hcv.height = Math.round(pv.height / 2);
          var hc = hcv.getContext('2d'); hc.imageSmoothingQuality = 'high'; hc.drawImage(pv, 0, 0, hcv.width, hcv.height); pv = hcv;
        }
        var img = el('img'); img.src = pv.toDataURL('image/jpeg', 0.85); img.alt = opts.title + ' poster preview'; prev.appendChild(img);
        go.textContent = 'Encoding ' + (fmt === 'pdf' ? 'PDF' : fmt.toUpperCase()) + '…';
        var meta = { title: opts.title + ' — ' + opts.subtitle, author: opts.credit[0] || '' };
        var job = fmt === 'png' ? png(res.canvas, s.dpi) : fmt === 'jpg' ? jpeg(res.canvas, s.dpi, 0.95) : pdf(res.canvas, s, meta, lossless);
        job.then(function (blob) {
          if (D.url) URL.revokeObjectURL(D.url);
          D.url = URL.createObjectURL(blob);
          var name = fname(opts, s, fmt === 'jpg' ? 'jpg' : fmt).replace(/\.pdf$/, fmt === 'pdf' && !lossless ? '-jpeg.pdf' : '.pdf');
          download(D.url, name);
          var li = log(status, true, name + ' · ' + res.W.toLocaleString('en-GB') + ' × ' + res.H.toLocaleString('en-GB') + ' px · ' +
            (blob.size / 1048576).toFixed(1) + ' MB · ' + ((performance.now() - t0) / 1000).toFixed(1) + ' s');
          var again = el('button', 'poster-btn', 'Download again'); again.addEventListener('click', function () { download(D.url, name); });
          li.appendChild(document.createTextNode(' ')); li.appendChild(again);
        }).catch(function (e) {
          log(status, false, 'Encoding failed: ' + (e.message || e) + (fmt === 'pdf' && lossless ? ' — try “Smaller (JPEG 95)”.' : ''));
        }).then(function () { go.disabled = false; go.textContent = 'Render & download'; update(); });
      }, 30);
    });
  }
  function log(box, ok, msg) { var li = el('li', ok ? 'ok' : 'fail'); li.textContent = (ok ? '✓ ' : '✗ ') + msg; box.insertBefore(li, box.firstChild); return li; }

  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && D.overlay) close(); });
  window.ArtPoster = { open: open, compose: compose, geometry: geometry };
})();
