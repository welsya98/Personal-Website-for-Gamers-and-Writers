// DB 구조 변경(마이그레이션): 새 버전에서 표에 칸을 더하는 등 구조가 바뀌면, 이미 설치한 사이트의 DB 도 자동으로 따라오게 함.
// 지금 DB 가 몇 번까지 적용됐는지는 settings 의 schema_version 에 적어 둠. 설치(/install) 때도 실행해서 번호를 맞춤
// (비밀번호를 잊어 다시 설치하는 예전 DB 도 빠진 칸이 채워지도록).
// 매 요청마다 읽는 설정값(loadSite)으로 번호만 비교하므로, 다 적용된 뒤에는 따로 DB 를 더 읽지 않음.
//
// 새 구조 변경을 넣을 때: 아래 MIGRATIONS 끝에 { v: 다음 번호, run } 을 더하고, install.js 의 SCHEMA(새 설치용)에도 같은 변경을 반영.
// run 은 여러 번 실행돼도 결과가 같게 만들 것 (동시에 들어온 요청이 함께 실행할 수 있음).
import { upsertStmt } from './lib.js';

/** 칸 추가 (이미 있으면 그대로) */
async function addColumn(env, table, column, type) {
  try {
    await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
  } catch (e) {
    if (!/duplicate column/i.test(String(e && e.message))) throw e;
  }
}

const MIGRATIONS = [
  // 1: 검색용 본문 칸 (본문 HTML 에서 태그를 뺀 글자. 예전 글은 검색할 때 조금씩 채움 — app.js 의 fillBodyText)
  { v: 1, run: (env) => addColumn(env, 'posts', 'body_text', 'TEXT') },
  // 2: 글마다 "우클릭 금지" (방문자가 본문을 드래그·우클릭·복사하지 못하게)
  { v: 2, run: (env) => addColumn(env, 'posts', 'no_copy', 'INTEGER NOT NULL DEFAULT 0') },
  // 3: 새 글의 일회용 저장 번호 (같은 글쓰기 화면에서 두 번 보낸 저장을 그 글 고치기로 처리 — app.js 의 writeSave). 한 번호는 한 글에만
  { v: 3, run: async (env) => {
    await addColumn(env, 'posts', 'submit_tok', 'TEXT');
    await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_submit ON posts (submit_tok)').run();
    // 1.3.2 가 같은 일에 쓰던 설정 값은 이제 쓰지 않음
    await env.DB.prepare("DELETE FROM settings WHERE k IN ('submit_tok', 'submit_post')").run();
  } },
  // 4: 댓글의 IPv6 /48 묶음 (단골 예외용. 사람마다의 한도는 ip_hash(/64) — comments.js 의 handleComment)
  { v: 4, run: async (env) => {
    await addColumn(env, 'comments', 'ip48', 'TEXT');
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_comments_ip48 ON comments (ip48, created_at)').run();
  } },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].v;

/** 이 DB 에 아직 적용하지 않은 구조 변경을 차례로 적용 */
export async function migrate(env, from) {
  for (const m of MIGRATIONS) {
    if (m.v <= from) continue;
    await m.run(env);
    await upsertStmt(env, 'schema_version', String(m.v)).run();
  }
}
