/* 프로필 페이지 편집: 항목 추가·삭제·순서 바꾸기, 키워드, 프로필 사진(정사각형으로 잘라 올리기) */
(function () {
  'use strict';
  var form = document.getElementById('profile-form');
  if (!form) return;

  // ---------- 좋아하는 것 / 기록: 줄 추가·삭제·위아래 ----------
  form.addEventListener('click', function (e) {
    var add = e.target.closest('[data-add]');
    if (add) {
      var name = add.dataset.add;
      var list = form.querySelector('[data-list="' + name + '"]');
      var tpl = form.querySelector('template[data-tpl="' + name + '"]');
      var row = tpl.content.firstElementChild.cloneNode(true);
      list.appendChild(row);
      var first = row.querySelector('input, textarea');
      if (first) first.focus();
      return;
    }
    var btn = e.target.closest('.pe-btns button[data-act]');
    if (btn) {
      var r = btn.closest('.pe-row');
      var act = btn.dataset.act;
      if (act === 'up' && r.previousElementSibling) r.parentNode.insertBefore(r, r.previousElementSibling);
      if (act === 'down' && r.nextElementSibling) r.parentNode.insertBefore(r.nextElementSibling, r);
      if (act === 'del') r.remove();
    }
  });

  // ---------- 키워드 ----------
  var tags = form.querySelector('[data-tags]');
  var tagInput = form.querySelector('[data-tag-input]');
  function addTag() {
    var parts = tagInput.value.split(/[,\n]/);
    parts.forEach(function (raw) {
      var k = raw.trim().replace(/^#+/, '').trim();
      if (!k) return;
      var exists = Array.prototype.some.call(tags.children, function (li) { return li.dataset.k === k; });
      if (!exists) tags.appendChild(tagItem(k));
    });
    tagInput.value = '';
    tagInput.focus();
  }
  function tagItem(k) {
    var li = document.createElement('li');
    li.dataset.k = k;
    li.textContent = '#' + k;
    var x = document.createElement('button');
    x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', k + ' 빼기');
    li.appendChild(x);
    return li;
  }
  tagInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addTag(); }
  });
  form.querySelector('[data-tag-add]').addEventListener('click', addTag);
  tags.addEventListener('click', function (e) {
    if (e.target.matches('button')) e.target.closest('li').remove();
  });

  // ---------- 프로필 사진: 가운데를 정사각형으로 잘라 480px JPEG로 올림 ----------
  var photoIn = form.querySelector('[data-f-photo]');
  var prev = form.querySelector('[data-photo-prev]');
  var status = form.querySelector('[data-photo-status]');
  var fileIn = form.querySelector('[data-photo-file]');
  function showPhoto(url) {
    photoIn.value = url || '';
    // 주소를 HTML 글자로 넣지 않고 그림 요소에 직접 (되살린 값 등 어떤 글자가 와도 태그가 되지 않게)
    prev.textContent = '';
    if (url) { var im = document.createElement('img'); im.src = url; im.alt = ''; prev.appendChild(im); } else { var em = document.createElement('em'); em.textContent = '사진 없음'; prev.appendChild(em); }
  }
  form.querySelector('[data-photo-clear]').addEventListener('click', function () { showPhoto(''); status.textContent = '저장을 눌러야 적용됩니다.'; });
  var uploading = 0; // (올리는 중인 개수: 연달아 골라도 다 끝나야 풀림) 사진을 올리는 중이면 저장하지 않음 (올리기 전 사진이 저장되지 않게)
  fileIn.addEventListener('change', async function () {
    var f = fileIn.files && fileIn.files[0];
    if (!f) return;
    uploading++;
    status.textContent = '올리는 중…';
    try {
      var bmp = await createImageBitmap(f);
      var side = Math.min(bmp.width, bmp.height);
      var out = Math.min(480, side);
      var c = document.createElement('canvas');
      c.width = c.height = out;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out, out);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, out, out);
      var blob = await new Promise(function (r) { c.toBlob(r, 'image/jpeg', 0.9); });
      if (!blob) throw new Error('그림을 바꾸지 못했습니다.');
      var fd = new FormData();
      fd.append('file', blob, 'profile.jpg');
      fd.append('width', out); fd.append('height', out);
      var res = await fetch('/upload', { method: 'POST', headers: { 'X-CSRF-Token': form.dataset.csrf }, body: fd });
      var j = {};
      try { j = await res.json(); } catch (e2) { /* 서버 오류 화면(HTML) 등: 아래에서 '업로드 실패'로 안내 */ }
      if (!res.ok || !j.location) throw new Error(j.error || '업로드 실패');
      showPhoto(j.location);
      status.textContent = '올렸습니다. 저장을 눌러야 적용됩니다.';
    } catch (err) {
      status.textContent = err.message || '올리지 못했습니다.';
    } finally {
      fileIn.value = '';
      uploading--;
    }
  });

  // ---------- 저장: 화면의 내용을 JSON으로 모아 보냄 ----------
  function val(root, sel) { var el = root.querySelector(sel); return el ? el.value : ''; }
  form.addEventListener('submit', function (e) {
    if (uploading) { e.preventDefault(); alert('사진을 올리는 중입니다. 끝난 뒤 저장해 주세요.'); return; }
    if (tagInput.value.trim()) addTag(); // 입력만 하고 추가를 안 누른 키워드도 포함
    pack();
  });
  /** 화면의 내용을 모아 보낼 칸(profile-json)에 넣음 (저장할 때, 그리고 고친 것이 있는지 볼 때) */
  function pack() {
    var titles = {};
    form.querySelectorAll('[data-title]').forEach(function (i) { titles[i.dataset.title] = i.value; });
    var data = {
      photo: photoIn.value,
      colors: {
        soft: val(form, '[data-pf-color="soft"]'),
        ink: val(form, '[data-pf-color="ink"]')
      },
      eyebrow: val(form, '[data-f="eyebrow"]'),
      nickname: val(form, '[data-f="nickname"]'),
      tagline: val(form, '[data-f="tagline"]'),
      intro: val(form, '[data-f="intro"]'),
      titles: titles,
      likes: Array.prototype.map.call(form.querySelectorAll('[data-list="likes"] .pe-row'), function (r) {
        return { label: val(r, '[data-f="label"]'), text: val(r, '[data-f="text"]') };
      }),
      keywords: Array.prototype.map.call(tags.children, function (li) { return li.dataset.k; }),
      records: Array.prototype.map.call(form.querySelectorAll('[data-list="records"] .pe-row'), function (r) {
        return { year: val(r, '[data-f="year"]'), title: val(r, '[data-f="title"]'), desc: val(r, '[data-f="desc"]') };
      })
    };
    document.getElementById('profile-json').value = JSON.stringify(data);
    return data;
  }

  // ---------- 저장하지 못한 내용 되살리기 (로그인이 끊겨 저장되지 않았을 때. site.js 의 siteUnsaved) ----------
  function setVal(root, sel, v) {
    root.querySelectorAll(sel).forEach(function (el) {
      el.value = v == null ? '' : v;
      el.dispatchEvent(new Event('input', { bubbles: true })); // 색 고르기 칸·미리보기도 따라 바뀌게
    });
  }
  function fillRows(name, items, keys) {
    var list = form.querySelector('[data-list="' + name + '"]');
    var tpl = form.querySelector('template[data-tpl="' + name + '"]');
    list.innerHTML = '';
    (items && items.length ? items : [{}]).forEach(function (x) {
      var row = tpl.content.firstElementChild.cloneNode(true);
      keys.forEach(function (k) { setVal(row, '[data-f="' + k + '"]', x[k]); });
      list.appendChild(row);
    });
  }
  if (window.siteUnsaved) {
    window.siteUnsaved(form, 'profile', '/about', function () {
      return pack();
    }, function (d) {
      showPhoto(d.photo || '');
      ['soft', 'ink'].forEach(function (k) { if (d.colors && d.colors[k]) setVal(form, '[data-pf-color="' + k + '"]', d.colors[k]); });
      ['eyebrow', 'nickname', 'tagline', 'intro'].forEach(function (k) { setVal(form, '[data-f="' + k + '"]', d[k]); });
      Object.keys(d.titles || {}).forEach(function (k) { setVal(form, '[data-title="' + k + '"]', d.titles[k]); });
      fillRows('likes', d.likes, ['label', 'text']);
      fillRows('records', d.records, ['year', 'title', 'desc']);
      tags.innerHTML = '';
      (d.keywords || []).forEach(function (k) { tags.appendChild(tagItem(k)); });
    });
  }
})();
