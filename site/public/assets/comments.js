/* 댓글: 보기·수정·삭제·답글 버튼을 누르면 그 댓글 아래에 작은 입력칸을 펼침 */
(function () {
  'use strict';
  var box = document.getElementById('comments');
  if (!box) return;
  // 스크립트를 끈 브라우저용으로 열어 둔 칸(data-js-hidden)은 접어 두고 버튼으로 펼침
  box.querySelectorAll('.cmt-inline[data-js-hidden]').forEach(function (f) { f.hidden = true; f.removeAttribute('data-js-hidden'); });

  function closeAll() {
    box.querySelectorAll('.cmt-inline').forEach(function (f) { f.hidden = true; });
    box.querySelectorAll('.cmt-btns button.on').forEach(function (b) { b.classList.remove('on'); });
  }

  function openForm(li, act, btn) {
    var form = li.querySelector(':scope > form[data-for="' + act + '"]');
    if (!form) return;
    var wasOpen = !form.hidden;
    closeAll();
    if (wasOpen) return;
    form.hidden = false;
    if (btn) btn.classList.add('on');
    var first = form.querySelector('textarea, input[type=password]');
    if (first) first.focus();
  }

  box.addEventListener('click', function (e) {
    var btn = e.target.closest('.cmt-btns button[data-act]');
    if (!btn) return;
    openForm(btn.closest('.cmt'), btn.dataset.act, btn);
  });

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[ch];
    }).replace(/\r?\n/g, '<br>');
  }

  function reveal(li, content) {
    var text = li.querySelector(':scope > .cmt-text');
    if (text) { text.innerHTML = escapeHtml(content); text.classList.remove('cmt-locked'); }
    var badge = li.querySelector('.cmt-badge.lock');
    if (badge) badge.hidden = false;
  }

  // 비밀 댓글 열람: 비밀번호 확인 → 내용·관리자 답글 표시, 수정 버튼 활성화
  box.addEventListener('submit', function (e) {
    var form = e.target;
    if (form.dataset.for === 'unlock') {
      e.preventDefault();
      var li = form.closest('.cmt');
      var msg = form.querySelector('.cmt-msg');
      var btn = form.querySelector('button[type=submit]');
      var pw = form.querySelector('input[type=password]').value;
      btn.disabled = true;
      msg.textContent = '';
      // form.action 은 name="action" 입력칸에 가려지므로 속성값을 직접 읽음
      fetch(form.getAttribute('action'), { method: 'POST', body: new FormData(form), credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j.error) { msg.textContent = j.error; return; }
          reveal(li, j.content);
          (j.replies || []).forEach(function (rep) {
            var rli = document.getElementById('c' + rep.id);
            if (rli) reveal(rli, rep.content);
          });
          // 수정 칸에 내용과 비밀번호를 채워 둠
          var edit = li.querySelector(':scope > form[data-for="edit"]');
          if (edit) {
            edit.querySelector('textarea').value = j.content;
            var epw = edit.querySelector('input[type=password]');
            if (epw) epw.value = pw;
          }
          var dpw = li.querySelector(':scope > form[data-for="delete"] input[type=password]');
          if (dpw) dpw.value = pw;
          var unlockBtn = li.querySelector('.cmt-btns [data-act="unlock"]');
          var editBtn = li.querySelector('.cmt-btns [data-act="edit"]');
          if (unlockBtn) unlockBtn.remove();
          if (editBtn) editBtn.hidden = false;
          form.remove();
          closeAll();
        })
        .catch(function () { msg.textContent = '확인하지 못했습니다. 잠시 후 다시 시도해 주세요.'; })
        .finally(function () { btn.disabled = false; });
      return;
    }
    // 같은 버튼 두 번 누름 방지
    var b = form.querySelector('button[type=submit]');
    if (b) {
      if (b.disabled) { e.preventDefault(); return; }
      setTimeout(function () { b.disabled = true; }, 0);
      setTimeout(function () { b.disabled = false; }, 15000); // 보내기를 멈췄거나 연결이 끊겨 다음 화면이 뜨지 않아도 15초 뒤 다시 누를 수 있게
    }
  });
  // 뒤로 가기로 이 화면에 돌아오면(브라우저가 꺼 둔 버튼 상태 그대로 되살림. 파이어폭스는 새로고침에도) 다시 누를 수 있게 켬
  window.addEventListener('pageshow', function () {
    box.querySelectorAll('button[type=submit]').forEach(function (x) { x.disabled = false; });
  });
})();
