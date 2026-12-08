// A small in-memory stand-in for the Apps Script services the workbook script uses.
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class Range {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) row.push(this.sheet.get(this.r + i, this.c + j));
      out.push(row);
    }
    return out;
  }
  getValue() { return this.sheet.get(this.r, this.c); }
  setValues(v) {
    if (v.length !== this.nr || v[0].length !== this.nc) throw new Error(`setValues shape ${v.length}x${v[0].length} into ${this.nr}x${this.nc}`);
    v.forEach((row, i) => row.forEach((x, j) => this.sheet.set(this.r + i, this.c + j, x)));
    return this;
  }
  setValue(x) { this.sheet.set(this.r, this.c, x); return this; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet.set(this.r + i, this.c + j, ''); return this; }
  getRow() { return this.r; }
  getLastRow() { return this.r + this.nr - 1; }
  getColumn() { return this.c; }
  getLastColumn() { return this.c + this.nc - 1; }
  getSheet() { return this.sheet; }
  protect() {
    const p = { desc: '', setDescription(d) { this.desc = d; return this; }, getEditors: () => [], removeEditors() { return this; },
      canDomainEdit: () => false, setDomainEdit() { return this; } };
    this.sheet.protections.push({ row: this.r, p });
    return p;
  }
  setDataValidation() { return this; }
  setFontWeight() { return this; }
  setBackground() { return this; }
  setFontColor() { return this; }
}

class Sheet {
  constructor(name, rows) { this.name = name; this.rows = (rows || []).map(r => r.map(v => (v === null ? '' : v))); this.protections = []; }
  getName() { return this.name; }
  get(r, c) { const row = this.rows[r - 1]; return row && row[c - 1] !== undefined ? row[c - 1] : ''; }
  set(r, c, v) {
    while (this.rows.length < r) this.rows.push([]);
    const row = this.rows[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = v === null ? '' : v;
  }
  getLastRow() {
    for (let i = this.rows.length; i > 0; i--) if (this.rows[i - 1].some(v => v !== '' && v !== null)) return i;
    return 0;
  }
  getLastColumn() { return Math.max(1, ...this.rows.map(r => { let k = r.length; while (k > 0 && (r[k - 1] === '' || r[k - 1] === null)) k--; return k; })); }
  getMaxRows() { return Math.max(1000, this.rows.length); }
  getRange(a, b, c, d) {
    if (typeof a === 'string') {
      const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(a);
      const col = s => s.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
      const r1 = Number(m[2]), c1 = col(m[1]);
      return new Range(this, r1, c1, m[3] ? Number(m[4]) - r1 + 1 : 1, m[3] ? col(m[3]) - c1 + 1 : 1);
    }
    return new Range(this, a, b, c || 1, d || 1);
  }
  appendRow(v) { this.rows.push(v.slice()); }
  setFrozenRows() {}
}

function load(fixture) {
  const sheets = {};
  Object.entries(fixture).forEach(([n, rows]) => { sheets[n] = new Sheet(n, rows); });
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = new Sheet(n, [])),
    getSpreadsheetTimeZone: () => 'Asia/Jakarta',
    toast: () => {}
  };
  const props = {};
  const ctx = {
    console,
    SpreadsheetApp: { getActive: () => ss, flush: () => {}, getUi: () => ({ showModalDialog() {} }), newDataValidation: () => ({ requireValueInList() { return { build: () => ({}) }; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      formatDate: (d, tz, f) => f === 'yyyy-MM-dd' ? d.toISOString().slice(0, 10) : d.toISOString().slice(0, 16).replace('T', ' ')
    },
    Session: { getActiveUser: () => ({ getEmail: () => '' }) },
    ScriptApp: { getService: () => ({ getUrl: () => '' }) },
    HtmlService: { createHtmlOutput: () => ({ setWidth() { return this; }, setHeight() { return this; } }) }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../dist/apps-script/Code.gs'), 'utf8'), ctx);
  return { ctx, sheets, props };
}

module.exports = { load };
