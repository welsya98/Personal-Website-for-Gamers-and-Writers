// 원버튼 업데이트: GitHub 의 새 릴리스를 받아 이 Worker 에 스스로 다시 배포
// check → start → upload(묶음마다) → deploy. 무료 요금제 CPU 10ms 안에 들도록 요청을 작게 쪼갬
import { h, getSetting, setSetting, upsertStmt } from './lib.js';
import { csrfOk, json } from './security.js';
import { VERSION, RELEASE_REPO, RELEASE_PUBLIC_KEY } from './version.js';
import { verifySignature, sha256Hex, compareVersions, checkManifest, notesToHtml, NOTES_MAX } from './release.js';

import { recordError } from './errors.js';


const JOB_KEY = 'update_job';
const HISTORY_KEY = 'update_history';
const NOTICE_KEY = 'update_notice';
const DISMISS_KEY = 'update_notice_dismissed';
const NOTICE_EVERY = 12 * 3600e3;
const ROLLBACK_KEY = 'update_rollback';
const MANIFEST_KEY = 'update_manifest';
// 요청 하나의 CPU 시간이 바이트·파일 수에 비례하므로 묶음을 작게
const CHUNK_BYTES = 96 * 1024;
const CHUNK_FILES = 8;
const KEEP_BINDINGS = ['plain_text', 'secret_text', 'd1', 'r2_bucket'];

export const GUIDE_URL = `https://github.com/${RELEASE_REPO}#업데이트-설정에--표시가-있어요`;

class UpdateError extends Error {}
class RetryError extends UpdateError {}

const INVISIBLE = /[\s\u00ad\u180e\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g;
const LOCAL = /^(localhost|127\.0\.0\.1)$/;

// 보안: 서명 열쇠·주소를 바꾸는 값(RELEASE_PUBLIC_KEY, UPDATE_*)은 시험용이라 localhost 에서만 받아들임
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
  s.why = {};
  if (!/^[0-9a-f]{32}$/i.test(s.accountId)) {
    s.missing.push('accountId');
    const extra = s.accountId.replace(/[0-9a-f]/gi, '');
    s.why.accountId = !rawAccount.trim() ? '값이 비어 있습니다'
      : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.accountId)
        ? '데이터베이스 ID(하이픈이 들어간 36자)가 들어 있습니다. 대시보드의 계정 ID(Account ID, 하이픈 없는 32자)를 넣으세요'
      : `형식이 맞지 않습니다: 지금 ${[...s.accountId].length}자${extra ? ', 영문 a~f·숫자가 아닌 글자 포함' : ''}`
        + ' (영문 a~f·숫자 32자여야 함)';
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
const transient = (status) => status === 429 || status >= 500;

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

// 두 파일 사이에 새 릴리스가 나오면 섞일 수 있어, 서명이 안 맞으면 한 번 더 받아 봄
async function latestManifest(s) {
  const base = `${s.github}/${RELEASE_REPO}/releases/latest/download/`;
  for (let attempt = 0; ; attempt++) {
    const [bytes, sig] = await Promise.all([
      ghGet(base + 'update.json', '새 버전 정보'),
      ghGet(base + 'update.json.sig', '서명 파일')
    ]);
    if (!bytes) return null;
    if (!sig) throw new UpdateError('최신 릴리스에 서명 파일(update.json.sig)이 없습니다. 제작자가 서명을 올리기 전일 수 있습니다.');
    // ignoreBOM: 서명은 받은 바이트 그대로에 대한 것이라 되돌려도 같아야 함
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    const sigText = new TextDecoder().decode(sig);
    try { return { m: await checkedManifest(s, text, sigText), text, sig: sigText }; } catch (e) {
      if (attempt >= 1 || !(e instanceof UpdateError) || !e.badSignature) throw e;
    }
  }
}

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

// notes.md 를 먼저 씀: GitHub API 는 IP당 한도가 있어 Cloudflare 에서 자주 막힘
const notesOf = (body, url) => {
  try {
    const html = notesToHtml(body);
    return html ? { body: body.slice(0, NOTES_MAX), html, url } : null;
  } catch { return null; }
};
async function latestNotes(s) {
  const releaseUrl = `https://github.com/${RELEASE_REPO}/releases/latest`;
  try {
    const file = await ghGet(`${s.github}/${RELEASE_REPO}/releases/latest/download/notes.md`, '바뀐 점');
    if (file) {
      return notesOf(new TextDecoder().decode(file), releaseUrl);
    }
  } catch { /* 아래 API 로 */ }
  try {
    const r = await fetch(`${s.githubApi}/repos/${RELEASE_REPO}/releases/latest`, {
      headers: { 'User-Agent': 'site-updater', Accept: 'application/vnd.github+json' }
    });
    if (!r.ok) { console.error(`릴리스 설명을 받지 못함 (GitHub API 응답 ${r.status})`); return null; }
    const j = await r.json();
    return notesOf(String(j.body || ''), String(j.html_url || releaseUrl));
  } catch {
    return null;
  }
}

async function cf(s, path, init = {}, bearer = s.token) {
  let res;
  try {
    res = await fetch(s.cfApi + path, {
      ...init,
      headers: { Authorization: `Bearer ${bearer}`, ...(init.headers || {}) }
    });
  } catch {
    throw new RetryError('Cloudflare 에 연결하지 못했습니다.');
  }
  let j = null;
  try { j = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok || !j || j.success === false) {
    // 파일 올리기는 임시 열쇠(jwt)로 함 → 거절되면 올리기 시간이 지난 것
    if ((res.status === 401 || res.status === 403) && bearer !== s.token)
      throw new UpdateError('파일 올리기 시간이 지났습니다. 처음부터 다시 시도하세요.');
    if (res.status === 401 || res.status === 403)
      throw new UpdateError('Cloudflare API 토큰이 맞지 않거나 권한이 부족합니다. 토큰에 "Workers Scripts: Edit" 권한이 있는지 확인하세요.');
    if (transient(res.status)) throw new RetryError(`Cloudflare 가 잠시 요청을 받지 않습니다 (응답 ${res.status}).`);
    const msg = j && Array.isArray(j.errors) && j.errors[0]
      ? `${j.errors[0].message} (${j.errors[0].code})`
      : `응답 ${res.status}`;
    throw new UpdateError('Cloudflare 가 요청을 거절했습니다: ' + msg);
  }
  return j.result;
}

// Cloudflare 파일 구분값. 앞 32자리는 예전에 파일 종류 없이 올린 값이라 다시 쓰지 않음 (뒤 32자리)
const cfKey = (a) => a.cf || a.sha256.slice(32, 64);

export const isUpdate = (x) => x.to !== 'rollback' && x.from !== x.to;

// 파일 종류가 틀리면 nosniff 때문에 브라우저가 CSS·JS 를 쓰지 않음
const TYPES = {
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', map: 'application/json', txt: 'text/plain; charset=utf-8', html: 'text/html; charset=utf-8',
  xml: 'text/xml; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/vnd.microsoft.icon',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
};
const contentType = (path) => TYPES[(/\.([a-z0-9]+)$/i.exec(path) || [])[1]?.toLowerCase()]
  || 'application/octet-stream';

export async function loadJob(env) {
  try { return JSON.parse((await getSetting(env, JOB_KEY)) || 'null'); } catch { return null; }
}
const saveJob = (env, job) => setSetting(env, JOB_KEY, job ? JSON.stringify(job) : '');

export async function history(env) {
  let v;
  try { v = JSON.parse((await getSetting(env, HISTORY_KEY)) || '[]'); } catch { return []; }
  if (!Array.isArray(v)) return [];
  return v.filter((x, i) => !(i > 0 && x && v[i - 1]
    && x.from === v[i - 1].from && x.to === v[i - 1].to && x.prev === v[i - 1].prev
    && !x.manual && x.to !== 'rollback'));
}

// 작업 기록이 jobRaw 그대로일 때만 기록 (한 묶음 = 한 트랜잭션 → 겹쳐도 한 번만)
async function recordDeploy(env, jobRaw, job) {
  const hist = await history(env);
  hist.unshift({ from: job.from, to: job.version, at: Date.now(), prev: job.prev });
  const still = `EXISTS (SELECT 1 FROM settings WHERE k = '${JOB_KEY}' AND v = ?)`;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO settings (k, v) SELECT '${HISTORY_KEY}', ? WHERE ${still} ON CONFLICT(k) DO UPDATE SET v = excluded.v`)
      .bind(JSON.stringify(hist.slice(0, 10)), jobRaw),
    env.DB.prepare(`UPDATE settings SET v = '' WHERE k = '${MANIFEST_KEY}' AND ${still}`).bind(jobRaw),
    env.DB.prepare(`UPDATE settings SET v = '' WHERE k = '${JOB_KEY}' AND v = ?`).bind(jobRaw),
  ]);
}

// ---------- 요청 처리 ----------

export async function updateApi(c, action) {
  if (!c.session.admin) return json({ error: '로그인이 필요합니다.' }, 403);
  if (action === 'version') return json({ version: VERSION });
  if (c.request.method !== 'POST') return json({ error: '잘못된 요청' }, 405);
  if (!(await csrfOk(c.session, c.request.headers.get('X-CSRF-Token'))))
    return json({ error: '보안 토큰이 만료되었습니다. 페이지를 새로고침하세요.' }, 400);
  let body = {};
  try { body = await c.request.json(); } catch { /* 본문 없음 */ }
  if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  const s = updateSetup(c.env, c.url);
  try {
    if (action === 'check') return json(await doCheck(c, s));
    if (action === 'dismiss') return json(await doDismiss(c, body));
    if (s.missing.length)
      return json({ error: '업데이트 설정이 끝나지 않았습니다. 이 화면의 안내를 먼저 따라 주세요.' }, 400);
    if (action === 'start') return json(await doStart(c, s, body));
    if (action === 'upload') return json(await doUpload(c, s, body));
    if (action === 'deploy') return json(await doDeploy(c, s, body));
    if (action === 'rollback') return json(await doRollback(c, s));
    return json({ error: '알 수 없는 요청' }, 404);
  } catch (e) {
    if (e instanceof RetryError) return json({ error: e.message + ' 잠시 후 다시 시도하세요.' }, 503);
    if (e instanceof UpdateError) return json({ error: e.message }, 400);
    console.error(e && e.stack || e);
    await recordError(c.env, c.url, e);
    return json({ error: '업데이트 중 오류가 났습니다. 사이트는 예전 버전 그대로입니다. 잠시 후 다시 시도하세요.' }, 500);
  }
}

async function doCheck(c, s) {
  const out = { current: VERSION, missing: s.missing };
  if (!s.publicKey) return out;
  await setSetting(c.env, MANIFEST_KEY, '');
  const [got, notes] = await Promise.all([latestManifest(s), latestNotes(s)]);
  const m = got && got.m;
  if (!m) return { ...out, latest: null };
  const newer = compareVersions(m.version, VERSION) > 0;
  // 서명째 적어 둠: 설치 시작 때 서명을 다시 확인하므로 DB 값이 바뀌어도 안전
  if (newer) await setSetting(c.env, MANIFEST_KEY, JSON.stringify({ text: got.text, sig: got.sig }));
  return { ...out, latest: m.version, newer, older: compareVersions(m.version, VERSION) < 0, notes };
}

async function doStart(c, s, body = {}) {
  let m = null;
  try {
    const saved = JSON.parse((await getSetting(c.env, MANIFEST_KEY)) || 'null');
    if (saved && typeof saved.text === 'string' && typeof saved.sig === 'string')
      m = await checkedManifest(s, saved.text, saved.sig);
  } catch { m = null; /* 아래에서 새로 받아 확인 */ }
  const reinstall = body.reinstall === true;
  if (!m || reinstall) m = (await latestManifest(s) || {}).m || null;
  const cmp = m ? compareVersions(m.version, VERSION) : -1;
  if (!(cmp > 0 || (reinstall && cmp === 0))) throw new UpdateError('설치할 새 버전이 없습니다.');
  const manifest = {};
  for (const a of m.assets) manifest[a.path] = { hash: cfKey(a), size: a.size };
  const r = await cf(s,
    `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}/assets-upload-session`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manifest }),
  });
  const byHash = new Map(m.assets.map((a) => [cfKey(a), a]));
  const need = [...new Set((r.buckets || []).flat())].map((hh) => byHash.get(hh)).filter(Boolean);
  const chunks = [];
  let cur = []; let bytes = 0;
  for (const a of need) {
    if (cur.length && (bytes + a.size > CHUNK_BYTES || cur.length >= CHUNK_FILES)) {
      chunks.push(cur); cur = []; bytes = 0;
    }
    cur.push([a.path, a.sha256, cfKey(a)]);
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
  if (!Number.isInteger(i) || i < 0 || i >= job.chunks.length || i > job.next)
    throw new UpdateError('올릴 묶음 번호가 올바르지 않습니다.');
  const form = new FormData();
  for (const [path, sha, key] of job.chunks[i]) {
    const url = `${s.raw}/${RELEASE_REPO}/${job.commit}/site/public${path.split('/').map(encodeURIComponent).join('/')}`;
    const bytes = await ghGet(url, path);
    if (!bytes) throw new UpdateError(`GitHub 에 파일이 없습니다 (${path}).`);
    // 보안: 지문이 update.json(서명됨)과 같아야만 올림
    if ((await sha256Hex(bytes)) !== sha) throw new UpdateError(`받은 파일의 지문이 맞지 않아 중단했습니다 (${path}).`);
    form.append(key, new Blob([bytes.toBase64()], { type: contentType(path) }), key);
  }
  const r = await cf(s, `/accounts/${s.accountId}/workers/assets/upload?base64=true`,
    { method: 'POST', body: form }, job.jwt);
  job.next = Math.max(job.next, i + 1);
  if (r && r.jwt) job.completion = r.jwt;
  await saveJob(c.env, job);
  return { next: job.next };
}

async function doDeploy(c, s, body = {}) {
  const job = await loadJob(c.env);
  // 응답을 못 받아 다시 보낸 요청: 새 코드가 이미 기록했으면 성공으로 (이 화면이 설치하던 버전일 때만)
  if (!job) {
    const last = (await history(c.env))[0];
    if (last && !last.manual && last.to === VERSION && (body || {}).version === VERSION
      && Date.now() - last.at < 10 * 60e3) return { deployed: VERSION };
  }
  if (!job || job.next < job.chunks.length)
    throw new UpdateError('파일을 다 올리지 않았습니다. 처음부터 다시 시도하세요.');
  if (!job.completion)
    throw new UpdateError('Cloudflare 가 파일 올리기 완료를 확인해 주지 않았습니다. 처음부터 다시 시도하세요.');
  const code = await ghGet(`${s.github}/${RELEASE_REPO}/releases/download/v${job.version}/worker.js`, '서버 코드');
  if (!code) throw new UpdateError('릴리스에 서버 코드(worker.js)가 없습니다.');
  if ((await sha256Hex(code)) !== job.worker.sha256)
    throw new UpdateError('받은 서버 코드의 지문이 맞지 않아 중단했습니다.');
  const metadata = {
    main_module: 'worker.js',
    compatibility_date: job.compat,
    assets: { jwt: job.completion, config: job.headers ? { _headers: job.headers } : {} },
    keep_bindings: KEEP_BINDINGS,
    // 코드를 통째로 올리면 Cloudflare 가 로그 설정을 꺼 버리므로 매번 켬
    observability: { enabled: true },
  };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.js', new Blob([code], { type: 'application/javascript+module' }), 'worker.js');
  // 배포 뒤 기록 전에 끊겨 다시 온 요청: 또 배포하지 않고 기록만 남김 (되돌릴 곳을 잃지 않게)
  const resumed = job.deployingAt && job.version === VERSION && job.from && job.from !== VERSION;
  if (!resumed) {
    // 재시도면 처음 적은 "업데이트 전 버전"을 덮어쓰지 않음 (이미 새 버전일 수 있음)
    if (!(job.deployingAt && job.prev)) {
      job.prev = await currentVersionId(s);
      job.from = VERSION;
    }
    job.deployingAt = Date.now();
    await saveJob(c.env, job);
    await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}`,
      { method: 'PUT', body: form });
  }
  await recordDeploy(c.env, JSON.stringify(job), job);
  return { deployed: job.version };
}

async function currentVersionId(s) {
  const r = await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}/deployments`);
  const latest = r && Array.isArray(r.deployments) && r.deployments[0];
  const v = latest && Array.isArray(latest.versions)
    && [...latest.versions].sort((a, b) => (b.percentage || 0) - (a.percentage || 0))[0];
  return (v && v.version_id) || '';
}

async function doRollback(c, s) {
  const hist = await history(c.env);
  const last = hist.find(isUpdate);
  if (!last || !last.prev) throw new UpdateError('되돌릴 업데이트 기록이 없습니다.');
  if (last.from === VERSION) throw new UpdateError(`이미 업데이트 전 버전(${last.from})입니다.`);
  if (last.to !== VERSION)
    throw new UpdateError(`지금 버전(${VERSION})은 마지막 업데이트로 설치한 버전(${last.to})이 아니라 되돌릴 수 없습니다.`);
  await setSetting(c.env, ROLLBACK_KEY, JSON.stringify({ to: last.from, at: Date.now() }));
  await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}/deployments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ strategy: 'percentage', versions: [{ version_id: last.prev, percentage: 100 }] }),
  });
  hist.unshift({ from: VERSION, to: 'rollback', back: last.from, at: Date.now() });
  // 예전 코드는 버전 내림을 스스로 적지 않으므로 code_version 을 여기서 적음
  await c.env.DB.batch([
    upsertStmt(c.env, HISTORY_KEY, JSON.stringify(hist.slice(0, 10))),
    upsertStmt(c.env, 'code_version', last.from),
  ]);
  return { rolledBack: last.from };
}

// ---------- 버전이 바뀐 뒤 첫 요청 ----------

export async function noteVersionChange(env, prevVersion) {
  let rb = null;
  try { rb = JSON.parse((await getSetting(env, ROLLBACK_KEY)) || 'null'); } catch { rb = null; }
  const rolling = rb && Date.now() - rb.at < 10 * 60e3;
  // 배포가 퍼지는 동안 예전·새 코드가 번갈아 요청을 받으므로, 10분 안의 버전 내림은 적지 않음
  if (rolling) {
    if (rb.to !== VERSION) return;
  } else if (prevVersion && compareVersions(VERSION, prevVersion) <= 0) {
    const last = (await history(env))[0];
    if (last && Date.now() - last.at < 10 * 60e3) return;
    const j = await loadJob(env);
    if (j && j.deployingAt && Date.now() - j.deployingAt < 10 * 60e3) return;
  }
  // 한 묶음(트랜잭션)으로 저장. 동시 요청 중 첫 문장에서 표(tok)를 잡은 하나만 나머지를 실행 (문장 순서 중요)
  const job = await loadJob(env);
  const deploying = job && job.version === VERSION && job.deployingAt
    && Date.now() - job.deployingAt < 10 * 60e3;
  const byButton = deploying || rolling;
  const hist = byButton ? [] : await history(env);
  const tok = crypto.randomUUID();
  const mine = "(SELECT v FROM settings WHERE k = 'version_claim') = ?";
  const setIfMine = (k, v) => env.DB
    .prepare(`INSERT INTO settings (k, v) SELECT ?, ? WHERE ${mine} ON CONFLICT(k) DO UPDATE SET v = excluded.v`)
    .bind(k, v, tok);
  const stmts = [
    env.DB.prepare(`INSERT INTO settings (k, v) SELECT 'version_claim', ? WHERE (SELECT v FROM settings WHERE k = 'code_version') IS NOT ?
        ON CONFLICT(k) DO UPDATE SET v = excluded.v`).bind(tok, VERSION),
    env.DB.prepare(`INSERT INTO settings (k, v) VALUES ('code_version', ?)
        ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE v IS NOT excluded.v`).bind(VERSION),
    env.DB.prepare(`DELETE FROM settings WHERE k IN ('submit_tok', 'submit_post') AND ${mine}`).bind(tok),
    setIfMine(NOTICE_KEY, ''),
  ];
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
  if (won && deploying && job.from && job.from !== VERSION) await recordDeploy(env, JSON.stringify(job), job);
}

// ---------- 새 버전 알림 ----------

// 알림은 안내일 뿐이라 서명은 확인하지 않음 (설치 때 확인)
async function refreshNotice(env, url, prev) {
  const s = updateSetup(env, url);
  let latest = prev.latest || '';
  let at = Date.now();
  try {
    const res = await fetch(`${s.github}/${RELEASE_REPO}/releases/latest`,
      { method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': 'site-updater' } });
    const m = /\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec(res.headers.get('location') || '');
    if (m) latest = m[1];
    else if (res.status !== 404) at -= NOTICE_EVERY - 3600e3;
  } catch {
    at -= NOTICE_EVERY - 3600e3;
  }
  await setSetting(env, NOTICE_KEY, JSON.stringify({ at, latest }));
}

export function updateNotice(c) {
  let n = {};
  try { n = JSON.parse(c.site.updateNotice || '{}') || {}; } catch { /* 처음 */ }
  if (!(Date.now() - (n.at || 0) < NOTICE_EVERY)) {
    const job = refreshNotice(c.env, c.url, n).catch((e) => console.error(e && e.stack || e));
    if (c.ctx && c.ctx.waitUntil) c.ctx.waitUntil(job);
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

async function doDismiss(c, body) {
  const v = String(body.version || '');
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw new UpdateError('버전이 올바르지 않습니다.');
  await setSetting(c.env, DISMISS_KEY, v);
  return { dismissed: v };
}
