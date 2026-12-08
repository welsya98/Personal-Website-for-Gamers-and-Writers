// DB 구조 변경(마이그레이션): 적용한 번호는 settings 의 schema_version 에 기록
// 새 변경은 MIGRATIONS 끝에 더하고 새 설치용 구조에도 반영. run 은 여러 번(동시에) 실행돼도 안전해야 함
import { COMMENT_LOG_SQL, COMMENT_FAILS_INDEX_SQL } from './comments.js';

async function addColumn(env, table, column, type) {
  try {
    await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
  } catch (e) {
    if (!/duplicate column/i.test(String(e && e.message))) throw e;
  }
}

const MIGRATIONS = [
  // 1: 검색용 본문 칸
  { v: 1, run: (env) => addColumn(env, 'posts', 'body_text', 'TEXT') },
  // 2: 글마다 "우클릭 금지"
  { v: 2, run: (env) => addColumn(env, 'posts', 'no_copy', 'INTEGER NOT NULL DEFAULT 0') },
  // 3: 새 글의 일회용 저장 번호 (두 번 보낸 저장 방지)
  { v: 3, run: async (env) => {
    await addColumn(env, 'posts', 'submit_tok', 'TEXT');
    await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_submit ON posts (submit_tok)').run();
    await env.DB.prepare("DELETE FROM settings WHERE k IN ('submit_tok', 'submit_post')").run();
  } },
  // 4: 댓글의 IPv6 /48 묶음
  { v: 4, run: async (env) => {
    await addColumn(env, 'comments', 'ip48', 'TEXT');
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_comments_ip48 ON comments (ip48, created_at)').run();
  } },
  // 5: 댓글 작성 기록 (도배 제한용. 댓글을 지워 한도를 되돌릴 수 없게 별도 표)
  //    표가 비어 있을 때만 최근 1시간 댓글로 채움 (동시 실행 시 중복 방지)
  { v: 5, run: (env) => env.DB.batch([
    ...COMMENT_LOG_SQL.map((s) => env.DB.prepare(s)),
    env.DB.prepare(`INSERT INTO comment_log (ip_hash, ip48, created_at)
      SELECT ip_hash, ip48, created_at FROM comments
      WHERE is_admin = 0 AND ip_hash IS NOT NULL AND created_at >= datetime('now', '+9 hours', '-60 minutes')
        AND NOT EXISTS (SELECT 1 FROM comment_log) ORDER BY id`),
  ]) },
  // 6: 댓글 비밀번호 실패 기록을 한 줄로
  { v: 6, run: async (env) => {
    await addColumn(env, 'comment_fails', 'ip48', 'TEXT');
    await addColumn(env, 'comment_fails', 'cid', 'INTEGER');
    await env.DB.batch(COMMENT_FAILS_INDEX_SQL.map((s) => env.DB.prepare(s)));
  } },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].v;

export async function migrate(env, from) {
  for (const m of MIGRATIONS) {
    if (m.v <= from) continue;
    await m.run(env);
    // 동시 실행에도 번호가 뒤로 가지 않게 큰 번호만 남김
    await env.DB.prepare(`INSERT INTO settings (k, v) VALUES ('schema_version', ?)
        ON CONFLICT(k) DO UPDATE SET v = CASE WHEN CAST(v AS INTEGER) < CAST(excluded.v AS INTEGER) THEN excluded.v ELSE v END`)
      .bind(String(m.v)).run();
  }
}
