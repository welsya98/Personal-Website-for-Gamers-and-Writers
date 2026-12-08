// 설치 (최초 1회): 테이블 만들기 + 관리자 비밀번호 정하기
import { THUMB_WIDTH } from './config.js';
import { migrate } from './migrate.js';
import { h, getSetting, randomHex } from './lib.js';
import { hashPassword, sameOrigin } from './security.js';
import { HttpError, page, redirect, readForm } from './http.js';
import { LOGIN_FAILS_SQL } from './auth.js';
import { ensureCommentsTable } from './comments.js';
import { ensurePostImages } from './images.js';

// 새로 설치할 때 만드는 테이블 (이미 설치한 사이트의 구조 변경은 migrate.js)
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS posts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    category    TEXT    NOT NULL DEFAULT 'diary',
    title       TEXT    NOT NULL,
    content     TEXT    NOT NULL,
    excerpt     TEXT    NOT NULL DEFAULT '',
    thumb       TEXT,
    game_title  TEXT,
    platform    TEXT,
    playtime    TEXT,
    rating      INTEGER,
    is_private  INTEGER NOT NULL DEFAULT 0,
    no_copy     INTEGER NOT NULL DEFAULT 0,
    views       INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL,
    series      TEXT,
    episode     INTEGER,
    char_count  INTEGER,
    body_text   TEXT,
    submit_tok  TEXT
  )`,
  // (submit_tok 의 색인은 migrate.js 의 3번이 만듦: 예전 DB 를 다시 설치할 때는 이 칸이 아직 없으므로)
  'CREATE INDEX IF NOT EXISTS idx_created ON posts (created_at)',
  'CREATE INDEX IF NOT EXISTS idx_cat_created ON posts (category, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_game ON posts (game_title)',
  // 소설 연재: 작품명(series)·화수(episode)·글자 수(char_count) + 작품 정보(줄거리·표지·연재 상태)
  'CREATE INDEX IF NOT EXISTS idx_series ON posts (category, series, episode)',
  `CREATE TABLE IF NOT EXISTS series_info (
    category TEXT NOT NULL, name TEXT NOT NULL,
    synopsis TEXT NOT NULL DEFAULT '', cover TEXT, status TEXT NOT NULL DEFAULT '연재중',
    PRIMARY KEY (category, name)
  )`,
  'CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)',
];

// ---------- 설치 (최초 1회: 테이블 생성 + 관리자 비밀번호) ----------
export async function install(c) {
  // 설치가 끝난 사이트에서는 설치 화면을 보여주지 않음 (내부 연결 상태가 드러나지 않게)
  if (c.site.adminHash !== null) return redirect('/');
  await c.env.DB.batch(SCHEMA.map((sql) => c.env.DB.prepare(sql)));
  await ensureCommentsTable(c.env);
  await c.env.DB.batch(LOGIN_FAILS_SQL.map((s) => c.env.DB.prepare(s)));
  await ensurePostImages(c.env);
  await migrate(c.env, c.site.schemaVersion); // DB 구조 변경 번호 맞추기 (비밀번호를 잊어 다시 설치하는 예전 DB 도 빠진 칸을 채움)

  let installed = (await getSetting(c.env, 'admin_hash')) !== null;
  let justDone = false;
  let err = '';

  if (!installed && c.request.method === 'POST') {
    if (!sameOrigin(c.request)) throw new HttpError(400, '잘못된 요청입니다.');
    const f = await readForm(c);
    const pw = String(f.get('password') ?? '');
    const pw2 = String(f.get('password2') ?? '');
    if (Array.from(pw).length < 8) err = '비밀번호는 8자 이상이어야 합니다.';
    else if (pw !== pw2) err = '비밀번호 확인이 일치하지 않습니다.';
    else {
      // 비밀번호와 로그인 서명 비밀값을 한 묶음(하나의 처리)으로 저장 → 둘 중 하나만 저장되는 일이 없음
      //  - 비밀번호: 동시에 두 번 설치되지 않도록 비어 있을 때만
      //  - 비밀값: 방금 저장한 비밀번호가 내 것일 때만 새로 (동시에 들어온 다른 설치가 바꾸지 못하게).
      //    "비밀번호를 잊었어요"로 다시 설치하면 그 전에 로그인해 둔 기기(비밀번호가 새어 나갔다면 다른 사람의 기기도)의 로그인이 모두 끊김
      const hash = await hashPassword(pw);
      const [r] = await c.env.DB.batch([
        c.env.DB.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO NOTHING').bind('admin_hash', hash),
        c.env.DB.prepare(`INSERT INTO settings (k, v) SELECT 'secret', ? WHERE (SELECT v FROM settings WHERE k = 'admin_hash') = ?
          ON CONFLICT(k) DO UPDATE SET v = excluded.v`).bind(randomHex(32), hash),
      ]);
      installed = true;
      justDone = r.meta.changes > 0;
    }
  }

  let r2ok = false;
  try { if (c.env.BUCKET) { await c.env.BUCKET.head('__check__'); r2ok = true; } } catch { r2ok = false; }

  const body = `<div class="form-page auth-page">
  <h1>설치</h1>
  <ul class="checklist">
    <li class="ok">D1 데이터베이스 연결 및 테이블 생성 완료</li>
    <li class="${r2ok ? 'ok' : 'ng'}">R2 이미지 저장소 ${r2ok ? '연결 확인' : '연결 안 됨 — BUCKET 바인딩을 확인하세요'}</li>
    <li class="ok">이미지 1장 최대 ${c.cfg.maxUploadMb}MB · 썸네일 ${THUMB_WIDTH}px (브라우저에서 생성)</li>
  </ul>
  ${installed
    ? `<p class="notice">${justDone ? '관리자 비밀번호가 설정되었습니다.' : '이미 설치되어 있습니다. (비밀번호를 바꾸려면 README의 “비밀번호를 잊었어요”를 보세요)'}</p>
    <p><a class="btn primary" href="/login">로그인하러 가기</a></p>`
    : `${err ? `<p class="error">${h(err)}</p>` : ''}
    <form method="post" action="/install" class="stack">
      <label>관리자 비밀번호 (8자 이상)
        <input type="password" name="password" required minlength="8" autocomplete="new-password">
      </label>
      <label>비밀번호 확인
        <input type="password" name="password2" required minlength="8" autocomplete="new-password">
      </label>
      <button class="btn primary" type="submit">설치 완료</button>
    </form>`}
</div>`;
  return page(c, { title: '설치', noIndex: true, mainClass: 'container' }, body);
}
