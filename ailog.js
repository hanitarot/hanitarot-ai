/* 하니타로 AI 상담 방문·완료 기록 — 상담사 콘솔·구글 시트로 조용히 보낸다.
   - 방문: 실방문자 전용 countapi 카운터(ai_tarot_real_day-<KST>, ai_tarot_real_all · 상담사 콘솔 admin.html PREFIX_AI와 같은 키) + 체험판 방문 로그 시트(link=AI타로)
     · 2026-12-31 이전 키(hanitarot-ai-*)는 자동화·로컬 QA·검수 누적으로 오염되어 폐기(콘솔에서도 읽지 않음)
     · 카운터 호출 전 보호 규칙 4가지 — ① 검수(env=review·review_token·unlock=hani·review-login.html 경유·세션 플래그)는 0건, 한 번이라도 걸린 브라우저는 ht_is_reviewer=1로 영구 제외(?reset_reviewer=1로 해제)
       ② navigator.webdriver===true·HeadlessChrome·봇 UA 0건 ③ 같은 기기 KST 당일 1회만(localStorage+sessionStorage 표시, 새로고침·OAuth 복귀·탭 재열기 중복 차단)
   - T1 4장 리딩 완료: 방문 로그 시트(유형 뽑기) + 공개 MQTT 피드(trial-feed-2026)로 상담사 콘솔에 'AI 타로' 이벤트
   - 검수 모드(?env=review&review_token=...·review_token 단독·review-login.html 경유)는 방문 카운트에서 제외하고 시트·콘솔에 review(AI검수·검수 배지)로 구분
   화면에는 아무것도 표시하지 않고, 실패해도 AI 상담은 그대로 동작한다(fire-and-forget).
   공개 저장소에는 Web App URL만 두고 시트 ID·내담자 정보는 두지 않는다. */
(function () {
  'use strict';

  var VISIT_ENDPOINT = 'https://script.google.com/macros/s/AKfycbygRcuT42xAPDCIlctkwq_xDyo_kFHwbJjRroUi6IKksXsd4ouVMXH1kJQvykyjLkNs/exec';
  var COUNT_API = 'https://countapi.mileshilliard.com/api/v1/hit/';
  var COUNT_PREFIX = 'ai_tarot_real_';     /* 실방문자 전용 새 키 — 상담사 콘솔 admin.html PREFIX_AI와 동일 */
  var REVIEWER_KEY = 'ht_is_reviewer';     /* 검수 링크 접속 이력이 있는 브라우저 — 영구 제외 */
  var DAY_MARK_PREFIX = 'hat_real_day_';   /* 이 기기 오늘 이미 센 표시(KST 날짜별) */
  var ALL_MARK_KEY = 'hat_real_all_v1';    /* 이 기기 누적 1회 표시 */
  var REF_KEY = 'hai_ref_v1';
  var VISIT_KEY = 'hai_visit_logged_v1';
  var UID_KEY = 'hani_uid_v1';        /* 체험판과 같은 익명 기기ID(같은 도메인) */
  var SID_KEY = 'hai_sid_v1';
  var MQTT_SRC = 'vendor/mqtt.min.js?v=20261230a';
  var TRANSPORT_SRC = 'transport.js?v=20261230a';

  function qs(k){
    try { return new URLSearchParams(location.search).get(k) || ''; } catch (e) { return ''; }
  }
  function clip(v, n){
    var s = (v === null || v === undefined) ? '' : String(v);
    s = s.replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) : s;
  }

  /* 검수 모드 — 주소에 env=review·review_token·unlock=hani가 있거나, 메인 스크립트가 세션에 남긴 검수 플래그,
     심사용 로그인 페이지(review-login.html) 경유, 또는 이 브라우저가 한 번이라도 검수 링크로 들어온 이력(ht_is_reviewer=1)이 있는 경우.
     검수 접속은 방문자 카운터(countapi)를 올리지 않는다 */
  function envOf(){
    try {
      var q = new URLSearchParams(location.search);
      if ((q.get('env') || '') === 'review') return 'review';
      if (q.get('review_token')) return 'review';
      if ((q.get('unlock') || '').toLowerCase() === 'hani') return 'review';
      if ((sessionStorage.getItem('hani_ai_env') || '') === 'review') return 'review';
      if (sessionStorage.getItem('hani_review_token')) return 'review';
      if (/(^|\/)review-login\.html($|[?#])/.test(document.referrer || '')) return 'review';
      if (/\/review-login\.html$/.test(location.pathname || '')) return 'review';
      if ((localStorage.getItem(REVIEWER_KEY) || '') === '1') return 'review';
    } catch (e) {}
    return 'prod';
  }

  /* 유입경로 — 체험판 visitlog.js와 같은 규칙 */
  function cleanRef(v){
    return String(v || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 30);
  }
  function inferRef(host){
    host = String(host || '').toLowerCase();
    if (!host) return '';
    if (host.indexOf('instagram') >= 0 || host.indexOf('ig.me') >= 0) return 'insta';
    if (host.indexOf('threads') >= 0 || /(^|\.)threads\.(net|com)$/.test(host)) return 'threads';
    if (host.indexOf('daangn') >= 0 || host.indexOf('karrot') >= 0) return 'daangn';
    if (host.indexOf('naver') >= 0) return 'naver';
    if (host.indexOf('google') >= 0) return 'google';
    if (host.indexOf('kakao') >= 0) return 'kakao';
    if (host.indexOf('hanitarot.github.io') >= 0) return '';
    return cleanRef(host.replace(/^www\./, ''));
  }
  function refOf(){
    var r = cleanRef(qs('ref'));
    if (r){
      try { sessionStorage.setItem(REF_KEY, r); } catch (e) {}
      return r;
    }
    try { r = cleanRef(sessionStorage.getItem(REF_KEY) || ''); } catch (e) {}
    if (r) return r;
    var ref = '';
    try { ref = document.referrer || ''; } catch (e) {}
    if (ref){
      var host = '';
      try { host = new URL(ref).hostname; } catch (e) {}
      var guess = inferRef(host);
      if (guess) return cleanRef(guess);
    }
    return 'direct';
  }

  /* 기기 — 체험판 visitlog.js와 같은 라벨('iOS · 인스타', 'PC · 크롬', '봇 · 자동접속' …) */
  function deviceOf(ua){
    ua = (ua === undefined || ua === null)
      ? ((typeof navigator !== 'undefined' && navigator.userAgent) || '')
      : String(ua);
    if (/facebookexternalhit|Facebot|Meta-ExternalAgent|Meta-ExternalFetcher/i.test(ua)) return '봇 · Meta미리보기';
    if (/kakaotalk-scrap/i.test(ua)) return '봇 · 카톡미리보기';
    if (/Googlebot|bingbot|Yeti|NaverBot|Slurp|DuckDuckBot|Applebot/i.test(ua)) return '봇 · 검색크롤러';
    if (/HeadlessChrome|Playwright|Puppeteer|\bbot\b|crawler|spider/i.test(ua)) return '봇 · 자동접속';
    var os = /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : (/Android/i.test(ua) ? 'Android' : 'PC');
    var app = '';
    if (/Barcelona/i.test(ua)) app = '스레드';
    else if (/Instagram/i.test(ua)) app = '인스타';
    else if (/KAKAOTALK/i.test(ua)) app = '카톡';
    else if (/FBAN|FBAV|FBIOS|FB_IAB/i.test(ua)) app = '페북';
    else if (/NAVER/i.test(ua)) app = '네이버';
    else if (/DaumApps/i.test(ua)) app = '다음';
    else if (/SamsungBrowser/i.test(ua)) app = '삼성브라우저';
    else if (/Whale/i.test(ua)) app = '웨일';
    else if (/EdgiOS|EdgA|Edg\//i.test(ua)) app = '엣지';
    else if (/CriOS|Chrome/i.test(ua)) app = '크롬';
    else if (/Safari/i.test(ua) && !/Firefox|FxiOS/i.test(ua)) app = '사파리';
    var label = app ? (os + ' · ' + app) : os;
    return label.slice(0, 30);
  }

  /* 익명 기기ID — 이 브라우저에만 남는 랜덤 씨앗을 짧은 해시로 바꾼다 */
  function hash8(s){
    var h = 2166136261;
    for (var i = 0; i < s.length; i++){
      h ^= s.charCodeAt(i);
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }
  function uidOf(){
    var raw = '';
    try { raw = localStorage.getItem(UID_KEY) || ''; } catch (e) {}
    if (!raw){
      raw = Math.random().toString(36).slice(2) + Date.now().toString(36);
      try { localStorage.setItem(UID_KEY, raw); } catch (e) {}
    }
    return hash8(raw);
  }
  function sidOf(){
    var sid = '';
    try { sid = sessionStorage.getItem(SID_KEY) || ''; } catch (e) {}
    if (!sid){
      sid = '';
      for (var i = 0; i < 12; i++) sid += 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)];
      try { sessionStorage.setItem(SID_KEY, sid); } catch (e) {}
    }
    return sid;
  }

  /* 전송 — 응답을 읽지 않는 fire-and-forget. sendBeacon 우선, 안 되면 keepalive fetch */
  function send(p){
    try {
      var body = JSON.stringify(p);
      if (navigator.sendBeacon){
        var blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
        if (navigator.sendBeacon(VISIT_ENDPOINT, blob)) return;
      }
      if (window.fetch){
        fetch(VISIT_ENDPOINT, {
          method: 'POST', mode: 'no-cors', cache: 'no-store', credentials: 'omit', keepalive: true,
          headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: body
        }).catch(function(){});
      }
    } catch (e) {}
  }

  /* ── 실방문자 카운트 (상담사 콘솔 상단 표시용) — countapi, 새 전용 키(ai_tarot_real_*) ──
     카운터 호출 전에 아래를 전부 통과해야만 센다. 하나라도 걸리면 countapi 요청 자체를 보내지 않는다.
     ① 검수 링크(env=review·review_token·unlock=hani·review-login.html 경유·세션 플래그)는 0건, 걸린 브라우저는 ht_is_reviewer=1로 영구 제외
     ② navigator.webdriver===true · HeadlessChrome · 봇 UA 0건
     ③ 같은 기기 KST 당일 1회만(localStorage+sessionStorage 표시) — 새로고침·OAuth 복귀·탭 재열기 중복 증가 차단
     ④ ?reset_reviewer=1은 ht_is_reviewer만 해제하고 그 로드는 세지 않는다 */
  function kstDay(){
    try {
      var v = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Seoul', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
      if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    } catch (e) {}
    var d = new Date(Date.now() + 9 * 3600000);
    return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
  }
  function seenKey(k){
    try { if (localStorage.getItem(k)) return true; } catch (e) {}
    try { if (sessionStorage.getItem(k)) return true; } catch (e) {}
    return false;
  }
  /* 전송 전에 먼저 표시를 남긴다 — 응답을 기다리는 사이 새로고침해도 두 번 세지 않는다 */
  function markKey(k, sweepPrefix){
    try {
      localStorage.setItem(k, '1');
      if (sweepPrefix){
        for (var i = localStorage.length - 1; i >= 0; i--){
          var kk = localStorage.key(i);
          if (kk && kk.indexOf(sweepPrefix) === 0 && kk !== k){ localStorage.removeItem(kk); }
        }
      }
    } catch (e) {}
    try { sessionStorage.setItem(k, '1'); } catch (e) {}
  }
  function hit(key){
    var url = COUNT_API + encodeURIComponent(key) + '?t=' + Date.now();
    var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
    var timer = ctl ? setTimeout(function(){ try { ctl.abort(); } catch (e) {} }, 8000) : null;
    function clear(){ if (timer){ clearTimeout(timer); timer = null; } }
    try {
      fetch(url, { mode:'cors', cache:'no-store', credentials:'omit', keepalive:true, signal: ctl ? ctl.signal : undefined })
        .then(function(){ clear(); }, function(){ clear(); });
    } catch (e) { clear(); }
  }
  function isAutomation(){
    try { if (typeof navigator !== 'undefined' && navigator.webdriver === true) return true; } catch (e) {}
    var ua = '';
    try { ua = (typeof navigator !== 'undefined' && navigator.userAgent) || ''; } catch (e) {}
    return /HeadlessChrome|Playwright|Puppeteer|PhantomJS|Selenium|WebDriver|Lighthouse|PageSpeed|Googlebot|bingbot|Yeti|NaverBot|Slurp|DuckDuckBot|Applebot|facebookexternalhit|Facebot|Meta-ExternalAgent|Meta-ExternalFetcher|kakaotalk-scrap|\bbot\b|crawler|spider/i.test(ua);
  }
  function markReviewer(){
    try { localStorage.setItem(REVIEWER_KEY, '1'); } catch (e) {}
  }
  function countVisits(){
    try {
      /* ?reset_reviewer=1 — 검수자 표시만 해제하고 이 로드는 세지 않는다 */
      if ((qs('reset_reviewer') || '') === '1'){
        try { localStorage.removeItem(REVIEWER_KEY); } catch (e) {}
        return;
      }
      /* ① 검수 링크·검수 세션·검수 이력 브라우저 → 0건 + 영구 검수자 표시(ht_is_reviewer=1) */
      if (envOf() === 'review'){ markReviewer(); return; }
      /* ② 자동화(webdriver)·HeadlessChrome·봇 UA → 0건 */
      if (isAutomation()) return;
      /* ③ 같은 기기 KST 당일 1회만 */
      var day = kstDay();
      var dayKey = DAY_MARK_PREFIX + day;
      if (seenKey(dayKey)) return;
      markKey(dayKey, DAY_MARK_PREFIX);
      hit(COUNT_PREFIX + 'day-' + day);
      if (!seenKey(ALL_MARK_KEY)){
        markKey(ALL_MARK_KEY, '');
        hit(COUNT_PREFIX + 'all');
      }
    } catch (e) {}
  }

  /* 방문 — prod는 카운터+시트, review는 카운터 제외·시트에 AI검수로 구분. 탭 세션당 1회 */
  function logVisit(){
    try {
      var env = envOf();
      countVisits();   /* 자체 보호 규칙(검수·자동화·당일 1회)을 통과한 실방문만 카운트 */
      if (sessionStorage.getItem(VISIT_KEY)) return;
      sessionStorage.setItem(VISIT_KEY, '1');
      send({
        type: '방문', link: env === 'review' ? 'AI검수' : 'AI타로',
        ref: refOf(), referrer: clip(document.referrer || '', 300), device: deviceOf(),
        deck: '타로', subject: '', question: '', cards: '',
        uid: uidOf(), sid: sidOf()
      });
    } catch (e) {}
  }

  /* 공개 MQTT 피드(trial-feed-2026) — 상담사 콘솔이 듣는 토픽. T1 완료 때만 mqtt 라이브러리를 지연 로드한다
     (첫 화면 로딩·리딩 속도에 영향 없게). 실패해도 조용히 넘어간다. */
  var mqttState = 0;   /* 0 없음, 1 로드 중, 2 준비 */
  var mqttQueue = [];
  function flushMqtt(){
    if (!window.mqtt || !window.HANITRANSPORT) return;
    var q = mqttQueue; mqttQueue = [];
    q.forEach(function(f){ try { f(); } catch (e) {} });
  }
  function loadScript(src, onload, onerror){
    var s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = onload; s.onerror = onerror;
    (document.head || document.documentElement).appendChild(s);
  }
  function ensureMqtt(cb){
    mqttQueue.push(cb);
    if (window.mqtt && window.HANITRANSPORT){ flushMqtt(); return; }
    if (mqttState === 1) return;
    mqttState = 1;
    var fail = function(){ mqttState = 0; mqttQueue = []; };
    if (window.HANITRANSPORT){
      loadScript(MQTT_SRC, function(){ mqttState = 2; flushMqtt(); }, fail);
      return;
    }
    loadScript(TRANSPORT_SRC, function(){
      loadScript(MQTT_SRC, function(){ mqttState = 2; flushMqtt(); }, fail);
    }, fail);
  }

  /* T1 4장 리딩 완료 — 시트(유형 뽑기) + MQTT(상담사 콘솔 'AI 타로' 이벤트).
     payload: { env, question, subject, cards:[{id,name,pos,label,verdict}], cardsText } */
  function logT1(o){
    try {
      if (!o) return;
      var env = (o.env === 'review' || o.env === 'prod') ? o.env : envOf();
      var q = clip(o.question, 200);
      var subj = clip(o.subject, 40);
      /* v69.6.0: 2027 첫 3개월 진단서(7장)까지 적재되게 7장 허용 · mode로 모드 구분(basic·mini·choice·y2027) */
      var mode = clip(o.mode || 'basic', 12).toLowerCase() || 'basic';
      var cards = [];
      (o.cards || []).slice(0, 7).forEach(function(c){
        if (!c) return;
        cards.push({
          id: clip(c.id, 24), name: clip(c.name, 40), pos: parseInt(c.pos, 10) || 0,
          label: clip(c.label, 10), verdict: clip(c.verdict, 8), extra: false
        });
      });
      var cardsText = clip(o.cardsText || cards.map(function(c){
        return (c.label || '카드') + ':' + c.name + (c.verdict ? '(' + c.verdict + ')' : '');
      }).join(' | '), 300);
      send({
        type: '뽑기', link: env === 'review' ? 'AI검수' : 'AI타로',
        ref: refOf(), referrer: clip(document.referrer || '', 300), device: deviceOf(),
        deck: '타로', subject: subj, question: q, cards: cardsText,
        mode: mode,
        uid: uidOf(), sid: sidOf()
      });
      var out = {
        app: 'hanitarot-ai', v: 1, kind: 'ai-reading', ai: true, env: env,
        sid: sidOf(), name: '', question: q, subject: subj,
        mode: mode,
        count: cards.length, cards: cards,
        ts: new Date().toISOString(),
        tz: (function(){ try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; } })()
      };
      ensureMqtt(function(){
        try {
          if (window.HANITRANSPORT && window.HANITRANSPORT.publish){
            window.HANITRANSPORT.publish(window.HANITRANSPORT.TRIAL_TOPIC || 'trial-feed-2026', JSON.stringify(out));
          }
        } catch (e) {}
      });
    } catch (e) {}
  }

  window.HAILOG = { visit: logVisit, t1: logT1, env: envOf, uid: uidOf, device: deviceOf };
  logVisit();
})();
