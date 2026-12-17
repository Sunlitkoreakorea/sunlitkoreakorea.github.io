/* sync.js: 공부 사이트 기록을 구글 계정으로 여러 기기에 맞춘다.
   사이트 HTML에 한 줄: <script src="/sync/sync.js" defer></script>
   - 로그인 안 하면 구석 버튼만 보이고 나머지는 지금과 똑같다.
   - 사이트마다 정한 localStorage 키만 Firestore users/{uid}/sites/{사이트} 문서 하나에 맞춘다.
   - 키마다 나중에 바뀐 쪽이 이긴다. 다른 기기 기록이 들어오면 페이지를 한 번 새로고침한다.
   - 처음 연결할 때 양쪽에 기록이 있으면 더 긴 쪽을 쓰고 다른 쪽은 users/{uid}/backup/{사이트}에 남긴다.
   Firebase 프로젝트는 기말 플래너와 같은 final-planner-4f551. 보안 규칙: study-review-app/firestore.rules */
(function () {
  'use strict';
  if (window.__studySync) return;

  var CFG = {
    apiKey: 'AIzaSyAoOsrrqFrtjBGLxplsEfmf4XIVkDDsJfc',
    authDomain: 'final-planner-4f551.firebaseapp.com',
    projectId: 'final-planner-4f551'
  };
  var SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';
  var FS = 'https://firestore.googleapis.com/v1';

  /* 사이트별로 맞출 키. pre = 접두어, keys = 정확한 이름, pos = 버튼 자리(tr 기본, tl, br, bl),
     gap = 화면 위(아래) 끝에서 띄울 거리(px, 기본 10).
     사이트 HTML에 <span data-sync-slot></span>이 있으면 버튼을 떠 있게 하지 않고 그 자리에 넣는다(머리 줄 오른쪽이 차 있을 때).
     자리를 여러 개 둘 수 있다: 지금 화면에 보이는 첫 자리에 들어가고, 보이는 자리가 없으면 떠 있는다(휴대폰에서만 보이는 막대 등).
     페이지 아래쪽에 있는 자리(따라 내려오는 탭 줄 등)는 화면 위에 붙었을 때만 쓴다.
     data-sync-slot="tight" = 휴대폰에선 줄이 꽉 차니 '로그인' 글자 없이 구름 아이콘만.
     busy = 이 요소가 보이는 동안(시험 중) 버튼을 숨기고 자동 새로고침을 하지 않는다,
     merge = 두 기기에서 같은 키를 동시에 바꿨을 때 합치는 함수 (없으면 나중에 바뀐 쪽).
     이름이 theme으로 끝나는 키(화면 테마)는 기기마다 따로 둔다. */
  var SITES = {
    'ap-lang-rhetorical-essay': { pre: ['aplang:'], gap: 58 },   // 휴대폰의 목차 버튼 아래로
    'aplang-vocabulary': { pre: ['aplang-'] },
    'sat-bluebook': { keys: ['sat-bb-v1'], busy: '.bb-foot', merge: { 'sat-bb-v1': mergeBluebook } },
    'ws-vocabulary': { pre: ['ws-'] },
    'setb-vocabulary': { pre: ['setb-'] },
    'cell-biology-midterm-quiz': { keys: ['cb-midterm-quiz-v1', 'cb-essay-v1'] },
    'protein-study-notes': { pre: ['cellbio-'] },
    'cell-anomaly-records': { keys: ['sst-seen', 'sst-recent', 'sst-censor'] },
    'personality-psychology-vocabulary': { pre: ['psych12-'] },
    'personality-midterm-study-guide': { pre: ['pst:'] },
    'personality-final-study-guide': { pre: ['fin7:'] },
    'personality-final-quiz': { pre: ['fq:', 'shp:'] },
    'ap-chem-midterm-notes': { pre: ['apchem:'] },
    'ap-chem-final-study': { pre: ['apchem.'] },
    'M-ap-Calc-II-Midterm': { keys: ['chk', 'page', 'paged', 'prac', 'fcstate'] },
    'M-ap-Calc-II-Final': { keys: ['chk46', 'page46', 'paged46', 'prac46', 'fcstate46', 'c50marks', 'c50stars', 'c50step'],
      merge: { c50marks: mergeObj, c50stars: mergeObj, c50step: mergeObj } },
    'ap-stats-midterm-notes': { pre: ['apstats:'] },
    'ap-stats-final-notes': { keys: ['apstat-notes-v1'] },
    'early-round': { keys: ['early-round-v1'] },   // 대학 지원 플래너 (kmla-profile/v1은 자료함 것이라 읽기만 함, 넣지 않음)
    'ap-micro-final-notes': { keys: ['chkmi', 'pagemi', 'pagedmi', 'pracmi', 'fcstatemi', 'runmi'] }
  };

  // Bluebook 기록 합치기: 사이트의 '백업 합치기'와 같은 규칙. 문제마다 더 최근에 푼 쪽, 별표/헷갈림은 합집합,
  // 메모는 더 최근 쪽, 단어장은 합치기, 세션은 시각으로 겹침 없이 30개. a = 이 기기, b = 클라우드, aNew = 이 기기가 더 최근.
  function mergeBluebook(a, b, aNew) {
    var A, B;
    try { A = JSON.parse(a); B = JSON.parse(b); } catch (e) { return aNew ? a : b; }
    if (!A || !B || typeof A !== 'object' || typeof B !== 'object') return aNew ? a : b;
    var N = aNew ? A : B, O = aNew ? B : A, out = {}, k;
    for (k in N) out[k] = N[k];
    function obj(x) { return x && typeof x === 'object' ? x : {}; }
    var res = {}, log = {}, NL = obj(N.log), OL = obj(O.log), NR = obj(N.res), OR = obj(O.res);
    for (k in OR) res[k] = OR[k];
    for (k in NR) res[k] = NR[k];
    for (k in OL) log[k] = OL[k];
    for (k in NL) {
      var x = NL[k], y = OL[k];
      if (!y || (x && (x.t || 0) >= (y.t || 0))) { log[k] = x; if (k in NR) res[k] = NR[k]; }
      else if (k in OR) res[k] = OR[k];
      if (x && y) {
        var hist = {}, h;
        (y.h || []).concat(x.h || []).forEach(function (e) { if (e) hist[e[0] + '' + e[1]] = e; });
        h = Object.keys(hist).map(function (q) { return hist[q]; }).sort(function (p, q) { return p[0] - q[0]; }).slice(-20);
        var w = {}; for (var j in log[k]) w[j] = log[k][j];
        w.h = h;
        if (h.length) {
          w.n = Math.max(w.n || 0, h.length);
          w.w = Math.max(w.w || 0, h.filter(function (e) { return !e[2]; }).length);
        }
        log[k] = w;
      }
    }
    out.res = res; out.log = log;
    ['flag', 'star'].forEach(function (f) { var m = {}, q; for (q in obj(O[f])) m[q] = 1; for (q in obj(N[f])) m[q] = 1; out[f] = m; });
    var memo = {}, q; for (q in obj(O.memo)) memo[q] = O.memo[q]; for (q in obj(N.memo)) memo[q] = N.memo[q]; out.memo = memo;
    var words = {}; for (q in obj(O.words)) words[q] = O.words[q]; for (q in obj(N.words)) words[q] = N.words[q]; out.words = words;
    var seen = {};
    out.sessions = [].concat(N.sessions || [], O.sessions || []).filter(function (e) {
      if (!e || seen[e.at]) return false; seen[e.at] = 1; return true;
    }).sort(function (p, q2) { return q2.at - p.at; }).slice(0, 30);
    out.lastBackup = Math.max(A.lastBackup || 0, B.lastBackup || 0);
    return JSON.stringify(out);
  }

  // {문제: 값} 꼴 기록: 두 기기 것을 다 남기고, 같은 문제는 새 쪽 값 (별표, 맞음/복습 표시 등)
  function mergeObj(a, b, aNew) {
    var A, B, out = {}, k;
    try { A = JSON.parse(a); B = JSON.parse(b); } catch (e) { return aNew ? a : b; }
    if (!A || !B || typeof A !== 'object' || typeof B !== 'object' || Array.isArray(A) || Array.isArray(B)) return aNew ? a : b;
    var N = aNew ? A : B, O = aNew ? B : A;
    for (k in O) out[k] = O[k];
    for (k in N) out[k] = N[k];
    return JSON.stringify(out);
  }

  var me = document.currentScript;
  var slug = (me && me.getAttribute('data-site')) || decodeURIComponent(location.pathname.split('/')[1] || '');
  var site = SITES[slug] || null;
  if (!site) slug = '';

  var LS;
  try { LS = window.localStorage; LS.getItem('x'); } catch (e) { return; }   // 저장소를 못 쓰는 브라우저: 아무것도 안 함

  var proto = Storage.prototype, oGet = proto.getItem, oSet = proto.setItem, oRem = proto.removeItem, oKey = proto.key;
  var K_USER = 'sync:v1:user', K_META = 'sync:v1:' + slug, K_TEST = 'sync:v1:test', K_RL = 'sync:v1:reload';
  function rd(k) { try { return JSON.parse(oGet.call(LS, k) || 'null'); } catch (e) { return null; } }
  function wr(k, v) { try { if (v == null) oRem.call(LS, k); else oSet.call(LS, k, JSON.stringify(v)); } catch (e) { /* 꽉 참 */ } }

  // 로컬 시험용(localhost에서만): sync:v1:test = { base, uid, email } 이면 가짜 로그인과 가짜 서버를 쓴다.
  var TEST = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? rd(K_TEST) : null;
  if (TEST && TEST.base) FS = TEST.base.replace(/\/$/, '') + '/v1';

  function mine(k) {
    if (!site || typeof k !== 'string' || /theme$/i.test(k)) return false;
    if (site.keys && site.keys.indexOf(k) >= 0) return true;
    if (site.pre) for (var i = 0; i < site.pre.length; i++) if (k.indexOf(site.pre[i]) === 0) return true;
    return false;
  }

  var meta = rd(K_META) || {};
  if (!meta.t) meta.t = {};
  function saveMeta() { if (slug) wr(K_META, meta); }

  /* ───── 사이트가 저장할 때마다 바뀐 시각을 적는다 ───── */
  var applying = false, gen = 0, lastWrite = 0, lastInput = 0;
  var fresh = {};      // 다른 기기에서 받아 왔지만 이 페이지는 아직 모르는 키 (새로고침 전까지)
  function touched(k) {
    meta.t[k] = Date.now(); meta.dirty = 1; gen++; saveMeta();
    schedule();
  }
  proto.setItem = function (k, v) {
    if (this !== LS || applying || !mine(k)) return oSet.apply(this, arguments);
    var old = oGet.call(this, k), fn = site.merge && site.merge[k];
    // 페이지가 옛 기록을 들고 저장하면 받아 온 기록이 지워진다: 합칠 수 있는 키는 저장할 때 합친다
    if (fresh[k] && fn && old !== null) {
      v = fn(String(v), old, true);
      oSet.call(this, k, v);
      if (old !== v) touched(k);
      return;
    }
    oSet.apply(this, arguments);
    if (old !== String(v)) touched(k);
  };
  proto.removeItem = function (k) {
    if (this !== LS || applying || !mine(k)) return oRem.apply(this, arguments);
    var had = oGet.call(this, k) !== null;
    oRem.apply(this, arguments);
    if (had) touched(k);
  };
  ['pointerdown', 'keydown'].forEach(function (ev) { addEventListener(ev, function () { lastInput = Date.now(); }, true); });

  /* ───── 로그인 ───── */
  var user = rd(K_USER);            // { uid, email, name, photo }: 이 브라우저에서 로그인한 적이 있으면 있다
  var auth = null, fb = null, sdkP = null;
  function loadSdk() {
    if (TEST) return Promise.resolve(null);
    if (!sdkP) sdkP = Promise.all([import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js')]).then(function (m) {
      var app = m[0].initializeApp(CFG, 'study-sync');
      fb = m[1]; auth = fb.getAuth(app);
      fb.onAuthStateChanged(auth, function (u) {
        if (u) setUser({ uid: u.uid, email: u.email || '', name: u.displayName || '', photo: u.photoURL || '' });
        else if (user) setUser(null);
      });
      return fb;
    });
    return sdkP;
  }
  function token() {
    if (TEST) return Promise.resolve('test:' + (user && user.uid));
    return loadSdk().then(function () {
      if (auth.currentUser) return auth.currentUser.getIdToken();
      return new Promise(function (res, rej) {           // 새로고침 직후엔 로그인 정보가 조금 늦게 뜬다
        var off = fb.onAuthStateChanged(auth, function (u) { off(); if (u) u.getIdToken().then(res, rej); else rej(new Error('signed-out')); });
      });
    });
  }
  function setUser(u) {
    var was = user && user.uid;
    user = u; wr(K_USER, u);
    if (!u) { cache = null; status('out'); return; }
    if (!slug) status('ok');
    else if (was !== u.uid) syncNow('login');
    else status(state === 'out' ? 'idle' : state);
  }
  function login() {
    if (TEST) { setUser({ uid: TEST.uid || 'test-user', email: TEST.email || 'test@example.com', name: 'Test', photo: '' }); return; }
    status('busy');
    loadSdk().then(function () {
      var p = new fb.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      return fb.signInWithPopup(auth, p);
    }).then(function (r) {
      var u = r.user;
      setUser({ uid: u.uid, email: u.email || '', name: u.displayName || '', photo: u.photoURL || '' });
    }).catch(function (e) {
      var c = (e && e.code) || '';
      status(user ? 'idle' : 'out');
      if (/popup-closed|cancelled-popup/.test(c)) return;
      if (/popup-blocked/.test(c)) toast('한 번 더 눌러 주세요');
      else if (/operation-not-allowed|unauthorized-domain|configuration-not-found/.test(c)) toast('로그인이 아직 준비되지 않았어요');
      else if (/network/.test(c)) toast('인터넷 연결을 확인해 주세요');
      else toast('로그인하지 못했어요');
    });
  }
  function logout() {
    if (TEST) { setUser(null); return; }
    loadSdk().then(function () { return fb.signOut(auth); }).then(function () { setUser(null); });
  }

  /* ───── Firestore (REST) ───── */
  function docUrl(col, q) {
    return FS + '/projects/' + CFG.projectId + '/databases/(default)/documents/users/' + encodeURIComponent(user.uid) +
      '/' + col + '/' + encodeURIComponent(slug) + '?key=' + CFG.apiKey + (q ? '&' + q : '');
  }
  function call(method, col, q, body) {
    return token().then(function (t) {
      return fetch(docUrl(col, q), {
        method: method,
        headers: body ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t } : { Authorization: 'Bearer ' + t },
        body: body ? JSON.stringify(body) : undefined
      });
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (j) { return { ok: r.ok, status: r.status, j: j, st: j && j.error && j.error.status }; });
    });
  }
  function getRemote() {
    return call('GET', 'sites').then(function (r) {
      if (r.status === 404) return { map: {}, time: null };
      if (!r.ok) throw new Error(r.st || ('HTTP ' + r.status));
      var map = {};
      try { map = JSON.parse(r.j.fields.data.stringValue) || {}; } catch (e) { map = {}; }
      return { map: map, time: r.j.updateTime };
    });
  }
  function body(map) {
    return { fields: { data: { stringValue: JSON.stringify(map) }, v: { integerValue: '1' }, at: { timestampValue: new Date().toISOString() } } };
  }
  function putRemote(map, time) {
    var b = body(map);
    if (b.fields.data.stringValue.length > 990000) return Promise.reject(new Error('too-big'));
    var q = time ? 'currentDocument.updateTime=' + encodeURIComponent(time) : 'currentDocument.exists=false';
    return call('PATCH', 'sites', q, b).then(function (r) {
      if (r.ok) return { time: r.j.updateTime };
      if (['FAILED_PRECONDITION', 'ALREADY_EXISTS', 'ABORTED', 'NOT_FOUND'].indexOf(r.st) >= 0 || r.status === 409 || r.status === 412) return { conflict: true };
      throw new Error(r.st || ('HTTP ' + r.status));
    });
  }
  function putBackup(entries) {
    var b = body(entries);
    if (b.fields.data.stringValue.length > 990000) return Promise.resolve();
    return call('PATCH', 'backup', '', b).catch(function () { /* 백업 실패는 동기화를 막지 않는다 */ });
  }

  /* ───── 맞추기 ───── */
  var cache = null;                  // 마지막으로 본 클라우드 { map, time }: 올릴 때 읽기를 아낀다
  var busy = false, again = false, timer = 0, loadedAt = Date.now();
  var DAY = 864e5;

  function localSnap() {
    var L = {}, i, k;
    for (i = 0; i < LS.length; i++) { k = oKey.call(LS, i); if (mine(k)) L[k] = [oGet.call(LS, k), meta.t[k] || 0]; }
    for (k in meta.t) {                                                          // 지운 키
      if (k in L || !mine(k)) continue;
      if (Date.now() - meta.t[k] > 60 * DAY) delete meta.t[k]; else L[k] = [null, meta.t[k]];
    }
    return L;
  }
  // 키마다: 지난번 맞춘 뒤 이 기기만 바뀜 → 올림, 클라우드만 바뀜 → 받음, 둘 다 바뀜 → 합치거나 나중 것.
  // meta.s[키] = 지난번 맞출 때 클라우드에 있던 그 키의 시각.
  function merge(R) {
    var L = localSnap(), first = meta.uid !== user.uid, now = Date.now(), S = first ? {} : (meta.s || {});
    var out = {}, apply = {}, back = {}, push = false, k;
    for (k in R) out[k] = R[k];
    var all = {}; for (k in L) all[k] = 1; for (k in R) all[k] = 1;
    for (k in all) {
      var l = L[k], r = R[k], s0 = S[k], fn = site.merge && site.merge[k];
      if (!r) {                                   // 클라우드에 없음 → 올린다
        if (l[0] === null && !l[1]) continue;
        out[k] = [l[0], l[1] || now]; push = true;
        continue;
      }
      if (!l) { if (r[0] !== null) apply[k] = r; continue; }      // 이 기기에 없음 → 받는다
      if (l[0] === r[0]) continue;
      var known = !first && s0 != null;
      var lch = !known || l[1] > s0, rch = !known || r[1] !== s0;
      if (lch && !rch) { out[k] = [l[0], l[1] || now]; push = true; continue; }
      if (!lch && rch) { apply[k] = r; continue; }
      // 둘 다 바뀜(또는 처음 연결)
      if (fn && l[0] !== null && r[0] !== null) {
        var m = fn(l[0], r[0], (l[1] || 0) >= r[1]);
        if (first) back[k] = { v: r[0], from: 'cloud' };
        if (m !== r[0]) { out[k] = [m, now]; push = true; }
        if (m !== l[0]) apply[k] = [m, m !== r[0] ? now : r[1]];
      } else if (first && l[0] !== null && r[0] !== null) {
        // 처음 연결: 더 긴 쪽(기록이 많은 쪽)을 쓰고 다른 쪽은 백업
        if (l[0].length > r[0].length) { back[k] = { v: r[0], from: 'cloud' }; out[k] = [l[0], now]; push = true; }
        else { back[k] = { v: l[0], from: 'device' }; apply[k] = r; }
      } else if ((l[1] || 0) > r[1]) {
        out[k] = [l[0], l[1]]; push = true;
      } else {
        apply[k] = r;
      }
    }
    for (k in out) if (out[k][0] === null && now - out[k][1] > 60 * DAY) { delete out[k]; push = true; }   // 오래된 지움 표시 정리
    return { out: out, apply: apply, back: back, push: push };
  }
  function synced(map) { meta.s = {}; for (var k in map) meta.s[k] = map[k][1]; }
  function applyLocal(apply) {
    var n = 0;
    applying = true;
    try {
      for (var k in apply) {
        if (apply[k][0] === null) oRem.call(LS, k); else oSet.call(LS, k, apply[k][0]);
        meta.t[k] = apply[k][1]; fresh[k] = 1; n++;
      }
    } catch (e) { /* 꽉 참 */ } finally { applying = false; }
    return n;
  }

  function syncNow(why) {
    if (!slug || !user) return Promise.resolve();
    if (busy) { again = true; return Promise.resolve(); }
    if (!navigator.onLine) { status('off'); return Promise.resolve(); }
    busy = true; again = false; clearTimeout(timer);
    status('busy');
    var g = gen, tries = 0, gotNew = 0, uid = user.uid;
    function round(useCache) {
      var p = useCache && cache ? Promise.resolve(cache) : getRemote();
      return p.then(function (R) {
        if (!user || user.uid !== uid) return;
        var m = merge(R.map);
        gotNew += applyLocal(m.apply);
        var hasBack = Object.keys(m.back).length;
        if (!m.push) { cache = R; synced(R.map); return hasBack ? putBackup(m.back) : null; }
        return putRemote(m.out, R.time).then(function (w) {
          if (w.conflict) { cache = null; if (++tries > 3) throw new Error('conflict'); return round(false); }
          cache = { map: m.out, time: w.time }; synced(m.out);
          if (hasBack) return putBackup(m.back);
        });
      });
    }
    return round(why === 'push').then(function () {
      if (!user || user.uid !== uid) return;
      meta.uid = uid; meta.at = Date.now(); lastWrite = Date.now();
      if (gen === g) meta.dirty = 0;
      saveMeta();
      status('ok');
      if (gotNew) arrived(why === 'login');
    }).catch(function (e) {
      status(!user ? 'out' : /too-big/.test(e && e.message) ? 'err' : 'off');
      if (e && /too-big/.test(e.message)) toast('기록이 너무 커서 올리지 못했어요');
    }).then(function () {
      busy = false;
      if (again || (meta.dirty && gen !== g)) schedule();
    });
  }
  function schedule() {
    if (!user || !slug) return;
    clearTimeout(timer);
    var wait = Math.max(3000, lastWrite + 10000 - Date.now());     // 바뀐 뒤 3초, 그리고 10초에 한 번까지
    timer = setTimeout(function () { syncNow('push'); }, wait);
  }

  // 다른 기기 기록이 들어왔을 때: 사이트는 처음 읽은 값을 들고 있으니 새로고침해야 보인다
  function arrived(force) {
    var last = 0;
    try { last = +(sessionStorage.getItem(K_RL) || 0); } catch (e) { /* noop */ }
    if (!inTest() && (force || Date.now() - lastInput > 3000) && Date.now() - last > 15000) {
      try { sessionStorage.setItem(K_RL, String(Date.now())); } catch (e) { /* noop */ }
      location.reload();
    } else {
      status('new');
    }
  }

  function inTest() { return !!(site && site.busy && document.querySelector(site.busy)); }
  if (site && site.busy) setInterval(function () { if (host) host.style.display = inTest() ? 'none' : ''; }, 700);

  var hiddenAt = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { hiddenAt = Date.now(); if (meta.dirty) syncNow('push'); }
    else if (user && hiddenAt && Date.now() - hiddenAt > 30000) syncNow('back');
  });
  addEventListener('pagehide', function () { if (user && meta.dirty) syncNow('push'); });
  addEventListener('online', function () { if (user) syncNow('online'); });
  addEventListener('offline', function () { status('off'); });

  /* ───── 버튼 ───── */
  var state = user ? 'idle' : 'out', host, root, btn, pop, tip, slot = null;
  function anchor(el) {                                  // 자리에 넣은 버튼: 메뉴와 알림을 버튼 바로 아래에
    if (!slot) return;
    var r = btn.getBoundingClientRect();
    el.style.top = Math.round(r.bottom + 8) + 'px';
    el.style.right = Math.max(8, Math.round(innerWidth - r.right)) + 'px';
  }
  var CSS = ':host{all:initial}' +
    '.b{position:fixed;z-index:2147483000;width:36px;height:36px;border-radius:50%;border:1px solid rgba(0,0,0,.14);background:#fff;' +
    'box-shadow:0 2px 8px rgba(0,0,0,.16);display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0;color:#444;' +
    'transition:transform .15s,box-shadow .15s;-webkit-tap-highlight-color:transparent;opacity:.82}' +
    '.b:hover{opacity:1;transform:scale(1.06)}.b.in{position:relative;opacity:1}' +
    '.b.o{width:auto;padding:0 14px 0 11px;gap:6px;border-radius:18px;opacity:.94}.b.o:hover{opacity:1;transform:none;box-shadow:0 3px 12px rgba(0,0,0,.2)}' +
    '.b.o.c{width:36px;padding:0}.b.o.c .w{display:none}' +
    '.b .w{white-space:nowrap;font:600 13px/1 system-ui,-apple-system,"Segoe UI","Noto Sans KR","Malgun Gothic",sans-serif;color:#333;letter-spacing:-.01em}' +
    '.b img{width:100%;height:100%;border-radius:50%;object-fit:cover}' +
    '.b .l{font:600 15px/1 system-ui,sans-serif;color:#333}' +
    '.d{position:absolute;right:-1px;bottom:-1px;width:10px;height:10px;border-radius:50%;border:2px solid #fff;background:#9ca3af}' +
    '.ok .d{background:#22c55e}.busy .d{background:#3b82f6;animation:p 1s infinite}.err .d{background:#ef4444}' +
    '.new{opacity:1;box-shadow:0 0 0 3px #3b82f6,0 2px 8px rgba(0,0,0,.2)}.new .d{background:#3b82f6}' +
    '.r{position:absolute;inset:0;border-radius:50%;background:rgba(59,130,246,.88);color:#fff;display:none;align-items:center;justify-content:center;font:700 18px/1 system-ui}' +
    '.new .r{display:flex}' +
    '@keyframes p{50%{opacity:.35}}' +
    '.p{position:fixed;z-index:2147483001;min-width:180px;max-width:260px;background:#fff;color:#222;border:1px solid rgba(0,0,0,.12);border-radius:12px;' +
    'box-shadow:0 8px 28px rgba(0,0,0,.18);padding:12px;font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;display:none}' +
    '.p.on{display:block}.p .e{font-weight:600;word-break:break-all}.p .s{color:#777;font-size:12px;margin:2px 0 10px}' +
    '.p button{display:block;width:100%;text-align:left;border:0;background:none;font:inherit;color:#222;padding:7px 8px;border-radius:7px;cursor:pointer}' +
    '.p button:hover{background:#f1f3f5}' +
    '.t{position:fixed;z-index:2147483001;background:#222;color:#fff;padding:7px 12px;border-radius:99px;font:13px/1.3 system-ui,sans-serif;' +
    'opacity:0;transition:opacity .2s;pointer-events:none;white-space:nowrap}.t.on{opacity:.92}' +
    '@media print{.b,.p,.t{display:none}}';
  var CLOUD = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 8.5a4.25 4.25 0 0 1-.5 9.5H7z"/></svg>';

  function place(el, gap) {
    var pos = (site && site.pos) || 'tr', v = pos[0] === 't' ? 'top' : 'bottom', h = pos[1] === 'l' ? 'left' : 'right';
    el.style[v] = 'calc(' + gap + 'px + env(safe-area-inset-' + v + ', 0px))';
    el.style[h] = '14px';
  }
  function seen(el) {                                    // 화면 안에 그려진 자리인가 (숨은 막대, 밖으로 밀린 서랍은 아님)
    var r = el.getClientRects()[0];
    if (!r || r.right <= 0 || r.left >= innerWidth) return false;
    return r.top + scrollY < 400 || (r.top < 160 && r.bottom > 0);   // 페이지 맨 위쪽 머리 줄이거나, 지금 화면 위에 붙어 있거나
  }
  function mount() {
    var all = document.querySelectorAll('[data-sync-slot]'), s = null;
    for (var i = 0; i < all.length && !s; i++) if (seen(all[i])) s = all[i];
    if (s === slot && host.parentNode === (s || document.body)) return;
    slot = s;
    if (slot) slot.style.flexShrink = '0';
    (slot || document.body).appendChild(host);
    [btn, pop, tip].forEach(function (el) { el.style.top = el.style.bottom = el.style.left = el.style.right = ''; });
    if (!slot) { var g = (site && site.gap) || 10; place(btn, g); place(pop, g + 44); place(tip, g + 44); }
    pop.classList.remove('on');
    if (btn.className) draw();
  }
  function build() {
    host = document.createElement('div');
    host.setAttribute('data-study-sync', '');
    root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    root.innerHTML = '<style>' + CSS + '</style><button class="b" type="button"></button><div class="p"></div><div class="t"></div>';
    btn = root.querySelector('.b'); pop = root.querySelector('.p'); tip = root.querySelector('.t');
    addEventListener('scroll', function () { if (slot) pop.classList.remove('on'); }, { passive: true });
    btn.addEventListener('pointerenter', function () { if (!user) loadSdk(); });
    btn.addEventListener('pointerdown', function () { if (!user) loadSdk(); });
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (state === 'new') { location.reload(); return; }
      if (!user) { login(); return; }
      pop.classList.toggle('on'); drawPop(); anchor(pop);
    });
    pop.addEventListener('click', function (e) {
      e.stopPropagation();
      var a = e.target.closest && e.target.closest('button');
      if (!a) return;
      pop.classList.remove('on');
      if (a.dataset.a === 'sync') syncNow('manual');
      if (a.dataset.a === 'out') logout();
    });
    document.addEventListener('click', function () { pop.classList.remove('on'); });
    mount();
    if (document.querySelector('[data-sync-slot]')) {   // 화면 폭이 바뀌거나, 스크롤하거나, 사이트가 머리 줄을 다시 그리면 다시 고른다
      var raf = 0, again2 = function () { if (!raf) raf = requestAnimationFrame(function () { raf = 0; mount(); }); };
      addEventListener('resize', function () { again2(); draw(); });
      addEventListener('scroll', again2, { passive: true });
      setInterval(mount, 1000);
    }
    draw();
  }
  function when(t) {
    if (!t) return '';
    var s = (Date.now() - t) / 1000;
    if (s < 60) return '방금 맞춤';
    if (s < 3600) return Math.floor(s / 60) + '분 전에 맞춤';
    if (s < 86400) return Math.floor(s / 3600) + '시간 전에 맞춤';
    return new Date(t).toLocaleDateString() + ' 맞춤';
  }
  function drawPop() {
    if (!user) return;
    var s = state === 'off' ? '오프라인' : state === 'busy' ? '맞추는 중' : state === 'err' ? '올리지 못함' : slug ? when(meta.at) : '';
    pop.innerHTML = '<div class="e"></div><div class="s"></div>' +
      (slug ? '<button type="button" data-a="sync">지금 맞추기</button>' : '') +
      '<button type="button" data-a="out">로그아웃</button>';
    pop.querySelector('.e').textContent = user.email || user.name || '로그인됨';
    var se = pop.querySelector('.s'); if (s) se.textContent = s; else se.style.display = 'none';
  }
  function draw() {
    if (!btn) return;
    var tight = slot && slot.getAttribute('data-sync-slot') === 'tight' && innerWidth < 560;
    btn.className = 'b ' + state + (user ? '' : ' o') + (slot ? ' in' : '') + (tight ? ' c' : '');
    if (!user) {
      btn.innerHTML = CLOUD + '<span class="w">로그인</span>';
      btn.setAttribute('aria-label', '구글 로그인');
      btn.title = '구글로 로그인하면 기록이 기기끼리 맞춰져요';
    } else {
      btn.innerHTML = (user.photo ? '<img alt="" referrerpolicy="no-referrer">' : '<span class="l"></span>') + '<span class="d"></span><span class="r">↻</span>';
      if (user.photo) btn.querySelector('img').src = user.photo;
      else btn.querySelector('.l').textContent = (user.name || user.email || '?').trim().charAt(0).toUpperCase();
      btn.setAttribute('aria-label', state === 'new' ? '새 기록 불러오기' : '동기화 메뉴');
      btn.title = state === 'new' ? '다른 기기 기록이 있어요. 눌러서 불러오기' : (user.email || '');
    }
    if (pop && pop.classList.contains('on')) drawPop();
  }
  function status(s) {
    if (state === 'new' && s !== 'out') return;     // 새로고침 전까지 '새 기록' 표시 유지
    state = s; draw();
  }
  var tipT = 0;
  function toast(msg) {
    if (!tip) return;
    tip.textContent = msg; anchor(tip); tip.classList.add('on');
    clearTimeout(tipT); tipT = setTimeout(function () { tip.classList.remove('on'); }, 2600);
  }

  /* ───── 시작 ───── */
  function start() {
    build();
    if (user) {
      loadSdk().catch(function () { status('off'); });
      if (slug) syncNow('load'); else status('ok');
    }
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);

  window.__studySync = {
    site: slug,
    now: function () { return syncNow('manual'); },
    state: function () { return { state: state, user: user, meta: meta, busy: busy }; }
  };
})();
