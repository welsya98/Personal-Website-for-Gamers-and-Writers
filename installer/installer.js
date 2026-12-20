// 개인 홈페이지 설치 도우미 (Cloudflare 대시보드의 Worker 코드 편집기에 이 파일 내용을 통째로 붙여넣고 배포)
//
// 이 Worker 의 주소(https://<이름>.<계정>.workers.dev)를 열면 설치 화면이 나오고, API 토큰을 넣고 [설치]를 누르면:
//   1. D1 데이터베이스(<이름>)와 R2 사진 저장소(<이름>-images)를 만들고
//   2. GitHub 의 최신 릴리스를 받아 제작자 서명(Ed25519)과 파일마다 지문(SHA-256)을 확인한 뒤 (원버튼 업데이트와 같은 방식)
//   3. 이 Worker 를 진짜 사이트로 덮어써서 배포함 (D1·R2·API 토큰·계정 ID 연결까지)
// 끝나면 사이트의 /install(관리자 비밀번호 정하기)로 넘어감. 터미널·Node.js 가 필요 없음.
//
// 안전장치
//   - 토큰은 저장하지 않음: 설치 화면이 요청마다 실어 보내고, 마지막 배포 때 사이트의 비밀값(CF_API_TOKEN)으로만 들어감
//   - 이름이 같은 D1 에 이미 내용(표)이 있으면 쓰지 않음, 이름이 같은 R2 는 이 도우미가 만든 것일 때만 다시 씀
//     (다른 사이트의 글·사진을 실수로 가져다 쓰면, 사진 정리 기능이 남의 사진을 지울 수 있음)
//   - 남이 이 화면을 먼저 열어도, 자기 토큰을 넣으면 자기 계정에 설치될 뿐 이 계정에는 아무것도 할 수 없음
// 무료 요금제의 "요청 하나당 CPU 10ms" 안에 들도록, 브라우저가 작은 요청을 차례로 보냄

const REPO = 'welsya98/Personal-Website-for-Gamers-and-Writers';
// 제작자 서명 확인 열쇠 (site/src/version.js 의 RELEASE_PUBLIC_KEY 와 같아야 함 — 자동 시험이 확인)
const PUBLIC_KEY = 'CWBd5TyBiTzqQ1U1mgVUR7qASqnYSki4mCt6J8RJvuk=';
// 묶음 하나의 최대 크기·파일 수 (원버튼 업데이트와 같은 값)
const CHUNK_BYTES = 96 * 1024;
const CHUNK_FILES = 8;
const LOCAL = /^(localhost|127\.0\.0\.1)$/;

class InstallError extends Error {}
/** 잠깐의 문제(GitHub·Cloudflare 혼잡·연결 끊김): 브라우저가 조금 뒤 같은 요청을 다시 보냄 */
class RetryError extends InstallError {}

/** 설치 설정. GitHub·Cloudflare 주소·서명 열쇠·사이트 이름을 바꾸는 값은 자동 시험용이라 내 PC(localhost)에서만 받아들임 */
function setup(env, url) {
  const t = LOCAL.test(url.hostname) ? env : {};
  const wdev = /^([a-z0-9-]+)\.[a-z0-9-]+\.workers\.dev$/i.exec(url.hostname);
  const script = String(wdev ? wdev[1] : t.INSTALL_SCRIPT_NAME || '').toLowerCase();
  const ok = /^[a-z0-9][a-z0-9-]{0,55}$/.test(script);
  return {
    script: ok ? script : '',
    // R2 이름은 63자까지라 뒤에 붙는 '-images'(7자)를 빼면 Worker 이름은 56자까지
    tooLong: !ok && /^[a-z0-9][a-z0-9-]*$/.test(script) && script.length > 56,
    publicKey: String(t.RELEASE_PUBLIC_KEY || PUBLIC_KEY),
    github: String(t.UPDATE_GITHUB_BASE || 'https://github.com').replace(/\/$/, ''),
    raw: String(t.UPDATE_RAW_BASE || 'https://raw.githubusercontent.com').replace(/\/$/, ''),
    cfApi: String(t.UPDATE_CF_API || 'https://api.cloudflare.com/client/v4').replace(/\/$/, ''),
  };
}

// ---------- 릴리스 확인 (site/src/release.js 와 같은 규칙) ----------
const fromB64 = (x) => Uint8Array.from(atob(String(x).trim()), (ch) => ch.charCodeAt(0));
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256Hex = async (bytes) => toHex(await crypto.subtle.digest('SHA-256', bytes));
function toB64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function verifySignature(bytes, sigB64, keyB64) {
  try {
    const key = await crypto.subtle.importKey('raw', fromB64(keyB64), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, fromB64(sigB64), bytes);
  } catch {
    return false;
  }
}

const PATH_RE = /^\/[\w./@-]+$/;
const HEX64 = /^[0-9a-f]{64}$/;
function checkManifest(m) {
  if (!m || typeof m !== 'object') return '형식이 올바르지 않습니다.';
  if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) return '버전 형식이 올바르지 않습니다.';
  if (!/^[0-9a-f]{40}$/.test(m.commit || '')) return '커밋 정보가 올바르지 않습니다.';
  if (!m.worker || !HEX64.test(m.worker.sha256 || '') || m.worker.file !== 'worker.js') return '서버 코드 정보가 올바르지 않습니다.';
  if (!Array.isArray(m.assets) || !m.assets.length) return '파일 목록이 비어 있습니다.';
  for (const a of m.assets) {
    if (!a || typeof a.path !== 'string' || !PATH_RE.test(a.path) || a.path.includes('..') || !HEX64.test(a.sha256 || '') || !(a.size >= 0)
      || (a.cf !== undefined && !/^[0-9a-f]{32}$/.test(a.cf))) {
      return '파일 목록에 올바르지 않은 항목이 있습니다.';
    }
  }
  // 같은 파일이 두 번 적혀 있으면 거부 (개수는 맞지만 다른 파일이 빠진 목록이 될 수 있음)
  if (new Set(m.assets.map((a) => a.path)).size !== m.assets.length) return '파일 목록에 같은 파일이 두 번 들어 있습니다.';
  return '';
}

// Cloudflare 가 쓰는 파일 구분값 (원버튼 업데이트와 같은 규칙)
const cfKey = (a) => a.cf || a.sha256.slice(32, 64);
// 파일 종류 (site/src/updater.js 와 같은 값). 틀리면 브라우저가 CSS·JS 를 쓰지 않음
const TYPES = {
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', map: 'application/json', txt: 'text/plain; charset=utf-8', html: 'text/html; charset=utf-8',
  xml: 'text/xml; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/vnd.microsoft.icon',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
};
const contentType = (p) => TYPES[(/\.([a-z0-9]+)$/i.exec(p) || [])[1]?.toLowerCase()] || 'application/octet-stream';

// ---------- GitHub ----------
const GH_INIT = { headers: { 'User-Agent': 'site-installer', Accept: 'application/octet-stream' }, redirect: 'follow' };
const transient = (status) => status === 429 || status >= 500;

async function ghGet(url, what) {
  let res;
  try { res = await fetch(url, GH_INIT); } catch { throw new RetryError(`GitHub 에 연결하지 못했습니다 (${what}).`); }
  if (res.status === 404) return null;
  if (transient(res.status) || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
    throw new RetryError(`GitHub 가 잠시 요청을 받지 않습니다 (${what}, 응답 ${res.status}).`);
  }
  if (!res.ok) throw new InstallError(`GitHub 에서 받지 못했습니다 (${what}, 응답 ${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

/** 릴리스의 update.json 을 받아 서명·형식 확인. version 이 없으면 최신 릴리스 */
async function signedManifest(s, version) {
  const base = version ? `${s.github}/${REPO}/releases/download/v${version}/` : `${s.github}/${REPO}/releases/latest/download/`;
  let bytes, sig;
  // 두 파일을 따로 받으므로, 최신 릴리스를 받는 사이에 새 릴리스가 공개되면 서로 다른 릴리스의 파일이 섞일 수 있음 → 서명이 안 맞으면 한 번 더
  for (let attempt = 0; ; attempt++) {
    [bytes, sig] = await Promise.all([ghGet(base + 'update.json', '설치 파일 정보'), ghGet(base + 'update.json.sig', '서명 파일')]);
    if (!bytes) throw new InstallError('공개된 릴리스를 찾지 못했습니다. 잠시 후 다시 시도하세요.');
    if (!sig) throw new InstallError('릴리스에 서명 파일(update.json.sig)이 없습니다. 제작자가 서명을 올리기 전일 수 있습니다.');
    if (await verifySignature(bytes, new TextDecoder().decode(sig), s.publicKey)) break;
    if (attempt >= 1 || version) throw new InstallError('설치 파일의 서명이 맞지 않아 설치하지 않습니다. (제작자가 서명한 파일이 아니거나 파일이 바뀌었습니다)');
  }
  let m;
  try { m = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new InstallError('설치 파일 정보를 읽지 못했습니다.'); }
  const bad = checkManifest(m);
  if (bad) throw new InstallError('설치 파일 정보가 올바르지 않습니다: ' + bad);
  if (m.repo !== REPO) throw new InstallError('다른 저장소의 릴리스입니다.');
  if (version && m.version !== version) throw new InstallError('릴리스 버전이 맞지 않습니다.');
  return m;
}

// ---------- Cloudflare API ----------
const R2_OFF = 'R2(사진 저장소)가 아직 켜져 있지 않습니다. Cloudflare 대시보드 → 스토리지 및 데이터베이스 → R2 객체 스토리지에서 무료 요금제를 먼저 신청한 뒤 다시 시도하세요.';

/**
 * Cloudflare API 호출. 실패하면 이해할 수 있는 말로.
 * need: 이 요청에 필요한 토큰 권한 (권한 부족일 때 안내) / allow404: 없으면 null
 */
async function cf(s, bearer, path, { method = 'GET', body, headers = {}, need = '', allow404 = false } = {}) {
  let res;
  const h = { Authorization: `Bearer ${bearer}`, ...headers };
  if (body !== undefined && !(body instanceof FormData)) h['Content-Type'] = 'application/json';
  try {
    res = await fetch(s.cfApi + path, { method, headers: h, body: body === undefined || body instanceof FormData ? body : JSON.stringify(body) });
  } catch {
    throw new RetryError('Cloudflare 에 연결하지 못했습니다.');
  }
  let j = null;
  try { j = await res.json(); } catch { /* 본문 없음 */ }
  if (res.ok && j && j.success !== false) return j.result;
  const e0 = j && Array.isArray(j.errors) && j.errors[0];
  if (e0 && (e0.code === 10042 || /enable R2/i.test(String(e0.message)))) throw new InstallError(R2_OFF);
  if (allow404 && res.status === 404) return null;
  if (res.status === 401 || res.status === 403) {
    throw new InstallError(`API 토큰이 맞지 않거나 권한이 부족합니다.${need ? ` 토큰에 "${need}" 권한이 있는지 확인하세요.` : ''}`);
  }
  if (transient(res.status)) throw new RetryError(`Cloudflare 가 잠시 요청을 받지 않습니다 (응답 ${res.status}).`);
  throw new InstallError('Cloudflare 가 요청을 거절했습니다: ' + (e0 ? `${e0.message} (${e0.code})` : `응답 ${res.status}`));
}

const TOO_LONG = 'Worker 이름이 너무 깁니다. 사진 저장소 이름(이름-images)이 Cloudflare 의 제한(63자)을 넘지 않도록, 대시보드에서 56자 이하의 이름으로 Worker 를 새로 만들어 설치하세요.';
const P_WORKERS = 'Workers Scripts · Edit';
const P_D1 = 'D1 · Edit';
const P_R2 = 'Workers R2 Storage · Edit';

// 복사·붙여넣기 때 딸려 오는 공백과 눈에 안 보이는 글자
const INVISIBLE = /[\s\u00ad\u180e\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g;
/** 요청에서 토큰·계정 ID 꺼내기 */
function creds(b, needAccount = true) {
  const token = String(b.token || '').replace(INVISIBLE, '');
  const account = String(b.accountId || '').replace(INVISIBLE, '').toLowerCase();
  if (!token) throw new InstallError('API 토큰을 넣어 주세요.');
  if (needAccount && !/^[0-9a-f]{32}$/.test(account)) {
    throw new InstallError(/^[0-9a-f]{8}-/.test(account)
      ? '데이터베이스 ID(하이픈이 들어간 36자)가 들어 있습니다. 계정 ID(Account ID, 하이픈 없는 32자)를 넣으세요.'
      : '계정 ID 는 영문 a~f·숫자 32자입니다. 대시보드 왼쪽 메뉴의 ◇ 컴퓨트 → Workers 및 Pages 화면 오른쪽(좁은 화면에서는 아래쪽) "계정 세부 정보"에서 복사하세요.');
  }
  return { token, account };
}

/** D1 에 SQL 실행 (여러 문장이면 batch) → 문장마다 결과 행 */
async function d1Query(s, c, dbId, statements) {
  const r = await cf(s, c.token, `/accounts/${c.account}/d1/database/${dbId}/query`, {
    method: 'POST', need: P_D1,
    body: statements.length === 1 ? statements[0] : { batch: statements },
  });
  return (Array.isArray(r) ? r : []).map((x) => (x && x.results) || []);
}

// ---------- 설치 단계 ----------

/** 연결 확인: 사이트 이름·계정·토큰 권한·설치할 버전 */
async function doCheck(s, b) {
  if (s.tooLong) throw new InstallError(TOO_LONG);
  if (!s.script) {
    throw new InstallError('이 화면은 Worker 의 workers.dev 주소(https://이름.계정.workers.dev)로 열어야 합니다. 대시보드에서 [배포]한 뒤 [방문] 버튼으로 연 주소인지 확인하세요.');
  }
  const { token } = creds(b, false);
  let account = String(b.accountId || '').replace(INVISIBLE, '').toLowerCase();
  if (!account) {
    // 계정 ID 를 토큰으로 알아내 봄 (토큰 종류에 따라 안 될 수 있음 → 그때는 직접 입력)
    let list = null;
    try { list = await cf(s, token, '/accounts?per_page=50'); } catch (e) { if (e instanceof RetryError) throw e; }
    if (Array.isArray(list) && list.length === 1 && /^[0-9a-f]{32}$/.test(list[0].id)) account = list[0].id;
    else return { needAccount: true };
  }
  const c = creds({ token, accountId: account });
  // 권한 확인 (읽기만 하는 요청으로): 이 Worker · D1 · R2
  await cf(s, c.token, `/accounts/${c.account}/workers/scripts/${s.script}/deployments`, { need: P_WORKERS });
  await cf(s, c.token, `/accounts/${c.account}/d1/database?per_page=10`, { need: P_D1 });
  await cf(s, c.token, `/accounts/${c.account}/r2/buckets`, { need: P_R2 });
  const m = await signedManifest(s);
  return { script: s.script, accountId: c.account, db: s.script, bucket: `${s.script}-images`, version: m.version };
}

const STATE_TABLE = 'installer_state'; // 이 도우미가 만든 R2 이름을 D1 에 적어 둠 (중간에 실패한 뒤 다시 할 때 알아보려고)

/** 1. D1: 같은 이름이 없으면 만들고, 있으면 비어 있을 때만 다시 씀 */
async function doDb(s, b) {
  const c = creds(b);
  const name = s.script;
  const list = await cf(s, c.token, `/accounts/${c.account}/d1/database?name=${encodeURIComponent(name)}&per_page=100`, { need: P_D1 });
  const found = (Array.isArray(list) ? list : []).find((x) => x && x.name === name);
  if (found) {
    const [tables] = await d1Query(s, c, found.uuid, [{
      sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name <> ?",
      params: [STATE_TABLE],
    }]);
    // 앞선 시도가 배포 직전에 적은 설치 열쇠 한 줄만 있으면 빈 것으로 봄
    // (정확히: 표는 settings 하나, 줄은 install_key 하나뿐, 뷰·트리거 없음. 빈 표·NULL 키 줄도 남의 것일 수 있어 막음)
    // 이 도우미의 기록 표가 남아 있고 이 사이트의 R2 이름이 적혀 있으면(배포 전) 열쇠를 적다 만 빈 settings 표도 허용
    let keyOnly = false;
    if (tables.length === 1 && tables[0].name === 'settings') {
      const [[o], [st], [own]] = await d1Query(s, c, found.uuid, [
        { sql: "SELECT COUNT(*) AS n FROM sqlite_master WHERE type IN ('view', 'trigger') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'" },
        { sql: "SELECT COUNT(*) AS n, COUNT(CASE WHEN k = 'install_key' THEN 1 END) AS mine FROM settings" },
        { sql: "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?", params: [STATE_TABLE] },
      ]);
      let ownBucket = false;
      if (o.n === 0 && st.n === 0 && own.n === 1) {
        const [rows] = await d1Query(s, c, found.uuid, [{ sql: `SELECT v FROM ${STATE_TABLE} WHERE k = 'bucket'` }]);
        ownBucket = !!(rows && rows[0] && rows[0].v === `${s.script}-images`);
      }
      keyOnly = o.n === 0 && ((st.n === 1 && st.mine === 1) || ownBucket);
    }
    if (tables.length && !keyOnly) {
      throw new InstallError(`이름이 같은 D1 데이터베이스(${name})에 이미 내용이 있습니다. 다른 사이트의 데이터일 수 있어 쓰지 않았습니다. 대시보드에서 다른 이름으로 Worker 를 새로 만들어 설치하세요.`);
    }
    return { dbId: found.uuid };
  }
  const r = await cf(s, c.token, `/accounts/${c.account}/d1/database`, { method: 'POST', body: { name }, need: P_D1 });
  if (!r || !r.uuid) throw new InstallError('D1 데이터베이스를 만들었지만 ID 를 받지 못했습니다. 다시 시도하세요.');
  return { dbId: r.uuid };
}

const DB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 2. R2: 같은 이름이 없으면 만들고, 있으면 이 도우미가 만든 것(D1 에 적어 둠)일 때만 다시 씀 */
async function doBucket(s, b) {
  const c = creds(b);
  const dbId = String(b.dbId || '');
  if (!DB_ID.test(dbId)) throw new InstallError('D1 정보가 올바르지 않습니다. 처음부터 다시 시도하세요.');
  const bucket = `${s.script}-images`;
  const [, rows] = await d1Query(s, c, dbId, [
    { sql: `CREATE TABLE IF NOT EXISTS ${STATE_TABLE} (k TEXT PRIMARY KEY, v TEXT)` },
    { sql: `SELECT v FROM ${STATE_TABLE} WHERE k = 'bucket'` },
  ]);
  const mine = !!(rows && rows[0] && rows[0].v === bucket);
  const got = await cf(s, c.token, `/accounts/${c.account}/r2/buckets/${bucket}`, { need: P_R2, allow404: true });
  if (got) {
    if (!mine) {
      throw new InstallError(`이름이 같은 R2 사진 저장소(${bucket})가 이미 있습니다. 다른 사이트의 사진일 수 있어 쓰지 않았습니다. 대시보드에서 다른 이름으로 Worker 를 새로 만들어 설치하세요.`);
    }
    return { bucket };
  }
  // 만들기 전에 먼저 적어 둠 → 만든 직후에 끊겨도 다음 시도에서 "내가 만든 것"으로 알아봄
  await d1Query(s, c, dbId, [{ sql: `INSERT OR REPLACE INTO ${STATE_TABLE} (k, v) VALUES ('bucket', ?)`, params: [bucket] }]);
  await cf(s, c.token, `/accounts/${c.account}/r2/buckets`, { method: 'POST', body: { name: bucket }, need: P_R2 });
  return { bucket };
}

/** 3. 정적 파일 올리기 준비: 최신 릴리스(서명 확인) → Cloudflare 가 새로 받아야 한다는 파일만 작은 묶음으로 */
async function doStart(s, b) {
  const c = creds(b);
  const m = await signedManifest(s);
  const manifest = {};
  for (const a of m.assets) manifest[a.path] = { hash: cfKey(a), size: a.size };
  const r = await cf(s, c.token, `/accounts/${c.account}/workers/scripts/${s.script}/assets-upload-session`, {
    method: 'POST', body: { manifest }, need: P_WORKERS,
  });
  const byHash = new Map(m.assets.map((a) => [cfKey(a), a]));
  const need = [...new Set((r.buckets || []).flat())].map((x) => byHash.get(x)).filter(Boolean);
  const chunks = [];
  let cur = []; let bytes = 0;
  for (const a of need) {
    if (cur.length && (bytes + a.size > CHUNK_BYTES || cur.length >= CHUNK_FILES)) { chunks.push(cur); cur = []; bytes = 0; }
    cur.push([a.path, a.sha256, cfKey(a)]);
    bytes += a.size;
  }
  if (cur.length) chunks.push(cur);
  return { version: m.version, commit: m.commit, jwt: r.jwt, completion: chunks.length ? null : r.jwt, chunks };
}

/** 4. 묶음 하나: GitHub 에서 받아 지문 확인 → Cloudflare 에 올림 */
async function doUpload(s, b) {
  const commit = String(b.commit || '');
  const chunk = b.chunk;
  if (!/^[0-9a-f]{40}$/.test(commit) || typeof b.jwt !== 'string' || !b.jwt || !Array.isArray(chunk) || !chunk.length || chunk.length > CHUNK_FILES * 4) {
    throw new InstallError('올릴 파일 정보가 올바르지 않습니다. 처음부터 다시 시도하세요.');
  }
  const form = new FormData();
  for (const item of chunk) {
    const [path, sha, key] = Array.isArray(item) ? item : [];
    if (typeof path !== 'string' || !PATH_RE.test(path) || path.includes('..') || !HEX64.test(sha || '') || !/^[0-9a-f]{32}$/.test(key || '')) {
      throw new InstallError('올릴 파일 정보가 올바르지 않습니다. 처음부터 다시 시도하세요.');
    }
    const url = `${s.raw}/${REPO}/${commit}/site/public${path.split('/').map(encodeURIComponent).join('/')}`;
    const bytes = await ghGet(url, path);
    if (!bytes) throw new InstallError(`GitHub 에 파일이 없습니다 (${path}).`);
    if ((await sha256Hex(bytes)) !== sha) throw new InstallError(`받은 파일의 지문이 맞지 않아 중단했습니다 (${path}).`);
    form.append(key, new Blob([toB64(bytes)], { type: contentType(path) }), key);
  }
  const r = await cf(s, b.jwt, `/accounts/${creds(b).account}/workers/assets/upload?base64=true`, { method: 'POST', body: form, need: P_WORKERS });
  return { completion: (r && r.jwt) || null };
}

/** 5. 배포: 같은 버전의 서명을 다시 확인하고, 서버 코드 지문 확인 → 이 Worker 를 사이트로 덮어씀 */
async function doDeploy(s, b) {
  const c = creds(b);
  const version = String(b.version || '');
  const dbId = String(b.dbId || '');
  const bucket = `${s.script}-images`;
  const key = String(b.key || '');
  if (!/^\d+\.\d+\.\d+$/.test(version) || !DB_ID.test(dbId) || typeof b.completion !== 'string' || !b.completion || b.bucket !== bucket
    || !/^[0-9a-f]{32}$/.test(key)) {
    throw new InstallError('설치 정보가 올바르지 않습니다. 처음부터 다시 시도하세요.');
  }
  const m = await signedManifest(s, version);
  const code = await ghGet(`${s.github}/${REPO}/releases/download/v${version}/worker.js`, '서버 코드');
  if (!code) throw new InstallError('릴리스에 서버 코드(worker.js)가 없습니다.');
  if ((await sha256Hex(code)) !== m.worker.sha256) throw new InstallError('받은 서버 코드의 지문이 맞지 않아 중단했습니다.');
  const metadata = {
    main_module: 'worker.js',
    compatibility_date: m.compatibility_date,
    assets: { jwt: b.completion, config: m.headers ? { _headers: m.headers } : {} },
    // 사이트가 쓰는 연결: 글(D1)·사진(R2) + 원버튼 업데이트 설정 (토큰은 비밀값으로)
    bindings: [
      { type: 'd1', name: 'DB', database_id: dbId },
      { type: 'r2_bucket', name: 'BUCKET', bucket_name: bucket },
      { type: 'secret_text', name: 'CF_API_TOKEN', text: c.token },
      { type: 'plain_text', name: 'CF_ACCOUNT_ID', text: c.account },
      { type: 'plain_text', name: 'CF_WORKER_NAME', text: s.script },
    ],
    observability: { enabled: true }, // 대시보드의 로그(서버 오류 확인용)는 켠 채로
  };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.js', new Blob([code], { type: 'application/javascript+module' }), 'worker.js');
  // 설치 열쇠: 이 값을 아는 사람(설치한 사람)만 /install 에서 관리자 비밀번호를 정할 수 있음
  // 배포 전에 적음: 배포하면 이 도우미가 사이트로 바뀌어 그 뒤엔 다시 할 수 없음 (열쇠만 든 D1 은 1단계가 빈 것으로 봄)
  await d1Query(s, c, dbId, [
    { sql: 'CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)' },
    { sql: "INSERT OR REPLACE INTO settings (k, v) VALUES ('install_key', ?)", params: [key] },
  ]);
  await cf(s, c.token, `/accounts/${c.account}/workers/scripts/${s.script}`, { method: 'PUT', body: form, need: P_WORKERS });
  // 설치 기록은 이제 필요 없음 (지우지 못해도 사이트에는 영향 없음)
  try { await d1Query(s, c, dbId, [{ sql: `DROP TABLE IF EXISTS ${STATE_TABLE}` }]); } catch { /* 그대로 둠 */ }
  return { deployed: version };
}

const ACTIONS = { check: doCheck, db: doDb, bucket: doBucket, start: doStart, upload: doUpload, deploy: doDeploy };

// ---------- 요청 처리 ----------
const SEC = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...SEC, 'Content-Type': 'application/json; charset=utf-8' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const s = setup(env, url);
    // 설치가 끝났는지 브라우저가 확인하는 주소 (사이트로 바뀌면 이 응답이 사라짐)
    if (url.pathname === '/__install/ping') return json({ installer: true });
    if (url.pathname.startsWith('/__install/')) {
      // 정해 둔 이름만 (객체에 원래 있는 이름(constructor·toString 등)으로 엉뚱한 함수가 불리지 않게)
      const name = url.pathname.slice('/__install/'.length);
      const action = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
      if (!action) return json({ error: '알 수 없는 요청' }, 404);
      const origin = request.headers.get('Origin');
      if (request.method !== 'POST' || (origin && origin !== url.origin) || !/^application\/json/.test(request.headers.get('Content-Type') || '')) {
        return json({ error: '잘못된 요청' }, 400);
      }
      let body = {};
      try { body = await request.json(); } catch { /* 빈 요청 */ }
      try {
        return json(await action(s, body || {}));
      } catch (e) {
        if (e instanceof RetryError) return json({ error: e.message + ' 잠시 후 다시 시도하세요.' }, 503);
        if (e instanceof InstallError) return json({ error: e.message }, 400);
        console.error(e && e.stack || e); // 토큰은 오류 내용에 들어가지 않음
        return json({ error: '설치 중 알 수 없는 오류가 났습니다. 잠시 후 다시 시도하세요.' }, 500);
      }
    }
    if (url.pathname !== '/') return new Response(null, { status: 302, headers: { ...SEC, Location: '/' } });
    const nonce = toHex(crypto.getRandomValues(new Uint8Array(16)));
    return new Response(page(s, nonce), {
      headers: {
        ...SEC, 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
      },
    });
  },
};

// ---------- 설치 화면 ----------
const esc = (x) => String(x).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[ch]);

function page(s, nonce) {
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>개인 홈페이지 설치 도우미</title>
<style>
  :root { --accent: #7044c4; --line: #ddd; --soft: #f6f4fa; --text: #222; --sub: #666; --bg: #fff; --ng: #b3261e; --ok: #1b7f3b; }
  @media (prefers-color-scheme: dark) { :root { --line: #3a3a3a; --soft: #23212a; --text: #eee; --sub: #aaa; --bg: #161616; --ng: #ff8a80; --ok: #7bd88f; --accent: #b79cf0; } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.7 -apple-system, "Segoe UI", "Malgun Gothic", sans-serif; }
  main { max-width: 640px; margin: 40px auto; padding: 0 16px; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  h2 { font-size: 16px; margin: 28px 0 8px; }
  .hint { color: var(--sub); font-size: 13px; }
  .box { background: var(--soft); border-radius: 8px; padding: 14px 16px; margin: 14px 0; }
  .warn { border-left: 4px solid var(--ng); }
  label { display: block; font-weight: 600; margin: 14px 0 4px; }
  input { width: 100%; padding: 9px 10px; font: inherit; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--text); }
  button { margin-top: 14px; padding: 9px 18px; font: inherit; font-weight: 600; border: 0; border-radius: 6px; background: var(--accent); color: #fff; cursor: pointer; }
  button:disabled { opacity: .5; cursor: default; }
  ul.check { list-style: none; padding: 0; margin: 8px 0; }
  ul.check li::before { content: "✓ "; color: var(--ok); font-weight: 700; }
  code { background: rgba(127,127,127,.15); padding: 1px 5px; border-radius: 4px; }
  .bar { height: 8px; background: var(--line); border-radius: 4px; overflow: hidden; margin-top: 14px; }
  .bar > span { display: block; height: 100%; width: 0; background: var(--accent); transition: width .3s; }
  .error { color: var(--ng); font-weight: 600; white-space: pre-wrap; }
  #status { white-space: pre-wrap; overflow-wrap: anywhere; }
  #key-url { overflow-wrap: anywhere; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main id="app" data-script="${esc(s.script)}">
  <h1>개인 홈페이지 설치 도우미</h1>
  <p class="hint">이 Worker 를 글러+겜덕후를 위한 개인 홈페이지로 바꿉니다. 설치가 끝나면 이 화면은 사라지고 사이트가 열립니다.</p>
  ${s.script ? `<div class="box">사이트 이름: <b>${esc(s.script)}</b><br>
    <span class="hint">만들어지는 저장소: D1 데이터베이스 <code>${esc(s.script)}</code> · R2 사진 저장소 <code>${esc(s.script)}-images</code></span></div>`
    : s.tooLong ? `<div class="box warn">${esc(TOO_LONG)}</div>`
    : `<div class="box warn">이 화면은 Worker 의 <b>workers.dev 주소</b>(https://이름.계정.workers.dev)로 열어야 설치할 수 있습니다.<br>
    대시보드에서 코드를 붙여넣고 <b>[배포]</b>를 누른 뒤, <b>[방문]</b> 버튼으로 연 주소인지 확인하세요. (<b>&lt;/&gt; 코드 편집</b> 화면 오른쪽 미리보기에서는 설치하지 마세요)</div>`}

  <section id="step-check">
    <h2>1. 연결 확인</h2>
    <label for="token">API 토큰</label>
    <input id="token" type="password" autocomplete="off" spellcheck="false" placeholder="만들어 둔 API 토큰을 붙여넣으세요">
    <p class="hint">토큰은 이 화면에 저장되지 않습니다. 설치가 끝나면 사이트의 비밀값(원버튼 업데이트용)으로만 보관됩니다.</p>
    <div id="account-box" hidden>
      <label for="account">계정 ID (Account ID)</label>
      <input id="account" autocomplete="off" spellcheck="false" placeholder="하이픈 없는 영문·숫자 32자">
      <p class="hint">토큰으로 계정을 자동으로 찾지 못했습니다. 대시보드 왼쪽 메뉴의 <b>◇ 컴퓨트 → Workers 및 Pages</b> 화면 오른쪽(좁은 화면에서는 아래쪽) <b>계정 세부 정보</b>에서 Account ID 를 복사해 넣어 주세요.</p>
    </div>
    <button type="button" id="btn-check" ${s.script ? '' : 'disabled'}>연결 확인</button>
    <p id="check-msg" class="error" hidden></p>
  </section>

  <section id="step-install" hidden>
    <h2>2. 설치</h2>
    <ul class="check" id="check-list"></ul>
    <p class="hint">설치는 몇 분 걸릴 수 있습니다. 끝날 때까지 이 창을 닫지 마세요. 중간에 실패해도 [설치]를 다시 누르면 이어서 합니다.</p>
    <button type="button" id="btn-install">설치</button>
    <div class="bar" id="bar" hidden><span></span></div>
    <p id="status" aria-live="polite"></p>
    <p id="install-msg" class="error" hidden></p>
    <div id="key-box" hidden>
      <p><code id="key-url"></code></p>
      <button type="button" id="btn-copy">주소 복사</button>
      <p id="copy-msg" class="hint" aria-live="polite"></p>
    </div>
  </section>
</main>
<script nonce="${nonce}">
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var info = null;   // 연결 확인 결과
  var busy = false, pageKey = '';
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function say(t) { $('status').textContent = t; }
  function showErr(el, msg) { el.textContent = msg; el.hidden = !msg; }
  function progress(done, total) { $('bar').hidden = false; $('bar').firstElementChild.style.width = Math.round(done / total * 100) + '%'; }
  function li(text) { var x = document.createElement('li'); x.textContent = text; return x; }
  function creds() { return { token: $('token').value, accountId: $('account').value || (info && info.accountId) || '' }; }

  // 서버에 요청. 잠깐의 실패(연결 끊김·혼잡 = 503)는 3초 → 6초 → 12초 … 기다렸다가 다시 시도
  function call(action, body, tries, attempt) {
    tries = tries || 3; attempt = attempt || 0;
    var data = Object.assign(creds(), body || {});
    return fetch('/__install/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (j) {
        if (res.ok) return j;
        var err = new Error(j.error || ('서버 응답 ' + res.status));
        err.retry = res.status >= 500 || res.status === 429;
        throw err;
      });
    }, function () {
      var err = new Error('사이트에 연결하지 못했습니다.');
      err.retry = true;
      throw err;
    }).catch(function (err) {
      if (err.retry && tries > 1) {
        return wait(3000 * Math.pow(2, attempt)).then(function () { return call(action, body, tries - 1, attempt + 1); });
      }
      if (err.resent === undefined) err.resent = attempt > 0;
      throw err;
    });
  }

  // 요청 하나에 10초까지만 기다림 (대답 없는 요청 하나에 확인이 멈추지 않게)
  function get(path) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, 10000);
    return fetch(path, { cache: 'no-store', signal: ctl.signal }).then(function (r) {
      return r.text().then(function (t) { return { ok: r.ok, redirected: r.redirected, text: t }; });
    }).then(function (x) { clearTimeout(timer); return x; }, function (e) { clearTimeout(timer); throw e; });
  }
  // 사이트로 바뀌었는지: 설치 도우미의 대답이 사라지고, 새 사이트의 관리자 비밀번호 화면이 실제로 열려야 바뀐 것
  // (Cloudflare 오류 페이지처럼 엉뚱한 응답은 바뀐 것으로 보지 않음. 이 화면은 D1 이 연결돼야 열림)
  function switched() {
    return get('/__install/ping').then(function (p) {
      var j = null;
      try { j = JSON.parse(p.text); } catch (e) { /* 설치 도우미의 대답이 아님 */ }
      if (j && j.installer) return false;
      // 넘겨진 응답(설치 도우미, 또는 비밀번호를 이미 정한 사이트는 / 로 넘김)은 바뀐 것으로 보지 않음
      // 표시 글자는 쪼개 둠: 이 스크립트가 든 설치 도우미 화면에 그대로 나오지 않게
      return get('/install').then(function (r) {
        return r.ok && !r.redirected && r.text.indexOf('action="/ins' + 'tall"') >= 0 && r.text.indexOf('name="pass' + 'word2"') >= 0;
      });
    }).catch(function () { return false; });
  }
  function waitSwitch(left) {
    return switched().then(function (ok) {
      if (ok) return true;
      if (left <= 0) return false;
      return wait(3000).then(function () { return waitSwitch(left - 1); });
    });
  }

  $('btn-check').addEventListener('click', function () {
    if (busy) return;
    busy = true; $('btn-check').disabled = true; showErr($('check-msg'), '');
    call('check').then(function (r) {
      if (r.needAccount) { $('account-box').hidden = false; $('account').focus(); return; }
      info = r;
      var list = $('check-list'); list.textContent = '';
      list.appendChild(li('API 토큰과 권한 (Workers · D1 · R2)'));
      list.appendChild(li('설치할 버전 ' + r.version + ' — 제작자 서명 확인됨'));
      list.appendChild(li('만들 저장소: D1 ' + r.db + ' · R2 ' + r.bucket));
      $('step-install').hidden = false;
      $('token').readOnly = true; $('account').readOnly = true;
    }).catch(function (e) {
      showErr($('check-msg'), e.message);
    }).then(function () { busy = false; $('btn-check').disabled = !!info; });
  });

  function guard(e) { e.preventDefault(); e.returnValue = ''; }

  $('btn-copy').addEventListener('click', function () {
    var url = $('key-url').textContent;
    Promise.resolve().then(function () { return navigator.clipboard.writeText(url); }).then(function () {
      $('copy-msg').textContent = '복사했습니다. 메모장 등에 붙여 두세요.';
    }, function () {
      $('copy-msg').textContent = '복사하지 못했습니다. 위 주소를 직접 선택해 복사해 주세요.';
    });
  });

  $('btn-install').addEventListener('click', function () {
    if (busy || !info) return;
    if (!confirm('설치를 시작할까요?\\n\\n몇 분 걸릴 수 있습니다. 끝날 때까지 이 창을 닫지 마세요.')) return;
    busy = true; $('btn-install').disabled = true; showErr($('install-msg'), '');
    window.addEventListener('beforeunload', guard);
    var dbId = '', bucket = '', job = null;
    // 이 창에서 [설치]를 다시 눌러도 처음 만든 열쇠를 그대로 씀 (앞 시도가 실제로 배포됐다면 사이트 D1 에는 그 열쇠가 있음)
    if (!pageKey) crypto.getRandomValues(new Uint8Array(16)).forEach(function (n) { pageKey += (n < 16 ? '0' : '') + n.toString(16); });
    var key = pageKey;
    // 같은 주소가 곧 사이트가 되므로, /install 이 새로고침·창 닫기 뒤에도 열쇠를 찾게 맡겨 둠 (시크릿 창 등에선 못 씀)
    try { localStorage.setItem('install-key', key); } catch (x) { /* 화면의 주소로 대신 */ }
    say('D1 데이터베이스 준비 중…'); progress(0, 1);
    call('db').then(function (r) {
      dbId = r.dbId;
      say('R2 사진 저장소 준비 중…');
      return call('bucket', { dbId: dbId });
    }).then(function (r) {
      bucket = r.bucket;
      say('설치 파일 확인 중… (제작자 서명 확인)');
      return call('start');
    }).then(function (r) {
      job = r;
      var i = 0, total = r.chunks.length;
      function next() {
        if (i >= total) return Promise.resolve();
        say('파일 올리는 중… (' + (i + 1) + ' / ' + total + ')');
        return call('upload', { jwt: job.jwt, commit: job.commit, chunk: job.chunks[i] }, 5).then(function (u) {
          if (u.completion) job.completion = u.completion;
          i += 1; progress(i, total + 1); return next();
        });
      }
      return next();
    }).then(function () {
      if (!job.completion) throw new Error('Cloudflare 가 파일 올리기 완료를 확인해 주지 않았습니다. [설치]를 다시 눌러 주세요.');
      say('배포하는 중…');
      return call('deploy', { version: job.version, completion: job.completion, dbId: dbId, bucket: bucket, key: key }, 3).then(function (r) {
        // 이번에 고른 버전을 배포했다는 대답이 아니면 결과를 확신할 수 없음
        if (!r || r.deployed !== job.version) { var e = new Error('deployed'); e.maybe = true; throw e; }
      }, function (e) {
        // 배포는 됐는데 응답만 끊긴 경우: 다시 보낸 요청이 실패해도 사이트로 바뀌었는지 먼저 확인
        if (!e.resent) throw e;
        return waitSwitch(10).then(function (ok) { if (!ok) { e.maybe = true; throw e; } });
      });
    }).then(function () {
      progress(1, 1);
      say('사이트가 열리기를 기다리는 중…');
      return waitSwitch(40);
    }).then(function (ok) {
      if (ok) {
        window.removeEventListener('beforeunload', guard);
        say('설치를 마쳤습니다. 관리자 비밀번호를 정하는 화면으로 이동합니다.');
        setTimeout(function () { location.href = '/install#' + key; }, 1500);
      } else {
        // 창 닫기 경고는 켜 둠 (이 주소를 잃으면 관리자 비밀번호를 정하기 어려움)
        say('배포는 끝났지만 사이트가 아직 열리지 않았습니다. 1~2분 뒤 아래 주소로 접속해 주세요. 관리자 비밀번호를 정할 때 필요한 주소이니 이 창을 닫기 전에 꼭 복사해 두세요.');
        showKey();
      }
    }).catch(function (e) {
      busy = false; $('btn-install').disabled = false; $('bar').hidden = true; say('');
      if (e.maybe) {
        showErr($('install-msg'), '배포가 됐을 수도 있습니다. 1~2분 뒤 아래 주소로 접속해 보시고, 설치 도우미가 다시 나오면 [설치]를 다시 누르세요. 이 주소는 관리자 비밀번호를 정할 때 필요하니 창을 닫기 전에 꼭 복사해 두세요.');
        showKey();
        return;
      }
      // 앞 시도에서 보여 준 주소가 있으면 그 주소와 창 닫기 경고는 그대로 둠 (같은 열쇠라 여전히 쓸 수 있음)
      if ($('key-box').hidden) window.removeEventListener('beforeunload', guard);
      showErr($('install-msg'), '설치하지 못했습니다.\\n' + e.message);
    });

    function showKey() {
      $('key-url').textContent = location.origin + '/install#' + key;
      $('copy-msg').textContent = '';
      $('key-box').hidden = false;
    }
  });
})();
</script>
</body>
</html>`;
}
