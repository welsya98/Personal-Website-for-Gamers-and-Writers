// 업데이트 화면의 브라우저 쪽 스크립트: 새 버전 확인 → 파일 올리기(묶음마다 요청 하나) → 배포 → 새 버전이 도는지 확인
// 정적 파일(public/assets)이 아니라 서버 코드 안에 두고 업데이트 화면에 직접 넣음:
// 정적 파일이 깨진 사이트(예: CSS·JS 가 안 읽힘)에서도 업데이트 화면만은 동작해서, 업데이트·다시 설치로 고칠 수 있게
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

  // 서버에 요청. 잠깐의 실패(연결 끊김·GitHub/Cloudflare 혼잡 = 서버가 503 으로 알려 줌)는
  // 3초 → 6초 → 12초 … 로 기다리는 시간을 늘려 가며 다시 시도
  function call(action, body, tries, attempt) {
    tries = tries || 3;
    attempt = attempt || 0;
    // 응답이 90초 넘게 오지 않으면(연결이 멈춤) 끊고 다시 시도 → 진행 표시가 멈춘 채 영영 기다리지 않게
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 90000) : 0;
    return fetch('/settings/update/' + action, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(body || {}),
      signal: ctl ? ctl.signal : undefined,
    }).then(function (res) {
      // (시간 제한은 본문까지 다 받은 뒤에 풂: 머리만 오고 본문이 멈춰도 끊고 다시 시도)
      return res.json().catch(function () { return ctl && ctl.signal.aborted ? null : {}; }).then(function (j) {
        clearTimeout(timer);
        if (j === null) { var cut = new Error('응답이 멈춰 다시 시도합니다.'); cut.retry = true; throw cut; } // 본문을 받다가 시간 초과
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
        return wait(3000 * Math.pow(2, attempt)).then(function () { return call(action, body, tries - 1, attempt + 1); });
      }
      if (err.resent === undefined) err.resent = attempt > 0; // 같은 요청을 다시 보낸 적이 있는지 (앞의 요청이 서버에서는 끝났을 수 있음)
      throw err;
    });
  }

  function notesHtml(n) {
    if (!n || !n.html) return '';
    // n.html: 서버가 마크다운을 안전하게 바꾼 것 (모든 글자를 이스케이프한 뒤 정해 둔 태그만 씀 — release.js 의 notesToHtml)
    return '<details class="update-notes"><summary>바뀐 점 보기</summary><div class="notes-body">' + n.html + '</div>' +
      (/^https:\/\/github\.com\//.test(n.url) ? '<p><a href="' + esc(n.url) + '" target="_blank" rel="noopener">GitHub 에서 보기</a></p>' : '') +
      '</details>';
  }

  function check() {
    call('check').then(function (r) {
      if (r.missing && r.missing.indexOf('publicKey') >= 0) {
        info.innerHTML = '<p class="hint">이 버전에는 제작자 서명 확인 열쇠가 없어 새 버전을 확인할 수 없습니다.</p>';
        return;
      }
      if (!r.latest) { info.innerHTML = '<p class="hint">아직 공개된 새 버전이 없습니다.</p>'; return; }
      if (r.older) { // 지금 버전이 공개된 최신 릴리스보다 새것 (공개 전 버전을 직접 배포한 경우 등)
        info.innerHTML = '<p class="notice">지금 버전(' + esc(r.current) + ')이 공개된 최신 릴리스(' + esc(r.latest) + ')보다 새 버전입니다.</p>';
        return;
      }
      if (!r.newer) {
        // 최신 버전이어도 지금 버전에서 바뀐 점을 볼 수 있게 (새 버전 알림과 같은 모양)
        info.innerHTML = '<p class="notice">최신 버전을 쓰고 있습니다. (최신: <b>' + esc(r.latest) + '</b>)</p>' + notesHtml(r.notes);
        // 지금 버전과 같으면 "다시 설치"로 복구할 수 있음 (화면의 CSS·JS 가 깨졌을 때 등)
        if (r.latest === r.current && !(r.missing && r.missing.length)) {
          info.insertAdjacentHTML('beforeend', '<p class="hint update-reinstall">화면이 깨지는 등 문제가 있으면 이 버전을 다시 설치해 복구할 수 있습니다. 글·사진·설정은 그대로입니다.</p>');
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
        info.insertAdjacentHTML('beforeend', '<p class="hint">설치하려면 아래 "업데이트 설정"을 먼저 마쳐 주세요.</p>');
        return;
      }
      runBtn.hidden = false;
    }).catch(function (e) {
      info.innerHTML = '<p class="error">' + esc(e.message) + '</p>';
    });
  }

  // 배포한 뒤 새 코드가 실제로 돌기 시작했는지 확인 (보통 몇 초, 길면 1분 정도)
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

  // 다시 보낸 배포·되돌리기 요청이 실패해도, 앞서 보낸 요청이 서버에서는 끝났을 수 있음
  // (응답만 중간에 끊긴 경우: 다시 보낸 요청은 "진행 중인 업데이트 없음" 등으로 실패함)
  // → 실패로 알리기 전에, 바라던 버전이 이미 돌고 있는지 30초쯤 확인
  function doneAnyway(e, v) {
    if (!e.resent || !v) return Promise.reject(e);
    say('응답이 끊겨 결과를 확인하는 중…');
    return waitVersion(v, 10).then(function (ok) { if (ok) return true; throw e; });
  }

  function run() {
    var v = runBtn.dataset.version;
    var again = runBtn.dataset.reinstall === '1';
    if (busy || !confirm((again ? '버전 ' + v + '을(를) 다시 설치할까요?' : '버전 ' + v + '(으)로 업데이트할까요?') + '\n\n몇 분 걸릴 수 있습니다. 끝날 때까지 이 창을 닫지 마세요.')) return;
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
        return call('upload', { index: i }, 5).then(function () { i += 1; progress(i, total + 1); return next(); });
      }
      return next();
    }).then(function () {
      say('배포하는 중…');
      return call('deploy', { version: target }, 3).catch(function (e) {
        // 다시 설치는 처음부터 같은 버전이 돌고 있으므로 "그 버전이 돌고 있음"으로는 성공을 알 수 없음 → 실패로 알림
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
      window.addEventListener('beforeunload', guard); // 되돌리는 중에 창을 닫지 않게 (업데이트할 때와 같음)
      say('되돌리는 중…');
      call('rollback', {}, 3).catch(function (e) { return doneAnyway(e, rollBtn.dataset.version); }).then(function () {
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
