/**
 * Agreement statistics for calibration. Every result carries n.
 */
var QACalibration = (function () {
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /** Exact and within-one agreement over paired numeric scores [[a, b], ...]. */
  function agreement(pairs) {
    var p = pairs.filter(function (x) { return isNum(x[0]) && isNum(x[1]); });
    if (p.length === 0) return { n: 0, exact: null, withinOne: null };
    var exact = 0, within = 0;
    p.forEach(function (x) {
      if (x[0] === x[1]) exact++;
      if (Math.abs(x[0] - x[1]) <= 1) within++;
    });
    return { n: p.length, exact: exact / p.length, withinOne: within / p.length };
  }

  /** Linear weighted kappa for two raters on categories 0..maxCat. */
  function weightedKappa(pairs, maxCat) {
    var p = pairs.filter(function (x) { return isNum(x[0]) && isNum(x[1]); });
    var n = p.length;
    if (n === 0) return { n: 0, kappa: null };
    maxCat = isNum(maxCat) ? maxCat : 2;
    var k = maxCat + 1;
    var ma = [], mb = [];
    for (var i = 0; i < k; i++) { ma.push(0); mb.push(0); }
    var obs = 0;
    p.forEach(function (x) {
      ma[x[0]]++; mb[x[1]]++;
      obs += Math.abs(x[0] - x[1]) / maxCat;
    });
    obs /= n;
    var exp = 0;
    for (var a = 0; a < k; a++) for (var b = 0; b < k; b++) exp += (ma[a] / n) * (mb[b] / n) * (Math.abs(a - b) / maxCat);
    if (exp === 0) return { n: n, kappa: obs === 0 ? 1 : null };
    return { n: n, kappa: 1 - obs / exp };
  }

  /**
   * Krippendorff alpha, interval metric. units: array of arrays of numeric scores
   * (one array per interaction and item, one value per evaluator). Units with fewer
   * than two values are not pairable and are skipped.
   */
  function krippendorffAlpha(units) {
    var pooled = [];
    var dosum = 0;
    units.forEach(function (u) {
      var v = u.filter(isNum);
      if (v.length < 2) return;
      var s = 0;
      for (var i = 0; i < v.length; i++) for (var j = 0; j < v.length; j++) if (i !== j) s += Math.pow(v[i] - v[j], 2);
      dosum += s / (v.length - 1);
      pooled = pooled.concat(v);
    });
    var n = pooled.length;
    if (n < 2) return { n: n, alpha: null };
    var desum = 0;
    for (var i = 0; i < n; i++) for (var j = 0; j < n; j++) if (i !== j) desum += Math.pow(pooled[i] - pooled[j], 2);
    var dobs = dosum / n;
    var dexp = desum / (n * (n - 1));
    if (dexp === 0) return { n: n, alpha: dobs === 0 ? 1 : null };
    return { n: n, alpha: 1 - dobs / dexp };
  }

  /** Mean of (evaluator minus reference) over paired numeric scores. */
  function bias(pairs) {
    var p = pairs.filter(function (x) { return isNum(x[0]) && isNum(x[1]); });
    if (p.length === 0) return { n: 0, meanDiff: null };
    var s = 0;
    p.forEach(function (x) { s += x[0] - x[1]; });
    return { n: p.length, meanDiff: s / p.length };
  }

  return { agreement: agreement, weightedKappa: weightedKappa, krippendorffAlpha: krippendorffAlpha, bias: bias };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = QACalibration;
