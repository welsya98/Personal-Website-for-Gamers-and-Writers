// 설치 (최초 1회): 테이블 만들기 + 관리자 비밀번호 정하기
import { THUMB_WIDTH } from './config.js';
import { migrate } from './migrate.js';
import { h, getSetting, randomHex } from './lib.js';
import { hashPassword, sameOrigin, tooOften } from './security.js';
import { HttpError, page, redirect, readForm } from './http.js';
import { LOGIN_FAILS_SQL } from './auth.js';
import { ensureCommentsTable } from './comments.js';
import { ensurePostImages } from './images.js';

// 새 설치용 테이블 (기존 사이트의 구조 변경은 migrate.js)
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
  // submit_tok 색인은 migrate.js 가 만듦 (예전 DB 엔 이 칸이 없음)
  'CREATE INDEX IF NOT EXISTS idx_created ON posts (created_at)',
  'CREATE INDEX IF NOT EXISTS idx_cat_created ON posts (category, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_game ON posts (game_title)',
  'CREATE INDEX IF NOT EXISTS idx_series ON posts (category, series, episode)',
  `CREATE TABLE IF NOT EXISTS series_info (
    category TEXT NOT NULL, name TEXT NOT NULL,
    synopsis TEXT NOT NULL DEFAULT '', cover TEXT, status TEXT NOT NULL DEFAULT '연재중',
    PRIMARY KEY (category, name)
  )`,
  'CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)',
];

const KEY_WRONG = '설치 열쇠가 맞지 않습니다. 설치 도우미가 마지막에 보여 준 주소로 다시 접속하거나, README의 「비밀번호를 잊었어요」를 참고해 주세요.';

// 설치 열쇠: 설치 도우미가 D1 에 적어 두고 /install#열쇠 로 넘겨줌 → 주소만 아는 사람은 관리자 비밀번호를 정하지 못함
// (같은 주소의 브라우저 저장 공간에도 맡겨 둠 → 새로고침·창 닫기 뒤에도 입력란을 채움. 설치를 마치면 지움)
// (열쇠 형식(32자 16진수)이 아닌 # 값은 저장·입력하지 않음: 남이 보낸 링크로 맡겨 둔 열쇠가 덮어써지지 않게)
export async function install(c) {
  // 설치 후엔 설치 화면을 숨김 (내부 연결 상태가 드러나지 않게)
  if (c.site.adminHash !== null) return redirect('/');
  await c.env.DB.batch(SCHEMA.map((sql) => c.env.DB.prepare(sql)));
  await ensureCommentsTable(c.env);
  await c.env.DB.batch(LOGIN_FAILS_SQL.map((s) => c.env.DB.prepare(s)));
  await ensurePostImages(c.env);
  await migrate(c.env, c.site.schemaVersion);

  let installed = (await getSetting(c.env, 'admin_hash')) !== null;
  let justDone = false;
  let err = '';
  let key = '';

  if (!installed && c.request.method === 'POST') {
    if (!sameOrigin(c.request)) throw new HttpError(400, '잘못된 요청입니다.');
    const f = await readForm(c);
    const pw = String(f.get('password') ?? '');
    const pw2 = String(f.get('password2') ?? '');
    key = String(f.get('key') ?? '').trim();
    if (!key) err = KEY_WRONG;
    else if (Array.from(pw).length < 8) err = '비밀번호는 8자 이상이어야 합니다.';
    else if (pw !== pw2) err = '비밀번호가 일치하지 않습니다.';
    else if (tooOften('install', c.request, 10)) throw new HttpError(429, '시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.');
    else {
      // 한 batch(한 트랜잭션): 비밀번호는 비어 있고 설치 열쇠가 맞을 때만, 비밀값·열쇠 지우기는 그 비밀번호가 내 것일 때만 (동시 설치 대비)
      const hash = await hashPassword(pw);
      const mine = "(SELECT v FROM settings WHERE k = 'admin_hash') = ?";
      const [r] = await c.env.DB.batch([
        c.env.DB.prepare(`INSERT INTO settings (k, v) SELECT 'admin_hash', ? WHERE (SELECT v FROM settings WHERE k = 'install_key') = ?
          ON CONFLICT(k) DO NOTHING`).bind(hash, key),
        c.env.DB.prepare(`INSERT INTO settings (k, v) SELECT 'secret', ? WHERE ${mine}
          ON CONFLICT(k) DO UPDATE SET v = excluded.v`).bind(randomHex(32), hash),
        c.env.DB.prepare(`DELETE FROM settings WHERE k = 'install_key' AND ${mine}`).bind(hash),
      ]);
      justDone = r.meta.changes > 0;
      installed = justDone || (await getSetting(c.env, 'admin_hash')) !== null;
      if (!installed) err = KEY_WRONG;
    }
  }

  let r2ok = false;
  try { if (c.env.BUCKET) { await c.env.BUCKET.head('__check__'); r2ok = true; } } catch { r2ok = false; }

  const body = `<div class="form-page auth-page">
  <h1>설치</h1>
  <ul class="checklist">
    <li class="ok">D1 데이터베이스 연결 및 테이블 생성 완료</li>
    <li class="${r2ok ? 'ok' : 'ng'}">R2 이미지 저장소 ${r2ok ? '연결 확인' : '연결 안 됨 — BUCKET 바인딩을 확인하세요.'}</li>
    <li class="ok">이미지 1장 최대 ${c.cfg.maxUploadMb}MB · 썸네일 ${THUMB_WIDTH}px (브라우저에서 생성)</li>
  </ul>
  ${installed
    ? `<p class="notice">${justDone ? '관리자 비밀번호를 설정했습니다.' : '이미 설치된 사이트입니다. 비밀번호를 잊었다면 README의 「비밀번호를 잊었어요」를 참고해 주세요.'}</p>
    <p><a class="btn primary" href="/login">로그인하러 가기</a></p>
    <script nonce="${h(c.nonce)}">try{localStorage.removeItem('install-key');}catch(e){}</script>`
    : `${err ? `<p class="error">${h(err)}</p>` : ''}
    <form method="post" action="/install" class="stack">
      <label>설치 열쇠
        <input type="text" name="key" required autocomplete="off" spellcheck="false" value="${h(key)}">
        <small>설치 도우미에서 넘어왔다면 이미 채워져 있습니다.</small>
      </label>
      <label>관리자 비밀번호 (8자 이상)
        <input type="password" name="password" required minlength="8" autocomplete="new-password">
      </label>
      <label>비밀번호 확인
        <input type="password" name="password2" required minlength="8" autocomplete="new-password">
      </label>
      <button class="btn primary" type="submit">설치 완료</button>
    </form>
    <script nonce="${h(c.nonce)}">(function(){var ok=function(x){return /^[0-9a-f]{32}$/.test(x||'');},h=location.hash.slice(1),k=ok(h)?h:'',i=document.querySelector('input[name=key]');try{if(k)localStorage.setItem('install-key',k);else k=localStorage.getItem('install-key');}catch(e){}if(ok(k)&&i&&!i.value)i.value=k;if(location.hash)history.replaceState(null,'',location.pathname);})();</script>`}
</div>`;
  const res = page(c, { title: '설치', noIndex: true, noNewPosts: true, mainClass: 'container' }, body);
  res.headers.set('Cache-Control', 'no-store'); // 다시 그린 화면은 입력란에 설치 열쇠를 담음 → 브라우저 캐시에 남기지 않음
  return res;
}
