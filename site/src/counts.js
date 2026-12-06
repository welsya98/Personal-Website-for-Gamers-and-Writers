// 카테고리·공개 여부별 글 수 (왼쪽 메뉴·목록·설정 화면이 함께 씀)
// 글 전체를 훑어 세면 글이 많을수록 D1 "읽은 행"(무료 한도 하루 500만)이 화면마다 그만큼 늘어남.
// 그래서 한 번 센 결과를 settings 의 post_counts 에 적어 두고 다시 씀 (loadSite 가 함께 읽으므로 따로 읽지 않음).
//  - 글을 쓰거나 지우거나 카테고리를 옮기면 "다시 세야 함"으로 표시 (lib.js 의 countsStaleStmt) → 다음 화면에서 한 번 다시 셈
//  - DB 를 직접 고친 경우 등을 위해 1시간이 지나면 다시 셈
const COUNTS_TTL = 3600e3;
/** [{ category, is_private(0/1), n }] */
export async function countRows(c) {
  if (c.countRows) return c.countRows;
  const raw = c.site.postCountsRaw;
  try {
    const v = JSON.parse(raw || 'null');
    if (v && Array.isArray(v.rows) && Date.now() - v.at < COUNTS_TTL) return (c.countRows = v.rows);
  } catch { /* 다시 셈 */ }
  const { results } = await c.env.DB.prepare('SELECT category, is_private, COUNT(*) AS n FROM posts GROUP BY category, is_private').all();
  const rows = results.map((r) => ({ category: r.category, is_private: r.is_private ? 1 : 0, n: r.n }));
  // 적어 둘 때: 읽어 온 값(raw)이 그대로일 때만. 세는 사이에 글이 바뀌어 표시가 바뀌었으면 적지 않음 (다음 화면에서 다시 셈)
  const save = c.env.DB.prepare(`INSERT INTO settings (k, v) VALUES ('post_counts', ?)
      ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE settings.v IS ?`).bind(JSON.stringify({ at: Date.now(), rows }), raw).run()
    .catch((e) => console.error(e && e.stack || e));
  if (c.ctx && c.ctx.waitUntil) c.ctx.waitUntil(save); else await save;
  return (c.countRows = rows);
}
