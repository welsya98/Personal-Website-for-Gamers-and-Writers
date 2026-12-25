/* 설정 화면: 탭, 카테고리 편집, 파비콘, 헤더 이미지, 사이트 이름 글꼴 미리보기 */
(function () {
  'use strict';
  var form = document.getElementById('settings-form');
  if (!form) return;

  // ---------- 탭 (주소 #이름 으로 기억) ----------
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
    saveBar.hidden = name === 'manage';
    tabInput.value = name;
    if (remember && location.hash !== '#' + name)
      history.replaceState(null, '', location.pathname + location.search + '#' + name);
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
    var j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1
      : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (j === null) return;
    e.preventDefault();
    j = (j + tabs.length) % tabs.length;
    pick(tabs[j].dataset.tab, true);
    tabs[j].focus();
  });
  window.addEventListener('hashchange', function () { if (has(fromHash())) pick(fromHash(), false); });
  // ---------- 소분류 탭 (이 창을 닫을 때까지 기억) ----------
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
      if (remember) { try { sessionStorage.setItem(key, name); } catch (e) { /* 무시 */ } }
    }
    var saved = null;
    try { saved = sessionStorage.getItem(key); } catch (e) { /* 무시 */ }
    bar.hidden = false;
    if (bar.dataset.subOpen) pickSub(bar.dataset.subOpen, true);
    else pickSub(saved, false);
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('[data-sub]');
      if (b) pickSub(b.dataset.sub, true);
    });
    bar.addEventListener('keydown', function (e) {
      var i = sTabs.indexOf(document.activeElement);
      if (i < 0) return;
      var j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1
        : e.key === 'Home' ? 0 : e.key === 'End' ? sTabs.length - 1 : null;
      if (j === null) return;
      e.preventDefault();
      j = (j + sTabs.length) % sTabs.length;
      pickSub(sTabs[j].dataset.sub, true);
      sTabs[j].focus();
    });
    var prev = subPick;
    subPick = function (panel) {
      if (host.contains(panel)) pickSub(panel.dataset.subpanel, true); else prev(panel);
    };
  });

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
  var removedWithPosts = parseInt(list.dataset.removed, 10) || 0;

  function rows() { return Array.prototype.slice.call(list.querySelectorAll('.cat-row')); }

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
      '<input type="text" class="cat-name" maxlength="30" required pattern=".*\\S.*" title="카테고리 이름을 입력하세요. (공백만 입력할 수 없습니다)" aria-label="카테고리 이름" placeholder="새 카테고리 이름">' +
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
      if (n > 0
        && !confirm('‘' + name + '’에 글이 ' + n + '개 있습니다.\n삭제하면 글은 아래에서 선택한 카테고리로 옮겨집니다. 삭제하시겠습니까? (저장 버튼을 눌러야 적용됩니다)')) return;
      if (n > 0) removedWithPosts += n;
      row.remove();
    }
    refreshMove();
  });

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

  var uploading = 0; // 올리는 중이면 저장하지 않음 (파비콘·헤더 이미지)
  form.addEventListener('submit', function (e) {
    if (uploading) { e.preventDefault(); alert('이미지를 올리는 중입니다. 끝난 뒤 저장해 주세요.'); }
  });

  // ---------- 파비콘 (가운데 정사각형 → 192×192 PNG) ----------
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
      favStatus.textContent = '저장 버튼을 누르면 현재 파비콘이 사라집니다.';
    });
    favFile.addEventListener('change', async function () {
      var f = favFile.files && favFile.files[0];
      if (!f) return;
      uploading++;
      favStatus.textContent = '업로드 중';
      try {
        var bmp = await createImageBitmap(f);
        var side = Math.min(bmp.width, bmp.height);
        var SIZE = 192;
        var c = document.createElement('canvas');
        c.width = SIZE; c.height = SIZE;
        var ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
        favShow(await window.siteUploadCanvas(c, 'image/png', undefined, 'favicon.png', favCsrf));
        favStatus.textContent = '업로드했습니다. 저장 버튼을 눌러야 적용됩니다.';
      } catch (e) {
        favStatus.textContent = e.message || '업로드하지 못했습니다.';
      } finally {
        favFile.value = '';
        uploading--;
      }
    });
  }

  // ---------- 헤더 이미지 ----------
  var hdUps = Array.prototype.slice.call(form.querySelectorAll('[data-hd-up]'));
  var hdShow = function (up, url) {
    up.querySelector('input[type="hidden"]').value = url || '';
    up.querySelector('[data-hd-preview]').hidden = !url;
    up.querySelector('[data-hd-clear]').hidden = !url;
    if (url) up.querySelector('[data-hd-img]').src = url;
  };
  if (hdUps.length) {
    var hdHpc = form.querySelector('[data-hd-hpc]');
    var hdPos = form.querySelector('[data-hd-pos]');
    var hdFit = form.querySelector('[data-hd-fit]');
    var hdDarkOn = form.querySelector('[data-hd-dark-on]');
    var hdLook = function () {
      hdUps.forEach(function (up) {
        var im = up.querySelector('[data-hd-img]');
        im.dataset.height = hdHpc.value.trim() ? '' : 'auto';
        im.dataset.pos = hdPos.value;
        im.dataset.fit = hdFit.value;
      });
      form.querySelector('[data-hd-pos-row]').hidden = hdFit.value === 'orig';
      form.querySelector('[data-hd-dark-box]').hidden = !hdDarkOn.checked;
    };
    hdHpc.addEventListener('input', hdLook);
    [hdPos, hdFit, hdDarkOn].forEach(function (el) { el.addEventListener('change', hdLook); });
    hdUps.forEach(function (up) {
      var file = up.querySelector('[data-hd-file]');
      var status = up.querySelector('[data-hd-status]');
      up.querySelector('[data-hd-clear]').addEventListener('click', function () {
        hdShow(up, '');
        status.textContent = '저장 버튼을 누르면 현재 이미지가 사라집니다.';
      });
      file.addEventListener('change', async function () {
        var f = file.files && file.files[0];
        if (!f) return;
        uploading++;
        status.textContent = '업로드 중';
        try {
          var bmp = await createImageBitmap(f);
          var scale = Math.min(1, 2400 / bmp.width);
          var c = document.createElement('canvas');
          c.width = Math.round(bmp.width * scale); c.height = Math.max(1, Math.round(bmp.height * scale));
          var ctx = c.getContext('2d');
          var alpha = /^image\/(png|webp|gif)$/.test(f.type); // 투명 배경 유지
          if (!alpha) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
          ctx.drawImage(bmp, 0, 0, c.width, c.height);
          hdShow(up, await window.siteUploadCanvas(c, alpha ? 'image/png' : 'image/jpeg', 0.86, alpha ? 'header.png' : 'header.jpg',
            form.querySelector('input[name="csrf"]').value));
          status.textContent = '업로드했습니다. 저장 버튼을 눌러야 적용됩니다.';
        } catch (e) {
          status.textContent = e.message || '업로드하지 못했습니다.';
        } finally {
          file.value = '';
          uploading--;
        }
      });
    });
  }

  // ---------- 사이트 이름 글꼴 미리보기 ----------
  var tfSel = form.querySelector('[data-tf-select]');
  var tfSample = form.querySelector('[data-tf-sample]');
  if (tfSel && tfSample) {
    var titleIn = form.querySelector('input[name="site_title"]');
    var tbCheck = form.querySelector('[data-tb-check]');
    var twCheck = form.querySelector('[data-tw-check]');
    var twcSel = form.querySelector('[data-twc-select]');
    var tfText = form.querySelector('[data-tf-text]');
    var HAND = (tfSel.dataset.hand || '').split(' ');
    var tfUpdate = function () {
      var f = tfSel.value;
      tfSample.className = 'tf-sample'
        + (f === 'pretendard' ? '' : ' tf-' + f + (HAND.indexOf(f) >= 0 ? ' tf-hand' : '')) +
        (tbCheck && tbCheck.checked ? ' tb' : '') +
        (twCheck && twCheck.checked ? ' tw' + (twcSel && twcSel.value === 'text' ? ' twc-text' : '') : '');
    };
    tfSel.addEventListener('change', tfUpdate);
    if (tbCheck) tbCheck.addEventListener('change', tfUpdate);
    if (twCheck) twCheck.addEventListener('change', tfUpdate);
    if (twcSel) twcSel.addEventListener('change', tfUpdate);
    if (titleIn) titleIn.addEventListener('input', function () {
      (tfText || tfSample).textContent = titleIn.value || ' ';
    });
  }

  // ---------- 포인트 색상·버튼 글자색 미리보기 ----------
  var acPrev = form.querySelector('[data-ac-prev]');
  if (acPrev) {
    var acSec = document.getElementById('accent-color');
    var acField = acSec.querySelector('[data-color-field]');
    var INK = JSON.parse(acPrev.dataset.inks);
    var acShow = function () {
      var hex = acField.querySelector('[data-color-pick]').value.toLowerCase();
      var set = function (box, color, ink) {
        box.style.setProperty('--ac', color);
        box.style.setProperty('--ac-ink', INK[ink]);
      };
      set(acPrev.children[0], hex, acSec.querySelector('[data-ink-light]').value);
      set(acPrev.children[1], hex === acField.dataset.default ? acPrev.dataset.defaultDark : 'color-mix(in srgb,' + hex + ' 60%,#fff)',
        acSec.querySelector('[data-ink-dark]').value);
    };
    // 색 칸(site.js)이 값을 맞춘 뒤에 이 상자까지 올라온 신호를 받음
    ['input', 'change', 'click'].forEach(function (ev) { acSec.addEventListener(ev, acShow); });
  }

  // ---------- 저장하지 못한 내용 되살리기 ----------
  if (window.siteUnsaved) {
    var knownKeys = rows().map(function (r) { return r.dataset.key; }).filter(Boolean);
    window.siteUnsaved(form, 'settings', '/settings', function () {
      // cats_base 는 빼야 저장할 때 괜히 "다른 창에서 바뀜"이 되지 않음
      return {
        f: window.siteUnsaved.fields(form, ['csrf', 'tab', 'categories_json', 'cats_base']),
        cats: (packCats(), JSON.parse(jsonField.value || '[]')),
        known: knownKeys
      };
    }, function (d) {
      var byKey = {};
      rows().forEach(function (r) { if (r.dataset.key) byKey[r.dataset.key] = r; });
      var order = (d.cats || []).map(function (x) {
        if (x.key && !byKey[x.key]) return null; // 그사이 지운 카테고리
        var r = (x.key && byKey[x.key]) || newRow();
        if (x.key) delete byKey[x.key];
        r.querySelector('.cat-name').value = x.name || '';
        r.querySelector('.cat-game').checked = !!x.game;
        r.querySelector('.cat-novel').checked = !!x.novel;
        return r;
      });
      order = order.filter(Boolean);
      if (order.length) {
        var known = d.known || [];
        Object.keys(byKey).forEach(function (k) {
          if (d.known && known.indexOf(k) < 0) { order.push(byKey[k]); return; } // 나중에 생긴 카테고리는 둠
          removedWithPosts += parseInt(byKey[k].dataset.count, 10) || 0; byKey[k].remove();
        });
        order.forEach(function (r) { list.appendChild(r); });
        refreshMove();
      }
      window.siteUnsaved.fill(form, d.f || {});
      if (favInput) favShow(favInput.value);
      hdUps.forEach(function (up) { hdShow(up, up.querySelector('input[type="hidden"]').value); });
    });
  }
})();
