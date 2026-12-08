/**
 * QA and PI toolkit: workbook script.
 * Paste dist/apps-script/Code.gs (this file plus the shared rules) into
 * Extensions > Apps Script, then run Set up from the QA toolkit menu.
 *
 * What it does:
 * - Locks an analyst row when its submitted box is ticked.
 * - Draws the weekly random recheck queue (Settings: recheck_per_week).
 * - Serves the sync endpoint for the phone app (secret token).
 * - Computes calibration figures into the Calibration tab.
 */

var SHEETS = {
  evals: 'Evaluations', queue: 'Recheck queue', settings: 'Settings', scorecard: 'Scorecard',
  labels: 'Labels', calibration: 'Calibration', calData: 'Calibration data',
  scenarios: 'Capacity scenarios', log: 'Sync log'
};
var COMPUTED = ['compliance', 'customer', 'business', 'noncritical_score', 'result', 'official'];
var QUEUE_HEADERS = ['eval_id', 'analyst', 'date', 'channel', 'agent_code', 'selection', 'drawn_at', 'status', 'done_at'];
var LOOKBACK_DAYS = 7;

// ------------------------------------------------------------------ menu
function onOpen() {
  SpreadsheetApp.getUi().createMenu('QA toolkit')
    .addItem('Set up (run once)', 'setup')
    .addItem('Show sync details', 'showSyncDetails')
    .addSeparator()
    .addItem('Draw recheck queue now', 'drawRecheckQueue')
    .addItem('Refresh calibration', 'refreshCalibration')
    .addToUi();
}

function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SYNC_TOKEN')) {
    props.setProperty('SYNC_TOKEN', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8));
  }
  var ss = SpreadsheetApp.getActive();
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('onEditInstalled').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('drawRecheckQueue').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(6).create();
  ensureQueueSheet_();
  drawRecheckQueue();
  refreshCalibration();
  showSyncDetails();
}

function showSyncDetails() {
  var token = PropertiesService.getScriptProperties().getProperty('SYNC_TOKEN') || 'Run Set up first';
  var url = '';
  try { url = ScriptApp.getService().getUrl() || ''; } catch (e) { url = ''; }
  var html = HtmlService.createHtmlOutput(
    '<div style="font-family:sans-serif;font-size:14px">' +
    '<p><b>Sync token</b> (paste into the phone app settings; keep it private):</p>' +
    '<textarea style="width:100%;height:48px" readonly>' + token + '</textarea>' +
    '<p><b>Sync address</b>: ' + (url ? '<textarea style="width:100%;height:60px" readonly>' + url + '</textarea>' :
      'not deployed yet. Choose Deploy, then New deployment, type Web app, execute as Me, access Anyone. Copy the Web app URL.') + '</p>' +
    '</div>').setWidth(460).setHeight(300);
  SpreadsheetApp.getUi().showModalDialog(html, 'QA toolkit sync');
}

// --------------------------------------------------------------- helpers
function sheet_(name) {
  return SpreadsheetApp.getActive().getSheetByName(name);
}

function readTable_(name) {
  var sh = sheet_(name);
  if (!sh || sh.getLastRow() < 1) return { headers: [], rows: [] };
  var values = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
  var headers = values[0].map(String);
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    if (values[i][0] === '' || values[i][0] === null) continue;
    var o = { _row: i + 1 };
    headers.forEach(function (h, j) {
      var v = values[i][j];
      if (v instanceof Date) v = Utilities.formatDate(v, SpreadsheetApp.getActive().getSpreadsheetTimeZone(), 'yyyy-MM-dd');
      o[h] = v;
    });
    rows.push(o);
  }
  return { headers: headers, rows: rows };
}

function settings_() {
  var map = {};
  readTable_(SHEETS.settings).rows.forEach(function (r) { map[r.key] = r.value; });
  return map;
}

function lastDataRow_(sh) {
  var col = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues();
  for (var i = col.length - 1; i >= 0; i--) if (col[i][0] !== '' && col[i][0] !== null) return i + 1;
  return 1;
}

function ensureQueueSheet_() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(SHEETS.queue);
  if (!sh) {
    sh = ss.insertSheet(SHEETS.queue, 3);
    sh.getRange(1, 1, 1, QUEUE_HEADERS.length).setValues([QUEUE_HEADERS]).setFontWeight('bold')
      .setBackground('#1F3A5F').setFontColor('#FFFFFF');
    sh.setFrozenRows(1);
    sh.getRange('K1').setValue('Random rows are drawn each Monday. To recheck a specific evaluation, add its eval_id with selection Targeted and status Open. Targeted rechecks stay out of bias and kappa.');
    var rule = SpreadsheetApp.newDataValidation().requireValueInList(['Random', 'Targeted']).build();
    sh.getRange('F2:F2000').setDataValidation(rule);
    sh.getRange('H2:H2000').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['Open', 'Done']).build());
  }
  return sh;
}

function protectRow_(sh, row, ncols, note) {
  var p = sh.getRange(row, 1, 1, ncols).protect().setDescription(note);
  p.removeEditors(p.getEditors());
  if (p.canDomainEdit()) p.setDomainEdit(false);
}

function nowText_() {
  return Utilities.formatDate(new Date(), SpreadsheetApp.getActive().getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm');
}

// ------------------------------------------------- submit and lock a row
function onEditInstalled(e) {
  var sh = e.range.getSheet();
  if (sh.getName() !== SHEETS.evals || e.range.getRow() < 2) return;
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var col = headers.indexOf('submitted') + 1;
  if (e.range.getColumn() > col || e.range.getLastColumn() < col) return;
  for (var r = e.range.getRow(); r <= e.range.getLastRow(); r++) {
    var cell = sh.getRange(r, col);
    var rowVals = sh.getRange(r, 1, 1, headers.length).getValues()[0];
    var get = function (h) { return rowVals[headers.indexOf(h)]; };
    var set = function (h, v) { sh.getRange(r, headers.indexOf(h) + 1).setValue(v); };
    if (cell.getValue() === true) {
      if (get('submitted_at')) continue;
      if (!get('eval_id')) set('eval_id', 'EV-' + Utilities.getUuid().slice(0, 8).toUpperCase());
      if (!get('status') || get('status') === 'Draft') set('status', 'Submitted');
      if (!get('mode')) set('mode', 'Analyst');
      if (!get('scorecard_version')) set('scorecard_version', readTable_(SHEETS.scorecard).rows[0].version);
      set('submitted_at', nowText_());
      set('submitted_by', get('evaluator') || Session.getActiveUser().getEmail() || 'unknown');
      if (!get('created_at')) set('created_at', nowText_());
      set('updated_at', nowText_());
      if (!get('device')) set('device', 'sheet');
      protectRow_(sh, r, headers.length, 'Submitted ' + (get('eval_id') || ''));
    } else if (get('submitted_at')) {
      cell.setValue(true);
      SpreadsheetApp.getActive().toast('Submitted rows are locked. Add a new row with status Correction and original_eval_id to change a score.', 'QA toolkit', 8);
    }
  }
}

// ------------------------------------------------------- recheck queue
function drawRecheckQueue() {
  var sh = ensureQueueSheet_();
  var evals = readTable_(SHEETS.evals).rows;
  var queue = readTable_(SHEETS.queue).rows;
  var k = Number(settings_().recheck_per_week) || 5;
  var anchor = QALogic.drawAnchor(evals, new Date(), LOOKBACK_DAYS);
  var picks = QALogic.drawRechecks(evals, queue, k, anchor, LOOKBACK_DAYS);
  if (!picks.length) return 0;
  var byId = {};
  evals.forEach(function (e) { byId[e.eval_id] = e; });
  var stamp = nowText_();
  var rows = picks.map(function (p) {
    var e = byId[p.eval_id];
    return [p.eval_id, p.analyst, e.date, e.channel, e.agent_code, 'Random', stamp, 'Open', ''];
  });
  sh.getRange(lastDataRow_(sh) + 1, 1, rows.length, QUEUE_HEADERS.length).setValues(rows);
  return rows.length;
}

// ---------------------------------------------------------- calibration
function refreshCalibration() {
  var res = QALogic.computeCalibration(
    readTable_(SHEETS.evals).rows, readTable_(SHEETS.calData).rows,
    readTable_(SHEETS.scorecard).rows, settings_());
  var W = 7;
  var out = [];
  function row(a) { a = a.slice(0, W); while (a.length < W) a.push(''); out.push(a); }
  function pct(x) { return x === null || x === undefined ? '' : Math.round(x * 1000) / 10 + '%'; }
  function num(x, d) { return x === null || x === undefined ? '' : Math.round(x * Math.pow(10, d)) / Math.pow(10, d); }
  row(['Status', res.status]);
  row(['Updated', nowText_()]);
  row([]);
  row(['Recheck agreement, non-critical items', '', '', 'n']);
  row(['Exact', pct(res.overall.exact), '', res.overall.n]);
  row(['Within one point', pct(res.overall.withinOne), 'target ' + pct(Number(settings_().calib_target)), res.overall.n]);
  row(['Random rechecks used', res.rechecks, 'Targeted rechecks left out', res.targetedExcluded]);
  row([]);
  row(['Critical error agreement (rechecks)', 'agreement', 'n', 'missed by analyst', 'failed by analyst only']);
  res.criticalTypes.forEach(function (t) { row([t.type + ' critical', pct(t.agreement), t.n, t.missed, t.extra]); });
  row([]);
  row(['Evaluator', 'source', 'n item scores', 'bias (points vs reference)', 'weighted kappa', 'exact', 'within one']);
  res.evaluators.forEach(function (e) { row([e.evaluator, e.source, e.n, num(e.bias, 2), num(e.kappa, 2), pct(e.exact), pct(e.withinOne)]); });
  row(['Reference: your recheck for rechecks, the given reference or group median for sessions. Positive bias means scores higher than the reference.']);
  row([]);
  row(['Formal session pairs', 'weighted kappa', 'n']);
  res.pairKappa.forEach(function (p) { row([p.pair, num(p.kappa, 2), p.n]); });
  row([]);
  row(['Formal session', 'Krippendorff alpha (interval)', 'n values']);
  res.alpha.forEach(function (a) { row([a.session, num(a.alpha, 2), a.n]); });
  row([]);
  row(['Items ranked by disagreement', 'type', 'agreement', 'n', 'name', 'anchors (rewrite the worst first)']);
  res.items.forEach(function (i) { row([i.code, i.type, pct(i.agreement), i.n, i.name, i.anchors]); });
  row([]);
  row(['Month', 'within one point', 'exact', 'n', 'target']);
  res.trend.forEach(function (t) { row([t.month, pct(t.withinOne), pct(t.exact), t.n, pct(t.target)]); });
  row([]);
  row(['Caveat: kappa is sensitive to skewed scores; read it next to raw agreement. Small n means wide uncertainty. Bias is a pattern to discuss, not a verdict on a person.']);

  var sh = sheet_(SHEETS.calibration);
  sh.getRange(5, 1, Math.max(sh.getMaxRows() - 4, 1), W).clearContent();
  sh.getRange(5, 1, out.length, W).setValues(out);
  return res;
}

// ------------------------------------------------------------------ sync
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return json_({ ok: true, app: 'qa-pi-toolkit', note: 'POST with token to sync' });
}

function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad request' }); }
  var token = PropertiesService.getScriptProperties().getProperty('SYNC_TOKEN');
  if (!token || body.token !== token) return json_({ ok: false, error: 'unauthorised' });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'busy, try again' });
  try {
    var result = sync_(body);
    return json_(result);
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function sync_(body) {
  var push = body.push || {};
  var device = String(body.device || 'phone').slice(0, 40);
  var settings = settings_();
  var card = readTable_(SHEETS.scorecard).rows;
  var evalT = readTable_(SHEETS.evals);
  var byId = {};
  evalT.rows.forEach(function (r) { byId[r.eval_id] = r; });

  var pushedEvals = (push.evaluations || []).map(function (p) {
    if (p.comment && QAScoring.piiWarnings(p.comment).length) p.comment = '[removed: possible customer details]';
    p.device = device;
    return p;
  });
  var merge = QALogic.mergePush(pushedEvals, byId, card, settings);
  var sh = sheet_(SHEETS.evals);
  var headers = evalT.headers;
  var next = lastDataRow_(sh) + 1;
  var stamp = nowText_();
  merge.append.forEach(function (rec) {
    rec.created_at = rec.created_at || stamp;
    rec.updated_at = stamp;
    rec.submitted = true;
    rec.submitted_at = rec.submitted_at || stamp;
    rec.submitted_by = rec.evaluator;
    rec.created_by = rec.created_by || rec.evaluator;
    if (!rec.scorecard_version && card.length) rec.scorecard_version = card[0].version;
    writeRecord_(sh, headers, next, rec);
    protectRow_(sh, next, headers.length, 'Submitted ' + rec.eval_id);
    next++;
  });
  var statusCol = headers.indexOf('status') + 1;
  merge.supersede.forEach(function (id) {
    if (byId[id]) sh.getRange(byId[id]._row, statusCol).setValue('Superseded');
  });

  var qsh = ensureQueueSheet_();
  var queue = readTable_(SHEETS.queue);
  merge.queueDone.forEach(function (id) {
    queue.rows.forEach(function (q) {
      if (q.eval_id === id && q.status !== 'Done') {
        qsh.getRange(q._row, QUEUE_HEADERS.indexOf('status') + 1).setValue('Done');
        qsh.getRange(q._row, QUEUE_HEADERS.indexOf('done_at') + 1).setValue(stamp);
        q.status = 'Done';
      }
    });
  });

  var scen = push.scenarios || [];
  if (scen.length) {
    var ssh = sheet_(SHEETS.scenarios);
    var sHeaders = ssh.getRange(1, 1, 1, ssh.getLastColumn()).getValues()[0];
    var have = {};
    readTable_(SHEETS.scenarios).rows.forEach(function (r) { have[r.scenario_id] = true; });
    var sNext = lastDataRow_(ssh) + 1;
    scen.forEach(function (s) {
      if (!s.scenario_id || have[s.scenario_id]) return;
      s.device = device;
      ssh.getRange(sNext++, 1, 1, sHeaders.length).setValues([sHeaders.map(function (h) { return s[h] === undefined ? '' : s[h]; })]);
    });
  }

  if (merge.append.length || scen.length) {
    sheet_(SHEETS.log).appendRow([stamp, device, 'push', merge.append.length + scen.length,
      merge.flags.length ? merge.flags.length + ' missed critical error(s) flagged' : '']);
  }
  SpreadsheetApp.flush();
  if (merge.append.some(function (r) { return r.mode === 'Recheck'; })) refreshCalibration();

  // Pull: what the phone needs
  var fresh = readTable_(SHEETS.evals).rows;
  var freshById = {};
  fresh.forEach(function (r) { freshById[r.eval_id] = r; });
  var openQueue = readTable_(SHEETS.queue).rows.filter(function (q) { return q.status === 'Open' && freshById[q.eval_id]; })
    .map(function (q) {
      var a = freshById[q.eval_id];
      var rec = { queue_selection: q.selection, drawn_at: q.drawn_at };
      Object.keys(a).forEach(function (k) { if (k !== '_row') rec[k] = a[k]; });
      return rec;
    });
  var acks = {};
  (push.evaluations || []).forEach(function (p) {
    var r = freshById[p.eval_id];
    if (r) acks[p.eval_id] = { status: r.status, result: r.result, official: r.official, escalation: r.escalation || '' };
  });
  return {
    ok: true,
    serverTime: stamp,
    scorecard: card.map(function (r) { delete r._row; return r; }),
    settings: settings,
    labels: readTable_(SHEETS.labels).rows.map(function (r) { delete r._row; return r; }),
    queue: openQueue,
    acks: acks,
    skipped: merge.skipped,
    flagged: merge.flags,
    calibrationStatus: sheet_(SHEETS.calibration).getRange('B5').getValue()
  };
}

function writeRecord_(sh, headers, row, rec) {
  var values = headers.map(function (h) {
    if (COMPUTED.indexOf(h) !== -1) return null;
    var v = rec[h];
    if (v === undefined || v === null) return '';
    if (h === 'date' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
      var p = v.split('-');
      return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    }
    return v;
  });
  // Write around the computed columns, which are filled by header formulas
  var start = 0;
  for (var j = 0; j <= headers.length; j++) {
    if (j === headers.length || COMPUTED.indexOf(headers[j]) !== -1) {
      if (j > start) sh.getRange(row, start + 1, 1, j - start).setValues([values.slice(start, j)]);
      start = j + 1;
    }
  }
}
