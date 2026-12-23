// 방문자 새 글 알림 — 다시 온 방문자에게 「모두 확인」 뒤 올라온 공개 글을 팝업으로 알림
// 기억(마지막으로 확인한 글 번호)은 방문자 브라우저에만 둠 (newposts.js 화면 스크립트). 서버는 「그 번호 뒤의 공개 글」만 알려 줌
import { h, setSetting, mbSubstr, fmtDate, categoryName } from './lib.js';
import { baseHeaders } from './security.js';
import { redirect, requireAdmin, requireCsrf, readForm } from './http.js';

const MAX_ITEMS = 5;

// GET /new-posts?after=N
//  after 없음: 처음 온 사람의 기준점용 — 지금 마지막 공개 글 번호만
//  after 있음: 그 번호보다 큰 공개 글 (최신순 5개 + 전체 수 + 그중 가장 큰 번호)
export async function newPostsJson(c) {
  // private: 방문자 브라우저에만 1분 저장 (회사·통신사 등 공용 프록시에는 저장하지 않게). 기준점(처음 한 번)과 꺼짐 응답은 저장하지 않음 (다시 켜면 바로 반영)
  const send = (data, cache = 'private, max-age=60') => new Response(JSON.stringify(data), {
    headers: baseHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache }),
  });
  if (!c.site.newPostNotify) return send({ off: true }, 'no-store');
  const db = c.env.DB;
  const raw = c.url.searchParams.get('after');
  if (raw == null || !/^\d{1,15}$/.test(raw)) {
    const r = await db.prepare('SELECT id FROM posts WHERE is_private = 0 ORDER BY id DESC LIMIT 1').first();
    return send({ maxId: (r && r.id) || 0 }, 'no-store');
  }
  const after = Number(raw);
  const agg = await db.prepare('SELECT COUNT(*) AS n, MAX(id) AS m FROM posts WHERE is_private = 0 AND id > ?').bind(after).first();
  const count = (agg && agg.n) || 0;
  if (!count) return send({ count: 0, maxId: after });
  const { results } = await db.prepare(
    `SELECT id, category, title, excerpt, series, no_copy, created_at FROM posts WHERE is_private = 0 AND id > ? ORDER BY id DESC LIMIT ${MAX_ITEMS}`,
  ).bind(after).all();
  const items = results.map((r) => ({
    id: r.id,
    // 소설 회차는 「작품명 > 회차 제목」(회차 번호는 이용자가 제목에 직접 쓰기도 해서 붙이지 않음), 그 밖은 「카테고리 > 글 제목」
    head: `${r.series ? mbSubstr(r.series, 20) : categoryName(c.site, r.category)} > ${mbSubstr(r.title, 30)}`,
    // 요약(excerpt)은 저장할 때 스포일러를 가린 글이라 그대로 씀. 우클릭 금지 글은 글 목록처럼 앞부분을 보이지 않음
    text: r.no_copy ? '' : (() => { const t = String(r.excerpt || ''); const s = mbSubstr(t, 40); return Array.from(s).length < Array.from(t).length && !s.endsWith('…') ? s.trimEnd() + '…' : s; })(),
    date: fmtDate(r.created_at),
  }));
  return send({ count, maxId: agg.m, items });
}

// 관리자 페이지 「관리 → 알림」의 새 글 알림 칸
export function newPostsSection(c) {
  const saved = c.url.searchParams.get('newposts') === 'ok';
  return `<section class="set-group" id="new-posts">
    <h2>새 글 알림</h2>
    ${saved ? '<p class="notice">저장했습니다.</p>' : ''}
    <p class="hint lead">새로운 게시물을 올리면 방문자의 화면에 팝업 알림이 뜹니다.<br>
      처음 방문한 사람과 관리자에게는 표시되지 않습니다.<br><br>
      ⚠️ 비공개 글을 공개로 전환할 시 새 글 알림에 나타나지 않을 수 있습니다.</p>
    <form method="post" action="/settings/new-posts" class="stack">
      <input type="hidden" name="csrf" value="${h(c.csrf)}">
      <label class="check"><input type="checkbox" name="on" value="1" ${c.site.newPostNotify ? 'checked' : ''}> 새 글 알림 사용</label>
      <p class="hint save-note">변경 뒤 <b>저장</b> 버튼을 눌러야 사이트에 적용됩니다.</p>
      <div class="actions"><button type="submit" class="btn primary">저장</button></div>
    </form>
  </section>`;
}

export async function newPostsSave(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/settings#manage');
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  await setSetting(c.env, 'new_post_notify', f.get('on') ? '1' : '0');
  return redirect('/settings?newposts=ok#manage');
}
