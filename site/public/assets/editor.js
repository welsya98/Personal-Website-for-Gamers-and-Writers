/* 글쓰기 에디터: TinyMCE 6 + HTML 직접 편집 + 대용량 스크린샷 일괄 업로드 */
(function () {
  'use strict';
  var form = document.getElementById('write-form');
  if (!form || !window.tinymce) return;

  // ---------- 새 글 임시 저장 칸을 탭마다 따로 ----------
  // 새 글 탭끼리 임시 저장본을 덮어쓰지 않게 칸마다 '-alive' 표시(화면번호:시각:예약)를 둠
  // 3분 여유: 뒤에 둔 탭은 브라우저가 타이머를 늦춤
  // 저장을 누르면 15분 예약: 저장 실패·재로그인 뒤 같은 탭이 그 칸을 이어 씀
  if (form.dataset.draftKey === 'site-draft-new') {
    try {
      var BASE = 'site-draft-new';
      var prevTok = sessionStorage.getItem('draft-new-tok');
      var pageTok = Math.random().toString(36).slice(2, 10);
      var busy = function (k) {
        var v = String(localStorage.getItem(k + '-alive') || '').split(':');
        var age = Date.now() - (parseInt(v[1], 10) || 0);
        if (v[2] === '1') return age < 900000 && !(prevTok && v[0] === prevTok);
        return age < 180000;
      };
      var mine = sessionStorage.getItem('draft-new-key');
      var key = mine && mine.indexOf(BASE) === 0 && !busy(mine) ? mine
        : !busy(BASE) ? BASE : BASE + '-' + Math.random().toString(36).slice(2, 10);
      if (key === BASE && !localStorage.getItem(BASE + '-draft')) {
        var best = null, bestAt = 0;
        for (var i = 0; i < localStorage.length; i++) {
          var tk = localStorage.key(i);
          var m = tk && /^(site-draft-new-[a-z0-9]+)-time$/.exec(tk);
          if (!m || busy(m[1]) || !localStorage.getItem(m[1] + '-draft')) continue;
          var t = parseInt(localStorage.getItem(tk), 10) || 0;
          if (t > bestAt) { best = m[1]; bestAt = t; }
        }
        if (best) {
          ['-draft', '-time', '-fields'].forEach(function (x) {
            var v = localStorage.getItem(best + x);
            if (v != null) localStorage.setItem(BASE + x, v);
            localStorage.removeItem(best + x);
          });
          localStorage.removeItem(best + '-alive');
        }
      }
      sessionStorage.setItem('draft-new-key', key);
      sessionStorage.setItem('draft-new-tok', pageTok);
      form.dataset.draftKey = key;
      var reserved = false;
      // 지울 때는 표식이 이 화면 것일 때만 (그사이 다른 탭이 이 칸에 쓴 표식은 지우지 않음)
      var dropMine = function () {
        if (String(localStorage.getItem(key + '-alive') || '').split(':')[0] === pageTok) localStorage.removeItem(key + '-alive');
      };
      // 휴대폰 브라우저는 뒤로 간 탭을 얼려(타이머가 멈춤) 표식이 낡으므로, 그사이 다른 탭이 이 칸을 가져갔을 수 있음.
      // 깨어나 표식을 다시 쓰기 전에 주인을 보고, 다른 화면이 쓰는 중이면 이 화면은 새 칸으로 옮김 (쓰던 내용도 그리로)
      var moveSlot = function () {
        key = BASE + '-' + Math.random().toString(36).slice(2, 10);
        form.dataset.draftKey = key;
        sessionStorage.setItem('draft-new-key', key);
        var ed = window.tinymce && tinymce.get('editor-area');
        if (ed && ed.initialized) {
          ed.options.set('autosave_prefix', key + '-');
          var body = ed.getContent();
          if (body) { localStorage.setItem(key + '-draft', body); localStorage.setItem(key + '-time', String(Date.now())); }
        }
      };
      var beat = function () {
        // 다른 탭에서 로그아웃함: 표식을 다시 쓰지 않음 (다시 로그인해 새 글을 열 때 쓰는 중인 칸으로 오인)
        if (window.siteDraftsOff) { clearInterval(beatTimer); try { dropMine(); } catch (e) { /* 무시 */ } return; }
        try {
          var v = String(localStorage.getItem(key + '-alive') || '').split(':');
          if (v[0] && v[0] !== pageTok && busy(key)) moveSlot();
          localStorage.setItem(key + '-alive', pageTok + ':' + Date.now() + ':' + (reserved ? '1' : ''));
        } catch (e) { /* 가득 참 */ }
      };
      beat();
      var beatTimer = setInterval(beat, 5000);
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') beat(); }); // (깨어나자마자 확인)
      // 창 단계에서 들음: 확인 단계가 제출을 취소했으면 예약하지 않음
      window.addEventListener('submit', function (e) {
        if (e.target === form && !e.defaultPrevented) { reserved = true; beat(); }
      });
      window.addEventListener('pagehide', function () {
        clearInterval(beatTimer);
        if (!reserved) try { dropMine(); } catch (e) { /* 무시 */ }
      });
      window.addEventListener('pageshow', function (e) {
        if (e.persisted) { reserved = false; beat(); beatTimer = setInterval(beat, 5000); }
      });
    } catch (e) { /* 저장 공간 없음: 기본 칸 */ }
  }

  var CSRF = form.dataset.csrf;
  var UPLOAD_URL = form.dataset.upload;
  var MAX_MB = parseInt(form.dataset.maxmb, 10) || 20;
  var modeSel = document.getElementById('img-mode');
  var statusEl = document.getElementById('upload-status');
  var htmlArea = document.getElementById('html-source');
  var contentField = document.getElementById('content-field');
  var htmlMode = false;
  var pending = 0;

  // ---------- 게임 정보 입력란 ----------
  var cat = document.getElementById('category');
  var gameFields = document.getElementById('game-fields');
  if (cat && gameFields) {
    var gameCats = [];
    try { gameCats = JSON.parse(form.dataset.gameCats || '[]'); } catch (e) {}
    var novelCats = [];
    try { novelCats = JSON.parse(form.dataset.novelCats || '[]'); } catch (e) {}
    var novelFields = document.getElementById('novel-fields');
    var syncGame = function () {
      gameFields.hidden = gameCats.indexOf(cat.value) < 0;
      var isNovel = novelCats.indexOf(cat.value) >= 0;
      if (novelFields) novelFields.hidden = !isNovel;
      var ed = window.tinymce && tinymce.get('editor-area');
      if (ed && ed.getBody()) ed.getBody().classList.toggle('nv-indent', isNovel);
    };
    cat.addEventListener('change', syncGame);
    syncGame();
  }

  // ---------- 이미지 처리 ----------
  try { var saved = localStorage.getItem('imgMode'); if (saved) modeSel.value = saved; } catch (e) {}
  modeSel.addEventListener('change', function () {
    try { localStorage.setItem('imgMode', modeSel.value); } catch (e) {}
  });

  function setStatus(t) { statusEl.textContent = t || ''; }

  function canvasToBlob(c, type, q) {
    return new Promise(function (r) { c.toBlob(r, type, q); });
  }

  var THUMB_W = parseInt(form.dataset.thumb, 10) || 480;
  var MID_W = 1280, MID_FROM = 1600;

  async function encode(c, q) {
    var blob = await canvasToBlob(c, 'image/webp', q);
    if (!blob || blob.type !== 'image/webp') {
      var ctx = c.getContext('2d');
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      blob = await canvasToBlob(c, 'image/jpeg', q);
    }
    return blob;
  }

  async function makeThumb(bmp) {
    var w = bmp.width, h = bmp.height;
    if (w <= THUMB_W) return null;
    var tw = THUMB_W, th = Math.round(h * tw / w), sh = h;
    if (th > tw * 1.5) { th = Math.round(tw * 1.5); sh = Math.round(th * w / tw); }
    var c = document.createElement('canvas');
    c.width = tw; c.height = th;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, tw, th);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, sh, 0, 0, tw, th);
    // 썸네일은 JPEG: 링크 미리보기가 WebP를 못 읽는 경우가 있음
    return canvasToBlob(c, 'image/jpeg', 0.82);
  }

  async function prepareImage(file) {
    var mode = modeSel.value;
    var bmp;
    try { bmp = await createImageBitmap(file); } catch (e) { return { file: file }; }
    var origW = bmp.width, origH = bmp.height;
    var out = { file: file, width: origW, height: origH, thumb: null };
    try { out.thumb = await makeThumb(bmp); } catch (e) {}

    if (mode !== 'original' && file.type !== 'image/gif' && file.type !== 'image/svg+xml') {
      var w = origW, h = origH;
      var max = parseInt(mode, 10) || 0;
      if (max && w > max) { h = Math.round(h * max / w); w = max; }
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(bmp, 0, 0, w, h);
      var blob = await encode(c, 0.9);
      // 변환본이 더 크면 원본 사용. 단 AVIF 는 서버가 위치 정보를 못 지우므로 항상 변환본
      if (blob && (file.type === 'image/avif' || !(w === origW && blob.size >= file.size))) {
        var ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
        var base = (file.name || 'image').replace(/\.[^.]+$/, '');
        out.file = new File([blob], base + '.' + ext, { type: blob.type });
        out.width = w; out.height = h;
      }
    }
    if (out.width > MID_FROM && (out.file.type === 'image/webp' || out.file.type === 'image/jpeg')) {
      try {
        var mc = document.createElement('canvas');
        mc.width = MID_W; mc.height = Math.round(origH * MID_W / origW);
        mc.getContext('2d').drawImage(bmp, 0, 0, mc.width, mc.height);
        out.mid = await encode(mc, 0.86);
        out.midWidth = MID_W;
      } catch (e) { out.mid = null; }
    }
    if (bmp.close) bmp.close();
    return out;
  }

  function upload(prep, onProgress) {
    var file = prep.file;
    return new Promise(function (resolve, reject) {
      if (file.size > MAX_MB * 1024 * 1024) {
        return reject(new Error(file.name + ': ' + MAX_MB + 'MB 초과'));
      }
      var fd = new FormData();
      fd.append('file', file, file.name);
      if (prep.width) { fd.append('width', prep.width); fd.append('height', prep.height); }
      // 너무 큰 썸네일·중간 크기는 보내지 않음 (서버 요청 크기 한도)
      if (prep.thumb && prep.thumb.size < 2 * 1024 * 1024)
        fd.append('thumb', prep.thumb, 'thumb.' + (prep.thumb.type === 'image/webp' ? 'webp' : 'jpg'));
      if (prep.mid && prep.mid.size < 4 * 1024 * 1024) {
        fd.append('mid', prep.mid, 'mid.' + (prep.mid.type === 'image/webp' ? 'webp' : 'jpg'));
        fd.append('mid_width', prep.midWidth);
      }
      var x = new XMLHttpRequest();
      x.open('POST', UPLOAD_URL);
      x.setRequestHeader('X-CSRF-Token', CSRF);
      x.upload.onprogress = function (e) {
        if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total * 100);
      };
      x.onload = function () {
        var j;
        try { j = JSON.parse(x.responseText); } catch (e) {
          return reject(new Error('서버 응답 오류 (' + x.status + ')'
            + (x.status === 413 ? ' — 파일이 서버 한도보다 큽니다' : '')));
        }
        if (x.status >= 200 && x.status < 300 && j.location) resolve(j);
        else reject(new Error(j.error || '업로드 실패'));
      };
      x.onerror = function () { reject(new Error('네트워크 오류')); };
      x.send(fd);
    });
  }

  function srcsetAttrs(j) {
    return j.mid && j.width ? {
      srcset: j.mid + ' ' + j.midWidth + 'w, ' + j.location + ' ' + j.width + 'w',
      sizes: '(max-width: 760px) 100vw, 760px'
    } : null;
  }

  var uploaded = {};
  function applyUploaded(editor) {
    if (!editor || !editor.getBody()) return;
    Array.prototype.forEach.call(editor.getBody().querySelectorAll('img'), function (img) {
      var j = uploaded[img.getAttribute('src')];
      if (!j) return;
      var attrs = srcsetAttrs(j) || {};
      if (j.width && !img.getAttribute('width')) { attrs.width = j.width; attrs.height = j.height; }
      if (img.getAttribute('srcset')) { delete attrs.srcset; delete attrs.sizes; }
      editor.dom.setAttribs(img, attrs);
    });
  }

  async function processAndUpload(file, onProgress) {
    pending++;
    try {
      var f = await prepareImage(file);
      return await upload(f, onProgress);
    } finally {
      pending--;
    }
  }

  // ---------- 여러 장 일괄 업로드 ----------
  var picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'image/*';
  picker.multiple = true;
  picker.hidden = true;
  document.body.appendChild(picker);

  // items: 넣기 창에서 정한 순서의 [{ file } 새로 올릴 것 | { tag } 이미 글에 있는 사진]
  // layout: '' = 한 장씩(기본), 'cols-2' · 'cols-3' · 'webtoon' = 한 묶음(.img-group)
  // target: 고치는 중인 묶음(있으면 그 자리를 바꿔 끼움), snap: 편집 창을 열 때의 묶음 모양
  var groupBusy = 0; // 묶음 넣기·교체가 끝나기 전(업로드 중)에는 HTML 탭 전환·등록을 막음
  async function insertItems(editor, items, layout, target, snap) {
    groupBusy++;
    try { await insertItemsNow(editor, items, layout, target, snap); } finally { groupBusy--; }
  }
  async function insertItemsNow(editor, items, layout, target, snap) {
    var news = items.filter(function (it) { return it.file; }).length;
    var n = news ? editor.notificationManager.open({ text: '이미지 준비 중… 0/' + news, type: 'info', progressBar: true, closeButton: false }) : null;
    var ok = 0, fails = [], tags = [], k = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it.file) { tags.push(it.tag); continue; }
      var idx = k++;
      n.text('이미지 업로드 중… ' + (idx + 1) + '/' + news);
      setStatus('업로드 ' + (idx + 1) + '/' + news);
      try {
        var j = await processAndUpload(it.file, function (p) {
          n.progressBar.value(Math.round((idx + p / 100) / news * 100));
        });
        var dims = j.width ? ' width="' + j.width + '" height="' + j.height + '"' : '';
        var ss = srcsetAttrs(j);
        var set = ss ? ' srcset="' + ss.srcset + '" sizes="' + ss.sizes + '"' : '';
        tags.push('<img src="' + j.location + '"' + dims + set + ' alt="">');
        ok++;
      } catch (e) {
        fails.push(e.message);
      }
    }
    var skip = '';
    if (target) {
      // 교체: 업로드 중에 묶음이 지워졌거나(실행 취소 포함) 다른 편집으로 바뀌었으면, 또는 실패가 있으면 손대지 않음
      if (fails.length) skip = '업로드에 실패한 이미지가 있어 묶음 이미지를 수정하지 못했습니다.';
      else if (!editor.getBody().contains(target) || groupSnap(target) !== snap) skip = '편집하는 사이 묶음 이미지가 수정되거나 삭제되어 실패했습니다.';
    }
    if (!skip && tags.length) placeImages(editor, layout, tags, target);
    if (n) {
      n.close();
      setStatus('');
      // 묶음이 그사이 바뀌어 적용하지 않았으면 '업로드 완료'는 띄우지 않음(헷갈림). 실패가 있으면 실패 목록은 보여 줌
      if (!skip || fails.length) editor.notificationManager.open({
        text: ok + '장 업로드 완료' + (fails.length ? ' · 실패 ' + fails.length + '장: ' + fails.join(' / ') : ''),
        type: fails.length ? 'warning' : 'success',
        timeout: fails.length ? 0 : 3000,
        closeButton: true
      });
    }
    if (skip) editor.notificationManager.open({ text: skip, type: 'warning', closeButton: true });
    editor.focus();
  }
  function byName(a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }); }

  // ---------- 사진 묶음 (.img-group) ----------
  // 편집 화면에서는 한 덩어리로 다룸(눌러서 편집·삭제). 글에는 contenteditable 을 남기지 않음
  var GROUP_LAYOUTS = ['cols-2', 'cols-3', 'webtoon'];
  function lockGroups(root) {
    Array.prototype.forEach.call(root.querySelectorAll('.img-group'), function (g) { g.setAttribute('contenteditable', 'false'); });
  }
  // 글 화면과 같은 폭으로 보여 줌. 사진엔 저장되지 않는 임시 표시(data-fit)만 달고 폭은 편집 창 <head> 의 style 에 둠
  var fitMod = null, fitKeys = {}, fitCount = 0;
  function fitGroups(editor) {
    if (!fitMod || !editor || !editor.getBody()) return;
    var doc = editor.getDoc(), sheet = doc.getElementById('img-fit-css');
    if (!sheet) {
      sheet = doc.createElement('style');
      sheet.id = 'img-fit-css';
      doc.head.appendChild(sheet);
      fitKeys = {};
    }
    Array.prototype.forEach.call(editor.getBody().querySelectorAll('.img-group'), function (g) {
      var imgs = Array.prototype.slice.call(g.querySelectorAll('img')), cols = { 'cols-2': 2, 'cols-3': 3 }[groupLayout(g)];
      var styles = cols && onlyImages(g) ? fitMod.fitStyles(imgs.map(function (m) {
        return fitMod.imgSize(m.getAttribute('width'), m.getAttribute('height'), m.getAttribute('style'));
      }), cols) : null;
      if (styles) g.setAttribute('data-fit', ''); else g.removeAttribute('data-fit');
      imgs.forEach(function (m, i) {
        if (!styles) { m.removeAttribute('data-fit'); return; }
        var css = styles[i];
        if (!fitKeys[css]) {
          fitKeys[css] = String(++fitCount);
          sheet.appendChild(doc.createTextNode('img[data-fit="' + fitKeys[css] + '"]{' + css + '}'));
        }
        m.setAttribute('data-fit', fitKeys[css]);
      });
    });
  }
  function groupLayout(g) {
    for (var i = 0; i < GROUP_LAYOUTS.length; i++) if (g.classList.contains(GROUP_LAYOUTS[i])) return GROUP_LAYOUTS[i];
    return '';
  }
  // 편집기 내부 표시를 뺀 묶음 모양 (편집 창을 연 뒤 바뀌었는지 비교)
  function groupSnap(g) {
    var c = g.cloneNode(true);
    [c].concat(Array.prototype.slice.call(c.querySelectorAll('*'))).forEach(function (el) {
      Array.prototype.slice.call(el.attributes).forEach(function (at) { if (at.name === 'contenteditable' || at.name === 'data-fit' || /^data-mce-/.test(at.name)) el.removeAttribute(at.name); });
    });
    return c.outerHTML;
  }
  // 이미지만 든 묶음인지 (HTML 탭에서 링크·글을 넣었으면 편집 창이 그걸 지우므로 열지 않음)
  function onlyImages(g) {
    return Array.prototype.every.call(g.childNodes, function (n) {
      if (n.nodeType === 3) return !n.textContent.trim();
      return n.nodeType === 1 && (n.nodeName === 'IMG' || n.getAttribute('data-mce-bogus'));
    });
  }
  function selectedGroup(editor) {
    var node = editor.selection.getNode();
    return node && node.closest ? node.closest('.img-group') : null;
  }
  function placeImages(editor, layout, tags, target) {
    var html = layout && GROUP_LAYOUTS.indexOf(layout) >= 0
      ? '<div class="img-group ' + layout + '">' + tags.join('') + '</div>'
      : tags.map(function (t) { return '<p>' + t + '</p>'; }).join('');
    editor.undoManager.transact(function () {
      var body = editor.getBody(), after = null;
      if (target) {
        // 고친 묶음은 제자리에서 바꿔 끼우고, 바로 다음 줄에 커서 (접기 안이면 접기 안에 머묾)
        var parent = target.parentNode, next = target.nextElementSibling;
        editor.dom.setOuterHTML(target, html);
        if (next && next.nodeName === 'P') after = next;
        else {
          after = editor.dom.create('p', {}, '<br>');
          parent.insertBefore(after, next);
        }
      } else {
        editor.selection.collapse(false); // 올리는 동안 골라 둔 글을 지우지 않고 그 뒤에 넣음
        editor.insertContent(html + (layout ? '<p data-ig-after="1"><br></p>' : ''));
        after = body.querySelector('[data-ig-after]');
        if (after) after.removeAttribute('data-ig-after');
      }
      lockGroups(body);
      fitGroups(editor);
      if (after) editor.selection.setCursorLocation(after, 0);
    });
    editor.setDirty(true);
    editor.nodeChanged();
  }

  // ---------- 넣기·편집 창: 배치 고르기 + 순서 바꾸기 ----------
  var LAYOUT_CHOICES = [['', '기본'], ['cols-2', '2열'], ['cols-3', '3열'], ['webtoon', '웹툰']];
  function openGroupDialog(editor, target) {
    var items = [], layout = target ? groupLayout(target) : '', snap = target ? groupSnap(target) : '';
    var back = document.createElement('div');
    back.className = 'ig-dlg-back';
    back.innerHTML =
      '<div class="ig-dlg" role="dialog" aria-modal="true" aria-labelledby="ig-dlg-t">' +
        '<div class="ig-hd"><b id="ig-dlg-t">' + (target ? '묶음 이미지 편집' : '이미지 여러 장 넣기') + '</b><button type="button" class="ig-x" aria-label="닫기">✕</button></div>' +
        '<div class="ig-bd">' +
          '<div class="ig-lay" role="radiogroup" aria-label="배치">' + LAYOUT_CHOICES.map(function (c) {
            var cells = c[0] === 'cols-2' ? 4 : c[0] === 'cols-3' ? 6 : 3;
            return '<button type="button" role="radio" data-layout="' + c[0] + '"><span class="ig-ic ig-ic-' + (c[0] || 'one') + '">' +
              new Array(cells + 1).join('<i></i>') + '</span>' + c[1] + '</button>';
          }).join('') + '</div>' +
          '<div class="ig-lbl"><span>이미지 첨부 시 파일 이름순으로 정렬됩니다.</span></div>' +
          '<button type="button" class="ig-drop">이미지 추가<span>클릭하거나 파일을 드래그하세요.</span></button>' +
          '<ol class="ig-list"></ol>' +
          '<p class="ig-hint">드래그나 ▲▼ 버튼으로 순서를 바꿀 수 있습니다.</p>' +
        '</div>' +
        '<div class="ig-ft"><button type="button" class="ig-more">이미지 추가</button><button type="button" class="ig-cancel">취소</button><button type="button" class="ig-ok"></button></div>' +
      '</div>';
    document.body.appendChild(back);
    var dlg = back.querySelector('.ig-dlg'), list = back.querySelector('.ig-list'), okBtn = back.querySelector('.ig-ok');
    var drop = back.querySelector('.ig-drop');
    var lastFocus = document.activeElement;

    function add(files) {
      var fresh = Array.prototype.filter.call(files, function (f) { return /^image\//.test(f.type); }).sort(byName);
      fresh.forEach(function (f) { items.push({ file: f, url: URL.createObjectURL(f), name: f.name }); });
      render();
    }
    function setLayout(v) {
      layout = v;
      Array.prototype.forEach.call(back.querySelectorAll('[data-layout]'), function (b) {
        b.setAttribute('aria-checked', String(b.getAttribute('data-layout') === v));
      });
    }
    function render() {
      list.innerHTML = '';
      items.forEach(function (it, i) {
        var li = document.createElement('li');
        li.className = 'ig-row';
        li.innerHTML = '<span class="ig-grip" aria-hidden="true">⋮⋮</span><span class="ig-n">' + (i + 1) + '</span><img alt=""><span class="ig-fn"></span>' +
          '<span class="ig-bt"><button type="button" data-mv="-1" aria-label="' + (i + 1) + '번 위로">▲</button><button type="button" data-mv="1" aria-label="' + (i + 1) + '번 아래로">▼</button><button type="button" data-rm aria-label="' + (i + 1) + '번 빼기">✕</button></span>';
        li.querySelector('img').src = it.url;
        li.querySelector('.ig-fn').textContent = it.name;
        li.querySelector('[data-mv="-1"]').disabled = i === 0;
        li.querySelector('[data-mv="1"]').disabled = i === items.length - 1;
        li.dataset.i = i;
        list.appendChild(li);
      });
      var empty = !items.length;
      drop.hidden = !empty;
      list.hidden = empty;
      back.querySelector('.ig-hint').hidden = empty;
      back.querySelector('.ig-more').hidden = empty;
      okBtn.textContent = (target ? '적용' : '첨부') + ' (' + items.length + '장)';
      okBtn.disabled = empty;
    }
    function move(from, to) {
      if (to < 0 || to >= items.length || from === to) return;
      items.splice(to, 0, items.splice(from, 1)[0]);
      render();
    }
    function close() {
      items.forEach(function (it) { if (it.file) URL.revokeObjectURL(it.url); });
      document.removeEventListener('keydown', onKey, true);
      back.remove();
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') {
        // 창 안에서만 돎
        var f = Array.prototype.filter.call(dlg.querySelectorAll('button'), function (b) { return !b.disabled && b.offsetParent !== null; });
        if (!f.length) return;
        var i = f.indexOf(document.activeElement);
        if (i < 0 || (e.shiftKey && i === 0) || (!e.shiftKey && i === f.length - 1)) {
          e.preventDefault();
          f[i < 0 ? 0 : e.shiftKey ? f.length - 1 : 0].focus();
        }
        return;
      }
      var lb = document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-layout]');
      var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (lb && step && dlg.contains(lb)) {
        // 배치 고르기: 방향키로 옆 칸
        e.preventDefault();
        var all = Array.prototype.slice.call(dlg.querySelectorAll('[data-layout]'));
        var nb = all[(all.indexOf(lb) + step + all.length) % all.length];
        setLayout(nb.getAttribute('data-layout'));
        nb.focus();
      }
    }
    document.addEventListener('keydown', onKey, true);
    function pickMore() {
      picker.onchange = function () { add(picker.files); picker.value = ''; };
      picker.click();
    }

    back.addEventListener('click', function (e) {
      var t = e.target;
      if (t === back || t.closest('.ig-x') || t.closest('.ig-cancel')) return close();
      var lb = t.closest('[data-layout]');
      if (lb) return setLayout(lb.getAttribute('data-layout'));
      var row = t.closest('.ig-row');
      if (row && t.closest('[data-mv]')) {
        var dir = t.closest('[data-mv]').getAttribute('data-mv');
        var from = +row.dataset.i, to = from + +dir;
        move(from, to);
        var again = list.children[to] && list.children[to].querySelector('[data-mv="' + dir + '"]');
        (again && !again.disabled ? again : list.children[to] && list.children[to].querySelector('[data-mv]:not([disabled])') || okBtn).focus();
        return;
      }
      if (row && t.closest('[data-rm]')) {
        var k = +row.dataset.i;
        if (items[k].file) URL.revokeObjectURL(items[k].url);
        items.splice(k, 1);
        render();
        return (items.length ? okBtn : drop).focus();
      }
      if (t.closest('.ig-more') || t.closest('.ig-drop')) return pickMore();
      if (t.closest('.ig-ok') && items.length) {
        var picked = items.map(function (it) { return it.file ? { file: it.file } : { tag: it.tag }; }), lay = layout;
        close();
        editor.focus();
        insertItems(editor, picked, lay, target, snap);
      }
    });

    // 탐색기에서 창으로 끌어다 놓기
    dlg.addEventListener('dragover', function (e) {
      if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0) { e.preventDefault(); dlg.classList.add('ig-over'); }
    });
    dlg.addEventListener('dragleave', function (e) { if (!dlg.contains(e.relatedTarget)) dlg.classList.remove('ig-over'); });
    dlg.addEventListener('drop', function (e) {
      dlg.classList.remove('ig-over');
      if (!e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault();
      add(e.dataTransfer.files);
    });

    // 끌어서 순서 바꾸기 (마우스·터치 공통)
    var drag = null;
    list.addEventListener('pointerdown', function (e) {
      // 손잡이에서만 끌기 시작 (줄의 나머지는 폰에서 스크롤되게)
      var row = e.target.closest('.ig-grip') && e.target.closest('.ig-row');
      if (!row || e.button > 0) return;
      e.preventDefault();
      drag = { row: row, from: +row.dataset.i, id: e.pointerId };
      row.classList.add('drag');
      try { list.setPointerCapture(e.pointerId); } catch (_) {}
    });
    list.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var rows = Array.prototype.slice.call(list.children);
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (r === drag.row) continue;
        var bx = r.getBoundingClientRect(), mid = bx.top + bx.height / 2;
        var pos = rows.indexOf(drag.row);
        if (i < pos && e.clientY < mid) { list.insertBefore(drag.row, r); break; }
        if (i > pos && e.clientY > mid) { list.insertBefore(drag.row, r.nextSibling); break; }
      }
    });
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var to = Array.prototype.indexOf.call(list.children, drag.row), from = drag.from;
      drag.row.classList.remove('drag');
      drag = null;
      if (to !== from) move(from, to); else render();
    }
    list.addEventListener('pointerup', endDrag);
    list.addEventListener('pointercancel', endDrag);

    if (target) {
      // 이미 글에 있는 사진: 태그를 그대로 다시 씀(편집기 내부 표시는 뺌)
      Array.prototype.forEach.call(target.querySelectorAll('img'), function (img) {
        var c = img.cloneNode(false);
        Array.prototype.slice.call(c.attributes).forEach(function (at) { if (at.name === 'data-fit' || /^data-mce-/.test(at.name)) c.removeAttribute(at.name); });
        var src = c.getAttribute('src') || '';
        var name = src.split('/').pop().split('?')[0];
        try { name = decodeURIComponent(name); } catch (_) {}
        items.push({ tag: c.outerHTML, url: img.currentSrc || img.src, name: name });
      });
    }
    setLayout(layout);
    render();
    (items.length ? back.querySelector('[aria-checked="true"]') : drop).focus();
  }

  // ---------- 글자 굵기 ----------
  var WEIGHTS = [
    ['얇게', '300'], ['보통', '400'], ['중간', '500'], ['약간 굵게', '600'], ['굵게', '700'], ['아주 굵게', '800']
  ];
  var weightFormats = {};
  WEIGHTS.forEach(function (w) { weightFormats['fw' + w[1]] = { inline: 'span', styles: { 'font-weight': w[1] } }; });
  weightFormats.spoiler = { inline: 'span', classes: 'spoiler' };

  var isDark = function () {
    var t = document.documentElement.getAttribute('data-theme');
    return t === 'dark' || (!t && window.matchMedia('(prefers-color-scheme: dark)').matches);
  };
  var dark = isDark();

  var phone = window.matchMedia('(max-width: 767px)').matches;

  // ---------- 편집기 안내 문구: 한국어 ----------
  // TinyMCE 한국어 팩(vendor/tinymce/langs/ko_KR.js, 먼저 불러옴)의 번역을 아래 문구가 덮어씀
  tinymce.addI18n('ko_KR', {
    'Undo': '실행 취소',
    'Redo': '다시 실행',
    'Cut': '잘라내기',
    'Copy': '복사',
    'Paste': '붙여넣기',
    'Select all': '모두 선택',
    'Ok': '확인',
    'Cancel': '취소',
    'Paragraph': '본문',
    'Source': '주소',
    'Alternative description': '대체 텍스트',
    'Image is decorative': '꾸밈용 이미지 (설명 읽지 않음)',
    'Advanced': '고급',
    'Paste or type a link': '링크를 붙여넣거나 입력하세요',
    'Open link in...': '링크 여는 곳',
    'Replace with': '바꿀 내용',
    '{0} words': '{0}단어',
    'Word count': '글자 수',
    'Words': '단어',
    'Characters': '글자',
    'Characters (no spaces)': '글자 (공백 제외)',
    'Fullscreen': '전체 화면',
    'Restore last draft': '임시저장 복원',
    'Reveal or hide additional toolbar items': '도구 더 보기',
    'Toggle accordion': '접기 / 펼치기',
    'Delete accordion': '접기 영역 삭제',
    '{0} columns, {1} rows': '{0}열 {1}행',
    'Text color {0}': '글자 색 {0}',
    'Background color {0}': '배경 색 {0}',
    'Saturation {0}%, Brightness {1}%': '채도 {0}%, 밝기 {1}%',
    'Block {0}': '문단 {0}',
    'Font {0}': '글꼴 {0}',
    'Font size {0}': '글자 크기 {0}',
    'Press the Up and Down arrow keys to resize the editor.': '위아래 화살표 키로 편집기 크기를 바꿀 수 있습니다.',
    'Press the arrow keys to resize the editor.': '화살표 키로 편집기 크기를 바꿀 수 있습니다.'
  });

  tinymce.init({
    selector: '#editor-area',
    language: 'ko_KR',
    promotion: false,
    cache_suffix: '?v=' + tinymce.majorVersion + '.' + tinymce.minorVersion,
    branding: false,
    skin: dark ? 'oxide-dark' : 'oxide',
    // 편집기가 불러오는 파일에는 integrity 를 못 붙이므로 고정 주소(.css)를 씀
    content_css: [
      '/assets/fonts/maruburi.css?' + ((form.dataset.contentCss || '').split('?')[1] || ''),
      'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.css',
      'https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@400;700&display=swap',
      form.dataset.contentCss
    ],
    body_class: 'entry',
    content_style: 'body{max-width:760px;margin:28px auto;padding:0 20px}',
    plugins: (phone ? 'autoresize ' : '')
      + 'autosave code link lists advlist image media table charmap wordcount fullscreen searchreplace quickbars accordion',
    menubar: false,
    toolbar_mode: 'sliding',
    toolbar_sticky: true,
    toolbar_sticky_offset: window.matchMedia && window.matchMedia('(max-width: 1199px)').matches ? 56 : 0,
    toolbar: 'undo redo | blocks fontfamily fontsize fontweight lineheight | alignjustify alignleft aligncenter alignright | ' +
             'bold italic underline strikethrough | forecolor backcolor | hr blockquote fold spoiler | numlist bullist table | ' +
             'image multiupload media link | removeformat searchreplace restoredraft | fullscreen',
    quickbars_selection_toolbar: 'bold italic fontsize fontweight forecolor spoiler | link blockquote',
    quickbars_insert_toolbar: false,
    block_formats: '본문=p; 제목 1=h2; 제목 2=h3; 제목 3=h4; 코드=pre',
    font_size_formats: '12px 13px 14px 15px 16px 17px 18px 20px 22px 24px 28px 32px 40px',
    font_family_formats: '기본(마루 부리)=MaruBuri,serif; 고딕(Pretendard)=Pretendard Variable,Pretendard,sans-serif; 명조(Noto Serif KR)=Noto Serif KR,serif; 고정폭=Consolas,monospace',
    line_height_formats: '1.4 1.6 1.8 2 2.2',
    formats: weightFormats,
    height: phone ? undefined : Math.max(420, Math.min(720, window.innerHeight - 200)),
    min_height: phone ? 520 : 320,
    autoresize_bottom_margin: 60,
    resize: !phone,
    // "# 제목" 규칙은 뺌: "#유튜브주소"(영상 넣기)를 쓸 수 있게
    text_patterns: [
      { start: '*', end: '*', format: 'italic' },
      { start: '**', end: '**', format: 'bold' },
      { start: '1. ', cmd: 'InsertOrderedList' },
      { start: '* ', cmd: 'InsertUnorderedList' },
      { start: '- ', cmd: 'InsertUnorderedList' }
    ],
    valid_elements: '*[*]',
    valid_children: '+body[style],+div[style]',
    extended_valid_elements: 'script[*],style[*],iframe[*]',
    convert_urls: false,
    image_dimensions: true,
    image_advtab: true,
    image_caption: true,
    automatic_uploads: true,
    paste_data_images: true,
    images_file_types: 'jpg,jpeg,png,gif,webp,avif',
    images_upload_handler: function (blobInfo, progress) {
      var b = blobInfo.blob();
      var file = new File([b], blobInfo.filename(), { type: b.type });
      return processAndUpload(file, progress)
        .then(function (j) {
          uploaded[j.location] = j;
          var ed = tinymce.get('editor-area');
          setTimeout(function () { applyUploaded(ed); }, 0);
          setTimeout(function () { applyUploaded(ed); }, 500);
          return j.location;
        })
        .catch(function (e) { return Promise.reject({ message: e.message, remove: true }); });
    },
    autosave_ask_before_unload: true,
    autosave_interval: '20s',
    autosave_retention: '1440m',
    autosave_prefix: form.dataset.draftKey + '-',
    autosave_restore_when_empty: true,
    mobile: { toolbar_mode: 'sliding' },

    setup: function (editor) {
      var bySelf = false;
      editor.on('PreInit', function () {
        editor.getDoc().documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
      });
      editor.on('PreInit', function () { editor.serializer.addTempAttr('data-fit'); });
      import('/assets/img-fit.js' + (/\?v=[^&]*/.exec(form.dataset.contentCss || '') || [''])[0])
        .then(function (m) { fitMod = m; if (editor.initialized) fitGroups(editor); }, function () {});
      editor.on('init', function () { fitGroups(editor); });
      // iframe 이 든 글은 실행 취소·다시 실행 때 SetContent 가 오지 않음
      editor.on('Undo Redo', function () { fitGroups(editor); });
      // 달 버튼: 편집기 색·도구 모양도 새로고침 없이 따라 바꿈
      editor.on('init', function () {
        new MutationObserver(function () {
          var d = isDark();
          editor.getDoc().documentElement.setAttribute('data-theme', d ? 'dark' : 'light');
          [document, editor.getDoc()].forEach(function (doc) {
            Array.prototype.forEach.call(doc.querySelectorAll('link[href*="/skins/ui/oxide"]'), function (l) {
              l.href = l.href.replace(/\/skins\/ui\/oxide(-dark)?\//, d ? '/skins/ui/oxide-dark/' : '/skins/ui/oxide/');
            });
          });
        }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      });
      editor.ui.registry.addIcon('spoiler', '<svg width="24" height="24"><path fill-rule="nonzero" d="M3.7 2.3 21.7 20.3l-1.4 1.4-3.2-3.2A10.4 10.4 0 0 1 12 20c-4.3 0-7.9-2.6-10-8 .9-2.3 2.2-4.2 3.8-5.6L2.3 3.7l1.4-1.4ZM7.2 7.8A9.6 9.6 0 0 0 4.2 12c1.8 3.9 4.6 6 7.8 6 1.3 0 2.6-.4 3.7-1L14 15.4a3.5 3.5 0 0 1-5.4-5.4L7.2 7.8ZM12 4c4.3 0 7.9 2.6 10 8-.6 1.6-1.5 3-2.5 4.1l-1.4-1.4c.7-.8 1.2-1.7 1.7-2.7C18 8.1 15.2 6 12 6c-.8 0-1.5.1-2.2.3L8.2 4.7C9.4 4.2 10.7 4 12 4Z"/></svg>');
      editor.ui.registry.addToggleButton('spoiler', {
        icon: 'spoiler',
        tooltip: '스포일러 내용을 회색 막대로 가리고, 클릭 시 보입니다.',
        onAction: function () { editor.formatter.toggle('spoiler'); editor.nodeChanged(); },
        onSetup: function (api) {
          api.setActive(editor.formatter.match('spoiler'));
          var hook = editor.formatter.formatChanged('spoiler', function (on) { api.setActive(on); });
          return function () { hook.unbind(); };
        }
      });
      // 글 화면에서 붙는 표시는 저장하지 않음
      editor.on('PreProcess', function (e) {
        Array.prototype.forEach.call(e.node.querySelectorAll('span.spoiler'), function (el) {
          el.classList.remove('open');
          ['role', 'tabindex', 'data-mce-tabindex', 'aria-expanded', 'title'].forEach(function (k) { el.removeAttribute(k); });
        });
      });
      editor.on('init', function () {
        contentField.name = 'content';
        document.getElementById('editor-area').removeAttribute('name');
        // 다른 탭에서 이미 로그아웃했으면 임시 저장을 끔
        if (window.siteDraftsOff && window.siteDraftsHook) window.siteDraftsHook(editor);
        bySelf = true;
        try { restoreUnsaved(editor); } finally { bySelf = false; }
        if (form.querySelector('.error')) { fieldsChanged = true; editor.setDirty(true); }
        if (window.matchMedia) {
          var mq = window.matchMedia('(max-width: 1199px)');
          var onMq = function () {
            editor.options.set('toolbar_sticky_offset', mq.matches ? 56 : 0);
            setTimeout(function () { window.dispatchEvent(new Event('resize')); }, 0);
          };
          if (mq.addEventListener) mq.addEventListener('change', onMq); else if (mq.addListener) mq.addListener(onMq);
        }
        if (syncGame) syncGame();
      });
      // 편집기는 빈 내용을 저장하지 않으므로 예전 임시 저장본을 직접 지움
      editor.on('change', function () { dropIfEmpty(editor); });
      // 되살린 내용은 다시 넣어 다듬음. "저장 안 됨"으로는 두지 않음
      editor.on('RestoreDraft', function () {
        try { editor.setContent(editor.getContent()); } catch (err) { /* 무시 */ }
        if (bySelf || form.querySelector('.draft-note') || form.querySelector('.error')) return;
        var note = document.createElement('p');
        note.className = 'notice draft-note';
        note.setAttribute('role', 'status');
        form.insertBefore(note, form.firstChild);
        setTimeout(function () { note.textContent = '임시 저장글을 불러왔습니다.'; }, 100);
      });
      // 붙여 넣은 일반 텍스트의 맨 바깥 <div>를 <p>로 (들여쓰기·문단 간격이 먹게)
      editor.on('PastePostProcess', function (e) {
        var doc = e.node.ownerDocument;
        Array.prototype.slice.call(e.node.children).forEach(function (el) {
          if (el.nodeName !== 'DIV' || el.attributes.length) return;
          var para = doc.createElement('p');
          while (el.firstChild) para.appendChild(el.firstChild);
          el.parentNode.replaceChild(para, el);
        });
      });
      // ---------- 접기/펼치기 ----------
      editor.ui.registry.addButton('fold', {
        icon: 'accordion-toggle',
        tooltip: '내용 접기/펼치기',
        onAction: function () {
          var body = editor.getBody();
          var tops = [];
          if (!editor.selection.isCollapsed()) {
            editor.selection.getSelectedBlocks().forEach(function (b) {
              while (b && b.parentNode !== body) b = b.parentNode;
              if (b && tops.indexOf(b) < 0 && b.nodeName !== 'DETAILS') tops.push(b);
            });
          }
          if (tops.length) {
            editor.undoManager.transact(function () {
              var d = editor.dom.create('details', { 'class': 'mce-accordion', open: 'open' });
              var s = editor.dom.create('summary', {}, '제목 (클릭 시 펼침)');
              d.appendChild(s);
              body.insertBefore(d, tops[0]);
              tops.forEach(function (b) { d.appendChild(b); });
              editor.selection.select(s, true);
            });
            editor.nodeChanged();
            return;
          }
          var before = body.querySelectorAll('details').length;
          editor.execCommand('InsertAccordion');
          var all = editor.getBody().querySelectorAll('details');
          if (all.length <= before) return;
          var d = editor.selection.getNode().closest('details') || all[all.length - 1];
          var sum = d.querySelector('summary');
          if (sum && /^Accordion summary/i.test(sum.textContent)) sum.textContent = '제목 (클릭 시 펼침)';
          d.querySelectorAll('p').forEach(function (p) {
            if (/^Accordion body/i.test(p.textContent)) p.textContent = '접어 둘 내용을 작성하세요.';
          });
          if (sum) editor.selection.select(sum, true);
          editor.undoManager.add();
        }
      });
      editor.on('PreProcess', function (e) {
        Array.prototype.forEach.call(e.node.querySelectorAll('details'), function (d) { d.removeAttribute('open'); });
      });
      editor.on('SetContent', function () {
        Array.prototype.forEach.call(editor.getBody().querySelectorAll('details'), function (d) {
          d.setAttribute('open', 'open');
        });
        lockGroups(editor.getBody());
        fitGroups(editor);
      });
      editor.on('PreProcess', function (e) {
        Array.prototype.forEach.call(e.node.querySelectorAll('.img-group'), function (g) { g.removeAttribute('contenteditable'); });
      });
      editor.ui.registry.addContextToolbar('fold-tools', {
        predicate: function (node) { return !!(node.closest && node.closest('details')); },
        items: 'accordiontoggle accordionremove',
        position: 'node',
        scope: 'node'
      });

      editor.ui.registry.addButton('multiupload', {
        icon: 'gallery',
        tooltip: '이미지 여러 장 한번에 올리기',
        onAction: function () { openGroupDialog(editor, null); }
      });
      // 편집기 안의 묶음을 누르면: 편집(넣기 창을 그 사진들로 다시 엶) · 삭제
      editor.ui.registry.addButton('imggroupedit', {
        icon: 'edit-block',
        tooltip: '묶음 이미지 편집',
        onAction: function () {
          var g = selectedGroup(editor);
          if (!g) return;
          if (!onlyImages(g)) {
            editor.notificationManager.open({ text: '이미지 외 다른 내용(글·링크 등)이 든 묶음 이미지는 편집할 수 없습니다. HTML 탭에서 직접 수정해 주세요.', type: 'warning', closeButton: true });
            return;
          }
          openGroupDialog(editor, g);
        }
      });
      editor.ui.registry.addButton('imggroupremove', {
        icon: 'remove',
        tooltip: '묶음 이미지 삭제',
        onAction: function () {
          var g = selectedGroup(editor);
          if (!g) return;
          // dom.remove 로 지우면 선택이 화면 밖 사본에 남아, 다음 키 입력이 편집기 본문을 통째로 지움
          editor.undoManager.transact(function () { editor.selection.select(g); editor.execCommand('Delete'); });
          editor.setDirty(true);
          editor.nodeChanged();
        }
      });
      editor.ui.registry.addContextToolbar('img-group-tools', {
        predicate: function (node) { return !!(node.closest && node.closest('.img-group')); },
        items: 'imggroupedit imggroupremove',
        position: 'node',
        scope: 'node'
      });

      editor.ui.registry.addIcon('fontweight', '<svg width="24" height="24"><path fill-rule="evenodd" d="M9.91 14.07 14.09 14.07 15.47 17.73 16.69 17.27 12.00 4.86 7.31 17.27 8.53 17.73ZM10.40 12.77 12.00 8.54 13.60 12.77ZM13.33 15.17 14.44 18.12 14.78 18.58 15.29 18.82 15.86 18.76 17.08 18.30 17.54 17.97 17.77 17.45 17.72 16.88 13.03 4.47 12.73 4.04 12.26 3.79 11.74 3.79 11.27 4.04 10.97 4.47 6.28 16.88 6.23 17.45 6.46 17.97 6.92 18.30 8.14 18.76 8.71 18.82 9.22 18.58 9.56 18.12 10.67 15.17ZM9.09 17.94 8.91 18.19 8.63 18.32 8.32 18.29 7.10 17.83 6.85 17.65 6.72 17.37 6.75 17.06 11.44 4.65 11.60 4.41 11.86 4.28 12.14 4.28 12.40 4.41 12.56 4.65 17.25 17.06 17.28 17.37 17.15 17.65 16.90 17.83 15.68 18.29 15.37 18.32 15.09 18.19 14.91 17.94 13.67 14.67 10.33 14.67ZM12.22 16.77 12.95 18.68 13.76 19.82 15.04 20.39 16.43 20.26 17.64 19.80 18.78 18.98 19.35 17.71 19.21 16.32 14.53 3.91 13.79 2.84 12.65 2.24 11.35 2.24 10.21 2.84 9.47 3.91 4.79 16.32 4.65 17.71 5.22 18.98 6.36 19.80 7.57 20.26 8.96 20.39 10.24 19.82 11.05 18.68 11.78 16.77ZM10.12 18.33 9.60 19.05 8.80 19.41 7.93 19.32 6.71 18.86 6.00 18.35 5.63 17.55 5.72 16.67 10.41 4.26 10.87 3.59 11.59 3.21 12.41 3.21 13.13 3.59 13.59 4.26 18.28 16.67 18.37 17.55 18.00 18.35 17.29 18.86 16.07 19.32 15.20 19.41 14.40 19.05 13.88 18.33 12.91 15.77 11.09 15.77Z"/></svg>');
      editor.ui.registry.addMenuButton('fontweight', {
        icon: 'fontweight',
        tooltip: '글자 굵기',
        fetch: function (cb) {
          cb(WEIGHTS.map(function (w) {
            return {
              type: 'menuitem',
              text: w[0] + ' (' + w[1] + ')',
              onAction: function () {
                WEIGHTS.forEach(function (x) { editor.formatter.remove('fw' + x[1]); });
                editor.formatter.apply('fw' + w[1]);
              }
            };
          }));
        }
      });
    }
  });

  // ---------- 기본 편집 / HTML 탭 ----------
  var tabs = document.querySelectorAll('.editor-tabs [data-mode]');
  function setMode(mode) {
    var editor = tinymce.get('editor-area');
    if (!editor) return;
    if (mode === 'html' && !htmlMode && groupBusy > 0) {
      editor.notificationManager.open({ text: '이미지 업로드를 마친 뒤 HTML 탭으로 바꿀 수 있습니다.', type: 'warning', timeout: 3000, closeButton: true });
      return;
    }
    if (mode === 'html' && !htmlMode) {
      htmlArea.value = editor.getContent();
      editor.getContainer().style.display = 'none';
      htmlArea.hidden = false;
      htmlArea.focus();
      htmlMode = true;
    } else if (mode === 'visual' && htmlMode) {
      editor.setContent(htmlArea.value);
      dropIfEmpty(editor);
      htmlArea.hidden = true;
      editor.getContainer().style.display = '';
      htmlMode = false;
    }
    tabs.forEach(function (t) { t.classList.toggle('on', t.dataset.mode === mode); });
  }
  tabs.forEach(function (t) { t.addEventListener('click', function () { setMode(t.dataset.mode); }); });

  var htmlSync = 0;
  window.siteEditorStop = function () { clearTimeout(htmlSync); htmlSync = 0; };
  htmlArea.addEventListener('input', function () {
    var editor = tinymce.get('editor-area');
    if (!editor) return;
    editor.setDirty(true);
    clearTimeout(htmlSync);
    htmlSync = setTimeout(function () {
      htmlSync = 0;
      if (htmlMode) { editor.setContent(htmlArea.value); editor.setDirty(true); dropIfEmpty(editor); }
    }, 1500);
  });
  function dropIfEmpty(editor) {
    try {
      if (editor.plugins.autosave && editor.dom.isEmpty(editor.getBody())) editor.plugins.autosave.removeDraft(false);
    } catch (err) { /* 무시 */ }
  }
  // 편집기의 "떠날 때 저장"보다 먼저 돌도록 편집기가 뜨기 전에 등록
  window.addEventListener('beforeunload', function () {
    if (!htmlSync || window.siteDraftsOff) return;
    clearTimeout(htmlSync); htmlSync = 0;
    var editor = tinymce.get('editor-area');
    if (editor && htmlMode) { editor.setContent(htmlArea.value); editor.setDirty(true); }
  });

  htmlArea.addEventListener('keydown', function (e) {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    var s = htmlArea.selectionStart, en = htmlArea.selectionEnd;
    htmlArea.setRangeText('  ', s, en, 'end');
  });

  // ---------- 저장하지 못한 글 되살리기 ----------
  // #saved 에 가지 못했으면(로그인 끊김 등) draft-pending 이 남아 본문·칸을 되살림
  var FIELD_NAMES = [
    'title', 'category', 'series', 'episode', 'game_title', 'platform', 'playtime', 'rating',
    'created_at', 'is_private', 'no_copy', 'base_updated', 'base_place', 'created_at_shown'
  ];
  var fieldsKey = function () { return form.dataset.draftKey + '-fields'; }; // 새 글 칸은 도중에 옮겨질 수 있어 쓸 때마다 읽음
  var fieldsChanged = false;
  var notField = function (el) { return el === htmlArea || el.id === 'img-mode' || el.type === 'file'; };
  form.addEventListener('input', function (e) { if (!notField(e.target)) fieldsChanged = true; });
  form.addEventListener('change', function (e) { if (!notField(e.target)) fieldsChanged = true; });
  if (window.siteChanged) window.siteChanged.push(function () { return fieldsChanged; });
  window.addEventListener('pageshow', function (e) { if (e.persisted) fieldsChanged = false; });
  function saveFields() {
    var v = { at: Date.now() };
    FIELD_NAMES.forEach(function (n) {
      var el = form.elements[n];
      if (el) v[n] = el.type === 'checkbox' ? el.checked : el.value;
    });
    v.emptyBody = !contentField.value;
    try { localStorage.setItem(fieldsKey(), JSON.stringify(v)); } catch (err) { /* 무시 */ }
  }
  function restoreUnsaved(editor) {
    var pend = null;
    var fields = null;
    try {
      pend = JSON.parse(sessionStorage.getItem('draft-pending') || 'null');
      fields = JSON.parse(localStorage.getItem(fieldsKey()) || 'null');
    } catch (err) { return false; }
    if (!pend || pend.prefix !== form.dataset.draftKey + '-' || !(Date.now() - pend.at < 3600000)) return false;
    sessionStorage.removeItem('draft-pending');
    if (document.querySelector('main .error')) return false;
    var restored = false;
    if (editor.plugins.autosave && editor.plugins.autosave.hasDraft()) {
      editor.plugins.autosave.restoreDraft(); editor.setDirty(true); restored = true;
    }
    if (fields && fields.emptyBody && !restored) { editor.setContent(''); editor.setDirty(true); }
    if (fields) {
      FIELD_NAMES.forEach(function (n) {
        var el = form.elements[n];
        if (!el || !el.type || !(n in fields)) return;
        if (el.type === 'checkbox') el.checked = !!fields[n]; else el.value = fields[n];
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      restored = true;
    }
    if (restored) {
      var note = document.createElement('p');
      note.className = 'notice';
      note.setAttribute('role', 'status');
      form.insertBefore(note, form.firstChild);
      setTimeout(function () {
        note.textContent = '등록하지 못한 글을 복구했습니다. 다시 등록해 주세요.';
      }, 100);
      fieldsChanged = true;
    }
    return restored;
  }

  // ---------- 저장 ----------
  // 두 번 눌러 글이 두 개 생기지 않게 15초간 다시 보내지 않음
  var submittedAt = 0;
  window.addEventListener('pageshow', function () { submittedAt = 0; });
  form.addEventListener('submit', function (e) {
    if (submittedAt && Date.now() - submittedAt < 15000) { e.preventDefault(); return; }
    var editor = tinymce.get('editor-area');
    if (pending > 0 || groupBusy > 0) {
      e.preventDefault();
      alert('이미지 업로드가 끝난 뒤 등록해 주세요.');
      return;
    }
    if (!editor) return;
    if (/<img[^>]+src="(blob:|data:)/i.test(htmlMode ? htmlArea.value : editor.getContent())) {
      e.preventDefault();
      alert('이미지가 업로드 중입니다. 잠시 후 다시 시도해 주세요.');
      return;
    }
    if (!htmlMode) applyUploaded(editor);
    contentField.value = htmlMode ? htmlArea.value : editor.getContent();
    // 임시 저장본은 여기서 지우지 않음: 로그인이 끊겨 저장 실패할 수 있으므로 #saved 에서 site.js 가 지움
    if (!window.siteDraftsOff) {
      // 지금 보내는 본문을 직접 써 둠 (storeDraft 는 본문을 고쳤을 때만 씀). 예전 것을 먼저 지움
      try {
        localStorage.removeItem(form.dataset.draftKey + '-draft');
        localStorage.removeItem(form.dataset.draftKey + '-time');
      } catch (err) { /* 무시 */ }
      try {
        if (contentField.value) {
          localStorage.setItem(form.dataset.draftKey + '-draft', contentField.value);
          localStorage.setItem(form.dataset.draftKey + '-time', String(Date.now()));
        } else {
          localStorage.removeItem(form.dataset.draftKey + '-draft');
          localStorage.removeItem(form.dataset.draftKey + '-time');
        }
      } catch (err) { /* 무시 */ }
      saveFields();
      try {
        sessionStorage.setItem('draft-pending', JSON.stringify({
          prefix: form.dataset.draftKey + '-',
          done: form.dataset.draftKey === 'site-draft-home' ? '/' : '/post',
          at: Date.now(),
        }));
      } catch (err) { /* 무시 */ }
    }
    clearTimeout(htmlSync); htmlSync = 0;
    fieldsChanged = false;
    editor.setDirty(false);
    submittedAt = Date.now();
  });
})();
