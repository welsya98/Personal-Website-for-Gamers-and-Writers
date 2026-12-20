// 설치 도우미 시험: 가짜 GitHub·Cloudflare 서버를 띄우고, 설치 도우미(installer/installer.js) 화면에서 설치를 끝까지 눌러 봄.
// 시험용 서명 열쇠를 그때그때 만들어 씀 (배포자의 진짜 열쇠와 무관).
// 실행: tests 폴더에서 `npm run installer-e2e`. 실패가 하나라도 있으면 종료 코드 1.
// 진짜 Cloudflare 대시보드·API 에서의 동작은 여기서 확인할 수 없음 → 실제 계정으로 따로 확인해야 함
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const SITE = path.join(ROOT, 'site');
const PORT = Number(process.env.INSTALLER_E2E_PORT || 8796);
const MOCK_PORT = PORT - 1;
const B = `http://localhost:${PORT}`;
const M = `http://127.0.0.1:${MOCK_PORT}`;
const REPO = 'welsya98/Personal-Website-for-Gamers-and-Writers';
const ACCOUNT = 'fedcba9876543210fedcba9876543210';
const TOKEN = 'test-install-token';
const COMMIT = 'd'.repeat(40);
const NEW = '9.9.9';
const SCRIPT = 'mysite';
const BUCKET = SCRIPT + '-images';
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'site-installer-e2e-'));
process.on('exit', () => { try { fs.rmSync(WORK, { recursive: true, force: true }); } catch { /* 이미 없음 */ } }); // 실패·중단으로 끝나도 지움
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ---------- 설치 도우미가 사이트와 같은 값을 쓰는지 (코드를 한 파일에 따로 두므로) ----------
const INST = fs.readFileSync(path.join(ROOT, 'installer', 'installer.js'), 'utf8');
const pick = (src, re) => (re.exec(src) || [])[1];
const same = (a, b) => a !== undefined && a === b; // (둘 다 못 찾아서 undefined 끼리 같다고 통과하지 않게)
const VERSION_JS = fs.readFileSync(path.join(SITE, 'src', 'version.js'), 'utf8');
const UPDATER = fs.readFileSync(path.join(SITE, 'src', 'updater.js'), 'utf8');
check('서명 확인 열쇠가 site/src/version.js 와 같음', same(pick(INST, /PUBLIC_KEY = '([^']+)'/), pick(VERSION_JS, /RELEASE_PUBLIC_KEY = '([^']+)'/)));
check('저장소 이름이 site/src/version.js 와 같음', same(pick(INST, /REPO = '([^']+)'/), pick(VERSION_JS, /RELEASE_REPO = '([^']+)'/)));
check('파일 종류 표가 원버튼 업데이트와 같음', same(pick(INST, /const TYPES = (\{[\s\S]*?\});/), pick(UPDATER, /const TYPES = (\{[\s\S]*?\});/)));
check('묶음 크기가 원버튼 업데이트와 같음', ['CHUNK_BYTES', 'CHUNK_FILES'].every((k) => same(pick(INST, new RegExp(`const ${k} = ([^;]+);`)), pick(UPDATER, new RegExp(`const ${k} = ([^;]+);`)))));

// ---------- 시험용 릴리스 ----------
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUB = Buffer.from(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)).toString('base64');
const signed = (obj) => { const b = Buffer.from(JSON.stringify(obj)); return { body: b, sig: crypto.sign(null, b, privateKey).toString('base64') }; };
const OUT = path.join(WORK, 'rel');
const fakeWorker = path.join(WORK, 'bundle.js');
fs.writeFileSync(fakeWorker, 'export default { fetch() { return new Response("site"); } };\n');
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-manifest.mjs'), '--version', NEW, '--commit', COMMIT, '--repo', REPO,
  '--worker', fakeWorker, '--out', OUT], { stdio: 'ignore' });
const manifest = JSON.parse(fs.readFileSync(path.join(OUT, 'update.json'), 'utf8'));
const release = signed(manifest);
const workerCode = fs.readFileSync(path.join(OUT, 'worker.js'));
const needAssets = manifest.assets.slice(0, 20); // Cloudflare 가 "새로 올려야 한다"고 답할 파일
const needHashes = needAssets.map((a) => a.cf || a.sha256.slice(32, 64));

// ---------- 가짜 GitHub·Cloudflare ----------
const mock = {
  badSig: false,
  accounts: [{ id: ACCOUNT, name: 'a' }, { id: 'b'.repeat(32), name: 'b' }], // 둘이면 도우미가 계정 ID 를 물어봄
  r2Off: false,              // R2 를 아직 켜지 않은 계정
  d1: [],                    // { uuid, name, tables: [], state: null|{} }
  buckets: new Set(),
  sessionFail: 0,            // 정적 파일 올리기 준비를 이 횟수만큼 거절
  uploaded: new Map(),
  uploadErrors: [],
  deploy: null,
};
const send = (res, status, body, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const ok = (res, result) => send(res, 200, { success: true, errors: [], messages: [], result });
const fail = (res, status, code, message) => send(res, status, { success: false, errors: [{ code, message }], result: null });
const readBody = (req) => new Promise((r) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => r(Buffer.concat(parts))); });
const formOf = (req, buf) => new Response(buf, { headers: { 'content-type': req.headers['content-type'] } }).formData();

// D1 SQL 흉내: 설치 도우미가 보내는 문장만
function runSql(db, { sql, params = [] }) {
  if (/^SELECT COUNT\(\*\) AS n FROM sqlite_master WHERE type = 'table' AND name = \?$/.test(sql)) return [{ n: params[0] === 'installer_state' && db.state ? 1 : 0 }];
  if (/^SELECT name FROM sqlite_master WHERE type = 'table'/.test(sql)) return db.tables.filter((t) => t !== params[0]).map((name) => ({ name }));
  if (/^CREATE TABLE IF NOT EXISTS installer_state/.test(sql)) { db.state = db.state || {}; return []; }
  if (/^SELECT v FROM installer_state/.test(sql)) return db.state && db.state.bucket ? [{ v: db.state.bucket }] : [];
  if (/^INSERT OR REPLACE INTO installer_state/.test(sql)) { db.state = db.state || {}; db.state.bucket = params[0]; return []; }
  if (/^DROP TABLE IF EXISTS installer_state/.test(sql)) { db.state = null; return []; }
  if (/^CREATE TABLE IF NOT EXISTS settings \(k TEXT PRIMARY KEY, v TEXT\)$/.test(sql)) { if (!db.tables.includes('settings')) db.tables.push('settings'); return []; }
  if (/^INSERT OR REPLACE INTO settings \(k, v\) VALUES \('install_key', \?\)$/.test(sql)) { const same = db.installKey && db.installKey.v === params[0]; db.installKey = { v: params[0], beforeDeploy: same ? db.installKey.beforeDeploy : !mock.deploy }; return []; } // (같은 열쇠는 처음 적은 때로)
  if (/^SELECT COUNT\(\*\) AS n FROM settings WHERE k <> 'install_key'$/.test(sql)) return [{ n: db.settingsOther || 0 }]; // (NULL 줄은 세지 못함)
  if (/^SELECT COUNT\(\*\) AS n FROM sqlite_master WHERE type IN \('view', 'trigger'\)/.test(sql)) return [{ n: db.views || 0 }];
  if (/^SELECT COUNT\(\*\) AS n, COUNT\(CASE WHEN k = 'install_key' THEN 1 END\) AS mine FROM settings$/.test(sql)) {
    const mine = db.installKey ? 1 : 0;
    return [{ n: mine + (db.settingsOther || 0) + (db.settingsNull || 0), mine }];
  }
  throw new Error('알 수 없는 SQL: ' + sql);
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, M);
  const p = decodeURIComponent(u.pathname);
  const buf = await readBody(req);
  try {
    // GitHub 릴리스 파일 (최신 · 버전 지정 모두)
    for (const base of [`/gh/${REPO}/releases/latest/download/`, `/gh/${REPO}/releases/download/v${NEW}/`]) {
      if (p === base + 'update.json') return send(res, 200, release.body, 'application/octet-stream');
      if (p === base + 'update.json.sig') return send(res, 200, mock.badSig ? signed({ x: 1 }).sig : release.sig, 'application/octet-stream');
    }
    if (p === `/gh/${REPO}/releases/download/v${NEW}/worker.js`) return send(res, 200, workerCode, 'application/octet-stream');
    const rawPrefix = `/raw/${REPO}/${COMMIT}/site/public`;
    if (p.startsWith(rawPrefix)) {
      const file = path.join(SITE, 'public', p.slice(rawPrefix.length));
      if (!file.startsWith(path.join(SITE, 'public') + path.sep) || !fs.existsSync(file)) return send(res, 404, 'Not Found', 'text/plain');
      return send(res, 200, fs.readFileSync(file), 'application/octet-stream');
    }
    // Cloudflare API
    const auth = req.headers.authorization || '';
    const A = `/cf/accounts/${ACCOUNT}`;
    if (p.startsWith('/cf/') && !p.startsWith(`${A}/workers/assets/upload`) && auth !== `Bearer ${TOKEN}`) return fail(res, 403, 10000, 'Authentication error');
    if (p === '/cf/accounts') return ok(res, mock.accounts);
    if (p === `${A}/workers/scripts/${SCRIPT}/deployments`) return ok(res, { deployments: [{ id: 'd1', versions: [{ version_id: 'hello', percentage: 100 }] }] });
    if (p === `${A}/d1/database` && req.method === 'GET') {
      const name = u.searchParams.get('name');
      return ok(res, mock.d1.filter((d) => !name || d.name.includes(name)).map((d) => ({ uuid: d.uuid, name: d.name })));
    }
    if (p === `${A}/d1/database` && req.method === 'POST') {
      const { name } = JSON.parse(buf.toString());
      if (mock.d1.some((d) => d.name === name)) return fail(res, 400, 7502, 'A database with that name already exists');
      const db = { uuid: crypto.randomUUID(), name, tables: [], state: null };
      mock.d1.push(db);
      return ok(res, { uuid: db.uuid, name });
    }
    const q = new RegExp(`^${A}/d1/database/([0-9a-f-]+)/query$`).exec(p);
    if (q && req.method === 'POST') {
      const db = mock.d1.find((d) => d.uuid === q[1]);
      if (!db) return fail(res, 404, 7404, 'database not found');
      const body = JSON.parse(buf.toString());
      if (mock.keyFail && (body.batch || [body]).some((st) => /install_key/.test(st.sql) && /^INSERT/.test(st.sql))) { mock.keyFail -= 1; return fail(res, 400, 7500, 'key write refused'); }
      return ok(res, (body.batch || [body]).map((st) => ({ success: true, meta: {}, results: runSql(db, st) })));
    }
    if (p === `${A}/r2/buckets` && req.method === 'GET') {
      if (mock.r2Off) return fail(res, 403, 10042, 'Please enable R2 through the Cloudflare Dashboard.');
      return ok(res, { buckets: [...mock.buckets].map((name) => ({ name })) });
    }
    if (p === `${A}/r2/buckets` && req.method === 'POST') {
      if (mock.r2Off) return fail(res, 403, 10042, 'Please enable R2 through the Cloudflare Dashboard.');
      const { name } = JSON.parse(buf.toString());
      if (mock.buckets.has(name)) return fail(res, 409, 10004, 'The bucket you tried to create already exists');
      mock.buckets.add(name);
      return ok(res, { name });
    }
    const rb = new RegExp(`^${A}/r2/buckets/([a-z0-9-]+)$`).exec(p);
    if (rb && req.method === 'GET') return mock.buckets.has(rb[1]) ? ok(res, { name: rb[1] }) : fail(res, 404, 10006, 'The specified bucket does not exist.');
    if (p === `${A}/workers/scripts/${SCRIPT}/assets-upload-session` && req.method === 'POST') {
      if (mock.sessionFail > 0) { mock.sessionFail--; return fail(res, 400, 10021, 'session error'); }
      const body = JSON.parse(buf.toString());
      const same = Object.keys(body.manifest).length === manifest.assets.length &&
        manifest.assets.every((a) => body.manifest[a.path] && body.manifest[a.path].hash === (a.cf || a.sha256.slice(32, 64)));
      if (!same) mock.uploadErrors.push('upload-session manifest mismatch');
      mock.uploaded.clear();
      const buckets = [];
      for (let i = 0; i < needHashes.length; i += 10) buckets.push(needHashes.slice(i, i + 10));
      return ok(res, { jwt: 'install-session-jwt', buckets });
    }
    if (p === `${A}/workers/assets/upload` && req.method === 'POST') {
      if (auth !== 'Bearer install-session-jwt' || u.searchParams.get('base64') !== 'true') return fail(res, 401, 1, 'bad jwt');
      const form = await formOf(req, buf);
      for (const [k, v] of form.entries()) {
        const bytes = Buffer.from(await v.text(), 'base64');
        const asset = needAssets.find((a) => (a.cf || a.sha256.slice(32, 64)) === k);
        if (!asset || sha(bytes) !== asset.sha256) mock.uploadErrors.push('wrong content for ' + k);
        mock.uploaded.set(k, bytes);
      }
      const done = needHashes.every((hh) => mock.uploaded.has(hh));
      return send(res, done ? 201 : 202, { success: true, errors: [], result: done ? { jwt: 'install-completion-jwt' } : {} });
    }
    if (p === `${A}/workers/scripts/${SCRIPT}` && req.method === 'PUT') {
      if (mock.putFail) { mock.putFail -= 1; return fail(res, 400, 10021, 'deploy refused'); }
      const form = await formOf(req, buf);
      mock.deploy = { metadata: JSON.parse(await form.get('metadata').text()), code: Buffer.from(await form.get('worker.js').arrayBuffer()) };
      return ok(res, { id: SCRIPT });
    }
    fail(res, 404, 404, 'no route ' + req.method + ' ' + p);
  } catch (e) {
    fail(res, 500, 500, String(e));
  }
});

async function startInstaller() {
  // 설치 도우미는 파일 하나라, 그 파일만 둔 폴더에서 띄움 (대시보드에 붙여넣은 것과 같은 상태)
  const dir = path.join(WORK, 'worker');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'installer', 'installer.js'), path.join(dir, 'installer.js'));
  fs.writeFileSync(path.join(dir, 'wrangler.toml'), 'name = "installer-test"\nmain = "installer.js"\ncompatibility_date = "2026-11-01"\n');
  const vars = {
    RELEASE_PUBLIC_KEY: PUB, INSTALL_SCRIPT_NAME: SCRIPT,
    UPDATE_GITHUB_BASE: `${M}/gh`, UPDATE_RAW_BASE: `${M}/raw`, UPDATE_CF_API: `${M}/cf`,
  };
  const args = ['wrangler', 'dev', '--config', path.join(dir, 'wrangler.toml'), '--port', String(PORT), '--persist-to', path.join(WORK, 'state')];
  for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
  const srv = spawn('npx', args, { cwd: SITE, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 90; i++) {
    try { const r = await fetch(B + '/__install/ping'); if (r.status) return { srv, log: () => log }; } catch { /* 아직 안 뜸 */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('시험 서버가 뜨지 않았습니다:\n' + log);
}

// 새 사이트의 관리자 비밀번호 화면(설치 도우미는 이 화면이 열려야 사이트로 바뀐 것으로 봄)
const SITE_INSTALL = '<h1>설치</h1><form method="post" action="/install" class="stack"><input name="key"><input type="password" name="password"><input type="password" name="password2"></form>';
const SITE_404 = '<p class="empty">찾는 글이나 페이지가 없습니다.</p>';
const CF_ERROR = '<!DOCTYPE html><title>Error 1101</title><h1>Worker threw exception</h1>';

(async () => {
  // ---------- Worker 이름 길이 (R2 이름 '이름-images' 가 63자를 넘지 않게 56자까지) — 서버 없이 바로 불러서 확인 ----------
  const mod = (await import(require('url').pathToFileURL(path.join(ROOT, 'installer', 'installer.js')).href)).default;
  const at = (name, p = '/', init) => mod.fetch(new Request(`https://${name}.acct.workers.dev${p}`, init), {});
  const long = 'a'.repeat(57);
  const ok56 = 'b'.repeat(56);
  const checkLong = await (await at(long, '/__install/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) })).json();
  check('Worker 이름이 57자 이상이면 길이를 안내 (화면·연결 확인)', (await (await at(long)).text()).includes('56자 이하') && /너무 깁니다/.test(checkLong.error || ''), checkLong.error);
  check('Worker 이름 56자는 그대로 받음', (await (await at(ok56)).text()).includes(`<b>${ok56}</b>`));

  await new Promise((r) => server.listen(MOCK_PORT, '127.0.0.1', r));
  const inst = await startInstaller();
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1000, height: 900 } });
  const P = await ctx.newPage();
  const errors = [];
  P.on('pageerror', (e) => errors.push(e.message));
  P.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const msg = async (sel) => ((await P.locator(sel).isVisible()) ? (await P.locator(sel).innerText()) : '');
  const install = async () => {
    P.once('dialog', (d) => d.accept());
    await P.click('#btn-install');
    await P.waitForFunction(() => !document.getElementById('install-msg').hidden || /설치를 마쳤습니다|아직 열리지/.test(document.getElementById('status').textContent), null, { timeout: 120000 });
  };
  try {
    // ---------- 화면 ----------
    let r = await P.goto(B + '/');
    const csp = r.headers()['content-security-policy'] || '';
    check('설치 화면: 사이트 이름·만들 저장소 표시', (await P.content()).includes(`<b>${SCRIPT}</b>`) && (await P.content()).includes(BUCKET));
    check('설치 화면: 스크립트 제한(nonce)·캐시 안 함', /script-src 'nonce-[0-9a-f]{32}'/.test(csp) && r.headers()['cache-control'] === 'no-store', csp);
    r = await P.request.post(B + '/__install/check', { data: { token: TOKEN }, headers: { Origin: 'https://evil.example' } });
    check('다른 사이트에서 보낸 요청은 거절', r.status() === 400);
    const odd = [];
    for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) {
      const x = await P.request.post(B + '/__install/' + name, { data: { token: TOKEN } });
      if (x.status() !== 404) odd.push(`${name}=${x.status()}`);
    }
    check('정해 둔 요청 이름만 받음 (constructor 등은 404)', odd.length === 0, odd.join(', '));

    // ---------- 1. 연결 확인 ----------
    // 계정이 하나뿐이면 토큰만으로 계정 ID 를 알아냄
    mock.accounts = [{ id: ACCOUNT, name: 'a' }];
    const Q = await ctx.newPage();
    await Q.goto(B + '/');
    await Q.fill('#token', TOKEN);
    await Q.click('#btn-check');
    await Q.waitForSelector('#step-install:not([hidden])');
    check('계정이 하나면 계정 ID 를 묻지 않음', await Q.locator('#account-box').isHidden());
    await Q.close();

    // 계정이 둘이거나 토큰으로 계정을 볼 수 없으면 계정 ID 를 물어봄
    mock.accounts = [{ id: ACCOUNT, name: 'a' }, { id: 'b'.repeat(32), name: 'b' }];
    await P.fill('#token', 'wrong-token');
    await P.click('#btn-check');
    await P.waitForSelector('#account-box:not([hidden])');
    check('계정을 자동으로 못 찾으면 계정 ID 입력칸', await P.locator('#account').isVisible());
    await P.fill('#account', ACCOUNT);
    await P.click('#btn-check');
    await P.waitForSelector('#check-msg:not([hidden])');
    check('틀린 토큰: 권한 안내', /토큰이 맞지 않거나 권한이 부족/.test(await msg('#check-msg')), await msg('#check-msg'));

    await P.fill('#token', '  ' + TOKEN + '\u200b '); // 복사할 때 딸려 온 공백·보이지 않는 글자
    await P.fill('#account', '1a2b3c4d-1a2b-1a2b-1a2b-1a2b3c4d5e6f');
    await P.click('#btn-check');
    await P.waitForFunction(() => /데이터베이스 ID/.test(document.getElementById('check-msg').textContent));
    check('D1 ID 를 잘못 넣으면 안내', /데이터베이스 ID/.test(await msg('#check-msg')), await msg('#check-msg'));

    // R2 를 아직 켜지 않은 계정
    mock.r2Off = true;
    await P.fill('#account', ACCOUNT);
    await P.click('#btn-check');
    await P.waitForFunction(() => /R2/.test(document.getElementById('check-msg').textContent));
    check('R2 를 안 켰으면 켜는 방법 안내', /R2 객체 스토리지에서 무료 요금제/.test(await msg('#check-msg')), await msg('#check-msg'));
    mock.r2Off = false;

    // 서명이 틀린 릴리스
    mock.badSig = true;
    await P.click('#btn-check');
    await P.waitForFunction(() => /서명/.test(document.getElementById('check-msg').textContent));
    check('서명이 틀리면 설치하지 않음', /서명이 맞지 않아/.test(await msg('#check-msg')));
    mock.badSig = false;

    await P.click('#btn-check');
    await P.waitForSelector('#step-install:not([hidden])');
    check('연결 확인 통과: 버전·서명·저장소 이름', (await P.locator('#check-list').innerText()).includes(`${NEW} — 제작자 서명 확인됨`) && (await P.locator('#check-list').innerText()).includes(`R2 ${BUCKET}`));

    // ---------- 2. 설치: 남의 데이터는 건드리지 않음 ----------
    mock.d1.push({ uuid: crypto.randomUUID(), name: SCRIPT, tables: ['posts', 'settings'], state: null });
    await install();
    check('같은 이름의 D1 에 내용이 있으면 멈춤', /이미 내용이 있습니다/.test(await msg('#install-msg')), await msg('#install-msg'));
    check('…그 D1 의 내용은 그대로', mock.d1[0].tables.length === 2 && mock.d1[0].state === null);
    mock.d1 = [{ uuid: crypto.randomUUID(), name: SCRIPT, tables: ['settings'], state: null, settingsOther: 3 }];
    await install();
    check('같은 이름의 D1 에 settings 표만 있어도 설치 열쇠 말고 다른 줄이 있으면 멈춤', /이미 내용이 있습니다/.test(await msg('#install-msg')), await msg('#install-msg'));
    // "열쇠 한 줄뿐"은 정확히: 빈 settings 표, 키가 NULL 인 줄, 뷰·트리거가 있으면 남의 데이터일 수 있어 멈춤
    for (const [label, extra] of [
      ['settings 표가 비어 있음', {}],
      ['열쇠 말고 키가 NULL 인 줄이 있음', { installKey: { v: 'k' }, settingsNull: 1 }],
      ['열쇠 한 줄뿐이지만 뷰·트리거가 있음', { installKey: { v: 'k' }, views: 1 }],
    ]) {
      mock.d1 = [{ uuid: crypto.randomUUID(), name: SCRIPT, tables: ['settings'], state: null, ...extra }];
      await install();
      check(`같은 이름의 D1 에서 ${label} → 멈춤`, /이미 내용이 있습니다/.test(await msg('#install-msg')), await msg('#install-msg'));
    }
    // 이 도우미의 기록 표(installer_state)가 남아 있으면 열쇠를 적다 만 빈 settings 표는 다시 씀. 남의 줄이 섞여 있으면 여전히 멈춤
    // (기록 표의 R2 이름이 이 사이트 것이어야 함: 이름만 같은 남의 표, R2 이름을 적기 전의 표는 멈춤)
    for (const [label, extra] of [
      ['settings 표가 비어 있음', {}],
      ['settings 에 열쇠 말고 다른 줄이 있음', { installKey: { v: 'k' }, settingsOther: 1 }],
      ['settings 에 키가 NULL 인 줄만 있음', { settingsNull: 1 }],
      ['기록 표의 R2 이름이 다르고 settings 표가 비어 있음', { state: { bucket: 'other-images' } }],
      ['기록 표에 R2 이름이 없고 settings 표가 비어 있음', { state: {} }],
    ]) {
      // (D1 단계를 지나면 R2 를 거쳐 파일 올리기 준비에서 멈추게 함)
      mock.d1 = [{ uuid: crypto.randomUUID(), name: SCRIPT, tables: ['settings'], state: { bucket: BUCKET }, ...extra }];
      mock.buckets.delete(BUCKET); mock.sessionFail = 1;
      await install();
      const m = await msg('#install-msg');
      const reused = /거절/.test(m) && !/이미 내용이 있습니다/.test(m) && mock.d1.length === 1;
      check(`기록 표가 남은 같은 이름의 D1 에서 ${label} → ${label === 'settings 표가 비어 있음' ? '다시 씀' : '멈춤'}`, label === 'settings 표가 비어 있음' ? reused : (!reused && /이미 내용이 있습니다/.test(m)), m);
    }
    mock.buckets.delete(BUCKET); mock.sessionFail = 0;

    mock.d1 = []; // (이용자가 대시보드에서 그 D1 을 지웠다고 침)
    mock.buckets.add(BUCKET); // 다른 사이트의 R2 가 같은 이름으로 있음
    await install();
    check('같은 이름의 R2 가 이 도우미가 만든 것이 아니면 멈춤', /사진 저장소\(mysite-images\)가 이미 있습니다/.test(await msg('#install-msg')), await msg('#install-msg'));
    check('…새로 만든 D1 은 하나뿐', mock.d1.length === 1 && mock.d1[0].name === SCRIPT);

    // 중간 실패 뒤 다시: 이 도우미가 만든 D1·R2 는 다시 씀
    mock.buckets.delete(BUCKET);
    mock.sessionFail = 1;
    await install();
    check('중간 실패는 오류로 알림', /거절/.test(await msg('#install-msg')), await msg('#install-msg'));
    check('…R2 는 만들어졌고 D1 에 "내가 만든 것"으로 적힘', mock.buckets.has(BUCKET) && mock.d1[0].state && mock.d1[0].state.bucket === BUCKET);

    // 설치 열쇠를 적지 못하면 배포하지 않고 멈춤 → 설치 도우미가 남아 있어 다시 할 수 있음
    mock.keyFail = 1;
    await install();
    check('설치 열쇠 저장에 실패하면 배포 전에 멈추고 알림', /거절/.test(await msg('#install-msg')) && !mock.deploy, await msg('#install-msg'));
    // 열쇠를 적은 뒤 배포가 실패: D1 에는 열쇠 한 줄만 있음 → 다시 할 때 "내용 있음"으로 막지 않음
    mock.putFail = 1;
    await install();
    check('열쇠를 적은 뒤 배포 실패는 오류로 알림', /거절/.test(await msg('#install-msg')) && !mock.deploy && mock.d1[0].tables.includes('settings'), await msg('#install-msg'));

    // ---------- 3. 설치 끝까지 (배포 응답이 끊겨도 사이트로 바뀌었으면 완료) ----------
    let lost = 0;
    await P.route('**/__install/deploy', async (route) => {
      const resp = await route.fetch();
      if (!lost && mock.deploy) { lost = 1; return route.abort('connectionreset'); }
      return route.fulfill({ response: resp });
    });
    // 시험 도우미는 실제로 사이트로 바뀌지 않으므로, 배포 뒤에는 "사이트의 응답"을 흉내 냄
    await P.route('**/__install/ping', (route) => (mock.deploy ? route.fulfill({ status: 404, contentType: 'text/html', body: '<p>site</p>' }) : route.continue()));
    await P.route('**/install', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: SITE_INSTALL }));
    await install();
    await P.waitForURL(/\/install#/, { timeout: 15000 }).catch(() => {});
    const ik = mock.d1[0] && mock.d1[0].installKey;
    check('설치 완료 → /install#설치 열쇠(관리자 비밀번호)로 이동', ik && /^[0-9a-f]{32}$/.test(ik.v) && P.url() === B + '/install#' + ik.v, P.url() + ' ' + (await msg('#install-msg')));
    check('설치 열쇠는 배포 전에 적음 (배포가 설치 도우미를 사이트로 바꾸므로 그 뒤엔 다시 할 수 없음)', ik && ik.beforeDeploy);
    check('배포 응답이 끊겨도 완료로 처리', lost === 1);
    check('D1·R2 를 더 만들지 않고 다시 씀 (열쇠 한 줄만 든 D1 포함)', mock.d1.filter((x) => x.name === SCRIPT).length === 1 && mock.buckets.size === 1);
    check('필요한 정적 파일을 모두 올림 (지문 일치)', needHashes.every((hh) => mock.uploaded.has(hh)) && mock.uploadErrors.length === 0, mock.uploadErrors.join(', '));
    const d = mock.deploy || { metadata: {} };
    const bind = Object.fromEntries((d.metadata.bindings || []).map((x) => [x.name, x]));
    check('배포: 서버 코드 그대로·호환 날짜·진입 파일', d.code && sha(d.code) === manifest.worker.sha256 && d.metadata.main_module === 'worker.js' && d.metadata.compatibility_date === manifest.compatibility_date);
    check('배포: 정적 파일 완료 표시·캐시 규칙', d.metadata.assets && d.metadata.assets.jwt === 'install-completion-jwt' && d.metadata.assets.config && d.metadata.assets.config._headers === manifest.headers);
    check('배포: D1·R2 연결', bind.DB && bind.DB.type === 'd1' && bind.DB.database_id === mock.d1[0].uuid && bind.BUCKET && bind.BUCKET.type === 'r2_bucket' && bind.BUCKET.bucket_name === BUCKET);
    check('배포: 토큰은 비밀값으로 (공백 정리됨)', bind.CF_API_TOKEN && bind.CF_API_TOKEN.type === 'secret_text' && bind.CF_API_TOKEN.text === TOKEN);
    check('배포: 계정 ID·Worker 이름', bind.CF_ACCOUNT_ID && bind.CF_ACCOUNT_ID.text === ACCOUNT && bind.CF_WORKER_NAME && bind.CF_WORKER_NAME.text === SCRIPT && bind.CF_WORKER_NAME.type === 'plain_text');
    check('배포: 로그 켜 둠', d.metadata.observability && d.metadata.observability.enabled === true);
    check('설치 기록 표는 지움', mock.d1[0].state === null);
    check('토큰이 서버 기록에 남지 않음', !inst.log().includes(TOKEN));

    // ---------- 4. 열쇠를 잃지 않게: 결과가 불확실하거나 사이트가 늦게 열릴 때 ----------
    // (새 창에는 위의 "사이트로 바뀜" 흉내가 없음 → 설치 도우미가 계속 대답 = 사이트로 바뀌지 않음)
    mock.accounts = [{ id: ACCOUNT, name: 'a' }];
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: B });
    // (앞 설치가 끝나며 "이 도우미가 만든 R2" 기록을 지웠으므로, 시나리오마다 R2 를 비워 처음처럼 만듦)
    const fresh = async () => {
      mock.buckets.delete(BUCKET);
      const R = await ctx.newPage();
      R.on('pageerror', (e) => errors.push(e.message));
      await R.goto(B + '/');
      await R.fill('#token', TOKEN);
      await R.click('#btn-check');
      await R.waitForSelector('#step-install:not([hidden])');
      R.once('dialog', (dd) => dd.accept());
      await R.click('#btn-install');
      await R.waitForFunction(() => !document.getElementById('install-msg').hidden || /설치를 마쳤습니다|아직 열리지/.test(document.getElementById('status').textContent), null, { timeout: 240000 });
      return R;
    };
    const guarded = (R) => R.evaluate(() => { const ev = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(ev); return ev.defaultPrevented; });
    const keyUrl = () => B + '/install#' + mock.d1[0].installKey.v;

    // ① 배포 응답이 계속 끊기고 사이트로도 바뀌지 않음 → 배포됐을 수도 있음: 주소·복사 버튼·창 닫기 경고
    {
      mock.buckets.delete(BUCKET);
      const R = await ctx.newPage();
      R.on('pageerror', (e) => errors.push(e.message));
      await R.route('**/__install/deploy', async (route) => { await route.fetch(); return route.abort('connectionreset'); });
      await R.goto(B + '/');
      await R.fill('#token', TOKEN);
      await R.click('#btn-check');
      await R.waitForSelector('#step-install:not([hidden])');
      R.once('dialog', (dd) => dd.accept());
      await R.click('#btn-install');
      await R.waitForFunction(() => !document.getElementById('install-msg').hidden, null, { timeout: 240000 });
      check('배포 결과가 불확실하면 /install#열쇠 주소를 보여 줌', await R.locator('#key-box').isVisible().catch(() => false)
        && await R.locator('#key-url').innerText().catch(() => '') === keyUrl(), await R.locator('#install-msg').innerText());
      check('…창 닫기 경고는 켜 둠', await guarded(R));
      check('…브라우저 저장 공간에도 같은 열쇠', await R.evaluate(() => localStorage.getItem('install-key')) === mock.d1[0].installKey.v);
      await R.click('#btn-copy').catch(() => {});
      await R.waitForFunction(() => /복사했습니다/.test((document.getElementById('copy-msg') || {}).textContent || ''), null, { timeout: 5000 }).catch(() => {});
      check('…[주소 복사]를 누르면 그 주소가 복사됨', await R.evaluate(() => navigator.clipboard.readText()).catch(() => '') === keyUrl());
      // 안내대로 같은 창에서 [설치]를 다시 누름 → 같은 열쇠를 다시 쓰고, 보여 준 주소도 그대로
      const firstKey = mock.d1[0].installKey.v, firstUrl = keyUrl();
      mock.buckets.delete(BUCKET); mock.deploy = null;
      R.once('dialog', (dd) => dd.accept());
      await R.click('#btn-install');
      check('…같은 창에서 [설치]를 다시 눌러도 주소는 그대로 보임', await R.locator('#key-box').isVisible().catch(() => false)
        && await R.locator('#key-url').innerText().catch(() => '') === firstUrl
        && await R.evaluate(() => localStorage.getItem('install-key')) === firstKey);
      await R.waitForFunction(() => !document.getElementById('install-msg').hidden, null, { timeout: 240000 });
      check('…다시 시도해도 같은 열쇠를 D1·저장 공간·주소에 씀', !!mock.deploy && mock.d1[0].installKey.v === firstKey
        && await R.evaluate(() => localStorage.getItem('install-key')) === firstKey
        && await R.locator('#key-url').innerText().catch(() => '') === firstUrl, await R.locator('#install-msg').innerText());
      // 그다음 시도는 배포 전에 확실히 실패 → 앞에서 보여 준 주소(여전히 쓸 수 있음)와 창 닫기 경고는 그대로
      mock.buckets.delete(BUCKET); mock.keyFail = 1; await R.unroute('**/__install/deploy');
      R.once('dialog', (dd) => dd.accept());
      await R.click('#btn-install');
      await R.waitForFunction(() => /거절/.test(document.getElementById('install-msg').textContent), null, { timeout: 240000 });
      check('…그 뒤 다시 시도가 실패해도 앞의 주소·창 닫기 경고는 남음', await R.locator('#key-box').isVisible().catch(() => false)
        && await R.locator('#key-url').innerText().catch(() => '') === firstUrl && await guarded(R));
      await R.close();
    }
    // ② 정말 실패한 경우(배포 요청을 다시 보낸 것이 아님) → 주소를 보여 주지 않고 경고도 끔
    mock.keyFail = 1;
    {
      const R = await fresh();
      check('배포 전에 실패하면 주소를 보여 주지 않음', /거절/.test(await R.locator('#install-msg').innerText()) && !(await R.locator('#key-box').isVisible().catch(() => false)));
      check('…창 닫기 경고도 끔', !(await guarded(R)));
      await R.close();
    }
    // ③ 배포는 됐지만 사이트가 늦게 열림 → 같은 주소·복사 버튼·경고
    {
      const R = await fresh();
      check('사이트가 늦게 열리면 같은 주소·[주소 복사] 버튼', /아직 열리지/.test(await R.locator('#status').innerText())
        && await R.locator('#key-box').isVisible().catch(() => false) && await R.locator('#key-url').innerText().catch(() => '') === keyUrl()
        && await R.locator('#btn-copy').isVisible().catch(() => false));
      check('…창 닫기 경고는 켜 둠', await guarded(R));
      await R.close();
    }
    // ---------- 5. 사이트로 바뀌었는지 판정 (엉뚱한 응답·대답 없는 요청·다른 버전) ----------
    check('설치 도우미가 찾는 표시가 실제 사이트의 비밀번호 화면에 있음',
      ['action="/install"', 'name="password2"'].every((t) => fs.readFileSync(path.join(ROOT, 'site', 'src', 'install.js'), 'utf8').includes(t)));
    {
      const page0 = await (await at(SCRIPT)).text();
      check('설치 도우미 화면에는 비밀번호 화면 표시가 없음', !page0.includes('action="/install"') && !page0.includes('name="password2"'));
    }
    mock.keyFail = 0;
    // 배포 뒤 대답을 흉내 냄: ping·/install 응답을 시나리오마다 바꿈
    const begin = async (ping, inst, deploy) => {
      mock.buckets.delete(BUCKET); mock.deploy = null;
      const R = await ctx.newPage();
      R.on('pageerror', (e) => errors.push(e.message));
      await R.route('**/__install/ping', (route) => (mock.deploy ? ping(route) : route.continue()));
      await R.route('**/install', (route) => inst(route));
      if (deploy) await R.route('**/__install/deploy', deploy);
      await R.goto(B + '/');
      await R.fill('#token', TOKEN);
      await R.click('#btn-check');
      await R.waitForSelector('#step-install:not([hidden])');
      R.once('dialog', (dd) => dd.accept());
      await R.click('#btn-install');
      return R;
    };
    const done = (R, ms) => R.waitForURL(/\/install#/, { timeout: ms }).then(() => true, () => false);
    // ⑤-1 배포 뒤 Cloudflare 오류 페이지만 옴 → 완료로 보지 않음, 사이트 화면이 열리면 그때 완료
    {
      let ready = false;
      const R = await begin(
        (route) => route.fulfill({ status: ready ? 404 : 500, contentType: 'text/html', body: ready ? SITE_404 : CF_ERROR }),
        (route) => route.fulfill({ status: ready ? 200 : 500, contentType: 'text/html', body: ready ? SITE_INSTALL : CF_ERROR }));
      await R.waitForFunction(() => /\/install#/.test(location.href) || /사이트가 열리기를 기다리는/.test((document.getElementById('status') || {}).textContent || ''), null, { timeout: 120000 });
      check('배포 뒤 오류 페이지만 오면 완료로 보지 않음', !(await done(R, 8000)), R.url());
      ready = true;
      check('…사이트 비밀번호 화면이 열리면 완료', await done(R, 15000), R.url());
      await R.close();
    }
    // ⑤-2 /install 이 열리지만 비밀번호 화면이 아님(설치 도우미 화면 등) → 완료로 보지 않음
    {
      const R = await begin(
        (route) => route.fulfill({ status: 404, contentType: 'text/html', body: SITE_404 }),
        (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>개인 홈페이지 설치 도우미</h1>' }));
      await R.waitForFunction(() => /\/install#/.test(location.href) || /사이트가 열리기를 기다리는/.test((document.getElementById('status') || {}).textContent || ''), null, { timeout: 120000 });
      check('/install 이 비밀번호 화면이 아니면 완료로 보지 않음', !(await done(R, 8000)), R.url());
      await R.close();
    }
    // ⑤-2b 배포가 퍼지는 사이: ping 은 새 사이트, /install 은 아직 실제 설치 도우미가 받음 → 완료로 보지 않음
    {
      // (완료로 보면 /install 로 옮기지만 실제 설치 도우미가 / 로 되돌리므로, 마지막 주소가 아니라 옮기려 했는지를 봄)
      let moved = false;
      const R = await begin(
        (route) => route.fulfill({ status: 404, contentType: 'text/html', body: SITE_404 }),
        (route) => { if (route.request().isNavigationRequest()) moved = true; return route.continue(); });
      await R.waitForFunction(() => /사이트가 열리기를 기다리는/.test((document.getElementById('status') || {}).textContent || ''), null, { timeout: 120000 }).catch(() => {});
      await R.waitForTimeout(8000);
      check('/install 을 아직 설치 도우미가 받으면 완료로 보지 않음', !moved && /사이트가 열리기를 기다리는/.test(await R.locator('#status').innerText().catch(() => '')), R.url());
      await R.close();
    }
    // ⑤-3 배포 뒤 첫 확인 요청이 대답 없이 걸림 → 10초 뒤 다시 물어 완료
    {
      let hung = 0;
      const R = await begin(
        (route) => { if (!hung) { hung = 1; return; } return route.fulfill({ status: 404, contentType: 'text/html', body: SITE_404 }); },
        (route) => route.fulfill({ status: 200, contentType: 'text/html', body: SITE_INSTALL }));
      check('확인 요청 하나가 대답 없이 걸려도 시간 제한 뒤 다시 물어 완료', await done(R, 150000) && hung === 1, R.url());
      await R.close();
    }
    // ⑤-4 배포 응답이 이번에 고른 버전이 아님 → 사이트가 열려 보여도 완료로 보지 않고 "됐을 수도" 안내·주소
    {
      const R = await begin(
        (route) => route.fulfill({ status: 404, contentType: 'text/html', body: SITE_404 }),
        (route) => route.fulfill({ status: 200, contentType: 'text/html', body: SITE_INSTALL }),
        async (route) => { await route.fetch(); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ deployed: '0.0.1' }) }); });
      await R.waitForFunction(() => /\/install#/.test(location.href) || !(document.getElementById('install-msg') || { hidden: true }).hidden, null, { timeout: 120000 }).catch(() => {});
      check('배포 응답의 버전이 다르면 완료로 보지 않고 "됐을 수도" 안내·주소',
        !/\/install#/.test(R.url()) && /됐을 수도/.test(await R.locator('#install-msg').innerText().catch(() => ''))
        && await R.locator('#key-url').innerText().catch(() => '') === keyUrl(), R.url());
      await R.close();
    }
    check('브라우저 오류 없음', errors.length === 0, errors.join(' | '));
  } catch (e) {
    check('시험 도중 예외 없음', false, e.stack);
  } finally {
    await b.close();
    try { process.kill(-inst.srv.pid, 'SIGTERM'); } catch { /* 이미 꺼짐 */ }
    server.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  }
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length} / ${results.length} 통과`);
  process.exit(failed.length ? 1 : 0);
})();
