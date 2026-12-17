// Canonical key for a VizQL Data Service query, shared by export.js and static-host.js.
// Object keys are sorted recursively so two equal queries always produce the same key.
(function () {
  'use strict';
  function canon(v) {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canon(v[k]); }).join(',') + '}';
    }
    return JSON.stringify(v === undefined ? null : v);
  }
  window.RunningSnapshot = { key: canon, version: 1 };
})();
