const test = require('node:test');
const assert = require('node:assert');
const S = require('../shared/scoring.js');
const E = require('../shared/erlang.js');
const C = require('../shared/calibration.js');

const items = [
  { id: 'G1', type: 'compliance', channels: [] },
  { id: 'G3', type: 'compliance', channels: [] },
  { id: 'A1', type: 'customer', channels: [] },
  { id: 'A2', type: 'business', channels: [] },
  { id: 'S2', type: 'noncritical', weight: 20 },
  { id: 'C1', type: 'noncritical', weight: 15 },
  { id: 'P1', type: 'noncritical', weight: 20, group: 'process', channels: ['voice'] },
  { id: 'P2', type: 'noncritical', weight: 20, group: 'process', channels: ['chat'] },
  { id: 'P3', type: 'noncritical', weight: 20, group: 'process', channels: ['voice', 'chat'] },
  { id: 'E1', type: 'noncritical', weight: 20 },
  { id: 'E2', type: 'noncritical', weight: 25 }
];
const perfect = { G1: 'Pass', G3: 'Pass', A1: 'Pass', A2: 'Pass', S2: 2, C1: 2, P1: 2, P2: 2, P3: 2, E1: 2, E2: 2 };

test('perfect score passes', () => {
  const r = S.scoreEvaluation(items, perfect, { channel: 'voice' });
  assert.strictEqual(r.score, 100);
  assert.strictEqual(r.result, 'Pass');
  assert.strictEqual(r.complete, true);
});

test('perfect score with one failed critical item is a critical error', () => {
  const r = S.scoreEvaluation(items, { ...perfect, G1: 'Fail' }, { channel: 'voice' });
  assert.strictEqual(r.score, 100);
  assert.strictEqual(r.result, 'Critical error');
  assert.strictEqual(r.types.compliance, 'Fail');
  assert.strictEqual(r.types.customer, 'Pass');
});

test('N/A shrinks the denominator instead of counting as full marks', () => {
  // S2=0 alone over its weight would be 0; with E2 N/A the rest stay at full
  const a = { ...perfect, S2: 0, E2: 'N/A' };
  const r = S.scoreEvaluation(items, a, { channel: 'voice' });
  // weights in play: S2 20, C1 15, process 20, E1 20 = 75; earned 55
  assert.strictEqual(r.score, Math.round(1000 * 55 / 75) / 10);
});

test('process items are averaged and carry the group weight once', () => {
  const r = S.scoreEvaluation(items, { ...perfect, P1: 0, P3: 2 }, { channel: 'voice' });
  // process mean 1 of 2 -> 10 of 20; total 90 of 100
  assert.strictEqual(r.score, 90);
  assert.strictEqual(r.result, 'Pass');
});

test('items for another channel are N/A', () => {
  const r = S.scoreEvaluation(items, { ...perfect, P1: 0 }, { channel: 'chat' });
  assert.strictEqual(r.score, 100);
});

test('critical type N/A when none of its items apply', () => {
  const r = S.scoreEvaluation(items, { ...perfect, A2: 'N/A' }, { channel: 'voice' });
  assert.strictEqual(r.types.business, 'N/A');
  assert.strictEqual(r.result, 'Pass');
});

test('thresholds give needs coaching and below standard', () => {
  const mid = S.scoreEvaluation(items, { ...perfect, S2: 1, E2: 1, E1: 1 }, { channel: 'voice', passMin: 85, coachingMin: 70 });
  assert.strictEqual(mid.score, 67.5);
  assert.strictEqual(mid.result, 'Below standard');
  const c = S.scoreEvaluation(items, { ...perfect, E2: 1, E1: 1 }, { channel: 'voice' });
  assert.strictEqual(c.score, 77.5);
  assert.strictEqual(c.result, 'Needs coaching');
});

test('missed critical error is detected', () => {
  const analyst = S.scoreEvaluation(items, perfect, { channel: 'voice' });
  const recheck = S.scoreEvaluation(items, { ...perfect, A1: 'Fail' }, { channel: 'voice' });
  assert.strictEqual(S.missedCritical(analyst, recheck), true);
  assert.strictEqual(S.missedCritical(recheck, analyst), false);
});

test('customer detail warnings', () => {
  assert.deepStrictEqual(S.piiWarnings('Agent was polite'), []);
  assert.ok(S.piiWarnings('card 4111 1111 1111 1111').includes('long digit string'));
  assert.ok(S.piiWarnings('mail budi@example.com').includes('email address'));
  assert.ok(S.piiWarnings('call 0812-3456-7890').includes('phone number'));
});

// Published example: callcentrehelper.com, Erlang C made simple
test('Erlang C matches the published worked example', () => {
  const a = 10;
  assert.ok(Math.abs(E.serviceLevel(13, a, 180, 20) - 0.796) < 0.001);
  assert.ok(Math.abs(E.serviceLevel(14, a, 180, 20) - 0.888) < 0.001);
  const r = E.voice({ contacts: 100, intervalMin: 30, ahtSec: 180, slTarget: 0.8, slSec: 20, shrinkage: 0.3, occupancyCap: 0.85 });
  assert.strictEqual(r.agents, 14);
  assert.strictEqual(r.scheduled, 20);
  assert.ok(Math.abs(r.probWait - 0.174) < 0.001);
  assert.ok(Math.abs(r.asaSec - 7.8) < 0.05);
  assert.ok(Math.abs(r.occupancy - 0.714) < 0.001);
  assert.strictEqual(r.occupancyWarning, false);
});

test('digital workload', () => {
  const r = E.digital({ contacts: 120, periodHours: 1, ahtSec: 600, concurrency: 2, shrinkage: 0.3, occupancyCap: 0.85 });
  assert.strictEqual(r.workloadHours, 20);
  assert.strictEqual(r.agents, 12); // 20 / (1 x 2 x 0.85) = 11.76
  assert.strictEqual(r.scheduled, 17); // 11.76 / 0.7 = 16.8
});

const A = [0, 1, 2, 2], B = [0, 2, 2, 1];
const pairs = A.map((x, i) => [x, B[i]]);

test('weighted kappa matches a hand-worked case', () => {
  const r = C.weightedKappa(pairs, 2);
  assert.strictEqual(r.n, 4);
  assert.ok(Math.abs(r.kappa - (1 - 0.25 / 0.4375)) < 1e-9);
});

test('perfect agreement gives kappa 1 and alpha 1', () => {
  assert.strictEqual(C.weightedKappa([[0, 0], [1, 1], [2, 2]], 2).kappa, 1);
  assert.strictEqual(C.krippendorffAlpha([[0, 0, 0], [2, 2, 2], [1, 1]]).alpha, 1);
});

test('Krippendorff alpha matches a hand-worked case', () => {
  const r = C.krippendorffAlpha(A.map((x, i) => [x, B[i]]));
  assert.strictEqual(r.n, 8);
  assert.ok(Math.abs(r.alpha - (1 - 0.5 / (88 / 56))) < 1e-9);
});

test('agreement and bias', () => {
  const g = C.agreement(pairs);
  assert.strictEqual(g.exact, 0.5);
  assert.strictEqual(g.withinOne, 1);
  assert.strictEqual(C.bias([[2, 1], [2, 1], [1, 1]]).meanDiff, 2 / 3);
});
