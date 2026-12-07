/* 글쓰기 에디터: TinyMCE 6 + HTML 직접 편집 + 대용량 스크린샷 일괄 업로드 */
(function () {
  'use strict';
  var form = document.getElementById('write-form');
  if (!form || !window.tinymce) return;

  // ---------- 새 글 임시 저장 칸을 탭마다 따로 ----------
  // 새 글 화면은 모두 같은 칸(site-draft-new)을 쓰므로, 새 글 탭 두 개를 열어 두면 20초마다 서로의 임시 저장본을 덮어쓰고
  // 한쪽을 저장하면(#saved) 다른 쪽 임시 저장본까지 지워졌음. 그래서 칸마다 '쓰는 중' 표시(-alive: 화면번호:시각:예약)를 두고:
  //  - 다른 화면이 쓰는 중(표시가 3분 안)이면 이 화면은 새 칸(site-draft-new-무작위)을 씀
  //    (화면번호는 화면을 열 때마다 새로 정함 → 탭을 복제해 탭 정보가 그대로 복사돼도 서로 다른 화면으로 봄.
  //     뒤에 둔 탭은 브라우저가 타이머를 1분에 한 번 정도로 늦추므로 3분 여유)
  //  - 저장을 누르면 그 칸을 '예약'해 둠(15분): 저장이 실패해 다시 그린 글쓰기 화면·로그인하고 돌아온 화면(같은 탭)은
  //    예약한 화면번호가 같으므로 그 칸을 그대로 이어 씀 → 저장하지 못한 글 되살리기가 그대로 동작. 그사이 연 다른 탭은 그 칸을 쓰지 않음
  //    (저장이 끝나면 site.js 가 표시를 지움)
  //  - 기본 칸이 비어 있으면, 닫힌 탭이 남긴 새 칸의 임시 저장본 중 가장 최근 것을 기본 칸으로 옮겨 와 되살림 (예전처럼 새 글 화면에서 다시 열림)
  if (form.dataset.draftKey === 'site-draft-new') {
    try {
      var BASE = 'site-draft-new';
      var prevTok = sessionStorage.getItem('draft-new-tok'); // 이 탭에서 전에 연 새 글 화면의 번호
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
        // 닫힌 탭이 남긴 칸 중 가장 최근 것(쓰는 중인 칸은 건드리지 않음)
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
      var beat = function () { try { localStorage.setItem(key + '-alive', pageTok + ':' + Date.now() + ':' + (reserved ? '1' : '')); } catch (e) { /* 가득 참 */ } };
      beat();
      var beatTimer = setInterval(beat, 5000);
      // (창에 다다른 제출만: 이 글쓰기 화면·site.js 의 확인 단계가 제출을 취소했으면 예약하지 않음)
      window.addEventListener('submit', function (e) { if (e.target === form && !e.defaultPrevented) { reserved = true; beat(); } });
      // (저장을 누르고 떠날 때는 예약 표시를 남김. 그냥 떠날 때만 지움)
      window.addEventListener('pagehide', function () { clearInterval(beatTimer); if (!reserved) try { localStorage.removeItem(key + '-alive'); } catch (e) { /* 무시 */ } });
      window.addEventListener('pageshow', function (e) { if (e.persisted) { reserved = false; beat(); beatTimer = setInterval(beat, 5000); } });
    } catch (e) { /* 저장 공간을 못 쓰는 브라우저: 기본 칸 그대로 */ }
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

  // ---------- 게임 정보 입력란 표시 ----------
  // (첫 페이지 편집처럼 카테고리가 없는 화면에서는 건너뜀)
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
      // 소설 카테고리면 에디터 안에서도 들여쓰기를 보여줌
      var ed = window.tinymce && tinymce.get('editor-area');
      if (ed && ed.getBody()) ed.getBody().classList.toggle('nv-indent', isNovel);
    };
    window.siteSyncCategory = syncGame;
    cat.addEventListener('change', syncGame);
    syncGame();
  }

  // ---------- 이미지 처리 옵션 기억 ----------
  try { var saved = localStorage.getItem('imgMode'); if (saved) modeSel.value = saved; } catch (e) {}
  modeSel.addEventListener('change', function () { try { localStorage.setItem('imgMode', modeSel.value); } catch (e) {} });

  function setStatus(t) { statusEl.textContent = t || ''; }

  function canvasToBlob(c, type, q) {
    return new Promise(function (r) { c.toBlob(r, type, q); });
  }

  var THUMB_W = parseInt(form.dataset.thumb, 10) || 480;
  // 휴대폰용 중간 크기: 가로가 MID_FROM 보다 큰 사진은 가로 MID_W 짜리를 하나 더 올리고, 본문에 srcset 으로 넣음
  // (휴대폰 화면 폭 × 화면 배율 ≈ 1080~1240px → 1280px 이면 선명하면서 큰 원본보다 훨씬 가벼움)
  var MID_W = 1280, MID_FROM = 1600;

  /** canvas → WebP (미지원 브라우저는 흰 배경 JPEG) */
  async function encode(c, q) {
    var blob = await canvasToBlob(c, 'image/webp', q);
    if (!blob || blob.type !== 'image/webp') {
      // WebP 인코딩 미지원 브라우저(구형 Safari) → JPEG
      var ctx = c.getContext('2d');
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      blob = await canvasToBlob(c, 'image/jpeg', q);
    }
    return blob;
  }

  /** 목록용 썸네일: 가로 THUMB_W, 세로는 최대 1.5배 (세로로 긴 캡처는 윗부분만) */
  async function makeThumb(bmp) {
    var w = bmp.width, h = bmp.height;
    if (w <= THUMB_W) return null;
    var tw = THUMB_W, th = Math.round(h * tw / w), sh = h;
    if (th > tw * 1.5) { th = Math.round(tw * 1.5); sh = Math.round(th * w / tw); }
    var c = document.createElement('canvas');
    c.width = tw; c.height = th;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; // 투명 부분은 흰 배경
    ctx.fillRect(0, 0, tw, th);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, sh, 0, 0, tw, th);
    // 썸네일은 JPEG: 카카오톡 등 링크 미리보기가 WebP를 못 읽는 경우가 있어서 (용량 차이는 작음)
    return canvasToBlob(c, 'image/jpeg', 0.82);
  }

  /** 업로드 전 브라우저에서 변환: PNG 스크린샷(10~20MB) → WebP(1~3MB) + 썸네일 생성 */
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
      // 해상도를 줄이지 않았는데 변환본이 더 크면 원본 사용.
      // 단 AVIF 는 서버가 위치 정보를 지우지 못하므로(위치 정보가 있으면 업로드 거절) 항상 다시 그린 변환본을 씀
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

  /** 1장 업로드 (진행률 콜백) */
  function upload(prep, onProgress) {
    var file = prep.file;
    return new Promise(function (resolve, reject) {
      if (file.size > MAX_MB * 1024 * 1024) {
        return reject(new Error(file.name + ': ' + MAX_MB + 'MB 초과'));
      }
      var fd = new FormData();
      fd.append('file', file, file.name);
      if (prep.width) { fd.append('width', prep.width); fd.append('height', prep.height); }
      // (썸네일 2MB·중간 크기 4MB 이상은 서버가 어차피 쓰지 않으므로 보내지 않음 → 큰 원본과 합쳐 서버의 요청 크기 한도를 넘지 않게)
      if (prep.thumb && prep.thumb.size < 2 * 1024 * 1024) fd.append('thumb', prep.thumb, 'thumb.' + (prep.thumb.type === 'image/webp' ? 'webp' : 'jpg'));
      if (prep.mid && prep.mid.size < 4 * 1024 * 1024) { fd.append('mid', prep.mid, 'mid.' + (prep.mid.type === 'image/webp' ? 'webp' : 'jpg')); fd.append('mid_width', prep.midWidth); }
      var x = new XMLHttpRequest();
      x.open('POST', UPLOAD_URL);
      x.setRequestHeader('X-CSRF-Token', CSRF);
      x.upload.onprogress = function (e) {
        if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total * 100);
      };
      x.onload = function () {
        var j;
        try { j = JSON.parse(x.responseText); } catch (e) {
          return reject(new Error('서버 응답 오류 (' + x.status + ')' + (x.status === 413 ? ' — 파일이 서버 한도보다 큽니다' : '')));
        }
        if (x.status >= 200 && x.status < 300 && j.location) resolve(j);
        else reject(new Error(j.error || '업로드 실패'));
      };
      x.onerror = function () { reject(new Error('네트워크 오류')); };
      x.send(fd);
    });
  }

  // 휴대폰용 중간 크기가 있으면 브라우저가 화면에 맞는 쪽을 고르게 (본문 폭은 최대 760px)
  function srcsetAttrs(j) {
    return j.mid && j.width ? { srcset: j.mid + ' ' + j.midWidth + 'w, ' + j.location + ' ' + j.width + 'w', sizes: '(max-width: 760px) 100vw, 760px' } : null;
  }

  // 끌어다 놓기·붙여넣기·이미지 창으로 올린 사진: 편집기가 주소만 받아 넣으므로, 넣은 뒤 srcset·크기를 따로 붙임
  var uploaded = {}; // 올린 주소 → 업로드 결과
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

  async function insertFiles(editor, fileList) {
    var files = Array.prototype.filter.call(fileList, function (f) { return /^image\//.test(f.type); });
    if (!files.length) return;
    // 파일명 순 정렬 (스크린샷 촬영 순서 유지)
    files.sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }); });

    var n = editor.notificationManager.open({ text: '이미지 준비 중… 0/' + files.length, type: 'info', progressBar: true, closeButton: false });
    var ok = 0, fails = [];
    for (var i = 0; i < files.length; i++) {
      var idx = i;
      n.text('이미지 업로드 중… ' + (i + 1) + '/' + files.length);
      setStatus('업로드 ' + (i + 1) + '/' + files.length);
      try {
        var j = await processAndUpload(files[i], function (p) {
          n.progressBar.value(Math.round((idx + p / 100) / files.length * 100));
        });
        var dims = j.width ? ' width="' + j.width + '" height="' + j.height + '"' : '';
        var ss = srcsetAttrs(j);
        var set = ss ? ' srcset="' + ss.srcset + '" sizes="' + ss.sizes + '"' : '';
        editor.insertContent('<p><img src="' + j.location + '"' + dims + set + ' alt=""></p>');
        ok++;
      } catch (e) {
        fails.push(e.message);
      }
    }
    n.close();
    setStatus('');
    editor.notificationManager.open({
      text: ok + '장 업로드 완료' + (fails.length ? ' · 실패 ' + fails.length + '장: ' + fails.join(' / ') : ''),
      type: fails.length ? 'warning' : 'success',
      timeout: fails.length ? 0 : 3000,
      closeButton: true
    });
  }

  // ---------- 글자 굵기 ----------
  var WEIGHTS = [['얇게', '300'], ['보통', '400'], ['중간', '500'], ['약간 굵게', '600'], ['굵게', '700'], ['아주 굵게', '800']];
  var weightFormats = {};
  WEIGHTS.forEach(function (w) { weightFormats['fw' + w[1]] = { inline: 'span', styles: { 'font-weight': w[1] } }; });

  var dark = document.documentElement.getAttribute('data-theme') === 'dark' ||
    (!document.documentElement.getAttribute('data-theme') && window.matchMedia('(prefers-color-scheme: dark)').matches);

  // 휴대폰(화면 폭 767px 이하): 에디터 높이 방식을 다르게 (아래 height 참고)
  var phone = window.matchMedia('(max-width: 767px)').matches;

  tinymce.init({
    selector: '#editor-area',
    promotion: false,
    // 플러그인·스킨 파일 주소에도 버전을 붙임 (사본을 새 버전으로 바꾸면 브라우저가 예전 파일을 버리고 새로 받게)
    cache_suffix: '?v=' + tinymce.majorVersion + '.' + tinymce.minorVersion,
    branding: false,
    skin: dark ? 'oxide-dark' : 'oxide',
    // 편집 화면 안(iframe)의 글꼴. Pretendard 는 사이트 화면(layout.js)과 같은 .css 주소 (.min.css 는 내용이 바뀔 수 있음).
    // 편집기가 불러오는 파일에는 지문(integrity)을 붙일 수 없어, 지문이 걸린 사이트 화면과 같은 고정 주소를 씀
    content_css: [
      '/assets/fonts/maruburi.css?' + ((form.dataset.contentCss || '').split('?')[1] || ''), // 사이트 파일이 바뀌면 새로 받게
      'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.css',
      'https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@400;700&display=swap',
      form.dataset.contentCss
    ],
    body_class: 'entry' + (dark ? ' is-dark' : ''),
    content_style: 'body{max-width:760px;margin:28px auto;padding:0 20px}',
    plugins: (phone ? 'autoresize ' : '') + 'autosave code link lists advlist image media table charmap wordcount fullscreen searchreplace quickbars accordion',
    menubar: false,
    toolbar_mode: 'sliding',
    toolbar_sticky: true,
    // (1200px 미만에서는 화면 맨 위에 메뉴 줄(56px)이 붙어 있으므로 도구 막대는 그 아래에 붙음)
    toolbar_sticky_offset: window.matchMedia && window.matchMedia('(max-width: 1199px)').matches ? 56 : 0,
    toolbar: 'undo redo | blocks fontfamily fontsize fontweight lineheight | bold italic underline strikethrough forecolor backcolor | ' +
             'alignjustify alignleft aligncenter alignright | bullist numlist blockquote hr fold | multiupload image media link table | ' +
             'removeformat searchreplace restoredraft | fullscreen',
    quickbars_selection_toolbar: 'bold italic fontsize fontweight forecolor | link blockquote',
    quickbars_insert_toolbar: false,
    block_formats: '본문=p; 제목 1=h2; 제목 2=h3; 제목 3=h4; 코드=pre',
    font_size_formats: '12px 13px 14px 15px 16px 17px 18px 20px 22px 24px 28px 32px 40px',
    font_family_formats: '기본(마루 부리)=MaruBuri,serif; 고딕(Pretendard)=Pretendard Variable,Pretendard,sans-serif; 명조(Noto Serif KR)=Noto Serif KR,serif; 고정폭=Consolas,monospace',
    line_height_formats: '1.4 1.6 1.8 2 2.2',
    formats: weightFormats,
    // 에디터 높이
    //  - PC: 화면 높이에 맞춰 고정 (420~720px). 글이 길면 에디터 안에 스크롤바, 아래 모서리를 끌어 높이 조절
    //  - 휴대폰: 글 길이에 맞춰 에디터가 늘어남 (키보드가 올라와도 스크롤이 겹치지 않도록)
    height: phone ? undefined : Math.max(420, Math.min(720, window.innerHeight - 200)),
    min_height: phone ? 520 : 320,
    autoresize_bottom_margin: 60,
    resize: !phone,
    // 마크다운식 자동 서식. 기본값에서 "# 제목" 규칙만 뺌:
    // 줄 맨 앞의 #이 제목(h1~h6)으로 바뀌어 사라지면 "#유튜브주소"(영상 넣기)를 쓸 수 없기 때문
    text_patterns: [
      { start: '*', end: '*', format: 'italic' },
      { start: '**', end: '**', format: 'bold' },
      { start: '1. ', cmd: 'InsertOrderedList' },
      { start: '* ', cmd: 'InsertUnorderedList' },
      { start: '- ', cmd: 'InsertUnorderedList' }
    ],
    // HTML을 거의 그대로 보존 (관리자만 글을 쓰므로)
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
          // 편집기가 이 주소로 사진을 바꿔 넣은 다음(바로 뒤)에 srcset·크기를 붙임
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
    autosave_restore_when_empty: true, // 새 글 화면이 비어 있으면 임시 저장본을 바로 되살림 (로그인이 끊겨 저장하지 못한 글 등)
    mobile: { toolbar_mode: 'sliding' },

    setup: function (editor) {
      var bySelf = false; // restoreUnsaved 가 직접 되살리는 중인지 (그때는 그쪽 안내만)
      editor.on('init', function () {
        // 편집기가 떴으니 내용은 저장 직전에 채우는 content-field 로 보냄 (편집기가 안 뜨면 글쓰기 칸 그대로 보냄)
        contentField.name = 'content';
        document.getElementById('editor-area').removeAttribute('name');
        // 저장하지 못한 글 되살리기. 그게 아닌데 새 글 화면에 본문이 이미 들어 있으면 = 편집기가 예전 임시 저장본을 되살린 것
        // (로그인이 끊긴 지 1시간이 지나 제목·카테고리 등은 지워진 경우 등) → 본문만 돌아왔다고 알려 줌
        // (편집기의 자동 되살리기는 이 init 다음에 돌므로 한 박자 뒤에 확인)
        // 편집기가 뜨기 전에 다른 탭에서 이미 로그아웃했으면, 이 편집기도 임시 저장을 남기지 않게 (site.js)
        if (window.siteDraftsOff && window.siteDraftsHook) window.siteDraftsHook(editor);
        bySelf = true;
        try { restoreUnsaved(editor); } finally { bySelf = false; } // (저장하지 못한 글 되살리기: 안내는 그쪽에서)
        // 입력 오류로 되돌아온 화면: 보낸 내용이 화면에 있지만 아직 저장되지 않음 → 떠날 때·로그아웃할 때 묻게
        if (form.querySelector('.error')) { fieldsChanged = true; editor.setDirty(true); }
        // 창 크기·방향이 바뀌어 맨 위 메뉴 줄이 생기거나 없어지면 도구 막대가 붙는 자리도 따라 바꿈
        if (window.matchMedia) {
          var mq = window.matchMedia('(max-width: 1199px)');
          var onMq = function () {
            editor.options.set('toolbar_sticky_offset', mq.matches ? 56 : 0);
            // 이미 화면에 붙어 있는 도구 막대도 바로 새 자리로 (편집기는 창 크기가 바뀔 때 자리를 다시 잡음)
            setTimeout(function () { window.dispatchEvent(new Event('resize')); }, 0);
          };
          if (mq.addEventListener) mq.addEventListener('change', onMq); else if (mq.addListener) mq.addListener(onMq);
        }
        if (window.siteSyncCategory) window.siteSyncCategory();
      });
      // 본문을 다 지우면 임시 저장본도 지움 (편집기는 빈 내용을 저장하지 않아, 예전 임시 저장본이 계속 되살아나므로)
      editor.on('change', function () { dropIfEmpty(editor); });
      // 편집기가 임시 저장본을 되살렸을 때 (빈 화면을 열 때 스스로, 또는 도구 막대의 되살리기 버튼):
      //  - 되살린 내용은 다듬지 않은 채로 들어오므로 한 번 다시 넣어 줌 → 영상 등이 편집기용 껍데기에 싸여, 눌러 고를 수 있음
      //  - 스스로 되살린 경우 짧게 알림. "저장 안 됨"으로는 두지 않음(열 때마다 떠날 때 묻고 다시 저장되어 24시간이 지나도 사라지지 않음)
      //    → 로그아웃할 때는 "남은 임시 저장본"으로 알림 (site.js)
      editor.on('RestoreDraft', function () {
        try { editor.setContent(editor.getContent()); } catch (err) { /* 무시 */ }
        if (bySelf || form.querySelector('.draft-note') || form.querySelector('.error')) return;
        var note = document.createElement('p');
        note.className = 'notice draft-note';
        note.setAttribute('role', 'status');
        form.insertBefore(note, form.firstChild);
        setTimeout(function () { note.textContent = '임시 저장글을 불러왔습니다.'; }, 100);
      });
      // 메모장 등에서 복사한 긴 일반 텍스트를 붙여 넣으면 줄마다 <div>로 들어옴.
      // <div>는 문단(<p>)이 아니라 소설 들여쓰기·문단 간격이 안 먹으므로, 에디터에 들어가기 직전에 맨 바깥 <div>를 <p>로 바꿈
      editor.on('PastePostProcess', function (e) {
        var doc = e.node.ownerDocument;
        Array.prototype.slice.call(e.node.children).forEach(function (el) {
          if (el.nodeName !== 'DIV' || el.attributes.length) return; // 접기·영상 등 속성이 있는 블록은 그대로
          var para = doc.createElement('p');
          while (el.firstChild) para.appendChild(el.firstChild);
          el.parentNode.replaceChild(para, el);
        });
      });
      // ---------- 접기/펼치기 (<details><summary>) ----------
      // 선택한 내용이 있으면 그 내용을 접는 영역 안에 넣고, 없으면 빈 영역을 만듭니다.
      editor.ui.registry.addButton('fold', {
        icon: 'accordion',
        text: '접기',
        tooltip: '접기/펼치기 영역 넣기 (스포일러, 긴 공략 등)',
        onAction: function () {
          // 선택한 문단이 있으면 → 그 문단들을 접는 영역의 "내용"으로 감쌈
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
              var s = editor.dom.create('summary', {}, '제목 (누르면 펼쳐집니다)');
              d.appendChild(s);
              body.insertBefore(d, tops[0]);
              tops.forEach(function (b) { d.appendChild(b); });
              editor.selection.select(s, true);
            });
            editor.nodeChanged();
            return;
          }
          // 선택이 없으면 → 빈 영역 삽입
          var before = body.querySelectorAll('details').length;
          editor.execCommand('InsertAccordion');
          var all = editor.getBody().querySelectorAll('details');
          if (all.length <= before) return;
          // 새로 생긴 영역: 영문 안내 문구를 한글로 바꾸고 제목 칸을 선택
          var d = editor.selection.getNode().closest('details') || all[all.length - 1];
          var sum = d.querySelector('summary');
          if (sum && /^Accordion summary/i.test(sum.textContent)) sum.textContent = '제목 (누르면 펼쳐집니다)';
          d.querySelectorAll('p').forEach(function (p) {
            if (/^Accordion body/i.test(p.textContent)) p.textContent = '여기에 접어 둘 내용을 쓰세요.';
          });
          if (sum) editor.selection.select(sum, true);
          editor.undoManager.add();
        }
      });
      // 글에는 항상 "접힌 상태"로 저장하고, 편집 화면에서는 모두 펼쳐서 보여줌
      editor.on('PreProcess', function (e) {
        Array.prototype.forEach.call(e.node.querySelectorAll('details'), function (d) { d.removeAttribute('open'); });
      });
      editor.on('SetContent', function () {
        Array.prototype.forEach.call(editor.getBody().querySelectorAll('details'), function (d) { d.setAttribute('open', 'open'); });
      });
      editor.ui.registry.addContextToolbar('fold-tools', {
        predicate: function (node) { return !!(node.closest && node.closest('details')); },
        items: 'accordiontoggle accordionremove',
        position: 'node',
        scope: 'node'
      });

      editor.ui.registry.addButton('multiupload', {
        icon: 'gallery',
        text: '사진 여러 장',
        tooltip: '이미지 여러 장 한번에 올리기',
        onAction: function () {
          picker.onchange = function () {
            var files = picker.files;
            insertFiles(editor, files).finally(function () { picker.value = ''; });
          };
          picker.click();
        }
      });

      editor.ui.registry.addMenuButton('fontweight', {
        text: '굵기',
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
    if (mode === 'html' && !htmlMode) {
      htmlArea.value = editor.getContent();
      editor.getContainer().style.display = 'none';
      htmlArea.hidden = false;
      htmlArea.focus();
      htmlMode = true;
    } else if (mode === 'visual' && htmlMode) {
      editor.setContent(htmlArea.value);
      dropIfEmpty(editor); // (HTML 탭에서 본문을 다 지웠으면)
      htmlArea.hidden = true;
      editor.getContainer().style.display = '';
      htmlMode = false;
    }
    tabs.forEach(function (t) { t.classList.toggle('on', t.dataset.mode === mode); });
  }
  tabs.forEach(function (t) { t.addEventListener('click', function () { setMode(t.dataset.mode); }); });

  // HTML 탭에서 고친 내용도 보호: 고치면 "저장하지 않은 내용 있음"으로 표시(떠날 때 묻기)하고, 잠시 멈추면 편집기에도 넣어 둠
  // → 편집기의 자동 임시 저장(20초마다·떠날 때)이 HTML 탭의 내용을 저장 (저장 버튼을 누를 때는 HTML 칸의 글을 그대로 저장)
  var htmlSync = 0;
  window.siteEditorStop = function () { clearTimeout(htmlSync); htmlSync = 0; }; // 로그아웃할 때 (site.js)
  htmlArea.addEventListener('input', function () {
    var editor = tinymce.get('editor-area');
    if (!editor) return;
    editor.setDirty(true);
    clearTimeout(htmlSync);
    htmlSync = setTimeout(function () { htmlSync = 0; if (htmlMode) { editor.setContent(htmlArea.value); editor.setDirty(true); dropIfEmpty(editor); } }, 1500);
  });
  /** 본문을 다 지웠으면 임시 저장본도 지움 (편집기는 빈 내용을 저장하지 않아, 예전 임시 저장본이 계속 되살아나므로). 보이는 편집기·HTML 탭 모두 */
  function dropIfEmpty(editor) {
    try { if (editor.plugins.autosave && editor.dom.isEmpty(editor.getBody())) editor.plugins.autosave.removeDraft(false); } catch (err) { /* 무시 */ }
  }
  // 옮겨 넣기를 기다리는 중에 창을 닫으면 지금 바로 넣음 → 편집기가 떠날 때 남기는 임시 저장본에 마지막 입력까지 들어감
  // (편집기의 "떠날 때 저장"보다 먼저 돌도록 편집기가 뜨기 전에 등록)
  window.addEventListener('beforeunload', function () {
    if (!htmlSync || window.siteDraftsOff) return;
    clearTimeout(htmlSync); htmlSync = 0;
    var editor = tinymce.get('editor-area');
    if (editor && htmlMode) { editor.setContent(htmlArea.value); editor.setDirty(true); }
  });

  // HTML 편집창에서 Tab 키 = 들여쓰기
  htmlArea.addEventListener('keydown', function (e) {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    var s = htmlArea.selectionStart, en = htmlArea.selectionEnd;
    htmlArea.setRangeText('  ', s, en, 'end');
  });

  // ---------- 저장 ----------
  // ---------- 저장하지 못한 글 되살리기 ----------
  // 저장을 눌렀는데 저장이 끝난 화면(#saved)에 가지 못했으면(로그인이 끊겨 로그인 화면으로 갔다 오는 등) 표시(draft-pending)가 남아 있음.
  // 같은 글쓰기 화면을 다시 열면 그때 남겨 둔 본문(임시 저장본)과 제목·카테고리·게임 정보·체크박스 등을 되살리고 알려 줌
  // (base_updated·base_place: 글 고치기 화면을 열 때의 수정 시각·카테고리·작품명. 로그인이 끊겨 되살린 글도 그때 기준으로 "다른 곳에서 먼저 수정됨"을 확인하게)
  // (created_at_shown: 새 글 화면이 처음 보여 준 작성일. 같이 되살려야 '손대지 않은 작성일 → 저장 시각' 판단이 그대로 맞음)
  var FIELD_NAMES = ['title', 'category', 'series', 'episode', 'game_title', 'platform', 'playtime', 'rating', 'created_at', 'is_private', 'no_copy', 'base_updated', 'base_place', 'created_at_shown'];
  var fieldsKey = form.dataset.draftKey + '-fields';
  // 제목·카테고리 등 본문 밖의 칸을 고쳤는지 (로그아웃할 때 묻는 데 씀: site.js 의 siteChanged)
  var fieldsChanged = false;
  // (HTML 칸은 편집기 쪽에서 따로 봄. 사진 넣기 방식(img-mode)은 화면 설정일 뿐이고, 사진 고르기 칸은 올리기만 함)
  var notField = function (el) { return el === htmlArea || el.id === 'img-mode' || el.type === 'file'; };
  form.addEventListener('input', function (e) { if (!notField(e.target)) fieldsChanged = true; });
  form.addEventListener('change', function (e) { if (!notField(e.target)) fieldsChanged = true; });
  if (window.siteChanged) window.siteChanged.push(function () { return fieldsChanged; });
  window.addEventListener('pageshow', function (e) { if (e.persisted) fieldsChanged = false; });
  function saveFields() {
    var v = { at: Date.now() }; // at: 1시간 지나면 site.js 가 지움
    FIELD_NAMES.forEach(function (n) {
      var el = form.elements[n];
      if (el) v[n] = el.type === 'checkbox' ? el.checked : el.value;
    });
    v.emptyBody = !contentField.value; // 본문을 일부러 비워 보냈는지 (되살릴 때 서버의 예전 본문이 보이지 않게)
    try { localStorage.setItem(fieldsKey, JSON.stringify(v)); } catch (err) { /* 저장 공간을 못 쓰는 브라우저 */ }
  }
  function restoreUnsaved(editor) {
    var pend = null;
    var fields = null;
    try {
      pend = JSON.parse(sessionStorage.getItem('draft-pending') || 'null');
      fields = JSON.parse(localStorage.getItem(fieldsKey) || 'null');
    } catch (err) { return false; }
    // (1시간 넘게 지난 표시는 쓰지 않음: 저장을 누른 뒤 한참 지나 같은 탭에서 연 글쓰기 화면에 엉뚱하게 되살리지 않게)
    if (!pend || pend.prefix !== form.dataset.draftKey + '-' || !(Date.now() - pend.at < 3600000)) return false;
    sessionStorage.removeItem('draft-pending'); // 한 번만 (그만두고 나중에 다시 열 때마다 되살리지 않게. 다시 저장하면 새로 남김)
    // 서버가 오류(제목 없음·다른 곳에서 먼저 수정됨 등)로 다시 그린 화면: 보낸 내용이 이미 화면에 들어 있으므로 되살리지 않음
    if (document.querySelector('main .error')) return false;
    var restored = false;
    if (editor.plugins.autosave && editor.plugins.autosave.hasDraft()) { editor.plugins.autosave.restoreDraft(); editor.setDirty(true); restored = true; } // 되살린 글은 아직 저장 안 됨
    if (fields && fields.emptyBody && !restored) { editor.setContent(''); editor.setDirty(true); } // 본문을 비워 보냈던 것
    if (fields) {
      FIELD_NAMES.forEach(function (n) {
        var el = form.elements[n];
        if (!el || !el.type || !(n in fields)) return; // (!el.type: 같은 이름의 칸이 여럿이면 묶음이 와서 값을 넣을 수 없음)
        if (el.type === 'checkbox') el.checked = !!fields[n]; else el.value = fields[n];
        el.dispatchEvent(new Event('change', { bubbles: true })); // 카테고리에 따라 게임 정보·작품명 칸이 따라 바뀌게
      });
      restored = true;
    }
    if (restored) {
      var note = document.createElement('p');
      note.className = 'notice';
      note.setAttribute('role', 'status');
      form.insertBefore(note, form.firstChild);
      setTimeout(function () { note.textContent = '저장하지 못한 글(로그인이 끊겼거나 화면이 오래된 경우 등)을 되살렸습니다. 확인한 뒤 다시 저장하세요.'; }, 100); // (화면 읽기 프로그램이 읽어 주게)
      fieldsChanged = true;
    }
    return restored;
  }

  // 저장 버튼을 빠르게 두 번 눌러 새 글이 두 개 생기지 않게: 한 번 보내면 잠시(15초) 다시 보내지 않음
  // (Esc·중지 버튼으로 보내기를 멈췄거나 연결이 끊겨 다음 화면이 뜨지 않아도, 15초 뒤에는 다시 저장할 수 있음)
  var submittedAt = 0;
  window.addEventListener('pageshow', function () { submittedAt = 0; }); // 뒤로 가기로 돌아오면 바로 다시 저장할 수 있게
  form.addEventListener('submit', function (e) {
    if (submittedAt && Date.now() - submittedAt < 15000) { e.preventDefault(); return; }
    var editor = tinymce.get('editor-area');
    if (pending > 0) {
      e.preventDefault();
      alert('이미지 업로드가 끝난 뒤 저장해 주세요.');
      return;
    }
    if (!editor) return; // 에디터 로드 실패 시 기존 내용 유지
    if (/<img[^>]+src="(blob:|data:)/i.test(htmlMode ? htmlArea.value : editor.getContent())) {
      e.preventDefault();
      alert('아직 업로드 중인 이미지가 있습니다. 잠시 후 다시 저장해 주세요.');
      return;
    }
    if (!htmlMode) applyUploaded(editor); // 혹시 아직 못 붙인 srcset 이 있으면 저장 직전에
    // HTML 탭에서 저장하면 입력한 소스를 그대로 저장
    contentField.value = htmlMode ? htmlArea.value : editor.getContent();
    // 임시 저장본은 여기서 지우지 않음: 그사이 로그인이 끊겼으면(14일 지남·다른 기기에서 모두 로그아웃 등)
    // 저장되지 않고 로그인 화면으로 가므로, 다시 로그인한 뒤 '임시 저장본 복원'으로 되살릴 수 있게 남겨 둠.
    // 지금 내용을 임시 저장본으로 한 번 더 남기고, 저장이 끝난 화면(글 보기·첫 페이지)에 도착하면 site.js 가 지움
    // (HTML 탭에서는 편집기 내용이 아니라 HTML 칸의 내용을 편집기 임시 저장본과 같은 자리에 직접 남김)
    // (다른 탭에서 로그아웃해 임시 저장을 끈 뒤면 이 브라우저에 남기지 않음: site.js 의 siteDraftsOff)
    if (!window.siteDraftsOff) {
      // 지금 보내는 본문을 그대로 직접 써 둠. 편집기의 storeDraft 는 본문을 고쳤을 때만 쓰므로, 제목만 고쳐 저장하면
      // 예전에 버린 임시 저장본이 그대로 남아 "저장하지 못한 글"로 되살아나 진짜 글을 덮어쓸 수 있음
      // (먼저 예전 것을 지움: 저장 공간이 가득 차 새로 쓰지 못해도 예전에 버린 본문이 남아 있지 않게)
      try {
        localStorage.removeItem(form.dataset.draftKey + '-draft');
        localStorage.removeItem(form.dataset.draftKey + '-time');
      } catch (err) { /* 저장 공간을 못 쓰는 브라우저 */ }
      try {
        if (contentField.value) {
          localStorage.setItem(form.dataset.draftKey + '-draft', contentField.value);
          localStorage.setItem(form.dataset.draftKey + '-time', String(Date.now()));
        } else {
          localStorage.removeItem(form.dataset.draftKey + '-draft');
          localStorage.removeItem(form.dataset.draftKey + '-time');
        }
      } catch (err) { /* 저장 공간을 못 쓰는 브라우저 */ }
      saveFields();
      try {
        sessionStorage.setItem('draft-pending', JSON.stringify({
          prefix: form.dataset.draftKey + '-', done: form.dataset.draftKey === 'site-draft-home' ? '/' : '/post', at: Date.now(),
        }));
      } catch (err) { /* 저장 공간을 못 쓰면 예전처럼 임시 저장본이 남아 있을 뿐 */ }
    }
    clearTimeout(htmlSync); htmlSync = 0; // (떠날 때 다시 "저장 안 됨"으로 만들지 않게)
    fieldsChanged = false;
    editor.setDirty(false);
    submittedAt = Date.now();
  });
})();
