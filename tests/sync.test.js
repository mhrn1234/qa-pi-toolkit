const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const path = require('path');
execFileSync('node', [path.join(__dirname, '../scripts/build_apps_script.js')]);
const { load } = require('./gas-mock.js');
const fixture = require('./fixtures/workbook.json');

function fresh() {
  const env = load(JSON.parse(JSON.stringify(fixture)));
  env.props.SYNC_TOKEN = 'secret';
  return env;
}
const post = (env, body) => JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify(body) } }).text);

test('sync refuses a wrong token', () => {
  const env = fresh();
  assert.strictEqual(post(env, { token: 'nope' }).error, 'unauthorised');
});

test('sync round trip: pull, push an own score and a recheck, then pull again', () => {
  const env = fresh();
  env.ctx.drawRecheckQueue();
  const first = post(env, { token: 'secret', device: 'test-phone', push: {} });
  assert.ok(first.ok);
  assert.strictEqual(first.scorecard.length, 17);
  assert.strictEqual(first.settings.pass_min, 85);
  assert.ok(first.queue.length > 0, 'queue has items');
  const q = first.queue.find(x => ['G1', 'G2', 'G3', 'G4'].every(c => x[c] === 'Pass'));
  assert.ok(q, 'a queue item with no compliance fail');

  const own = { eval_id: 'EV-P-1', date: '2026-12-08', channel: 'voice', interaction_ref: 'T-1', agent_code: 'A001', team: 'T1',
    evaluator: 'MGR', mode: 'Own', G1: 'Pass', G2: 'Pass', G3: 'Pass', G4: 'Pass', G6: 'Pass', A1: 'Pass', S1: 'Pass',
    G5: 'Pass', A2: 'Pass', C2: 'Pass', S2: 2, C1: 2, P1: 2, P2: 'N/A', P3: 2, E1: 2, E2: 2, comment: 'call me on 0812 3456 7890' };
  const recheck = { eval_id: 'EV-P-2', date: '2026-12-08', evaluator: 'MGR', mode: 'Recheck', original_eval_id: q.eval_id,
    selection: 'Random', G1: 'Pass', G2: 'Fail', G3: 'Pass', G4: 'Pass', G6: 'Pass', A1: 'Pass', S1: 'Pass',
    G5: 'Pass', A2: 'Pass', C2: 'Pass', S2: 1, C1: 1, P1: 1, P2: 'N/A', P3: 1, E1: 1, E2: 1 };
  const r = post(env, { token: 'secret', device: 'test-phone', push: { evaluations: [own, recheck],
    scenarios: [{ scenario_id: 'SC-1', name: 'Payday', channel: 'voice', contacts: 100, agents_needed: 14 }] } });
  assert.ok(r.ok, r.error);
  assert.ok(r.acks['EV-P-1'] && r.acks['EV-P-2']);

  const ev = env.sheets['Evaluations'];
  const H = ev.rows[0];
  const rowOf = id => ev.rows.find(x => x[0] === id);
  const own_ = rowOf('EV-P-1');
  assert.strictEqual(own_[H.indexOf('comment')], '[removed: possible customer details]');
  assert.strictEqual(own_[H.indexOf('status')], 'Submitted');
  assert.strictEqual(Object.prototype.toString.call(own_[H.indexOf('date')]), '[object Date]');
  // computed columns are left for the header formulas
  assert.strictEqual(own_[H.indexOf('result')] || '', '');

  // The recheck found a compliance error only if the analyst passed it
  const orig = rowOf(q.eval_id);
  const rc = rowOf('EV-P-2');
  assert.strictEqual(rc[H.indexOf('channel')], q.channel);
  assert.strictEqual(rc[H.indexOf('status')], 'Correction');
  assert.strictEqual(rc[H.indexOf('escalation')], 'Open');
  assert.strictEqual(orig[H.indexOf('status')], 'Superseded');
  assert.deepStrictEqual(r.flagged, ['EV-P-2']);
  // queue item closed, scenario saved, rows locked, calibration refreshed
  assert.ok(!r.queue.some(x => x.eval_id === q.eval_id));
  assert.ok(env.sheets['Capacity scenarios'].rows.some(x => x[0] === 'SC-1'));
  assert.strictEqual(ev.protections.length, 2);
  assert.notStrictEqual(env.sheets['Calibration'].get(5, 2), 'Not computed yet');
  assert.ok(String(r.calibrationStatus).length > 0);

  // pushing the same records again changes nothing
  const before = ev.getLastRow();
  const again = post(env, { token: 'secret', push: { evaluations: [own, recheck] } });
  assert.deepStrictEqual(again.skipped.sort(), ['EV-P-1', 'EV-P-2']);
  assert.strictEqual(ev.getLastRow(), before);
});

test('ticking submitted locks the row and unticking is refused', () => {
  const env = fresh();
  const ev = env.sheets['Evaluations'];
  const H = ev.rows[0];
  const r = ev.getLastRow() + 1;
  ev.set(r, H.indexOf('date') + 1, '2026-12-08');
  ev.set(r, H.indexOf('evaluator') + 1, 'E02');
  ev.set(r, H.indexOf('submitted') + 1, true);
  env.ctx.onEditInstalled({ range: ev.getRange(r, H.indexOf('submitted') + 1) });
  assert.ok(String(ev.get(r, 1)).startsWith('EV-'));
  assert.strictEqual(ev.get(r, H.indexOf('status') + 1), 'Submitted');
  assert.strictEqual(ev.get(r, H.indexOf('submitted_by') + 1), 'E02');
  assert.strictEqual(ev.protections.length, 1);
  ev.set(r, H.indexOf('submitted') + 1, false);
  env.ctx.onEditInstalled({ range: ev.getRange(r, H.indexOf('submitted') + 1) });
  assert.strictEqual(ev.get(r, H.indexOf('submitted') + 1), true);
});

test('calibration tab shows the planted patterns', () => {
  const env = fresh();
  const res = env.ctx.refreshCalibration();
  assert.strictEqual(res.items[0].code, 'C1');
  const text = env.sheets['Calibration'].rows.map(r => r.join(' ')).join('\n');
  assert.ok(text.includes('Items ranked by disagreement'));
  assert.ok(text.includes('E06'));
});
