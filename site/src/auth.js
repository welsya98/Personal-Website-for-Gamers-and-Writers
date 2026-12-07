// 관리자 로그인·로그아웃·비밀번호 변경·모든 기기 로그아웃
import {
  h, setSetting, upsertStmt, ipSaltOf, randomHex, hashPassword, verifyPassword, makeSessionCookie, clearSessionCookie, csrfOk, sameOrigin, ipHash,
  makeTrustCookie, isTrustedDevice, sessionSecret, tooOften,
} from './lib.js';
import { HttpError, page, redirect, isSecure, safeNext, requireAdmin, requireCsrf, readForm } from './http.js';

// ---------- 로그인 / 로그아웃 ----------
export async function login(c) {
  const hash = c.site.adminHash;
  if (hash === null) return redirect('/install');

  const getNext = c.url.searchParams.get('next');
  if (c.session.admin) return redirect(safeNext(getNext));

  let err = '';
  let next = safeNext(getNext);
  if (c.request.method === 'POST') {
    const f = await readForm(c);
    next = safeNext(f.get('next'));
    if (!sameOrigin(c.request)) throw new HttpError(400, '잘못된 요청입니다.');
    // 같은 곳에서 1분에 20번 넘게 보내면 DB 에 닿기 전에 거절 (잠긴 뒤에도 계속 보내 D1 쓰기 한도를 쓰지 못하게)
    if (tooOften('login', c.request, 20)) throw new HttpError(429, '로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요.');
    // 로그인 시도 제한: 같은 사람(IP)이 10분 안에 5번 틀리면 그 사람만 10분 잠금 (다른 사람이 몇 번 틀려도 관리자 본인은 잠기지 않음)
    // 다만 사이트 전체에서 10분에 100번 넘게 틀리면(여러 IP로 나눠 맞혀 보는 공격) 잠시 모두 잠금 (LOGIN_GLOBAL_MAX).
    // 전에 이 브라우저로 로그인에 성공한 적이 있으면(믿는 기기 표시) 전체 잠금은 건너뜀 → 공격자가 관리자를 계속 묶어 두지 못하게
    const trusted = await isTrustedDevice(c.request, sessionSecret(c.site));
    const r = await checkAdminPassword(c, f.get('password'), await ipHash(c.request, await ipSaltOf(c), 'login'), trusted);
    if (r.ok) return withTrust(c, redirect(next, { 'Set-Cookie': await makeSessionCookie(c.env, isSecure(c.request)) }));
    err = r.wasLocked ? '로그인 시도가 너무 많습니다. 10분 후 다시 시도하세요.'
      : r.left <= 0 ? '비밀번호를 5번 틀렸습니다. 10분 후 다시 시도하세요.'
      : `비밀번호가 올바르지 않습니다. (${r.left}번 더 틀리면 10분간 잠깁니다)`;
  }

  return page(c, { title: '로그인', noIndex: true, mainClass: 'container' }, `<div class="form-page auth-page">
  <h1>관리자 로그인</h1>
  ${err ? `<p class="error">${h(err)}</p>` : ''}
  <form method="post" action="/login" class="stack">
    <input type="hidden" name="next" value="${h(next)}">
    <label>비밀번호
      <input type="password" name="password" required autofocus autocomplete="current-password">
    </label>
    <button class="btn primary" type="submit">로그인</button>
  </form>
</div>`);
}

const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_SEC = 600;
// 사이트 전체 한도: 여러 IP(주소를 많이 가진 공격자)로 나눠 맞혀 보는 것을 막음. 모든 곳의 로그인 실패가 10분에 이만큼 넘으면 잠시 모두 잠금
// (전에 로그인에 성공한 브라우저(믿는 기기)는 이 잠금을 건너뜀. 처음 쓰는 브라우저라면 관리자도 10분 기다려야 함)
const LOGIN_GLOBAL_MAX = 100;
// 비밀번호 변경의 시도 횟수를 세는 칸 이름: IP 와 상관없이 이 이름 하나로 셈
// (로그인된 기기를 잠깐 손에 넣은 사람이 IP 를 바꿔 가며 현재 비밀번호를 맞혀 보지 못하게)
const PW_CHANGE_BUCKET = 'pwchange';

/**
 * 관리자 비밀번호 확인 + 시도 제한 (로그인·비밀번호 변경 공통).
 * bucket(시도 횟수를 세는 칸)에서 10분 안에 5번 틀리면 10분 동안 맞혀 보지 못함. 틀리면 1초 쉼(무작위 대입을 느리게)
 * 순서: ⓪ 읽기만 해서 이미 잠겼거나 한도에 닿았으면 쓰지 않고 거절, ① 이번 시도를 먼저 기록하고 ② 그 기록까지 포함해 세고 ③ 5번 안쪽일 때만 비밀번호를 확인 (맞으면 기록 지움).
 *   → 같은 곳에서 수십 개를 동시에 보내도 각 요청이 앞선 요청의 기록을 보게 되어(D1 은 쓰기를 차례로 처리), 5번까지만 확인함.
 *     (먼저 세고 나중에 기록하면, 동시에 들어온 요청이 모두 "아직 0번"을 읽고 통과해 버림)
 *   5번째로 틀리면 잠금 표시('lock:' + bucket)를 남김 → 5번째로 틀린 때부터 10분 동안 잠김 (안내 문구 그대로.
 *   틀린 기록만 세면 첫 번째로 틀린 때부터 10분이 되어, 9분에 걸쳐 5번 틀리면 1분 만에 풀려 버림)
 *   이미 잠겨 있으면 이번 기록은 지움 → 잠긴 동안 계속 시도해도 잠금이 늘어나지 않음
 * → { ok } / { ok: false, wasLocked(이미 잠겨 있었음), left(남은 기회) }
 */
async function checkAdminPassword(c, password, bucket, trusted = false) {
  const db = c.env.DB;
  const now = Math.floor(Date.now() / 1000);
  const since = now - LOGIN_LOCK_SEC;
  const lockKey = 'lock:' + bucket;
  // 먼저 읽기만 해서 이미 잠겼거나 한도에 닿았으면 아무것도 쓰지 않고 거절
  // (잠긴 뒤에도 계속 보내는 요청이 매번 기록을 쓰고 지워 D1 의 하루 쓰기 한도를 바닥내지 못하게. 그러면 관리자도 글을 저장하지 못함)
  const [preCount, preAll, preLock] = await db.batch([
    db.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash = ? AND t >= ?').bind(bucket, since),
    db.prepare("SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash != ? AND ip_hash NOT LIKE 'lock:%' AND t >= ?").bind(PW_CHANGE_BUCKET, since),
    db.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash = ? AND t >= ?').bind(lockKey, since),
  ]);
  if (preLock.results[0].n > 0 || preCount.results[0].n >= LOGIN_MAX_FAILS
    || (bucket !== PW_CHANGE_BUCKET && !trusted && preAll.results[0].n >= LOGIN_GLOBAL_MAX)) return { ok: false, wasLocked: true, left: 0 };
  const [mine, , counted, all, lock] = await db.batch([
    db.prepare('INSERT INTO login_fails (ip_hash, t) VALUES (?, ?) RETURNING rowid AS id').bind(bucket, now),
    db.prepare('DELETE FROM login_fails WHERE t < ?').bind(since - 3600), // 오래된 기록 정리
    db.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash = ? AND t >= ?').bind(bucket, since),
    db.prepare("SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash != ? AND ip_hash NOT LIKE 'lock:%' AND t >= ?").bind(PW_CHANGE_BUCKET, since), // 사이트 전체 (로그인만)
    db.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash = ? AND t >= ?').bind(lockKey, since),
  ]);
  const n = counted.results[0].n; // 이번 시도 포함
  const global = bucket !== PW_CHANGE_BUCKET && !trusted && all.results[0].n > LOGIN_GLOBAL_MAX;
  if (lock.results[0].n > 0 || n > LOGIN_MAX_FAILS || global) {
    await db.prepare('DELETE FROM login_fails WHERE rowid = ?').bind(mine.results[0].id).run();
    return { ok: false, wasLocked: true, left: 0 };
  }
  if (await verifyPassword(String(password ?? ''), c.site.adminHash)) {
    await db.prepare('DELETE FROM login_fails WHERE ip_hash = ?').bind(bucket).run();
    return { ok: true };
  }
  if (n >= LOGIN_MAX_FAILS) await db.prepare('INSERT INTO login_fails (ip_hash, t) VALUES (?, ?)').bind(lockKey, now).run(); // 지금부터 10분 잠금
  await new Promise((r) => setTimeout(r, 1000));
  return { ok: false, wasLocked: false, left: LOGIN_MAX_FAILS - n };
}

export const LOGIN_FAILS_SQL = [
  'CREATE TABLE IF NOT EXISTS login_fails (ip_hash TEXT NOT NULL, t INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_login_fails ON login_fails (ip_hash, t)',
];

// 비밀번호 변경 실패 안내 (주소의 ?pwerr= 값 → 문구. 목록에 없는 값은 무시)
const PW_ERRORS = {
  wrong: '현재 비밀번호가 올바르지 않습니다.',
  locked: '비밀번호를 여러 번 틀렸습니다. 10분 후 다시 시도하세요.',
  short: '새 비밀번호는 8자 이상이어야 합니다.',
  mismatch: '새 비밀번호 확인이 일치하지 않습니다.',
};
// 객체에 원래 있는 이름(constructor·toString 등)이 ?pwerr= 로 들어와도 엉뚱한 글이 나오지 않게, 목록에 직접 적은 것만 씀
export const pwError = (k) => (k && Object.hasOwn(PW_ERRORS, k) ? PW_ERRORS[k] : '');

/**
 * 비밀번호 변경: 현재 비밀번호를 확인한 뒤 새 비밀번호로 바꿈.
 * 현재 비밀번호 확인은 로그인과 같은 시도 제한(checkAdminPassword)을 쓰되 IP 가 아닌 하나의 이름(PW_CHANGE_BUCKET)으로 셈
 * — 로그인된 기기를 잠깐 빌린 사람이 비밀번호를 맞혀 보지 못하게.
 * 바꾼 뒤에는 로그인 서명 비밀값(secret)도 새로 바꿔 다른 기기의 로그인을 모두 끊고, 이 기기만 새 쿠키로 유지.
 */
export async function changePassword(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/settings#manage');
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  const back = (err) => redirect(`/settings?pwerr=${err}#manage`);
  const pw = String(f.get('password') ?? '');
  if (Array.from(pw).length < 8) return back('short');
  if (pw !== String(f.get('password2') ?? '')) return back('mismatch');

  const r = await checkAdminPassword(c, f.get('current'), PW_CHANGE_BUCKET);
  if (!r.ok) return back(r.left <= 0 ? 'locked' : 'wrong');
  // 새 비밀번호와 새 로그인 비밀값을 한 묶음으로 (비밀번호만 바뀌고 다른 기기 로그인이 남는 일이 없게)
  await c.env.DB.batch([upsertStmt(c.env, 'admin_hash', await hashPassword(pw)), upsertStmt(c.env, 'secret', randomHex(32))]);
  return withTrust(c, redirect('/settings?pwchanged=1#manage', { 'Set-Cookie': await makeSessionCookie(c.env, isSecure(c.request)) }));
}

/** 비밀값을 바꾼 뒤에도 로그인을 유지하는 이 브라우저에는 믿는 기기 표시도 새 비밀값으로 다시 줌 (옛 표시는 무효가 되므로) */
async function withTrust(c, res) {
  res.headers.append('Set-Cookie', await makeTrustCookie(c.env, isSecure(c.request)));
  return res;
}

/**
 * 모든 기기에서 로그아웃: 로그인 쿠키 서명에 쓰는 비밀값(secret)을 새로 바꿔
 * 지금까지 발급된 로그인을 전부 무효로 만듦. 버튼을 누른 이 기기만 새 쿠키로 계속 로그인 유지.
 */
export async function logoutAllDevices(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/settings');
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  await setSetting(c.env, 'secret', randomHex(32));
  const keepThis = f.get('keep_this') === '1';
  if (!keepThis) return loggedOut(c);
  return withTrust(c, redirect('/settings?loggedout=1#manage', { 'Set-Cookie': await makeSessionCookie(c.env, isSecure(c.request)) }));
}

/**
 * 이 브라우저에서만 로그아웃 (톱니바퀴를 누르면 펼쳐지는 문 아이콘). 끝나면 첫 페이지로
 * 문 아이콘(버튼)으로 보낸 POST + 보안 토큰일 때만 → 링크를 미리 열어 보는 확장 프로그램 등이 주소만 열어서는 로그아웃되지 않음
 */
export async function logout(c) {
  if (c.request.method !== 'POST') return redirect('/');
  // 다른 사이트가 보낸 요청은 무시 (그런 요청에는 로그인 쿠키가 실려 오지 않아 아래 검사를 건너뛰고 쿠키만 지워질 수 있으므로)
  if (!sameOrigin(c.request)) return redirect('/');
  // 이미 로그인이 끊긴 상태(다른 기기에서 모두 로그아웃·기간 지남 등)여도 이 브라우저 정리는 함.
  // 단 보안 토큰으로 확인할 수 없으므로, 이 사이트의 화면에서 보냈다는 표시가 분명할 때만 (Origin 을 빼고 보내는 아주 오래된 브라우저 등은 정리하지 않음)
  if (!c.session.admin) {
    const site = c.request.headers.get('Sec-Fetch-Site');
    return (site ? site === 'same-origin' : !!c.request.headers.get('Origin')) ? loggedOut(c) : redirect('/');
  }
  const f = await readForm(c).catch(() => null); // (다른 양식과 같이 readForm 으로 읽음. 양식이 아니면 아래 안내)
  // 보안 토큰이 맞지 않음 = 다른 탭에서 비밀번호를 바꾸는 등으로 이 화면이 오래된 것 → 조용히 넘기지 않고 알려 줌
  if (!f || !(await csrfOk(c.session, f.get('csrf')))) throw new HttpError(400, '화면이 오래되어 로그아웃하지 못했습니다. 새로고침한 뒤 다시 눌러 주세요.');
  return loggedOut(c);
}

/**
 * 로그아웃을 마친 응답: 로그인 쿠키를 지우고, "방금 이 브라우저에서 로그아웃함" 표시 쿠키(site_bye, 2분)를 줌
 * → 다음 화면에서 site.js 가 이 표시를 보고 이 브라우저의 글 임시 저장본 등을 지우고 다른 탭에도 알림.
 * 쿠키는 이 서버의 응답으로만 생기므로, 주소(링크)만으로는 정리가 일어나지 않음. 로그아웃이 실패하면(오류 화면) 표시도 없음
 */
function loggedOut(c) {
  const res = redirect('/', { 'Set-Cookie': clearSessionCookie(isSecure(c.request)) });
  res.headers.append('Set-Cookie', `site_bye=1; Path=/; Max-Age=120; SameSite=Lax${isSecure(c.request) ? '; Secure' : ''}`);
  // 이 사이트가 브라우저에 남긴 저장 공간(글 임시 저장본·되살리기용 입력·소설 읽던 곳)을 브라우저가 바로 비움
  // → 로그아웃하고 다음 화면이 뜨기 전에 창을 닫아도 공용 PC 에 남지 않음 (지원하지 않는 브라우저는 위 site_bye 로 다음 화면에서 지움)
  res.headers.set('Clear-Site-Data', '"storage"');
  return res;
}
