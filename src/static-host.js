// Static host for Timothy's Running Atlas (GitHub Pages and similar).
// Stands in for the Tableau Extensions API: the app asks the same VizQL queries it asks inside Tableau, and this
// answers them from data/running-snapshot.json (made with the "Export snapshot" button in the Tableau version).
// The view is picked with ?mode=atlas (default), ?mode=art or ?mode=rhythm — the same switch the sheet name makes in Tableau.
window.RUNNING_STATIC = true;
(function () {
  'use strict';
  var params = new URLSearchParams(location.search);
  var mode = (params.get('mode') || 'atlas').toLowerCase();
  var SHEETS = { atlas: 'Timothys Running Atlas', art: 'Running Art', rhythm: 'Rhythm Art' };
  if (!SHEETS[mode]) mode = 'atlas';
  var snap = null;

  function load() {
    return fetch('data/running-snapshot.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('snapshot not found (HTTP ' + r.status + ')');
      return r.json();
    }).then(function (j) {
      if (!j || !j.results) throw new Error('snapshot file is not valid');
      snap = j;
      decorate();
    });
  }

  var ds = {
    name: 'Garmin',
    queryAsync: function (q) {
      if (!snap) return Promise.reject(new Error('snapshot not loaded'));
      var k = window.RunningSnapshot.key(q);
      if (!Object.prototype.hasOwnProperty.call(snap.results, k)) {
        return Promise.reject(new Error('this query is not in the snapshot; export a new one'));
      }
      return Promise.resolve({ data: snap.results[k] });
    }
  };

  window.tableau = { extensions: {
    initializeAsync: load,
    worksheetContent: { worksheet: { name: SHEETS[mode], getDataSourcesAsync: function () { return Promise.resolve([ds]); } } },
    workbook: { getAllDataSourcesAsync: function () { return Promise.resolve([ds]); } }
  } };

  // Snapshot date + view switcher. The switcher is hidden when embedded (e.g. a Tableau Public Web Page object).
  function decorate() {
    var bar = document.createElement('div');
    bar.className = 'static-bar';
    var embedded = window.top !== window.self || params.get('embed') === '1';
    if (!embedded) {
      [['atlas', 'Atlas'], ['art', 'Running Art'], ['rhythm', 'Rhythm Art']].forEach(function (m) {
        var a = document.createElement('a');
        a.href = '?mode=' + m[0]; a.textContent = m[1];
        if (m[0] === mode) a.className = 'on';
        bar.appendChild(a);
      });
    }
    var d = document.createElement('span');
    d.className = 'static-date';
    d.textContent = 'Data snapshot: ' + (snap.exportedAt ? snap.exportedAt.slice(0, 10) : 'unknown');
    bar.appendChild(d);
    document.body.appendChild(bar);
  }
})();
