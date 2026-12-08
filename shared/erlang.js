/**
 * Capacity maths: Erlang C for voice, workload for digital channels.
 * Used by the phone app, the workbook script and the tests.
 */
var QAErlang = (function () {
  /** Probability that a contact waits, for n agents and traffic a (Erlangs). */
  function erlangC(n, a) {
    if (n <= a) return 1;
    var b = 1; // Erlang B by recursion, numerically stable
    for (var k = 1; k <= n; k++) b = (a * b) / (k + a * b);
    return (n * b) / (n - a * (1 - b));
  }

  function serviceLevel(n, a, ahtSec, targetSec) {
    if (n <= a) return 0;
    return 1 - erlangC(n, a) * Math.exp((-(n - a) * targetSec) / ahtSec);
  }

  function asa(n, a, ahtSec) {
    if (n <= a) return Infinity;
    return (erlangC(n, a) * ahtSec) / (n - a);
  }

  /**
   * Voice staffing for one interval.
   * p: {contacts, intervalMin, ahtSec, slTarget (0-1), slSec, shrinkage (0-1), occupancyCap (0-1)}
   */
  function voice(p) {
    var a = (p.contacts * p.ahtSec) / (p.intervalMin * 60);
    var n = Math.max(1, Math.floor(a) + 1);
    while (serviceLevel(n, a, p.ahtSec, p.slSec) < p.slTarget && n < 10000) n++;
    var occ = a / n;
    var cap = p.occupancyCap || 1;
    var nCap = n;
    while (a / nCap > cap) nCap++;
    var scheduled = Math.ceil(nCap / (1 - (p.shrinkage || 0)) - 1e-9);
    return {
      traffic: a,
      agents: n,
      agentsAfterOccupancyCap: nCap,
      scheduled: scheduled,
      probWait: erlangC(nCap, a),
      serviceLevel: serviceLevel(nCap, a, p.ahtSec, p.slSec),
      asaSec: asa(nCap, a, p.ahtSec),
      occupancy: a / nCap,
      occupancyWarning: occ > cap
    };
  }

  /**
   * Digital staffing (chat, WhatsApp, email) for one period.
   * p: {contacts, periodHours, ahtSec, concurrency, shrinkage, occupancyCap}
   * ASSUMPTION: agents = workload / (hours x concurrency x occupancy cap), then shrinkage.
   */
  function digital(p) {
    var workloadHours = (p.contacts * p.ahtSec) / 3600;
    var conc = p.concurrency || 1;
    var cap = p.occupancyCap || 1;
    var agents = workloadHours / (p.periodHours * conc * cap);
    return {
      workloadHours: workloadHours,
      agents: Math.ceil(agents - 1e-9),
      scheduled: Math.ceil(agents / (1 - (p.shrinkage || 0)) - 1e-9)
    };
  }

  return { erlangC: erlangC, serviceLevel: serviceLevel, asa: asa, voice: voice, digital: digital };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = QAErlang;
