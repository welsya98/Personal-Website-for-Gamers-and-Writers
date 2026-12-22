/* 소설 연재: 글자 크기 조절, 이어 읽기 기억, 작품 표지 올리기 */
(function () {
  'use strict';
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  // ---------- 글자 크기 (15~24px) ----------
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

  // ---------- 마지막으로 읽은 화 기억 ----------
  if (article && article.dataset.seriesKey) {
    set('nv:' + article.dataset.seriesKey, JSON.stringify({
      id: article.dataset.postId, ep: article.dataset.epLabel || '', title: article.dataset.title || ''
    }));
  }

  // ---------- 이어 읽기 ----------
  var series = document.querySelector('.nv-series');
  if (series) {
    var saved = null;
    try { saved = JSON.parse(get('nv:' + series.dataset.seriesKey) || 'null'); } catch (e) {}
    if (!saved || !/^\d+$/.test(String(saved.id))) saved = null;
    var btn = series.querySelector('[data-continue]');
    // 버튼은 작품 전체 회차에 있으면 뜸 (목차가 여러 페이지여도). 「읽던 곳」은 이 페이지에 있을 때만
    var all = (series.dataset.eps || '').split(',');
    var item = saved && series.querySelector('.nv-toc a[data-ep="' + saved.id + '"]');
    if (btn && saved && all.indexOf(String(saved.id)) >= 0) {
      btn.href = '/post?id=' + saved.id;
      btn.textContent = '이어서 읽기';
      if (saved.title) btn.title = saved.title;
      btn.hidden = false;
    }
    if (item) {
      item.classList.add('last-read');
      var slot = item.querySelector('.nv-m-last');
      if (slot) slot.textContent = '읽던 곳';
    }
  }

  // ---------- 작품 표지 사진 ----------
  var form = document.getElementById('series-form');
  if (form) {
    var fileIn = form.querySelector('[data-cover-file]');
    var hidden = form.querySelector('input[name="cover"]');
    var preview = form.querySelector('.nv-cover-preview');
    var status = form.querySelector('[data-cover-status]');
    // innerHTML 대신 요소로 넣음 (어떤 주소가 와도 태그가 되지 않게)
    var showCover = function (url) {
      preview.textContent = '';
      var el = document.createElement(url ? 'img' : 'em');
      if (url) { el.src = url; el.alt = ''; } else el.textContent = '없음';
      preview.appendChild(el);
    };

    form.querySelector('[data-cover-clear]').addEventListener('click', function () {
      hidden.value = ''; showCover('');
    });
    var uploading = 0; // 올리는 중이면 저장하지 않음
    form.addEventListener('submit', function (e) {
      if (uploading) { e.preventDefault(); alert('이미지를 올리는 중입니다. 끝난 뒤 저장해 주세요.'); }
    });
    fileIn.addEventListener('change', async function () {
      var f = fileIn.files && fileIn.files[0];
      if (!f) return;
      uploading++;
      status.textContent = '업로드 중';
      try {
        var bmp = await createImageBitmap(f);
        var scale = Math.min(1, 1200 / bmp.height, 900 / bmp.width);
        var c = document.createElement('canvas');
        c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(bmp, 0, 0, c.width, c.height);
        hidden.value = await window.siteUploadCanvas(c, 'image/jpeg', 0.88, 'cover.jpg', form.dataset.csrf);
        showCover(hidden.value);
        status.textContent = '업로드했습니다. 저장 버튼을 눌러야 적용됩니다.';
      } catch (e) {
        status.textContent = e.message || '업로드하지 못했습니다.';
      } finally {
        fileIn.value = '';
        uploading--;
      }
    });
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
