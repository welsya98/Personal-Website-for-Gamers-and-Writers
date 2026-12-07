// 원버튼 업데이트: 관리자 페이지에서 GitHub 의 새 릴리스를 받아 이 사이트(Cloudflare Worker)에 스스로 다시 배포
//
// 순서 (관리자 브라우저가 아래 요청을 차례로 보냄 — 무료 요금제의 "요청 하나당 CPU 10ms" 안에 들도록 작게 쪼갬)
//   1. check   : 최신 릴리스의 update.json 과 서명(.sig)을 받아 확인 → 새 버전이 있는지 알려 줌
//   2. start   : 다시 확인한 뒤 Cloudflare 에 "정적 파일 올리기" 세션을 열고, 올릴 파일을 작은 묶음으로 나눔
//   3. upload  : 묶음 하나씩 — GitHub 에서 파일을 받아 지문(SHA-256)이 update.json 과 같은지 확인한 뒤 Cloudflare 에 올림
//   4. deploy  : 서버 코드(worker.js)도 지문을 확인한 뒤, 올린 정적 파일과 함께 배포 (DB·사진 연결과 비밀값은 그대로 유지)
//   rollback   : 가장 최근 업데이트 직전의 버전으로 되돌림 (업데이트할 때 적어 둔 버전 번호로)
// 배포(4) 전까지는 실제 사이트에 아무 영향이 없음 → 중간에 실패해도 사이트는 예전 버전 그대로
//
// 필요한 설정 (사이트 주인이 Cloudflare 에서 한 번)
//   CF_API_TOKEN  (비밀값) : "Workers Scripts: Edit" 권한만 준 API 토큰
//   CF_ACCOUNT_ID (변수)   : Cloudflare 계정 ID
//   CF_WORKER_NAME(변수, 선택) : 이 사이트의 Worker 이름. 비우면 *.workers.dev 주소에서 알아냄
import { h, getSetting, setSetting, upsertStmt, csrfOk, json } from './lib.js';
import { VERSION, RELEASE_REPO, RELEASE_PUBLIC_KEY } from './version.js';
import { verifySignature, sha256Hex, compareVersions, checkManifest, notesToHtml, NOTES_MAX } from './release.js';
import { updateClient } from './update-client.js';
import { recordError } from './errors.js';
import { page } from './http.js';

const JOB_KEY = 'update_job';
const HISTORY_KEY = 'update_history';
const NOTICE_KEY = 'update_notice';               // 새 버전 알림: 마지막으로 물어본 때와 그때의 최신 버전
const DISMISS_KEY = 'update_notice_dismissed';    // 새 버전 알림: 관리자가 닫은 버전 (그 버전은 다시 띄우지 않음)
const NOTICE_EVERY = 12 * 3600e3;                 // GitHub 에 물어보는 간격 (12시간)
const ROLLBACK_KEY = 'update_rollback';  // 되돌리는 중 표시 { to: 되돌아갈 버전, at } (noteVersionChange 가 "직접 배포"로 착각하지 않게)
const MANIFEST_KEY = 'update_manifest'; // "확인" 단계에서 서명까지 확인한 새 버전 정보 (설치 시작 때 다시 받지 않으려고)
// 묶음 하나의 최대 크기 (이보다 큰 파일은 혼자 한 묶음)와 파일 수.
// 실제 Cloudflare 에서 재 보니 요청 하나의 CPU 시간은 올리는 바이트 수와 파일 수(받기 요청 수)에 비례 → 무료 요금제 10ms 안팎이 되게 작게
const CHUNK_BYTES = 96 * 1024;
const CHUNK_FILES = 8;
// 배포할 때 그대로 두는 연결: 일반 변수·비밀값(CF_API_TOKEN 등)·D1(글)·R2(사진)
const KEEP_BINDINGS = ['plain_text', 'secret_text', 'd1', 'r2_bucket'];

// 업데이트 설정 안내 (README.md 의 자주 묻는 질문 "업데이트 설정에 ✕ 표시가 있어요")
const GUIDE_URL = `https://github.com/${RELEASE_REPO}#업데이트-설정에--표시가-있어요`;

class UpdateError extends Error {}
/** 잠깐의 문제(GitHub·Cloudflare 혼잡·연결 끊김): 브라우저가 조금 뒤 같은 요청을 다시 보냄 */
class RetryError extends UpdateError {}

// 복사·붙여넣기 때 딸려 오는 공백과 눈에 안 보이는 글자(폭 0 공백 등)
const INVISIBLE = /[\s\u00ad\u180e\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g;
const LOCAL = /^(localhost|127\.0\.0\.1)$/;

/**
 * 이 사이트의 업데이트 설정 (환경 변수에서).
 * 서명 확인 열쇠·GitHub·Cloudflare 주소를 바꾸는 값(RELEASE_PUBLIC_KEY, UPDATE_*)은 자동 시험용이라 내 PC(localhost)에서만 받아들임
 */
export function updateSetup(env, url) {
  const t = LOCAL.test(url.hostname) ? env : {};
  const wdev = /^([a-z0-9-]+)\.[a-z0-9-]+\.workers\.dev$/i.exec(url.hostname);
  const rawAccount = String(env.CF_ACCOUNT_ID || '');
  const s = {
    token: String(env.CF_API_TOKEN || '').replace(INVISIBLE, ''),
    accountId: rawAccount.replace(INVISIBLE, ''),
    script: String(env.CF_WORKER_NAME || (wdev ? wdev[1] : '')).replace(INVISIBLE, ''),
    publicKey: String(t.RELEASE_PUBLIC_KEY || RELEASE_PUBLIC_KEY).trim(),
    github: String(t.UPDATE_GITHUB_BASE || 'https://github.com').replace(/\/$/, ''),
    githubApi: String(t.UPDATE_GITHUB_API || 'https://api.github.com').replace(/\/$/, ''),
    raw: String(t.UPDATE_RAW_BASE || 'https://raw.githubusercontent.com').replace(/\/$/, ''),
    cfApi: String(t.UPDATE_CF_API || 'https://api.cloudflare.com/client/v4').replace(/\/$/, ''),
  };
  s.missing = [];
  if (!s.publicKey) s.missing.push('publicKey');
  if (!s.token) s.missing.push('token');
  // 설정이 틀렸을 때 화면에 보여 줄 이유
  s.why = {};
  if (!/^[0-9a-f]{32}$/i.test(s.accountId)) {
    s.missing.push('accountId');
    const extra = s.accountId.replace(/[0-9a-f]/gi, '');
    s.why.accountId = !rawAccount.trim() ? '값이 비어 있습니다'
      // 하이픈이 든 36자(8-4-4-4-12)는 D1 데이터베이스 ID 를 잘못 넣은 경우가 많음
      : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.accountId)
        ? '데이터베이스 ID(하이픈이 들어간 36자)가 들어 있습니다. 대시보드의 계정 ID(Account ID, 하이픈 없는 32자)를 넣으세요'
      : `형식이 맞지 않습니다: 지금 ${[...s.accountId].length}자${extra ? ', 영문 a~f·숫자가 아닌 글자 포함' : ''} (영문 a~f·숫자 32자여야 함)`;
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/i.test(s.script)) {
    s.missing.push('script');
    s.why.script = s.script ? '영문·숫자·-·_ 로만 된 이름이어야 합니다'
      : '내 도메인으로 접속하면 알아낼 수 없습니다. 대시보드의 변수 CF_WORKER_NAME 에 이 Worker 의 이름을 넣으세요';
  }
  if (!s.token) s.why.token = '비밀값이 없습니다';
  return s;
}

const GH_INIT = { headers: { 'User-Agent': 'site-updater', Accept: 'application/octet-stream' }, redirect: 'follow' };
// 다시 시도하면 될 수 있는 응답: 너무 많은 요청(429)·서버 쪽 오류(5xx). GitHub 는 요청이 몰리면 403 으로 막기도 함
const transient = (status) => status === 429 || status >= 500;

/** GitHub 에서 파일 받기. 잠깐의 문제면 RetryError, 없으면(404) null */
async function ghGet(url, what) {
  let res;
  try { res = await fetch(url, GH_INIT); } catch { throw new RetryError(`GitHub 에 연결하지 못했습니다 (${what}).`); }
  if (res.status === 404) return null;
  if (transient(res.status) || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
    throw new RetryError(`GitHub 가 잠시 요청을 받지 않습니다 (${what}, 응답 ${res.status}).`);
  }
  if (!res.ok) throw new UpdateError(`GitHub 에서 받지 못했습니다 (${what}, 응답 ${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * 최신 릴리스의 update.json 을 받아 서명·형식을 확인 → { m, text, sig }. 릴리스가 없으면 null
 * (두 파일을 따로 받으므로, 그 사이에 새 릴리스가 공개되면 서로 다른 릴리스의 파일이 섞일 수 있음 → 서명이 안 맞으면 한 번 더 받아 봄)
 */
async function latestManifest(s) {
  const base = `${s.github}/${RELEASE_REPO}/releases/latest/download/`;
  for (let attempt = 0; ; attempt++) {
    const [bytes, sig] = await Promise.all([ghGet(base + 'update.json', '새 버전 정보'), ghGet(base + 'update.json.sig', '서명 파일')]);
    if (!bytes) return null;
    if (!sig) throw new UpdateError('최신 릴리스에 서명 파일(update.json.sig)이 없습니다. 제작자가 서명을 올리기 전일 수 있습니다.');
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes); // 서명은 받은 바이트 그대로에 대한 것 → 글자로 바꿨다 되돌려도 같게
    const sigText = new TextDecoder().decode(sig);
    try { return { m: await checkedManifest(s, text, sigText), text, sig: sigText }; } catch (e) {
      if (attempt >= 1 || !(e instanceof UpdateError) || !e.badSignature) throw e;
    }
  }
}

/** 서명을 확인하고 읽은 새 버전 정보 (설치 시작 때 DB 에 적어 둔 것을 쓸 때도 다시 확인함) */
async function checkedManifest(s, text, sigText) {
  if (!(await verifySignature(new TextEncoder().encode(text), sigText, s.publicKey))) {
    const e = new UpdateError('새 버전의 서명이 맞지 않아 설치하지 않습니다. (제작자가 서명한 파일이 아니거나 파일이 바뀌었습니다)');
    e.badSignature = true;
    throw e;
  }
  let m;
  try { m = JSON.parse(text); } catch { throw new UpdateError('새 버전 정보를 읽지 못했습니다.'); }
  const bad = checkManifest(m);
  if (bad) throw new UpdateError('새 버전 정보가 올바르지 않습니다: ' + bad);
  if (m.repo !== RELEASE_REPO) throw new UpdateError('다른 저장소의 릴리스입니다.');
  return m;
}

/**
 * 릴리스 설명 (화면 표시용, 실패해도 업데이트에는 지장 없음)
 *  1. 릴리스에 붙은 notes.md — 공개(또는 수정)할 때 GitHub Actions(.github/workflows/release-notes.yml)가 설명을 파일로 붙여 둠.
 *     update.json 과 같은 일반 다운로드 주소라 GitHub API 요청 한도와 상관없음
 *  2. 없으면(예전 릴리스) GitHub API. 단 로그인 없는 API 는 IP 하나당 한 시간 60번이고, Cloudflare 는 여러 사이트가 같은 IP 를
 *     나눠 써서 자주 막힘 → 그래서 1번을 먼저 씀
 * html: 마크다운을 안전하게 바꾼 것 (release.js 의 notesToHtml)
 * 바꾼 결과가 비면(설명이 비었거나 <br>·빈 줄뿐) null → 화면에 "바뀐 점 보기"를 띄우지 않음
 */
// (설명을 바꾸다 오류가 나도 업데이트 확인은 그대로: "바뀐 점 보기"만 안 뜸)
const notesOf = (body, url) => { try { const html = notesToHtml(body); return html ? { body: body.slice(0, NOTES_MAX), html, url } : null; } catch { return null; } };
async function latestNotes(s) {
  const releaseUrl = `https://github.com/${RELEASE_REPO}/releases/latest`;
  try {
    const file = await ghGet(`${s.github}/${RELEASE_REPO}/releases/latest/download/notes.md`, '바뀐 점');
    if (file) {
      return notesOf(new TextDecoder().decode(file), releaseUrl);
    }
  } catch { /* 아래 API 로 */ }
  try {
    const r = await fetch(`${s.githubApi}/repos/${RELEASE_REPO}/releases/latest`, { headers: { 'User-Agent': 'site-updater', Accept: 'application/vnd.github+json' } });
    if (!r.ok) { console.error(`릴리스 설명을 받지 못함 (GitHub API 응답 ${r.status})`); return null; }
    const j = await r.json();
    return notesOf(String(j.body || ''), String(j.html_url || releaseUrl));
  } catch {
    return null;
  }
}

/** Cloudflare API 호출. 실패하면 이해할 수 있는 말로 */
async function cf(s, path, init = {}, bearer = s.token) {
  let res;
  try {
    res = await fetch(s.cfApi + path, { ...init, headers: { Authorization: `Bearer ${bearer}`, ...(init.headers || {}) } });
  } catch {
    throw new RetryError('Cloudflare 에 연결하지 못했습니다.');
  }
  let j = null;
  try { j = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok || !j || j.success === false) {
    // 파일 올리기는 API 토큰이 아니라 Cloudflare 가 준 임시 열쇠(jwt)로 함 → 이게 거절되면 올리기 시간이 지난 것
    if ((res.status === 401 || res.status === 403) && bearer !== s.token) throw new UpdateError('파일 올리기 시간이 지났습니다. 처음부터 다시 시도하세요.');
    if (res.status === 401 || res.status === 403) throw new UpdateError('Cloudflare API 토큰이 맞지 않거나 권한이 부족합니다. 토큰에 "Workers Scripts: Edit" 권한이 있는지 확인하세요.');
    if (transient(res.status)) throw new RetryError(`Cloudflare 가 잠시 요청을 받지 않습니다 (응답 ${res.status}).`);
    const msg = j && Array.isArray(j.errors) && j.errors[0] ? `${j.errors[0].message} (${j.errors[0].code})` : `응답 ${res.status}`;
    throw new UpdateError('Cloudflare 가 요청을 거절했습니다: ' + msg);
  }
  return j.result;
}

// Cloudflare 가 쓰는 파일 구분값 (32자리 16진수). Cloudflare 는 같은 구분값의 파일을 다시 받지 않고, 처음 올릴 때 붙은 파일 종류를 계속 씀.
// update.json 에 wrangler 와 같은 방식의 구분값(cf)이 있으면 그걸 씀 → `npx wrangler deploy` 로 올린 파일은 다시 올리지 않음.
// (없는 예전 update.json 이면 SHA-256 의 뒤 32자리. 1.0.1 까지 파일 종류 없이 올린 앞 32자리 구분값은 다시 쓰지 않음)
const cfKey = (a) => a.cf || a.sha256.slice(32, 64);

// 기록 중 "진짜 업데이트"(버전이 바뀐 것)만: 되돌리기는 이 기록의 업데이트 전 버전으로 감.
// 되돌리기 기록과, 같은 버전을 다시 설치한 기록(복구)은 건너뜀
const isUpdate = (x) => x.to !== 'rollback' && x.from !== x.to;

// 파일 종류 (wrangler 와 같은 값). 이게 틀리면 브라우저가 CSS·JS 를 쓰지 않음 (보안 헤더 nosniff 때문)
const TYPES = {
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', map: 'application/json', txt: 'text/plain; charset=utf-8', html: 'text/html; charset=utf-8',
  xml: 'text/xml; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/vnd.microsoft.icon',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
};
const contentType = (path) => TYPES[(/\.([a-z0-9]+)$/i.exec(path) || [])[1]?.toLowerCase()] || 'application/octet-stream';

async function loadJob(env) {
  try { return JSON.parse((await getSetting(env, JOB_KEY)) || 'null'); } catch { return null; }
}
const saveJob = (env, job) => setSetting(env, JOB_KEY, job ? JSON.stringify(job) : '');

async function history(env) {
  let v;
  try { v = JSON.parse((await getSetting(env, HISTORY_KEY)) || '[]'); } catch { return []; }
  if (!Array.isArray(v)) return [];
  // 바로 이어진 같은 업데이트 기록(업데이트 전·후 버전과 되돌릴 곳이 같음)은 하나로:
  // 1.2.6 이하의 업데이트 기능은 기록을 조건 없이 남겨서, 새 코드가 먼저 남긴 기록(recordDeploy)과 두 줄이 될 수 있음
  return v.filter((x, i) => !(i > 0 && x && v[i - 1] && x.from === v[i - 1].from && x.to === v[i - 1].to && x.prev === v[i - 1].prev && !x.manual && x.to !== 'rollback'));
}

/**
 * 배포를 마친 업데이트를 기록하고 작업 기록을 지움 — 작업 기록이 jobRaw 그대로 남아 있을 때만(한 묶음 안에서 확인), 즉 한 번만.
 * 업데이트 버튼의 요청(배포 직후)과, 새 코드로 처음 들어온 요청(noteVersionChange) 중 먼저 온 쪽이 남김
 * → 배포는 됐는데 응답을 받기 전에 창을 닫아도 기록·되돌리기가 빠지지 않고, 둘 다 와도 기록이 두 줄 생기지 않음
 */
async function recordDeploy(env, jobRaw, job) {
  const hist = await history(env);
  hist.unshift({ from: job.from, to: job.version, at: Date.now(), prev: job.prev });
  const still = `EXISTS (SELECT 1 FROM settings WHERE k = '${JOB_KEY}' AND v = ?)`;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO settings (k, v) SELECT '${HISTORY_KEY}', ? WHERE ${still} ON CONFLICT(k) DO UPDATE SET v = excluded.v`).bind(JSON.stringify(hist.slice(0, 10)), jobRaw),
    env.DB.prepare(`UPDATE settings SET v = '' WHERE k = '${MANIFEST_KEY}' AND ${still}`).bind(jobRaw),
    env.DB.prepare(`UPDATE settings SET v = '' WHERE k = '${JOB_KEY}' AND v = ?`).bind(jobRaw),
  ]);
}

// ---------- 요청 처리 ----------

/** POST /settings/update/<action> (관리자 + 보안 토큰). 결과는 JSON */
export async function updateApi(c, action) {
  if (!c.session.admin) return json({ error: '로그인이 필요합니다.' }, 403);
  if (action === 'version') return json({ version: VERSION }); // 배포 뒤 새 코드가 돌기 시작했는지 확인용
  if (c.request.method !== 'POST') return json({ error: '잘못된 요청' }, 405);
  if (!(await csrfOk(c.session, c.request.headers.get('X-CSRF-Token')))) return json({ error: '보안 토큰이 만료되었습니다. 페이지를 새로고침하세요.' }, 400);
  let body = {};
  try { body = await c.request.json(); } catch { /* 본문 없음 */ }
  if (!body || typeof body !== 'object' || Array.isArray(body)) body = {}; // (null·숫자 등)
  const s = updateSetup(c.env, c.url);
  try {
    if (action === 'check') return json(await doCheck(c, s));
    if (action === 'dismiss') return json(await doDismiss(c, body));
    if (s.missing.length) return json({ error: '업데이트 설정이 끝나지 않았습니다. 이 화면의 안내를 먼저 따라 주세요.' }, 400);
    if (action === 'start') return json(await doStart(c, s, body));
    if (action === 'upload') return json(await doUpload(c, s, body));
    if (action === 'deploy') return json(await doDeploy(c, s, body));
    if (action === 'rollback') return json(await doRollback(c, s));
    return json({ error: '알 수 없는 요청' }, 404);
  } catch (e) {
    // 잠깐의 문제는 503: 브라우저(update-client.js)가 조금 기다렸다가 같은 요청을 다시 보냄
    if (e instanceof RetryError) return json({ error: e.message + ' 잠시 후 다시 시도하세요.' }, 503);
    if (e instanceof UpdateError) return json({ error: e.message }, 400);
    console.error(e && e.stack || e);
    await recordError(c.env, c.url, e);
    return json({ error: '업데이트 중 오류가 났습니다. 사이트는 예전 버전 그대로입니다. 잠시 후 다시 시도하세요.' }, 500);
  }
}

async function doCheck(c, s) {
  const out = { current: VERSION, missing: s.missing };
  if (!s.publicKey) return out; // 공개 열쇠가 없으면 확인할 수 없음
  await setSetting(c.env, MANIFEST_KEY, ''); // 예전에 확인해 둔 정보는 지움 (이번 확인이 실패하면 설치 시작 때 새로 받아 확인)
  const [got, notes] = await Promise.all([latestManifest(s), latestNotes(s)]);
  const m = got && got.m;
  if (!m) return { ...out, latest: null };
  const newer = compareVersions(m.version, VERSION) > 0;
  // 서명까지 확인한 새 버전 정보를 적어 둠 → 설치 시작 때 다시 받아 확인하지 않음 (요청 하나의 CPU 를 줄임)
  // (받은 그대로의 글자와 서명을 적어 둠 → 설치 시작 때 서명을 다시 확인하므로, DB 의 이 값을 누가 고쳐도 다른 파일이 설치되지 않음)
  if (newer) await setSetting(c.env, MANIFEST_KEY, JSON.stringify({ text: got.text, sig: got.sig }));
  return { ...out, latest: m.version, newer, older: compareVersions(m.version, VERSION) < 0, notes };
}

async function doStart(c, s, body = {}) {
  let m = null;
  try {
    const saved = JSON.parse((await getSetting(c.env, MANIFEST_KEY)) || 'null');
    if (saved && typeof saved.text === 'string' && typeof saved.sig === 'string') m = await checkedManifest(s, saved.text, saved.sig);
  } catch { m = null; /* 없거나 서명이 안 맞음 → 아래에서 새로 받아 확인 */ }
  const reinstall = body.reinstall === true;
  if (!m || reinstall) m = (await latestManifest(s) || {}).m || null; // 확인 단계를 거치지 않았거나 다시 설치면 지금 받아 확인
  const cmp = m ? compareVersions(m.version, VERSION) : -1;
  // 새 버전이거나, "다시 설치"이고 최신 릴리스가 지금 버전과 같을 때만
  if (!(cmp > 0 || (reinstall && cmp === 0))) throw new UpdateError('설치할 새 버전이 없습니다.');
  // Cloudflare 에 올릴 파일 목록: 경로 → { 구분값, 크기 }
  const manifest = {};
  for (const a of m.assets) manifest[a.path] = { hash: cfKey(a), size: a.size };
  const r = await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}/assets-upload-session`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manifest }),
  });
  // Cloudflare 가 "새로 올려야 한다"고 한 파일만, 작은 묶음으로 나눔 (같은 내용의 파일은 한 번만)
  const byHash = new Map(m.assets.map((a) => [cfKey(a), a]));
  const need = [...new Set((r.buckets || []).flat())].map((hh) => byHash.get(hh)).filter(Boolean);
  const chunks = [];
  let cur = []; let bytes = 0;
  for (const a of need) {
    if (cur.length && (bytes + a.size > CHUNK_BYTES || cur.length >= CHUNK_FILES)) { chunks.push(cur); cur = []; bytes = 0; }
    cur.push([a.path, a.sha256, cfKey(a)]); // 작업 기록을 작게 (매 요청마다 읽고 씀)
    bytes += a.size;
  }
  if (cur.length) chunks.push(cur);
  const job = {
    version: m.version, commit: m.commit, compat: m.compatibility_date, worker: m.worker, headers: m.headers || '',
    jwt: r.jwt, completion: chunks.length ? null : r.jwt, chunks, next: 0,
  };
  await saveJob(c.env, job);
  return { version: m.version, chunks: chunks.length, files: need.length };
}

async function doUpload(c, s, body) {
  const job = await loadJob(c.env);
  if (!job) throw new UpdateError('진행 중인 업데이트가 없습니다. 처음부터 다시 시도하세요.');
  const i = Number(body.index);
  if (!Number.isInteger(i) || i < 0 || i >= job.chunks.length || i > job.next) throw new UpdateError('올릴 묶음 번호가 올바르지 않습니다.');
  const form = new FormData();
  for (const [path, sha, key] of job.chunks[i]) {
    const url = `${s.raw}/${RELEASE_REPO}/${job.commit}/site/public${path.split('/').map(encodeURIComponent).join('/')}`;
    const bytes = await ghGet(url, path);
    if (!bytes) throw new UpdateError(`GitHub 에 파일이 없습니다 (${path}).`);
    if ((await sha256Hex(bytes)) !== sha) throw new UpdateError(`받은 파일의 지문이 맞지 않아 중단했습니다 (${path}).`);
    // base64: Cloudflare 내장 기능(Uint8Array.toBase64 — 빠르고 CPU 를 거의 안 씀)
    form.append(key, new Blob([bytes.toBase64()], { type: contentType(path) }), key);
  }
  const r = await cf(s, `/accounts/${s.accountId}/workers/assets/upload?base64=true`, { method: 'POST', body: form }, job.jwt);
  job.next = Math.max(job.next, i + 1);
  if (r && r.jwt) job.completion = r.jwt; // 모든 파일을 받으면 Cloudflare 가 완료 표시를 줌
  await saveJob(c.env, job);
  return { next: job.next };
}

async function doDeploy(c, s, body = {}) {
  const job = await loadJob(c.env);
  // 배포는 됐는데 응답을 못 받아 다시 보낸 요청: 그사이 새 코드가 기록을 마쳤으면(recordDeploy) 성공으로 알림
  if (!job) {
    const last = (await history(c.env))[0];
    // (다시 설치도 포함. 이 화면이 설치하던 그 버전일 때만 — 다른 탭에서 한 다른 설치를 이 화면의 성공으로 알리지 않게)
    if (last && !last.manual && last.to === VERSION && (body || {}).version === VERSION && Date.now() - last.at < 10 * 60e3) return { deployed: VERSION };
  }
  if (!job || job.next < job.chunks.length) throw new UpdateError('파일을 다 올리지 않았습니다. 처음부터 다시 시도하세요.');
  if (!job.completion) throw new UpdateError('Cloudflare 가 파일 올리기 완료를 확인해 주지 않았습니다. 처음부터 다시 시도하세요.');
  const code = await ghGet(`${s.github}/${RELEASE_REPO}/releases/download/v${job.version}/worker.js`, '서버 코드');
  if (!code) throw new UpdateError('릴리스에 서버 코드(worker.js)가 없습니다.');
  if ((await sha256Hex(code)) !== job.worker.sha256) throw new UpdateError('받은 서버 코드의 지문이 맞지 않아 중단했습니다.');
  const metadata = {
    main_module: 'worker.js',
    compatibility_date: job.compat,
    // 정적 파일의 캐시 규칙(public/_headers)은 배포 정보 안에 글자로 넣음 (wrangler 와 같은 방식)
    assets: { jwt: job.completion, config: job.headers ? { _headers: job.headers } : {} },
    keep_bindings: KEEP_BINDINGS,
    // 대시보드의 Workers 로그(서버 오류 확인용): 서버 코드를 통째로 올리면 Cloudflare 가 이 설정을 꺼 버리므로
    // 설치기(installer/installer.js)처럼 매번 켜서 보냄
    observability: { enabled: true },
  };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.js', new Blob([code], { type: 'application/javascript+module' }), 'worker.js');
  // 배포(PUT)는 됐는데 기록을 남기기 전에 이 요청이 끊긴 경우: 다시 보낸 요청은 이미 새 코드(job.version)가 받음
  //  → 또 배포하지 않고, 배포 전에 적어 둔 정보로 기록만 남김 (그러지 않으면 "업데이트 전 버전"이 사라져 되돌리기가 엉뚱한 곳을 가리킴)
  //  ("다시 설치"는 처음부터 같은 버전이므로 job.from 도 같은 버전 → 여기에 해당하지 않음)
  const resumed = job.deployingAt && job.version === VERSION && job.from && job.from !== VERSION;
  if (!resumed) {
    // 지금 돌고 있는 버전(업데이트 전)의 번호를 적어 둠 → 되돌리기는 정확히 이 버전으로 (그사이 비밀값 변경 등으로 생긴 배포와 헷갈리지 않게).
    // 배포하는 중이라는 표시(deployingAt)도 함께 → 배포 직후 새 코드로 먼저 들어온 요청이 "직접 배포"로 착각하지 않게 (noteVersionChange)
    // 이미 한 번 배포를 시도했으면(재시도) 처음 적은 "업데이트 전 버전"을 그대로 둠
    //  (배포는 됐는데 응답을 못 받은 뒤 다시 보낸 요청이 아직 예전 코드에 닿으면, 지금 버전 번호가 이미 새 버전이라 덮어쓰면 안 됨)
    if (!(job.deployingAt && job.prev)) {
      job.prev = await currentVersionId(s);
      job.from = VERSION;
    }
    job.deployingAt = Date.now();
    await saveJob(c.env, job);
    await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}`, { method: 'PUT', body: form });
  }
  // 배포가 끝난 뒤에 기록 (이 요청은 끝까지 예전 코드로 처리됨). 실패한 업데이트는 기록에 남지 않음.
  // 새 코드로 먼저 들어온 요청이 이미 기록했으면 아무것도 하지 않음 (recordDeploy)
  await recordDeploy(c.env, JSON.stringify(job), job);
  return { deployed: job.version };
}

/** 지금 이 사이트에 배포돼 있는(가장 많이 쓰이는) 버전 번호 */
async function currentVersionId(s) {
  const r = await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}/deployments`);
  const latest = r && Array.isArray(r.deployments) && r.deployments[0];
  const v = latest && Array.isArray(latest.versions) && [...latest.versions].sort((a, b) => (b.percentage || 0) - (a.percentage || 0))[0];
  return (v && v.version_id) || '';
}

/** 가장 최근 업데이트 직전의 버전으로 되돌림 (여러 번 눌러도 같은 버전으로) */
async function doRollback(c, s) {
  const hist = await history(c.env);
  const last = hist.find(isUpdate);
  if (!last || !last.prev) throw new UpdateError('되돌릴 업데이트 기록이 없습니다.');
  if (last.from === VERSION) throw new UpdateError(`이미 업데이트 전 버전(${last.from})입니다.`);
  // 지금 버전이 마지막 버튼 업데이트로 설치한 버전이 아니면(그 뒤에 다른 방법으로 배포 등) 되돌리면 엉뚱한 버전으로 감
  if (last.to !== VERSION) throw new UpdateError(`지금 버전(${VERSION})은 마지막 업데이트로 설치한 버전(${last.to})이 아니라 되돌릴 수 없습니다.`);
  // 되돌린 코드로 먼저 들어온 요청이 이것을 "직접 배포"로 기록하지 않게 표시 (noteVersionChange)
  await setSetting(c.env, ROLLBACK_KEY, JSON.stringify({ to: last.from, at: Date.now() }));
  await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}/deployments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ strategy: 'percentage', versions: [{ version_id: last.prev, percentage: 100 }] }),
  });
  hist.unshift({ from: VERSION, to: 'rollback', back: last.from, at: Date.now() });
  // 기록과 함께 "지금 코드 버전"도 되돌아간 버전으로 바로 적음 → 되돌린(예전) 코드는 따로 기록할 일이 없음
  //  (예전 코드는 버전이 내려가는 것을 스스로 적지 않으므로, 여기서 적지 않으면 매 요청마다 버전 확인을 되풀이함).
  // 되돌리는 중 표시는 그대로 둠(10분 뒤 저절로 무시) → 배포가 퍼지는 동안 아직 새 코드가 받은 요청이 버전을 다시 올려 적지 않게
  await c.env.DB.batch([
    upsertStmt(c.env, HISTORY_KEY, JSON.stringify(hist.slice(0, 10))),
    upsertStmt(c.env, 'code_version', last.from),
  ]);
  return { rolledBack: last.from };
}

// ---------- 버튼이 아닌 방법(직접 배포 등)으로 버전이 바뀌었을 때 ----------

/**
 * 사이트가 처음 보는 버전으로 돌기 시작하면(app.js 가 부름) 지금 버전을 적어 두고,
 * 업데이트 기록의 마지막 버전과 다르면 "직접 배포" 기록을 남김 → 되돌리기 버튼이 예전 배포를 가리키지 않게.
 * 새 버전 알림 기록도 지워서 다음 화면에서 다시 확인 (없는 버전을 알리지 않게)
 */
export async function noteVersionChange(env, prevVersion) {
  // 되돌리는 중 표시 (되돌리기 버튼이 남김. 10분 동안만 믿음)
  let rb = null;
  try { rb = JSON.parse((await getSetting(env, ROLLBACK_KEY)) || 'null'); } catch { rb = null; }
  const rolling = rb && Date.now() - rb.at < 10 * 60e3;
  // 배포가 전 세계로 퍼지는 동안에는 예전 코드와 새 코드가 번갈아 요청을 받음 → 서로 "내 버전"을 적으며 기록이 꼬이지 않게
  //  - 되돌리는 중이면: 되돌아갈 그 버전만 적음
  //  - 버전이 내려가면: 방금(10분 안) 버튼 업데이트·되돌리기가 있었거나 버튼이 지금 배포하는 중이라면 아직 퍼지는 중인 예전 코드이므로 적지 않음.
  //    (업데이트 기록이 아직 없는 첫 업데이트에서도 배포 중 표시(deployingAt)로 알아챔)
  //    그보다 오래됐으면 대시보드·wrangler 등으로 직접 예전 버전을 배포한 것이므로 적음 (안 적으면 매 요청마다 이 확인을 되풀이)
  if (rolling) {
    if (rb.to !== VERSION) return;
  } else if (prevVersion && compareVersions(VERSION, prevVersion) <= 0) {
    const last = (await history(env))[0];
    if (last && Date.now() - last.at < 10 * 60e3) return;
    const j = await loadJob(env);
    if (j && j.deployingAt && Date.now() - j.deployingAt < 10 * 60e3) return;
  }
  // 기록에 필요한 값을 먼저 읽어 둔 뒤, "지금 버전 적기"와 기록 남기기를 한 묶음으로 저장
  //  (따로 저장하면 버전만 적히고 기록이 실패했을 때, 다음 요청들은 이미 같은 버전이라 건너뛰어 기록이 영영 빠짐)
  // 새 버전으로 처음 들어온 요청 여러 개가 동시에 와도 실제로 버전 값을 바꾼 요청 하나만 기록을 남김:
  //  묶음 첫 문장이 "아직 옛 버전이면" 이 요청의 표(tok)를 적고, 나머지 문장은 그 표가 내 것일 때만 실행
  const job = await loadJob(env);
  const deploying = job && job.version === VERSION && job.deployingAt && Date.now() - job.deployingAt < 10 * 60e3;
  const byButton = deploying || rolling;
  const hist = byButton ? [] : await history(env);
  const tok = crypto.randomUUID();
  const mine = "(SELECT v FROM settings WHERE k = 'version_claim') = ?";
  const setIfMine = (k, v) => env.DB.prepare(`INSERT INTO settings (k, v) SELECT ?, ? WHERE ${mine} ON CONFLICT(k) DO UPDATE SET v = excluded.v`).bind(k, v, tok);
  const stmts = [
    env.DB.prepare(`INSERT INTO settings (k, v) SELECT 'version_claim', ? WHERE (SELECT v FROM settings WHERE k = 'code_version') IS NOT ?
        ON CONFLICT(k) DO UPDATE SET v = excluded.v`).bind(tok, VERSION),
    env.DB.prepare(`INSERT INTO settings (k, v) VALUES ('code_version', ?)
        ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE v IS NOT excluded.v`).bind(VERSION),
    // 1.3.2 이하가 쓰던 "같은 화면에서 두 번 저장" 표시: 그 버전으로 되돌렸다가 다시 올라와도(데이터베이스 바꾸기는 이미 끝나 다시 안 돎) 남지 않게
    env.DB.prepare(`DELETE FROM settings WHERE k IN ('submit_tok', 'submit_post') AND ${mine}`).bind(tok),
    setIfMine(NOTICE_KEY, ''),
  ];
  // 업데이트 버튼(또는 되돌리기)이 지금 바로 이 버전으로 바꾸는 중이면, 기록은 그쪽이 남김
  //  (배포 직후 ~ 기록을 남기기 전 사이에 새 코드로 들어온 요청이 "직접 배포" 줄을 덧붙이거나 기록을 덮어쓰지 않게)
  if (!byButton) {
    const top = hist[0];
    const expected = top && (top.to === 'rollback' ? top.back : top.to);
    stmts.push(setIfMine(JOB_KEY, ''), setIfMine(MANIFEST_KEY, ''));
    if (top && expected !== VERSION) {
      hist.unshift({ from: prevVersion || '?', to: VERSION, at: Date.now(), manual: true });
      stmts.push(setIfMine(HISTORY_KEY, JSON.stringify(hist.slice(0, 10))));
    }
  }
  const won = (await env.DB.batch(stmts))[0].meta.changes > 0;
  // 버튼 업데이트의 배포가 끝나 새 코드가 돌기 시작함 → 버튼 쪽 응답이 끊겼을 수도 있으니 기록은 여기서도 마무리
  //  (recordDeploy 는 작업 기록이 그대로일 때만 남기므로 버튼 쪽과 겹쳐도 한 번만)
  if (won && deploying && job.from && job.from !== VERSION) await recordDeploy(env, JSON.stringify(job), job);
}

// ---------- 새 버전 알림 팝업 (관리자가 아무 화면이나 열 때) ----------

/**
 * GitHub 의 "최신 릴리스" 주소가 어느 버전으로 넘어가는지만 봄 (응답이 아주 작고, API 요청 한도와 무관).
 * 서명 확인은 하지 않음 — 알림은 안내일 뿐이고, 설치는 업데이트 화면에서 서명이 맞아야만 됨
 */
async function refreshNotice(env, url, prev) {
  const s = updateSetup(env, url);
  let latest = prev.latest || '';
  let at = Date.now();
  try {
    const res = await fetch(`${s.github}/${RELEASE_REPO}/releases/latest`, { method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': 'site-updater' } });
    const m = /\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec(res.headers.get('location') || '');
    if (m) latest = m[1];
    else if (res.status !== 404) at -= NOTICE_EVERY - 3600e3; // 알 수 없는 응답(잠깐의 오류 등)이면 1시간 뒤에 다시
  } catch {
    at -= NOTICE_EVERY - 3600e3;
  }
  await setSetting(env, NOTICE_KEY, JSON.stringify({ at, latest }));
}

/** 알림 팝업 HTML (없으면 ''). 12시간이 지났으면 화면을 보낸 뒤에 GitHub 에 다시 물어봄 */
export function updateNotice(c) {
  let n = {};
  try { n = JSON.parse(c.site.updateNotice || '{}') || {}; } catch { /* 처음 */ }
  if (!(Date.now() - (n.at || 0) < NOTICE_EVERY)) {
    const job = refreshNotice(c.env, c.url, n).catch((e) => console.error(e && e.stack || e));
    if (c.ctx && c.ctx.waitUntil) c.ctx.waitUntil(job); // 관리자는 기다리지 않음
  }
  const v = n.latest;
  if (!v || compareVersions(v, VERSION) <= 0 || v === c.site.updateDismissed) return '';
  const ready = !updateSetup(c.env, c.url).missing.length;
  return `<aside class="notify" id="notify-update" role="status" data-version="${h(v)}" data-csrf="${h(c.csrf)}">
  <div class="nt-head">
    <strong>새 버전이 나왔습니다</strong>
    <button type="button" class="nt-close" data-update-dismiss aria-label="닫기 (이 버전은 다시 알리지 않음)">×</button>
  </div>
  <p class="nt-text">지금 ${h(VERSION)} → 새 버전 <b>${h(v)}</b>${ready ? '' : '<br><small>설치하려면 업데이트 설정이 필요합니다.</small>'}</p>
  <a class="btn sm nt-go" href="/settings/update">업데이트 화면으로</a>
</aside>`;
}

/** 알림 닫기: 이 버전은 다시 띄우지 않음 */
async function doDismiss(c, body) {
  const v = String(body.version || '');
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw new UpdateError('버전이 올바르지 않습니다.');
  await setSetting(c.env, DISMISS_KEY, v);
  return { dismissed: v };
}

// ---------- 화면 ----------

const UPDATE_CSS = `
.update-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.update-progress { height: 8px; background: var(--line, #ddd); border-radius: 4px; overflow: hidden; }
.update-progress > span { display: block; height: 100%; width: 0; background: var(--accent, #7044c4); transition: width .3s; }
.update-notes { margin-top: 18px; }
.update-notes > summary { color: var(--accent, #7044c4); font-size: 16px; font-weight: 700; cursor: pointer; width: fit-content; }
.update-notes a { color: var(--accent, #7044c4); }
.update-reinstall { margin-top: 20px; }
.update-notes .notes-body { word-break: break-word; font-size: 14px; line-height: 1.7; background: var(--soft, #f4f4f4); padding: 12px 14px; border-radius: 6px; margin: 8px 0; }
.update-notes .notes-body h3, .update-notes .notes-body h4 { font-size: 15px; margin: 12px 0 4px; }
.update-notes .notes-body > :first-child { margin-top: 0; }
.update-notes .notes-body p { margin: 6px 0; }
.update-notes .notes-body ul, .update-notes .notes-body ol { margin: 4px 0; padding-left: 20px; }
.update-notes .notes-body code { font-family: inherit; font-size: 13px; background: rgba(127, 127, 127, .15); padding: 1px 4px; border-radius: 4px; }
.update-notes .notes-body hr { border: 0; border-top: 1px solid var(--line, #ddd); margin: 10px 0; }
.update-history { margin: 0; padding-left: 18px; font-size: 14px; line-height: 1.8; }
.checklist li.ok::before { content: "✓ "; color: #1a8f4c; }
.checklist li.ng::before { content: "✕ "; color: #b3261e; }
.checklist .why { color: #b3261e; font-size: 13px; }`;

/** GET /settings/update */
export async function updatePage(c) {
  const s = updateSetup(c.env, c.url);
  const hist = await history(c.env);
  const job = await loadJob(c.env);
  const fmt = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const why = (k) => (s.why[k] ? `<br><small class="why">${h(s.why[k])}</small>` : '');
  const step = (ok, text) => `<li class="${ok ? 'ok' : 'ng'}">${text}</li>`;
  const ready = !s.missing.length;
  const lastUpdate = hist.find(isUpdate);
  // 되돌리기: 마지막 버튼 업데이트로 설치한 버전이 지금 돌고 있을 때만 (그래야 "업데이트 전 버전"이 바로 앞 버전)
  const canRollback = !!(lastUpdate && lastUpdate.prev && lastUpdate.from !== VERSION && lastUpdate.to === VERSION);
  const body = `<div class="form-page settings-page" id="update-page" data-csrf="${h(c.csrf)}">
  <h1>업데이트</h1>
  <p class="hint">지금 버전: <b>${h(VERSION)}</b></p>

  <section class="set-group">
    <h2>새 버전</h2>
    <div data-update-info><p class="hint">새 버전을 확인하는 중…</p></div>
    <div class="update-actions">
      <button type="button" class="btn primary" data-update-run hidden>업데이트</button>
      <span class="hint" data-update-status aria-live="polite"></span>
    </div>
    <div class="update-progress" data-update-progress hidden><span></span></div>
    ${job ? '<p class="hint">이전에 하다 만 업데이트가 있습니다. 업데이트를 누르면 처음부터 다시 합니다.</p>' : ''}
    <p class="hint">업데이트는 마지막 "배포" 단계 전까지 실제 사이트에 영향을 주지 않습니다. 중간에 실패하거나 창을 닫아도 사이트는 지금 버전 그대로입니다.
      글·사진·설정은 바뀌지 않습니다.</p>
  </section>

  <section class="set-group">
    <h2>업데이트 설정</h2>
    <ul class="checklist">
      ${step(!!s.publicKey, '제작자 서명 확인 열쇠' + (s.publicKey ? '' : ' — 이 버전에는 아직 들어 있지 않습니다 (제작자가 넣은 버전을 한 번 직접 설치해야 합니다)'))}
      ${step(!!s.token, 'Cloudflare API 토큰 (비밀값 <code>CF_API_TOKEN</code>)' + why('token'))}
      ${step(!s.missing.includes('accountId'), 'Cloudflare 계정 ID (변수 <code>CF_ACCOUNT_ID</code>)' + why('accountId'))}
      ${step(!s.missing.includes('script'), `이 사이트의 Worker 이름${s.script ? `: <code>${h(s.script)}</code>` : ' (변수 <code>CF_WORKER_NAME</code>)'}` + why('script'))}
    </ul>
    ${ready ? '' : `<p class="hint">설정 방법은 <a href="${GUIDE_URL}" target="_blank" rel="noopener">설치 가이드</a>의
      <b>"업데이트 설정에 ✕ 표시가 있어요"</b> 항목을 보세요. 대시보드의 내 Worker 화면 → <b>설정</b> → <b>변수 및 비밀</b>에서 넣습니다.
      토큰에는 <b>"Workers Scripts: 편집" 권한 하나만</b> 주세요.<br>
      설정을 바꾼 뒤에는 이 페이지를 새로고침하세요.</p>`}
  </section>

  ${hist.length ? `<section class="set-group">
    <h2>기록</h2>
    <ul class="update-history">${hist.map((x) => `<li>${h(fmt(x.at))} · ${x.to === 'rollback' ? `${h(x.from)}에서 ${x.back ? h(x.back) : '이전 배포'}(으)로 되돌림` : x.from === x.to ? `${h(x.to)} 다시 설치` : `${h(x.from)} → ${h(x.to)}${x.manual ? ' (직접 배포)' : ''}`}</li>`).join('')}</ul>
    ${ready && canRollback ? `<p><button type="button" class="btn" data-update-rollback data-version="${h(lastUpdate.from)}">업데이트 전 버전(${h(lastUpdate.from)})으로 되돌리기</button></p>` : ''}
    <p class="hint">되돌려도 글·사진·설정은 그대로입니다.</p>
  </section>` : ''}

  <p><a class="btn" href="/settings#manage">설정으로 돌아가기</a></p>
</div>`;
  return page(c, {
    title: '업데이트', noIndex: true, mainClass: 'container',
    // 정적 파일(CSS·JS)이 깨져도 이 화면은 동작하게: 스크립트와 꼭 필요한 모양은 여기서 직접 넣음
    // (__name: 서버 코드를 묶는 도구(esbuild)가 함수 이름을 남기려고 끼워 넣는 도우미 — 브라우저에는 없으므로 같은 이름으로 넣어 줌)
    extraScripts: `<style>${UPDATE_CSS}</style>\n<script nonce="${h(c.nonce)}">var __name = function (f) { return f; };\n(${updateClient})();</script>`,
  }, body);
}
