/* 방문자 새 글 알림 팝업 — 관리자 알림 팝업과 같은 모양
   기억은 이 브라우저에만: np-last(마지막으로 확인한 글 번호) · np-snooze(「오늘 하루 안 보기」를 누른 기기 날짜) · 이번 방문 닫기(np-closed, sessionStorage)
   처음 온 사람은 팝업 없이 지금 마지막 글 번호만 조용히 기억 (다음 방문부터 그 뒤 글만 알림) */
(function () {
  'use strict';
  var LAST = 'np-last', SNOOZE = 'np-snooze', CLOSED = 'np-closed';
  var ls, ss;
  try { ls = window.localStorage; ss = window.sessionStorage; ls.getItem(LAST); } catch (e) { return; } // 저장소를 못 쓰면(차단 등) 알림 없음
  function today() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); } // 방문자 기기 날짜
  function put(st, k, v) { try { st.setItem(k, v); } catch (e) {} }

  var last = ls.getItem(LAST);
  if (last !== null && !/^\d{1,15}$/.test(last)) last = null; // 망가진 값은 처음 온 사람처럼 기준을 다시 잡음 (서버도 15자리까지만 받음)
  if (last !== null && (ls.getItem(SNOOZE) === today() || ss.getItem(CLOSED) === '1')) return;

  fetch('/new-posts' + (last === null ? '' : '?after=' + last), { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d || d.off) return;
      if (last === null) { put(ls, LAST, String(d.maxId || 0)); return; } // 처음 온 사람: 기준점만
      if (!d.count || !d.items || !d.items.length) return;
      show(d);
    })
    .catch(function () {});

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function show(d) {
    var stack = document.querySelector('.notify-stack');
    if (!stack) { stack = el('div', 'notify-stack'); document.body.appendChild(stack); }
    var box = el('aside', 'notify np-box');
    box.setAttribute('role', 'status');
    var head = el('div', 'nt-head');
    head.appendChild(el('strong', null, '새 글 ' + d.count + '개'));
    var x = el('button', 'nt-close', '×');
    x.type = 'button'; x.setAttribute('aria-label', '닫기');
    head.appendChild(x);
    box.appendChild(head);
    var ul = el('ul', 'nt-list');
    d.items.forEach(function (it) {
      var li = el('li'), a = el('a');
      a.href = '/post?id=' + encodeURIComponent(it.id);
      a.appendChild(el('span', 'nt-post', it.head));
      if (it.text) a.appendChild(el('span', 'nt-body', it.text));
      a.appendChild(el('span', 'nt-date', it.date));
      li.appendChild(a); ul.appendChild(li);
    });
    box.appendChild(ul);
    if (d.count > d.items.length) box.appendChild(el('p', 'nt-more', '외 ' + (d.count - d.items.length) + '개'));
    var btns = el('div', 'nt-btns');
    var read = el('button', 'btn sm', '모두 확인'); read.type = 'button';
    var snooze = el('button', 'btn sm nt-snooze', '오늘 하루 안 보기'); snooze.type = 'button';
    btns.appendChild(read); btns.appendChild(snooze);
    box.appendChild(btns);
    stack.appendChild(box);

    function hide() {
      box.classList.add('out');
      setTimeout(function () { box.remove(); if (!stack.children.length) stack.remove(); }, 200);
    }
    x.addEventListener('click', function () { put(ss, CLOSED, '1'); hide(); });           // 이번 방문 동안만 닫기
    read.addEventListener('click', function () { // 여기까지 봤음 — 다른 탭이 더 뒤까지 확인했으면 그 값을 남김
      var cur = ls.getItem(LAST);
      if (!(cur && /^\d{1,15}$/.test(cur) && Number(cur) >= d.maxId)) put(ls, LAST, String(d.maxId));
      hide();
    });
    snooze.addEventListener('click', function () { put(ls, SNOOZE, today()); hide(); });     // 오늘은 그만 (본 것으로 치지 않음)
    ul.addEventListener('click', function (e) { if (e.target.closest('a')) put(ss, CLOSED, '1'); }); // 글로 가면 이번 방문 동안은 다시 안 띄움
  }
})();
