/**
 * DEMO RUNTIME: lets the Apps Script backend run inside the visitor's browser.
 * It stands in for the Google services that code.gs uses (spreadsheet, cache, properties, lock, hashing) and for
 * google.script.run, which the page uses to call the server. The "database" is kept in this browser's localStorage,
 * so every visitor has a private sandbox and nothing is sent anywhere.
 *
 * This is for the DEMO ONLY. A login checked in the browser protects nothing: never use it for real accounts.
 */
(function () {
  'use strict';
  var KEY = 'wetrack-demo';
  var BUILD = window.WETRACK_BUILD;           // changes whenever the source changes, which rebuilds the demo account
  var SCHEMA = 1;                             // raise only with a migration below; updates must never drop records
  var state = null, memory = null, warned = false;

  function blank() { return { schema: SCHEMA, seededOn: '', sheets: {}, cache: {}, props: {} }; }
  function load() {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY)); } catch (e) { saved = memory; }
    state = saved && saved.sheets ? saved : blank();   // data from the first release has this same shape
  }
  function save() {
    memory = state;                            // used when storage is blocked or full
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (e) {
      if (!warned && window.toast) { warned = true; setTimeout(function () { window.toast('This browser is not saving data. It will be lost when you close this page.', 'err'); }, 500); }
    }
  }

  /* ---------- spreadsheet: each sheet is a list of rows ---------- */
  function sheetOf(name) {
    var data = function () { return state.sheets[name]; };
    function lastRow() {
      var rows = data().rows;
      for (var i = rows.length; i > 0; i--) if ((rows[i - 1] || []).some(filled)) return i;
      return 0;
    }
    function lastColumn() {
      return data().rows.reduce(function (max, row) {
        for (var j = (row || []).length; j > max; j--) if (filled(row[j - 1])) return j;
        return max;
      }, 0);
    }
    function filled(v) { return v !== '' && v !== null && v !== undefined; }
    function range(r, c, nr, nc) {
      function each(fn) { for (var i = 0; i < nr; i++) for (var j = 0; j < nc; j++) fn(i, j); }
      function write(i, j, v) { var rows = data().rows; (rows[r - 1 + i] || (rows[r - 1 + i] = []))[c - 1 + j] = v; }
      var api = {
        getValues: function () {
          var out = [];
          for (var i = 0; i < nr; i++) {
            var row = [];
            for (var j = 0; j < nc; j++) { var v = (data().rows[r - 1 + i] || [])[c - 1 + j]; row.push(filled(v) ? v : ''); }
            out.push(row);
          }
          return out;
        },
        setValues: function (values) { each(function (i, j) { write(i, j, values[i][j]); }); return api; },
        setValue: function (v) { each(function (i, j) { write(i, j, v); }); return api; },
        clearContent: function () { each(function (i, j) { write(i, j, ''); }); return api; },
        setNumberFormat: function () { return api; },
        setFontWeight: function () { return api; }
      };
      return api;
    }
    return {
      getName: function () { return name; },
      getLastRow: lastRow,
      getLastColumn: lastColumn,
      getMaxRows: function () { return data().max; },
      getRange: function (r, c, nr, nc) { return range(r, c, nr || 1, nc || 1); },
      getDataRange: function () { return range(1, 1, Math.max(1, lastRow()), Math.max(1, lastColumn())); },
      setFrozenRows: function () {},
      insertRowsAfter: function (pos, n) {
        if (pos < data().rows.length) Array.prototype.splice.apply(data().rows, [pos, 0].concat(new Array(n)));
        data().max += n;
      },
      deleteRow: function (row) { data().rows.splice(row - 1, 1); data().max -= 1; }
    };
  }
  var book = {
    getId: function () { return 'DEMO'; },
    getSheetByName: function (n) { return state.sheets[n] ? sheetOf(n) : null; },
    insertSheet: function (n) { state.sheets[n] = { rows: [], max: 1000 }; return sheetOf(n); },
    getSheets: function () { return Object.keys(state.sheets).map(sheetOf); },
    deleteSheet: function (s) { delete state.sheets[s.getName()]; }
  };

  /* ---------- cache and properties ---------- */
  var cache = {
    get: function (k) {
      var e = state.cache[k];
      if (!e) return null;
      if (e.exp && e.exp <= Date.now()) { delete state.cache[k]; return null; }
      return e.v;
    },
    put: function (k, v, secs) { state.cache[k] = { v: String(v), exp: secs ? Date.now() + secs * 1000 : 0 }; },
    remove: function (k) { delete state.cache[k]; }
  };
  var props = {
    getProperty: function (k) { return Object.prototype.hasOwnProperty.call(state.props, k) ? state.props[k] : null; },
    setProperty: function (k, v) { state.props[k] = String(v); },
    deleteProperty: function (k) { delete state.props[k]; }
  };

  /* ---------- SHA-256 (code.gs needs it to run synchronously, which the browser's crypto.subtle cannot) ---------- */
  function sha256(text) {
    var bytes = Array.from(new TextEncoder().encode(text)), bits = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (var s = 56; s >= 0; s -= 8) bytes.push(Math.floor(bits / Math.pow(2, s)) & 255);
    var primes = [], n = 2;
    while (primes.length < 64) { if (primes.every(function (p) { return n % p; })) primes.push(n); n++; }
    function frac(x) { return Math.floor((x - Math.floor(x)) * 4294967296) | 0; }
    var K = primes.map(function (p) { return frac(Math.cbrt(p)); });
    var H = primes.slice(0, 8).map(function (p) { return frac(Math.sqrt(p)); });
    function rot(x, r) { return (x >>> r) | (x << (32 - r)); }
    for (var o = 0; o < bytes.length; o += 64) {
      var w = [], i;
      for (i = 0; i < 16; i++) w[i] = (bytes[o + 4 * i] << 24) | (bytes[o + 4 * i + 1] << 16) | (bytes[o + 4 * i + 2] << 8) | bytes[o + 4 * i + 3];
      for (i = 16; i < 64; i++) {
        var x = w[i - 15], y = w[i - 2];
        w[i] = (w[i - 16] + (rot(x, 7) ^ rot(x, 18) ^ (x >>> 3)) + w[i - 7] + (rot(y, 17) ^ rot(y, 19) ^ (y >>> 10))) | 0;
      }
      var v = H.slice();
      for (i = 0; i < 64; i++) {
        var a = v[0], e = v[4];
        var t1 = (v[7] + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & v[5]) ^ (~e & v[6])) + K[i] + w[i]) | 0;
        var t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & v[1]) ^ (a & v[2]) ^ (v[1] & v[2]))) | 0;
        v = [(t1 + t2) | 0, a, v[1], v[2], (v[3] + t1) | 0, e, v[5], v[6]];
      }
      H = H.map(function (h, j) { return (h + v[j]) | 0; });
    }
    var out = [];
    H.forEach(function (h) { out.push((h >>> 24) & 255, (h >>> 16) & 255, (h >>> 8) & 255, h & 255); });
    return out;
  }

  var zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Manila';
  var owner = { getEmail: function () { return 'demo-owner@example.com'; } };
  var services = {
    SpreadsheetApp: { getActiveSpreadsheet: function () { return book; }, openById: function () { return book; } },
    CacheService: { getScriptCache: function () { return cache; } },
    PropertiesService: { getScriptProperties: function () { return props; } },
    LockService: { getScriptLock: function () { return { waitLock: function () {}, releaseLock: function () {} }; } },
    Session: { getScriptTimeZone: function () { return zone; }, getActiveUser: function () { return owner; }, getEffectiveUser: function () { return owner; } },
    Logger: { log: function (m) { console.log('[server]', m); } },
    HtmlService: {},
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      getUuid: function () {
        if (crypto.randomUUID) return crypto.randomUUID();
        return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, function (c) {
          return (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16);
        });
      },
      computeDigest: function (_, text) { return sha256(String(text)); },
      base64Encode: function (b) { return btoa(String.fromCharCode.apply(null, b)); },
      formatDate: function (date, tz) {
        return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
      }
    }
  };

  /* ---------- the server ---------- */
  var server = null;
  // Creates the database on first visit, and rebuilds the demo account once a day so its charts stay current.
  // Accounts a visitor creates themselves are left alone.
  function prepare() {
    var today = services.Utilities.formatDate(new Date(), zone);
    var stamp = today + ' ' + BUILD;
    if (state.seededOn === stamp) return;
    server.reset();
    server.setup();
    server.removeDemo();
    server.reset();
    server.seedDemo();
    state.seededOn = stamp;
  }
  function call(name, args) {
    if (!server) server = window.createWeTrackServer(services);
    load();
    server.reset();                            // on Google every request starts with empty memory
    prepare();
    server.reset();
    if (['publicBoot', 'publicRegister', 'signIn', 'api'].indexOf(name) < 0) throw new Error('Not a public function: ' + name);
    var result = server[name].apply(null, args);
    save();
    return result === undefined ? null : JSON.parse(JSON.stringify(result));
  }

  function runner(ok, bad) {
    return new Proxy({}, { get: function (_, name) {
      if (name === 'withSuccessHandler') return function (f) { return runner(f, bad); };
      if (name === 'withFailureHandler') return function (f) { return runner(ok, f); };
      return function () {
        var args = JSON.parse(JSON.stringify(Array.prototype.slice.call(arguments)));
        setTimeout(function () {
          var result;
          try { result = call(name, args); } catch (e) { console.error(e); if (bad) bad(e); return; }
          if (ok) ok(result);
        }, 60);
      };
    } });
  }
  window.google = { script: { run: runner(null, null) } };

  window.resetWeTrackDemo = function () {
    try { localStorage.removeItem(KEY); sessionStorage.clear(); } catch (e) { /* ignore */ }
    memory = null;
    location.reload();
  };
})();
