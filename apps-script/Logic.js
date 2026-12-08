/**
 * Workbook logic with no Sheets calls, so it runs in Node tests too.
 * Depends on QAScoring and QACalibration (shared/).
 */
var QALogic = (function () {
  var S = typeof QAScoring !== 'undefined' ? QAScoring : require('../shared/scoring.js');
  var C = typeof QACalibration !== 'undefined' ? QACalibration : require('../shared/calibration.js');
  var CRIT = ['compliance', 'customer', 'business'];
  var DAY = 86400000;

  function toNum(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return v;
    var n = Number(v);
    return isNaN(n) ? null : n;
  }

  function toDate(v) {
    if (v instanceof Date) return v;
    if (!v) return null;
    var d = new Date(String(v).replace(' ', 'T'));
    return isNaN(d.getTime()) ? null : d;
  }

  function monthKey(v) {
    var d = toDate(v);
    if (!d) return '';
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
  }

  function median(xs) {
    var s = xs.slice().sort(function (a, b) { return a - b; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function scoringItems(scorecard) {
    return scorecard.map(function (it) {
      return {
        id: it.code, type: it.type, weight: Number(it.weight) || 0, group: it.group || '',
        channels: String(it.channels || '').split(',').map(function (x) { return x.trim(); }).filter(String)
      };
    });
  }

  function score(row, items, settings) {
    return S.scoreEvaluation(items, row, {
      channel: row.channel,
      passMin: Number(settings.pass_min),
      coachingMin: Number(settings.coaching_min)
    });
  }

  // ------------------------------------------------------------ recheck draw
  /**
   * Draws up to k random submitted analyst evaluations per analyst from the
   * lookback window ending at anchor. Skips anything already queued or rechecked.
   */
  function drawRechecks(evals, queue, k, anchor, lookbackDays, random) {
    random = random || Math.random;
    var taken = {};
    queue.forEach(function (q) { taken[q.eval_id] = true; });
    evals.forEach(function (e) { if (e.mode === 'Recheck' && e.original_eval_id) taken[e.original_eval_id] = true; });
    var from = anchor.getTime() - lookbackDays * DAY;
    var byAnalyst = {};
    evals.forEach(function (e) {
      if (e.mode !== 'Analyst' || e.status !== 'Submitted' || taken[e.eval_id]) return;
      var d = toDate(e.date);
      if (!d || d.getTime() < from || d.getTime() > anchor.getTime() + DAY) return;
      (byAnalyst[e.evaluator] = byAnalyst[e.evaluator] || []).push(e);
    });
    var out = [];
    Object.keys(byAnalyst).sort().forEach(function (a) {
      var list = byAnalyst[a].slice();
      for (var i = list.length - 1; i > 0; i--) {
        var j = Math.floor(random() * (i + 1));
        var t = list[i]; list[i] = list[j]; list[j] = t;
      }
      list.slice(0, k).forEach(function (e) {
        out.push({ eval_id: e.eval_id, analyst: a, selection: 'Random', status: 'Open' });
      });
    });
    return out;
  }

  /** Latest analyst evaluation date, used when nothing falls in the last week (synthetic data). */
  function drawAnchor(evals, now, lookbackDays) {
    var latest = null;
    var recent = false;
    evals.forEach(function (e) {
      if (e.mode !== 'Analyst' || e.status !== 'Submitted') return;
      var d = toDate(e.date);
      if (!d) return;
      if (!latest || d > latest) latest = d;
      if (now.getTime() - d.getTime() <= lookbackDays * DAY) recent = true;
    });
    return recent || !latest ? now : latest;
  }

  // -------------------------------------------------------------- push merge
  /**
   * Decides what to write for records pushed from the phone.
   * Returns {append: [rows], supersede: [eval ids], queueDone: [eval ids], skipped: [ids]}.
   */
  function mergePush(pushed, evalsById, scorecard, settings) {
    var items = scoringItems(scorecard);
    var out = { append: [], supersede: [], queueDone: [], skipped: [], flags: [] };
    pushed.forEach(function (p) {
      if (!p || !p.eval_id || evalsById[p.eval_id]) { out.skipped.push(p && p.eval_id); return; }
      var row = {};
      Object.keys(p).forEach(function (k) { row[k] = p[k]; });
      row.status = row.status || 'Submitted';
      if (row.mode === 'Recheck') {
        var orig = evalsById[row.original_eval_id];
        out.queueDone.push(row.original_eval_id);
        if (orig) {
          ['channel', 'interaction_ref', 'agent_code', 'team'].forEach(function (f) { if (!row[f]) row[f] = orig[f]; });
          var a = score(orig, items, settings);
          var r = score(row, items, settings);
          if (S.missedCritical(a, r)) {
            row.status = 'Correction';
            row.escalation = 'Open';
            out.supersede.push(orig.eval_id);
            out.flags.push(row.eval_id);
          }
        }
      } else if (row.status === 'Correction' && row.original_eval_id && evalsById[row.original_eval_id]) {
        out.supersede.push(row.original_eval_id);
      }
      out.append.push(row);
    });
    return out;
  }

  // ------------------------------------------------------------- calibration
  function numericCodes(scorecard) {
    return scorecard.filter(function (i) { return i.type === 'noncritical'; }).map(function (i) { return i.code; });
  }

  function criticalCodes(scorecard) {
    return scorecard.filter(function (i) { return i.type !== 'noncritical'; }).map(function (i) { return i.code; });
  }

  function same(a, b) {
    if (a === null || a === undefined || a === '' || b === null || b === undefined || b === '') return null;
    var na = toNum(a), nb = toNum(b);
    if (na !== null && nb !== null) return na === nb;
    return String(a) === String(b);
  }

  /**
   * evals: Evaluations rows. sessions: Calibration data rows. scorecard: Scorecard rows.
   * settings: map. Returns every figure with its n.
   */
  function computeCalibration(evals, sessions, scorecard, settings) {
    var items = scoringItems(scorecard);
    var num = numericCodes(scorecard);
    var crit = criticalCodes(scorecard);
    var byId = {};
    evals.forEach(function (e) { byId[e.eval_id] = e; });

    // Recheck pairs: analyst row against your recheck
    var pairs = [];
    var targeted = 0;
    evals.forEach(function (r) {
      if (r.mode !== 'Recheck' || !byId[r.original_eval_id]) return;
      if (r.selection === 'Targeted') { targeted++; return; }
      pairs.push({ analyst: byId[r.original_eval_id], ref: r });
    });

    var itemStats = {};
    function itemHit(code, ok) {
      if (ok === null) return;
      var s = itemStats[code] = itemStats[code] || { agree: 0, n: 0 };
      s.n++; if (ok) s.agree++;
    }

    var allNum = [];
    var byEval = {};
    var byMonth = {};
    var typeAgree = {};
    CRIT.forEach(function (t) { typeAgree[t] = { agree: 0, n: 0, missed: 0, extra: 0 }; });

    pairs.forEach(function (p) {
      var a = p.analyst, r = p.ref, ev = a.evaluator;
      var m = monthKey(r.date);
      var e = byEval[ev] = byEval[ev] || { pairs: [] };
      var mo = byMonth[m] = byMonth[m] || [];
      num.forEach(function (code) {
        var x = toNum(a[code]), y = toNum(r[code]);
        itemHit(code, same(a[code], r[code]));
        if (x === null || y === null) return;
        allNum.push([x, y]); e.pairs.push([x, y]); mo.push([x, y]);
      });
      crit.forEach(function (code) { itemHit(code, same(a[code], r[code])); });
      var sa = score(a, items, settings), sr = score(r, items, settings);
      CRIT.forEach(function (t) {
        if (sa.types[t] === 'N/A' || sr.types[t] === 'N/A') return;
        var ta = typeAgree[t];
        ta.n++;
        if (sa.types[t] === sr.types[t]) ta.agree++;
        else if (sr.types[t] === 'Fail') ta.missed++;
        else ta.extra++;
      });
    });

    var overall = C.agreement(allNum);
    var evaluators = Object.keys(byEval).sort().map(function (ev) {
      var ps = byEval[ev].pairs;
      var g = C.agreement(ps);
      return {
        evaluator: ev, source: 'Rechecks', n: ps.length,
        bias: C.bias(ps).meanDiff, kappa: C.weightedKappa(ps, 2).kappa,
        exact: g.exact, withinOne: g.withinOne
      };
    });

    // Formal sessions: reference is the given reference, else the group median
    var units = {};
    sessions.forEach(function (s) {
      var key = s.session_id + '|' + s.interaction_ref + '|' + s.item;
      (units[key] = units[key] || []).push(s);
    });
    var sessBias = {};
    var sessPairs = {};
    var sessUnits = {};
    var sessScores = {};
    Object.keys(units).forEach(function (key) {
      var rows = units[key];
      var code = rows[0].item;
      var sid = rows[0].session_id;
      var isNum = num.indexOf(code) !== -1;
      var ref = rows[0].reference;
      if (ref === '' || ref === null || ref === undefined) {
        if (isNum) {
          var vals = rows.map(function (r) { return toNum(r.score); }).filter(function (x) { return x !== null; });
          ref = vals.length ? median(vals) : null;
        } else {
          var fails = rows.filter(function (r) { return r.score === 'Fail'; }).length;
          ref = fails * 2 > rows.length ? 'Fail' : 'Pass';
        }
      }
      rows.forEach(function (r) {
        var ok = isNum ? (toNum(r.score) !== null && ref !== null ? toNum(r.score) === Math.round(ref) : null) : same(r.score, ref);
        itemHit(code, ok);
        if (isNum && toNum(r.score) !== null && ref !== null) {
          (sessBias[r.evaluator] = sessBias[r.evaluator] || []).push([toNum(r.score), ref]);
          var sk = sid + '|' + rows[0].session_date;
          (sessScores[sk] = sessScores[sk] || []).push([toNum(r.score), ref]);
        }
      });
      if (isNum) {
        (sessUnits[sid] = sessUnits[sid] || []).push(rows.map(function (r) { return toNum(r.score); }));
        rows.forEach(function (r1) {
          rows.forEach(function (r2) {
            if (r1.evaluator >= r2.evaluator) return;
            var pk = r1.evaluator + ' and ' + r2.evaluator;
            (sessPairs[pk] = sessPairs[pk] || []).push([toNum(r1.score), toNum(r2.score)]);
          });
        });
      }
    });
    Object.keys(sessBias).sort().forEach(function (ev) {
      var ps = sessBias[ev];
      var g = C.agreement(ps.map(function (p) { return [p[0], Math.round(p[1])]; }));
      evaluators.push({
        evaluator: ev, source: 'Sessions', n: ps.length, bias: C.bias(ps).meanDiff,
        kappa: null, exact: g.exact, withinOne: g.withinOne
      });
    });
    var pairKappa = Object.keys(sessPairs).sort().map(function (k) {
      var r = C.weightedKappa(sessPairs[k], 2);
      return { pair: k, n: r.n, kappa: r.kappa };
    });
    var alpha = Object.keys(sessUnits).sort().map(function (sid) {
      var r = C.krippendorffAlpha(sessUnits[sid]);
      return { session: sid, n: r.n, alpha: r.alpha };
    });

    // Monthly trend: rechecks and sessions together, within one point
    Object.keys(sessScores).forEach(function (sk) {
      var m = monthKey(sk.split('|')[1]);
      byMonth[m] = (byMonth[m] || []).concat(sessScores[sk].map(function (p) { return [p[0], Math.round(p[1])]; }));
    });
    var target = Number(settings.calib_target);
    var trend = Object.keys(byMonth).filter(String).sort().map(function (m) {
      var g = C.agreement(byMonth[m]);
      return { month: m, n: g.n, exact: g.exact, withinOne: g.withinOne, target: target };
    });

    var names = {};
    scorecard.forEach(function (i) { names[i.code] = i; });
    var itemsRanked = Object.keys(itemStats).map(function (code) {
      var s = itemStats[code];
      var it = names[code] || {};
      return {
        code: code, type: it.type, name: it.name_en, n: s.n, agreement: s.n ? s.agree / s.n : null,
        anchors: [it.anchor_fail_or_0, it.anchor_1, it.anchor_pass_or_2].filter(String).join(' | ')
      };
    }).sort(function (a, b) { return (a.agreement === null ? 2 : a.agreement) - (b.agreement === null ? 2 : b.agreement); });

    var latest = trend.length ? trend[trend.length - 1] : null;
    var status = 'No data yet';
    if (latest && latest.withinOne !== null) {
      if (latest.withinOne >= target) status = 'On target';
      else if (latest.withinOne >= target - 0.1) status = 'Watch';
      else status = 'Action needed';
      status += ' (' + Math.round(latest.withinOne * 1000) / 10 + '% within one point in ' + latest.month + ', n ' + latest.n + ')';
    }
    var critMiss = CRIT.reduce(function (s, t) { return s + typeAgree[t].missed; }, 0);
    if (critMiss > 0) status += '. ' + critMiss + ' critical error(s) missed by analysts';

    return {
      status: status, rechecks: pairs.length, targetedExcluded: targeted, overall: overall,
      criticalTypes: CRIT.map(function (t) {
        var x = typeAgree[t];
        return { type: t, n: x.n, agreement: x.n ? x.agree / x.n : null, missed: x.missed, extra: x.extra };
      }),
      evaluators: evaluators, pairKappa: pairKappa, alpha: alpha, items: itemsRanked, trend: trend
    };
  }

  return {
    drawRechecks: drawRechecks, drawAnchor: drawAnchor, mergePush: mergePush,
    computeCalibration: computeCalibration, scoringItems: scoringItems, score: score,
    toDate: toDate
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = QALogic;
