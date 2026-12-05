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
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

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

// Cloudflare 가 "새로 올려야 한다"고 답할 파일: 앞쪽 40개 + 가장 큰 파일 (실제로는 이미 있는 파일은 빼고 알려 줌)
const bySize = [...manifest.assets].sort((a, b) => b.size - a.size);
const needAssets = [...new Set([...manifest.assets.slice(0, 40), bySize[0]])];
const needHashes = needAssets.map((a) => a.sha256.slice(0, 32));

// ---------- 가짜 GitHub·Cloudflare ----------
const mock = {
  release: signed(manifest), // 지금 "최신 릴리스"로 보여 줄 update.json
  badSig: false,             // 서명을 망가뜨려 보냄
  tamper: '',                // 이 경로의 파일 내용을 바꿔서 보냄
  uploaded: new Map(),       // Cloudflare 가 받은 파일 (구분값 → 내용)
  uploadErrors: [],
  deploy: null,              // 배포 요청 내용
  rollback: null,            // 되돌리기 요청 내용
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
    // GitHub 릴리스 파일
    if (p === `/gh/${REPO}/releases/latest/download/update.json`) return mock.release ? send(res, 200, mock.release.body, 'application/octet-stream') : send(res, 404, 'Not Found', 'text/plain');
    if (p === `/gh/${REPO}/releases/latest/download/update.json.sig`) {
      if (!mock.release) return send(res, 404, 'Not Found', 'text/plain');
      const s = mock.badSig ? signed({ x: 1 }).sig : mock.release.sig;
      return send(res, 200, s, 'application/octet-stream');
    }
    if (p === `/gh/${REPO}/releases/download/v${NEW}/worker.js`) return send(res, 200, workerCode, 'application/octet-stream');
    if (p === `/api/repos/${REPO}/releases/latest`) return send(res, 200, { body: '- 새 기능 <b>굵게</b>\n- 고친 점', html_url: `https://github.com/${REPO}/releases/tag/v${NEW}`, published_at: '2026-12-01T00:00:00Z' });
    // GitHub 저장소 원본 파일 (raw)
    const rawPrefix = `/raw/${REPO}/${COMMIT}/site/public`;
    if (p.startsWith(rawPrefix)) {
      const rel = p.slice(rawPrefix.length);
      const file = path.join(SITE, 'public', rel);
      if (!file.startsWith(path.join(SITE, 'public') + path.sep) || !fs.existsSync(file)) return send(res, 404, 'Not Found', 'text/plain');
      let data = fs.readFileSync(file);
      if (mock.tamper === rel) data = Buffer.concat([data, Buffer.from('/* 몰래 끼운 코드 */')]);
      return send(res, 200, data, 'application/octet-stream');
    }
    // Cloudflare API
    const cfp = `/cf/accounts/${ACCOUNT}/workers`;
    const auth = req.headers.authorization || '';
    if (p === `${cfp}/scripts/site/assets-upload-session` && req.method === 'POST') {
      if (auth !== `Bearer ${TOKEN}`) return send(res, 403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
      const body = JSON.parse(buf.toString());
      const same = Object.keys(body.manifest).length === manifest.assets.length &&
        manifest.assets.every((a) => body.manifest[a.path] && body.manifest[a.path].hash === a.sha256.slice(0, 32) && body.manifest[a.path].size === a.size);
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
        const asset = needAssets.find((a) => a.sha256.slice(0, 32) === k);
        if (!asset || sha(bytes) !== asset.sha256) mock.uploadErrors.push('wrong content for ' + k);
        mock.uploaded.set(k, bytes);
      }
      const done = needHashes.every((hh) => mock.uploaded.has(hh));
      return send(res, done ? 201 : 202, { success: true, errors: [], result: done ? { jwt: 'completion-jwt' } : {} });
    }
    if (p === `${cfp}/scripts/site` && req.method === 'PUT') {
      if (auth !== `Bearer ${TOKEN}`) return send(res, 403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
      const form = await formOf(req, buf);
      const worker = form.get('worker.js');
      mock.deploy = {
        metadata: JSON.parse(await form.get('metadata').text()),
        code: Buffer.from(await worker.arrayBuffer()), codeType: worker.type,
        extraParts: [...form.keys()].filter((k) => k !== 'metadata' && k !== 'worker.js'),
      };
      return ok(res, { id: 'site' });
    }
    if (p === `${cfp}/scripts/site/deployments`) {
      if (auth !== `Bearer ${TOKEN}`) return send(res, 403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
      if (req.method === 'GET') return ok(res, { deployments: [{ id: 'd2', versions: [{ version_id: 'v-new', percentage: 100 }] }, { id: 'd1', versions: [{ version_id: 'v-old', percentage: 100 }] }] });
      mock.rollback = JSON.parse(buf.toString());
      return ok(res, { id: 'd3' });
    }
    send(res, 404, { success: false, errors: [{ code: 404, message: 'no route ' + p }] });
  } catch (e) {
    send(res, 500, { success: false, errors: [{ code: 500, message: String(e) }] });
  }
});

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
    await A.goto(B + '/install');
    await A.fill('input[name=password]', PW); await A.fill('input[name=password2]', PW);
    await Promise.all([A.waitForNavigation(), A.click('button[type=submit]')]);
    await A.goto(B + '/login');
    await A.fill('input[name=password]', PW); await Promise.all([A.waitForNavigation(), A.click('button[type=submit]')]);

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
    const notes = await A.locator('.update-notes pre').innerHTML();
    check('바뀐 점은 글자로만 표시 (HTML 실행 안 함)', notes.includes('&lt;b&gt;') && !notes.includes('<b>'));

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
    check('같은 버전은 설치 시작 거부', (await api('start')).status === 400);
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

    // 진짜 업데이트: 버튼 → 확인 → 진행 → 배포 → 새 버전 확인
    await A.goto(B + '/settings/update');
    await A.waitForSelector('[data-update-run]:not([hidden])');
    // 시험 사이트는 실제로 바뀌지 않으므로, 배포가 끝난 뒤의 "지금 버전" 응답만 새 버전으로 바꿔 줌
    await A.route('**/settings/update/version', (route) => (mock.deploy ? route.fulfill({ json: { version: NEW } }) : route.continue()));
    A.once('dialog', (d) => d.accept());
    await A.click('[data-update-run]');
    await A.waitForFunction(() => /업데이트를 마쳤습니다|하지 못했습니다|아직 보이지 않습니다/.test(document.querySelector('[data-update-status]').textContent), null, { timeout: 120000 });
    check('업데이트 완료 안내', (await A.locator('[data-update-status]').innerText()).includes('업데이트를 마쳤습니다'));
    check('필요한 파일만 모두 올림', mock.uploaded.size === needHashes.length && needHashes.every((hh) => mock.uploaded.has(hh)), `${mock.uploaded.size}/${needHashes.length}`);
    check('올린 파일 내용이 모두 지문과 같음', mock.uploadErrors.length === 0, mock.uploadErrors.join(', '));
    const d = mock.deploy || { metadata: {} };
    check('배포: 서버 코드 그대로', d.code && sha(d.code) === manifest.worker.sha256);
    check('배포: 정적 파일 완료 표시 사용', d.metadata.assets && d.metadata.assets.jwt === 'completion-jwt');
    check('배포: 호환 날짜·진입 파일', d.metadata.main_module === 'worker.js' && d.metadata.compatibility_date === manifest.compatibility_date);
    check('배포: DB·사진·비밀값 연결 유지', ['d1', 'r2_bucket', 'secret_text', 'plain_text'].every((k) => (d.metadata.keep_bindings || []).includes(k)));
    check('배포: 캐시 규칙(_headers)은 배포 정보 안에', d.metadata.assets && d.metadata.assets.config && d.metadata.assets.config._headers === manifest.headers && d.extraParts.length === 0);
    await A.waitForLoadState('load');
    await A.goto(B + '/settings/update');
    check(`기록에 "${CUR} → ${NEW}"`, (await A.locator('.update-history').innerText()).includes(CUR + ' → ' + NEW));
    check('하다 만 업데이트 안내 없음 (작업 정리됨)', !(await A.content()).includes('하다 만 업데이트'));

    // 되돌리기
    A.once('dialog', (dd) => dd.accept());
    await A.click('[data-update-rollback]');
    await A.waitForFunction(() => /되돌렸습니다/.test(document.querySelector('[data-update-status]').textContent), null, { timeout: 15000 }).catch(() => {});
    check('되돌리기: 직전 배포(v-old)로', mock.rollback && mock.rollback.versions[0].version_id === 'v-old' && mock.rollback.versions[0].percentage === 100, JSON.stringify(mock.rollback));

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
