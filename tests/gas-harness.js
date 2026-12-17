/**
 * A small stand-in for Google Apps Script, so code.gs can run (and be tested) on a normal computer with Node.
 * It imitates: SpreadsheetApp (in-memory sheets), CacheService, PropertiesService, LockService, Utilities,
 * Session, Logger and HtmlService. It is deliberately STRICT in the places where the real services bite:
 *   - cells that are not plain-text formatted turn date-looking and number-looking text into Date / Number
 *   - CacheService only accepts text values up to 100 KB
 *   - LockService refuses a second lock while one is held (a real script would hang)
 * It is not Google. Passing here does not prove the deployed web app works; it proves the logic does.
 */
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function createBackend(options) {
  options = options || {};
  const tz = options.tz || 'Asia/Manila';
  let clock = new Date(options.now || '2026-12-08T04:00:00Z').getTime();
  const RealDate = Date;
  // live: true makes the clock keep running from the starting time (used by the preview server)
  let liveOffset = clock - RealDate.now();
  const time = () => (options.live ? RealDate.now() + liveOffset : clock);
  let activeEmail = 'owner@example.com';   // who is "visiting"; '' = an anonymous web visitor
  class FakeDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(time()); else super(...args); }
    static now() { return time(); }
  }

  const logs = [];
  const stats = { locksTaken: 0, lockHeld: false };

  // ---------- sheets ----------
  class Range {
    constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
    getValues() {
      const out = [];
      for (let i = 0; i < this.nr; i++) {
        const row = [];
        for (let j = 0; j < this.nc; j++) row.push(this.sheet._get(this.r + i, this.c + j));
        out.push(row);
      }
      return out;
    }
    setValues(values) {
      if (values.length !== this.nr || values[0].length !== this.nc) throw new Error('setValues: size mismatch');
      for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet._set(this.r + i, this.c + j, values[i][j]);
      return this;
    }
    setValue(v) { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet._set(this.r + i, this.c + j, v); return this; }
    setNumberFormat(fmt) {
      for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet._format(this.r + i, this.c + j, fmt === '@');
      return this;
    }
    setFontWeight() { return this; }
    clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet._cells[(this.r + i) + ':' + (this.c + j)] = ''; return this; }
  }
  class Sheet {
    constructor(name) { this.name = name; this._cells = {}; this._text = {}; this._maxRows = 1000; this._maxCols = 26; }
    _get(r, c) { const v = this._cells[r + ':' + c]; return v === undefined ? '' : v; }
    _format(r, c, isText) { this._text[r + ':' + c] = isText; }
    _set(r, c, v) {
      if (r < 1 || r > this._maxRows || c < 1) throw new Error('Range is outside the sheet: row ' + r + ' of ' + this._maxRows);
      if (typeof v === 'string' && !this._text[r + ':' + c]) {
        // a normal cell: the spreadsheet "helpfully" converts what looks like a date or a number
        if (/^\d{4}-\d{2}-\d{2}$/.test(v)) v = new RealDate(v + 'T00:00:00Z');
        else if (/^-?\d+(\.\d+)?$/.test(v) && !/^0\d/.test(v)) v = Number(v);
      }
      this._cells[r + ':' + c] = v;
    }
    getMaxRows() { return this._maxRows; }
    getLastRow() { let last = 0; Object.keys(this._cells).forEach(k => { if (this._cells[k] !== '') last = Math.max(last, Number(k.split(':')[0])); }); return last; }
    getLastColumn() { let last = 0; Object.keys(this._cells).forEach(k => { if (this._cells[k] !== '') last = Math.max(last, Number(k.split(':')[1])); }); return last; }
    getRange(r, c, nr, nc) { return new Range(this, r, c, nr || 1, nc || 1); }
    getDataRange() { return new Range(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
    setFrozenRows() {}
    insertRowsAfter(pos, n) {
      const moved = {}, movedText = {};
      Object.keys(this._cells).forEach(k => { const [r, c] = k.split(':').map(Number); if (r > pos) { moved[(r + n) + ':' + c] = this._cells[k]; delete this._cells[k]; } });
      Object.assign(this._cells, moved);
      this._maxRows += n;
      // new rows inherit the text format of the row above
      for (let i = 1; i <= n; i++) for (let c = 1; c <= this._maxCols; c++) if (this._text[pos + ':' + c]) this._text[(pos + i) + ':' + c] = true;
    }
    deleteRow(row) {
      const next = {};
      Object.keys(this._cells).forEach(k => { const [r, c] = k.split(':').map(Number); if (r < row) next[k] = this._cells[k]; else if (r > row) next[(r - 1) + ':' + c] = this._cells[k]; });
      this._cells = next;
      this._maxRows -= 1;
    }
  }
  const book = new Map();
  book.set('Sheet1', new Sheet('Sheet1'));
  const spreadsheet = {
    getId: () => 'SPREADSHEET-ID',
    getSheetByName: n => book.get(n) || null,
    insertSheet: n => { const s = new Sheet(n); book.set(n, s); return s; },
    getSheets: () => Array.from(book.values()),
    deleteSheet: s => { book.delete(s.name); }
  };

  // ---------- cache, properties, lock ----------
  function makeStore(strict) {
    const m = new Map();
    return {
      get: k => { const e = m.get(k); if (!e) return null; if (e.exp && e.exp <= time()) { m.delete(k); return null; } return e.v; },
      put: (k, v, secs) => {
        if (strict && typeof v !== 'string') throw new Error('CacheService.put needs text, got ' + typeof v);
        if (strict && v.length > 100000) throw new Error('CacheService value is too large');
        if (strict && secs > 21600) throw new Error('CacheService expiration is at most 21600 seconds');
        m.set(k, { v, exp: secs ? time() + secs * 1000 : 0 });
      },
      remove: k => { m.delete(k); },
      getProperty: k => (m.has(k) ? m.get(k).v : null),
      setProperty: (k, v) => { m.set(k, { v: String(v), exp: 0 }); },
      deleteProperty: k => { m.delete(k); },
      clear: () => m.clear(),
      removePrefix: p => { Array.from(m.keys()).forEach(k => { if (k.startsWith(p)) m.delete(k); }); }
    };
  }
  const cache = makeStore(true);
  const props = makeStore(false);

  const lockObj = {
    waitLock() { if (stats.lockHeld) throw new Error('Lock already held (a second lock would hang on Google)'); stats.lockHeld = true; stats.locksTaken++; },
    releaseLock() { stats.lockHeld = false; }
  };

  function formatDate(date, zone, fmt) {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    if (fmt !== 'yyyy-MM-dd') throw new Error('harness: formatDate supports only yyyy-MM-dd');
    return p;
  }

  const context = vm.createContext({
    console, Date: FakeDate, Math, JSON, Object, Array, String, Number, Error, RegExp, isFinite, Intl,
    Logger: { log: m => { logs.push(String(m)); } },
    Session: { getScriptTimeZone: () => tz, getActiveUser: () => ({ getEmail: () => activeEmail }), getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet, openById: () => spreadsheet },
    CacheService: { getScriptCache: () => cache },
    PropertiesService: { getScriptProperties: () => props },
    LockService: { getScriptLock: () => lockObj },
    HtmlService: { createTemplateFromFile: () => ({ evaluate: () => ({ setTitle() { return this; }, addMetaTag() { return this; } }) }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      getUuid: () => crypto.randomUUID(),
      computeDigest: (alg, text) => Array.from(crypto.createHash('sha256').update(String(text), 'utf8').digest()).map(b => (b > 127 ? b - 256 : b)),
      base64Encode: bytes => Buffer.from(Uint8Array.from(bytes.map(b => (b < 0 ? b + 256 : b)))).toString('base64'),
      formatDate
    }
  });
  const before = new Set(Object.getOwnPropertyNames(context));
  let source = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'code.gs'), 'utf8');
  if (options.patch) source = options.patch(source);   // lets a test change a constant, for example MAX_USERS
  vm.runInContext(source, context, { filename: 'code.gs' });

  function call(name) {
    context.__a = Array.prototype.slice.call(arguments, 1);
    const result = vm.runInContext(name + '(...__a)', context);
    return result === undefined ? undefined : JSON.parse(JSON.stringify(result));
  }
  return {
    call, logs, stats,
    setNow: iso => { clock = new RealDate(iso).getTime(); liveOffset = clock - RealDate.now(); },
    advanceDays: n => { clock += n * 86400000; liveOffset += n * 86400000; },
    advanceSeconds: n => { clock += n * 1000; liveOffset += n * 1000; },
    asVisitor: () => { activeEmail = ''; },
    asOwner: () => { activeEmail = 'owner@example.com'; },
    // every function code.gs declares at the top level (these are what google.script.run could reach, minus those ending in _)
    declaredFunctions: () => Object.getOwnPropertyNames(context).filter(n => !before.has(n) && typeof context[n] === 'function'),
    clearCaches: () => { cache.clear(); vm.runInContext('MEMO.rows = {}; MEMO.sheets = {}; MEMO.ss = null;', context); },
    evict: () => { vm.runInContext('MEMO.rows = {};', context); cache.clear(); },            // wipes everything, tokens too
    evictRows: () => { vm.runInContext('MEMO.rows = {};', context); cache.removePrefix('rows:'); },   // only the sheet copies
    eval: code => { const r = vm.runInContext(code, context); return JSON.parse(JSON.stringify(r === undefined ? null : r)); },
    sheet: name => book.get(name),
    sheetObjects: name => {
      const s = book.get(name); if (!s) return null;
      const vals = s.getDataRange().getValues(); const head = vals.shift();
      return vals.filter(r => r.some(c => c !== '')).map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
    },
    sheetNames: () => Array.from(book.keys())
  };
}

module.exports = { createBackend };
