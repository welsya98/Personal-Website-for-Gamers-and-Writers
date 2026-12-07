// 서버 오류 알림: 처리하지 못한 오류(화면에 "오류가 발생했습니다"가 뜬 경우)를 기록하고 관리자에게 알림
//   - 최근 20건을 settings 의 error_log 에 남김 (언제·어느 주소·무슨 오류)
//   - 관리자가 화면을 열면 오른쪽 위에 "서버 오류 N건" 팝업 → /settings/errors 에서 내용 확인
//   - (선택) 비밀값 ALERT_WEBHOOK 에 디스코드·슬랙 웹후크 주소를 넣으면 그쪽으로도 알림 (10분에 한 번까지)
// 방문자 정보(IP·쿠키·검색어 등)는 남기지 않음: 주소는 경로만, 오류는 메시지 앞부분만
import { h, upsertStmt } from './lib.js';
import { page, redirect, requireCsrf, readForm } from './http.js';

const LOG_KEY = 'error_log';
const UNSEEN_KEY = 'error_unseen';      // 관리자가 아직 확인하지 않은 오류 수 (loadSite 가 함께 읽음)
const ALERT_AT_KEY = 'error_alert_at';  // 마지막으로 웹후크 알림을 보낸 때
const KEEP = 20;
const ALERT_EVERY = 10 * 60e3;

// 기록·개수·알림 시각은 모두 "DB 안에서 한 문장으로" 고침 (읽어서 고친 뒤 다시 쓰면, 동시에 난 오류끼리 서로 덮어써 하나가 빠짐)
// 기록 맨 앞에 새 오류를 넣고 최근 KEEP 건만 남김 (?1 = 키, ?2 = 새 오류 JSON, ?3 = KEEP)
const LOG_SQL = `INSERT INTO settings (k, v) VALUES (?1, json_array(json(?2)))
  ON CONFLICT(k) DO UPDATE SET v = (
    SELECT json_group_array(json(x)) FROM (
      SELECT x FROM (
        SELECT ?2 AS x, -1 AS o
        UNION ALL
        SELECT value, CAST(key AS INTEGER) FROM json_each(CASE WHEN json_valid(settings.v) AND json_type(settings.v) = 'array' THEN settings.v ELSE '[]' END)
      ) ORDER BY o LIMIT ?3
    )
  )`;
// 확인 안 한 오류 수 +1 (늘린 뒤의 값을 돌려받음)
const UNSEEN_SQL = `INSERT INTO settings (k, v) VALUES (?1, '1')
  ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(v AS INTEGER) + 1 AS TEXT) RETURNING v`;
// 웹후크 차례 잡기: 마지막 알림이 ?3 이전일 때만 지금 시각(?2)으로 바꿈 → 바뀐 요청 하나만 알림을 보냄
const ALERT_SQL = `INSERT INTO settings (k, v) VALUES (?1, ?2)
  ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE CAST(v AS INTEGER) <= ?3`;

/** 오류 기록 (+ 웹후크 알림). 기록 자체가 실패해도(DB 문제 등) 조용히 넘어감 */
export async function recordError(env, url, err) {
  try {
    const msg = String((err && err.message) || err || '알 수 없는 오류').replace(/\s+/g, ' ').slice(0, 300);
    const entry = { at: Date.now(), path: String(url && url.pathname || '').slice(0, 200), msg };
    const [, counted] = await env.DB.batch([
      env.DB.prepare(LOG_SQL).bind(LOG_KEY, JSON.stringify(entry), KEEP),
      env.DB.prepare(UNSEEN_SQL).bind(UNSEEN_KEY),
    ]);
    const unseen = parseInt(counted.results[0] && counted.results[0].v, 10) || 1;
    const hook = String(env.ALERT_WEBHOOK || '').trim();
    if (/^https:\/\//.test(hook)) {
      const now = Date.now();
      const turn = await env.DB.prepare(ALERT_SQL).bind(ALERT_AT_KEY, String(now), now - ALERT_EVERY).run();
      if (turn.meta.changes) {
        const text = `[${url && url.hostname}] 서버 오류 ${unseen}건 (확인 안 함)\n최근: ${entry.path} — ${msg}`;
        // 디스코드는 content, 슬랙은 text 를 읽음.
        // 주소·오류 글에 @everyone 같은 멘션이 섞여 있어도 알림이 울리지 않게: 디스코드는 allowed_mentions 를 비우고,
        // 슬랙은 <!channel> 같은 특수 표기를 쓸 수 없게 < > & 를 슬랙 규칙대로 바꿈
        const slack = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        await fetch(hook, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: text, allowed_mentions: { parse: [] }, text: slack }),
          signal: AbortSignal.timeout(10000), // 웹후크가 응답하지 않으면 10초 만에 포기
        });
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
export async function errorsPage(c) {
  if (c.request.method === 'POST') {
    const f = await readForm(c);
    await requireCsrf(c, f.get('csrf'));
    // 화면에 보여 준 것까지만 확인·지움: 화면을 연 뒤 새로 생긴 오류는 '확인 안 함'·기록에 그대로 남김
    //  (seen = 화면에 보인 확인 안 한 개수, upto = 화면에 보인 오류 중 가장 늦은 시각. 둘 다 화면의 숨은 칸. 없으면 예전처럼 전부)
    const seen = parseInt(f.get('seen'), 10);
    const upto = parseInt(f.get('upto'), 10);
    const stmts = [Number.isFinite(seen)
      ? c.env.DB.prepare('UPDATE settings SET v = CAST(MAX(0, CAST(v AS INTEGER) - CAST(? AS INTEGER)) AS TEXT) WHERE k = ?').bind(seen, UNSEEN_KEY)
      : upsertStmt(c.env, UNSEEN_KEY, '0')];
    if (f.get('clear')) {
      stmts.push(Number.isFinite(upto)
        ? c.env.DB.prepare(`UPDATE settings SET v = (SELECT json_group_array(json(value)) FROM json_each(CASE WHEN json_valid(settings.v) AND json_type(settings.v) = 'array' THEN settings.v ELSE '[]' END)
            WHERE CAST(json_extract(value, '$.at') AS INTEGER) > CAST(? AS INTEGER)) WHERE k = ?`).bind(upto, LOG_KEY)
        : upsertStmt(c.env, LOG_KEY, '[]'));
    }
    await c.env.DB.batch(stmts);
    return redirect('/settings/errors');
  }
  // 기록과 확인 안 한 개수를 한 번에 읽음 (따로 읽으면 그사이 난 오류 때문에 둘이 어긋나 '모두 확인'이 새 오류까지 확인 처리할 수 있음)
  const both = await c.env.DB.prepare('SELECT k, v FROM settings WHERE k IN (?, ?)').bind(LOG_KEY, UNSEEN_KEY).all();
  const val = (k) => ((both.results || []).find((r) => r.k === k) || {}).v;
  let log = [];
  try { const v = JSON.parse(val(LOG_KEY) || '[]'); if (Array.isArray(v)) log = v; } catch { /* 깨진 기록 → 빈 목록 */ }
  const n = parseInt(val(UNSEEN_KEY), 10) || 0;
  const fmt = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const body = `<div class="form-page settings-page">
  <h1>서버 오류 기록</h1>
  <p class="hint">사이트가 처리하지 못한 오류 최근 ${KEEP}건입니다. 같은 오류가 계속되면 이 내용을 제작자에게 알려 주세요.
    (방문자 정보는 남기지 않습니다)</p>
  ${log.length ? `<ul class="error-log">${log.map((x, i) => `<li${i < n ? ' class="new"' : ''}><b>${h(fmt(x.at))}</b> · <code>${h(x.path)}</code><br>${h(x.msg)}</li>`).join('')}</ul>` : '<p class="notice">기록된 오류가 없습니다.</p>'}
  <form method="post" class="actions">
    <input type="hidden" name="csrf" value="${h(c.csrf)}">
    <input type="hidden" name="seen" value="${n}">
    <input type="hidden" name="upto" value="${log.reduce((a, x) => Math.max(a, Number(x && x.at) || 0), 0)}">
    <a class="btn" href="/settings#manage">설정으로 돌아가기</a>
    ${n ? '<button type="submit" class="btn primary">모두 확인 (알림 끄기)</button>' : ''}
    ${log.length ? '<button type="submit" class="btn danger" name="clear" value="1" data-confirm="오류 기록을 모두 지울까요?">기록 지우기</button>' : ''}
  </form>
  <p class="hint error-webhook">디스코드·슬랙으로도 알림을 받으려면: Cloudflare 대시보드 → Workers 및 Pages → 이 사이트 → 설정 → 변수 및 비밀 → <b>+ 변수 추가</b>에서
    유형 <b>비밀</b>, 이름 <code>ALERT_WEBHOOK</code>, 값에 웹후크 주소를 넣고 배포하세요. (10분에 한 번까지 보냄)</p>
</div>`;
  return page(c, { title: '서버 오류 기록', noIndex: true, mainClass: 'container' }, body);
}
