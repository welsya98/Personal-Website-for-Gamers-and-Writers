/* 설정 화면: 탭·소분류 탭, 카테고리 추가·삭제·순서 바꾸기, 파비콘, 사이트 이름 글꼴 미리보기 */
(function () {
  'use strict';
  var form = document.getElementById('settings-form');
  if (!form) return;

  // ---------- 탭: 디자인 · 프로필 · 카테고리 · 관리 (주소 #이름 으로 기억) ----------
  var wrap = document.querySelector('[data-settings-tabs]');
  var tabBar = wrap.querySelector('.set-tabs');
  var tabs = Array.prototype.slice.call(tabBar.querySelectorAll('[data-tab]'));
  var panels = Array.prototype.slice.call(wrap.querySelectorAll('[data-panel]'));
  var saveBar = form.querySelector('[data-save-actions]');
  var tabInput = form.querySelector('[data-tab-input]');
  function has(name) { return tabs.some(function (b) { return b.dataset.tab === name; }); }
  function pick(name, remember) {
    if (!has(name)) name = tabs[0].dataset.tab;
    tabs.forEach(function (b) {
      var on = b.dataset.tab === name;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    panels.forEach(function (p) { p.hidden = p.dataset.panel !== name; });
    saveBar.hidden = name === 'manage'; // 관리 탭의 기능은 저마다 바로 실행됨
    tabInput.value = name;
    if (remember && location.hash !== '#' + name) history.replaceState(null, '', location.pathname + location.search + '#' + name);
  }
  function fromHash() { return location.hash.slice(1); }
  tabBar.hidden = false;
  wrap.classList.add('tabs-on');
  pick(has(fromHash()) ? fromHash() : wrap.dataset.tab, false);
  tabBar.addEventListener('click', function (e) {
    var b = e.target.closest('[data-tab]');
    if (b) pick(b.dataset.tab, true);
  });
  tabBar.addEventListener('keydown', function (e) {
    var i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    var j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (j === null) return;
    e.preventDefault();
    j = (j + tabs.length) % tabs.length;
    pick(tabs[j].dataset.tab, true);
    tabs[j].focus();
  });
  window.addEventListener('hashchange', function () { if (has(fromHash())) pick(fromHash(), false); });
  // ---------- 소분류 탭 (예: 디자인 → 사이트 이름 · 파비콘 · 포인트 색상) ----------
  // 고른 소분류는 이 창을 닫을 때까지 기억 (저장 후 다시 열려도 같은 소분류)
  var subPick = function () {};
  Array.prototype.forEach.call(wrap.querySelectorAll('[data-subtabs]'), function (bar) {
    var host = bar.parentElement;
    var sTabs = Array.prototype.slice.call(bar.querySelectorAll('[data-sub]'));
    var sPanels = Array.prototype.slice.call(host.querySelectorAll('[data-subpanel]'));
    var key = 'set-sub-' + (host.dataset.panel || '');
    function pickSub(name, remember) {
      if (!sTabs.some(function (b) { return b.dataset.sub === name; })) name = sTabs[0].dataset.sub;
      sTabs.forEach(function (b) {
        var on = b.dataset.sub === name;
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
      sPanels.forEach(function (p) { p.hidden = p.dataset.subpanel !== name; });
      if (remember) { try { sessionStorage.setItem(key, name); } catch (e) { /* 저장 불가 */ } }
    }
    var saved = null;
    try { saved = sessionStorage.getItem(key); } catch (e) { /* 저장 불가 */ }
    bar.hidden = false;
    // 서버가 정해 준 소분류(예: 다른 기기 로그아웃 직후)가 있으면 그것, 없으면 마지막에 보던 것
    if (bar.dataset.subOpen) pickSub(bar.dataset.subOpen, true);
    else pickSub(saved, false);
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('[data-sub]');
      if (b) pickSub(b.dataset.sub, true);
    });
    bar.addEventListener('keydown', function (e) {
      var i = sTabs.indexOf(document.activeElement);
      if (i < 0) return;
      var j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? sTabs.length - 1 : null;
      if (j === null) return;
      e.preventDefault();
      j = (j + sTabs.length) % sTabs.length;
      pickSub(sTabs[j].dataset.sub, true);
      sTabs[j].focus();
    });
    var prev = subPick;
    subPick = function (panel) { if (host.contains(panel)) pickSub(panel.dataset.subpanel, true); else prev(panel); };
  });

  // 다른 탭(또는 소분류)에 있는 칸이 비었거나 잘못됐으면 그 탭을 열어 보여줌
  form.addEventListener('invalid', function (e) {
    var p = e.target.closest && e.target.closest('[data-panel]');
    if (p && p.hidden) pick(p.dataset.panel, true);
    var sp = e.target.closest && e.target.closest('[data-subpanel]');
    if (sp && sp.hidden) subPick(sp);
  }, true);
  var list = document.getElementById('cat-list');
  var jsonField = document.getElementById('categories-json');
  var moveSel = document.getElementById('move-to');
  var moveWrap = document.getElementById('move-wrap');
  // 저장에 실패해 다시 그린 화면이면, 그 전에 지운 "글이 있는 카테고리"의 글 수와 고른 "옮길 곳"을 서버가 적어 둠
  var removedWithPosts = parseInt(list.dataset.removed, 10) || 0;

  function rows() { return Array.prototype.slice.call(list.querySelectorAll('.cat-row')); }

  // "글을 옮길 카테고리" 목록을 현재 행 순서대로 다시 그림 (값 = 행 번호)
  function refreshMove() {
    var prev = moveSel.selectedIndex;
    moveSel.innerHTML = '';
    rows().forEach(function (r, i) {
      var o = document.createElement('option');
      o.value = String(i);
      o.textContent = r.querySelector('.cat-name').value.trim() || '(이름 없음)';
      moveSel.appendChild(o);
    });
    if (prev >= 0 && prev < moveSel.options.length) moveSel.selectedIndex = prev;
    moveWrap.hidden = removedWithPosts === 0 && !form.querySelector('.orphan-note');
    rows().forEach(function (r, i, all) {
      r.querySelector('[data-act=up]').disabled = i === 0;
      r.querySelector('[data-act=down]').disabled = i === all.length - 1;
      r.querySelector('[data-act=del]').disabled = all.length === 1;
    });
  }

  function newRow() {
    var li = document.createElement('li');
    li.className = 'cat-row';
    li.dataset.key = '';
    li.dataset.count = '0';
    li.innerHTML =
      '<span class="cat-move">' +
      '<button type="button" class="icon-btn sm" data-act="up" aria-label="위로">▲</button>' +
      '<button type="button" class="icon-btn sm" data-act="down" aria-label="아래로">▼</button></span>' +
      '<input type="text" class="cat-name" maxlength="30" required pattern=".*\\S.*" title="카테고리 이름을 입력하세요 (공백만은 안 됩니다)" aria-label="카테고리 이름" placeholder="새 카테고리 이름">' +
      '<span class="cat-opts"><label class="check"><input type="checkbox" class="cat-game"> 게임 정보</label>' +
      '<label class="check"><input type="checkbox" class="cat-novel"> 소설 연재</label></span>' +
      '<span class="cat-count">새 카테고리</span>' +
      '<button type="button" class="btn sm danger" data-act="del">삭제</button>';
    return li;
  }

  document.getElementById('cat-add').addEventListener('click', function () {
    var li = newRow();
    list.appendChild(li);
    refreshMove();
    li.querySelector('.cat-name').focus();
  });

  list.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    var row = btn.closest('.cat-row');
    var act = btn.dataset.act;
    if (act === 'up' && row.previousElementSibling) list.insertBefore(row, row.previousElementSibling);
    if (act === 'down' && row.nextElementSibling) list.insertBefore(row.nextElementSibling, row);
    if (act === 'del') {
      var n = parseInt(row.dataset.count, 10) || 0;
      var name = row.querySelector('.cat-name').value.trim() || '이 카테고리';
      if (n > 0 && !confirm('‘' + name + '’에 글이 ' + n + '개 있습니다.\n삭제하면 글은 아래에서 고른 카테고리로 옮겨집니다. (저장을 눌러야 적용)')) return;
      if (n > 0) removedWithPosts += n;
      row.remove();
    }
    refreshMove();
  });

  // "게임 정보"와 "소설 연재"는 한 카테고리에 하나만
  list.addEventListener('change', function (e) {
    var t = e.target;
    if (!t.checked) return;
    var row = t.closest('.cat-row');
    if (t.classList.contains('cat-novel')) row.querySelector('.cat-game').checked = false;
    if (t.classList.contains('cat-game')) row.querySelector('.cat-novel').checked = false;
  });

  list.addEventListener('input', function (e) {
    if (e.target.classList.contains('cat-name')) refreshMove();
  });

  /** 카테고리 줄들을 보낼 칸(categories_json)에 모음 (저장할 때, 그리고 고친 것이 있는지 볼 때) */
  function packCats() {
    jsonField.value = JSON.stringify(rows().map(function (r) {
      return {
        key: r.dataset.key || '',
        name: r.querySelector('.cat-name').value.trim(),
        game: r.querySelector('.cat-game').checked,
        novel: r.querySelector('.cat-novel').checked
      };
    }));
  }
  form.addEventListener('submit', packCats);

  refreshMove();
  if (list.dataset.move !== '' && list.dataset.move !== undefined) {
    var mv = parseInt(list.dataset.move, 10);
    if (mv >= 0 && mv < moveSel.options.length) moveSel.selectedIndex = mv;
  }

  // ---------- 파비콘: 고르기(가운데 정사각형 → 192×192 PNG, 투명 유지) · 지우기 · 미리보기 (기본 아이콘 없음) ----------
  var favFile = form.querySelector('[data-fav-file]');
  if (favFile) {
    var favInput = form.querySelector('input[name="favicon"]');
    var favImgs = form.querySelectorAll('[data-fav-img]');
    var favDefault = form.querySelector('[data-fav-default]');
    var favClear = form.querySelector('[data-fav-clear]');
    var favStatus = form.querySelector('[data-fav-status]');
    var favCsrf = form.querySelector('input[name="csrf"]').value;
    var favShow = function (url) {
      favInput.value = url || '';
      favClear.hidden = !url;
      favDefault.hidden = !!url;
      favImgs.forEach(function (im) { if (url) im.src = url; im.hidden = !url; });
    };
    favClear.addEventListener('click', function () {
      favShow('');
      favStatus.textContent = '저장을 누르면 파비콘이 사라집니다.';
    });
    var favUploading = 0; // (올리는 중인 개수) 파비콘을 올리는 중이면 저장하지 않음 (올리기 전 값이 저장되지 않게)
    form.addEventListener('submit', function (e) { if (favUploading) { e.preventDefault(); alert('사진을 올리는 중입니다. 끝난 뒤 저장해 주세요.'); } });
    favFile.addEventListener('change', async function () {
      var f = favFile.files && favFile.files[0];
      if (!f) return;
      favUploading++;
      favStatus.textContent = '올리는 중…';
      try {
        var bmp = await createImageBitmap(f);
        var side = Math.min(bmp.width, bmp.height);
        var SIZE = 192;
        var c = document.createElement('canvas');
        c.width = SIZE; c.height = SIZE;
        var ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        // 가운데 정사각형만 잘라서 그림 (배경을 칠하지 않아 투명 부분은 그대로)
        ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
        var blob = await new Promise(function (r) { c.toBlob(r, 'image/png'); });
        if (!blob) throw new Error('그림을 바꾸지 못했습니다.');
        var fd = new FormData();
        fd.append('file', blob, 'favicon.png');
        fd.append('width', SIZE); fd.append('height', SIZE);
        var res = await fetch('/upload', { method: 'POST', headers: { 'X-CSRF-Token': favCsrf }, body: fd });
        var j = {};
        try { j = await res.json(); } catch (e2) { /* 서버 오류 화면(HTML) 등: 아래에서 '업로드 실패'로 안내 */ }
        if (!res.ok || !j.location) throw new Error(j.error || '업로드 실패');
        favShow(j.location);
        favStatus.textContent = '올렸습니다. 저장을 눌러야 적용됩니다.';
      } catch (e) {
        favStatus.textContent = e.message || '올리지 못했습니다.';
      } finally {
        favFile.value = '';
        favUploading--;
      }
    });
  }

  // ---------- 사이트 이름 글꼴 미리보기: 고른 글꼴·굵게·물결 밑줄·입력 중인 사이트 제목을 바로 보여 줌 (클래스 규칙은 style.css 의 tf-*) ----------
  var tfSel = form.querySelector('[data-tf-select]');
  var tfSample = form.querySelector('[data-tf-sample]');
  if (tfSel && tfSample) {
    var titleIn = form.querySelector('input[name="site_title"]');
    var tbCheck = form.querySelector('[data-tb-check]');
    var twCheck = form.querySelector('[data-tw-check]');
    var twcSel = form.querySelector('[data-twc-select]');
    var tfText = form.querySelector('[data-tf-text]');
    // 나눔손글씨 목록은 서버(lib.js 의 HAND_FONTS)가 data-hand 로 알려 줌
    var HAND = (tfSel.dataset.hand || '').split(' ');
    // layout.js 의 titleFontClass 와 같은 규칙: tf-글꼴 (+ tf-hand) + 굵게면 tb + 물결 밑줄이면 tw
    var tfUpdate = function () {
      var f = tfSel.value;
      tfSample.className = 'tf-sample' + (f === 'pretendard' ? '' : ' tf-' + f + (HAND.indexOf(f) >= 0 ? ' tf-hand' : '')) +
        (tbCheck && tbCheck.checked ? ' tb' : '') + (twCheck && twCheck.checked ? ' tw' + (twcSel && twcSel.value === 'text' ? ' twc-text' : '') : '');
    };
    tfSel.addEventListener('change', tfUpdate);
    if (tbCheck) tbCheck.addEventListener('change', tfUpdate);
    if (twCheck) twCheck.addEventListener('change', tfUpdate);
    if (twcSel) twcSel.addEventListener('change', tfUpdate);
    if (titleIn) titleIn.addEventListener('input', function () { (tfText || tfSample).textContent = titleIn.value || ' '; });
  }

  // ---------- 저장하지 못한 내용 되살리기 (로그인이 끊겨 저장되지 않았을 때. site.js 의 siteUnsaved) ----------
  if (window.siteUnsaved) {
    // 이 화면을 열 때 있던 카테고리 (되살릴 때: 이 중에서 빠진 것만 "지운 것"으로 봄. 그 뒤 다른 곳에서 새로 만든 카테고리는 지우지 않게)
    var knownKeys = rows().map(function (r) { return r.dataset.key; }).filter(Boolean);
    window.siteUnsaved(form, 'settings', '/settings', function () {
      // (cats_base 는 빼고 남김: 되살린 화면은 지금 서버의 카테고리 목록을 기준으로 다시 맞추므로, 옛 값을 되살리면 저장할 때 괜히 "다른 창에서 바뀜"이 됨)
      return { f: window.siteUnsaved.fields(form, ['csrf', 'tab', 'categories_json', 'cats_base']), cats: (packCats(), JSON.parse(jsonField.value || '[]')), known: knownKeys };
    }, function (d) {
      // 카테고리: 있던 줄은 그대로 쓰고(글 수 표시 유지), 새로 만든 줄은 새로, 지운 줄은 지움 → 남겨 둔 순서대로
      var byKey = {};
      rows().forEach(function (r) { if (r.dataset.key) byKey[r.dataset.key] = r; });
      var order = (d.cats || []).map(function (x) {
        if (x.key && !byKey[x.key]) return null; // 그사이 다른 곳에서 지운 카테고리는 되살리지 않음
        var r = (x.key && byKey[x.key]) || newRow();
        if (x.key) delete byKey[x.key];
        r.querySelector('.cat-name').value = x.name || '';
        r.querySelector('.cat-game').checked = !!x.game;
        r.querySelector('.cat-novel').checked = !!x.novel;
        return r;
      });
      order = order.filter(Boolean);
      if (order.length) { // 비어 있으면 남겨 둔 내용이 이상함 → 카테고리는 그대로 두고 나머지 칸만
        var known = d.known || []; // (예전 버전이 남긴 것에는 known 이 없음 → 예전처럼 남은 줄은 지운 것으로 봄)
        Object.keys(byKey).forEach(function (k) {
          if (d.known && known.indexOf(k) < 0) { order.push(byKey[k]); return; } // 남겨 둔 뒤 다른 곳에서 새로 만든 카테고리: 그대로 둠 (맨 뒤에)
          removedWithPosts += parseInt(byKey[k].dataset.count, 10) || 0; byKey[k].remove();
        });
        order.forEach(function (r) { list.appendChild(r); });
        refreshMove();
      }
      window.siteUnsaved.fill(form, d.f || {});
      if (favInput) favShow(favInput.value);
    });
  }
})();
