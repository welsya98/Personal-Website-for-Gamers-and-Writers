// 관리자 로그인·로그아웃·비밀번호 변경·모든 기기 로그아웃
import { h, setSetting, upsertStmt, randomHex } from './lib.js';
import {
  ipSaltOf, hashPassword, verifyPassword, makeSessionCookie, clearSessionCookie, csrfOk, sameOrigin, ipHash,
  makeTrustCookie, isTrustedDevice, sessionSecret, tooOften,
} from './security.js';
import {
  HttpError, page, redirect, isSecure, safeNext, requireAdmin, requireCsrf, readForm,
} from './http.js';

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
    // DB 에 닿기 전에 거름 (잠긴 뒤 계속 보내 D1 쓰기 한도를 쓰지 못하게)
    if (tooOften('login', c.request, 20)) throw new HttpError(429, '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.');
    // 믿는 기기는 사이트 전체 잠금을 건너뜀 (공격자가 관리자를 묶어 두지 못하게. IP 별 5번 제한은 그대로)
    const trusted = await isTrustedDevice(c.request, sessionSecret(c.site));
    const r = await checkAdminPassword(
      c, f.get('password'), await ipHash(c.request, await ipSaltOf(c), 'login'), trusted,
    );
    if (r.ok) return withTrust(c, redirect(next, {
      'Set-Cookie': await makeSessionCookie(c.env, isSecure(c.request)),
    }));
    err = r.wasLocked ? '로그인 시도가 너무 많습니다. 10분 뒤 다시 시도해 주세요.'
      : r.left <= 0 ? '비밀번호를 5번 틀렸습니다. 10분 뒤 다시 시도해 주세요.'
      : `틀린 비밀번호입니다. 로그인 실패 ${r.left}번 시 10분 동안 로그인할 수 없습니다.`;
  }

  return page(c, { title: '로그인', noIndex: true, noNewPosts: true, mainClass: 'container' }, `<div class="form-page auth-page">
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
const LOGIN_GLOBAL_MAX = 100; // 사이트 전체 10분 실패 한도 (여러 IP 로 나눠 맞혀 보기 대비)
// 비밀번호 변경은 IP 와 상관없이 한 칸으로 셈 (IP 를 바꿔 가며 맞혀 보지 못하게)
const PW_CHANGE_BUCKET = 'pwchange';

// 관리자 비밀번호 확인 + 시도 제한 (로그인·비밀번호 변경 공통)
// 순서 중요: 먼저 기록하고 그 기록까지 세야 동시 요청이 모두 "아직 0번"을 보고 통과하지 못함
// 5번째 실패 때 'lock:' 표시를 남김 → 그때부터 10분 잠금 (첫 실패 기준이 아니게)
async function checkAdminPassword(c, password, bucket, trusted = false) {
  const db = c.env.DB;
  const now = Math.floor(Date.now() / 1000);
  const since = now - LOGIN_LOCK_SEC;
  const lockKey = 'lock:' + bucket;
  // 먼저 읽기만 해서 이미 잠겼으면 쓰지 않고 거절 (D1 하루 쓰기 한도를 지키려고)
  const counts = () => [
    db.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash = ? AND t >= ?').bind(bucket, since),
    db.prepare("SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash != ? AND ip_hash NOT LIKE 'lock:%' AND t >= ?")
      .bind(PW_CHANGE_BUCKET, since),
    db.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash = ? AND t >= ?').bind(lockKey, since),
  ];
  const [preCount, preAll, preLock] = await db.batch(counts());
  if (preLock.results[0].n > 0 || preCount.results[0].n >= LOGIN_MAX_FAILS
    || (bucket !== PW_CHANGE_BUCKET && !trusted && preAll.results[0].n >= LOGIN_GLOBAL_MAX))
    return { ok: false, wasLocked: true, left: 0 };
  const [mine, , counted, all, lock] = await db.batch([
    db.prepare('INSERT INTO login_fails (ip_hash, t) VALUES (?, ?) RETURNING rowid AS id').bind(bucket, now),
    db.prepare('DELETE FROM login_fails WHERE t < ?').bind(since - 3600),
    ...counts(),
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
  if (n >= LOGIN_MAX_FAILS)
    await db.prepare('INSERT INTO login_fails (ip_hash, t) VALUES (?, ?)').bind(lockKey, now).run();
  await new Promise((r) => setTimeout(r, 1000));
  return { ok: false, wasLocked: false, left: LOGIN_MAX_FAILS - n };
}

export const LOGIN_FAILS_SQL = [
  'CREATE TABLE IF NOT EXISTS login_fails (ip_hash TEXT NOT NULL, t INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_login_fails ON login_fails (ip_hash, t)',
];

const PW_ERRORS = {
  wrong: '현재 비밀번호가 올바르지 않습니다.',
  locked: '비밀번호를 여러 번 틀렸습니다. 10분 뒤 다시 시도해 주세요.',
  short: '새 비밀번호는 8자 이상이어야 합니다.',
  mismatch: '새 비밀번호가 일치하지 않습니다.',
};
// hasOwn: ?pwerr=constructor 같은 값 막기
export const pwError = (k) => (k && Object.hasOwn(PW_ERRORS, k) ? PW_ERRORS[k] : '');

// 비밀번호 변경: secret 도 바꿔 다른 기기 로그인을 끊고 이 기기만 유지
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
  // 한 batch 로: 비밀번호만 바뀌고 다른 기기 로그인이 남는 일이 없게
  await c.env.DB.batch([
    upsertStmt(c.env, 'admin_hash', await hashPassword(pw)),
    upsertStmt(c.env, 'secret', randomHex(32)),
  ]);
  return withTrust(c, redirect('/settings?pwchanged=1#manage', {
    'Set-Cookie': await makeSessionCookie(c.env, isSecure(c.request)),
  }));
}

// 믿는 기기 표시를 새 secret 으로 다시 줌
async function withTrust(c, res) {
  res.headers.append('Set-Cookie', await makeTrustCookie(c.env, isSecure(c.request)));
  return res;
}

// 모든 기기에서 로그아웃: secret 을 바꿔 발급된 로그인을 모두 무효로
export async function logoutAllDevices(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/settings');
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  await setSetting(c.env, 'secret', randomHex(32));
  const keepThis = f.get('keep_this') === '1';
  if (!keepThis) return loggedOut(c);
  return withTrust(c, redirect('/settings?loggedout=1#manage', {
    'Set-Cookie': await makeSessionCookie(c.env, isSecure(c.request)),
  }));
}

// 이 브라우저에서만 로그아웃: POST + 보안 토큰일 때만 (링크 미리 열기로 로그아웃되지 않게)
export async function logout(c) {
  if (c.request.method !== 'POST') return redirect('/');
  // 다른 사이트 요청은 무시 (쿠키 없이 와서 아래 검사를 건너뛰고 쿠키만 지워질 수 있음)
  if (!sameOrigin(c.request)) return redirect('/');
  // 로그인이 이미 끊겼어도 정리는 함. 토큰이 없으니 같은 사이트 표시가 분명할 때만
  if (!c.session.admin) {
    const site = c.request.headers.get('Sec-Fetch-Site');
    return (site ? site === 'same-origin' : !!c.request.headers.get('Origin')) ? loggedOut(c) : redirect('/');
  }
  const f = await readForm(c).catch(() => null);
  if (!f || !(await csrfOk(c.session, f.get('csrf')))) throw new HttpError(
    400, '로그아웃하지 못했습니다. 새로고침한 뒤 재시도해 주세요.',
  );
  return loggedOut(c);
}

// 로그아웃 응답: site_bye 표시를 보고 site.js 가 임시 저장본 등을 지움
function loggedOut(c) {
  const res = redirect('/', { 'Set-Cookie': clearSessionCookie(isSecure(c.request)) });
  res.headers.append('Set-Cookie', `site_bye=1; Path=/; Max-Age=120; SameSite=Lax${isSecure(c.request) ? '; Secure' : ''}`);
  // 공용 PC 대비: 다음 화면 전에 창을 닫아도 브라우저 저장 공간을 비움
  res.headers.set('Clear-Site-Data', '"storage"');
  return res;
}
