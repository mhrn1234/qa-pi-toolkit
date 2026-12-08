/**
 * QA scoring rules, COPC style. One file used by the phone app (browser),
 * the Apps Script in the workbook, and the Node tests.
 *
 * Critical items (types compliance, customer, business) take "Pass", "Fail" or "N/A".
 * Non-critical items take 0, 1, 2 or "N/A". Items that share a group (for example
 * the process items P1, P2, P3) are averaged first and carry the group weight once.
 * An item whose channel list does not include the evaluation channel is N/A.
 */
var QAScoring = (function () {
  var CRITICAL_TYPES = ['compliance', 'customer', 'business'];

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function normalise(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'string') {
      var s = v.trim();
      var up = s.toUpperCase();
      if (up === 'N/A' || up === 'NA') return 'N/A';
      if (up === 'PASS') return 'Pass';
      if (up === 'FAIL') return 'Fail';
      if (s !== '' && !isNaN(Number(s))) return Number(s);
      return null;
    }
    return v;
  }

  function applies(item, channel) {
    if (!channel || !item.channels || item.channels.length === 0) return true;
    return item.channels.indexOf(channel) !== -1;
  }

  /**
   * @param {Array} items scorecard items: {id, type, weight, group, channels}
   * @param {Object} answers map of item id to answer
   * @param {Object} opts {channel, passMin, coachingMin}
   */
  function scoreEvaluation(items, answers, opts) {
    opts = opts || {};
    var passMin = isNum(opts.passMin) ? opts.passMin : 85;
    var coachingMin = isNum(opts.coachingMin) ? opts.coachingMin : 70;
    var types = {};
    var failedItems = [];
    var missing = [];
    CRITICAL_TYPES.forEach(function (t) { types[t] = 'N/A'; });

    var groups = {};
    var groupOrder = [];
    items.forEach(function (item) {
      var a = applies(item, opts.channel) ? normalise(answers[item.id]) : 'N/A';
      if (CRITICAL_TYPES.indexOf(item.type) !== -1) {
        if (a === null) { missing.push(item.id); return; }
        if (a === 'Fail') { types[item.type] = 'Fail'; failedItems.push(item.id); }
        else if (a === 'Pass' && types[item.type] !== 'Fail') types[item.type] = 'Pass';
        return;
      }
      var g = item.group || item.id;
      if (!groups[g]) { groups[g] = { weight: Number(item.weight) || 0, values: [], items: [] }; groupOrder.push(g); }
      groups[g].items.push(item.id);
      if (a === null) { missing.push(item.id); return; }
      if (isNum(a)) groups[g].values.push(a);
    });

    var num = 0;
    var den = 0;
    var lowest = [];
    groupOrder.forEach(function (g) {
      var grp = groups[g];
      if (grp.values.length === 0) return;
      var mean = grp.values.reduce(function (s, x) { return s + x; }, 0) / grp.values.length;
      num += grp.weight * (mean / 2);
      den += grp.weight;
      lowest.push({ id: g, value: mean });
    });
    lowest.sort(function (x, y) { return x.value - y.value; });

    var score = den > 0 ? Math.round((1000 * num) / den) / 10 : null;
    var critical = CRITICAL_TYPES.some(function (t) { return types[t] === 'Fail'; });
    var result;
    if (critical) result = 'Critical error';
    else if (score === null) result = '';
    else if (score >= passMin) result = 'Pass';
    else if (score >= coachingMin) result = 'Needs coaching';
    else result = 'Below standard';

    return {
      types: types,
      score: score,
      result: result,
      failedItems: failedItems,
      lowest: lowest.filter(function (l) { return l.value < 2; }).slice(0, 3).map(function (l) { return l.id; }),
      missing: missing,
      complete: missing.length === 0
    };
  }

  /** True when the recheck found a critical error that the analyst did not. */
  function missedCritical(analystResult, recheckResult) {
    return CRITICAL_TYPES.some(function (t) {
      return recheckResult.types[t] === 'Fail' && analystResult.types[t] !== 'Fail';
    });
  }

  /** Flags text that may hold customer details: long digit runs, emails, phone numbers. */
  function piiWarnings(text) {
    var warnings = [];
    if (!text) return warnings;
    var s = String(text);
    if (/\d{6,}/.test(s.replace(/[\s-]/g, ''))) warnings.push('long digit string');
    if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(s)) warnings.push('email address');
    if (/(\+62|\b0)8\d[\d\s-]{6,}/.test(s)) warnings.push('phone number');
    return warnings;
  }

  return {
    CRITICAL_TYPES: CRITICAL_TYPES,
    scoreEvaluation: scoreEvaluation,
    missedCritical: missedCritical,
    piiWarnings: piiWarnings,
    applies: applies
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = QAScoring;
