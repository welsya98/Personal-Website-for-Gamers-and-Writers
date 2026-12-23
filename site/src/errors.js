// 서버 오류 기록·알림 (방문자 정보는 남기지 않음: 경로와 메시지 앞부분만)
import { h, upsertStmt, kstAt } from './lib.js';
import { page, redirect, requireCsrf, readForm } from './http.js';

const LOG_KEY = 'error_log';
const UNSEEN_KEY = 'error_unseen';
const ALERT_AT_KEY = 'error_alert_at';
const KEEP = 20;
const ALERT_EVERY = 10 * 60e3;

// 동시에 난 오류끼리 덮어쓰지 않게 모두 DB 안에서 한 문장으로 고침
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
const UNSEEN_SQL = `INSERT INTO settings (k, v) VALUES (?1, '1')
  ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(v AS INTEGER) + 1 AS TEXT) RETURNING v`;
// 웹후크 차례 잡기: 바꾸는 데 성공한 요청 하나만 알림을 보냄
const ALERT_SQL = `INSERT INTO settings (k, v) VALUES (?1, ?2)
  ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE CAST(v AS INTEGER) <= ?3`;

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
        // 오류 글 속 @everyone·<!channel> 같은 멘션이 울리지 않게 막음
        const slack = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        await fetch(hook, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: text, allowed_mentions: { parse: [] }, text: slack }),
          signal: AbortSignal.timeout(10000),
        });
      }
    }
  } catch (e) {
    console.error('오류 기록 실패:', e && e.stack || e);
  }
}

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

// ---------- /settings/errors ----------
export async function errorsPage(c) {
  if (c.request.method === 'POST') {
    const f = await readForm(c);
    await requireCsrf(c, f.get('csrf'));
    // 화면에 보여 준 것까지만 확인·지움 (화면을 연 뒤 생긴 오류는 남김)
    const seen = parseInt(f.get('seen'), 10);
    const upto = parseInt(f.get('upto'), 10);
    const stmts = [Number.isFinite(seen)
      ? c.env.DB.prepare('UPDATE settings SET v = CAST(MAX(0, CAST(v AS INTEGER) - CAST(? AS INTEGER)) AS TEXT) WHERE k = ?')
        .bind(seen, UNSEEN_KEY)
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
  // 기록과 개수를 한 번에 읽음 (따로 읽으면 어긋나 새 오류까지 확인 처리될 수 있음)
  const both = await c.env.DB.prepare('SELECT k, v FROM settings WHERE k IN (?, ?)').bind(LOG_KEY, UNSEEN_KEY).all();
  const val = (k) => ((both.results || []).find((r) => r.k === k) || {}).v;
  let log = [];
  try { const v = JSON.parse(val(LOG_KEY) || '[]'); if (Array.isArray(v)) log = v; } catch { /* 빈 목록 */ }
  const n = parseInt(val(UNSEEN_KEY), 10) || 0;
  const body = `<div class="form-page settings-page">
  <h1>서버 오류 기록</h1>
  <p class="hint">사이트가 처리하지 못한 오류 최근 ${KEEP}건입니다. 같은 오류가 반복되면 내용을 제작자에게 알려 주세요.
    방문자 정보는 기록하지 않습니다.</p>
  ${log.length ? `<ul class="error-log">${log.map((x, i) => `<li${i < n ? ' class="new"' : ''}><b>${h(kstAt(x.at, 16))}</b> · <code>${h(x.path)}</code><br>${h(x.msg)}</li>`).join('')}</ul>` : '<p class="notice">기록된 오류가 없습니다.</p>'}
  <form method="post" class="actions">
    <input type="hidden" name="csrf" value="${h(c.csrf)}">
    <input type="hidden" name="seen" value="${n}">
    <input type="hidden" name="upto" value="${log.reduce((a, x) => Math.max(a, Number(x && x.at) || 0), 0)}">
    <a class="btn" href="/settings#manage">설정으로 돌아가기</a>
    ${n ? '<button type="submit" class="btn primary">모두 확인 (알림 끄기)</button>' : ''}
    ${log.length ? '<button type="submit" class="btn danger" name="clear" value="1" data-confirm="오류 기록을 모두 삭제하시겠습니까?">기록 지우기</button>' : ''}
  </form>
  <p class="hint error-webhook">디스코드·슬랙으로도 알림을 받으려면: Cloudflare 대시보드 → Workers 및 Pages → 이 사이트 → 설정 → 변수 및 비밀 → <b>+ 변수 추가</b>에서
    유형 <b>비밀</b>, 이름 <code>ALERT_WEBHOOK</code>, 값에 웹후크 주소를 넣고 배포하세요. (10분에 한 번까지 보냄)</p>
</div>`;
  return page(c, { title: '서버 오류 기록', noIndex: true, editPage: true, mainClass: 'container' }, body);
}
