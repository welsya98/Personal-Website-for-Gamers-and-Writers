/* 관리자 알림 팝업: 닫기(×) = 이번만 숨김, 모두 확인 / 댓글 누르기 = 다시 알리지 않음 */
(function () {
  'use strict';
  var box = document.getElementById('notify');
  if (!box) return;

  function markSeen() {
    var fd = new FormData();
    fd.append('csrf', box.dataset.csrf);
    fd.append('upto', box.dataset.upto);
    // 페이지를 떠나는 중에도 전송되도록 sendBeacon 우선
    if (navigator.sendBeacon && navigator.sendBeacon('/notifications/seen', fd)) return Promise.resolve();
    return fetch('/notifications/seen', { method: 'POST', body: fd, credentials: 'same-origin', keepalive: true });
  }
  function hide() {
    box.classList.add('out');
    setTimeout(function () { box.remove(); }, 200);
  }

  box.addEventListener('click', function (e) {
    if (e.target.closest('[data-notify-close]')) { hide(); return; }
    if (e.target.closest('[data-notify-read]')) { markSeen(); hide(); return; }
    if (e.target.closest('[data-notify-go]')) { markSeen(); } // 링크 이동은 그대로 진행
  });
})();
