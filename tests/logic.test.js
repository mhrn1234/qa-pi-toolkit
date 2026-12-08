const test = require('node:test');
const assert = require('node:assert');
const L = require('../apps-script/Logic.js');
const card = require('./fixtures/scorecard.json');
const evals = require('./fixtures/evaluations.json');
const sessions = require('./fixtures/sessions.json');
const settings = require('./fixtures/settings.json');

function seeded(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

test('calibration finds the planted patterns in the synthetic data', () => {
  const r = L.computeCalibration(evals, sessions, card, settings);
  // E06 scores higher than the reference in rechecks and in sessions
  const rech = r.evaluators.filter(e => e.source === 'Rechecks');
  const top = rech.slice().sort((a, b) => b.bias - a.bias)[0];
  assert.strictEqual(top.evaluator, 'E06');
  assert.ok(top.bias > 0.5, 'E06 bias ' + top.bias);
  const sess = r.evaluators.filter(e => e.source === 'Sessions');
  assert.strictEqual(sess.slice().sort((a, b) => b.bias - a.bias)[0].evaluator, 'E06');
  // C1 is the most disputed item
  assert.strictEqual(r.items[0].code, 'C1');
  // Targeted rechecks are left out, and the missed critical error is counted
  assert.ok(r.targetedExcluded > 0);
  assert.strictEqual(r.criticalTypes.find(t => t.type === 'compliance').missed, 1);
  // Every figure carries n
  r.evaluators.forEach(e => assert.ok(e.n > 0));
  r.alpha.forEach(a => assert.ok(a.n > 0 && a.alpha !== null));
  assert.strictEqual(r.alpha.length, 3);
  assert.ok(/critical error/.test(r.status));
});

test('recheck draw takes up to k per analyst, at random, never twice', () => {
  const anchor = L.drawAnchor(evals, new Date('2026-12-08'), 7);
  assert.strictEqual(anchor.toISOString().slice(0, 10), '2026-03-29');
  const q1 = L.drawRechecks(evals, [], 5, anchor, 7, seeded(1));
  const per = {};
  q1.forEach(q => { per[q.analyst] = (per[q.analyst] || 0) + 1; });
  Object.values(per).forEach(n => assert.ok(n <= 5));
  assert.ok(q1.length > 0);
  const q2 = L.drawRechecks(evals, q1, 5, anchor, 7, seeded(2));
  const ids = new Set(q1.map(q => q.eval_id));
  q2.forEach(q => assert.ok(!ids.has(q.eval_id)));
  const rechecked = new Set(evals.filter(e => e.mode === 'Recheck').map(e => e.original_eval_id));
  q1.concat(q2).forEach(q => assert.ok(!rechecked.has(q.eval_id)));
});

test('a recheck that finds a missed critical error supersedes the analyst row', () => {
  const orig = evals.find(e => e.mode === 'Analyst' && e.status === 'Submitted' && e.channel === 'voice' &&
    ['G1', 'G2', 'G3', 'G4', 'G6', 'A1', 'S1', 'G5', 'A2', 'C2'].every(c => e[c] === 'Pass'));
  const byId = Object.fromEntries(evals.map(e => [e.eval_id, e]));
  const recheck = { ...orig, eval_id: 'EV-T-1', mode: 'Recheck', original_eval_id: orig.eval_id, evaluator: 'MGR', selection: 'Random', G2: 'Fail' };
  delete recheck.status;
  const m = L.mergePush([recheck], byId, card, settings);
  assert.deepStrictEqual(m.supersede, [orig.eval_id]);
  assert.strictEqual(m.append[0].status, 'Correction');
  assert.strictEqual(m.append[0].escalation, 'Open');
  assert.deepStrictEqual(m.queueDone, [orig.eval_id]);
});

test('an agreeing recheck feeds calibration only, and pushes are idempotent', () => {
  const orig = evals.find(e => e.mode === 'Analyst' && e.status === 'Submitted');
  const byId = Object.fromEntries(evals.map(e => [e.eval_id, e]));
  const recheck = { ...orig, eval_id: 'EV-T-2', mode: 'Recheck', original_eval_id: orig.eval_id, evaluator: 'MGR' };
  delete recheck.status;
  const m = L.mergePush([recheck], byId, card, settings);
  assert.strictEqual(m.append[0].status, 'Submitted');
  assert.deepStrictEqual(m.supersede, []);
  byId['EV-T-2'] = m.append[0];
  assert.strictEqual(L.mergePush([recheck], byId, card, settings).append.length, 0);
});
