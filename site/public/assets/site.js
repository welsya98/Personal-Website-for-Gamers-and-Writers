/* 공통: 다크 모드, 임시 저장본 정리, 로그아웃, 관리자 메뉴, 검색, 메뉴 서랍, 라이트박스 */
(function () {
  'use strict';
  var root = document.documentElement;
  var side = document.querySelector('.side');

  window.siteUploadCanvas = async function (canvas, type, quality, name, csrf) {
    var blob = await new Promise(function (r) { canvas.toBlob(r, type, quality); });
    if (!blob) throw new Error('이미지를 변환하지 못했습니다.');
    var fd = new FormData();
    fd.append('file', blob, name);
    fd.append('width', canvas.width); fd.append('height', canvas.height);
    var res = await fetch('/upload', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: fd });
    var j = {};
    try { j = await res.json(); } catch (e) { /* 무시 */ }
    if (!res.ok || !j.location) throw new Error(j.error || '업로드 실패');
    return j.location;
  };

  // ---------- 되돌릴 수 없는 버튼 확인 ----------
  // CSP 때문에 HTML 안의 onsubmit·onclick 은 실행되지 않으므로 여기서 data-confirm 처리
  // 본문이 없는 화면에서도 동작해야 하므로 라이트박스의 "본문 없으면 끝" 보다 먼저 둠
  document.addEventListener('submit', function (e) {
    if (thisDeviceLogout(e)) return;
    var sub0 = submitterOf(e);
    var by = sub0 && sub0.dataset && sub0.dataset.confirm ? sub0 : e.target;
    var msg = by.dataset && by.dataset.confirm;
    if (!msg) return;
    var changed = pageChanged();
    if (!window.confirm(msg
      + (changed ? '\n\n등록·저장하지 않은 내용이 있습니다. 계속하면 입력한 내용이 사라집니다.' : ''))) {
      e.preventDefault(); return;
    }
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
  if (themeBtn && window.matchMedia) {
    var darkMq = window.matchMedia('(prefers-color-scheme: dark)');
    var onDark = function () {
      if (!root.getAttribute('data-theme')) themeBtn.setAttribute('aria-pressed', String(darkMq.matches));
    };
    if (darkMq.addEventListener) darkMq.addEventListener('change', onDark);
    else if (darkMq.addListener) darkMq.addListener(onDark);
  }
  if (themeBtn) themeBtn.setAttribute('aria-pressed', String((root.getAttribute('data-theme')
    || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
    === 'dark'));

  // ---------- 글 저장이 끝났으면 임시 저장본 지우기 ----------
  // 서버가 저장을 마친 화면(#saved, 설정은 ?saved=1)에서만 지움: 로그인이 끊겨 실패했으면 남김
  var justSaved = location.hash === '#saved'
    || (location.pathname === '/settings' && /[?&]saved=1/.test(location.search));
  // 표시를 주소에서 감춤: 뒤로 가기로 다시 열 때 "방금 저장함"으로 착각하지 않게
  if (location.hash === '#saved') history.replaceState(null, '', location.pathname + location.search);
  else if (justSaved) history.replaceState(null, '', location.pathname
    + location.search.replace(/([?&])saved=1(&|$)/, function (m, a, b) { return b ? a : ''; }) + location.hash);
  try {
    var pend = JSON.parse(sessionStorage.getItem('draft-pending') || 'null');
    if (pend && justSaved && location.pathname === pend.done) {
      if (!/-$/.test(pend.prefix)) localStorage.removeItem(pend.prefix);
      localStorage.removeItem(pend.prefix + 'draft');
      localStorage.removeItem(pend.prefix + 'time');
      localStorage.removeItem(pend.prefix + 'fields');
      localStorage.removeItem(pend.prefix + 'alive');
      sessionStorage.removeItem('draft-pending');
      pend = null;
    } else if (pend && !(Date.now() - pend.at < 3600000)) { sessionStorage.removeItem('draft-pending'); pend = null; }
    for (var i = localStorage.length - 1; i >= 0; i--) {
      var k = localStorage.key(i);
      if (!k || !(/^unsaved-/.test(k) || /^site-draft-.*-fields$/.test(k))) continue;
      var at = 0;
      try { at = (JSON.parse(localStorage.getItem(k)) || {}).at || 0; } catch (err) { /* 깨진 값 → 지움 */ }
      if (!(Date.now() - at < 3600000)) localStorage.removeItem(k);
    }
    for (var j = localStorage.length - 1; j >= 0; j--) {
      var tk = localStorage.key(j);
      if (tk && /^site-draft-new.*-alive$/.test(tk)
        && !(Date.now() - (parseInt(String(localStorage.getItem(tk)).split(':')[1], 10) || 0) < 900000)) {
        localStorage.removeItem(tk); continue;
      }
      if (!tk || !/^site-draft-.*-time$/.test(tk)) continue;
      if (!(Date.now() - (parseInt(localStorage.getItem(tk), 10) || 0) < 86400000)) {
        localStorage.removeItem(tk.replace(/-time$/, '-draft'));
        localStorage.removeItem(tk);
      }
    }
  } catch (e) { /* 무시 */ }

  // ---------- 이 기기에서 로그아웃: 남긴 임시 저장본도 지움 (공용 PC 대비) ----------
  // 누를 때는 임시 저장만 끔(로그아웃이 실패할 수 있으므로). 지우기는 서버가 준 site_bye 쿠키를 본 다음 화면에서
  var bc = null;
  try { bc = new BroadcastChannel('site'); } catch (err) { /* 무시 */ }
  var formChanged = false;
  window.siteChanged = [];
  function pageChanged() {
    if (formChanged) return true;
    if (window.tinymce && tinymce.get().some(function (ed) {
      try { return ed.isDirty(); } catch (err) { return false; }
    })) return true;
    return window.siteChanged.some(function (f) { try { return f(); } catch (err) { return false; } });
  }
  function leftDrafts(except) {
    var n = 0;
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k === except) continue;
        if (k && ((/^site-draft-.*-draft$/.test(k) && localStorage.getItem(k)) || /^unsaved-/.test(k))) n++;
      }
    } catch (err) { /* 무시 */ }
    return n;
  }
  function submitterOf(e) {
    if (e.submitter) return e.submitter;
    // 예전 Safari 는 버튼을 눌러도 초점을 주지 않음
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
    return act === '/logout'
      || (act === '/settings/logout-all' && !!sub && sub.name === 'keep_this' && sub.value === '0');
  }
  var resumeTimer = 0;
  document.addEventListener('submit', function (e) {
    if (e.defaultPrevented || !thisDeviceLogout(e)) return;
    var sub1 = submitterOf(e);
    var by = sub1 && sub1.dataset.confirm ? sub1 : e.target;
    var ask = [];
    if (by.dataset && by.dataset.confirm) ask.push(by.dataset.confirm);
    var changed = pageChanged();
    if (changed) ask.push('등록·저장하지 않은 내용이 있습니다. 로그아웃 시 입력한 내용이 사라집니다.');
    var wf = document.getElementById('write-form');
    var left = leftDrafts(changed && wf && wf.dataset.draftKey ? wf.dataset.draftKey + '-draft' : null);
    if (left) ask.push('이 브라우저에 남아 있는 임시 저장글과 저장하지 못한 내용(' + left + '개)도 함께 삭제됩니다.');
    if (ask.length
      && !window.confirm(ask.join('\n\n') + (by.dataset && by.dataset.confirm ? '' : '\n\n로그아웃하시겠습니까?'))) {
      e.preventDefault(); return;
    }
    pause();
    keepPrefs();
    // 이 창이 먼저 닫혀도 다른 탭이 site_bye 쿠키를 지켜보게 미리 알림
    try { if (bc) bc.postMessage('logout-pending'); } catch (err) { /* 무시 */ }
  });
  var leaving = false;
  window.addEventListener('beforeunload', function (e) {
    if (leaving) return;
    var changed = formChanged
      || window.siteChanged.some(function (f) { try { return f(); } catch (err) { return false; } });
    if (changed) { e.preventDefault(); e.returnValue = ''; }
  });
  // 로그아웃하면 서버가 저장 공간을 비우므로(Clear-Site-Data) 화면 설정만 잠깐 쿠키로 옮겨 둠
  var PREFS = ['theme', 'imgMode', 'nvFont'];
  function keepPrefs() {
    try {
      var v = {};
      PREFS.forEach(function (k) { var x = localStorage.getItem(k); if (x) v[k] = x; });
      document.cookie = 'site_keep=' + encodeURIComponent(JSON.stringify(v))
        + '; Path=/; Max-Age=120; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    } catch (err) { /* 무시 */ }
  }
  var keep = /(?:^|;\s*)site_keep=([^;]*)/.exec(document.cookie);
  if (keep) {
    document.cookie = 'site_keep=; Path=/; Max-Age=0; SameSite=Lax'
      + (location.protocol === 'https:' ? '; Secure' : '');
    try {
      var kv = JSON.parse(decodeURIComponent(keep[1])) || {};
      PREFS.forEach(function (k) {
        if (typeof kv[k] === 'string' && kv[k].length < 20 && !localStorage.getItem(k)) localStorage.setItem(k, kv[k]);
      });
      if (kv.theme === 'dark' || kv.theme === 'light')
        root.setAttribute('data-theme', localStorage.getItem('theme') || kv.theme);
    } catch (err) { /* 무시 */ }
  }
  // 로그아웃하러 떠나는 동안 편집기가 임시 저장본을 새로 쓰지 않게 "저장 안 됨"을 잠시 끔. 남으면 15초 뒤 원래대로
  var paused = [];
  function pause() {
    leaving = true;
    if (window.siteEditorStop) window.siteEditorStop();
    if (window.tinymce) tinymce.get().forEach(function (ed) {
      try { if (ed.isDirty()) { paused.push(ed); ed.setDirty(false); } } catch (err) { /* 무시 */ }
    });
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(resume, 15000);
    setTimeout(function () {
      if (leaving) ['keydown', 'input', 'pointerdown'].forEach(function (t) {
        document.addEventListener(t, resumeOnce, true);
      });
    }, 0);
  }
  function resumeOnce() { if (leaving) resume(); }
  function resume() {
    leaving = false;
    ['keydown', 'input', 'pointerdown'].forEach(function (t) { document.removeEventListener(t, resumeOnce, true); });
    clearTimeout(resumeTimer);
    paused.forEach(function (ed) { try { ed.setDirty(true); } catch (err) { /* 무시 */ } });
    paused = [];
  }
  window.addEventListener('pagehide', function () { clearTimeout(resumeTimer); });
  // 다른 탭에서 로그아웃함 → 이 탭의 임시 저장을 모두 끔 (글은 "저장 안 됨"으로 남겨 닫을 때 경고)
  function draftsOff() {
    window.siteDraftsOff = true;
    if (window.siteEditorStop) window.siteEditorStop();
    if (!window.tinymce) return;
    tinymce.get().forEach(window.siteDraftsHook);
  }
  window.siteDraftsHook = function (ed) {
    try {
      // 자동 저장 타이머는 밖에서 끌 수 없으므로 저장 직후 바로 지움
      if (ed.plugins.autosave && !ed.siteDraftsOff) {
        ed.siteDraftsOff = true;
        ed.on('StoreDraft', function () { ed.plugins.autosave.removeDraft(false); });
      }
    } catch (err) { /* 무시 */ }
  };
  // 소설 읽던 곳(nv:)에는 비공개 회차 제목이 있을 수 있어 함께 지움
  function clearDrafts() {
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        if (k && (/^site-draft-/.test(k) || /^unsaved-/.test(k) || /^nv:/.test(k))) localStorage.removeItem(k);
      }
      sessionStorage.removeItem('draft-pending');
    } catch (err) { /* 무시 */ }
  }
  if (/(?:^|;\s*)site_bye=1(?:;|$)/.test(document.cookie)) {
    document.cookie = 'site_bye=; Path=/; Max-Age=0; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    clearDrafts();
    try {
      localStorage.setItem('site-logout', String(Date.now())); localStorage.removeItem('site-logout');
    } catch (err) { /* 무시 */ }
  }
  window.addEventListener('storage', function (e) {
    if (e.key === 'site-logout' && e.newValue) otherTabLoggedOut();
  });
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
    if (window.siteDraftsOff) return;
    var hadEditor = !!(window.tinymce && tinymce.get().length)
      || !!document.querySelector('#write-form, #profile-form, #settings-form, #series-form');
    resume();
    draftsOff();
    clearDrafts();
    if (hadEditor && !document.querySelector('.logout-note')) {
      var note = document.createElement('p');
      note.className = 'notice logout-note'
        + (document.querySelector('.tox-tinymce, #write-form') ? ' with-editor' : '');
      note.setAttribute('role', 'alert');
      note.textContent = '다른 탭에서 로그아웃되어 저장할 수 없습니다. 작성글 임시 저장도 되지 않습니다. 내용을 복사해 두세요. ';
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
  // 다른 탭에서 로그아웃한 뒤에는 저장을 보내지 않음 (임시 저장도 꺼져 있어 되살릴 수 없음)
  document.addEventListener('submit', function (e) {
    if (!window.siteDraftsOff || !e.target || !e.target.matches
      || !e.target.matches('#write-form, #profile-form, #settings-form, #series-form')) return;
    e.preventDefault();
    e.stopPropagation();
    alert('다른 탭에서 로그아웃되어 저장할 수 없습니다.\n\n내용을 복사한 뒤, 다시 로그인하여 이 화면을 새로고침해 주세요.');
  }, true);

  // ---------- 저장하지 못한 입력 되살리기 (프로필·설정·작품 정보) ----------
  window.siteUnsaved = function (form, key, done, collect, apply) {
    var store = 'unsaved-' + key;
    var restoredNow = false;
    var first = '';
    try { first = JSON.stringify(collect()); } catch (e) { /* 무시 */ }
    try {
      var p = JSON.parse(sessionStorage.getItem('draft-pending') || 'null');
      var saved = JSON.parse(localStorage.getItem(store) || 'null');
      saved = saved && saved.data;
      var page = form.closest('.form-page');
      var pageErr = page && Array.prototype.some.call(page.children, function (el) {
        return el.classList.contains('error');
      });
      if (pageErr && !page.hasAttribute('data-fresh')) restoredNow = true;
      if (p && p.prefix === store && pageErr) sessionStorage.removeItem('draft-pending');
      else if (p && p.prefix === store && Date.now() - p.at < 3600000 && saved) {
        sessionStorage.removeItem('draft-pending');
        apply(saved);
        restoredNow = true;
        var note = document.createElement('p');
        note.className = 'notice';
        note.setAttribute('role', 'status');
        form.insertBefore(note, form.firstChild);
        setTimeout(function () {
          note.textContent = '저장하지 못한 내용을 복구했습니다. 다시 저장해 주세요.';
        }, 100);
      }
    } catch (e) { /* 무시 */ }
    if (restoredNow) formChanged = true;
    form.addEventListener('input', function () { formChanged = true; });
    form.addEventListener('change', function () { formChanged = true; });
    var sent = false;
    window.siteChanged.push(function () { return !sent && !!first && JSON.stringify(collect()) !== first; });
    form.addEventListener('submit', function (e) {
      if (e.defaultPrevented) return;
      formChanged = false;
      sent = true;
      window.addEventListener('pageshow', function () { sent = false; }, { once: true });
      if (window.siteDraftsOff) return;
      try {
        localStorage.setItem(store, JSON.stringify({ at: Date.now(), data: collect() }));
        sessionStorage.setItem('draft-pending', JSON.stringify({ prefix: store, done: done, at: Date.now() }));
      } catch (err) { /* 무시 */ }
    });
  };
  window.siteUnsaved.fields = function (form, except) {
    var v = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || except.indexOf(el.name) >= 0 || el.type === 'file' || el.type === 'password'
        || el.type === 'submit' || el.type === 'button') return;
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
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  // ---------- 관리자 톱니바퀴 ----------
  var gear = document.getElementById('admin-gear');
  var drop = document.getElementById('admin-drop');
  if (gear && drop) {
    var setDrop = function (open) {
      drop.hidden = !open;
      gear.setAttribute('aria-expanded', String(open));
      if (side) side.classList.toggle('drop-open', open);
    };
    gear.addEventListener('click', function (e) {
      if (!drop.hidden || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      setDrop(true);
    });
    document.addEventListener('click', function (e) {
      if (!drop.hidden && !e.target.closest('#admin-menu')) setDrop(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !drop.hidden) { setDrop(false); gear.focus(); }
    });
    window.addEventListener('pageshow', function () { setDrop(false); });
  }

  // ---------- 우클릭 금지 글 ----------
  var guarded = document.querySelector('[data-no-copy]');
  var guard = function (el) {
    ['contextmenu', 'selectstart', 'dragstart', 'copy', 'cut'].forEach(function (type) {
      el.addEventListener(type, function (e) { e.preventDefault(); });
    });
  };
  if (guarded) guard(guarded);

  // ---------- 검색 ----------
  var searchBtn = document.getElementById('search-toggle');
  var searchBar = document.querySelector('.search-bar');
  if (searchBtn && searchBar) {
    var syncSearch = function () {
      searchBtn.setAttribute('aria-expanded', String(!searchBar.classList.contains('closed')));
    };
    syncSearch();
    searchBtn.addEventListener('click', function () {
      searchBar.classList.toggle('closed');
      syncSearch();
      if (!searchBar.classList.contains('closed')) searchBar.querySelector('input').focus();
    });
  }

  // ---------- 메뉴 서랍 (1200px 미만) ----------
  var sideBtn = document.getElementById('side-toggle');
  var dim = document.querySelector('.side-dim');
  if (sideBtn && side && dim) {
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
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && document.body.classList.contains('side-open')) setOpen(false);
    });
    window.addEventListener('scroll', function () {
      if (document.body.classList.contains('side-open')) measureTop();
    }, { passive: true });
    var wideMq = window.matchMedia('(min-width: 1200px)');
    var onWide = function (m) { if (m.matches) setOpen(false); };
    if (wideMq.addEventListener) wideMq.addEventListener('change', onWide);
    else if (wideMq.addListener) wideMq.addListener(onWide);
  }

  // ---------- 색 입력칸 ----------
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
    var set = function (hex) {
      pick.value = hex; code.value = hex.toUpperCase(); code.classList.remove('bad'); syncPreview();
    };
    pick.addEventListener('input', function () { set(pick.value); });
    code.addEventListener('input', function () {
      var hex = normHex(code.value);
      code.classList.toggle('bad', !hex && code.value.trim() !== '');
      if (hex) { pick.value = hex; syncPreview(); }
    });
    code.addEventListener('blur', function () { var hex = normHex(code.value); if (hex) set(hex); });
    box.querySelector('[data-color-reset]').addEventListener('click', function () { set(box.dataset.default); });
  });
  document.querySelectorAll('form').forEach(function (f) {
    if (!f.querySelector('[data-color-field]')) return;
    f.addEventListener('submit', function (e) {
      var bad = f.querySelector('[data-color-code].bad');
      if (bad) {
        e.preventDefault();
        e.stopImmediatePropagation();
        bad.dispatchEvent(new Event('invalid'));
        bad.focus();
        alert('색상 코드는 #7044C4처럼 HEX 형식으로 입력해 주세요. (# 뒤에 숫자 0~9·영문 A~F 6자리)');
      }
    }, true);
  });

  // ---------- 맨 위로 버튼 ----------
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
  window.addEventListener('scroll', function () {
    if (!ticking) { ticking = true; requestAnimationFrame(syncTop); }
  }, { passive: true });
  topBtn.addEventListener('click', function () {
    var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  });
  syncTop();

  // ---------- 라이트박스 ----------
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
    if (guarded) { box.setAttribute('data-no-copy', ''); guard(box); }
    boxImg = box.querySelector('img');
    counter = box.querySelector('.lb-count');

    box.addEventListener('click', function (e) {
      if (e.target === boxImg) { zoomed = !zoomed; if (zoomed && list[idx].src && boxImg.src !== list[idx].src) boxImg.src = list[idx].src; box.classList.toggle('zoomed', zoomed); return; }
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

  function inClosedFold(img) {
    for (var d = img.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) {
      if (!d.open) return true;
    }
    return false;
  }

  function open(img, byKey) {
    if (!box) build();
    list = Array.prototype.filter.call(entry.querySelectorAll('img'), function (i) {
      return !i.closest('a') && (i === img || (!inClosedFold(i) && !i.closest('.spoiler:not(.open)')));
    });
    idx = Math.max(0, list.indexOf(img));
    show();
    box.classList.add('open');
    document.body.style.overflow = 'hidden';
    // 마우스로 연 경우엔 닫을 때 사진에 초점을 돌려주지 않음 (Space 로 사진이 다시 열림)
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
    var back = list[idx] && list[idx].offsetParent !== null ? list[idx] : lastFocus;
    if (openedByKey && back && back.focus && document.contains(back)) back.focus({ preventScroll: true });
    if (document.activeElement && box.contains(document.activeElement)) document.activeElement.blur();
    lastFocus = null;
  }

  entry.addEventListener('click', function (e) {
    var img = e.target.closest('img');
    if (!img || img.closest('a')) return;
    if (img.closest('summary')) e.preventDefault();
    open(img);
  });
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
    e.preventDefault();
    if (img.closest('.spoiler:not(.open)')) img.click(); else open(img, true);
  });
  document.addEventListener('keydown', function (e) {
    if (!box || !box.classList.contains('open')) return;
    if (e.key === 'Tab') { // 초점이 창 안에서만 돎
      var btns = Array.prototype.filter.call(box.querySelectorAll('button'), function (x) {
        return x.offsetParent !== null;
      });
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

// ---------- 스포일러 ----------
(function () {
  var list = document.querySelectorAll('.entry .spoiler');
  if (!list.length) return;
  Array.prototype.forEach.call(list, function (sp) {
    if (sp.parentNode.closest && sp.parentNode.closest('.spoiler')) return;
    sp.tabIndex = 0;
    sp.setAttribute('role', 'button');
    sp.setAttribute('aria-expanded', 'false');
    sp.title = '스포일러 (눌러서 보기)';
  });
  function toggle(sp, byKey) {
    var on = !sp.classList.contains('open');
    sp.classList.toggle('open', on);
    Array.prototype.forEach.call(sp.querySelectorAll('.spoiler'), function (x) { x.classList.toggle('open', on); });
    sp.setAttribute('aria-expanded', on ? 'true' : 'false');
    sp.title = on ? '스포일러 (눌러서 다시 가리기)' : '스포일러 (눌러서 보기)';
    // 크롬은 tabindex 안에서 드래그 선택을 못 하므로 마우스·터치로 연 동안 뗌
    if (on && !byKey) sp.removeAttribute('tabindex'); else sp.tabIndex = 0;
  }
  function outer(el) {
    var sp = el.closest && el.closest('.entry .spoiler');
    while (sp && sp.parentNode.closest && sp.parentNode.closest('.spoiler')) sp = sp.parentNode.closest('.spoiler');
    return sp;
  }
  // capture 단계: 가린 사진의 크게 보기보다 먼저
  document.addEventListener('click', function (e) {
    var sp = outer(e.target);
    if (!sp) return;
    var link = e.target.closest('a');
    if (link && sp.classList.contains('open')) return;
    if (!link && e.target.closest('img')) {
      if (sp.classList.contains('open')) return;
      e.stopPropagation();
    }
    if (sp.classList.contains('open') && window.getSelection && String(window.getSelection())) return;
    if (link || sp.closest('summary')) e.preventDefault();
    toggle(sp);
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    var sp = e.target;
    if (!sp.classList || !sp.classList.contains('spoiler') || sp.getAttribute('role') !== 'button') return;
    e.preventDefault();
    toggle(sp, true);
  });
})();

// ---------- 사진 정리: 고른 사진 수 · 이 브라우저의 임시 저장 글에 든 사진 표시 ----------
// 표시용일 뿐 (서버는 고른 묶음만, 지우기 직전 목록과 대조해 지움)
(function () {
  var form = document.querySelector('form[data-img-clean]');
  if (!form) return;
  var boxes = [].slice.call(form.querySelectorAll('input[name="pick"]'));
  var submit = form.querySelector('[data-pick-submit]');
  var all = form.querySelector('[data-pick-all]');
  var hint = document.querySelector('[data-draft-hint]');
  // 임시 저장본에 든 묶음 이름들 (못 읽으면 null)
  function drafts() {
    var found = {};
    try {
      var re = /\/uploads\/(\d{4}\/\d{2}\/\d{8}_[0-9a-f]{10})(?:_[tm])?\.(?:jpg|png|gif|webp|avif)(?![\w.-])/g, m;
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || (k.indexOf('site-draft-') !== 0 && k.indexOf('unsaved-') !== 0)) continue;
        var v = String(localStorage.getItem(k) || '');
        while ((m = re.exec(v))) found[m[1]] = true;
      }
    } catch (e) { return null; }
    return found;
  }
  // 새로 표시가 붙은 칸은 체크를 풂 (고를 때는 몰랐으니). 푼 수를 돌려줌
  function mark(found) {
    var n = 0;
    boxes.forEach(function (b) {
      if (!found[b.value] || b.dataset.draft) return;
      b.dataset.draft = '1';
      var tag = document.createElement('span');
      tag.className = 'draft-tag';
      tag.textContent = '임시 저장';
      b.parentNode.appendChild(tag);
      if (b.checked) { b.checked = false; n++; }
    });
    return n;
  }
  var sending = false;
  function update() {
    var n = boxes.filter(function (b) { return b.checked; }).length;
    submit.disabled = sending || n === 0;
    submit.textContent = '고른 사진 지우기 (' + n + '장)';
    submit.dataset.confirm = '선택한 사진 ' + n + '장을 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.';
  }
  var found = drafts();
  if (found) {
    mark(found);
    if (hint) hint.hidden = false;
    if (all) {
      all.hidden = false;
      // 화면을 연 뒤 다른 탭에서 임시 저장했을 수 있어 누를 때 다시 읽음
      all.addEventListener('click', function () {
        if (sending) return;
        var now = drafts();
        if (!now) return;
        mark(now);
        // 고를 수 있는 칸이 모두 체크돼 있으면 모두 풂, 아니면 모두 체크
        var free = boxes.filter(function (b) { return !b.dataset.draft; });
        var on = free.some(function (b) { return !b.checked; });
        boxes.forEach(function (b) { if (on ? !b.dataset.draft : true) b.checked = on; });
        update();
      });
    }
  }
  // 임시 저장을 다시 읽어 새로 표시가 붙은 칸이 있으면 알리고 false
  function recheck() {
    var now = drafts();
    var n = now ? mark(now) : 0;
    if (!n) return true;
    update();
    alert('선택한 사진 중 ' + n + '장이 임시 저장글에 신규 추가되어 선택에서 제외했습니다. 「임시 저장」 표시를 확인한 뒤 다시 눌러 주세요.');
    return false;
  }
  // 확인 창은 이 화면이 직접 띄움 (창이 떠 있는 사이 다른 탭이 임시 저장할 수 있어 확인 뒤에도 다시 읽음)
  // 다른 탭의 저장은 이 화면에 비동기로 반영되므로 잠깐 기다렸다가 읽음
  form.addEventListener('submit', function (e) {
    e.preventDefault(); e.stopPropagation();
    if (sending || !recheck() || !window.confirm(submit.dataset.confirm)) return;
    // 확인한 순간의 선택을 보냄 (기다리는 사이 바뀐 체크는 되돌린 뒤 다시 읽음)
    var ok = boxes.filter(function (b) { return b.checked; });
    sending = true;
    submit.disabled = true;
    setTimeout(function () {
      boxes.forEach(function (b) { b.checked = ok.indexOf(b) >= 0; });
      if (recheck()) return form.submit();
      sending = false;
      update();
    }, 100);
  });
  form.addEventListener('change', update);
  update();
})();
