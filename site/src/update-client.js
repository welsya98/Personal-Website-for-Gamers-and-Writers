// 업데이트 화면의 브라우저 쪽 스크립트
// 정적 파일이 깨져도 업데이트로 고칠 수 있게 public/ 이 아니라 화면에 직접 넣음
export function updateClient() {
  'use strict';
  var root = document.getElementById('update-page');
  if (!root) return;
  var csrf = root.dataset.csrf;
  var info = root.querySelector('[data-update-info]');
  var runBtn = root.querySelector('[data-update-run]');
  var status = root.querySelector('[data-update-status]');
  var bar = root.querySelector('[data-update-progress]');
  var rollBtn = root.querySelector('[data-update-rollback]');
  var busy = false;

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[ch];
    });
  }
  function say(text) { status.textContent = text; }
  function progress(done, total) {
    bar.hidden = false;
    bar.firstElementChild.style.width = (total ? Math.round(done / total * 100) : 100) + '%';
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function call(action, body, tries, attempt) {
    tries = tries || 3;
    attempt = attempt || 0;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 90000) : 0;
    return fetch('/settings/update/' + action, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(body || {}),
      signal: ctl ? ctl.signal : undefined,
    }).then(function (res) {
      // 시간 제한은 본문까지 다 받은 뒤에 풂
      return res.json().catch(function () { return ctl && ctl.signal.aborted ? null : {}; }).then(function (j) {
        clearTimeout(timer);
        if (j === null) { var cut = new Error('응답이 멈춰 다시 시도합니다.'); cut.retry = true; throw cut; }
        if (res.ok) return j;
        var err = new Error(j.error || ('서버 응답 ' + res.status));
        err.retry = res.status >= 500 || res.status === 429;
        throw err;
      });
    }, function () {
      clearTimeout(timer);
      var err = new Error('사이트에 연결하지 못했습니다.');
      err.retry = true;
      throw err;
    }).catch(function (err) {
      if (err.retry && tries > 1) {
        if (status.textContent) say(status.textContent.replace(/ — 다시 시도.*$/, '') + ' — 다시 시도하는 중…');
        return wait(3000 * Math.pow(2, attempt))
          .then(function () { return call(action, body, tries - 1, attempt + 1); });
      }
      // 다시 보낸 적이 있으면 앞의 요청이 서버에서는 끝났을 수 있음
      if (err.resent === undefined) err.resent = attempt > 0;
      throw err;
    });
  }

  function notesHtml(n) {
    if (!n || !n.html) return '';
    // n.html 은 서버가 이스케이프해 만든 안전한 HTML
    return '<details class="update-notes"><summary>바뀐 점 보기</summary><div class="notes-body">' + n.html + '</div>' +
      (/^https:\/\/github\.com\//.test(n.url)
        ? '<p><a href="' + esc(n.url) + '" target="_blank" rel="noopener">GitHub 에서 보기</a></p>'
        : '') +
      '</details>';
  }

  function check() {
    call('check').then(function (r) {
      if (r.missing && r.missing.indexOf('publicKey') >= 0) {
        info.innerHTML = '<p class="hint">이 버전에는 제작자 서명 확인 열쇠가 없어 새 버전을 확인할 수 없습니다.</p>';
        return;
      }
      if (!r.latest) { info.innerHTML = '<p class="hint">아직 공개된 새 버전이 없습니다.</p>'; return; }
      if (r.older) {
        info.innerHTML = '<p class="notice">지금 버전(' + esc(r.current) + ')이 공개된 최신 릴리스(' +
          esc(r.latest) + ')보다 새 버전입니다.</p>';
        return;
      }
      if (!r.newer) {
        info.innerHTML = '<p class="notice">최신 버전을 쓰고 있습니다. (최신: <b>' + esc(r.latest) + '</b>)</p>' +
          notesHtml(r.notes);
        if (r.latest === r.current && !(r.missing && r.missing.length)) {
          info.insertAdjacentHTML('beforeend',
          '<p class="hint update-reinstall">화면이 깨지는 등 문제가 있으면 이 버전을 다시 설치해 복구할 수 있습니다. 글·사진·설정은 그대로입니다.</p>');
          runBtn.dataset.version = r.latest;
          runBtn.dataset.reinstall = '1';
          runBtn.textContent = '이 버전 다시 설치 (복구)';
          runBtn.classList.remove('primary');
          runBtn.hidden = false;
        }
        return;
      }
      info.innerHTML = '<p class="notice">새 버전이 나왔습니다: <b>' + esc(r.latest) + '</b></p>' + notesHtml(r.notes);
      runBtn.dataset.version = r.latest;
      if (r.missing && r.missing.length) {
        info.insertAdjacentHTML('beforeend',
          '<p class="hint">설치하려면 아래 "업데이트 설정"을 먼저 마쳐 주세요.</p>');
        return;
      }
      runBtn.hidden = false;
    }).catch(function (e) {
      info.innerHTML = '<p class="error">' + esc(e.message) + '</p>';
    });
  }

  function waitVersion(v, left) {
    return fetch('/settings/update/version', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) { return j.version === v; }, function () { return false; })
      .then(function (ok) {
        if (ok) return true;
        if (left <= 0) return false;
        return wait(3000).then(function () { return waitVersion(v, left - 1); });
      });
  }

  // 다시 보낸 요청이 실패해도 앞 요청은 끝났을 수 있으니, 실패로 알리기 전에 버전을 확인
  function doneAnyway(e, v) {
    if (!e.resent || !v) return Promise.reject(e);
    say('응답이 끊겨 결과를 확인하는 중…');
    return waitVersion(v, 10).then(function (ok) { if (ok) return true; throw e; });
  }

  function run() {
    var v = runBtn.dataset.version;
    var again = runBtn.dataset.reinstall === '1';
    if (busy || !confirm((again ? '버전 ' + v + '을(를) 다시 설치할까요?' : '버전 ' + v + '(으)로 업데이트할까요?') +
      '\n\n몇 분 걸릴 수 있습니다. 끝날 때까지 이 창을 닫지 마세요.')) return;
    busy = true;
    runBtn.disabled = true;
    if (rollBtn) rollBtn.disabled = true;
    window.addEventListener('beforeunload', guard);
    say('준비하는 중…');
    progress(0, 1);
    var target = '';
    call('start', { reinstall: again }).then(function (r) {
      target = r.version;
      var total = r.chunks;
      var i = 0;
      function next() {
        if (i >= total) return Promise.resolve();
        say('파일 올리는 중… (' + (i + 1) + ' / ' + total + ')');
        return call('upload', { index: i }, 5)
          .then(function () { i += 1; progress(i, total + 1); return next(); });
      }
      return next();
    }).then(function () {
      say('배포하는 중…');
      return call('deploy', { version: target }, 3).catch(function (e) {
        // 다시 설치는 버전으로 성공을 알 수 없으므로 실패로 알림
        if (again) throw e;
        return doneAnyway(e, target).then(function () { return { deployed: target }; });
      });
    }).then(function (r) {
      progress(1, 1);
      say('새 버전이 적용되기를 기다리는 중…');
      return waitVersion(r.deployed, 40).then(function (ok) {
        window.removeEventListener('beforeunload', guard);
        if (ok) {
          say('업데이트를 마쳤습니다. 잠시 뒤 새로고침합니다.');
          setTimeout(function () { location.reload(); }, 1500);
        } else {
          busy = false;
          say('배포는 끝났지만 새 버전이 아직 보이지 않습니다. 1~2분 뒤 이 페이지를 새로고침해 보세요.');
        }
      });
    }).catch(function (e) {
      window.removeEventListener('beforeunload', guard);
      busy = false;
      runBtn.disabled = false;
      if (rollBtn) rollBtn.disabled = false;
      bar.hidden = true;
      say('');
      alert('업데이트하지 못했습니다.\n\n' + e.message);
    });
  }
  function guard(e) { e.preventDefault(); e.returnValue = ''; }

  runBtn.addEventListener('click', run);
  if (rollBtn) {
    rollBtn.addEventListener('click', function () {
      if (busy || !confirm(rollBtn.textContent + '를 할까요?\n\n글·사진·설정은 그대로입니다.')) return;
      busy = true;
      rollBtn.disabled = true;
      window.addEventListener('beforeunload', guard);
      say('되돌리는 중…');
      call('rollback', {}, 3)
        .catch(function (e) { return doneAnyway(e, rollBtn.dataset.version); }).then(function () {
        window.removeEventListener('beforeunload', guard);
        say('되돌렸습니다. 잠시 뒤 새로고침합니다.');
        setTimeout(function () { location.reload(); }, 5000);
      }).catch(function (e) {
        window.removeEventListener('beforeunload', guard);
        busy = false;
        rollBtn.disabled = false;
        say('');
        alert('되돌리지 못했습니다.\n\n' + e.message);
      });
    });
  }
  check();
}
