// 서버 오류 알림: 처리하지 못한 오류(화면에 "오류가 발생했습니다"가 뜬 경우)를 기록하고 관리자에게 알림
//   - 최근 20건을 settings 의 error_log 에 남김 (언제·어느 주소·무슨 오류)
//   - 관리자가 화면을 열면 오른쪽 위에 "서버 오류 N건" 팝업 → /settings/errors 에서 내용 확인
//   - (선택) 비밀값 ALERT_WEBHOOK 에 디스코드·슬랙 웹후크 주소를 넣으면 그쪽으로도 알림 (10분에 한 번까지)
// 방문자 정보(IP·쿠키·검색어 등)는 남기지 않음: 주소는 경로만, 오류는 메시지 앞부분만
import { h, getSetting, upsertStmt, csrfOk, baseHeaders } from './lib.js';

const LOG_KEY = 'error_log';
const UNSEEN_KEY = 'error_unseen';      // 관리자가 아직 확인하지 않은 오류 수 (loadSite 가 함께 읽음)
const ALERT_AT_KEY = 'error_alert_at';  // 마지막으로 웹후크 알림을 보낸 때
const KEEP = 20;
const ALERT_EVERY = 10 * 60e3;

async function readLog(env) {
  try { const v = JSON.parse((await getSetting(env, LOG_KEY)) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

/** 오류 기록 (+ 웹후크 알림). 기록 자체가 실패해도(DB 문제 등) 조용히 넘어감 */
export async function recordError(env, url, err) {
  try {
    const msg = String((err && err.message) || err || '알 수 없는 오류').replace(/\s+/g, ' ').slice(0, 300);
    const entry = { at: Date.now(), path: String(url && url.pathname || '').slice(0, 200), msg };
    const log = await readLog(env);
    log.unshift(entry);
    const unseen = (parseInt(await getSetting(env, UNSEEN_KEY), 10) || 0) + 1;
    await env.DB.batch([upsertStmt(env, LOG_KEY, JSON.stringify(log.slice(0, KEEP))), upsertStmt(env, UNSEEN_KEY, String(unseen))]);
    const hook = String(env.ALERT_WEBHOOK || '').trim();
    if (/^https:\/\//.test(hook)) {
      const last = parseInt(await getSetting(env, ALERT_AT_KEY), 10) || 0;
      if (Date.now() - last >= ALERT_EVERY) {
        await upsertStmt(env, ALERT_AT_KEY, String(Date.now())).run();
        const text = `[${url && url.hostname}] 서버 오류 ${unseen}건 (확인 안 함)\n최근: ${entry.path} — ${msg}`;
        // 디스코드는 content, 슬랙은 text 를 읽음
        await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text, text }) });
      }
    }
  } catch (e) {
    console.error('오류 기록 실패:', e && e.stack || e);
  }
}

/** 관리자 화면 오른쪽 위 팝업 (확인 안 한 오류가 없으면 '') */
export function errorNotice(c) {
  const n = parseInt(c.site.errorUnseen, 10) || 0;
  if (!n) return '';
  return `<aside class="notify" id="notify-error" role="status">
  <div class="nt-head">
    <strong>서버 오류 ${n}건</strong>
    <button type="button" class="nt-close" data-notify-hide aria-label="닫기">×</button>
  </div>
  <p class="nt-text">사이트에서 처리하지 못한 오류가 있었습니다.</p>
  <a class="btn sm nt-go" href="/settings/errors">오류 기록 보기</a>
</aside>`;
}

/** GET /settings/errors: 기록 보기 · POST: 모두 확인(팝업 끄기) 또는 기록 지우기 */
export async function errorsPage(c, page, redirect) {
  if (c.request.method === 'POST') {
    const f = await c.request.formData();
    if (!(await csrfOk(c.session, f.get('csrf')))) return new Response('잘못된 요청', { status: 400, headers: baseHeaders() });
    const stmts = [upsertStmt(c.env, UNSEEN_KEY, '0')];
    if (f.get('clear')) stmts.push(upsertStmt(c.env, LOG_KEY, '[]'));
    await c.env.DB.batch(stmts);
    return redirect('/settings/errors');
  }
  const log = await readLog(c.env);
  const n = parseInt(c.site.errorUnseen, 10) || 0;
  const fmt = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const body = `<div class="form-page settings-page">
  <h1>서버 오류 기록</h1>
  <p class="hint">사이트가 처리하지 못한 오류 최근 ${KEEP}건입니다. 같은 오류가 계속되면 이 내용을 제작자에게 알려 주세요.
    (방문자 정보는 남기지 않습니다)</p>
  ${log.length ? `<ul class="error-log">${log.map((x, i) => `<li${i < n ? ' class="new"' : ''}><b>${h(fmt(x.at))}</b> · <code>${h(x.path)}</code><br>${h(x.msg)}</li>`).join('')}</ul>` : '<p class="notice">기록된 오류가 없습니다.</p>'}
  <form method="post" class="actions">
    <input type="hidden" name="csrf" value="${h(c.csrf)}">
    <a class="btn" href="/settings#manage">설정으로 돌아가기</a>
    ${n ? '<button type="submit" class="btn primary">모두 확인 (알림 끄기)</button>' : ''}
    ${log.length ? '<button type="submit" class="btn danger" name="clear" value="1" data-confirm="오류 기록을 모두 지울까요?">기록 지우기</button>' : ''}
  </form>
  <p class="hint">디스코드·슬랙으로도 알림을 받으려면, 웹후크 주소를 비밀값으로 넣으세요: <code>npx wrangler secret put ALERT_WEBHOOK</code> (10분에 한 번까지 보냄)</p>
</div>`;
  return page(c, { title: '서버 오류 기록', noIndex: true, mainClass: 'container' }, body);
}
