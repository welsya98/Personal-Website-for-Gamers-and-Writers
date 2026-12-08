// 카테고리·공개 여부별 글 수 (settings 의 post_counts 에 캐시: 화면마다 전체를 세면 D1 읽기 한도를 씀)
const COUNTS_TTL = 3600e3;
export async function countRows(c) {
  if (c.countRows) return c.countRows;
  const raw = c.site.postCountsRaw;
  try {
    const v = JSON.parse(raw || 'null');
    if (v && Array.isArray(v.rows) && Date.now() - v.at < COUNTS_TTL) return (c.countRows = v.rows);
  } catch { /* 다시 셈 */ }
  const { results } = await c.env.DB
    .prepare('SELECT category, is_private, COUNT(*) AS n FROM posts GROUP BY category, is_private').all();
  const rows = results.map((r) => ({ category: r.category, is_private: r.is_private ? 1 : 0, n: r.n }));
  // 읽어 온 값(raw)이 그대로일 때만 적음: 세는 사이 글이 바뀌었으면 다음에 다시 셈
  const save = c.env.DB.prepare(`INSERT INTO settings (k, v) VALUES ('post_counts', ?)
      ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE settings.v IS ?`)
    .bind(JSON.stringify({ at: Date.now(), rows }), raw).run()
    .catch((e) => console.error(e && e.stack || e));
  if (c.ctx && c.ctx.waitUntil) c.ctx.waitUntil(save); else await save;
  return (c.countRows = rows);
}
