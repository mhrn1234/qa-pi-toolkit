// Tiny IndexedDB wrapper. Stores: kv (key/value), evals (by eval_id), scenarios (by scenario_id).
var QADB = (function () {
  var dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      var req = indexedDB.open('qa-toolkit', 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        db.createObjectStore('kv');
        db.createObjectStore('evals', { keyPath: 'eval_id' });
        db.createObjectStore('scenarios', { keyPath: 'scenario_id' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
    return dbp;
  }
  function tx(store, mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(store, mode);
        var s = t.objectStore(store);
        var out = fn(s);
        t.oncomplete = function () { resolve(out instanceof IDBRequest ? out.result : out); };
        t.onerror = function () { reject(t.error); };
      });
    });
  }
  return {
    get: function (k) { return tx('kv', 'readonly', function (s) { return s.get(k); }); },
    set: function (k, v) { return tx('kv', 'readwrite', function (s) { s.put(v, k); }); },
    all: function (store) { return tx(store, 'readonly', function (s) { return s.getAll(); }); },
    put: function (store, v) { return tx(store, 'readwrite', function (s) { s.put(v); }); },
    putMany: function (store, vs) { return tx(store, 'readwrite', function (s) { vs.forEach(function (v) { s.put(v); }); }); }
  };
})();
