/* 공통: 다크 모드, 글 저장 뒤 임시 저장본 정리, 관리자 톱니바퀴, 검색창, 메뉴 서랍(1200px 미만), 이미지 라이트박스 */
(function () {
  'use strict';
  var root = document.documentElement;
  var side = document.querySelector('.side'); // 왼쪽 메뉴 (1200px 미만에서는 맨 위 줄)

  // 캔버스 그림을 /upload 로 올리고 주소를 돌려줌 (파비콘·작품 표지·프로필 사진)
  window.siteUploadCanvas = async function (canvas, type, quality, name, csrf) {
    var blob = await new Promise(function (r) { canvas.toBlob(r, type, quality); });
    if (!blob) throw new Error('그림을 바꾸지 못했습니다.');
    var fd = new FormData();
    fd.append('file', blob, name);
    fd.append('width', canvas.width); fd.append('height', canvas.height);
    var res = await fetch('/upload', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: fd });
    var j = {};
    try { j = await res.json(); } catch (e) { /* HTML 오류 화면 */ }
    if (!res.ok || !j.location) throw new Error(j.error || '업로드 실패');
    return j.location;
  };

  // ---------- 되돌릴 수 없는 버튼 확인 ----------
  // 지우기·로그아웃 같은 버튼: data-confirm 의 문구로 한 번 더 묻기
  // (콘텐츠 보안 정책 때문에 HTML 안의 onsubmit·onclick 은 실행되지 않으므로 여기서 처리)
  // 본문이 없는 화면(설정 등)에서도 동작해야 하므로, 아래 라이트박스의 "본문 없으면 끝" 보다 먼저 둠
  // (이 기기에서 로그아웃하는 버튼은 아래 "로그아웃" 쪽에서 남은 임시 저장본 안내와 함께 한 번에 물음)
  document.addEventListener('submit', function (e) {
    if (thisDeviceLogout(e)) return;
    var sub0 = submitterOf(e);
    var by = sub0 && sub0.dataset && sub0.dataset.confirm ? sub0 : e.target;
    var msg = by.dataset && by.dataset.confirm;
    if (!msg) return;
    // 이 화면에 고친 것이 있으면 같은 확인창에서 함께 알림 (확인창 뒤에 "나가시겠습니까?"가 또 뜨지 않게)
    var changed = pageChanged();
    if (!window.confirm(msg + (changed ? '\n\n이 화면에 저장하지 않은 내용이 있습니다. 계속하면 그 내용은 사라집니다.' : ''))) { e.preventDefault(); return; }
    if (changed) pause();
  });

  // ---------- 다크 모드 ----------
  var themeBtn = document.getElementById('theme-toggle');
  if (themeBtn) themeBtn.addEventListener('click', function () {
    var cur = root.getAttribute('data-theme') ||
      (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    var next = cur === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    themeBtn.setAttribute('aria-pressed', String(next === 'dark'));
    try { localStorage.setItem('theme', next); } catch (e) {}
  });
  // (화면 설정을 따로 고르지 않았으면 기기의 밝게/어둡게 설정을 따르므로, 그 설정이 바뀔 때도 버튼의 켜짐 표시를 맞춤)
  if (themeBtn && window.matchMedia) {
    var darkMq = window.matchMedia('(prefers-color-scheme: dark)');
    var onDark = function () { if (!root.getAttribute('data-theme')) themeBtn.setAttribute('aria-pressed', String(darkMq.matches)); };
    if (darkMq.addEventListener) darkMq.addEventListener('change', onDark); else if (darkMq.addListener) darkMq.addListener(onDark);
  }
  if (themeBtn) themeBtn.setAttribute('aria-pressed', String((root.getAttribute('data-theme') || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark'));

  // ---------- 글 저장이 끝났으면 편집기의 임시 저장본 지우기 ----------
  // 편집기(editor.js)는 저장 버튼을 누를 때 임시 저장본을 남겨 두고 표시만 해 둠.
  // 서버가 저장을 마치고 보낸 화면(주소 끝 #saved)에 도착했을 때만 지움 → 로그인이 끊겨 저장되지 않았으면 그대로 남음
  // (설정 화면은 주소 끝이 고르던 탭이라, 저장이 끝났다는 표시가 ?saved=1)
  var justSaved = location.hash === '#saved' || (location.pathname === '/settings' && /[?&]saved=1/.test(location.search));
  // 표시는 주소에서 감춤 (?saved=1 을 남겨 두면 나중에 뒤로 가기로 이 주소를 다시 열 때 "방금 저장함"으로 착각해 되살릴 내용을 지움)
  if (location.hash === '#saved') history.replaceState(null, '', location.pathname + location.search);
  else if (justSaved) history.replaceState(null, '', location.pathname + location.search.replace(/([?&])saved=1(&|$)/, function (m, a, b) { return b ? a : ''; }) + location.hash);
  try {
    var pend = JSON.parse(sessionStorage.getItem('draft-pending') || 'null');
    if (pend && justSaved && location.pathname === pend.done) {
      if (!/-$/.test(pend.prefix)) localStorage.removeItem(pend.prefix); // 프로필·설정·작품 정보 편집 (아래 siteUnsaved)
      localStorage.removeItem(pend.prefix + 'draft');
      localStorage.removeItem(pend.prefix + 'time');
      localStorage.removeItem(pend.prefix + 'fields'); // 제목·카테고리 등 (editor.js)
      localStorage.removeItem(pend.prefix + 'alive'); // 새 글 칸의 '쓰는 중·저장 예약' 표시 (editor.js)
      sessionStorage.removeItem('draft-pending');
      pend = null;
    } else if (pend && !(Date.now() - pend.at < 3600000)) { sessionStorage.removeItem('draft-pending'); pend = null; }
    // 되살리기용으로 남긴 입력(프로필·설정·작품 정보, 글의 제목·카테고리 등)은 남긴 지 1시간이 지나면 지움
    // (저장에 실패한 채 창을 닫은 것이 공용 PC 에 계속 남지 않게. 되살리기 표시는 탭마다 따로라, 다른 탭의 것도 시각으로만 판단.
    //  본문 임시 저장본은 편집기가 따로 관리)
    for (var i = localStorage.length - 1; i >= 0; i--) {
      var k = localStorage.key(i);
      if (!k || !(/^unsaved-/.test(k) || /^site-draft-.*-fields$/.test(k))) continue;
      var at = 0;
      try { at = (JSON.parse(localStorage.getItem(k)) || {}).at || 0; } catch (err) { /* 깨진 값 → 지움 */ }
      if (!(Date.now() - at < 3600000)) localStorage.removeItem(k);
    }
    // 본문 임시 저장본도 24시간(편집기가 되살려 주는 기간)이 지나면 지움: 다시 열지 않은 글의 것은 편집기가 지워 주지 않으므로
    for (var j = localStorage.length - 1; j >= 0; j--) {
      var tk = localStorage.key(j);
      // (새 글 화면의 '쓰는 중' 표시는 화면을 닫을 때 지우지만, 갑자기 꺼졌거나 저장 예약이 남은 것을 15분 뒤 정리. editor.js)
      if (tk && /^site-draft-new.*-alive$/.test(tk) && !(Date.now() - (parseInt(String(localStorage.getItem(tk)).split(':')[1], 10) || 0) < 900000)) { localStorage.removeItem(tk); continue; }
      if (!tk || !/^site-draft-.*-time$/.test(tk)) continue;
      if (!(Date.now() - (parseInt(localStorage.getItem(tk), 10) || 0) < 86400000)) {
        localStorage.removeItem(tk.replace(/-time$/, '-draft'));
        localStorage.removeItem(tk);
      }
    }
  } catch (e) { /* 저장 공간을 못 쓰는 브라우저 */ }

  // ---------- 이 기기에서 로그아웃: 이 브라우저에 남긴 글 임시 저장본·되살리기용 입력도 지움 (PC방 같은 공용 PC 대비) ----------
  // (문 아이콘, 설정의 "이 기기 포함 모두 로그아웃". "다른 모든 기기에서 로그아웃"은 이 기기 로그인이 남으므로 지우지 않음)
  //  1. 누를 때: 저장하지 않은 내용이 있으면 먼저 묻고, 이 탭의 임시 저장을 끔 (지우지는 않음 — 로그아웃이 실패할 수도 있으므로)
  //  2. 서버가 로그아웃을 마치면 표시 쿠키(site_bye)를 줌 → 다음 화면에서 임시 저장본 등을 지우고 같은 브라우저의 다른 탭에도 알림
  //     (쿠키는 서버 응답으로만 생기므로 링크만으로는 일어나지 않고, 로그아웃이 실패하면 아무것도 지우지 않음)
  // 같은 브라우저의 탭끼리 주고받는 통로 (보낸 쪽 자신은 받지 않음)
  var bc = null;
  try { bc = new BroadcastChannel('site'); } catch (err) { /* 지원하지 않는 브라우저 */ }
  var formChanged = false; // 프로필·설정·작품 정보 편집 화면에서 고친 것이 있는지 (siteUnsaved 가 표시)
  window.siteChanged = []; // 화면마다 "고친 것이 있는지" 알려 주는 함수들 (siteUnsaved·editor.js 가 넣음: 누르기만 하는 편집도 포함)
  function pageChanged() {
    if (formChanged) return true;
    if (window.tinymce && tinymce.get().some(function (ed) { try { return ed.isDirty(); } catch (err) { return false; } })) return true;
    return window.siteChanged.some(function (f) { try { return f(); } catch (err) { return false; } });
  }
  /** 이 브라우저에 남아 있는 글 임시 저장본·되살리기용 입력 수 (로그아웃하면 함께 지워짐) */
  function leftDrafts(except) {
    var n = 0;
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k === except) continue;
        if (k && ((/^site-draft-.*-draft$/.test(k) && localStorage.getItem(k)) || /^unsaved-/.test(k))) n++;
      }
    } catch (err) { /* 저장 공간을 못 쓰는 브라우저 */ }
    return n;
  }
  /** 이 저장(submit)을 일으킨 버튼 (예전 브라우저에는 e.submitter 가 없어, 그때는 지금 눌린(초점이 있는) 그 양식의 버튼으로) */
  function submitterOf(e) {
    if (e.submitter) return e.submitter;
    // (예전 Safari 는 버튼을 눌러도 초점을 주지 않으므로, 방금 누른 버튼을 따로 기억해 둔 것을 먼저 씀)
    if (lastBtn && lastBtn.form === e.target && Date.now() - lastBtnAt < 1500) return lastBtn;
    var a = document.activeElement;
    return a && a.form === e.target && a.type === 'submit' ? a : null;
  }
  var lastBtn = null, lastBtnAt = 0;
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('button, input[type=submit]') : null;
    if (b && b.form && b.type !== 'button' && b.type !== 'reset') { lastBtn = b; lastBtnAt = Date.now(); }
  }, true);
  function thisDeviceLogout(e) {
    var act = e.target && e.target.getAttribute && e.target.getAttribute('action');
    var sub = submitterOf(e);
    return act === '/logout' || (act === '/settings/logout-all' && !!sub && sub.name === 'keep_this' && sub.value === '0');
  }
  var resumeTimer = 0;
  document.addEventListener('submit', function (e) {
    if (e.defaultPrevented || !thisDeviceLogout(e)) return;
    var sub1 = submitterOf(e);
    var by = sub1 && sub1.dataset.confirm ? sub1 : e.target;
    var ask = [];
    if (by.dataset && by.dataset.confirm) ask.push(by.dataset.confirm);
    var changed = pageChanged();
    if (changed) ask.push('이 화면에 저장하지 않은 내용이 있습니다. 로그아웃하면 이 내용은 사라집니다.');
    // (이 화면 글의 임시 저장본은 바로 위 "저장하지 않은 내용"과 같은 글이므로 두 번 세지 않음)
    var wf = document.getElementById('write-form');
    var left = leftDrafts(changed && wf && wf.dataset.draftKey ? wf.dataset.draftKey + '-draft' : null);
    if (left) ask.push('이 브라우저에 남아 있는 글 임시 저장본·저장하지 못한 내용(' + left + '개)도 함께 지워집니다.');
    if (ask.length && !window.confirm(ask.join('\n\n') + (by.dataset && by.dataset.confirm ? '' : '\n\n로그아웃할까요?'))) { e.preventDefault(); return; }
    pause();
    keepPrefs();
    // 같은 브라우저의 다른 탭에 "로그아웃하는 중"이라고 미리 알림: 다음 화면이 뜨기 전에 이 창을 닫아도,
    // 다른 탭이 서버의 로그아웃 표시(site_bye 쿠키)가 생기는 것을 보고 스스로 임시 저장을 멈추게 (아래)
    try { if (bc) bc.postMessage('logout-pending'); } catch (err) { /* 무시 */ }
  });
  // 이 화면에서 고친 것(제목·카테고리, 프로필·설정·작품 정보, 누르기만 하는 편집 포함)이 있는데 떠나려 하면 물음
  // (본문은 편집기가 따로 물음. 저장하러 떠날 때·로그아웃하러 떠날 때는 묻지 않음)
  var leaving = false;
  window.addEventListener('beforeunload', function (e) {
    if (leaving) return;
    var changed = formChanged || window.siteChanged.some(function (f) { try { return f(); } catch (err) { return false; } });
    if (changed) { e.preventDefault(); e.returnValue = ''; }
  });
  // 로그아웃하면 서버가 이 사이트의 브라우저 저장 공간을 통째로 비움(Clear-Site-Data: 다음 화면이 뜨지 않아도 지워지게)
  // → 화면 설정(다크 모드·사진 넣기 방식)만 잠깐 쿠키로 옮겨 두었다가 다음 화면에서 되돌림
  var PREFS = ['theme', 'imgMode', 'nvFont']; // 다크 모드·사진 넣기 방식·소설 글자 크기
  function keepPrefs() {
    try {
      var v = {};
      PREFS.forEach(function (k) { var x = localStorage.getItem(k); if (x) v[k] = x; });
      document.cookie = 'site_keep=' + encodeURIComponent(JSON.stringify(v)) + '; Path=/; Max-Age=120; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    } catch (err) { /* 저장 공간을 못 쓰는 브라우저 */ }
  }
  var keep = /(?:^|;\s*)site_keep=([^;]*)/.exec(document.cookie);
  if (keep) {
    document.cookie = 'site_keep=; Path=/; Max-Age=0; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    try {
      var kv = JSON.parse(decodeURIComponent(keep[1])) || {};
      PREFS.forEach(function (k) { if (typeof kv[k] === 'string' && kv[k].length < 20 && !localStorage.getItem(k)) localStorage.setItem(k, kv[k]); });
      if (kv.theme === 'dark' || kv.theme === 'light') root.setAttribute('data-theme', localStorage.getItem('theme') || kv.theme);
    } catch (err) { /* 깨진 값 → 무시 */ }
  }
  /**
   * 로그아웃하러 떠나는 동안: 편집기가 "저장 안 됨"으로 남아 떠날 때 다시 묻거나 임시 저장본을 새로 쓰지 않게 함
   * (편집기 자동 저장은 "저장 안 됨"일 때만 저장함). 로그아웃은 서버가 마친 뒤 다음 화면에서 정리(아래 site_bye).
   * Esc·중지 등으로 떠나지 못하고 이 화면에 남으면 15초 뒤 원래대로 (자동 저장·떠날 때 묻기가 다시 동작)
   */
  var paused = [];
  function pause() {
    leaving = true;
    if (window.siteEditorStop) window.siteEditorStop();
    if (window.tinymce) tinymce.get().forEach(function (ed) { try { if (ed.isDirty()) { paused.push(ed); ed.setDirty(false); } } catch (err) { /* 편집기가 이미 닫힘 */ } });
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(resume, 15000);
    // 떠나지 않고 이 화면에서 다시 무언가 하면(키·입력·누름) 바로 원래대로 → 그 뒤에 고친 것이 경고 없이 사라지지 않게
    setTimeout(function () { if (leaving) ['keydown', 'input', 'pointerdown'].forEach(function (t) { document.addEventListener(t, resumeOnce, true); }); }, 0);
  }
  function resumeOnce() { if (leaving) resume(); }
  /** 멈춰 둔 편집기를 다시 "저장 안 됨"으로 (떠나지 않고 남았거나, 그사이 다른 탭에서 로그아웃해 이 탭의 글을 지켜야 할 때) */
  function resume() {
    leaving = false;
    ['keydown', 'input', 'pointerdown'].forEach(function (t) { document.removeEventListener(t, resumeOnce, true); });
    clearTimeout(resumeTimer);
    paused.forEach(function (ed) { try { ed.setDirty(true); } catch (err) { /* 편집기가 이미 닫힘 */ } });
    paused = [];
  }
  window.addEventListener('pagehide', function () { clearTimeout(resumeTimer); });
  /**
   * 다른 탭에서 로그아웃함 → 이 탭의 임시 저장을 모두 끔: 편집기 자동 저장(20초마다·떠날 때)·HTML 탭·제목 등·프로필/설정 되살리기용 입력
   * 화면의 글은 "저장 안 됨" 상태로 두어 창을 닫을 때 경고는 남김
   */
  function draftsOff() {
    window.siteDraftsOff = true; // editor.js·siteUnsaved 가 직접 쓰는 곳도 이 표시를 보고 쓰지 않음
    if (window.siteEditorStop) window.siteEditorStop(); // HTML 탭에서 편집기로 옮겨 넣기 대기 중이면 취소 (editor.js)
    if (!window.tinymce) return;
    tinymce.get().forEach(window.siteDraftsHook);
  }
  /** 편집기 하나의 임시 저장을 끔. 아직 뜨지 않은 편집기는 뜰 때 editor.js 가 부름 */
  window.siteDraftsHook = function (ed) {
    try {
      // 편집기 자동 저장은 저장한 직후 StoreDraft 를 알림 → 바로 지움 (자동 저장 타이머는 밖에서 끌 수 없으므로)
      if (ed.plugins.autosave && !ed.siteDraftsOff) { ed.siteDraftsOff = true; ed.on('StoreDraft', function () { ed.plugins.autosave.removeDraft(false); }); }
    } catch (err) { /* 편집기가 이미 닫힘 */ }
  };
  /** 이 브라우저에 남긴 글 임시 저장본·되살리기용 입력·소설 읽던 곳(비공개 회차 제목이 들어 있을 수 있음)을 지움 */
  function clearDrafts() {
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        if (k && (/^site-draft-/.test(k) || /^unsaved-/.test(k) || /^nv:/.test(k))) localStorage.removeItem(k);
      }
      sessionStorage.removeItem('draft-pending');
    } catch (err) { /* 저장 공간을 못 쓰는 브라우저 */ }
  }
  if (/(?:^|;\s*)site_bye=1(?:;|$)/.test(document.cookie)) {
    document.cookie = 'site_bye=; Path=/; Max-Age=0; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    clearDrafts();
    // 다른 탭에 알림 (아래). 알린 뒤 바로 지움 (값을 남겨 둘 필요 없음: 다른 탭은 바뀐 순간의 값으로 받음)
    try { localStorage.setItem('site-logout', String(Date.now())); localStorage.removeItem('site-logout'); } catch (err) { /* 저장 공간을 못 쓰는 브라우저 */ }
  }
  // 다른 탭에서 로그아웃함 → 이 탭도 임시 저장을 끄고 남은 임시 저장본을 지움.
  // 이 탭의 글은 화면에 그대로 두고 "저장되지 않음" 상태도 남김 → 창을 닫으려 하면 경고가 뜨고, 필요하면 내용을 복사해 둘 수 있음
  window.addEventListener('storage', function (e) {
    if (e.key === 'site-logout' && e.newValue) otherTabLoggedOut();
  });
  // 다른 탭이 "로그아웃하는 중"이라고 알려 오면, 서버의 로그아웃 표시(site_bye 쿠키)가 생기는지 15초 동안 지켜봄
  // (그 탭이 다음 화면을 띄우기 전에 닫혀도 이 탭이 알아채게. 로그아웃이 실패하면 표시가 생기지 않으므로 아무것도 하지 않음)
  if (bc) {
    bc.onmessage = function (e) {
      if (e.data !== 'logout-pending') return;
      var until = Date.now() + 15000;
      var watch = setInterval(function () {
        if (/(?:^|;\s*)site_bye=1(?:;|$)/.test(document.cookie)) { clearInterval(watch); otherTabLoggedOut(); }
        else if (Date.now() > until) clearInterval(watch);
      }, 300);
    };
  }
  function otherTabLoggedOut() {
    if (window.siteDraftsOff) return; // (이미 함)
    var hadEditor = !!(window.tinymce && tinymce.get().length) || !!document.querySelector('#write-form, #profile-form, #settings-form, #series-form');
    resume(); // (이 탭에서 로그아웃을 눌렀다 취소한 직후라면 글을 다시 "저장 안 됨"으로: 창을 닫을 때 경고가 뜨게)
    draftsOff();
    clearDrafts();
    if (hadEditor && !document.querySelector('.logout-note')) {
      var note = document.createElement('p');
      // (좁은 화면에서 편집기가 있으면 화면에 붙이지 않음: 편집기 도구 막대가 붙는 자리와 겹치므로)
      note.className = 'notice logout-note' + (document.querySelector('.tox-tinymce, #write-form') ? ' with-editor' : '');
      note.setAttribute('role', 'alert');
      note.textContent = '다른 탭에서 로그아웃해서 이 화면에서는 저장할 수 없습니다(임시 저장도 멈춤). 필요하면 내용을 복사해 두세요. ';
      var close = document.createElement('button');
      close.type = 'button';
      close.className = 'logout-note-close';
      close.setAttribute('aria-label', '안내 닫기');
      close.textContent = '×';
      close.addEventListener('click', function () { note.remove(); });
      note.appendChild(close);
      var main = document.querySelector('main');
      if (main) main.insertBefore(note, main.firstChild);
    }
  }
  // 다른 탭에서 로그아웃한 뒤 이 탭의 편집 화면에서 저장을 누르면: 보내지 않고 알림
  // (보내면 로그인 화면으로 가거나 "화면이 오래됨" 오류가 나는데, 임시 저장도 꺼져 있어 쓰던 내용을 되살릴 수 없음)
  document.addEventListener('submit', function (e) {
    if (!window.siteDraftsOff || !e.target || !e.target.matches || !e.target.matches('#write-form, #profile-form, #settings-form, #series-form')) return;
    e.preventDefault();
    e.stopPropagation();
    alert('다른 탭에서 로그아웃해서 이 화면에서는 저장할 수 없습니다.\n\n쓰던 내용을 복사해 둔 뒤, 다시 로그인하고 이 화면을 새로고침해 주세요.');
  }, true);

  // ---------- 저장하지 못한 입력 되살리기 (프로필·설정·작품 정보 편집. 글쓰기는 editor.js) ----------
  // 저장을 누를 때 입력한 내용(collect)을 이 브라우저에 남겨 두고, 저장이 끝난 화면(done)에 도착하면 위에서 지움.
  // 로그인이 끊겨 저장되지 못했으면, 같은 편집 화면을 다시 열 때(1시간 안) 되살리고(apply) 알려 줌
  window.siteUnsaved = function (form, key, done, collect, apply) {
    var store = 'unsaved-' + key;
    var restoredNow = false;
    var first = '';
    try { first = JSON.stringify(collect()); } catch (e) { /* 아래에서 비교하지 않음 */ }
    try {
      var p = JSON.parse(sessionStorage.getItem('draft-pending') || 'null');
      var saved = JSON.parse(localStorage.getItem(store) || 'null');
      saved = saved && saved.data;
      // 서버가 입력 오류로 다시 그린 화면이면 보낸 내용이 이미 화면에 있으므로 되살리지 않음
      // (그 편집 화면의 오류만 봄: 설정의 비밀번호 변경 오류 같은 다른 칸의 오류는 상관없음)
      var page = form.closest('.form-page');
      var pageErr = page && Array.prototype.some.call(page.children, function (el) { return el.classList.contains('error'); });
      // (입력 오류로 되돌아온 화면의 내용은 아직 저장되지 않은 것 → 떠날 때·로그아웃할 때 묻게)
      // (data-fresh: 서버가 보낸 내용이 아니라 저장된 내용으로 다시 그린 화면 — 프로필의 "스크립트가 꺼짐" 오류 등)
      if (pageErr && !page.hasAttribute('data-fresh')) restoredNow = true;
      if (p && p.prefix === store && pageErr) sessionStorage.removeItem('draft-pending');
      else if (p && p.prefix === store && Date.now() - p.at < 3600000 && saved) {
        sessionStorage.removeItem('draft-pending'); // 한 번만 (그만두고 나중에 다시 열 때마다 되살리지 않게. 다시 저장하면 새로 남김)
        apply(saved);
        restoredNow = true;
        var note = document.createElement('p');
        note.className = 'notice';
        note.setAttribute('role', 'status');
        form.insertBefore(note, form.firstChild);
        // (빈 알림 칸을 먼저 넣고 조금 뒤 글을 채움: 화면 읽기 프로그램이 "바뀐 내용"으로 읽어 주게)
        setTimeout(function () { note.textContent = '저장하지 못한 내용(로그인이 끊겼거나 화면이 오래된 경우 등)을 되살렸습니다. 확인한 뒤 다시 저장하세요.'; }, 100);
      }
    } catch (e) { /* 저장 공간을 못 쓰거나 남겨 둔 내용이 깨짐 → 되살리지 않음 */ }
    if (restoredNow) formChanged = true; // 되살린 내용은 아직 저장되지 않음
    form.addEventListener('input', function () { formChanged = true; });
    form.addEventListener('change', function () { formChanged = true; });
    // 항목 추가·지우기·순서 바꾸기처럼 누르기만 하는 편집도 "고친 것"으로 봄 (처음 연 때의 내용과 비교)
    var sent = false;
    window.siteChanged.push(function () { return !sent && !!first && JSON.stringify(collect()) !== first; });
    form.addEventListener('submit', function (e) {
      if (e.defaultPrevented) return;
      formChanged = false;
      sent = true;
      window.addEventListener('pageshow', function () { sent = false; }, { once: true });
      if (window.siteDraftsOff) return; // 로그아웃한 뒤에는 이 브라우저에 남기지 않음
      try {
        localStorage.setItem(store, JSON.stringify({ at: Date.now(), data: collect() })); // at: 1시간 지나면 위에서 지움
        sessionStorage.setItem('draft-pending', JSON.stringify({ prefix: store, done: done, at: Date.now() }));
      } catch (err) { /* 저장 공간을 못 쓰면 되살리기만 안 됨 */ }
    });
  };
  /** 이름이 붙은 입력 칸 값 모으기·되살리기 (except: 빼 둘 이름들) */
  window.siteUnsaved.fields = function (form, except) {
    var v = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || except.indexOf(el.name) >= 0 || el.type === 'file' || el.type === 'password' || el.type === 'submit' || el.type === 'button') return;
      if (el.type === 'checkbox') v[el.name] = el.checked;
      else if (el.type === 'radio') { if (el.checked) v[el.name] = el.value; }
      else v[el.name] = el.value;
    });
    return v;
  };
  window.siteUnsaved.fill = function (form, v) {
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || !(el.name in v) || el.type === 'file' || el.type === 'password') return;
      if (el.type === 'checkbox') el.checked = !!v[el.name];
      else if (el.type === 'radio') el.checked = el.value === v[el.name];
      else el.value = v[el.name];
      el.dispatchEvent(new Event('input', { bubbles: true })); // 미리보기·색 고르기 칸 등이 따라 바뀌게
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  // ---------- 관리자 톱니바퀴 ----------
  // 처음 누르면 아래로 문 아이콘(이 브라우저에서 로그아웃)이 펼쳐지고, 펼친 상태에서 한 번 더 누르면 관리자 페이지로.
  // 바깥을 누르거나 Esc 를 누르면 접힘. 스크립트가 없으면 톱니바퀴는 그냥 관리자 페이지 링크
  var gear = document.getElementById('admin-gear');
  var drop = document.getElementById('admin-drop');
  if (gear && drop) {
    var setDrop = function (open) {
      drop.hidden = !open;
      gear.setAttribute('aria-expanded', String(open));
      if (side) side.classList.toggle('drop-open', open);
    };
    gear.addEventListener('click', function (e) {
      if (!drop.hidden || e.ctrlKey || e.metaKey || e.shiftKey) return; // 펼친 상태(또는 새 탭으로 열기)면 그대로 이동
      e.preventDefault();
      setDrop(true);
    });
    document.addEventListener('click', function (e) { if (!drop.hidden && !e.target.closest('#admin-menu')) setDrop(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !drop.hidden) { setDrop(false); gear.focus(); } });
    // 뒤로 가기로 돌아왔을 때 펼친 채로 남아 있지 않게
    window.addEventListener('pageshow', function () { setDrop(false); });
  }

  // ---------- 우클릭 금지 글 (글쓰기 화면의 "우클릭 금지") ----------
  // 방문자에게는 글 머리·본문에서 우클릭 메뉴·드래그(글자 선택·사진 끌기)·복사를 막음. 관리자 화면에는 표시(data-no-copy)가 없음
  var guarded = document.querySelector('[data-no-copy]');
  var guard = function (el) {
    ['contextmenu', 'selectstart', 'dragstart', 'copy', 'cut'].forEach(function (type) {
      el.addEventListener(type, function (e) { e.preventDefault(); });
    });
  };
  if (guarded) guard(guarded); // 사진을 크게 보는 창(아래 라이트박스)에도 같은 막기를 걺

  // ---------- 검색 ----------
  var searchBtn = document.getElementById('search-toggle');
  var searchBar = document.querySelector('.search-bar');
  if (searchBtn && searchBar) {
    // 닫힘 표시(closed)는 서버가 붙여 둠 (검색어가 있는 화면이면 열린 채로)
    var syncSearch = function () { searchBtn.setAttribute('aria-expanded', String(!searchBar.classList.contains('closed'))); };
    syncSearch();
    searchBtn.addEventListener('click', function () {
      searchBar.classList.toggle('closed');
      syncSearch();
      if (!searchBar.classList.contains('closed')) searchBar.querySelector('input').focus();
    });
  }

  // ---------- 메뉴 서랍 (1200px 미만: ☰ 를 누르면 맨 위 줄 바로 아래에서 왼쪽 서랍이 열림) ----------
  var sideBtn = document.getElementById('side-toggle');
  var dim = document.querySelector('.side-dim');
  if (sideBtn && side && dim) {
    // 서랍·어두운 막은 맨 위 줄(.side)의 아래 끝에서 시작 → 스크롤 위치에 따라 그 높이를 잼
    var measureTop = function () {
      document.body.style.setProperty('--drawer-top', Math.max(0, side.getBoundingClientRect().bottom) + 'px');
    };
    var setOpen = function (open) {
      if (open) measureTop();
      document.body.classList.toggle('side-open', open);
      dim.hidden = !open;
      sideBtn.setAttribute('aria-expanded', String(open));
      sideBtn.setAttribute('aria-label', open ? '메뉴 닫기' : '메뉴 열기');
    };
    sideBtn.addEventListener('click', function () { setOpen(!document.body.classList.contains('side-open')); });
    dim.addEventListener('click', function () { setOpen(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && document.body.classList.contains('side-open')) setOpen(false); });
    // 연 채로 스크롤하면 맨 위 줄 위치가 바뀌므로 서랍 시작 높이를 다시 잼
    window.addEventListener('scroll', function () {
      if (document.body.classList.contains('side-open')) measureTop();
    }, { passive: true });
    // 서랍을 연 채 화면을 넓히면(1200px 이상) 닫힘 상태로 정리
    var wideMq = window.matchMedia('(min-width: 1200px)');
    var onWide = function (m) { if (m.matches) setOpen(false); };
    if (wideMq.addEventListener) wideMq.addEventListener('change', onWide); else if (wideMq.addListener) wideMq.addListener(onWide); // (예전 Safari)
  }

  // ---------- 색 입력칸 (설정·프로필 편집): 색 고르기 ↔ 색상 코드 맞추기, 기본값으로 ----------
  function normHex(v) {
    var s = String(v || '').trim().replace(/^#/, '').toLowerCase();
    if (/^[0-9a-f]{3}$/.test(s)) s = s.replace(/(.)/g, '$1$1');
    return /^[0-9a-f]{6}$/.test(s) ? '#' + s : '';
  }
  function syncPreview() {
    var prev = document.querySelector('[data-pf-preview]');
    if (!prev) return;
    var soft = normHex((document.querySelector('[data-pf-color="soft"]') || {}).value);
    var ink = normHex((document.querySelector('[data-pf-color="ink"]') || {}).value);
    if (soft) prev.style.setProperty('--pf-soft', soft);
    if (ink) prev.style.setProperty('--pf-ink', ink);
  }
  document.querySelectorAll('[data-color-field]').forEach(function (box) {
    var pick = box.querySelector('[data-color-pick]');
    var code = box.querySelector('[data-color-code]');
    var set = function (hex) { pick.value = hex; code.value = hex.toUpperCase(); code.classList.remove('bad'); syncPreview(); };
    pick.addEventListener('input', function () { set(pick.value); });
    code.addEventListener('input', function () {
      var hex = normHex(code.value);
      code.classList.toggle('bad', !hex && code.value.trim() !== '');
      if (hex) { pick.value = hex; syncPreview(); }
    });
    code.addEventListener('blur', function () { var hex = normHex(code.value); if (hex) set(hex); });
    box.querySelector('[data-color-reset]').addEventListener('click', function () { set(box.dataset.default); });
  });
  // 잘못된 색상 코드가 있으면 저장하지 않고 알려 줌
  document.querySelectorAll('form').forEach(function (f) {
    if (!f.querySelector('[data-color-field]')) return;
    f.addEventListener('submit', function (e) {
      var bad = f.querySelector('[data-color-code].bad');
      if (bad) { e.preventDefault(); e.stopImmediatePropagation(); bad.dispatchEvent(new Event('invalid')); bad.focus(); alert('색상 코드는 #7044C4 처럼 # 뒤에 6자리(0~9, A~F)로 입력해 주세요.'); }
    }, true);
  });

  // ---------- 맨 위로 버튼 (아래로 어느 정도 내려가면 오른쪽 아래에 나타남) ----------
  var topBtn = document.createElement('button');
  topBtn.type = 'button';
  topBtn.className = 'to-top';
  topBtn.setAttribute('aria-label', '맨 위로');
  topBtn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>';
  document.body.appendChild(topBtn);
  var ticking = false;
  function syncTop() {
    ticking = false;
    topBtn.classList.toggle('show', window.scrollY > Math.max(600, window.innerHeight));
  }
  window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(syncTop); } }, { passive: true });
  topBtn.addEventListener('click', function () {
    var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  });
  syncTop();

  // ---------- 라이트박스 (본문 이미지 클릭 → 크게 보기, ←/→ 또는 스와이프로 넘기기) ----------
  var entry = document.querySelector('.entry');
  if (!entry) return;

  var box, boxImg, counter, list = [], idx = 0, zoomed = false;

  function build() {
    box = document.createElement('div');
    box.className = 'lightbox';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', '사진 크게 보기');
    box.innerHTML =
      '<button type="button" class="lb-close" aria-label="닫기">×</button>' +
      '<button type="button" class="lb-prev" aria-label="이전 이미지">‹</button>' +
      '<div class="lb-stage"><img alt=""></div>' +
      '<button type="button" class="lb-next" aria-label="다음 이미지">›</button>' +
      '<span class="lb-count" aria-live="polite"></span>';
    document.body.appendChild(box);
    // 우클릭 금지 글: 크게 보는 창은 글 밖(body)에 붙으므로 따로 막음 (우클릭 저장·끌어 옮기기·휴대폰 길게 눌러 저장)
    if (guarded) { box.setAttribute('data-no-copy', ''); guard(box); }
    boxImg = box.querySelector('img');
    counter = box.querySelector('.lb-count');

    box.addEventListener('click', function (e) {
      if (e.target === boxImg) { zoomed = !zoomed; box.classList.toggle('zoomed', zoomed); return; }
      if (e.target.closest('.lb-prev')) return go(-1);
      if (e.target.closest('.lb-next')) return go(1);
      close();
    });

    var sx = 0, sy = 0;
    box.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) return;
      sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    }, { passive: true });
    box.addEventListener('touchend', function (e) {
      if (zoomed || !e.changedTouches.length) return;
      var dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
    });
  }

  function show() {
    var img = list[idx];
    boxImg.src = img.currentSrc || img.src;
    boxImg.alt = img.alt || '';
    counter.textContent = list.length > 1 ? (idx + 1) + ' / ' + list.length : '';
    box.classList.toggle('single', list.length < 2);
    zoomed = false;
    box.classList.remove('zoomed');
  }
  function go(d) { idx = (idx + d + list.length) % list.length; show(); }

  /** 접힌(닫힌) 접기 영역 안에 있는 이미지인지 (펼쳐 둔 영역의 이미지는 넘기기에 포함) */
  function inClosedFold(img) {
    for (var d = img.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) {
      if (!d.open) return true;
    }
    return false;
  }

  function open(img, byKey) {
    if (!box) build();
    list = Array.prototype.filter.call(entry.querySelectorAll('img'), function (i) {
      return !i.closest('a') && (i === img || !inClosedFold(i));
    });
    idx = Math.max(0, list.indexOf(img));
    show();
    box.classList.add('open');
    document.body.style.overflow = 'hidden';
    // 키보드·화면 읽기 프로그램: 창 안의 닫기 버튼으로 초점을 옮기고, 키보드로 열었으면 닫을 때 보던 사진으로
    // (마우스·손가락으로 연 경우엔 사진에 초점을 돌려주지 않음: 그러면 Space 로 화면을 내리려다 사진이 다시 열림)
    lastFocus = img;
    openedByKey = !!byKey;
    var cb = box.querySelector('.lb-close');
    if (cb) cb.focus({ preventScroll: true });
  }
  var lastFocus = null, openedByKey = false;
  function close() {
    box.classList.remove('open');
    document.body.style.overflow = '';
    boxImg.removeAttribute('src');
    // 초점은 마지막으로 보던 사진으로 (←/→ 로 넘겼으면 그 사진. 접힌 영역 안이라 초점을 줄 수 없으면 처음 연 사진)
    var back = list[idx] && list[idx].offsetParent !== null ? list[idx] : lastFocus;
    if (openedByKey && back && back.focus && document.contains(back)) back.focus({ preventScroll: true });
    if (document.activeElement && box.contains(document.activeElement)) document.activeElement.blur(); // (숨겨진 닫기 버튼에 초점이 남지 않게)
    lastFocus = null;
  }

  entry.addEventListener('click', function (e) {
    var img = e.target.closest('img');
    if (!img || img.closest('a')) return;
    if (img.closest('summary')) e.preventDefault(); // 접기 제목 속 사진: 크게 보면서 접기 영역까지 열고 닫히지 않게
    open(img);
  });
  // 키보드로도 열 수 있게: 본문 사진(링크가 걸린 것은 빼고)에 Tab 으로 초점이 가고, Enter·Space 로 크게 보기.
  // (접힌 접기 영역 안의 사진은 화면에 없으므로 브라우저가 알아서 건너뜀. 연 뒤에는 ←/→ 로 넘기므로 사진마다 Tab 을 누를 필요 없음)
  Array.prototype.forEach.call(entry.querySelectorAll('img'), function (img) {
    if (img.closest('a')) return;
    img.tabIndex = 0;
    img.setAttribute('role', 'button');
    img.setAttribute('aria-label', (img.alt ? img.alt + ' — ' : '') + '사진 크게 보기');
  });
  entry.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    var img = e.target;
    if (!img || img.tagName !== 'IMG' || img.closest('a')) return;
    e.preventDefault(); // (Space 로 화면이 내려가지 않게)
    open(img, true);
  });
  document.addEventListener('keydown', function (e) {
    if (!box || !box.classList.contains('open')) return;
    if (e.key === 'Tab') { // 초점이 창 뒤의 페이지로 빠져나가지 않게, 창 안의 버튼들 사이에서만 돎
      var btns = Array.prototype.filter.call(box.querySelectorAll('button'), function (x) { return x.offsetParent !== null; });
      if (!btns.length) { e.preventDefault(); return; }
      var at = btns.indexOf(document.activeElement);
      e.preventDefault();
      btns[(at + (e.shiftKey ? -1 : 1) + btns.length) % btns.length].focus();
      return;
    }
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
  });
})();
