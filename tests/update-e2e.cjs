// 원버튼 업데이트 시험: 가짜 GitHub·Cloudflare 서버를 띄우고, 로컬 사이트의 업데이트 화면에서 업데이트·되돌리기를 끝까지 눌러 봄.
// 시험용 서명 열쇠를 그때그때 만들어 씀 (배포자의 진짜 열쇠와 무관).
// 실행: tests 폴더에서 `npm run update-e2e`. 실패가 하나라도 있으면 종료 코드 1.
// 진짜 Cloudflare 에 올렸을 때의 한도(CPU 10ms 등)는 여기서 확인할 수 없음 → 실제 계정으로 따로 확인해야 함
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const SITE = path.join(ROOT, 'site');
const PORT = Number(process.env.UPDATE_E2E_PORT || 8798);
const MOCK_PORT = PORT - 1;
const B = `http://localhost:${PORT}`;
const M = `http://127.0.0.1:${MOCK_PORT}`;
const PW = 'update-e2e-pass-1';
const REPO = 'welsya98/Personal-Website-for-Gamers-and-Writers';
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const TOKEN = 'test-cf-token';
const COMMIT = 'c'.repeat(40);
const NEW = '9.9.9';
const CUR = /VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(SITE, 'src', 'version.js'), 'utf8'))[1]; // 지금 버전
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'site-update-e2e-'));
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'site-update-rel-'));
// 시험이 어떻게 끝나든(실패·중단 포함) 임시 폴더를 지움
process.on('exit', () => { for (const d of [STATE, OUT]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 이미 없음 */ } } });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
// SHOT_DIR 을 주면 업데이트 화면 예제 스크린샷을 남김 (PC·휴대폰, 바뀐 점 펼친 상태)
const SHOT_DIR = process.env.SHOT_DIR || '';
async function shots(page, name) {
  if (!SHOT_DIR) return;
  for (const [tag, vp] of [['PC', { width: 1280, height: 900 }], ['모바일', { width: 390, height: 844 }]]) {
    const ctx = await page.context().browser().newContext({ viewport: vp, deviceScaleFactor: 2, storageState: await page.context().storageState() });
    const P = await ctx.newPage();
    await P.goto(B + '/settings/update');
    await P.waitForSelector('[data-update-info] .update-notes');
    await P.click('.update-notes summary');
    await P.locator('#update-page').screenshot({ path: path.join(SHOT_DIR, `${name}_${tag}.png`) });
    await ctx.close();
  }
}

// ---------- 시험용 릴리스 만들기 (서명 열쇠·update.json·worker.js) ----------
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUB = Buffer.from(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)).toString('base64');
const signed = (obj) => { const b = Buffer.from(JSON.stringify(obj)); return { body: b, sig: crypto.sign(null, b, privateKey).toString('base64') }; };
const fakeWorker = path.join(OUT, 'bundle.js');
fs.writeFileSync(fakeWorker, 'export default { fetch() { return new Response("new version"); } };\n');
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-manifest.mjs'), '--version', NEW, '--commit', COMMIT, '--repo', REPO,
  '--worker', fakeWorker, '--out', OUT], { stdio: 'ignore' });
const manifest = JSON.parse(fs.readFileSync(path.join(OUT, 'update.json'), 'utf8'));
const workerCode = fs.readFileSync(path.join(OUT, 'worker.js'));

// Cloudflare 가 "새로 올려야 한다"고 답할 파일: 앞쪽 40개 + 가장 큰 파일 + 글꼴 하나 (실제로는 이미 있는 파일은 빼고 알려 줌)
const bySize = [...manifest.assets].sort((a, b) => b.size - a.size);
const aFont = manifest.assets.find((a) => a.path.endsWith('.woff2'));
if (!aFont) throw new Error('정적 파일에 글꼴(.woff2)이 없습니다 — 글꼴 종류 확인을 할 수 없음');
const needAssets = [...new Set([...manifest.assets.slice(0, 40), bySize[0], aFont])];
const needHashes = needAssets.map((a) => (a.cf || a.sha256.slice(32, 64)));

// ---------- 가짜 GitHub·Cloudflare ----------
const mock = {
  release: signed(manifest), // 지금 "최신 릴리스"로 보여 줄 update.json
  badSig: false,             // 서명을 망가뜨려 보냄
  // 릴리스 설명: 공개할 때 Actions 가 붙이는 notes.md (일반 다운로드 주소). GitHub API 는 Cloudflare 에서 한도에 자주 걸리므로 처음엔 막힌 상태로
  notesFile: '- 새 기능 <b>굵게</b>\n- 고친 점 **강조**',
  apiLimited: true,
  tamper: '',                // 이 경로의 파일 내용을 바꿔서 보냄
  uploaded: new Map(),       // Cloudflare 가 받은 파일 (구분값 → 내용)
  uploadErrors: [],
  types: {},                 // 확장자 → Cloudflare 에 올라간 파일 종류
  deploy: null,              // 배포 요청 내용
  rollback: null,            // 되돌리기 요청 내용
  rollbacks: [],
  current: 'v-old',          // Cloudflare 에 지금 배포돼 있는 버전 번호
  putFail: 0,                // 배포 요청을 이 횟수만큼 거절(400)
  put5xx: 0,                 // 배포 요청에 이 횟수만큼 잠깐 오류(503)
  rateLimit: '',             // 이 경로의 파일을 처음 한 번은 429(요청 너무 많음)로 거절
  rateLimited: 0,
  calls: [],
};
const send = (res, status, body, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const ok = (res, result) => send(res, 200, { success: true, errors: [], messages: [], result });
const readBody = (req) => new Promise((r) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => r(Buffer.concat(parts))); });
const formOf = (req, buf) => new Response(buf, { headers: { 'content-type': req.headers['content-type'] } }).formData();

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, M);
  const p = decodeURIComponent(u.pathname);
  const buf = await readBody(req);
  mock.calls.push(`${req.method} ${p}`);
  try {
    // GitHub "최신 릴리스" 주소 → 최신 버전의 태그 주소로 넘김 (새 버전 알림이 씀)
    if (p === `/gh/${REPO}/releases/latest`) { res.writeHead(302, { Location: `${M}/gh/${REPO}/releases/tag/v${NEW}` }); return res.end(); }
    // GitHub 릴리스 파일
    if (p === `/gh/${REPO}/releases/latest/download/update.json`) return mock.release ? send(res, 200, mock.release.body, 'application/octet-stream') : send(res, 404, 'Not Found', 'text/plain');
    if (p === `/gh/${REPO}/releases/latest/download/update.json.sig`) {
      if (!mock.release) return send(res, 404, 'Not Found', 'text/plain');
      const s = mock.badSig ? signed({ x: 1 }).sig : mock.release.sig;
      return send(res, 200, s, 'application/octet-stream');
    }
    if (p === `/gh/${REPO}/releases/download/v${NEW}/worker.js`) return send(res, 200, workerCode, 'application/octet-stream');
    if (p === `/gh/${REPO}/releases/latest/download/notes.md`) return mock.notesFile != null ? send(res, 200, mock.notesFile, 'application/octet-stream') : send(res, 404, 'Not Found', 'text/plain');
    if (p === `/api/repos/${REPO}/releases/latest` && mock.apiLimited) {
      res.writeHead(403, { 'Content-Type': 'application/json', 'x-ratelimit-remaining': '0' });
      return res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
    }
    if (p === `/api/repos/${REPO}/releases/latest`) return send(res, 200, { body: '- 새 기능 <b>굵게</b>\n- 고친 점 **강조**', html_url: `https://github.com/${REPO}/releases/tag/v${NEW}`, published_at: '2026-12-01T00:00:00Z' });
    // GitHub 저장소 원본 파일 (raw)
    const rawPrefix = `/raw/${REPO}/${COMMIT}/site/public`;
    if (p.startsWith(rawPrefix)) {
      const rel = p.slice(rawPrefix.length);
      const file = path.join(SITE, 'public', rel);
      if (!file.startsWith(path.join(SITE, 'public') + path.sep) || !fs.existsSync(file)) return send(res, 404, 'Not Found', 'text/plain');
      let data = fs.readFileSync(file);
      if (mock.tamper === rel) data = Buffer.concat([data, Buffer.from('/* 몰래 끼운 코드 */')]);
      if (mock.rateLimit === rel) { mock.rateLimit = ''; mock.rateLimited++; return send(res, 429, 'Too Many Requests', 'text/plain'); }
      return send(res, 200, data, 'application/octet-stream');
    }
    // Cloudflare API
    const cfp = `/cf/accounts/${ACCOUNT}/workers`;
    const auth = req.headers.authorization || '';
    if (p === `${cfp}/scripts/site/assets-upload-session` && req.method === 'POST') {
      if (auth !== `Bearer ${TOKEN}`) return send(res, 403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
      const body = JSON.parse(buf.toString());
      const same = Object.keys(body.manifest).length === manifest.assets.length &&
        manifest.assets.every((a) => body.manifest[a.path] && body.manifest[a.path].hash === (a.cf || a.sha256.slice(32, 64)) && body.manifest[a.path].size === a.size);
      if (!same) mock.uploadErrors.push('upload-session manifest mismatch');
      mock.uploaded.clear();
      const buckets = [];
      for (let i = 0; i < needHashes.length; i += 10) buckets.push(needHashes.slice(i, i + 10));
      return ok(res, { jwt: 'upload-session-jwt', buckets });
    }
    if (p === `${cfp}/assets/upload` && req.method === 'POST') {
      if (auth !== 'Bearer upload-session-jwt' || u.searchParams.get('base64') !== 'true') return send(res, 401, { success: false, errors: [{ code: 1, message: 'bad jwt' }] });
      const form = await formOf(req, buf);
      for (const [k, v] of form.entries()) {
        const bytes = Buffer.from(await v.text(), 'base64');
        const asset = needAssets.find((a) => (a.cf || a.sha256.slice(32, 64)) === k);
        if (!asset || sha(bytes) !== asset.sha256) mock.uploadErrors.push('wrong content for ' + k);
        mock.uploaded.set(k, bytes);
        if (asset) mock.types[asset.path.split('.').pop()] = v.type;
      }
      const done = needHashes.every((hh) => mock.uploaded.has(hh));
      return send(res, done ? 201 : 202, { success: true, errors: [], result: done ? { jwt: 'completion-jwt' } : {} });
    }
    if (p === `${cfp}/scripts/site` && req.method === 'PUT') {
      if (auth !== `Bearer ${TOKEN}`) return send(res, 403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
      if (mock.putFail > 0) { mock.putFail--; return send(res, 400, { success: false, errors: [{ code: 10021, message: 'script error' }] }); }
      if (mock.put5xx > 0) { mock.put5xx--; return send(res, 503, { success: false, errors: [{ code: 10013, message: 'busy' }] }); }
      const form = await formOf(req, buf);
      const worker = form.get('worker.js');
      mock.deploy = {
        metadata: JSON.parse(await form.get('metadata').text()),
        code: Buffer.from(await worker.arrayBuffer()), codeType: worker.type,
        extraParts: [...form.keys()].filter((k) => k !== 'metadata' && k !== 'worker.js'),
      };
      mock.current = 'v-new';
      return ok(res, { id: 'site' });
    }
    if (p === `${cfp}/scripts/site/deployments`) {
      if (auth !== `Bearer ${TOKEN}`) return send(res, 403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
      if (req.method === 'GET') return ok(res, { deployments: [{ id: 'd2', versions: [{ version_id: mock.current, percentage: 100 }] }, { id: 'd1', versions: [{ version_id: 'v-older', percentage: 100 }] }] });
      mock.rollback = JSON.parse(buf.toString());
      mock.rollbacks.push(mock.rollback.versions[0].version_id);
      mock.current = mock.rollback.versions[0].version_id;
      return ok(res, { id: 'd3' });
    }
    send(res, 404, { success: false, errors: [{ code: 404, message: 'no route ' + p }] });
  } catch (e) {
    send(res, 500, { success: false, errors: [{ code: 500, message: String(e) }] });
  }
});

const d1 = (sql) => execFileSync('npx', ['wrangler', 'd1', 'execute', 'site', '--local', '--persist-to', STATE, '--json', '--command', sql], { cwd: SITE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

async function startSite() {
  const vars = {
    RELEASE_PUBLIC_KEY: PUB, CF_API_TOKEN: TOKEN, CF_ACCOUNT_ID: ACCOUNT, CF_WORKER_NAME: 'site',
    UPDATE_GITHUB_BASE: `${M}/gh`, UPDATE_GITHUB_API: `${M}/api`, UPDATE_RAW_BASE: `${M}/raw`, UPDATE_CF_API: `${M}/cf`,
  };
  const args = ['wrangler', 'dev', '--port', String(PORT), '--persist-to', STATE];
  for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
  const srv = spawn('npx', args, { cwd: SITE, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 90; i++) {
    try { const r = await fetch(B + '/robots.txt'); if (r.status) return { srv, log: () => log }; } catch { /* 아직 안 뜸 */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('시험 서버가 뜨지 않았습니다:\n' + log);
}

(async () => {
  await new Promise((r) => server.listen(MOCK_PORT, '127.0.0.1', r));
  const site = await startSite();
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1200, height: 900 } });
  const A = await ctx.newPage();
  const errors = [];
  A.on('pageerror', (e) => errors.push(e.message));
  A.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  try {
    // 설치·로그인
    d1("CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT); INSERT OR REPLACE INTO settings (k, v) VALUES ('install_key', 'abcdef0123456789abcdef0123456789')");
    await A.goto(B + '/install#abcdef0123456789abcdef0123456789');
    await A.fill('input[name=password]', PW); await A.fill('input[name=password2]', PW);
    await Promise.all([A.waitForNavigation(), A.click('button[type=submit]')]);
    await A.goto(B + '/login');
    await A.fill('input[name=password]', PW); await Promise.all([A.waitForNavigation(), A.click('button[type=submit]')]);

    // 새 버전 알림 팝업: 처음 연 화면은 그대로 보내고 그 뒤에 GitHub 에 물어봄 → 다음 화면부터 팝업
    await A.goto(B + '/');
    // (처음 연 화면 뒤에 서버가 GitHub 에 물어 결과를 적어 둘 때까지 기다림: 정해진 시간 대신 실제로 물어본 뒤 조금 더)
    for (let k = 0; k < 100 && !mock.calls.some((x) => x.endsWith('/releases/latest')); k++) await A.waitForTimeout(100);
    // (서버가 결과를 적어 둘 때까지 잠깐 기다린 뒤, 알림이 보일 때까지 다시 열어 봄.
    //  바로 다시 열면 결과를 적기 전이라 서버가 GitHub 에 한 번 더 물어 "12시간에 한 번" 확인이 틀어질 수 있음)
    await A.waitForTimeout(500);
    for (let k = 0; k < 50; k++) { await A.goto(B + '/'); if (await A.locator('#notify-update').count()) break; await A.waitForTimeout(100); }
    check('새 버전 알림 팝업', (await A.locator('#notify-update').count()) === 1 && (await A.locator('#notify-update').innerText()).includes(NEW));
    await A.goto(B + '/list');
    check('GitHub 에는 12시간에 한 번만 물어봄', mock.calls.filter((x) => x.endsWith('/releases/latest')).length === 1, String(mock.calls.filter((x) => x.endsWith('/releases/latest')).length));
    check('방문자에게는 알림 없음', !(await (await fetch(B + '/')).text()).includes('notify-update'));
    await A.goto(B + '/settings/update');
    check('업데이트 화면에서는 알림 없음', (await A.locator('#notify-update').count()) === 0);
    await A.goto(B + '/');
    await Promise.all([A.waitForResponse((res) => /\/settings\/update\/dismiss/.test(res.url())), A.click('[data-update-dismiss]')]);
    await A.goto(B + '/');
    check('닫은 버전은 다시 알리지 않음', (await A.locator('#notify-update').count()) === 0);

    // 권한·보안 토큰
    let r = await fetch(B + '/settings/update/check', { method: 'POST' });
    check('로그인하지 않으면 업데이트 요청 거부', r.status === 403);
    r = await fetch(B + '/settings/update', { redirect: 'manual' });
    check('로그인하지 않으면 업데이트 화면 대신 로그인으로', [302, 303].includes(r.status) && /\/login/.test(r.headers.get('location') || ''));
    const api = (action, body, token) => A.evaluate(async ([action, body, token]) => {
      const t = token === undefined ? document.querySelector('[data-csrf]').dataset.csrf : token;
      const res = await fetch('/settings/update/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': t }, body: JSON.stringify(body || {}) });
      return { status: res.status, j: await res.json() };
    }, [action, body, token]);

    // 설정 → 관리 → 업데이트 탭에서 업데이트 화면으로
    await A.goto(B + '/settings#manage');
    await A.click('#sub-update');
    check('설정 관리 탭에 지금 버전 표시', (await A.locator('#subpanel-update').innerText()).includes(CUR));
    await Promise.all([A.waitForNavigation(), A.click('#subpanel-update a[href="/settings/update"]')]);
    check('보안 토큰 없으면 거부', (await api('check', {}, '')).status === 400);

    // 확인: 새 버전·바뀐 점
    await A.waitForSelector('[data-update-info] .notice');
    check('새 버전 안내', (await A.locator('[data-update-info]').innerText()).includes(NEW));
    check('업데이트 설정 4가지 모두 완료 표시', (await A.locator('.checklist li.ok').count()) === 4 && (await A.locator('.checklist li.ng').count()) === 0);
    check('업데이트 버튼 보임', await A.locator('[data-update-run]').isVisible());
    await A.click('.update-notes summary');
    const notes = await A.locator('.update-notes .notes-body').innerHTML();
    check('바뀐 점: 마크다운 목록·굵게는 보기 좋게, 직접 넣은 HTML 은 글자로만 (실행 안 함)',
      notes.includes('<li>새 기능 &lt;b&gt;굵게&lt;/b&gt;</li>') && notes.includes('<strong>강조</strong>') && !notes.includes('<b>'), notes);
    check('바뀐 점: GitHub API 가 한도에 걸려도 릴리스에 붙은 notes.md 로 보여 줌', notes.length > 0);
    check('바뀐 점 보기·GitHub 링크는 포인트 색, 굵게',
      await A.evaluate(() => { const a = getComputedStyle(document.querySelector('.update-notes > summary')); const acc = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(); const tmp = document.createElement('i'); tmp.style.color = acc; document.body.appendChild(tmp); const want = getComputedStyle(tmp).color; tmp.remove(); return a.color === want && Number(a.fontWeight) >= 700; }));
    await shots(A, '업데이트_새버전');
    // notes.md 가 없는 예전 릴리스면 GitHub API 로 (API 가 될 때)
    mock.notesFile = null; mock.apiLimited = false;
    const viaApi = await api('check');
    check('바뀐 점: notes.md 가 없으면 GitHub API 로', viaApi.j.notes && viaApi.j.notes.html.includes('<strong>강조</strong>'), JSON.stringify(viaApi.j.notes));
    // 설명을 비워 두고 공개한 릴리스(notes.md 에 줄바꿈뿐): 빈 "바뀐 점" 상자를 띄우지 않음
    mock.notesFile = '\n'; mock.apiLimited = true;
    check('바뀐 점: 설명이 비어 있으면 상자를 띄우지 않음', (await api('check')).j.notes === null);
    mock.notesFile = '<br>\n<br>\n';
    check('바뀐 점: 줄바꿈 표시(<br>)뿐이어도 상자를 띄우지 않음', (await api('check')).j.notes === null);
    mock.notesFile = '- 새 기능 <b>굵게</b>\n- 고친 점 **강조**';

    // 위조·변조 막기
    mock.badSig = true;
    let x = await api('check');
    check('서명이 틀리면 거부', x.status === 400 && /서명/.test(x.j.error), x.j.error);
    x = await api('start');
    check('서명이 틀리면 설치 시작도 거부', x.status === 400 && /서명/.test(x.j.error));
    mock.badSig = false;
    mock.release = signed({ ...manifest, assets: [...manifest.assets, { path: '/../wrangler.toml', size: 1, sha256: 'a'.repeat(64) }] });
    x = await api('check');
    check('서명이 맞아도 경로 장난이 있는 목록은 거부', x.status === 400 && /올바르지 않습니다/.test(x.j.error), x.j.error);
    mock.release = signed({ ...manifest, repo: 'someone/else' });
    x = await api('check');
    check('다른 저장소의 릴리스는 거부', x.status === 400 && /다른 저장소/.test(x.j.error));
    mock.release = signed({ ...manifest, version: CUR });
    x = await api('check');
    check('같은 버전이면 새 버전 없음', x.status === 200 && x.j.newer === false);
    // 지금 버전이 공개된 최신 릴리스보다 새것이면(공개 전 버전을 직접 배포 등) 그렇게 안내
    mock.release = signed({ ...manifest, version: '0.0.1' });
    x = await api('check');
    check('지금 버전이 최신 릴리스보다 새것 → older 로 알림', x.status === 200 && x.j.newer === false && x.j.older === true, JSON.stringify(x.j).slice(0, 120));
    await A.goto(B + '/settings/update');
    await A.waitForSelector('[data-update-info] .notice');
    check('지금 버전이 더 새것이라는 안내', (await A.locator('[data-update-info] .notice').innerText()).includes('보다 새 버전입니다'));
    // 서명이 맞는 예전 버전이어도 설치는 시작하지 않음 (예전 릴리스를 다시 내밀어 낮은 버전으로 끌어내리지 못하게). 다시 설치로도 안 됨
    x = await api('start');
    const xr = await api('start', { reinstall: true });
    check('서명이 맞는 예전 버전은 설치 시작 거부 (다시 설치로도)', x.status === 400 && xr.status === 400 && /설치할 새 버전이 없습니다/.test(x.j.error) && /설치할 새 버전이 없습니다/.test(xr.j.error), `${x.status} ${xr.status} ${JSON.stringify(x.j)} ${JSON.stringify(xr.j)}`);
    mock.release = signed({ ...manifest, version: CUR });
    check('같은 버전은 설치 시작 거부', (await api('start')).status === 400);
    // 정적 파일(CSS·JS)이 모두 깨진 사이트에서도 업데이트 화면은 동작하고, 같은 버전을 "다시 설치"로 복구할 수 있음
    await A.route('**/assets/**', (route) => route.abort());
    await A.goto(B + '/settings/update');
    await A.waitForSelector('[data-update-run]:not([hidden])');
    check('정적 파일이 깨져도 업데이트 화면 동작 + 다시 설치 버튼', (await A.locator('[data-update-run]').innerText()).includes('다시 설치'));
    await A.unroute('**/assets/**');
    // 최신 버전이어도 바뀐 점을 볼 수 있음 (새 버전 알림과 같은 회색 상자 + 바뀐 점 보기), 복구 안내는 그 아래
    await A.goto(B + '/settings/update');
    await A.waitForSelector('[data-update-info] .update-reinstall');
    check('최신 버전: 회색 안내 상자 + 바뀐 점 보기 + 복구 안내',
      (await A.locator('[data-update-info] .notice').innerText()).includes('최신 버전을 쓰고 있습니다') && await A.locator('[data-update-info] .update-notes summary').count() === 1);
    await shots(A, '업데이트_최신버전');
    x = await api('start', { reinstall: true });
    check('다시 설치: 같은 버전도 설치 시작', x.status === 200 && x.j.version === CUR, JSON.stringify(x.j));
    mock.release = null;
    x = await api('check');
    check('릴리스가 없으면 "없음"', x.status === 200 && x.j.latest === null);
    mock.release = signed(manifest);

    mock.tamper = needAssets[0].path;
    x = await api('start');
    check('설치 시작: 묶음 나누기 (96KB·8개 이하)', x.status === 200 && x.j.files === needAssets.length && x.j.chunks >= 3, JSON.stringify(x.j));
    x = await api('upload', { index: 0 });
    check('GitHub 에서 받은 파일이 바뀌어 있으면 중단', x.status === 400 && /지문/.test(x.j.error), x.j.error);
    x = await api('deploy');
    check('파일을 다 올리기 전엔 배포 거부', x.status === 400);
    x = await api('upload', { index: 2 });
    check('묶음을 건너뛰고 올리기 거부', x.status === 400);
    mock.tamper = '';
    check('실패한 시도로는 배포 요청이 가지 않음', mock.deploy === null);

    // 배포 요청이 거절되면: 사이트는 그대로, 기록에도 남지 않음
    x = await api('start');
    for (let i = 0; i < x.j.chunks; i++) await api('upload', { index: i });
    mock.putFail = 1;
    x = await api('deploy');
    check('배포가 거절되면 오류로 알림', x.status === 400 && /거절/.test(x.j.error), x.j.error);
    await A.goto(B + '/settings/update');
    check('실패한 업데이트는 기록에 남지 않음', !(await A.locator('.update-history').count()));

    // 진짜 업데이트: 버튼 → 확인 → 진행 → 배포 → 새 버전 확인
    await A.goto(B + '/settings/update');
    await A.waitForSelector('[data-update-run]:not([hidden])');
    // 시험 사이트는 실제로 바뀌지 않으므로, 배포가 끝난 뒤의 "지금 버전" 응답만 새 버전으로 바꿔 줌
    await A.route('**/settings/update/version', (route) => (mock.deploy ? route.fulfill({ json: { version: NEW } }) : route.continue()));
    mock.rateLimit = needAssets[3].path; // GitHub 가 잠깐 막음 → 브라우저가 기다렸다가 다시 시도해야 함
    mock.put5xx = 1;                     // Cloudflare 도 한 번 잠깐 오류
    // 배포는 성공했는데 그 응답이 브라우저에 오는 길에 끊김 → 브라우저가 다시 보낸 배포는 "진행 중인 업데이트 없음"으로 실패하지만,
    // 새 버전이 이미 돌고 있으므로 실패가 아니라 완료로 알려야 함
    let lostDeploy = 0;
    await A.route('**/settings/update/deploy', async (route) => {
      let resp;
      try { resp = await route.fetch(); } catch { return route.abort('connectionreset').catch(() => {}); } // (페이지가 이미 닫히는 중이면 조용히)
      if (!lostDeploy && mock.deploy) { lostDeploy = 1; return route.abort('connectionreset'); }
      return route.fulfill({ response: resp });
    });
    A.once('dialog', (d) => d.accept());
    await A.click('[data-update-run]');
    await A.waitForFunction(() => /업데이트를 마쳤습니다|하지 못했습니다|아직 보이지 않습니다/.test(document.querySelector('[data-update-status]').textContent), null, { timeout: 120000 });
    check('업데이트 완료 안내', (await A.locator('[data-update-status]').innerText()).includes('업데이트를 마쳤습니다'));
    check('배포 응답이 끊겨도 새 버전이 돌고 있으면 완료로 알림', lostDeploy === 1);
    await A.unroute('**/settings/update/deploy');
    check('GitHub 429·Cloudflare 503 은 다시 시도해서 넘어감', mock.rateLimited === 1 && mock.put5xx === 0);
    check('필요한 파일만 모두 올림', mock.uploaded.size === needHashes.length && needHashes.every((hh) => mock.uploaded.has(hh)), `${mock.uploaded.size}/${needHashes.length}`);
    check('올린 파일 내용이 모두 지문과 같음', mock.uploadErrors.length === 0, mock.uploadErrors.join(', '));
    check('올린 파일 종류가 맞음 (CSS·JS·글꼴)', mock.types.css === 'text/css; charset=utf-8' && mock.types.js === 'text/javascript; charset=utf-8' && mock.types.woff2 === 'font/woff2', JSON.stringify(mock.types));
    const d = mock.deploy || { metadata: {} };
    check('배포: 서버 코드 그대로', d.code && sha(d.code) === manifest.worker.sha256);
    check('배포: 정적 파일 완료 표시 사용', d.metadata.assets && d.metadata.assets.jwt === 'completion-jwt');
    check('배포: 호환 날짜·진입 파일', d.metadata.main_module === 'worker.js' && d.metadata.compatibility_date === manifest.compatibility_date);
    check('배포: Workers 로그 켠 채로', d.metadata.observability && d.metadata.observability.enabled === true);
    check('배포: DB·사진·비밀값 연결 유지', ['d1', 'r2_bucket', 'secret_text', 'plain_text'].every((k) => (d.metadata.keep_bindings || []).includes(k)));
    check('배포: 캐시 규칙(_headers)은 배포 정보 안에', d.metadata.assets && d.metadata.assets.config && d.metadata.assets.config._headers === manifest.headers && d.extraParts.length === 0);
    await A.waitForLoadState('load');
    await A.goto(B + '/settings/update');
    check(`기록에 "${CUR} → ${NEW}"`, (await A.locator('.update-history').innerText()).includes(CUR + ' → ' + NEW));
    check('하다 만 업데이트 안내 없음 (작업 정리됨)', !(await A.content()).includes('하다 만 업데이트'));

    // 되돌리기: 시험 사이트의 코드는 실제로 바뀌지 않으므로(지금도 CUR), 기록의 "업데이트 전 버전"을 다른 번호로 바꿔 진짜 업데이트 뒤처럼 만듦
    check('업데이트 전 버전이 지금 버전이면 되돌리기 버튼 없음', !(await A.locator('[data-update-rollback]').count()));
    d1(`UPDATE settings SET v = replace(v, '"from":"${CUR}"', '"from":"0.9.0"') WHERE k = 'update_history'`);
    await A.goto(B + '/settings/update');
    check('지금 버전이 마지막 업데이트로 설치한 버전이 아니면 되돌리기 버튼 없음 (두 버전 전으로 가지 않게)', !(await A.locator('[data-update-rollback]').count()));
    // 시험 사이트는 실제로는 CUR 그대로이므로, 기록도 "0.9.0 → CUR" 업데이트로 맞춤
    d1(`UPDATE settings SET v = replace(v, '"to":"${NEW}"', '"to":"${CUR}"') WHERE k = 'update_history'`);
    // 응답이 끊겨 다시 보낸 배포(작업은 이미 정리됨): 방금 그 버전으로 업데이트했으면 성공으로 알림. 다른 버전·직접 배포 기록이면 거부
    {
      d1(`UPDATE settings SET v = json_set(v, '$[0].at', ${Date.now()}) WHERE k = 'update_history'`); // (느린 CI 에서도 "방금(10분 안)" 기록이 되게)
      const before = mock.deploy;
      x = await api('deploy', { version: CUR });
      check('다시 보낸 배포: 방금 같은 버전으로 업데이트했으면 성공 (다시 배포하지 않음)', x.status === 200 && x.j.deployed === CUR && mock.deploy === before, JSON.stringify(x.j));
      x = await api('deploy', { version: NEW });
      check('다시 보낸 배포: 버전이 다르면 거부', x.status === 400, JSON.stringify(x.j));
      x = await api('deploy', {});
      check('다시 보낸 배포: 버전을 안 밝히면 거부', x.status === 400, JSON.stringify(x.j));
      d1(`UPDATE settings SET v = replace(v, '"to":"${CUR}"', '"to":"${CUR}","manual":true') WHERE k = 'update_history'`);
      x = await api('deploy', { version: CUR });
      check('다시 보낸 배포: 직접 배포 기록이면 거부', x.status === 400, JSON.stringify(x.j));
      d1(`UPDATE settings SET v = replace(v, ',"manual":true', '') WHERE k = 'update_history'`);
    }
    mock.current = 'v-secret'; // 업데이트 뒤 비밀값을 바꿔 배포가 하나 더 생긴 상황
    await A.goto(B + '/settings/update');
    check('되돌리기 버튼에 돌아갈 버전 표시', (await A.locator('[data-update-rollback]').innerText()).includes('0.9.0'));
    for (let k = 0; k < 2; k++) {
      A.once('dialog', (dd) => dd.accept());
      await A.click('[data-update-rollback]');
      await A.waitForFunction(() => /되돌렸습니다/.test(document.querySelector('[data-update-status]').textContent), null, { timeout: 15000 }).catch(() => {});
      await A.goto(B + '/settings/update');
    }
    check('되돌리기: 업데이트 직전 버전(v-old)으로, 두 번 눌러도 같은 곳', JSON.stringify(mock.rollbacks) === '["v-old","v-old"]', JSON.stringify(mock.rollbacks));
    check('기록에 "0.9.0(으)로 되돌림"', (await A.locator('.update-history').innerText()).includes('0.9.0(으)로 되돌림'));
    // 되돌리기는 "지금 코드 버전"도 되돌아간 버전으로 바로 적음 (예전 코드가 매 요청마다 버전 확인을 되풀이하지 않게)
    const cvAfter = JSON.parse(d1(`SELECT v FROM settings WHERE k = 'code_version'`))[0].results[0].v;
    check('되돌리기 → 코드 버전 기록도 0.9.0 으로', cvAfter === '0.9.0', cvAfter);
    // (시험 사이트의 코드는 실제로는 그대로이므로, 이 뒤의 시험을 위해 되돌리는 중 표시·버전 기록을 원래대로)
    d1(`UPDATE settings SET v = '' WHERE k = 'update_rollback'`);
    d1(`UPDATE settings SET v = '${CUR}' WHERE k = 'code_version'`);
    // 같은 버전을 다시 설치(복구)한 기록이 맨 위에 있어도, 되돌리기는 그 전의 진짜 업데이트 기준
    const same = JSON.stringify({ from: CUR, to: CUR, at: Date.now(), prev: 'v-same' });
    d1(`UPDATE settings SET v = '[${same},' || substr(v, 2) WHERE k = 'update_history'`);
    await A.goto(B + '/settings/update');
    check('다시 설치 기록은 "다시 설치"로 표시', (await A.locator('.update-history li').first().innerText()).includes(`${CUR} 다시 설치`));
    check('다시 설치 뒤에도 되돌리기 버튼은 업데이트 전 버전(0.9.0) 기준', (await A.locator('[data-update-rollback]').innerText()).includes('0.9.0'));
    // 버튼이 아닌 방법(직접 배포)으로 버전이 바뀌면: "직접 배포" 기록이 생기고 되돌리기 버튼은 숨김, 새 버전 알림 기록은 지움
    //   (마지막 버튼 업데이트는 0.9.0 으로 갔는데, 사이트에는 직접 배포한 CUR 가 돌기 시작한 상황)
    const lastBtn = JSON.stringify({ from: '0.8.0', to: '0.9.0', at: Date.now(), prev: 'v-x' });
    d1(`UPDATE settings SET v = '[${lastBtn},' || substr(v, 2) WHERE k = 'update_history'`);
    d1(`UPDATE settings SET v = '0.9.0' WHERE k = 'code_version'`);
    d1(`INSERT INTO settings (k, v) VALUES ('update_notice', '{"at":${Date.now()},"latest":"9.9.9"}') ON CONFLICT(k) DO UPDATE SET v = excluded.v`);
    // 새 버전으로 처음 들어온 요청 여러 개가 동시에 와도 기록은 한 줄만
    await Promise.all(Array.from({ length: 6 }, () => fetch(B + '/')));
    await A.goto(B + '/settings/update');
    check('직접 배포 기록', (await A.locator('.update-history li').first().innerText()).includes(`0.9.0 → ${CUR} (직접 배포)`));
    check('동시 요청이어도 직접 배포 기록은 한 줄', (await A.locator('.update-history li', { hasText: '(직접 배포)' }).count()) === 1);
    check('직접 배포 뒤에는 되돌리기 버튼 없음', (await A.locator('[data-update-rollback]').count()) === 0);
    // 업데이트 버튼이 이 버전으로 배포하는 중(작업 기록이 이 버전)이면, 새 코드로 먼저 들어온 요청은 "직접 배포"를 덧붙이지 않음
    //  (기록은 배포를 마친 업데이트 쪽이 남김). 되돌리는 중 표시가 있을 때도 같음
    for (const [label, sql] of [
      ['업데이트 중', `INSERT INTO settings (k, v) VALUES ('update_job', '{"version":"${CUR}","chunks":[],"next":0,"deployingAt":${Date.now()}}') ON CONFLICT(k) DO UPDATE SET v = excluded.v`],
      ['되돌리는 중', `INSERT INTO settings (k, v) VALUES ('update_rollback', '{"to":"${CUR}","at":${Date.now()}}') ON CONFLICT(k) DO UPDATE SET v = excluded.v`],
    ]) {
      d1(`UPDATE settings SET v = '' WHERE k IN ('update_job', 'update_rollback')`);
      // 기록의 마지막은 0.9.5 로 간 업데이트 → 지금 버전(CUR)과 달라서, 표시가 없으면 "직접 배포"로 기록되는 상황
      const to095 = JSON.stringify({ from: '0.9.0', to: '0.9.5', at: Date.now(), prev: 'v-y' });
      d1(`UPDATE settings SET v = '[${to095},' || substr(v, 2) WHERE k = 'update_history'`);
      d1(`UPDATE settings SET v = '0.9.5' WHERE k = 'code_version'`);
      d1(sql);
      await fetch(B + '/');
      await A.goto(B + '/settings/update');
      check(`${label}에 새 코드로 들어온 요청은 "직접 배포" 기록을 남기지 않음`, (await A.locator('.update-history li', { hasText: '(직접 배포)' }).count()) === 1);
    }
    d1(`UPDATE settings SET v = '' WHERE k IN ('update_job', 'update_rollback')`);
    // 배포는 됐는데 버튼 쪽 응답을 받기 전에 창을 닫은 경우: 새 코드로 처음 들어온 요청이 업데이트 기록을 마무리 (동시에 와도 한 줄)
    {
      d1(`UPDATE settings SET v = '0.9.7' WHERE k = 'code_version'`);
      d1(`INSERT INTO settings (k, v) VALUES ('update_job', '{"version":"${CUR}","chunks":[],"next":0,"from":"0.9.7","prev":"v-closed","deployingAt":${Date.now()}}') ON CONFLICT(k) DO UPDATE SET v = excluded.v`);
      await Promise.all(Array.from({ length: 4 }, () => fetch(B + '/')));
      const hist = JSON.parse(JSON.parse(d1(`SELECT v FROM settings WHERE k = 'update_history'`))[0].results[0].v);
      const jobLeft = JSON.parse(d1(`SELECT v FROM settings WHERE k = 'update_job'`))[0].results[0].v;
      check('창을 닫아 버튼 쪽 기록이 빠져도 새 코드가 업데이트 기록을 한 줄 남기고 작업 기록을 지움',
        hist.filter((x) => x.prev === 'v-closed').length === 1 && hist[0].from === '0.9.7' && hist[0].to === CUR && hist[0].prev === 'v-closed' && !hist[0].manual && jobLeft === '', JSON.stringify(hist[0]));
      await A.goto(B + '/settings/update');
      check('그 업데이트로 되돌리기 버튼이 나옴', (await A.locator('[data-update-rollback]').innerText()).includes('0.9.7'));
      // 1.2.6 이하의 예전 업데이트 기능이 같은 기록을 한 번 더 남겨도(두 줄) 화면·되돌리기는 한 줄로 봄
      const dup = JSON.stringify(hist[0]);
      d1(`UPDATE settings SET v = '[${dup},' || substr(v, 2) WHERE k = 'update_history'`);
      await A.goto(B + '/settings/update');
      check('바로 이어진 같은 업데이트 기록은 한 줄로', (await A.locator('.update-history li', { hasText: `0.9.7 → ${CUR}` }).count()) === 1);
    }
    // 배포가 퍼지는 동안 예전 코드가 요청을 받아도, 이미 적힌 더 새 버전을 덮어쓰거나 "직접 배포" 줄을 남기지 않음
    d1(`UPDATE settings SET v = '99.0.0' WHERE k = 'code_version'`);
    await Promise.all(Array.from({ length: 3 }, () => fetch(B + '/')));
    const cv = JSON.parse(d1(`SELECT v FROM settings WHERE k = 'code_version'`))[0].results[0].v;
    await A.goto(B + '/settings/update');
    check('예전 코드는 더 새 버전 기록을 덮어쓰지 않음', cv === '99.0.0' && (await A.locator('.update-history li', { hasText: '(직접 배포)' }).count()) === 1, cv);
    d1(`UPDATE settings SET v = '${CUR}' WHERE k = 'code_version'`);
    // 업데이트 기록이 오래됐거나(첫 업데이트면 아예 없음) 버튼이 지금 더 새 버전을 배포하는 중이면, 예전 코드는 버전 기록·작업 기록을 건드리지 않음
    {
      const stale = JSON.stringify({ from: '97.0.0', to: '98.0.0', at: Date.now() - 3600e3, prev: 'v-w' });
      d1(`UPDATE settings SET v = '[${stale},' || substr(v, 2) WHERE k = 'update_history'`);
      d1(`UPDATE settings SET v = '99.0.0' WHERE k = 'code_version'`);
      d1(`INSERT INTO settings (k, v) VALUES ('update_job', '{"version":"99.0.0","chunks":[],"next":0,"deployingAt":${Date.now()}}') ON CONFLICT(k) DO UPDATE SET v = excluded.v`);
      await fetch(B + '/');
      const cvJob = JSON.parse(d1(`SELECT v FROM settings WHERE k = 'code_version'`))[0].results[0].v;
      const jobAfter = JSON.parse(d1(`SELECT v FROM settings WHERE k = 'update_job'`))[0].results[0].v;
      check('더 새 버전으로 배포하는 중(업데이트 기록은 오래됨)에 예전 코드는 버전 기록·작업 기록을 건드리지 않음', cvJob === '99.0.0' && jobAfter.includes('"99.0.0"'), cvJob);
      d1(`UPDATE settings SET v = '' WHERE k = 'update_job'`);
    }
    // 버튼 업데이트·되돌리기가 10분 넘게 없었는데 버전이 내려갔으면(대시보드·wrangler 로 직접 예전 버전 배포) 기록함
    d1(`UPDATE settings SET v = '99.0.0' WHERE k = 'code_version'`);
    const oldBtn = JSON.stringify({ from: '98.0.0', to: '99.0.0', at: Date.now() - 3600e3, prev: 'v-z' });
    d1(`UPDATE settings SET v = '[${oldBtn},' || substr(v, 2) WHERE k = 'update_history'`);
    await fetch(B + '/');
    const cvDown = JSON.parse(d1(`SELECT v FROM settings WHERE k = 'code_version'`))[0].results[0].v;
    await A.goto(B + '/settings/update');
    check('직접 예전 버전으로 배포(업데이트 10분 뒤) → 버전 기록·"직접 배포" 줄', cvDown === CUR && (await A.locator('.update-history li').first().innerText()).includes(`99.0.0 → ${CUR} (직접 배포)`), cvDown);

    // 다른 사람이 Cloudflare 요청을 흉내 낼 수 없음: 토큰은 서버에만, 화면에는 나오지 않음
    check('화면에 API 토큰이 드러나지 않음', !(await A.content()).includes(TOKEN));
    check('브라우저 오류 없음', errors.length === 0, errors.join(' | '));
  } catch (e) {
    check('시험 도중 예외 없음', false, e.stack);
  } finally {
    await b.close();
    try { process.kill(-site.srv.pid, 'SIGTERM'); } catch { /* 이미 꺼짐 */ }
    server.close();
  }
  const fail = results.filter((x) => !x.ok);
  console.log(`\n${results.length - fail.length} / ${results.length} 통과`);
  if (fail.length) { console.log(site.log().slice(-3000)); process.exit(1); }
  process.exit(0);
})();
