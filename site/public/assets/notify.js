/* 관리자 알림 팝업 (새 댓글·새 버전·서버 오류) */
(function () {
  'use strict';
  function hide(box) {
    box.classList.add('out');
    setTimeout(function () { box.remove(); }, 200);
  }

  var box = document.getElementById('notify');
  if (box) {
    var markSeen = function () {
      var fd = new FormData();
      fd.append('csrf', box.dataset.csrf);
      fd.append('upto', box.dataset.upto);
      // 떠나는 중에도 보내지도록 sendBeacon 우선
      if (navigator.sendBeacon && navigator.sendBeacon('/notifications/seen', fd)) return Promise.resolve();
      return fetch('/notifications/seen', { method: 'POST', body: fd, credentials: 'same-origin', keepalive: true });
    };
    box.addEventListener('click', function (e) {
      if (e.target.closest('[data-notify-close]')) { hide(box); return; }
      if (e.target.closest('[data-notify-read]')) { markSeen(); hide(box); return; }
      if (e.target.closest('[data-notify-go]')) { markSeen(); }
    });
  }

  // 서버 오류: 이번만 숨김
  var err = document.getElementById('notify-error');
  if (err) err.addEventListener('click', function (e) { if (e.target.closest('[data-notify-hide]')) hide(err); });

  var up = document.getElementById('notify-update');
  if (up) {
    up.addEventListener('click', function (e) {
      if (!e.target.closest('[data-update-dismiss]')) return;
      fetch('/settings/update/dismiss', {
        method: 'POST', credentials: 'same-origin', keepalive: true,
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': up.dataset.csrf },
        body: JSON.stringify({ version: up.dataset.version }),
      });
      hide(up);
    });
  }
})();
