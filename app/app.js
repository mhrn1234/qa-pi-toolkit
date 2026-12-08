/* QA toolkit phone app. Works offline; syncs with the workbook when it can. */
(function () {
  'use strict';
  var S = QAScoring, E = QAErlang;
  var TYPES = ['compliance', 'customer', 'business', 'noncritical'];
  var CHANNELS = ['voice', 'chat', 'whatsapp', 'email'];
  var st = { scorecard: [], settings: {}, labels: [], queue: [], cfg: {}, evals: [], scenarios: [], lastSync: '', syncing: false };
  var view = document.getElementById('view');
  var titleEl = document.getElementById('title');
  var backBtn = document.getElementById('back');
  var stack = [];

  // ------------------------------------------------------------ helpers
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function t(key) {
    var l = st.labels.filter(function (x) { return x.key === key; })[0];
    if (!l) return key;
    return (st.cfg.lang === 'id' ? l.id : l.en) || l.en;
  }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function stamp() { return today() + ' ' + new Date().toTimeString().slice(0, 5); }
  function newId(prefix) { return prefix + '-' + (st.cfg.deviceTag || 'P') + '-' + Date.now().toString(36).toUpperCase(); }
  function toast(msg) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { el.hidden = true; }, 3500);
  }
  function num(v, d) { return v === null || v === undefined || !isFinite(v) ? '-' : (Math.round(v * Math.pow(10, d || 0)) / Math.pow(10, d || 0)); }
  function pct(v) { return v === null || v === undefined || !isFinite(v) ? '-' : (Math.round(v * 1000) / 10) + '%'; }
  function setting(k, fallback) {
    var v = st.settings[k];
    return v === '' || v === undefined || v === null || isNaN(Number(v)) ? fallback : Number(v);
  }
  function items() {
    return st.scorecard.map(function (r) {
      return {
        id: r.code, type: r.type, weight: Number(r.weight) || 0, group: r.group || '',
        channels: String(r.channels || '').split(',').map(function (x) { return x.trim(); }).filter(String),
        name: st.cfg.lang === 'id' ? (r.name_id || r.name_en) : r.name_en,
        anchors: [r.anchor_fail_or_0, r.anchor_1, r.anchor_pass_or_2]
      };
    });
  }
  function scoreOf(rec) {
    return S.scoreEvaluation(items(), rec, { channel: rec.channel, passMin: setting('pass_min', 85), coachingMin: setting('coaching_min', 70) });
  }
  function resultClass(r) { return (r || '').split(' ')[0]; }
  function resultLabel(r) {
    return { 'Pass': t('result_pass'), 'Needs coaching': t('result_coaching'), 'Below standard': t('result_below'), 'Critical error': t('result_critical') }[r] || r || '';
  }

  // ------------------------------------------------------------ storage
  function persist() {
    return Promise.all([
      QADB.set('scorecard', st.scorecard), QADB.set('settings', st.settings), QADB.set('labels', st.labels),
      QADB.set('queue', st.queue), QADB.set('cfg', st.cfg), QADB.set('lastSync', st.lastSync)
    ]);
  }
  function load() {
    return Promise.all(['scorecard', 'settings', 'labels', 'queue', 'cfg', 'lastSync'].map(QADB.get))
      .then(function (v) {
        st.scorecard = v[0] && v[0].length ? v[0] : QA_DEFAULTS.scorecard;
        st.settings = v[1] && Object.keys(v[1]).length ? v[1] : QA_DEFAULTS.settings;
        st.labels = v[2] && v[2].length ? v[2] : QA_DEFAULTS.labels;
        st.queue = v[3] || [];
        st.cfg = v[4] || {};
        st.lastSync = v[5] || '';
        if (!st.cfg.deviceTag) st.cfg.deviceTag = Math.random().toString(36).slice(2, 6).toUpperCase();
        if (!st.cfg.evaluator) st.cfg.evaluator = st.settings.manager_code || 'MGR';
        return Promise.all([QADB.all('evals'), QADB.all('scenarios')]);
      })
      .then(function (v) { st.evals = v[0] || []; st.scenarios = v[1] || []; });
  }
  function pending() {
    return st.evals.filter(function (e) { return !e._synced; }).length + st.scenarios.filter(function (s) { return !s._synced; }).length;
  }
  function updateSyncBadge() {
    var n = pending();
    var dot = document.getElementById('syncDot');
    dot.className = st.syncing ? 'busy' : (n ? 'pending' : '');
    document.getElementById('syncText').textContent = st.syncing ? '...' : (n ? n + ' ' + t('unsynced').toLowerCase() : t('sync'));
  }

  // --------------------------------------------------------------- sync
  function strip(o) {
    var out = {};
    Object.keys(o).forEach(function (k) { if (k.charAt(0) !== '_') out[k] = o[k]; });
    return out;
  }
  function sync(quiet) {
    if (st.syncing) return Promise.resolve();
    if (!st.cfg.url || !st.cfg.token) {
      if (!quiet) toast('Add the sync address and token in Settings first.');
      return Promise.resolve();
    }
    if (!navigator.onLine) { if (!quiet) toast('Offline. Saved on this phone; it will sync later.'); return Promise.resolve(); }
    st.syncing = true;
    updateSyncBadge();
    var evs = st.evals.filter(function (e) { return !e._synced; });
    var scs = st.scenarios.filter(function (s) { return !s._synced; });
    var body = { token: st.cfg.token, device: 'phone-' + st.cfg.deviceTag, push: { evaluations: evs.map(strip), scenarios: scs.map(strip) } };
    return fetch(st.cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.error || 'sync failed');
        var skipped = res.skipped || [];
        evs.forEach(function (e) {
          var ack = res.acks && res.acks[e.eval_id];
          if (ack || skipped.indexOf(e.eval_id) !== -1) {
            e._synced = true;
            if (ack) { e._status = ack.status; e._official = ack.official; e._escalation = ack.escalation; }
          }
        });
        scs.forEach(function (s) { s._synced = true; });
        if (res.scorecard && res.scorecard.length) st.scorecard = res.scorecard;
        if (res.settings) st.settings = res.settings;
        if (res.labels && res.labels.length) st.labels = res.labels;
        var done = {};
        st.evals.forEach(function (e) { if (e.mode === 'Recheck') done[e.original_eval_id] = true; });
        st.queue = (res.queue || []).filter(function (q) { return !done[q.eval_id]; });
        st.lastSync = res.serverTime || stamp();
        st.calibrationStatus = res.calibrationStatus || '';
        return Promise.all([QADB.putMany('evals', evs), QADB.putMany('scenarios', scs), persist()]);
      })
      .then(function () { if (!quiet) toast('Synced'); })
      .catch(function (err) { if (!quiet) toast('Sync did not finish: ' + err.message + '. Your data is safe on this phone.'); })
      .then(function () { st.syncing = false; updateSyncBadge(); rerender(); });
  }

  // ------------------------------------------------------------ routing
  var current = null;
  function go(name, arg, replace) {
    if (current && !replace) stack.push(current);
    current = { name: name, arg: arg };
    render();
    window.scrollTo(0, 0);
  }
  function back() {
    current = stack.pop() || { name: 'home' };
    render();
  }
  function rerender() { if (current && (current.name === 'home' || current.name === 'recheckList')) render(); }
  function render() {
    backBtn.hidden = current.name === 'home';
    updateSyncBadge();
    var fn = { home: home, settings: settingsView, score: scoreView, recheckList: recheckList, compare: compareView, capacity: capacityView }[current.name];
    fn(current.arg);
  }
  backBtn.onclick = back;
  document.getElementById('syncBtn').onclick = function () { sync(false); };

  // --------------------------------------------------------------- home
  function home() {
    titleEl.textContent = t('app_title');
    var recent = st.evals.slice().sort(function (a, b) { return (b.created_at || '').localeCompare(a.created_at || ''); }).slice(0, 8);
    view.innerHTML =
      '<div class="tiles">' +
      '<button class="tile" id="goScore"><span>' + esc(t('home_score')) + '<small>Score a call or chat</small></span></button>' +
      '<button class="tile" id="goRecheck"><span>' + esc(t('home_recheck')) + '<small>Blind recheck of analyst scores</small></span>' +
      (st.queue.length ? '<span class="count">' + st.queue.length + '</span>' : '') + '</button>' +
      '<button class="tile" id="goCap"><span>' + esc(t('home_capacity')) + '<small>Agents needed, Erlang C</small></span></button>' +
      '</div>' +
      '<h2>Recent</h2><div class="card list">' +
      (recent.length ? recent.map(function (e) {
        var r = scoreOf(e);
        return '<div class="row"><div><b>' + esc(e.interaction_ref || e.eval_id) + '</b><div class="meta">' + esc(e.mode) + ' &middot; ' +
          esc(e.channel) + ' &middot; ' + esc(e.date) + (e._synced ? '' : ' &middot; not synced') +
          (e._escalation === 'Open' || e._flag ? ' &middot; <b style="color:#B3261E">escalate</b>' : '') + '</div></div>' +
          '<span class="verdict ' + resultClass(r.result) + '">' + esc(r.score === null ? '' : r.score) + '</span></div>';
      }).join('') : '<div class="empty">Nothing scored yet.</div>') + '</div>' +
      '<div class="meta" style="text-align:center;margin-top:12px">' +
      (st.lastSync ? 'Last sync ' + esc(st.lastSync) : 'Not synced yet') +
      (st.calibrationStatus ? '<br>Calibration: ' + esc(st.calibrationStatus) : '') + '</div>' +
      '<button class="secondary" id="goSettings">Settings</button>';
    document.getElementById('goScore').onclick = function () { go('score', { mode: 'Own' }); };
    document.getElementById('goRecheck').onclick = function () { go('recheckList'); };
    document.getElementById('goCap').onclick = function () { go('capacity'); };
    document.getElementById('goSettings').onclick = function () { go('settings'); };
  }

  // ----------------------------------------------------------- settings
  function settingsView() {
    titleEl.textContent = 'Settings';
    var c = st.cfg;
    view.innerHTML =
      '<div class="card">' +
      '<label>Sync address (web app URL from the workbook)</label><input id="url" inputmode="url" value="' + esc(c.url || '') + '">' +
      '<label>Sync token</label><input id="token" type="password" value="' + esc(c.token || '') + '">' +
      '<label>Your evaluator code</label><input id="evaluator" value="' + esc(c.evaluator || '') + '">' +
      '<label>Language</label><div class="seg" id="lang"><button data-v="en">English</button><button data-v="id">Indonesia</button></div>' +
      '<button class="primary" id="save">Save and sync</button></div>' +
      '<div class="meta">Device tag ' + esc(c.deviceTag) + '. Data stays on this phone and in your workbook. Never type customer names, account, card, ID or phone numbers.</div>';
    var lang = c.lang || 'en';
    var segs = view.querySelectorAll('#lang button');
    function paint() { segs.forEach(function (b) { b.className = b.dataset.v === lang ? 'on' : ''; }); }
    segs.forEach(function (b) { b.onclick = function () { lang = b.dataset.v; paint(); }; });
    paint();
    document.getElementById('save').onclick = function () {
      c.url = document.getElementById('url').value.trim();
      c.token = document.getElementById('token').value.trim();
      c.evaluator = document.getElementById('evaluator').value.trim() || 'MGR';
      c.lang = lang;
      persist().then(function () { back(); return sync(false); });
    };
  }

  // --------------------------------------------------------------- score
  function scoreView(arg) {
    var recheckOf = arg.recheckOf || null;
    titleEl.textContent = recheckOf ? t('home_recheck') + ' ' + recheckOf.eval_id : t('home_score');
    var form = arg.form || {
      channel: recheckOf ? recheckOf.channel : (st.cfg.lastChannel || 'voice'),
      interaction_ref: recheckOf ? recheckOf.interaction_ref : '', agent_code: recheckOf ? recheckOf.agent_code : '',
      team: recheckOf ? recheckOf.team : '', comment: '', answers: {}
    };
    arg.form = form;
    var all = items();

    function header() {
      if (recheckOf) {
        return '<div class="card"><b>' + esc(recheckOf.interaction_ref) + '</b><div class="meta">Analyst ' + esc(recheckOf.evaluator) +
          ' &middot; ' + esc(recheckOf.channel) + ' &middot; agent ' + esc(recheckOf.agent_code) + ' &middot; ' + esc(recheckOf.date) +
          '</div><div class="meta">Score it yourself first. The analyst scores appear after you save.</div></div>';
      }
      return '<div class="card"><label>' + esc(t('channel')) + '</label><div class="seg" id="channel">' +
        CHANNELS.map(function (c) { return '<button data-v="' + c + '">' + c + '</button>'; }).join('') + '</div>' +
        '<label>' + esc(t('interaction_ref')) + '</label><input id="ref" autocomplete="off" value="' + esc(form.interaction_ref) + '">' +
        '<div class="grid2"><div><label>' + esc(t('agent_code')) + '</label><input id="agent" autocomplete="off" value="' + esc(form.agent_code) + '"></div>' +
        '<div><label>' + esc(t('team')) + '</label><input id="team" autocomplete="off" value="' + esc(form.team) + '"></div></div></div>';
    }

    function itemCard(it) {
      var crit = it.type !== 'noncritical';
      var opts = crit ? [['Pass', t('pass'), 'pass'], ['Fail', t('fail'), 'fail'], ['N/A', t('na'), '']]
        : [[0, '0', ''], [1, '1', ''], [2, '2', ''], ['N/A', t('na'), '']];
      var a = form.answers[it.id];
      var anchors = crit
        ? '<div><b>' + esc(t('fail')) + ':</b> ' + esc(it.anchors[0]) + '</div>' + (it.anchors[1] ? '<div>' + esc(it.anchors[1]) + '</div>' : '') +
          '<div><b>' + esc(t('pass')) + ':</b> ' + esc(it.anchors[2]) + '</div>'
        : '<div><b>0:</b> ' + esc(it.anchors[0]) + '</div><div><b>1:</b> ' + esc(it.anchors[1]) + '</div><div><b>2:</b> ' + esc(it.anchors[2]) + '</div>';
      return '<div class="card' + (a === 'Fail' ? ' fail' : '') + '" data-item="' + it.id + '">' +
        '<div class="item-head"><b>' + esc(it.name) + '</b><span class="code">' + it.id + '</span></div>' +
        '<button class="link" data-anchor="' + it.id + '">Anchors</button><div class="anchors" id="an-' + it.id + '">' + anchors + '</div>' +
        '<div class="seg">' + opts.map(function (o) {
          return '<button data-item="' + it.id + '" data-v="' + o[0] + '" class="' + (a === o[0] ? 'on ' + o[2] : '') + '">' + esc(o[1]) + '</button>';
        }).join('') + '</div></div>';
    }

    function body() {
      var applicable = all.filter(function (it) { return S.applies(it, form.channel); });
      var html = header();
      TYPES.forEach(function (type) {
        var group = applicable.filter(function (it) { return it.type === type; });
        if (!group.length) return;
        html += '<h2>' + esc(t('type_' + type)) + (type !== 'noncritical' ? '<button class="link quick" data-allpass="' + type + '">Rest Pass</button>' : '') + '</h2>';
        html += group.map(itemCard).join('');
      });
      html += '<label>' + esc(t('comment')) + '</label><textarea id="comment">' + esc(form.comment) + '</textarea><div id="pii"></div>' +
        '<button class="primary" id="saveEval">' + esc(t('save')) + '</button>';
      return html;
    }

    function footer() {
      var rec = record();
      var r = scoreOf(rec);
      var badges = ['compliance', 'customer', 'business'].map(function (ty) {
        var v = r.types[ty];
        return '<span class="badge ' + (v === 'Fail' ? 'fail' : v === 'Pass' ? 'pass' : '') + '">' + esc(t('type_' + ty).split(' ')[0]) + ' ' + esc(v) + '</span>';
      }).join('');
      var left = r.missing.length;
      return '<div class="score">' + (r.score === null ? '-' : r.score) + '</div><div class="badges">' + badges +
        (left ? '<span class="badge">' + left + ' left</span>' : '') + '</div>' +
        '<span class="verdict ' + resultClass(r.result) + '">' + esc(resultLabel(r.result) || '') + '</span>';
    }

    function record() {
      var rec = {
        channel: form.channel, interaction_ref: form.interaction_ref, agent_code: form.agent_code, team: form.team
      };
      all.forEach(function (it) {
        rec[it.id] = S.applies(it, form.channel) ? (form.answers[it.id] === undefined ? '' : form.answers[it.id]) : 'N/A';
      });
      return rec;
    }

    function paint() {
      view.innerHTML = body() + '<div class="result" id="footer"></div>';
      document.getElementById('footer').innerHTML = footer();
      wire();
    }

    function refreshFooter() {
      document.getElementById('footer').innerHTML = footer();
      var w = S.piiWarnings(form.comment);
      document.getElementById('pii').innerHTML = w.length ? '<div class="warn">' + esc(t('pii_warning')) + ' (' + esc(w.join(', ')) + ')</div>' : '';
      document.getElementById('saveEval').disabled = !canSave();
    }

    function canSave() {
      var r = scoreOf(record());
      return r.complete && (recheckOf || form.interaction_ref.trim()) && !S.piiWarnings(form.comment).length;
    }

    function wire() {
      var ch = document.getElementById('channel');
      if (ch) {
        ch.querySelectorAll('button').forEach(function (b) {
          b.className = b.dataset.v === form.channel ? 'on' : '';
          b.onclick = function () { form.channel = b.dataset.v; st.cfg.lastChannel = form.channel; persist(); paint(); };
        });
        ['ref', 'agent', 'team'].forEach(function (id) {
          var key = { ref: 'interaction_ref', agent: 'agent_code', team: 'team' }[id];
          document.getElementById(id).oninput = function (e) { form[key] = e.target.value; refreshFooter(); };
        });
      }
      view.querySelectorAll('.seg button[data-item]').forEach(function (b) {
        b.onclick = function () {
          var v = b.dataset.v;
          form.answers[b.dataset.item] = /^\d$/.test(v) ? Number(v) : v;
          var card = view.querySelector('.card[data-item="' + b.dataset.item + '"]');
          card.querySelectorAll('button[data-v]').forEach(function (x) {
            var on = x.dataset.v === v;
            x.className = on ? 'on ' + (v === 'Pass' ? 'pass' : v === 'Fail' ? 'fail' : '') : '';
          });
          card.className = 'card' + (v === 'Fail' ? ' fail' : '');
          refreshFooter();
        };
      });
      view.querySelectorAll('[data-anchor]').forEach(function (b) {
        b.onclick = function () { document.getElementById('an-' + b.dataset.anchor).classList.toggle('open'); };
      });
      view.querySelectorAll('[data-allpass]').forEach(function (b) {
        b.onclick = function () {
          all.forEach(function (it) {
            if (it.type === b.dataset.allpass && S.applies(it, form.channel) && form.answers[it.id] === undefined) form.answers[it.id] = 'Pass';
          });
          var y = window.scrollY; paint(); window.scrollTo(0, y);
        };
      });
      document.getElementById('comment').oninput = function (e) { form.comment = e.target.value; refreshFooter(); };
      document.getElementById('saveEval').onclick = save;
      refreshFooter();
    }

    function save() {
      if (!canSave()) return;
      var rec = record();
      rec.eval_id = newId('EV');
      rec.date = today();
      rec.scorecard_version = st.scorecard[0] && st.scorecard[0].version;
      rec.evaluator = st.cfg.evaluator;
      rec.mode = recheckOf ? 'Recheck' : 'Own';
      rec.comment = form.comment.trim();
      rec.created_at = stamp();
      rec.created_by = st.cfg.evaluator;
      if (recheckOf) {
        rec.original_eval_id = recheckOf.eval_id;
        rec.selection = recheckOf.queue_selection || recheckOf.selection || 'Random';
        rec.interaction_ref = recheckOf.interaction_ref;
        rec.agent_code = recheckOf.agent_code;
        rec.team = recheckOf.team;
        var missed = S.missedCritical(scoreOf(recheckOf), scoreOf(rec));
        if (missed) rec._flag = true;
      }
      rec._synced = false;
      st.evals.push(rec);
      if (recheckOf) st.queue = st.queue.filter(function (q) { return q.eval_id !== recheckOf.eval_id; });
      QADB.put('evals', rec).then(persist).then(function () {
        if (recheckOf) go('compare', { rec: rec, analyst: recheckOf }, true);
        else { toast('Saved'); back(); }
        sync(true);
      });
    }

    paint();
  }

  // ------------------------------------------------------------- recheck
  function recheckList() {
    titleEl.textContent = t('home_recheck');
    view.innerHTML = '<div class="card list">' + (st.queue.length ? st.queue.map(function (q, i) {
      return '<div class="row"><div><b>' + esc(q.interaction_ref) + '</b><div class="meta">' + esc(q.eval_id) + ' &middot; analyst ' +
        esc(q.evaluator) + ' &middot; ' + esc(q.channel) + ' &middot; ' + esc(q.date) + (q.queue_selection === 'Targeted' ? ' &middot; targeted' : '') +
        '</div></div><button class="secondary" style="width:auto;margin:0;padding:0 16px" data-i="' + i + '">Start</button></div>';
    }).join('') : '<div class="empty">No rechecks waiting. The workbook draws a random set every Monday; sync to fetch them.</div>') + '</div>';
    view.querySelectorAll('[data-i]').forEach(function (b) {
      b.onclick = function () { go('score', { recheckOf: st.queue[Number(b.dataset.i)] }); };
    });
  }

  function compareView(arg) {
    var rec = arg.rec, a = arg.analyst;
    var ra = scoreOf(a), rr = scoreOf(rec);
    titleEl.textContent = t('home_recheck') + ' ' + a.eval_id;
    var missed = S.missedCritical(ra, rr);
    var rows = '';
    ['compliance', 'customer', 'business'].forEach(function (ty) {
      var d = ra.types[ty] !== rr.types[ty];
      rows += '<tr><td>' + esc(t('type_' + ty)) + '</td><td>' + esc(ra.types[ty]) + '</td><td class="' + (d ? 'diff' : '') + '">' + esc(rr.types[ty]) + (d ? ' !' : '') + '</td></tr>';
    });
    items().forEach(function (it) {
      if (!S.applies(it, rec.channel)) return;
      var x = a[it.id], y = rec[it.id];
      var d = String(x) !== String(y);
      rows += '<tr><td><b>' + it.id + '</b> <span class="meta">' + esc(it.name) + '</span></td><td>' + esc(x) + '</td><td class="' + (d ? 'diff' : '') + '">' + esc(y) + (d ? ' !' : '') + '</td></tr>';
    });
    rows += '<tr><th>' + esc(t('score')) + '</th><th>' + num(ra.score, 1) + '</th><th>' + num(rr.score, 1) + '</th></tr>';
    rows += '<tr><th>Result</th><th>' + esc(resultLabel(ra.result)) + '</th><th>' + esc(resultLabel(rr.result)) + '</th></tr>';
    view.innerHTML = (missed ? '<div class="alert">' + esc(t('missed_critical')) + '</div>' : '') +
      '<div class="card"><table class="cmp"><tr><th></th><th>' + esc(t('analyst')) + ' ' + esc(a.evaluator) + '</th><th>' + esc(t('you')) + '</th></tr>' + rows + '</table></div>' +
      '<div class="meta">' + (missed ? 'Your recheck becomes the official result and the analyst row is superseded when it syncs.' :
        'Differences go to calibration only. The analyst result stays official.') + '</div>' +
      (missed ? '<button class="primary" id="esc">Escalate</button>' : '') +
      '<button class="secondary" id="done">Done</button>';
    if (missed) {
      document.getElementById('esc').onclick = function () {
        var text = 'Missed critical error on recheck. Evaluation ' + a.eval_id + ', interaction ' + a.interaction_ref +
          ', agent ' + a.agent_code + ', analyst ' + a.evaluator + '. Please review today.';
        if (navigator.share) navigator.share({ title: 'QA escalation', text: text }).catch(function () {});
        else location.href = 'mailto:?subject=' + encodeURIComponent('QA escalation') + '&body=' + encodeURIComponent(text);
      };
    }
    document.getElementById('done').onclick = function () { stack = []; current = { name: 'home' }; render(); };
  }

  // ------------------------------------------------------------ capacity
  function capacityView(arg) {
    titleEl.textContent = t('home_capacity');
    var f = (arg && arg.form) || {
      kind: 'voice', contacts: 100, intervalMin: setting('interval_min', 30), ahtSec: 180,
      slTarget: setting('sl_target', 0.8) * 100, slSec: setting('sl_seconds', 20), shrinkage: setting('shrinkage', 0.3) * 100,
      occupancyCap: setting('occupancy_cap', 0.85) * 100, periodHours: 1, digitalAht: 600, concurrency: setting('chat_concurrency', 2), name: ''
    };
    current.arg = { form: f };
    function field(id, label, mode) {
      return '<div><label>' + esc(label) + '</label><input id="' + id + '" type="number" inputmode="' + (mode || 'decimal') + '" value="' + esc(f[id]) + '"></div>';
    }
    function calc() {
      if (f.kind === 'voice') {
        return E.voice({ contacts: +f.contacts, intervalMin: +f.intervalMin, ahtSec: +f.ahtSec, slTarget: f.slTarget / 100, slSec: +f.slSec,
          shrinkage: f.shrinkage / 100, occupancyCap: f.occupancyCap / 100 });
      }
      return E.digital({ contacts: +f.contacts, periodHours: +f.periodHours, ahtSec: +f.digitalAht, concurrency: +f.concurrency,
        shrinkage: f.shrinkage / 100, occupancyCap: f.occupancyCap / 100 });
    }
    function results() {
      var valid = +f.contacts > 0 && (f.kind === 'voice' ? +f.ahtSec > 0 && +f.intervalMin > 0 : +f.digitalAht > 0 && +f.periodHours > 0 && +f.concurrency > 0);
      if (!valid) return '<div class="empty">Fill in the numbers above.</div>';
      var r = calc();
      if (f.kind === 'voice') {
        return '<div class="kpis"><div class="kpi big"><b>' + r.scheduled + '</b><span>' + esc(t('agents_schedule')) + ' (after ' + f.shrinkage + '% shrinkage)</span></div>' +
          '<div class="kpi"><b>' + r.agentsAfterOccupancyCap + '</b><span>' + esc(t('agents_needed')) + '</span></div>' +
          '<div class="kpi"><b>' + pct(r.serviceLevel) + '</b><span>' + esc(t('service_level')) + ' in ' + f.slSec + ' s</span></div>' +
          '<div class="kpi"><b>' + num(r.asaSec, 1) + ' s</b><span>' + esc(t('asa')) + '</span></div>' +
          '<div class="kpi"><b>' + pct(r.occupancy) + '</b><span>' + esc(t('occupancy')) + '</span></div></div>' +
          '<div class="meta">Traffic ' + num(r.traffic, 2) + ' Erlangs. Probability a contact waits ' + pct(r.probWait) + '.</div>' +
          (r.occupancyWarning ? '<div class="warn">' + esc(t('occupancy_warning')) + ': Erlang C alone gives ' + r.agents + ' agents at ' +
            pct(r.traffic / r.agents) + '. Staffed to the cap instead.</div>' : '');
      }
      return '<div class="kpis"><div class="kpi big"><b>' + r.scheduled + '</b><span>' + esc(t('agents_schedule')) + ' (after ' + f.shrinkage + '% shrinkage)</span></div>' +
        '<div class="kpi"><b>' + r.agents + '</b><span>' + esc(t('agents_needed')) + '</span></div>' +
        '<div class="kpi"><b>' + num(r.workloadHours, 1) + '</b><span>Workload hours</span></div></div>' +
        '<div class="meta">Assumes agents = workload / (hours x concurrency x occupancy cap). Confirm with WFM.</div>';
    }
    function paint() {
      view.innerHTML = '<div class="seg" id="kind"><button data-v="voice">Voice</button><button data-v="digital">Chat, WhatsApp, email</button></div>' +
        '<div class="card"><div class="grid2">' +
        (f.kind === 'voice'
          ? field('contacts', 'Contacts in interval', 'numeric') + field('intervalMin', 'Interval (minutes)', 'numeric') + field('ahtSec', 'Handling time (s)', 'numeric') +
            field('slTarget', 'Service level target %') + field('slSec', 'Answered within (s)', 'numeric') + field('shrinkage', 'Shrinkage %') + field('occupancyCap', 'Occupancy cap %')
          : field('contacts', 'Contacts in period', 'numeric') + field('periodHours', 'Period (hours)') + field('digitalAht', 'Handling time (s)', 'numeric') +
            field('concurrency', 'Concurrency') + field('shrinkage', 'Shrinkage %') + field('occupancyCap', 'Occupancy cap %')) +
        '</div></div><div id="res">' + results() + '</div>' +
        '<div class="card"><label>Save as scenario</label><input id="name" placeholder="for example Payday Monday 10:00" value="' + esc(f.name) + '">' +
        '<button class="secondary" id="saveSc">Save scenario</button></div>';
      view.querySelectorAll('#kind button').forEach(function (b) {
        b.className = b.dataset.v === f.kind ? 'on' : '';
        b.onclick = function () { f.kind = b.dataset.v; paint(); };
      });
      view.querySelectorAll('.card input[type=number]').forEach(function (inp) {
        inp.oninput = function () { f[inp.id] = inp.value; document.getElementById('res').innerHTML = results(); };
      });
      document.getElementById('name').oninput = function (e) { f.name = e.target.value; };
      document.getElementById('saveSc').onclick = function () {
        var r = calc();
        var sc = {
          scenario_id: newId('SC'), saved_at: stamp(), name: f.name || 'Scenario', channel: f.kind,
          contacts: +f.contacts, period_min: f.kind === 'voice' ? +f.intervalMin : +f.periodHours * 60,
          aht_sec: f.kind === 'voice' ? +f.ahtSec : +f.digitalAht, sl_target: f.kind === 'voice' ? f.slTarget / 100 : '',
          sl_seconds: f.kind === 'voice' ? +f.slSec : '', shrinkage: f.shrinkage / 100, occupancy_cap: f.occupancyCap / 100,
          concurrency: f.kind === 'voice' ? '' : +f.concurrency,
          agents_needed: f.kind === 'voice' ? r.agentsAfterOccupancyCap : r.agents, agents_to_schedule: r.scheduled,
          service_level: f.kind === 'voice' ? Math.round(r.serviceLevel * 1000) / 1000 : '', asa_sec: f.kind === 'voice' ? Math.round(r.asaSec * 10) / 10 : '',
          occupancy: f.kind === 'voice' ? Math.round(r.occupancy * 1000) / 1000 : '', workload_hours: f.kind === 'voice' ? '' : r.workloadHours,
          created_by: st.cfg.evaluator, _synced: false
        };
        st.scenarios.push(sc);
        QADB.put('scenarios', sc).then(function () { toast('Scenario saved'); sync(true); updateSyncBadge(); });
      };
    }
    paint();
  }

  // --------------------------------------------------------------- start
  load().then(persist).then(function () {
    current = { name: 'home' };
    render();
    sync(true);
  });
  window.addEventListener('online', function () { sync(true); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
  window.QAApp = { state: st, sync: sync };
})();
