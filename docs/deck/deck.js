/* RideSaathi pitch deck: navigation + numbers read from the project's result files.
 *
 * Every result number on the slides is read at render time from these files (paths relative to
 * docs/deck/). A missing file or field shows "pending", never a made-up number.
 *
 *   outputs/crash_report.json        crash model vs rule baseline (held-out + stress)
 *   outputs/relay_sweep.json         dead-zone relay Monte Carlo
 *   outputs/latency_study.json       decision delay, on-phone inference, API latency
 *   outputs/real_data_check.json     crash model on real recordings
 *   app/data/nearmiss_eval.json      near-miss engine vs the 3-year blackspot rule
 *   app/data/hotspots.json           hotspot list for the synthetic city (+ scoring time)
 *   app/data/city.json               synthetic city geometry (map)
 *   docs/screenshots/*.png           app screenshots (rider app, city dashboard, inbox)
 *
 * Served over http (python -m http.server from the repo root, or export.mjs) the deck fetches the
 * live files. Opened from disk (file://) it uses data.js, the snapshot export.mjs writes.
 *
 * Keys: arrows / space / PageUp / PageDown move, Home / End, T theme, N notes, O overview, F fullscreen.
 * URL: #5 opens slide 5; ?theme=dark; ?export=1 lays every slide out for printing.
 */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var qs = new URLSearchParams(location.search);
  var EXPORT = qs.has('export');
  var html = document.documentElement;
  var isHttp = /^https?:$/.test(location.protocol);

  // ------------------------------------------------------------------ theme
  function storedTheme() { try { return localStorage.getItem('rs-deck-theme'); } catch (e) { return null; } }
  var theme = qs.get('theme') || (EXPORT ? 'light' : storedTheme()) || 'light';
  html.dataset.theme = theme;
  if (EXPORT) html.classList.add('export');

  // ------------------------------------------------------------------ file list
  var SRC = {
    crash: ['../../outputs/crash_report.json'],
    relay: ['../../outputs/relay_sweep.json'],
    latency: ['../../outputs/latency_study.json'],
    realdata: ['../../outputs/real_data_check.json'],
    nearmiss: ['../../app/data/nearmiss_eval.json', '../../outputs/nearmiss_eval.json'],
    hotspots: ['../../app/data/hotspots.json'],
    city: ['../../app/data/city.json'],
    // optional: only shown if a producer writes them
    camera: ['../../outputs/camera_bench.json', '../../outputs/camera_eval.json', '../../outputs/camera_study.json'],
    server: ['../../outputs/server_bench.json', '../../outputs/api_latency.json']
  };
  var SHOT_DIR = '../screenshots/';
  window.DECK_SOURCES = SRC;

  function short(p) { return String(p).replace(/^(\.\.\/)+/, ''); }

  // ------------------------------------------------------------------ helpers
  function el(tag, attrs, parent, text) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) { if (attrs[k] != null) e.setAttribute(k, attrs[k]); }
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  function sv(tag, attrs, parent, text) {
    var e = document.createElementNS(NS, tag);
    if (attrs) for (var k in attrs) { if (attrs[k] != null) e.setAttribute(k, attrs[k]); }
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  function num(v) { return typeof v === 'number' && isFinite(v); }
  function trimZ(s) { return String(s).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, ''); }
  // Percentages are rounded from the exact decimal value of the number (as Python formats them),
  // so 0.425 shows as 42%, the same as the engine's own report.
  function pct(v, d) { d = d == null ? 0 : d; return num(v) ? trimZ((Number(v.toFixed(d + 2)) * 100).toFixed(d)) + '%' : null; }
  function pctR(v) { return pct(v, 0); }
  function fmtN(v, d) { return num(v) ? Number(v).toLocaleString('en-IN', { maximumFractionDigits: d || 0, minimumFractionDigits: 0 }) : null; }
  function fmtMs(v) {
    if (!num(v)) return null;
    if (v < 1) return { v: trimZ(v.toFixed(2)), u: 'ms' };
    if (v < 10) return { v: trimZ(v.toFixed(1)), u: 'ms' };
    if (v < 1000) return { v: String(Math.round(v)), u: 'ms' };
    return { v: trimZ((v / 1000).toFixed(1)), u: 's' };
  }
  function pending(src, label) {
    var s = el('span', { class: 'pend', title: 'waiting for ' + (src || 'data') });
    s.textContent = label || 'pending';
    return s;
  }

  /* get(obj, "a.b|c.d[key~sub].e"): first alternative that resolves. A segment "list[key~text]"
     picks the first array item whose key contains text (case-insensitive); "[key=text]" exact. */
  function get(obj, path) {
    if (obj == null) return undefined;
    var alts = String(path).split('|');
    for (var a = 0; a < alts.length; a++) {
      var cur = obj, ok = true, segs = alts[a].trim().split('.');
      for (var i = 0; i < segs.length && ok; i++) {
        if (cur == null) { ok = false; break; }
        var m = segs[i].match(/^([^\[]*)\[(\w+)([~=])([^\]]*)\]$/);
        if (m) {
          var arr = m[1] ? cur[m[1]] : cur;
          if (!Array.isArray(arr)) { ok = false; break; }
          var key = m[2], op = m[3], val = m[4].toLowerCase();
          cur = arr.find(function (it) {
            if (!it || it[key] == null) return false;
            var s = String(it[key]).toLowerCase();
            return op === '=' ? s === val : s.indexOf(val) >= 0;
          });
        } else {
          cur = cur[segs[i]];
        }
      }
      if (ok && cur !== undefined && cur !== null) return cur;
    }
    return undefined;
  }

  // ------------------------------------------------------------------ slides, strip, nav
  var deck = document.getElementById('deck');
  var slides = Array.prototype.slice.call(document.querySelectorAll('.slide'));
  var N = slides.length;
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  slides.forEach(function (s, i) {
    s.id = s.id || 's' + (i + 1);
    var strip = el('header', { class: 'strip' });
    var tag = el('span', { class: 'tag' }, strip, s.dataset.strip || 'RideSaathi');
    if (s.dataset.strip && i > 0) tag.textContent = 'RideSaathi · ' + s.dataset.strip;
    var right = el('span', { class: 'pg' }, strip);
    right.textContent = (s.dataset.right ? s.dataset.right + '  ·  ' : '') + pad(i + 1) + ' / ' + pad(N);
    s.insertBefore(strip, s.firstChild);
  });

  var tpl = document.getElementById('tpl-journey');
  document.querySelectorAll('.journey-slot').forEach(function (slot) { slot.appendChild(tpl.content.cloneNode(true)); });

  var cur = 0;
  function show(i) {
    cur = Math.max(0, Math.min(N - 1, i));
    slides.forEach(function (s, k) { s.classList.toggle('active', k === cur); });
    if (!EXPORT) { try { history.replaceState(null, '', location.pathname + location.search + '#' + (cur + 1)); } catch (e) {} }
    var hp = document.getElementById('hud-pos');
    if (hp) hp.textContent = pad(cur + 1) + ' / ' + pad(N);
    renderNotes();
  }
  function renderNotes() {
    var panel = document.getElementById('notes-panel');
    if (!panel || panel.hidden) return;
    var n = slides[cur].querySelector('.notes');
    panel.textContent = n ? n.textContent : '';
  }
  function fit() {
    if (EXPORT || html.classList.contains('overview')) { deck.style.transform = ''; return; }
    var s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    var x = (window.innerWidth - 1920 * s) / 2, y = (window.innerHeight - 1080 * s) / 2;
    deck.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + s + ')';
  }
  function setTheme(t) {
    html.dataset.theme = t;
    try { localStorage.setItem('rs-deck-theme', t); } catch (e) {}
    renderAll(); // charts read colours from CSS variables
  }

  if (!EXPORT) {
    var start = parseInt((location.hash || '').replace('#', ''), 10);
    show(isFinite(start) ? start - 1 : 0);
    fit();
    window.addEventListener('resize', fit);
    document.addEventListener('keydown', function (e) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      var k = e.key;
      if (k === 'ArrowRight' || k === 'PageDown' || k === ' ' || k === 'Enter' || k === 'ArrowDown') { show(cur + 1); e.preventDefault(); }
      else if (k === 'ArrowLeft' || k === 'PageUp' || k === 'Backspace' || k === 'ArrowUp') { show(cur - 1); e.preventDefault(); }
      else if (k === 'Home') show(0);
      else if (k === 'End') show(N - 1);
      else if (k === 't' || k === 'T') setTheme(html.dataset.theme === 'dark' ? 'light' : 'dark');
      else if (k === 'n' || k === 'N') { var p = document.getElementById('notes-panel'); p.hidden = !p.hidden; renderNotes(); }
      else if (k === 'o' || k === 'O' || k === 'Escape') {
        if (k === 'Escape' && !html.classList.contains('overview')) return;
        html.classList.toggle('overview'); fit();
        if (html.classList.contains('overview')) slides[cur].scrollIntoView({ block: 'center' });
      }
      else if (k === 'f' || k === 'F') { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(function () {}); }
    });
    slides.forEach(function (s, i) {
      s.addEventListener('click', function (e) {
        if (html.classList.contains('overview')) { html.classList.remove('overview'); show(i); fit(); return; }
        if (e.target.closest('a')) return;
        var r = s.getBoundingClientRect();
        show(e.clientX < r.left + r.width * 0.25 ? cur - 1 : cur + 1);
      });
    });
    var tx = null;
    document.addEventListener('touchstart', function (e) { tx = e.touches[0].clientX; }, { passive: true });
    document.addEventListener('touchend', function (e) {
      if (tx == null) return;
      var dx = e.changedTouches[0].clientX - tx; tx = null;
      if (Math.abs(dx) > 40) show(cur + (dx < 0 ? 1 : -1));
    });
  } else {
    slides.forEach(function (s) { s.classList.add('active'); });
  }

  // ------------------------------------------------------------------ data loading
  var DATA = {}, ORIGIN = {}, SHOTS = [];

  function fetchJSON(paths) {
    var i = 0;
    function next() {
      if (i >= paths.length) return Promise.resolve(fromSnapshot(paths));
      var p = paths[i++];
      return fetch(p, { cache: 'no-store' }).then(function (r) {
        if (!r.ok) return next();
        return r.json().then(function (d) { return { data: d, path: p, via: 'live' }; }, next);
      }, next);
    }
    return next();
  }
  function fromSnapshot(paths) {
    var snap = window.DECK_SNAPSHOT;
    if (isHttp || !snap || !snap.files) return null; // over http, only live files count
    for (var i = 0; i < paths.length; i++) {
      if (snap.files[paths[i]] !== undefined && snap.files[paths[i]] !== null) return { data: snap.files[paths[i]], path: paths[i], via: 'snapshot' };
    }
    return null;
  }
  function listShots() {
    var fromSnap = function () { return (window.DECK_SNAPSHOT && window.DECK_SNAPSHOT.screenshots) || []; };
    if (!isHttp) return Promise.resolve(fromSnap());
    return fetch(SHOT_DIR, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) return [];
      return r.text().then(function (t) {
        var names = [], re = /href="([^"?#]+\.(?:png|jpe?g|webp))"/gi, m;
        while ((m = re.exec(t))) { var n = decodeURIComponent(m[1].split('/').pop()); if (names.indexOf(n) < 0) names.push(n); }
        return names;
      });
    }, function () { return []; });
  }

  function loadAll() {
    var keys = Object.keys(SRC);
    return Promise.all(keys.map(function (k) { return fetchJSON(SRC[k]); })).then(function (res) {
      res.forEach(function (r, i) { DATA[keys[i]] = r ? r.data : null; ORIGIN[keys[i]] = r ? r.via : null; });
      return listShots();
    }).then(function (names) { SHOTS = names || []; });
  }

  // ------------------------------------------------------------------ binding
  /* V: computed values. Each entry: {text, src} or {pending: src}. */
  var V = {};
  function put(key, text, src) { V[key] = text == null ? { pending: src } : { text: String(text), src: src }; }

  function computeValues() {
    V = {};
    // crash
    var cr = DATA.crash, crSrc = 'outputs/crash_report.json';
    var CS = crashSets();
    put('cr.recall', pct(get(CS.held, 'model.recall'), 1), crSrc);
    put('cr.fa', pct(get(CS.held, 'model.false_alarm_rate'), 1), crSrc);
    put('cr.rule', pct(get(CS.held, 'rule_baseline.recall'), 0), crSrc);
    put('cr.veryRoughFa', pct(get(CS.rough, 'model.false_alarm_rate'), 1), crSrc);
    put('cr.looseFa', pct(get(CS.loose, 'model.false_alarm_rate'), 1), crSrc);
    // real riding: "Are you okay?" checks per hour on all two-wheeler rides
    var rdTw = DATA.realdata && Array.isArray(DATA.realdata.summary)
      ? DATA.realdata.summary.filter(function (g) { return /^ALL TWO-WHEELER/i.test(g.group || ''); })[0] : null;
    put('rd.checksPerHour', rdTw && num(rdTw.voice_checks_per_hour) ? fmtN(rdTw.voice_checks_per_hour, 1) : null, 'outputs/real_data_check.json');

    // near-miss
    var nm = DATA.nearmiss, nmSrc = 'app/data/nearmiss_eval.json';
    var total = get(nm, 'zones.length') || get(nm, 'n_zones');
    var rows = get(nm, 'nearmiss') || [];
    var all = Array.isArray(rows) ? rows.find(function (r) { return num(r.recall) && r.recall >= 0.999; }) : null;
    put('nm.total', num(total) ? total : null, nmSrc);
    put('nm.daysAll', all ? all.day : null, nmSrc);
    put('nm.foundAll', all && num(total) ? Math.round(all.recall * total) : null, nmSrc);
    var by3 = get(nm, 'blackspot.by_year[year=3]');
    put('nm.bsShare3', pctR(get(by3, 'share_identified')), nmSrc);
    put('nm.bsCrashes3', num(get(by3, 'expected_serious_crashes_at_zones')) ? Math.round(by3.expected_serious_crashes_at_zones) : null, nmSrc);
    var heldDays = (get(nm, 'held_out') || []).map(function (c) {
      var r = (c.rows || []).find(function (x) { return num(x.recall) && x.recall >= 0.999; });
      return r ? r.day : null;
    });
    put('nm.heldDays', heldDays.length && heldDays.every(num) ? heldDays.slice().sort(function (a, b) { return a - b; }).join(' and ') : null, nmSrc);
    var last = Array.isArray(rows) && rows.length ? rows[rows.length - 1] : null;
    put('nm.fp28', last && num(last.hotspots) && num(last.true_hotspots) ? (last.hotspots - last.true_hotspots) + ' of ' + last.hotspots : null, nmSrc);
    var sm = get(nm, 'small_fleet');
    var smLast = sm && sm.rows && sm.rows.length ? sm.rows[sm.rows.length - 1] : null;
    put('nm.smallVeh', get(sm, 'vehicles'), nmSrc);
    put('nm.smallRecall', smLast ? pctR(smLast.recall) : null, nmSrc);

    // hotspots
    var hs = DATA.hotspots, hsSrc = 'app/data/hotspots.json';
    var ms = fmtMs(get(hs, 'summary.score_ms'));
    put('hs.scoreMs', ms ? ms.v + ' ' + ms.u : null, hsSrc);
  }

  /* crash_report.json v1: results = [held-out, stress]. v2: held-out, very rough, loose mount, smooth, rough. */
  function crashSets() {
    var cr = DATA.crash;
    return {
      held: get(cr, 'results[set~held]'),
      rough: get(cr, 'results[set~very rough]') || get(cr, 'results[set~stress]'),
      loose: get(cr, 'results[set~loose]')
    };
  }

  function applyBinds(root) {
    (root || document).querySelectorAll('[data-bind]').forEach(function (e) {
      var v = V[e.dataset.bind];
      e.textContent = '';
      if (v && v.text != null) { e.textContent = v.text; e.removeAttribute('title'); }
      else e.appendChild(pending(v && v.pending));
    });
  }

  // ------------------------------------------------------------------ CSS colours for charts
  function css(node, name) { return getComputedStyle(node).getPropertyValue(name).trim(); }

  // ------------------------------------------------------------------ slide 6: screenshots
  /* Rider app shots come from e2e/rider_app.mjs --screenshots: {light,dark}_{monitor,map,camera_alert,
     rider_check,offline_relay,dispatch,settings}.png (+ all_{light,dark}.png contact sheets, not used here).
     Dashboard shots: any name with city/dashboard or inbox. Unknown names fall back to keyword matching. */
  var PHONE_PREF = ['light_monitor', 'light_rider_check', 'dark_offline_relay', 'dark_dispatch', 'dark_monitor', 'light_camera_alert', 'light_map'];
  var CAPTION = { monitor: 'Riding', map: 'Near-miss map', camera_alert: 'Vehicle closing', rider_check: 'Are you okay?', offline_relay: 'SOS waiting for signal', dispatch: 'SOS sent · hospital', settings: 'Settings' };
  function pickShots(names) {
    var lower = names.map(function (n) { return { n: n, l: n.toLowerCase(), base: n.toLowerCase().replace(/\.(png|jpe?g|webp)$/, '') }; });
    var isCity = function (x) { return /city|dashboard|hotspot|engineer/.test(x.l); };
    var isInbox = function (x) { return /inbox|dispatcher/.test(x.l); };
    var rider = lower.filter(function (x) { return !isCity(x) && !isInbox(x) && !/^all_|deck|slide|thumb|camera-test|contact/.test(x.l); });
    var used = {};
    var phones = [];
    PHONE_PREF.forEach(function (b) {
      var f = rider.find(function (x) { return x.base === b; });
      if (f && phones.length < 4) { used[f.n] = 1; phones.push(f.n); }
    });
    function take(list, re, not) {
      var f = list.find(function (x) { return !used[x.n] && re.test(x.l) && !(not && not.test(x.l)); });
      if (f) used[f.n] = 1;
      return f ? f.n : null;
    }
    if (phones.length < 2) {
      var flows = /check|okay|sos|relay|hosp|help|nudge|camera|alert|crash|signal|queue|dispatch|map|settings/;
      [take(rider, /light|day/, flows), take(rider, /check|okay|countdown/), take(rider, /dark|night/, flows), take(rider, /sos|relay|queue|signal|dispatch/)]
        .forEach(function (x) { if (x && phones.length < 4) phones.push(x); });
      rider.forEach(function (x) { if (!used[x.n] && phones.length < 4) { used[x.n] = 1; phones.push(x.n); } });
    }
    var dark = html.dataset.theme === 'dark';
    var tone = dark ? '(dark|night)' : '(light|day)';
    var city = take(lower, new RegExp('(city|dashboard).*' + tone + '|' + tone + '.*(city|dashboard)')) || take(lower, /city|dashboard|hotspot/);
    var inbox = take(lower, new RegExp('inbox.*' + tone + '|' + tone + '.*inbox')) || take(lower, /inbox|dispatcher/);
    return { phones: phones.slice(0, 4), city: city, inbox: inbox };
  }
  function captionFor(n) {
    var l = n.toLowerCase().replace(/\.(png|jpe?g|webp)$/, '');
    var night = /dark|night/.test(l) ? 'night' : 'day';
    var key = Object.keys(CAPTION).find(function (k) { return l.indexOf(k) >= 0; });
    if (key) return CAPTION[key] + ' · ' + night;
    if (/check|okay/.test(l)) return 'Are you okay? · ' + night;
    if (/relay|queue|signal/.test(l)) return 'SOS waiting for signal · ' + night;
    if (/sos|sent|hosp|help/.test(l)) return 'SOS sent · ' + night;
    return 'Rider app · ' + night;
  }
  function renderDemo() {
    var phonesEl = document.getElementById('demo-phones'), screensEl = document.getElementById('demo-screens');
    if (!phonesEl) return;
    phonesEl.textContent = ''; screensEl.textContent = '';
    var pick = pickShots(SHOTS);
    var phones = pick.phones.length ? pick.phones : [null, null];
    phonesEl.classList.toggle('two', phones.length <= 2);
    phonesEl.classList.toggle('three', phones.length === 3);
    phones.forEach(function (n) {
      var fig = el('figure', { class: 'phone-fig' }, phonesEl);
      var ph = el('div', { class: 'phone' }, fig);
      if (n) el('img', { src: SHOT_DIR + encodeURIComponent(n), alt: 'RideSaathi rider app: ' + captionFor(n), decoding: 'sync' }, ph);
      else el('div', { class: 'shot-pending' }, ph, 'rider app screenshot pending · docs/screenshots/');
      el('figcaption', { class: 'shot-cap' }, fig, n ? captionFor(n) : 'Rider app');
    });
    [[pick.city, 'app/city.html · city engineer dashboard', 'b-city'], [pick.inbox, 'app/inbox.html · SOS test inbox', 'b-inbox']].forEach(function (pair) {
      var b = el('div', { class: 'browser ' + pair[2] }, screensEl);
      var bar = el('div', { class: 'bar' }, b);
      el('i', null, bar); el('i', null, bar); el('i', null, bar);
      el('span', null, bar, pair[1]);
      var vp = el('div', { class: 'viewport' }, b);
      if (pair[0]) el('img', { src: SHOT_DIR + encodeURIComponent(pair[0]), alt: pair[1], decoding: 'sync' }, vp);
      else el('div', { class: 'shot-pending' }, vp, 'screenshot pending · docs/screenshots/');
    });
  }

  // ------------------------------------------------------------------ slide 7: near-miss chart + map
  function renderNearMissChart() {
    var host = document.getElementById('nm-chart');
    if (!host) return;
    host.textContent = '';
    var nm = DATA.nearmiss;
    var main = get(nm, 'nearmiss'), held = get(nm, 'held_out') || [], by = get(nm, 'blackspot.by_year');
    if (!Array.isArray(main) || !main.length) { host.appendChild(pending('app/data/nearmiss_eval.json', 'pending · app/data/nearmiss_eval.json')); return; }
    var W = 760, H = 500, m = { l: 64, r: 30, t: 58, b: 46 };
    var svg = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Share of planted danger spots identified over time: near-miss engine by day, blackspot rule by year' }, host);
    var x0 = Math.log(1), x1 = Math.log(1095 * 1.12);
    var X = function (d) { return m.l + (Math.log(Math.max(d, 1)) - x0) / (x1 - x0) * (W - m.l - m.r); };
    var Y = function (v) { return m.t + (1 - v) * (H - m.t - m.b); };
    [0, 0.25, 0.5, 0.75, 1].forEach(function (v) {
      sv('line', { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), class: v === 0 ? 'viz-axis' : 'viz-grid' }, svg);
      sv('text', { x: m.l - 12, y: Y(v) + 5, 'text-anchor': 'end', class: 'viz-tick' }, svg, Math.round(v * 100) + '%');
    });
    [[1, '1 day'], [7, '1 week'], [28, '4 weeks'], [365, '1 year'], [730, ''], [1095, '3 years']].forEach(function (t) {
      sv('line', { x1: X(t[0]), x2: X(t[0]), y1: Y(0), y2: Y(0) + 7, class: 'viz-axis' }, svg);
      if (t[1]) sv('text', { x: X(t[0]), y: Y(0) + 30, 'text-anchor': t[0] === 1095 ? 'end' : 'middle', class: 'viz-tick' }, svg, t[1]);
    });
    sv('text', { x: (X(28) + X(365)) / 2, y: Y(0) + 30, 'text-anchor': 'middle', class: 'viz-tick' }, svg, '(log scale)');
    var col1 = css(host, '--viz-1'), col2 = css(host, '--viz-2'), ctx = css(host, '--viz-ctx'), surf = css(host, '--surface');
    function line(pts, color, w, dash) {
      if (pts.length < 2) return;
      sv('path', { d: pts.map(function (p, i) { return (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1); }).join(' '), fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'stroke-dasharray': dash || null }, svg);
    }
    function dots(pts, color, r, shape, label) {
      pts.forEach(function (p) {
        var d;
        if (shape === 'sq') d = sv('rect', { x: X(p[0]) - r, y: Y(p[1]) - r, width: 2 * r, height: 2 * r, rx: 2, fill: color, stroke: surf, 'stroke-width': 2 }, svg);
        else d = sv('circle', { cx: X(p[0]), cy: Y(p[1]), r: r, fill: color, stroke: surf, 'stroke-width': 2 }, svg);
        sv('title', null, d, label(p));
      });
    }
    held.forEach(function (c, i) {
      var pts = (c.rows || []).filter(function (r) { return num(r.recall); }).map(function (r) { return [r.day, r.recall]; });
      line(pts, ctx, 2.5, i ? '7 6' : null);
      dots(pts, ctx, 4.5, null, function (p) { return 'Held-out city ' + (i + 1) + ', day ' + p[0] + ': ' + pctR(p[1]); });
    });
    var mp = main.filter(function (r) { return num(r.recall); }).map(function (r) { return [r.day, r.recall]; });
    line(mp, col1, 3.5);
    dots(mp, col1, 6, null, function (p) { return 'Near-miss engine, day ' + p[0] + ': ' + pctR(p[1]); });
    if (Array.isArray(by) && by.length) {
      var bp = [[1, 0]].concat(by.map(function (b) { return [b.year * 365, b.share_identified]; }));
      line(bp.slice(1), col2, 3.5);
      dots(bp.slice(1), col2, 6.5, 'sq', function (p) { return 'Blackspot rule, year ' + Math.round(p[0] / 365) + ': ' + pctR(p[1]); });
      var lastB = bp[bp.length - 1];
      sv('text', { x: X(lastB[0]) - 16, y: Y(lastB[1]) - 26, 'text-anchor': 'end', class: 'viz-label' }, svg, 'Blackspot rule');
      sv('text', { x: X(lastB[0]) - 16, y: Y(lastB[1]) - 4, 'text-anchor': 'end', class: 'viz-label muted' }, svg, pctR(lastB[1]) + ' after 3 years');
    }
    var allRow = main.find(function (r) { return r.recall >= 0.999; });
    if (allRow) {
      sv('text', { x: X(allRow.day) - 6, y: Y(1) - 34, class: 'viz-label' }, svg, 'Near-miss engine');
      sv('text', { x: X(allRow.day) - 6, y: Y(1) - 12, class: 'viz-label muted' }, svg, '100% by day ' + allRow.day);
    }
    var lg = el('div', { class: 'legend' }, host);
    lg.innerHTML = '<span><i class="dot" style="--k:' + col1 + '"></i>Near-miss engine, main city</span>' +
      '<span><i style="--k:' + ctx + '"></i>Held-out cities (not used for tuning)</span>' +
      '<span><i class="sq" style="--k:' + col2 + '"></i>3-year blackspot rule</span>';
  }

  function renderNearMissMap() {
    var host = document.getElementById('nm-map');
    if (!host) return;
    host.textContent = '';
    var city = DATA.city, hs = DATA.hotspots;
    var bbox = get(city, 'bbox');
    if (!Array.isArray(bbox) || !get(city, 'streets')) { host.appendChild(pending('app/data/city.json', 'pending · app/data/city.json')); return; }
    var S = 440, pad = 18;
    var lat0 = bbox[0], lon0 = bbox[1], lat1 = bbox[2], lon1 = bbox[3];
    var P = function (la, lo) { return [pad + (lo - lon0) / (lon1 - lon0) * (S - 2 * pad), pad + (lat1 - la) / (lat1 - lat0) * (S - 2 * pad)]; };
    var svg = sv('svg', { viewBox: '0 0 ' + S + ' ' + S, role: 'img', 'aria-label': 'Synthetic city street grid with the hotspots the engine flagged and the planted danger spots' }, host);
    city.streets.forEach(function (st) {
      var a = P(st.coords[0][0], st.coords[0][1]), b = P(st.coords[1][0], st.coords[1][1]);
      sv('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: 'street' }, svg);
    });
    var zones = get(city, 'simulation_truth.zones') || [];
    var hot = get(hs, 'hotspots') || [];
    var mPerDegLat = 111320, mPerDegLon = 111320 * Math.cos(lat0 * Math.PI / 180);
    function near(h) {
      return zones.some(function (z) { return Math.hypot((h.lat - z.lat) * mPerDegLat, (h.lon - z.lon) * mPerDegLon) <= 80; });
    }
    zones.forEach(function (z) { var p = P(z.lat, z.lon); var c = sv('circle', { cx: p[0], cy: p[1], r: 17, class: 'zone' }, svg); sv('title', null, c, 'Planted danger spot ' + z.id + ': ' + z.kind); });
    var extra = 0;
    hot.forEach(function (h) {
      var p = P(h.lat, h.lon), hit = near(h);
      if (!hit) extra++;
      var c = sv('circle', { cx: p[0], cy: p[1], r: 8.5, class: 'hot' + (hit ? '' : ' extra') }, svg);
      sv('title', null, c, h.id + ' · ' + h.street + ' · ' + h.rate_ratio + 'x normal braking · ' + h.suggested_fix);
    });
    var old = host.parentNode.querySelector(':scope > .legend');
    if (old) old.remove();
    var lg = el('div', { class: 'legend' }, host.parentNode);
    lg.innerHTML = '<span><i class="dot" style="--k:' + css(host, '--viz-1') + '"></i>Flagged, matches a planted spot</span>' +
      (extra ? '<span><i class="dot" style="--k:' + css(host, '--viz-2') + '"></i>Flagged, not planted (' + extra + ')</span>' : '') +
      '<span><i class="ring" style="--k:' + css(host, '--text') + '"></i>Planted spot (check only)</span>';
  }

  function renderNearMissFoot() {
    var f = document.getElementById('nm-assume');
    var a = get(DATA.nearmiss, 'assumptions'), fl = get(DATA.nearmiss, 'fleet');
    if (!f) return;
    if (!a) { f.textContent = 'app/data/nearmiss_eval.json'; return; }
    var bits = [];
    if (fl) bits.push(fl.vehicles + ' simulated vehicles, ' + fmtN(fl.km_per_week) + ' km a week, 1 Hz GPS');
    if (a.conflict) bits.push(a.conflict.replace(/\(assumed\)/, '').trim());
    bits.push('blackspot rule: ' + (get(DATA.nearmiss, 'blackspot.rule') || '5 serious crashes in 3 years'));
    f.textContent = 'Assumptions: ' + bits.join(' · ') + ' · app/data/nearmiss_eval.json';
  }

  // ------------------------------------------------------------------ slide 8: crash charts
  function hbars(host, rows, opts) {
    /* rows: [{name, values: [v...], colors: [..], labels: [..]}]; values 0..1 */
    var W = 620, rowH = opts.rowH || 66, barH = opts.barH || 20, gap = opts.gap || 6, lab = opts.labelW || 210;
    var H = rows.length * rowH + 34;
    var svg = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': opts.aria }, host);
    var max = opts.max || 1, x0 = lab, x1 = W - 70;
    var X = function (v) { return x0 + Math.min(v, max) / max * (x1 - x0); };
    (opts.ticks || [0, 0.5, 1]).forEach(function (t) {
      sv('line', { x1: X(t), x2: X(t), y1: 4, y2: H - 30, class: t === 0 ? 'viz-axis' : 'viz-grid' }, svg);
      sv('text', { x: X(t), y: H - 6, 'text-anchor': 'middle', class: 'viz-tick' }, svg, Math.round(t * 100) + '%');
    });
    rows.forEach(function (r, i) {
      var yc = 4 + i * rowH + rowH / 2;
      var nb = r.values.length, tot = nb * barH + (nb - 1) * gap;
      sv('text', { x: 0, y: yc + 7, class: 'viz-label' + (r.muted ? ' muted' : '') }, svg, r.name);
      r.values.forEach(function (v, k) {
        if (!num(v)) return;
        var y = yc - tot / 2 + k * (barH + gap), w = Math.max(X(v) - x0, 0.0001);
        var rr = Math.min(4, w);
        var d = 'M' + x0 + ' ' + y + ' H' + (x0 + w - rr) + ' Q' + (x0 + w) + ' ' + y + ' ' + (x0 + w) + ' ' + (y + rr) +
                ' V' + (y + barH - rr) + ' Q' + (x0 + w) + ' ' + (y + barH) + ' ' + (x0 + w - rr) + ' ' + (y + barH) + ' H' + x0 + ' Z';
        var p = sv('path', { d: d, fill: r.colors[k] }, svg);
        sv('title', null, p, r.name + ' · ' + (opts.series ? opts.series[k] + ': ' : '') + pct(v, 1));
        sv('text', { x: X(v) + 10, y: y + barH / 2 + 7, class: 'viz-val' }, svg, pct(v, 1));
      });
    });
    return svg;
  }

  function renderCrash() {
    var bh = document.getElementById('cr-bars'), sh = document.getElementById('cr-stress');
    if (!bh) return;
    bh.textContent = ''; sh.textContent = '';
    var cr = DATA.crash, CS = crashSets();
    var held = CS.held, rough = CS.rough, loose = CS.loose;
    var c1 = css(bh, '--viz-1'), ctx = css(bh, '--viz-ctx'), c2 = css(bh, '--viz-2'), c3 = css(bh, '--viz-3');
    // confidence intervals under the big numbers (v2 reports carry them)
    var ci = function (id, arr) {
      var e = document.getElementById(id);
      if (!e) return;
      e.textContent = Array.isArray(arr) && arr.length === 2 && num(arr[0]) && num(arr[1]) ? '95% interval ' + pct(arr[0], 1).replace('%', '') + '–' + pct(arr[1], 1) : '';
    };
    ci('cr-recall-ci', get(held, 'model.recall_ci95'));
    ci('cr-fa-ci', get(held, 'model.false_alarm_ci95'));
    if (!held) { bh.appendChild(pending('outputs/crash_report.json', 'pending · outputs/crash_report.json')); }
    else {
      var kinds = [['crash_fall', 'Fall'], ['crash_collision', 'Collision'], ['crash_upright', 'Bike stays upright']];
      hbars(bh, kinds.map(function (k) {
        var pc = get(held, 'per_class.' + k[0]) || {};
        return { name: k[1], values: [pc.model_detected_as_crash, pc.rule_detected_as_crash], colors: [c1, ctx] };
      }), { aria: 'Crashes caught by kind, model versus threshold rule', series: ['Model', 'Threshold rule'], rowH: 84, barH: 22, gap: 6, labelW: 230, ticks: [0, 0.5, 1] });
      var lg = el('div', { class: 'legend' }, bh);
      lg.innerHTML = '<span><i class="sq" style="--k:' + c1 + '"></i>RideSaathi model</span><span><i class="sq" style="--k:' + ctx + '"></i>Threshold rule</span>';
    }
    if (!rough) { sh.appendChild(pending('outputs/crash_report.json', 'pending · outputs/crash_report.json')); }
    else {
      var nc = [['pothole', 'Pothole'], ['speed_breaker', 'Speed breaker'], ['hard_brake', 'Hard braking'], ['phone_drop_at_stop', 'Phone dropped'], ['pothole_then_stop', 'Pothole, then stop'], ['tipover_parked', 'Parked bike tips over']];
      var sets = [[rough, c2, loose ? 'Very rough roads' : 'Rougher roads']];
      if (loose) sets.push([loose, c3, 'Loose phone mount']);
      var rows = nc.map(function (k) {
        return { name: k[1], values: sets.map(function (st) { return get(st[0], 'per_class.' + k[0] + '.model_false_alarm_rate'); }), colors: sets.map(function (st) { return st[1]; }) };
      });
      var mx = 0;
      rows.forEach(function (r) { r.values.forEach(function (v) { if (num(v) && v > mx) mx = v; }); });
      var max = mx <= 0.2 ? 0.2 : mx <= 0.4 ? 0.4 : 0.6;
      hbars(sh, rows, { aria: 'False alarm rate by kind of event when conditions are worse than training', series: sets.map(function (st) { return st[2]; }),
        rowH: loose ? 50 : 46, barH: loose ? 17 : 20, gap: 3, labelW: 230, max: max, ticks: [0, max / 2, max] });
      var lg2 = el('div', { class: 'legend' }, sh);
      lg2.innerHTML = sets.map(function (st) { return '<span><i class="sq" style="--k:' + st[1] + '"></i>' + st[2] + ': ' + pct(get(st[0], 'model.false_alarm_rate'), 1) + '</span>'; }).join('');
      var p = el('p', { class: 'chart-note' }, sh);
      p.innerHTML = 'Not in training. A false alarm costs one 20 s "cancel", not an ambulance.';
    }
    var f = document.getElementById('cr-src');
    if (f) {
      var bits = ['outputs/crash_report.json'];
      var nTr = get(cr, 'training.n_traces'), trees = get(cr, 'model.n_estimators'), thr = get(cr, 'threshold');
      if (num(trees)) bits.push(trees + ' trees');
      if (num(nTr)) bits.push('trained on ' + fmtN(nTr) + ' simulated traces');
      if (held && num(held.n)) bits.push(fmtN(held.n) + ' new traces per test set');
      if (num(thr) && get(cr, 'threshold_choice')) bits.push('alert threshold ' + thr + ', chosen on a separate validation set');
      f.textContent = bits.join(' · ');
    }
  }

  function renderReal() {
    var host = document.getElementById('cr-real');
    if (!host) return;
    host.textContent = '';
    var R = DATA.realdata, src = 'outputs/real_data_check.json';
    el('p', { class: 'kicker' }, host, 'Check on real recordings');
    if (!R) {
      el('h4', null, host, 'Real phone recordings');
      var p = el('p', null, host); p.appendChild(pending(src, 'pending · ' + src));
      el('p', null, host, 'The same model, run on real ride recordings, to count false alarms on real roads.');
      return;
    }
    // real_check.py writes summary as a list of groups; use the all-two-wheeler row
    if (Array.isArray(R.summary)) {
      var tw = R.summary.filter(function (g) { return /^ALL TWO-WHEELER/i.test(g.group || ''); })[0];
      if (tw) {
        el('h4', null, host, 'Real two-wheeler riding');
        var rows = [['Hours, no crashes in it', fmtN(tw.hours, 1)]];
        if (num(tw.voice_checks_per_hour)) {
          rows.push(['"Are you okay?" checks / hour', fmtN(tw.voice_checks_per_hour, 1)]);
          if (num(tw.voice_checks_per_hour_v2)) rows.push(['Same rides, previous model', fmtN(tw.voice_checks_per_hour_v2, 1)]);
        } else rows.push(['False voice checks / hour', fmtN(tw.false_alarms_per_hour, 1)]);
        rows.forEach(function (f) { var r = el('div', { class: 'rc-row' }, host); el('span', null, r, f[0]); el('b', null, r, f[1]); });
        var c2 = el('span', { class: 'chip real' }, host, 'real recordings');
        c2.style.alignSelf = 'flex-start';
        return;
      }
    }
    var headline = get(R, 'headline|summary.headline|verdict');
    var dataset = get(R, 'dataset.name|dataset|source.name|source');
    el('h4', null, host, typeof dataset === 'string' ? dataset : 'Real phone recordings');
    var facts = [
      ['Recordings', get(R, 'n_recordings|summary.n_recordings|recordings|n_files'), function (v) { return fmtN(v); }],
      ['Hours of riding', get(R, 'hours|summary.hours|total_hours'), function (v) { return fmtN(v, 1); }],
      ['Km of riding', get(R, 'km|summary.km|total_km'), function (v) { return fmtN(v, 0); }],
      ['Hits above 2.5 g', get(R, 'triggers|summary.triggers|n_triggers'), function (v) { return fmtN(v); }],
      ['False alarms', get(R, 'false_alarms|summary.false_alarms|n_false_alarms'), function (v) { return fmtN(v); }],
      ['False alarms / 100 km', get(R, 'false_alarms_per_100km|summary.false_alarms_per_100km'), function (v) { return fmtN(v, 2); }],
      ['False alarms / hour', get(R, 'false_alarms_per_hour|summary.false_alarms_per_hour'), function (v) { return fmtN(v, 2); }]
    ].filter(function (f) { return num(f[1]); });
    if (!facts.length) {
      // unknown schema: show up to four count- or rate-like numbers with readable names
      var pool = [];
      [R, get(R, 'summary') || {}].forEach(function (o) {
        Object.keys(o || {}).forEach(function (k) {
          var v = o[k];
          if (num(v) && /false|alarm|record|ride|km|hour|trigger|crash|recall|^n_|count|rate/i.test(k) && !/seed|version|threshold/i.test(k)) {
            var label = k.replace(/_/g, ' ').replace(/\bkm\b/, 'km').replace(/^n /, 'number of ');
            label = label.charAt(0).toUpperCase() + label.slice(1);
            pool.push([label, v, /rate|recall/i.test(k) && v <= 1 ? function (x) { return pct(x, 1); } : function (x) { return fmtN(x, x < 10 ? 2 : 0); }]);
          }
        });
      });
      facts = pool;
    }
    facts.slice(0, 4).forEach(function (f) {
      var r = el('div', { class: 'rc-row' }, host);
      el('span', null, r, f[0]); el('b', null, r, f[2](f[1]));
    });
    if (typeof headline === 'string') el('p', null, host, headline);
    if (!facts.length && typeof headline !== 'string') { var q = el('p', null, host); q.appendChild(pending(src, 'fields not recognised · ' + src)); }
    var chip = el('span', { class: 'chip real' }, host, 'real recordings');
    chip.style.alignSelf = 'flex-start';
  }

  // ------------------------------------------------------------------ slide 9: relay
  function renderPacket() {
    var host = document.getElementById('rl-packet');
    if (!host || host.childElementCount) return;
    var segs = [[2, 'magic', 'version'], [8, 'message id', 'de-duplicate'], [4, 'time', ''], [8, 'lat, lon', ''], [2, 'severity', 'flags'], [2, 'hospital', ''], [2, 'hops', 'battery'], [4, 'CRC32', '']];
    var colors = ['--viz-ctx', '--viz-1', '--viz-ctx', '--c-after', '--viz-2', '--viz-1', '--viz-ctx', '--viz-ctx'];
    segs.forEach(function (s, i) {
      var seg = el('div', { class: 'seg' + (s[0] === 2 && (i === 4 || i === 6) ? ' low' : '') }, host);
      seg.style.flex = s[0] + ' 1 0';
      var b = el('div', { class: 'bytes' }, seg);
      for (var k = 0; k < s[0]; k++) { var c = el('i', null, b); c.style.setProperty('--k', 'var(' + colors[i] + ')'); }
      var t = el('div', { class: 'seg-t' }, seg);
      el('b', null, t, s[0] + ' B');
      t.appendChild(document.createTextNode(s[1]));
    });
  }

  function renderRelay() {
    var host = document.getElementById('rl-heat');
    if (!host) return;
    host.textContent = '';
    var R = DATA.relay, rows = get(R, 'rows');
    var call = document.getElementById('rl-quiet');
    if (!Array.isArray(rows)) {
      host.appendChild(pending('outputs/relay_sweep.json', 'pending · outputs/relay_sweep.json'));
      if (call) { call.textContent = ''; call.appendChild(pending('outputs/relay_sweep.json')); }
      return;
    }
    var traffic = Array.from(new Set(rows.map(function (r) { return r.traffic_vph; }))).sort(function (a, b) { return b - a; });
    var adopt = Array.from(new Set(rows.map(function (r) { return r.adoption; }))).sort(function (a, b) { return a - b; });
    var W = 820, H = 470, lab = 220, top = 56, cw = (W - lab) / adopt.length, ch = (H - top - 10) / traffic.length;
    var svg = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Share of SOS messages delivered within 30 minutes by traffic and share of vehicles with the app' }, host);
    var steps = ['--seq-0', '--seq-1', '--seq-2', '--seq-3', '--seq-4'].map(function (n) { return css(host, n); });
    var darkTheme = html.dataset.theme === 'dark' || !!host.closest('.night');
    sv('text', { x: lab, y: 18, class: 'viz-tick' }, svg, 'Share of passing vehicles with the app');
    adopt.forEach(function (a, j) {
      sv('text', { x: lab + j * cw + cw / 2, y: top - 12, 'text-anchor': 'middle', class: 'viz-tick' }, svg, trimZ((a * 100).toFixed(1)) + '%');
    });
    var names = { 60: 'Quiet rural road', 300: 'Busy road', 1000: 'Highway' };
    traffic.forEach(function (t, i) {
      var y = top + i * ch;
      sv('text', { x: 0, y: y + ch / 2 - 2, class: 'heat-row-t' }, svg, names[t] || (t + ' vehicles/h'));
      sv('text', { x: 0, y: y + ch / 2 + 22, class: 'heat-row-s' }, svg, t + ' vehicles/h each way');
      adopt.forEach(function (a, j) {
        var r = rows.find(function (x) { return x.traffic_vph === t && x.adoption === a; });
        if (!r) return;
        var v = r.within_30_min, bin = Math.min(4, Math.floor(v * 5 - 1e-9));
        if (v <= 0) bin = 0;
        var fill = steps[Math.max(0, bin)];
        var rect = sv('rect', { x: lab + j * cw + 1, y: y + 1, width: cw - 2, height: ch - 2, rx: 6, fill: fill }, svg);
        sv('title', null, rect, (names[t] || t + ' vehicles/h') + ', ' + trimZ((a * 100).toFixed(1)) + '% with the app: ' + pctR(v) + ' within 30 min; median ' + Math.round(r.median_min) + ' min');
        var darkCell = darkTheme ? bin <= 2 : bin >= 3;
        sv('text', { x: lab + j * cw + cw / 2, y: y + ch / 2 + 12, 'text-anchor': 'middle', class: 'heat-cell-t', fill: darkCell ? '#ffffff' : '#10201d' }, svg, pctR(v));
      });
    });
    if (call) {
      var q = rows.find(function (x) { return x.traffic_vph === Math.min.apply(null, traffic) && Math.abs(x.adoption - 0.01) < 1e-9; });
      call.textContent = '';
      if (q) {
        call.innerHTML = '<b>The honest limit.</b> On a quiet rural road (' + q.traffic_vph + ' vehicles an hour) with 1% of vehicles carrying the app, half of SOS messages take over <b>' +
          Math.round(q.median_min) + ' minutes</b> and 1 in 10 over <b>' + Math.round(q.p90_min) + ' minutes</b>. The app says so to the rider.';
      }
    }
    var f = document.getElementById('rl-params'), pr = get(R, 'params');
    if (f && pr) {
      f.textContent = 'Monte Carlo assumptions (ridesaathi/relay/sim.py): handover chance ' + pctR(pr.p_handover) + ' when two phones pass, carrier at ' +
        pr.carrier_kmh + ' km/h, no-signal stretch ' + (pr.zone_km || []).join('–') + ' km, ' + Math.round(pr.horizon_min / 60) + '-hour horizon · outputs/relay_sweep.json';
    }
  }

  // ------------------------------------------------------------------ slide 10: speed
  /* outputs/latency_study.json: how soon after the impact the phone can decide (per_delay), the
     "fast lane" (start the voice check early, keep the late decision for the SOS), compute per decision. */
  function latencyFacts() {
    var L = DATA.latency, C = DATA.camera, A = DATA.server;
    var n = function (o, paths) { var v = get(o, paths); return num(v) ? v : undefined; };
    var feat = n(L, 'compute_per_decision.features_ms'), walk = n(L, 'compute_per_decision.forest_plain_python_tree_walk_ms');
    return {
      src: 'outputs/latency_study.json',
      fullDelay: n(L, 'fast_lane.full_delay_s'),
      fastDelay: n(L, 'fast_lane.delay_s'),
      checkStart: n(L, 'fast_lane.sets.held_out.mean_check_start_s_for_confirmed_crashes'),
      sosSilent: n(L, 'fast_lane.sets.held_out.mean_time_to_sos_if_rider_silent_s'),
      earlyShare: n(L, 'fast_lane.sets.held_out.crashes_started_early'),
      countdown: n(L, 'voice_countdown_s') || 20,
      computeMs: num(feat) && num(walk) ? feat + walk : n(L, 'crash_model_ms.median|compute_per_decision.total_ms'),
      computeNote: get(L, 'compute_per_decision.note'),
      perDelay: get(L, 'per_delay'),
      recommendation: get(L, 'conclusion.recommendation'),
      cameraMs: n(C, 'detector_ms.median|detector_ms.p50|per_frame_ms.median|ms_per_frame|frame_ms.p50|summary.detector_ms_median') ||
                n(L, 'camera_ms.median|camera.detector_ms.median'),
      sosMs: n(A, 'sos_ms.p50|POST /api/sos (new, fsync).p50_ms|sos.p50_ms|summary.sos_p50_ms') || n(L, 'api.sos_ms.median')
    };
  }
  function firstSentence(t) {
    if (typeof t !== 'string') return null;
    var m = t.replace(/^Recommendation:\s*/i, '').match(/^(.*?\.)(\s|$)/);
    return m ? m[1] : t;
  }
  function renderSpeed() {
    var tl = document.getElementById('sp-timeline'), grid = document.getElementById('sp-grid');
    if (!tl) return;
    tl.textContent = ''; grid.textContent = '';
    var F = latencyFacts();
    el('p', { class: 'kicker' }, tl, 'After a fall: decided on the phone, no server needed');
    var T = 30; // seconds shown on the axis
    var X = function (t) { return Math.max(0, Math.min(100, t / T * 100)); };
    function row(name, sub, decideAt, label) {
      var r = el('div', { class: 'tl-row' }, tl);
      var nm = el('div', { class: 'tl-name' }, r, name);
      el('small', null, nm, sub);
      var bar = el('div', { class: 'tl-bar' }, r);
      if (!num(decideAt)) { bar.appendChild(pending(F.src, 'pending · ' + F.src)); return; }
      var a = el('div', { class: 'tl-seg decide' }, bar, label);
      a.style.left = '0%'; a.style.width = X(decideAt) + '%';
      var b = el('div', { class: 'tl-seg cancel' }, bar);
      b.style.left = 'calc(' + X(decideAt) + '% + 3px)'; b.style.width = 'calc(' + (X(decideAt + F.countdown) - X(decideAt)) + '% - 3px)';
      b.innerHTML = '"Are you okay?" <span class="hi" lang="hi">&nbsp;क्या आप ठीक हैं?&nbsp;</span> ' + F.countdown + ' s to cancel';
      var c = el('div', { class: 'tl-seg send' }, bar, 'SOS at ' + Math.round(decideAt + F.countdown) + ' s');
      c.style.left = 'calc(' + X(decideAt + F.countdown) + '% + 3px)'; c.style.right = '0';
    }
    row('App today', 'decides after the hit', F.fullDelay, num(F.fullDelay) ? trimZ(F.fullDelay.toFixed(1)) + ' s' : '');
    var fastAt = num(F.checkStart) ? F.checkStart : F.fastDelay;
    row('Fast lane', 'studied, not yet in the app', fastAt, num(fastAt) ? trimZ(fastAt.toFixed(1)) + ' s' : '');
    var ax = el('div', { class: 'tl-axis' }, tl);
    [0, 5, 10, 15, 20, 25, 30].forEach(function (t) { var sp = el('span', null, ax, t + ' s'); sp.style.left = X(t) + '%'; });
    var lg = el('div', { class: 'tl-legend' }, tl);
    var rec = firstSentence(F.recommendation);
    lg.innerHTML = '<span><b>Decide:</b> the model looks at a few seconds after the hit, to see whether the rider rides on</span>' +
      '<span><b>Cancel:</b> by voice ("I am okay") or the headset button; a choice, not a delay</span>' +
      '<span><b>Study\'s advice:</b> ' + (rec ? rec.replace(/^./, function (c) { return c.toLowerCase(); }) : '<span class="pend">pending</span>') + '</span>';

    renderSpeedChart(F);

    var hs = DATA.hotspots;
    var cand = [
      { k: 'Crash model, per decision', v: fmtMs(F.computeMs), s: 'Features + tree walk, in Python on the study machine; the browser was not timed', src: F.src, chip: 'measured' },
      { k: 'Camera detector, per frame', v: fmtMs(F.cameraMs), s: 'COCO-SSD on the phone, with tracking and time to collision', src: 'camera timing file' },
      { k: 'SOS to the test inbox', v: fmtMs(F.sosMs), s: 'Phone to server to the inbox page', src: 'server timing file' },
      { k: 'Re-score the city map', v: fmtMs(get(hs, 'summary.score_ms')), s: (num(get(hs, 'summary.points')) ? fmtN(get(hs, 'summary.points') / 1e6, 1) + ' million GPS points' : 'all the map\'s cells') + ', on a CPU', src: 'app/data/hotspots.json', chip: 'simulated city' },
      { k: 'Voice check starts early', v: num(F.earlyShare) ? { v: pct(F.earlyShare, 0), u: 'of crashes' } : null, s: 'with the fast lane, on held-out simulated rides', src: F.src, chip: 'simulated' },
      { k: 'SOS packet', v: { v: '32', u: 'bytes' }, s: 'One Bluetooth LE extended advertisement; also sent as SMS text', src: 'docs/architecture.md' }
    ];
    var shown = cand.filter(function (t) { return t.v; }).slice(0, 4);
    var missing = cand.slice(0, 4).filter(function (t) { return !t.v; }).map(function (t) { return t.k.toLowerCase(); });
    shown.forEach(function (t) {
      var c = el('div', { class: 'tile' }, grid);
      el('span', { class: 'k' }, c, t.k);
      var v = el('div', { class: 'v' }, c);
      v.appendChild(document.createTextNode(t.v.v));
      if (t.v.u) el('span', { class: 'unit' }, v, t.v.u);
      var s = el('p', { class: 's' }, c, t.s);
      if (t.chip) { s.appendChild(document.createTextNode(' ')); el('span', { class: 'chip ' + (t.chip === 'measured' ? 'design' : 'sim') }, s, t.chip); }
    });
    var f = document.getElementById('sp-src');
    if (f) f.textContent = (DATA.latency ? 'outputs/latency_study.json' : 'outputs/latency_study.json (pending)') + ' · app/data/hotspots.json' +
      (missing.length ? ' · not measured yet: ' + missing.join(', ') : '') + ' · the 20 s window is a design choice';
  }

  function renderSpeedChart(F) {
    var host = document.getElementById('sp-chart');
    if (!host) return;
    host.textContent = '';
    var rows = Array.isArray(F.perDelay) ? F.perDelay.filter(function (r) { return num(r.delay_s); }) : [];
    if (!rows.length) { host.appendChild(pending(F.src, 'pending · ' + F.src)); return; }
    var W = 760, H = 330, m = { l: 62, r: 150, t: 18, b: 44 };
    var svg = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Crashes caught against decision time after the impact, on held-out rides and when crashed bikes go still sooner than simulated' }, host);
    var xs = rows.map(function (r) { return r.delay_s; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var series = [
      { key: 'held_out', name: 'Held-out rides', color: css(host, '--viz-1') },
      { key: 'timing_crash_settles_1s', name: timingName(), color: css(host, '--viz-2') }
    ];
    var vals = [];
    rows.forEach(function (r) { series.forEach(function (s0) { var v = get(r, 'results.' + s0.key + '.recall'); if (num(v)) vals.push(v); }); });
    var lo = Math.min(0.8, Math.floor(Math.min.apply(null, vals) * 20) / 20);
    var X = function (d) { return m.l + (d - x0) / (x1 - x0) * (W - m.l - m.r); };
    var Y = function (v) { return m.t + (1 - (v - lo) / (1 - lo)) * (H - m.t - m.b); };
    for (var g = lo; g <= 1.0001; g += 0.05) {
      sv('line', { x1: m.l, x2: W - m.r, y1: Y(g), y2: Y(g), class: Math.abs(g - lo) < 1e-6 ? 'viz-axis' : 'viz-grid' }, svg);
      if (Math.round(g * 100) % 10 === 0) sv('text', { x: m.l - 10, y: Y(g) + 5, 'text-anchor': 'end', class: 'viz-tick' }, svg, Math.round(g * 100) + '%');
    }
    rows.forEach(function (r) {
      sv('text', { x: X(r.delay_s), y: H - m.b + 26, 'text-anchor': 'middle', class: 'viz-tick' }, svg, trimZ(r.delay_s.toFixed(1)) + ' s');
    });
    sv('text', { x: W - m.r, y: H - 2, 'text-anchor': 'end', class: 'viz-tick' }, svg, 'decision time after the hit');
    if (num(F.fullDelay)) {
      sv('line', { x1: X(F.fullDelay), x2: X(F.fullDelay), y1: m.t, y2: H - m.b, class: 'viz-ref' }, svg);
      sv('text', { x: X(F.fullDelay) - 8, y: H - m.b - 10, 'text-anchor': 'end', class: 'viz-tick' }, svg, 'app today');
    }
    var surf = css(host, '--surface');
    series.forEach(function (s0) {
      var pts = rows.map(function (r) { return [r.delay_s, get(r, 'results.' + s0.key + '.recall')]; }).filter(function (p) { return num(p[1]); });
      if (pts.length < 2) return;
      sv('path', { d: pts.map(function (p, i) { return (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1); }).join(' '), fill: 'none', stroke: s0.color, 'stroke-width': 3.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
      pts.forEach(function (p) {
        var c = sv('circle', { cx: X(p[0]), cy: Y(p[1]), r: 5.5, fill: s0.color, stroke: surf, 'stroke-width': 2 }, svg);
        sv('title', null, c, s0.name + ', decide at ' + p[0] + ' s: ' + pct(p[1], 1) + ' of crashes caught');
      });
      var last = pts[pts.length - 1];
      sv('text', { x: X(last[0]) + 12, y: Y(last[1]) + (s0.key === 'held_out' ? -6 : 18), class: 'viz-label' }, svg, pct(last[1], 1));
      var first = pts[0];
      if (s0.key !== 'held_out') sv('text', { x: X(first[0]) + 12, y: Y(first[1]) + 6, class: 'viz-label' }, svg, pct(first[1], 1));
    });
    var lg = el('div', { class: 'legend' }, host);
    lg.innerHTML = series.map(function (s0) { return '<span><i class="dot" style="--k:' + s0.color + '"></i>' + s0.name + '</span>'; }).join('');
  }
  function timingName() {
    var t = get(DATA.latency, 'method.timing_checks.timing_crash_settles_1s.set');
    if (typeof t !== 'string') return 'Timing check: crashed bikes go still sooner';
    t = t.replace(/^timing check [A-Z]:\s*/i, '');
    return 'If ' + t;
  }

  // ------------------------------------------------------------------ HUD + render all
  function renderHud() {
    var h = document.getElementById('hud-data');
    if (!h) return;
    var OPTIONAL = { camera: 1, server: 1 };
    var keys = Object.keys(SRC), missing = keys.filter(function (k) { return !DATA[k] && !OPTIONAL[k]; });
    var via = keys.map(function (k) { return ORIGIN[k]; }).filter(Boolean);
    var snap = via.indexOf('snapshot') >= 0 ? ' · snapshot ' + ((window.DECK_SNAPSHOT && window.DECK_SNAPSHOT.generated) || '') : '';
    h.textContent = (missing.length ? 'pending: ' + missing.join(', ') : 'all result files loaded') + snap;
  }

  function renderAll() {
    computeValues();
    applyBinds();
    renderDemo();
    renderNearMissChart();
    renderNearMissMap();
    renderNearMissFoot();
    renderCrash();
    renderReal();
    renderPacket();
    renderRelay();
    renderSpeed();
    renderHud();
  }

  function waitImages() {
    var imgs = Array.prototype.slice.call(document.querySelectorAll('#deck img'));
    return Promise.all(imgs.map(function (img) {
      if (img.complete) return Promise.resolve();
      return new Promise(function (res) { img.addEventListener('load', res, { once: true }); img.addEventListener('error', res, { once: true }); });
    }));
  }

  loadAll().catch(function (e) { console.error('deck data load failed', e); }).then(function () {
    try { renderAll(); } catch (e) { console.error('deck render failed', e); }
    var fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    return Promise.all([fonts, waitImages()]);
  }).then(function () {
    window.__deckStatus = { loaded: Object.keys(DATA).filter(function (k) { return DATA[k]; }), missing: Object.keys(DATA).filter(function (k) { return !DATA[k]; }), screenshots: SHOTS };
    window.__deckReady = true;
  });
})();
