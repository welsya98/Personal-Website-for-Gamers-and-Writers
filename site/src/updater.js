// 원버튼 업데이트: 관리자 페이지에서 GitHub 의 새 릴리스를 받아 이 사이트(Cloudflare Worker)에 스스로 다시 배포
//
// 순서 (관리자 브라우저가 아래 요청을 차례로 보냄 — 무료 요금제의 "요청 하나당 CPU 10ms" 안에 들도록 작게 쪼갬)
//   1. check   : 최신 릴리스의 update.json 과 서명(.sig)을 받아 확인 → 새 버전이 있는지 알려 줌
//   2. start   : 다시 확인한 뒤 Cloudflare 에 "정적 파일 올리기" 세션을 열고, 올릴 파일을 작은 묶음으로 나눔
//   3. upload  : 묶음 하나씩 — GitHub 에서 파일을 받아 지문(SHA-256)이 update.json 과 같은지 확인한 뒤 Cloudflare 에 올림
//   4. deploy  : 서버 코드(worker.js)도 지문을 확인한 뒤, 올린 정적 파일과 함께 배포 (DB·사진 연결과 비밀값은 그대로 유지)
//   rollback   : Cloudflare 에 남아 있는 직전 배포로 되돌림
// 배포(4) 전까지는 실제 사이트에 아무 영향이 없음 → 중간에 실패해도 사이트는 예전 버전 그대로
//
// 필요한 설정 (사이트 주인이 Cloudflare 에서 한 번)
//   CF_API_TOKEN  (비밀값) : "Workers Scripts: Edit" 권한만 준 API 토큰
//   CF_ACCOUNT_ID (변수)   : Cloudflare 계정 ID
//   CF_WORKER_NAME(변수, 선택) : 이 사이트의 Worker 이름. 비우면 *.workers.dev 주소에서 알아냄
import { h, getSetting, setSetting, csrfOk, baseHeaders } from './lib.js';
import { VERSION, RELEASE_REPO, RELEASE_PUBLIC_KEY } from './version.js';
import { verifySignature, sha256Hex, compareVersions, checkManifest } from './release.js';

const JOB_KEY = 'update_job';
const HISTORY_KEY = 'update_history';
// 묶음 하나의 최대 크기 (이보다 큰 파일은 혼자 한 묶음)와 파일 수.
// 실제 Cloudflare 에서 재 보니 요청 하나의 CPU 시간은 올리는 바이트 수와 파일 수(받기 요청 수)에 비례 → 무료 요금제 10ms 안팎이 되게 작게
const CHUNK_BYTES = 96 * 1024;
const CHUNK_FILES = 8;
// 배포할 때 그대로 두는 연결: 일반 변수·비밀값(CF_API_TOKEN 등)·D1(글)·R2(사진)
const KEEP_BINDINGS = ['plain_text', 'secret_text', 'd1', 'r2_bucket'];

// 업데이트 설정 안내 (초보자용 설치 가이드의 3-10 항목)
const GUIDE_URL = `https://github.com/${RELEASE_REPO}/blob/main/README_SIMPLE.md#3-10-향후-업데이트-지원을-위하여-cloudflare-설정`;

class UpdateError extends Error {}

/** 이 사이트의 업데이트 설정 (환경 변수에서). 주소들은 자동 시험에서 가짜 서버로 바꿀 때만 씀 */
// 복사·붙여넣기 때 딸려 오는 공백과 눈에 안 보이는 글자(폭 0 공백 등)
const INVISIBLE = /[\s\u00ad\u180e\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g;

export function updateSetup(env, url) {
  const wdev = /^([a-z0-9-]+)\.[a-z0-9-]+\.workers\.dev$/i.exec(url.hostname);
  const rawAccount = String(env.CF_ACCOUNT_ID || '');
  const s = {
    token: String(env.CF_API_TOKEN || '').replace(INVISIBLE, ''),
    accountId: rawAccount.replace(INVISIBLE, ''),
    script: String(env.CF_WORKER_NAME || (wdev ? wdev[1] : '')).replace(INVISIBLE, ''),
    publicKey: String(env.RELEASE_PUBLIC_KEY || RELEASE_PUBLIC_KEY).trim(),
    github: String(env.UPDATE_GITHUB_BASE || 'https://github.com').replace(/\/$/, ''),
    githubApi: String(env.UPDATE_GITHUB_API || 'https://api.github.com').replace(/\/$/, ''),
    raw: String(env.UPDATE_RAW_BASE || 'https://raw.githubusercontent.com').replace(/\/$/, ''),
    cfApi: String(env.UPDATE_CF_API || 'https://api.cloudflare.com/client/v4').replace(/\/$/, ''),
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
      : `형식이 맞지 않습니다: 지금 ${[...s.accountId].length}자${extra ? ', 영문 a~f·숫자가 아닌 글자 포함' : ''} (영문 a~f·숫자 32자여야 함)`;
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/i.test(s.script)) {
    s.missing.push('script');
    s.why.script = s.script ? '영문·숫자·-·_ 로만 된 이름이어야 합니다'
      : '내 도메인으로 접속하면 알아낼 수 없습니다. wrangler.toml 의 CF_WORKER_NAME 에 맨 위 name 과 같은 값을 넣으세요';
  }
  if (!s.token) s.why.token = '비밀값이 없습니다';
  return s;
}

const GH_INIT = { headers: { 'User-Agent': 'site-updater', Accept: 'application/octet-stream' }, redirect: 'follow' };

/** 최신 릴리스의 update.json 을 받아 서명·형식을 확인. 릴리스가 없으면 null */
async function latestManifest(s) {
  const base = `${s.github}/${RELEASE_REPO}/releases/latest/download/`;
  let mRes; let sRes;
  try {
    [mRes, sRes] = await Promise.all([fetch(base + 'update.json', GH_INIT), fetch(base + 'update.json.sig', GH_INIT)]);
  } catch {
    throw new UpdateError('GitHub 에 연결하지 못했습니다. 잠시 후 다시 시도하세요.');
  }
  if (mRes.status === 404) return null;
  if (!mRes.ok) throw new UpdateError(`새 버전 정보를 받지 못했습니다 (GitHub 응답 ${mRes.status}). 잠시 후 다시 시도하세요.`);
  if (!sRes.ok) throw new UpdateError('최신 릴리스에 서명 파일(update.json.sig)이 없습니다. 배포자가 서명을 올리기 전일 수 있습니다.');
  const bytes = new Uint8Array(await mRes.arrayBuffer());
  if (!(await verifySignature(bytes, await sRes.text(), s.publicKey))) {
    throw new UpdateError('새 버전의 서명이 맞지 않아 설치하지 않습니다. (배포자가 서명한 파일이 아니거나 파일이 바뀌었습니다)');
  }
  let m;
  try { m = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new UpdateError('새 버전 정보를 읽지 못했습니다.'); }
  const bad = checkManifest(m);
  if (bad) throw new UpdateError('새 버전 정보가 올바르지 않습니다: ' + bad);
  if (m.repo !== RELEASE_REPO) throw new UpdateError('다른 저장소의 릴리스입니다.');
  return m;
}

/** 릴리스 설명 (화면 표시용, 실패해도 업데이트에는 지장 없음) */
async function latestNotes(s) {
  try {
    const r = await fetch(`${s.githubApi}/repos/${RELEASE_REPO}/releases/latest`, { headers: { 'User-Agent': 'site-updater', Accept: 'application/vnd.github+json' } });
    if (!r.ok) return null;
    const j = await r.json();
    return { body: String(j.body || ''), url: String(j.html_url || ''), publishedAt: String(j.published_at || '') };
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
    throw new UpdateError('Cloudflare 에 연결하지 못했습니다. 잠시 후 다시 시도하세요.');
  }
  let j = null;
  try { j = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok || !j || j.success === false) {
    if (res.status === 401 || res.status === 403) throw new UpdateError('Cloudflare API 토큰이 맞지 않거나 권한이 부족합니다. 토큰에 "Workers Scripts: Edit" 권한이 있는지 확인하세요.');
    const msg = j && Array.isArray(j.errors) && j.errors[0] ? `${j.errors[0].message} (${j.errors[0].code})` : `응답 ${res.status}`;
    throw new UpdateError('Cloudflare 가 요청을 거절했습니다: ' + msg);
  }
  return j.result;
}

// base64 바꾸기: Cloudflare 내장 기능(빠름, CPU 를 거의 안 씀)을 쓰고, 없을 때만 직접 계산
const toBase64 = (bytes) => {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const cfHash = (sha) => sha.slice(0, 32); // Cloudflare 가 쓰는 파일 구분값 (32자리 16진수)

async function loadJob(env) {
  try { return JSON.parse((await getSetting(env, JOB_KEY)) || 'null'); } catch { return null; }
}
const saveJob = (env, job) => setSetting(env, JOB_KEY, job ? JSON.stringify(job) : '');

async function history(env) {
  try { const v = JSON.parse((await getSetting(env, HISTORY_KEY)) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

// ---------- 요청 처리 ----------

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: baseHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }) });
}

/** POST /settings/update/<action> (관리자 + 보안 토큰). 결과는 JSON */
export async function updateApi(c, action) {
  if (!c.session.admin) return json({ error: '로그인이 필요합니다.' }, 403);
  if (action === 'version') return json({ version: VERSION }); // 배포 뒤 새 코드가 돌기 시작했는지 확인용
  if (c.request.method !== 'POST') return json({ error: '잘못된 요청' }, 405);
  if (!(await csrfOk(c.session, c.request.headers.get('X-CSRF-Token')))) return json({ error: '보안 토큰이 만료되었습니다. 페이지를 새로고침하세요.' }, 400);
  let body = {};
  try { body = await c.request.json(); } catch { /* 본문 없음 */ }
  const s = updateSetup(c.env, c.url);
  try {
    if (action === 'check') return json(await doCheck(c, s));
    if (s.missing.length) return json({ error: '업데이트 설정이 끝나지 않았습니다. 이 화면의 안내를 먼저 따라 주세요.' }, 400);
    if (action === 'start') return json(await doStart(c, s));
    if (action === 'upload') return json(await doUpload(c, s, body));
    if (action === 'deploy') return json(await doDeploy(c, s));
    if (action === 'rollback') return json(await doRollback(c, s));
    return json({ error: '알 수 없는 요청' }, 404);
  } catch (e) {
    if (e instanceof UpdateError) return json({ error: e.message }, 400);
    console.error(e && e.stack || e);
    return json({ error: '업데이트 중 오류가 났습니다. 사이트는 예전 버전 그대로입니다. 잠시 후 다시 시도하세요.' }, 500);
  }
}

async function doCheck(c, s) {
  const out = { current: VERSION, missing: s.missing, script: s.script };
  if (!s.publicKey) return out; // 공개 열쇠가 없으면 확인할 수 없음
  const [m, notes] = await Promise.all([latestManifest(s), latestNotes(s)]);
  if (!m) return { ...out, latest: null };
  return { ...out, latest: m.version, newer: compareVersions(m.version, VERSION) > 0, notes };
}

async function doStart(c, s) {
  const m = await latestManifest(s);
  if (!m || compareVersions(m.version, VERSION) <= 0) throw new UpdateError('설치할 새 버전이 없습니다.');
  // Cloudflare 에 올릴 파일 목록: 경로 → { 구분값, 크기 }
  const manifest = {};
  for (const a of m.assets) manifest[a.path] = { hash: cfHash(a.sha256), size: a.size };
  const r = await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}/assets-upload-session`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manifest }),
  });
  // Cloudflare 가 "새로 올려야 한다"고 한 파일만, 작은 묶음으로 나눔 (같은 내용의 파일은 한 번만)
  const byHash = new Map(m.assets.map((a) => [cfHash(a.sha256), a]));
  const need = [...new Set((r.buckets || []).flat())].map((hh) => byHash.get(hh)).filter(Boolean);
  const chunks = [];
  let cur = []; let bytes = 0;
  for (const a of need) {
    if (cur.length && (bytes + a.size > CHUNK_BYTES || cur.length >= CHUNK_FILES)) { chunks.push(cur); cur = []; bytes = 0; }
    cur.push([a.path, a.sha256]); // 작업 기록을 작게 (매 요청마다 읽고 씀)
    bytes += a.size;
  }
  if (cur.length) chunks.push(cur);
  const job = {
    version: m.version, commit: m.commit, compat: m.compatibility_date, worker: m.worker, headers: m.headers || '',
    jwt: r.jwt, completion: chunks.length ? null : r.jwt, chunks, next: 0, at: Date.now(),
  };
  await saveJob(c.env, job);
  return { version: m.version, chunks: chunks.length, files: need.length, bytes: need.reduce((x, a) => x + a.size, 0) };
}

async function doUpload(c, s, body) {
  const job = await loadJob(c.env);
  if (!job) throw new UpdateError('진행 중인 업데이트가 없습니다. 처음부터 다시 시도하세요.');
  const i = Number(body.index);
  if (!Number.isInteger(i) || i < 0 || i >= job.chunks.length || i > job.next) throw new UpdateError('올릴 묶음 번호가 올바르지 않습니다.');
  const form = new FormData();
  for (const [path, sha] of job.chunks[i]) {
    const url = `${s.raw}/${RELEASE_REPO}/${job.commit}/site/public${path.split('/').map(encodeURIComponent).join('/')}`;
    let res;
    try { res = await fetch(url, { headers: { 'User-Agent': 'site-updater' } }); } catch { throw new UpdateError('GitHub 에서 파일을 받지 못했습니다. 잠시 후 다시 시도하세요.'); }
    if (!res.ok) throw new UpdateError(`GitHub 에서 파일을 받지 못했습니다 (${path}, 응답 ${res.status}). 잠시 후 다시 시도하세요.`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if ((await sha256Hex(bytes)) !== sha) throw new UpdateError(`받은 파일의 지문이 맞지 않아 중단했습니다 (${path}).`);
    form.append(cfHash(sha), new Blob([toBase64(bytes)], { type: 'application/octet-stream' }), cfHash(sha));
  }
  const r = await cf(s, `/accounts/${s.accountId}/workers/assets/upload?base64=true`, { method: 'POST', body: form }, job.jwt);
  job.next = Math.max(job.next, i + 1);
  if (r && r.jwt) job.completion = r.jwt; // 모든 파일을 받으면 Cloudflare 가 완료 표시를 줌
  await saveJob(c.env, job);
  return { next: job.next, total: job.chunks.length, files: job.chunks[i].length };
}

async function doDeploy(c, s) {
  const job = await loadJob(c.env);
  if (!job || job.next < job.chunks.length) throw new UpdateError('파일을 다 올리지 않았습니다. 처음부터 다시 시도하세요.');
  if (!job.completion) throw new UpdateError('Cloudflare 가 파일 올리기 완료를 확인해 주지 않았습니다. 처음부터 다시 시도하세요.');
  let res;
  try { res = await fetch(`${s.github}/${RELEASE_REPO}/releases/download/v${job.version}/worker.js`, GH_INIT); } catch { throw new UpdateError('GitHub 에서 서버 코드를 받지 못했습니다.'); }
  if (!res.ok) throw new UpdateError(`GitHub 에서 서버 코드를 받지 못했습니다 (응답 ${res.status}).`);
  const code = new Uint8Array(await res.arrayBuffer());
  if ((await sha256Hex(code)) !== job.worker.sha256) throw new UpdateError('받은 서버 코드의 지문이 맞지 않아 중단했습니다.');
  const metadata = {
    main_module: 'worker.js',
    compatibility_date: job.compat,
    // 정적 파일의 캐시 규칙(public/_headers)은 배포 정보 안에 글자로 넣음 (wrangler 와 같은 방식)
    assets: { jwt: job.completion, config: job.headers ? { _headers: job.headers } : {} },
    keep_bindings: KEEP_BINDINGS,
  };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.js', new Blob([code], { type: 'application/javascript+module' }), 'worker.js');
  // 기록을 먼저 남김 (배포가 끝나면 이 요청을 처리하던 예전 코드는 곧 바뀜)
  const hist = await history(c.env);
  hist.unshift({ from: VERSION, to: job.version, at: Date.now() });
  await setSetting(c.env, HISTORY_KEY, JSON.stringify(hist.slice(0, 10)));
  await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}`, { method: 'PUT', body: form });
  await saveJob(c.env, null);
  return { deployed: job.version };
}

async function doRollback(c, s) {
  const r = await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}/deployments`);
  const deps = (r && r.deployments) || [];
  const prev = deps[1] && deps[1].versions && deps[1].versions[0];
  if (!prev || !prev.version_id) throw new UpdateError('되돌릴 이전 배포가 없습니다.');
  await cf(s, `/accounts/${s.accountId}/workers/scripts/${encodeURIComponent(s.script)}/deployments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ strategy: 'percentage', versions: [{ version_id: prev.version_id, percentage: 100 }] }),
  });
  const hist = await history(c.env);
  hist.unshift({ from: VERSION, to: 'rollback', at: Date.now() });
  await setSetting(c.env, HISTORY_KEY, JSON.stringify(hist.slice(0, 10)));
  return { rolledBack: true };
}

// ---------- 화면 ----------

/** GET /settings/update */
export async function updatePage(c, page) {
  const s = updateSetup(c.env, c.url);
  const hist = await history(c.env);
  const job = await loadJob(c.env);
  const fmt = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const why = (k) => (s.why[k] ? `<br><small class="why">${h(s.why[k])}</small>` : '');
  const step = (ok, text) => `<li class="${ok ? 'ok' : 'ng'}">${text}</li>`;
  const ready = !s.missing.length;
  const body = `<div class="form-page settings-page" id="update-page" data-csrf="${h(c.csrf)}" data-current="${h(VERSION)}">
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
      ${step(!!s.publicKey, '배포자 서명 확인 열쇠' + (s.publicKey ? '' : ' — 이 버전에는 아직 들어 있지 않습니다 (배포자가 넣은 버전을 한 번 직접 설치해야 합니다)'))}
      ${step(!!s.token, 'Cloudflare API 토큰 (비밀값 <code>CF_API_TOKEN</code>)' + why('token'))}
      ${step(!s.missing.includes('accountId'), 'Cloudflare 계정 ID (변수 <code>CF_ACCOUNT_ID</code>)' + why('accountId'))}
      ${step(!s.missing.includes('script'), `이 사이트의 Worker 이름${s.script ? `: <code>${h(s.script)}</code>` : ' (변수 <code>CF_WORKER_NAME</code>)'}` + why('script'))}
    </ul>
    ${ready ? '' : `<p class="hint">설정 방법은 <a href="${GUIDE_URL}" target="_blank" rel="noopener">설치 가이드</a>의
      <b>3-10 ~ 3-13</b>(업데이트 설정)을 따라 하세요. 계정 ID는 <code>wrangler.toml</code>에, API 토큰은 <code>npx wrangler secret put CF_API_TOKEN</code>으로 넣습니다.
      토큰에는 <b>"Workers Scripts: 편집" 권한 하나만</b> 주세요.<br>
      설정을 바꾼 뒤에는 <code>npx wrangler deploy</code>를 실행하고, 끝나면 이 페이지를 새로고침하세요.</p>`}
  </section>

  ${hist.length ? `<section class="set-group">
    <h2>기록</h2>
    <ul class="update-history">${hist.map((x) => `<li>${h(fmt(x.at))} · ${x.to === 'rollback' ? `${h(x.from)}에서 이전 배포로 되돌림` : `${h(x.from)} → ${h(x.to)}`}</li>`).join('')}</ul>
    ${ready ? '<p><button type="button" class="btn" data-update-rollback>직전 배포로 되돌리기</button></p>' : ''}
    <p class="hint">되돌려도 글·사진·설정은 그대로입니다.</p>
  </section>` : ''}

  <p><a class="btn" href="/settings#manage">설정으로 돌아가기</a></p>
</div>`;
  return page(c, {
    title: '업데이트', noIndex: true, mainClass: 'container',
    extraScripts: `<script src="/assets/update.js?v=${c.assetVer}"></script>`,
  }, body);
}
