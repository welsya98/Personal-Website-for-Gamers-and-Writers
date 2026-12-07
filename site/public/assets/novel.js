/* 소설 연재: 글자 크기 조절, 이어 읽기 기억, 작품 표지 올리기 */
(function () {
  'use strict';
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  // ---------- 읽기 화면: 글자 크기 (15~24px, 기기에 기억) ----------
  var article = document.querySelector('article.nv-read');
  var entry = document.querySelector('.nv-entry');
  if (entry) {
    var size = parseInt(get('nvFont'), 10) || 0;
    var apply = function () {
      if (size) entry.style.setProperty('--nv-size', size + 'px');
      else entry.style.removeProperty('--nv-size');
    };
    apply();
    document.querySelectorAll('[data-font]').forEach(function (b) {
      b.addEventListener('click', function () {
        var cur = size || parseFloat(getComputedStyle(entry).fontSize) || 18;
        size = Math.max(15, Math.min(24, Math.round(cur) + parseInt(b.dataset.font, 10)));
        set('nvFont', String(size));
        apply();
      });
    });
  }

  // ---------- 읽기 화면: 마지막으로 읽은 화 기억 ----------
  if (article && article.dataset.seriesKey) {
    set('nv:' + article.dataset.seriesKey, JSON.stringify({
      id: article.dataset.postId, ep: article.dataset.epLabel || '', title: article.dataset.title || ''
    }));
  }

  // ---------- 작품 페이지: 이어 읽기 버튼 + 목차에 표시 ----------
  var series = document.querySelector('.nv-series');
  if (series) {
    var saved = null;
    try { saved = JSON.parse(get('nv:' + series.dataset.seriesKey) || 'null'); } catch (e) {}
    if (!saved || !/^\d+$/.test(String(saved.id))) saved = null; // 저장값이 망가졌으면(숫자가 아니면) 무시
    var btn = series.querySelector('[data-continue]');
    var item = saved && series.querySelector('.nv-toc a[data-ep="' + saved.id + '"]');
    if (btn && item) {
      btn.href = '/post?id=' + saved.id;
      btn.textContent = '이어서 읽기';
      if (saved.title) btn.title = saved.title; // 마우스를 올리면 어느 화인지 제목으로 보여줌
      btn.hidden = false;
      item.classList.add('last-read');
      var slot = item.querySelector('.nv-m-last'); // 목차 줄마다 비워 둔 '읽던 곳' 칸
      if (slot) slot.textContent = '읽던 곳';
    }
  }

  // ---------- 작품 정보 편집: 표지 사진 (세로 최대 1200px JPEG로 줄여서 올림) ----------
  var form = document.getElementById('series-form');
  if (form) {
    var fileIn = form.querySelector('[data-cover-file]');
    var hidden = form.querySelector('input[name="cover"]');
    var preview = form.querySelector('.nv-cover-preview');
    var status = form.querySelector('[data-cover-status]');
    // 주소를 HTML 글자로 넣지 않고 그림 요소에 직접 (되살린 값 등 어떤 글자가 와도 태그가 되지 않게)
    var showCover = function (url) {
      preview.textContent = '';
      var el = document.createElement(url ? 'img' : 'em');
      if (url) { el.src = url; el.alt = ''; } else el.textContent = '없음';
      preview.appendChild(el);
    };

    form.querySelector('[data-cover-clear]').addEventListener('click', function () { hidden.value = ''; showCover(''); });
    var uploading = 0; // (올리는 중인 개수: 연달아 골라도 다 끝나야 풀림) 표지를 올리는 중이면 저장하지 않음 (올리기 전 표지가 저장되지 않게)
    form.addEventListener('submit', function (e) { if (uploading) { e.preventDefault(); alert('사진을 올리는 중입니다. 끝난 뒤 저장해 주세요.'); } });
    fileIn.addEventListener('change', async function () {
      var f = fileIn.files && fileIn.files[0];
      if (!f) return;
      uploading++;
      status.textContent = '올리는 중…';
      try {
        var bmp = await createImageBitmap(f);
        var scale = Math.min(1, 1200 / bmp.height, 900 / bmp.width);
        var c = document.createElement('canvas');
        c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(bmp, 0, 0, c.width, c.height);
        var blob = await new Promise(function (r) { c.toBlob(r, 'image/jpeg', 0.88); });
        if (!blob) throw new Error('그림을 바꾸지 못했습니다.');
        var fd = new FormData();
        fd.append('file', blob, 'cover.jpg');
        fd.append('width', c.width); fd.append('height', c.height);
        var res = await fetch('/upload', { method: 'POST', headers: { 'X-CSRF-Token': form.dataset.csrf }, body: fd });
        var j = {};
        try { j = await res.json(); } catch (e2) { /* 서버 오류 화면(HTML) 등: 아래에서 '업로드 실패'로 안내 */ }
        if (!res.ok || !j.location) throw new Error(j.error || '업로드 실패');
        hidden.value = j.location;
        showCover(j.location);
        status.textContent = '저장을 눌러야 적용됩니다.';
      } catch (e) {
        status.textContent = e.message || '올리지 못했습니다.';
      } finally {
        fileIn.value = '';
        uploading--;
      }
    });
    // 저장하지 못한 내용 되살리기 (로그인이 끊겨 저장되지 않았을 때. site.js 의 siteUnsaved). 작품마다 따로
    if (window.siteUnsaved) {
      window.siteUnsaved(form, 'series' + location.search, '/', function () {
        return window.siteUnsaved.fields(form, ['csrf']);
      }, function (v) {
        window.siteUnsaved.fill(form, v);
        showCover(hidden.value);
      });
    }
  }
})();
